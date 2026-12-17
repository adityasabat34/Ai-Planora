import { ConflictException, GoneException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { lockActiveEvent, visibleEventWhere } from '../../event-access.js';

export type PhotoAccess = { eventId: string; messageId: string; attachmentId: string; recipientId: string };

export function ensurePhotoIsUnopened(photo: { openings: unknown[]; expiresAt: Date; objectDeletedAt: Date | null }, now: Date) {
  if (photo.openings.length > 0) throw new ConflictException('Photo already opened');
  if (photo.expiresAt <= now || photo.objectDeletedAt) throw new GoneException('Photo expired');
}

@Injectable()
export class EventChatAttachmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  findUploadedMessage(id: string, eventId: string, senderId: string) {
    return this.prisma.eventChatAttachment.findUnique({
      where: { id, message: { eventId, senderId } },
      select: { messageId: true },
    });
  }

  findRegularForViewer(eventId: string, messageId: string, attachmentId: string, viewerId: string) {
    return this.prisma.eventChatAttachment.findUnique({
      where: {
        id: attachmentId,
        viewOnce: { is: null },
        message: { id: messageId, eventId, event: visibleEventWhere(viewerId) },
      },
      select: { objectKey: true },
    });
  }

  findReferencedObjects(keys: string[]) {
    return this.prisma.eventChatAttachment.findMany({
      where: { objectKey: { in: keys } },
      select: { objectKey: true },
    });
  }

  findPhotoForRecipient({ eventId, messageId, attachmentId, recipientId }: PhotoAccess, db: Prisma.TransactionClient = this.prisma) {
    return db.eventChatViewOncePhoto.findUnique({
      where: {
        attachmentId_messageId: { attachmentId, messageId },
        attachment: {
          message: {
            eventId,
            senderId: { not: recipientId },
            event: visibleEventWhere(recipientId),
            recipients: { some: { recipientId } },
          },
        },
      },
      select: {
        attachmentId: true, messageId: true, expiresAt: true, objectDeletedAt: true,
        openings: { where: { recipientId }, take: 1, select: { openedAt: true } },
        attachment: {
          select: { objectKey: true, contentType: true, sizeBytes: true, message: { select: { senderId: true, eventId: true } } },
        },
      },
    });
  }

  recordPhotoOpening(access: PhotoAccess) {
    // Hold the event lock only for the access recheck and the write. The R2 read is already complete.
    return this.prisma.$transaction(async tx => {
      if (!(await lockActiveEvent(tx, access.eventId))) throw new NotFoundException('Photo not found');
      const photo = await this.findPhotoForRecipient(access, tx);
      if (!photo) throw new NotFoundException('Photo not found');

      const openedAt = new Date();
      ensurePhotoIsUnopened(photo, openedAt);
      const { count } = await tx.eventChatViewOnceOpening.createMany({
        data: { attachmentId: photo.attachmentId, messageId: photo.messageId, recipientId: access.recipientId, openedAt },
        skipDuplicates: true,
      });
      if (count === 0) throw new ConflictException('Photo already opened');
      if (photo.expiresAt <= new Date()) throw new GoneException('Photo expired');
      return openedAt;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  recordPhotoSeen(access: PhotoAccess) {
    const { eventId, messageId, attachmentId, recipientId } = access;
    // Serialize against membership removal while saving and choosing the live receipt audience.
    return this.prisma.$transaction(async tx => {
      if (!(await lockActiveEvent(tx, eventId))) throw new NotFoundException('Photo not found');
      const photo = await this.findPhotoForRecipient(access, tx);
      if (!photo) throw new NotFoundException('Photo not found');
      if (photo.openings.length === 0) throw new NotFoundException('Photo opening not found');

      const seenAt = new Date();
      const { count } = await tx.eventChatViewOnceOpening.updateMany({
        where: { attachmentId, messageId, recipientId, seenAt: null },
        data: { seenAt },
      });
      if (count === 0) {
        const saved = await tx.eventChatViewOnceOpening.findUnique({
          where: { attachmentId_recipientId: { attachmentId, recipientId } }, select: { seenAt: true },
        });
        if (!saved?.seenAt) throw new NotFoundException('Photo opening not found');
        return { seenAt: saved.seenAt, senderId: null, photo };
      }

      const senderId = photo.attachment.message.senderId;
      const senderEvent = await tx.event.findUnique({
        where: { id: eventId, ...visibleEventWhere(senderId) }, select: { id: true },
      });
      return { seenAt, senderId: senderEvent ? senderId : null, photo };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  findExpiredPhotos(now: Date, limit: number) {
    return this.prisma.eventChatViewOncePhoto.findMany({
      where: { expiresAt: { lte: now }, objectDeletedAt: null },
      orderBy: [{ expiresAt: 'asc' }, { attachmentId: 'asc' }],
      take: limit,
      select: { attachmentId: true, attachment: { select: { objectKey: true } } },
    });
  }

  markPhotosDeleted(attachmentIds: string[], objectDeletedAt: Date) {
    return this.prisma.eventChatViewOncePhoto.updateMany({
      where: { attachmentId: { in: attachmentIds }, objectDeletedAt: null },
      data: { objectDeletedAt },
    });
  }
}
