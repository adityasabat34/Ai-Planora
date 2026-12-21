import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  eventChatParticipantIds, eventChatParticipantsSelect, lockActiveEvent, visibleEventWhere, visibleGroupEventWhere,
} from '../event-access.js';
import { type NewChatAttachment, messageForViewer, messageSelect, messageSelectForViewer } from './event-chat-message.js';

const lockedChatSelect = { id: true, endTime: true, ...eventChatParticipantsSelect } satisfies Prisma.EventSelect;
type LockedChat = Prisma.EventGetPayload<{ select: typeof lockedChatSelect }>;

@Injectable()
export class EventChatRepository {
  constructor(private readonly prisma: PrismaService) {}

  findScheduleForViewer(eventId: string, viewerId: string) {
    return this.prisma.event.findUnique({
      where: visibleGroupEventWhere(eventId, viewerId),
      select: { id: true, endTime: true },
    });
  }

  createMessage(eventId: string, senderId: string, text: string, attachment?: NewChatAttachment, expiresAt?: Date) {
    // Hold the event lock through the insert so membership and the recipient snapshot agree.
    return this.prisma.$transaction(async tx => {
      const event = await this.findLockedChat(tx, eventId, senderId);
      if (!event) return null;
      const createdAt = new Date();
      if (event.endTime <= createdAt) return { closed: true as const };

      const recipientIds = eventChatParticipantIds(event);
      recipientIds.delete(senderId.toLowerCase());
      const message = await tx.eventChatMessage.create({
        data: {
          eventId: event.id,
          senderId,
          text,
          createdAt,
          recipients: { createMany: { data: Array.from(recipientIds, recipientId => ({ recipientId })) } },
          ...(attachment && {
            attachments: {
              create: {
                ...attachment,
                ...(expiresAt && { viewOnce: { create: { expiresAt } } }),
              },
            },
          }),
        },
        select: messageSelect,
      });
      return { message, recipientIds };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  withLockedChatParticipants<T>(eventId: string, viewerId: string, work: (event: LockedChat | null) => Promise<T>) {
    // Keep the room join under the event lock so membership removal can evict the socket afterward.
    return this.prisma.$transaction(async tx => work(await this.findLockedChat(tx, eventId, viewerId)), {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    });
  }

  private async findLockedChat(tx: Prisma.TransactionClient, eventId: string, viewerId: string) {
    const lockedEvent = await lockActiveEvent(tx, eventId);
    if (!lockedEvent) return null;
    return tx.event.findUnique({
      where: visibleGroupEventWhere(lockedEvent.id, viewerId),
      select: lockedChatSelect,
    });
  }

  findMessagePageForViewer(eventId: string, viewerId: string, take: number, cursor?: string) {
    // Read the access check and chat page on the same database snapshot.
    return this.prisma.$transaction(async tx => {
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
      return event?.chatMessages.map(message => messageForViewer(message, viewerId)) ?? null;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  findMessageForViewer(eventId: string, messageId: string, viewerId: string) {
    return this.prisma.eventChatMessage.findUnique({
      where: { id: messageId, eventId, event: visibleEventWhere(viewerId) },
      select: messageSelectForViewer(viewerId),
    });
  }

  findUnreadEvents(recipientId: string, take: number, cursor?: string) {
    const unreadMessage = {
      senderId: { not: recipientId },
      text: { not: '' },
      recipients: { some: { recipientId, readAt: null } },
    } satisfies Prisma.EventChatMessageWhereInput;
    const hasUnread = { chatMessages: { some: unreadMessage } };

    return this.prisma.event.findMany({
      where: {
        AND: [
          visibleEventWhere(recipientId),
          // Include the cursor event even if another device just read its last message.
          cursor ? { id: { gte: cursor }, OR: [{ id: cursor }, hasUnread] } : hasUnread,
        ],
      },
      orderBy: { id: 'asc' },
      take,
      select: {
        id: true, title: true,
        _count: { select: { chatMessages: { where: unreadMessage } } },
      },
    });
  }

  findUnreadAccounts(eventId: string) {
    // Include soft-deleted events so their previous bell entries can be cleared.
    return this.prisma.user.findMany({
      where: {
        OR: [{ events: { some: { id: eventId } } }, { emailVerifiedAt: { not: null }, eventMemberships: { some: { eventId } } }],
        chatMessageRecipients: { some: { readAt: null, message: { eventId } } },
      },
      select: { id: true },
    });
  }

  findWatchedEventsForMember(eventIds: string[], userId: string) {
    return this.prisma.event.findMany({
      where: { id: { in: eventIds }, ...visibleEventWhere(userId) },
      select: { id: true, ...eventChatParticipantsSelect },
    });
  }
}
