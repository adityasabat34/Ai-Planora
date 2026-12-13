import { ConflictException, GoneException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { lockChatEvent, visibleEventWhere } from '../event-access.js';
import { EventChatAttachmentStorage } from './event-chat-attachment.storage.js';
import { EventChatGateway } from './event-chat.gateway.js';

type PhotoAccess = { eventId: string; messageId: string; attachmentId: string; recipientId: string };
const EXPIRY_CLEANUP_BATCH_SIZE = 100;

function ensurePhotoIsUnopened(photo: { openings: unknown[]; expiresAt: Date; objectDeletedAt: Date | null }, now: Date) {
  if (photo.openings.length > 0) throw new ConflictException('Photo already opened');
  if (photo.expiresAt <= now || photo.objectDeletedAt) throw new GoneException('Photo expired');
}

@Injectable()
export class EventChatViewOnceService {
  private readonly logger = new Logger(EventChatViewOnceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: EventChatAttachmentStorage,
    private readonly gateway: EventChatGateway,
  ) {}

  async open(access: PhotoAccess) {
    const photo = await this.findPhoto(this.prisma, access);
    ensurePhotoIsUnopened(photo, new Date());
    const { objectKey, sizeBytes, contentType, message: { eventId } } = photo.attachment;
    // Load the private image before consuming the opening so a storage failure allows a retry.
    const bytes = await this.storage.read(objectKey).catch((error: unknown) => {
      if (photo.expiresAt <= new Date()) throw new GoneException('Photo expired');
      throw error;
    });
    if (bytes.length !== sizeBytes) throw new ServiceUnavailableException('Photo data is incomplete');

    // Hold the event lock only for the access recheck and the write. The R2 read is already complete.
    const openedAt = await this.prisma.$transaction(async tx => {
      if (!(await lockChatEvent(tx, eventId))) throw new NotFoundException('Photo not found');
      const current = await this.findPhoto(tx, access);
      const openedAt = new Date();
      ensurePhotoIsUnopened(current, openedAt);
      const { count } = await tx.eventChatViewOnceOpening.createMany({
        data: { attachmentId: photo.attachmentId, messageId: photo.messageId, recipientId: access.recipientId, openedAt },
        skipDuplicates: true,
      });
      if (count === 0) throw new ConflictException('Photo already opened');
      if (current.expiresAt <= new Date()) throw new GoneException('Photo expired');
      return openedAt;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });

    this.gateway.broadcastPhotoOpened(access.recipientId, {
      eventId, messageId: photo.messageId, attachmentId: photo.attachmentId, openedAt: openedAt.toISOString(),
    });
    return { bytes, contentType };
  }

  async markSeen(access: PhotoAccess) {
    const { eventId, messageId, attachmentId, recipientId } = access;
    // Serialize against membership removal while saving and choosing the live receipt audience.
    const { seenAt, senderId, photo } = await this.prisma.$transaction(async tx => {
      if (!(await lockChatEvent(tx, eventId))) throw new NotFoundException('Photo not found');
      const photo = await this.findPhoto(tx, access);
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

    if (senderId) {
      this.gateway.broadcastPhotoSeen(senderId, {
        eventId: photo.attachment.message.eventId,
        messageId: photo.messageId,
        attachmentId: photo.attachmentId,
        recipientId: recipientId.toLowerCase(),
        seenAt: seenAt.toISOString(),
      });
    }
    return { seenAt };
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: 'view-once-photo-cleanup', waitForCompletion: true })
  async cleanupExpired() {
    if (!this.storage.configured) return;
    try {
      const photos = await this.prisma.eventChatViewOncePhoto.findMany({
        where: { expiresAt: { lte: new Date() }, objectDeletedAt: null },
        orderBy: [{ expiresAt: 'asc' }, { attachmentId: 'asc' }],
        take: EXPIRY_CLEANUP_BATCH_SIZE,
        select: { attachmentId: true, attachment: { select: { objectKey: true } } },
      });
      if (photos.length === 0) return;
      await this.storage.delete(photos.map(({ attachment }) => attachment.objectKey));
      await this.prisma.eventChatViewOncePhoto.updateMany({
        where: { attachmentId: { in: photos.map(({ attachmentId }) => attachmentId) }, objectDeletedAt: null },
        data: { objectDeletedAt: new Date() },
      });
    } catch {
      this.logger.warn('View-once photo cleanup could not finish');
    }
  }

  private async findPhoto(db: Prisma.TransactionClient, { eventId, messageId, attachmentId, recipientId }: PhotoAccess) {
    const photo = await db.eventChatViewOncePhoto.findUnique({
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
    if (!photo) throw new NotFoundException('Photo not found');
    return photo;
  }
}
