import { ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createHmac, randomUUID } from 'node:crypto';
import type { CompleteMediaUploadDto } from '../../common/dto/complete-media-upload.dto.js';
import {
  IMAGE_UPLOAD_EXTENSIONS, type MediaUploadMetadata, safeUploadFileName, validateUploadedType,
} from '../../common/media/media-upload.js';
import type { CreateEventPhotoUploadDto } from './dto/create-event-photo-upload.dto.js';
import { checkPhotoCapacity, checkPhotoUploadWindow } from './event-photo-upload-policy.js';
import { EVENT_PHOTO_PREFIX, EventPhotoStorage } from './event-photo.storage.js';
import { EventPhotosRepository } from './event-photos.repository.js';

const UPLOAD_TOKEN_AUDIENCE = 'planora-event-photo-upload';
const UPLOAD_TOKEN_SECONDS = 15 * 60;
const ORPHAN_MIN_AGE_MS = 60 * 60 * 1000;
const PHOTO_OBJECT_KEY = /^event-photos\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

type PhotoUploadClaims = MediaUploadMetadata & { id: string; eventId: string; ownerId: string; uploadId: string };

@Injectable()
export class EventPhotosService {
  private readonly logger = new Logger(EventPhotosService.name);
  private readonly uploadTokenSecret?: string;
  private cleanupCursor?: string;

  constructor(
    private readonly photos: EventPhotosRepository,
    private readonly storage: EventPhotoStorage,
    private readonly jwt: JwtService,
    config: ConfigService,
  ) {
    const r2Secret = config.get<string>('R2_SECRET_ACCESS_KEY')?.trim();
    if (r2Secret) this.uploadTokenSecret = createHmac('sha256', r2Secret).update(UPLOAD_TOKEN_AUDIENCE).digest('hex');
  }

  async createUpload(eventId: string, ownerId: string, { fileName, contentType, sizeBytes }: CreateEventPhotoUploadDto) {
    const event = await this.requireOpenUpload(eventId, ownerId);
    const secret = this.requireUploadTokenSecret();
    const id = randomUUID();
    const metadata = { fileName: safeUploadFileName(fileName, IMAGE_UPLOAD_EXTENSIONS[contentType], 'photo'), contentType, sizeBytes };
    const objectKey = `${EVENT_PHOTO_PREFIX}${event.id}/${id}`;
    const { url, method, expiresAt, uploadId } = await this.storage.createDirectUpload(objectKey, metadata, event.endTime);
    const claims: PhotoUploadClaims = { ...metadata, id, eventId: event.id, ownerId, uploadId };
    const uploadToken = await this.jwt.signAsync(claims, {
      secret, algorithm: 'HS256', audience: UPLOAD_TOKEN_AUDIENCE, expiresIn: UPLOAD_TOKEN_SECONDS,
    });
    return { id, url, method, expiresAt, uploadToken };
  }

  async completeUpload(eventId: string, photoId: string, ownerId: string, { uploadToken, etag }: CompleteMediaUploadDto) {
    const secret = this.requireUploadTokenSecret();
    const claims = await this.jwt.verifyAsync<PhotoUploadClaims>(uploadToken, {
      secret, algorithms: ['HS256'], audience: UPLOAD_TOKEN_AUDIENCE,
    }).catch(() => { throw new NotFoundException('Photo upload not found or expired'); });
    if (claims.id !== photoId.toLowerCase() || claims.eventId !== eventId.toLowerCase() || claims.ownerId !== ownerId) {
      throw new NotFoundException('Photo upload not found or expired');
    }

    const existing = await this.photos.findOwnedPhoto(eventId, photoId, ownerId);
    if (existing) return existing;

    const { id, fileName, sizeBytes, contentType, uploadId } = claims;
    const objectKey = `${EVENT_PHOTO_PREFIX}${claims.eventId}/${id}`;
    try {
      await this.requireOpenUpload(eventId, ownerId);
      // A closed session can only be retried through a saved photo. It cannot recreate a removed photo.
      const bytes = await this.storage.completeDirectUpload(
        objectKey, uploadId, etag, { contentType, sizeBytes }, { recoverClosedSession: false },
      );
      await validateUploadedType(bytes, contentType);
      const saved = await this.photos.saveUpload(eventId, ownerId, { id, fileName, sizeBytes, contentType, objectKey });
      if (!saved) throw new NotFoundException('Event not found');
      return saved;
    } catch (error) {
      if (error instanceof ConflictException) {
        const saved = await this.photos.findOwnedPhoto(eventId, photoId, ownerId);
        if (saved) return saved;
      }
      throw error;
    }
  }

  async list(eventId: string, viewerId: string) {
    const items = await this.photos.listForViewer(eventId, viewerId);
    if (!items) throw new NotFoundException('Event not found');
    return items;
  }

  async preview(eventId: string, photoId: string, viewerId: string) {
    const photo = await this.photos.findObjectForViewer(eventId, photoId, viewerId);
    if (!photo) throw new NotFoundException('Event photo not found');
    return this.storage.signReadUrl(photo.objectKey, 'inline');
  }

  async remove(eventId: string, photoId: string, ownerId: string) {
    const photo = await this.photos.deleteOwned(eventId, photoId, ownerId);
    if (!photo) throw new NotFoundException('Event photo not found');
    await this.storage.delete(photo.objectKey).catch(() => this.logger.warn('Event photo deletion deferred to cleanup'));
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'event-photo-cleanup', waitForCompletion: true })
  async cleanupUnreferenced() {
    if (!this.storage.configured) return;
    try {
      const cursor = this.cleanupCursor;
      this.cleanupCursor = undefined;
      const page = await this.storage.list(cursor);
      this.cleanupCursor = page.cursor;
      const cutoff = Date.now() - ORPHAN_MIN_AGE_MS;
      const keys = page.entries
        .filter(file => PHOTO_OBJECT_KEY.test(file.key) && file.lastModified.getTime() <= cutoff)
        .map(file => file.key);
      if (!keys.length) return;
      const photos = await this.photos.findReferencedObjects(keys);
      const referenced = new Set(photos.map(({ objectKey }) => objectKey));
      const unreferenced = keys.filter(key => !referenced.has(key));
      if (unreferenced.length) await this.storage.delete(unreferenced);
    } catch {
      this.logger.warn('Event photo cleanup could not finish');
    }
  }

  private async requireOpenUpload(eventId: string, ownerId: string) {
    const event = await this.photos.findUploadEvent(eventId, ownerId);
    if (!event) throw new NotFoundException('Event not found');
    checkPhotoUploadWindow(event.endTime, new Date());
    checkPhotoCapacity(event._count.photos);
    return event;
  }

  private requireUploadTokenSecret() {
    if (!this.uploadTokenSecret) throw new ServiceUnavailableException('Event photo storage is unavailable');
    return this.uploadTokenSecret;
  }
}
