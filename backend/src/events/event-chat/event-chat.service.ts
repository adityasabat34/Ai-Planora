import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { paginateByCursor } from '../../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../../common/dto/cursor-pagination-query.dto.js';
import {
  type ChatMessageResponse, type NewChatAttachment, messageDeliveryStatus, messageForViewer,
} from './event-chat-message.js';
import { EventChatReceiptsRepository } from './event-chat-receipts.repository.js';
import { EventChatGateway } from './event-chat.gateway.js';
import { EventChatRepository } from './event-chat.repository.js';

const CHAT_CLOSED_MESSAGE = 'Event chat is read-only after the event ends';

@Injectable()
export class EventChatService {
  constructor(
    private readonly chatRepository: EventChatRepository,
    private readonly receiptsRepository: EventChatReceiptsRepository,
    private readonly gateway: EventChatGateway,
  ) {}

  async create(eventId: string, senderId: string, text: string) {
    const { message, recipientIds, deliveryStatus } = await this.saveMessage(eventId, senderId, text);
    this.gateway.broadcastSavedMessage(message, recipientIds, deliveryStatus);
    return { ...message, deliveryStatus };
  }

  async findOpenChat(eventId: string, senderId: string) {
    const event = await this.chatRepository.findScheduleForViewer(eventId, senderId);
    if (!event) throw new NotFoundException('Event chat not found');
    if (event.endTime <= new Date()) throw new ConflictException(CHAT_CLOSED_MESSAGE);
    return event.id;
  }

  async createWithAttachment(eventId: string, senderId: string, attachment: NewChatAttachment, expiresAt?: Date) {
    const { message, recipientIds, deliveryStatus } = await this.saveMessage(eventId, senderId, '', attachment, expiresAt);
    const { id, fileName, contentType, sizeBytes, uploadedAt } = attachment;
    const response: ChatMessageResponse = {
      ...message,
      attachments: [expiresAt
        ? { id, viewOnce: { expiresAt, status: 'SENT' } }
        : { id, fileName, contentType, sizeBytes, uploadedAt }],
    };
    this.gateway.broadcastSavedMessage(response, recipientIds, deliveryStatus);
    return { ...response, deliveryStatus };
  }

  private async saveMessage(
    eventId: string, senderId: string, text: string, attachment?: NewChatAttachment, expiresAt?: Date,
  ) {
    const saved = await this.chatRepository.createMessage(eventId, senderId, text, attachment, expiresAt);
    if (!saved) throw new NotFoundException('Event chat not found');
    if (saved.closed) throw new ConflictException(CHAT_CLOSED_MESSAGE);
    return { ...saved, deliveryStatus: messageDeliveryStatus(saved.recipientIds.size > 0) };
  }

  list(eventId: string, viewerId: string, query: CursorPaginationQueryDto) {
    return paginateByCursor(query, async (take, cursor) => {
      const messages = await this.chatRepository.findMessagePageForViewer(eventId, viewerId, take, cursor);
      if (!messages) throw new NotFoundException('Event chat not found');
      return messages;
    });
  }

  async findOne(eventId: string, messageId: string, viewerId: string) {
    const message = await this.chatRepository.findMessageForViewer(eventId, messageId, viewerId);
    if (!message) throw new NotFoundException('Message not found');
    return messageForViewer(message, viewerId);
  }

  async listUnreadCounts(recipientId: string, query: CursorPaginationQueryDto) {
    const { items, nextCursor } = await paginateByCursor(query, (take, cursor) =>
      this.chatRepository.findUnreadEvents(recipientId, take, cursor),
    );
    return {
      items: items.map(({ id, title, _count }) => ({ eventId: id, eventTitle: title, unreadCount: _count.chatMessages })),
      nextCursor,
    };
  }

  listReceipts(eventId: string, messageId: string, senderId: string, query: CursorPaginationQueryDto) {
    return paginateByCursor(query, async (take, cursor) => {
      const message = await this.receiptsRepository.findPageForSender(eventId, messageId, senderId, take, cursor);
      if (!message) throw new NotFoundException('Message not found');

      const isViewOnce = message.attachments.length > 0;
      return message.recipients.map(({ recipient, deliveredAt, readAt, viewOnceOpenings }) => ({
        ...recipient, deliveryStatus: messageDeliveryStatus(deliveredAt === null), deliveredAt, readAt,
        ...(isViewOnce && { seenAt: viewOnceOpenings[0]?.seenAt ?? null }),
      }));
    });
  }
}
