import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { paginateByCursor } from '../../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../../common/dto/cursor-pagination-query.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  eventChatParticipantIds, eventChatParticipantsSelect, lockChatEvent, visibleEventWhere, visibleGroupEventWhere,
} from '../event-access.js';
import {
  chatParticipantSelect, messageDeliveryStatus, messageForViewer, messageSelect, messageSelectForViewer,
} from './event-chat-message.js';
import { EventChatGateway } from './event-chat.gateway.js';

@Injectable()
export class EventChatService {
  constructor(private readonly prisma: PrismaService, private readonly gateway: EventChatGateway) { }

  async create(eventId: string, senderId: string, text: string) {
    const { message, recipientIds } = await this.prisma.$transaction(async tx => {
      // The sender could leave the event after we check their membership but before we save their message.
      const lockedEvent = await lockChatEvent(tx, eventId);
      if (!lockedEvent) throw new NotFoundException('Event chat not found');

      const event = await tx.event.findUnique({
        where: visibleGroupEventWhere(lockedEvent.id, senderId),
        select: { endTime: true, ...eventChatParticipantsSelect },
      });
      if (!event) throw new NotFoundException('Event chat not found');

      const createdAt = new Date();
      if (event.endTime <= createdAt) throw new ConflictException('Event chat is read-only after the event ends');

      //if i send the message then i will be remove from the recipient list so that i can see my own message and other will stay in the recipient list for single and double tick
      const recipientIds = eventChatParticipantIds(event);
      recipientIds.delete(senderId.toLowerCase());

      const message = await tx.eventChatMessage.create({
        data: {
          eventId: lockedEvent.id,
          senderId,
          text,
          createdAt,
          recipients: { createMany: { data: Array.from(recipientIds, recipientId => ({ recipientId })) } },
        },
        select: messageSelect,
      });
      return { message, recipientIds };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    const deliveryStatus = messageDeliveryStatus(recipientIds.size > 0);
    this.gateway.broadcastSavedMessage(message, recipientIds, deliveryStatus);
    return { ...message, deliveryStatus };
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

  listReceipts(eventId: string, messageId: string, senderId: string, query: CursorPaginationQueryDto) {
    // Prisma can load relations separately. Keep sender access and this receipt page on one snapshot.
    return this.prisma.$transaction(tx => paginateByCursor(query, async (take, cursor) => {
      const message = await tx.eventChatMessage.findUnique({
        where: { id: messageId, eventId, senderId, event: visibleEventWhere(senderId) },
        select: {
          recipients: {
            // Include the cursor row so paginateByCursor can verify it belongs to this message.
            ...(cursor && { where: { recipientId: { gte: cursor } } }),
            orderBy: { recipientId: 'asc' },
            take,
            select: { recipient: { select: chatParticipantSelect }, deliveredAt: true, readAt: true },
          },
        },
      });
      if (!message) throw new NotFoundException('Message not found');

      return message.recipients.map(({ recipient, deliveredAt, readAt }) => ({
        ...recipient, deliveryStatus: messageDeliveryStatus(deliveredAt === null), deliveredAt, readAt,
      }));
    }), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
}
