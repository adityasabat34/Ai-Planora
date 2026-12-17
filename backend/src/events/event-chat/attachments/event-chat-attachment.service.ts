import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createHmac, randomUUID } from 'node:crypto';
import type { CompleteMediaUploadDto } from '../../../common/dto/complete-media-upload.dto.js';
import { type MediaUploadMetadata, validateUploadedType } from '../../../common/media/media-upload.js';
import { isPrismaError, PRISMA_ERROR_CODES } from '../../../database/prisma-errors.js';
import { EventChatService } from '../event-chat.service.js';
import type { CreateEventChatUploadDto } from './dto/event-chat-upload.dto.js';
import { EventChatAttachmentRepository } from './event-chat-attachment.repository.js';
import { CHAT_ATTACHMENT_PREFIX, EventChatAttachmentStorage } from './event-chat-attachment.storage.js';
import { chatUploadMetadata } from './event-chat-upload.js';

const ORPHAN_MIN_AGE_MS = 60 * 60 * 1000;
const VIEW_ONCE_LIFETIME_MS = 24 * 60 * 60 * 1000;
const UPLOAD_TOKEN_LIFETIME_SECONDS = 15 * 60;
const UPLOAD_TOKEN_AUDIENCE = 'planora-chat-attachment-upload';
const attachmentKey = /^event-chat\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

type ChatUploadClaims = MediaUploadMetadata & {
  id: string;
  eventId: string;
  senderId: string;
  uploadId: string;
  viewOnce: boolean;
};

@Injectable()
export class EventChatAttachmentService {
  private readonly logger = new Logger(EventChatAttachmentService.name);
  private readonly uploadTokenSecret?: string;
  private cleanupCursor?: string;

  constructor(
    private readonly attachmentRepository: EventChatAttachmentRepository,
    private readonly chat: EventChatService,
    private readonly storage: EventChatAttachmentStorage,
    private readonly jwt: JwtService,
    config: ConfigService,
  ) {
    const r2Secret = config.get<string>('R2_SECRET_ACCESS_KEY')?.trim();
    if (r2Secret) this.uploadTokenSecret = createHmac('sha256', r2Secret).update(UPLOAD_TOKEN_AUDIENCE).digest('hex');
  }

  async createUpload(eventId: string, senderId: string, dto: CreateEventChatUploadDto) {
    const chatId = await this.chat.findOpenChat(eventId, senderId);
    const secret = this.requireUploadTokenSecret();
    const viewOnce = dto.viewOnce ?? false;
    const metadata = chatUploadMetadata(dto, { imagesOnly: viewOnce });
    const id = randomUUID();
    const objectKey = `${CHAT_ATTACHMENT_PREFIX}${chatId}/${id}`;
    const { url, method, expiresAt, uploadId } = await this.storage.createDirectUpload(objectKey, metadata);
    const claims: ChatUploadClaims = { ...metadata, id, eventId: chatId, senderId, uploadId, viewOnce };
    const uploadToken = await this.jwt.signAsync(claims, {
      secret, algorithm: 'HS256', audience: UPLOAD_TOKEN_AUDIENCE, expiresIn: UPLOAD_TOKEN_LIFETIME_SECONDS,
    });
    return { id, url, method, expiresAt, uploadToken };
  }

  async completeUpload(eventId: string, senderId: string, id: string, dto: CompleteMediaUploadDto) {
    const secret = this.requireUploadTokenSecret();
    const claims = await this.jwt.verifyAsync<ChatUploadClaims>(dto.uploadToken, {
      secret, algorithms: ['HS256'], audience: UPLOAD_TOKEN_AUDIENCE,
    }).catch(() => { throw new NotFoundException('Upload not found or expired'); });
    if (claims.id !== id.toLowerCase() || claims.eventId !== eventId.toLowerCase() || claims.senderId !== senderId) {
      throw new NotFoundException('Upload not found or expired');
    }

    const existing = await this.findUploadedMessage(claims);
    if (existing) return existing;
    await this.chat.findOpenChat(eventId, senderId);

    const { contentType, fileName, sizeBytes, uploadId, viewOnce } = claims;
    const objectKey = `${CHAT_ATTACHMENT_PREFIX}${claims.eventId}/${claims.id}`;
    const bytes = await this.storage.completeDirectUpload(objectKey, uploadId, dto.etag, { contentType, sizeBytes });
    await validateUploadedType(bytes, contentType);

    const uploadedAt = new Date();
    const expiresAt = viewOnce ? new Date(uploadedAt.getTime() + VIEW_ONCE_LIFETIME_MS) : undefined;
    try {
      return await this.chat.createWithAttachment(claims.eventId, senderId, {
        id: claims.id, objectKey, contentType, fileName, sizeBytes, uploadedAt,
      }, expiresAt);
    } catch (error) {
      // The attachment ID is unique. Concurrent completions converge on the first committed message.
      if (isPrismaError(error, PRISMA_ERROR_CODES.UNIQUE_CONSTRAINT)) {
        const saved = await this.findUploadedMessage(claims);
        if (saved) return saved;
      }
      throw error;
    }
  }

  private async findUploadedMessage({ id, eventId, senderId }: ChatUploadClaims) {
    const saved = await this.attachmentRepository.findUploadedMessage(id, eventId, senderId);
    return saved ? this.chat.findOne(eventId, saved.messageId, senderId) : undefined;
  }

  private requireUploadTokenSecret() {
    if (!this.uploadTokenSecret) throw new ServiceUnavailableException('Chat attachment storage is unavailable');
    return this.uploadTokenSecret;
  }

  async getReadUrl(eventId: string, messageId: string, attachmentId: string, viewerId: string, disposition?: 'inline') {
    const attachment = await this.attachmentRepository.findRegularForViewer(eventId, messageId, attachmentId, viewerId);
    if (!attachment) throw new NotFoundException('Attachment not found');
    return this.storage.signReadUrl(attachment.objectKey, disposition);
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'chat-attachment-cleanup', waitForCompletion: true })
  async cleanupUnreferenced() {
    if (!this.storage.configured) return;
    try {
      const cursor = this.cleanupCursor;
      this.cleanupCursor = undefined;
      const page = await this.storage.list(cursor);
      // Advance before deleting so a failing object does not block later pages.
      this.cleanupCursor = page.cursor;
      // Give any upload still being committed ample time to create its attachment row.
      const cutoff = Date.now() - ORPHAN_MIN_AGE_MS;
      const keys = page.entries
        .filter(file => attachmentKey.test(file.key) && file.lastModified.getTime() <= cutoff)
        .map(file => file.key);
      await this.deleteUnreferenced(keys);
    } catch {
      this.logger.warn('Chat attachment cleanup could not finish');
    }
  }

  private async deleteUnreferenced(keys: string[]) {
    if (!keys.length) return;
    // A failed commit response can mean PostgreSQL saved the message before the connection dropped.
    const rows = await this.attachmentRepository.findReferencedObjects(keys);
    const referenced = new Set(rows.map(row => row.objectKey));
    const unreferenced = keys.filter(key => !referenced.has(key));
    if (unreferenced.length) await this.storage.delete(unreferenced);
  }
}
