import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { visibleEventWhere } from '../event-access.js';
import { CHAT_ATTACHMENT_PREFIX, EventChatAttachmentStorage } from './event-chat-attachment.storage.js';
import { type ChatUploadFile, validateChatUpload } from './event-chat-upload.js';
import { EventChatService } from './event-chat.service.js';

const ORPHAN_MIN_AGE_MS = 60 * 60 * 1000;
const VIEW_ONCE_LIFETIME_MS = 24 * 60 * 60 * 1000;
const attachmentKey = /^event-chat\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

@Injectable()
export class EventChatAttachmentService {
  private readonly logger = new Logger(EventChatAttachmentService.name);
  private cleanupCursor?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly chat: EventChatService,
    private readonly storage: EventChatAttachmentStorage,
  ) {}

  async upload(
    eventId: string, senderId: string, file: ChatUploadFile, options?: { imagesOnly?: boolean; viewOnce?: boolean },
  ) {
    const chatId = await this.chat.findOpenChat(eventId, senderId);
    const attachment = await validateChatUpload(file, { imagesOnly: options?.imagesOnly || options?.viewOnce });
    if (!this.storage.configured) throw new ServiceUnavailableException('Chat attachment storage is unavailable');
    const id = randomUUID();
    const objectKey = `${CHAT_ATTACHMENT_PREFIX}${chatId}/${id}`;

    try {
      await this.storage.put(objectKey, file.buffer, attachment);
      // The message transaction rechecks access and the end time after the R2 upload.
      const uploadedAt = new Date();
      const expiresAt = options?.viewOnce ? new Date(uploadedAt.getTime() + VIEW_ONCE_LIFETIME_MS) : undefined;
      return await this.chat.createWithAttachment(chatId, senderId, {
        ...attachment, id, objectKey, uploadedAt,
      }, expiresAt);
    } catch (error) {
      try {
        await this.deleteUnreferenced([objectKey]);
      } catch {
        this.logger.warn(`Attachment ${id} could not be checked and cleaned up. The scheduled sweep will retry.`);
      }
      throw error;
    }
  }

  async getReadUrl(eventId: string, messageId: string, attachmentId: string, viewerId: string, disposition?: 'inline') {
    const attachment = await this.prisma.eventChatAttachment.findUnique({
      where: {
        id: attachmentId,
        viewOnce: { is: null },
        message: { id: messageId, eventId, event: visibleEventWhere(viewerId) },
      },
      select: { objectKey: true },
    });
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
    const rows = await this.prisma.eventChatAttachment.findMany({
      where: { objectKey: { in: keys } },
      select: { objectKey: true },
    });
    const referenced = new Set(rows.map(row => row.objectKey));
    const unreferenced = keys.filter(key => !referenced.has(key));
    if (unreferenced.length) await this.storage.delete(unreferenced);
  }
}
