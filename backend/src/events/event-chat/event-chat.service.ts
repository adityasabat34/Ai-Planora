import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { paginateByCursor } from '../../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../../common/dto/cursor-pagination-query.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  eventChatParticipantIds, eventChatParticipantsSelect, lockChatEvent, visibleEventWhere, visibleGroupEventWhere,
} from '../event-access.js';
import {
  type ChatMessageResponse, type RegularChatAttachment, chatParticipantSelect, messageDeliveryStatus,
  messageForViewer, messageSelect, messageSelectForViewer,
} from './event-chat-message.js';
import { EventChatGateway } from './event-chat.gateway.js';

type NewChatAttachment = RegularChatAttachment & { objectKey: string };

function ensureChatIsOpen<T extends { endTime: Date }>(event: T | null, now: Date): T {
  if (!event) throw new NotFoundException('Event chat not found');
  if (event.endTime <= now) throw new ConflictException('Event chat is read-only after the event ends');
  return event;
}

@Injectable()
export class EventChatService {
  constructor(private readonly prisma: PrismaService, private readonly gateway: EventChatGateway) { }

  async create(eventId: string, senderId: string, text: string) {
    const { message, recipientIds, deliveryStatus } = await this.saveMessage(eventId, senderId, text);
    this.gateway.broadcastSavedMessage(message, recipientIds, deliveryStatus);
    return { ...message, deliveryStatus };
  }

  async findOpenChat(eventId: string, senderId: string) {
    const event = await this.prisma.event.findUnique({
      where: visibleGroupEventWhere(eventId, senderId),
      select: { id: true, endTime: true },
    });
    return ensureChatIsOpen(event, new Date()).id;
  }

  async createWithAttachment(eventId: string, senderId: string, attachment: NewChatAttachment, expiresAt?: Date) {
    const { message, recipientIds, deliveryStatus } = await this.saveMessage(eventId, senderId, '', {
      ...attachment,
      ...(expiresAt && { viewOnce: { create: { expiresAt } } }),
    });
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

  private saveMessage(
    eventId: string, senderId: string, text: string, attachment?: Prisma.EventChatAttachmentCreateWithoutMessageInput,
  ) {
    return this.prisma.$transaction(async tx => {
      // The sender could leave the event after we check their membership but before we save their message.
      const lockedEvent = await lockChatEvent(tx, eventId);
      if (!lockedEvent) throw new NotFoundException('Event chat not found');

      const event = await tx.event.findUnique({
        where: visibleGroupEventWhere(lockedEvent.id, senderId),
        select: { endTime: true, ...eventChatParticipantsSelect },
      });
      const createdAt = new Date();
      const recipientIds = eventChatParticipantIds(ensureChatIsOpen(event, createdAt));
      recipientIds.delete(senderId.toLowerCase());

      const message = await tx.eventChatMessage.create({
        data: {
          eventId: lockedEvent.id,
          senderId,
          text,
          createdAt,
          recipients: { createMany: { data: Array.from(recipientIds, recipientId => ({ recipientId })) } },
          ...(attachment && { attachments: { create: attachment } }),
        },
        select: messageSelect,
      });
      return { message, recipientIds, deliveryStatus: messageDeliveryStatus(recipientIds.size > 0) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  list(eventId: string, viewerId: string, query: CursorPaginationQueryDto) {
    // Read the access check and chat page on the same database snapshot.
    return this.prisma.$transaction(tx => paginateByCursor(query, async (take, cursor) => {
      const event = await tx.event.findUnique({
        where: visibleGroupEventWhere(eventId, viewerId),
        select: {
          chatMessages: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
            ...(cursor && { cursor: { id: cursor } }),
            select: messageSelectForViewer(viewerId),
          },
        },
      });
      if (!event) throw new NotFoundException('Event chat not found');
      return event.chatMessages.map(message => messageForViewer(message, viewerId));
    }), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async findOne(eventId: string, messageId: string, viewerId: string) {
    const message = await this.prisma.eventChatMessage.findUnique({
      where: { id: messageId, eventId, event: visibleEventWhere(viewerId) },
      select: messageSelectForViewer(viewerId),
    });
    if (!message) throw new NotFoundException('Message not found');
    return messageForViewer(message, viewerId);
  }

  async listUnreadCounts(recipientId: string, query: CursorPaginationQueryDto) {
    const unreadMessage = {
      senderId: { not: recipientId },
      text: { not: '' },
      recipients: { some: { recipientId, readAt: null } },
    } satisfies Prisma.EventChatMessageWhereInput;
    const hasUnread = { chatMessages: { some: unreadMessage } };

    const { items, nextCursor } = await paginateByCursor(query, (take, cursor) => this.prisma.event.findMany({
      where: {
        AND: [
          visibleEventWhere(recipientId),
          // The helper checks and skips the cursor event, even if another device just read its last message.
          cursor ? { id: { gte: cursor }, OR: [{ id: cursor }, hasUnread] } : hasUnread,
        ],
      },
      orderBy: { id: 'asc' },
      take,
      select: {
        id: true, title: true,
        _count: { select: { chatMessages: { where: unreadMessage } } },
      },
    }));
    return {
      items: items.map(({ id, title, _count }) => ({ eventId: id, eventTitle: title, unreadCount: _count.chatMessages })),
      nextCursor,
    };
  }

  listReceipts(eventId: string, messageId: string, senderId: string, query: CursorPaginationQueryDto) {
    // Prisma can load relations separately. Keep sender access and this receipt page on one snapshot.
    return this.prisma.$transaction(tx => paginateByCursor(query, async (take, cursor) => {
      const message = await tx.eventChatMessage.findUnique({
        where: { id: messageId, eventId, senderId, event: visibleEventWhere(senderId) },
        select: {
          attachments: { where: { viewOnce: { isNot: null } }, select: { id: true }, take: 1 },
          recipients: {
            // Include the cursor row so paginateByCursor can verify it belongs to this message.
            ...(cursor && { where: { recipientId: { gte: cursor } } }),
            orderBy: { recipientId: 'asc' },
            take,
            select: {
              recipient: { select: chatParticipantSelect },
              deliveredAt: true,
              readAt: true,
              viewOnceOpenings: { select: { seenAt: true }, take: 1 },
            },
          },
        },
      });
      if (!message) throw new NotFoundException('Message not found');

      const isViewOnce = message.attachments.length > 0;
      return message.recipients.map(({ recipient, deliveredAt, readAt, viewOnceOpenings }) => ({
        ...recipient, deliveryStatus: messageDeliveryStatus(deliveredAt === null), deliveredAt, readAt,
        ...(isViewOnce && { seenAt: viewOnceOpenings[0]?.seenAt ?? null }),
      }));
    }), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
}
