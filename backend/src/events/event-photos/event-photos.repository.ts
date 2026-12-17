import { Injectable } from '@nestjs/common';
import { isPrismaError, PRISMA_ERROR_CODES } from '../../database/prisma-errors.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma, type EventPhoto } from '../../generated/prisma/client.js';
import { visibleEventWhere } from '../event-access.js';
import { checkPhotoCapacity, checkPhotoUploadWindow, MAX_EVENT_PHOTOS } from './event-photo-upload-policy.js';

const photoSelect = {
  id: true, eventId: true, fileName: true, contentType: true, sizeBytes: true, uploadedAt: true,
} satisfies Prisma.EventPhotoSelect;

type PhotoUpload = Pick<EventPhoto, 'id' | 'objectKey' | 'fileName' | 'contentType' | 'sizeBytes'>;

@Injectable()
export class EventPhotosRepository {
  constructor(private readonly prisma: PrismaService) {}

  findUploadEvent(eventId: string, ownerId: string) {
    return this.prisma.event.findUnique({
      where: { id: eventId, ownerId, deletedAt: null },
      select: { id: true, endTime: true, _count: { select: { photos: true } } },
    });
  }

  findOwnedPhoto(eventId: string, photoId: string, ownerId: string) {
    return this.prisma.eventPhoto.findUnique({
      where: { id: photoId, eventId, event: { ownerId, deletedAt: null } },
      select: photoSelect,
    });
  }

  saveUpload(eventId: string, ownerId: string, photo: PhotoUpload) {
    return this.prisma.$transaction(async tx => {
      // Serialize the count and insert across uploads and wait for in-flight event edits.
      const [event] = await tx.$queryRaw<{ id: string; endTime: Date }[]>`
        SELECT "id", "endTime" FROM "Event"
        WHERE "id" = ${eventId}::uuid AND "ownerId" = ${ownerId}::uuid AND "deletedAt" IS NULL
        FOR NO KEY UPDATE`;
      if (!event) return null;

      const existing = await tx.eventPhoto.findUnique({ where: { id: photo.id, eventId: event.id }, select: photoSelect });
      if (existing) return existing;

      const photoCount = await tx.eventPhoto.count({ where: { eventId: event.id } });
      const uploadedAt = new Date();
      checkPhotoUploadWindow(event.endTime, uploadedAt);
      checkPhotoCapacity(photoCount);
      return tx.eventPhoto.create({ data: { ...photo, eventId: event.id, uploadedAt }, select: photoSelect });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  listForViewer(eventId: string, viewerId: string) {
    // Membership and the photo list must share a snapshot when Prisma loads relations separately.
    return this.prisma.$transaction(async tx => {
      const event = await tx.event.findUnique({
        where: { id: eventId, ...visibleEventWhere(viewerId) },
        select: {
          photos: {
            orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }],
            take: MAX_EVENT_PHOTOS,
            select: photoSelect,
          },
        },
      });
      return event?.photos ?? null;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  findObjectForViewer(eventId: string, photoId: string, viewerId: string) {
    return this.prisma.eventPhoto.findUnique({
      where: { id: photoId, eventId, event: visibleEventWhere(viewerId) },
      select: { objectKey: true },
    });
  }

  async deleteOwned(eventId: string, photoId: string, ownerId: string) {
    try {
      return await this.prisma.eventPhoto.delete({
        where: { id: photoId, eventId, event: { ownerId, deletedAt: null } },
        select: { objectKey: true },
      });
    } catch (error) {
      if (isPrismaError(error, PRISMA_ERROR_CODES.RECORD_NOT_FOUND)) return null;
      throw error;
    }
  }

  findReferencedObjects(objectKeys: string[]) {
    return this.prisma.eventPhoto.findMany({ where: { objectKey: { in: objectKeys } }, select: { objectKey: true } });
  }
}
