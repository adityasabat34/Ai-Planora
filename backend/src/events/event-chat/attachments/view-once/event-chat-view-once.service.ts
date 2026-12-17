import { GoneException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { EventChatGateway } from '../../event-chat.gateway.js';
import { EventChatAttachmentRepository, ensurePhotoIsUnopened, type PhotoAccess } from '../event-chat-attachment.repository.js';
import { EventChatAttachmentStorage } from '../event-chat-attachment.storage.js';

const EXPIRY_CLEANUP_BATCH_SIZE = 100;

@Injectable()
export class EventChatViewOnceService {
  private readonly logger = new Logger(EventChatViewOnceService.name);

  constructor(
    private readonly attachmentRepository: EventChatAttachmentRepository,
    private readonly storage: EventChatAttachmentStorage,
    private readonly gateway: EventChatGateway,
  ) {}

  async open(access: PhotoAccess) {
    const photo = await this.attachmentRepository.findPhotoForRecipient(access);
    if (!photo) throw new NotFoundException('Photo not found');
    ensurePhotoIsUnopened(photo, new Date());
    const { objectKey, sizeBytes, contentType, message: { eventId } } = photo.attachment;
    // Load the private image before consuming the opening so a storage failure allows a retry.
    const bytes = await this.storage.read(objectKey).catch((error: unknown) => {
      if (photo.expiresAt <= new Date()) throw new GoneException('Photo expired');
      throw error;
    });
    if (bytes.length !== sizeBytes) throw new ServiceUnavailableException('Photo data is incomplete');

    const openedAt = await this.attachmentRepository.recordPhotoOpening({ ...access, eventId });

    this.gateway.broadcastPhotoOpened(access.recipientId, {
      eventId, messageId: photo.messageId, attachmentId: photo.attachmentId, openedAt: openedAt.toISOString(),
    });
    return { bytes, contentType };
  }

  async markSeen(access: PhotoAccess) {
    const { seenAt, senderId, photo } = await this.attachmentRepository.recordPhotoSeen(access);

    if (senderId) {
      this.gateway.broadcastPhotoSeen(senderId, {
        eventId: photo.attachment.message.eventId,
        messageId: photo.messageId,
        attachmentId: photo.attachmentId,
        recipientId: access.recipientId.toLowerCase(),
        seenAt: seenAt.toISOString(),
      });
    }
    return { seenAt };
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: 'view-once-photo-cleanup', waitForCompletion: true })
  async cleanupExpired() {
    if (!this.storage.configured) return;
    try {
      const photos = await this.attachmentRepository.findExpiredPhotos(new Date(), EXPIRY_CLEANUP_BATCH_SIZE);
      if (photos.length === 0) return;
      await this.storage.delete(photos.map(({ attachment }) => attachment.objectKey));
      await this.attachmentRepository.markPhotosDeleted(photos.map(({ attachmentId }) => attachmentId), new Date());
    } catch {
      this.logger.warn('View-once photo cleanup could not finish');
    }
  }
}
