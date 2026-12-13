import { Injectable } from '@nestjs/common';
import { paginateByCursor } from '../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../common/dto/cursor-pagination-query.dto.js';
import { NotificationEventType } from '../generated/prisma/client.js';
import {
  NotificationFeedRepository, type NotificationFeedRow, type UnreadChatRow, UNREAD_CHAT_TYPE,
} from './notification-feed.repository.js';

function unreadChatItem({ id, eventId, title, createdAt, unreadCount }: UnreadChatRow) {
  return {
    id, type: UNREAD_CHAT_TYPE, eventId, title, createdAt: createdAt.toISOString(), readAt: null, unreadCount,
    body: `${unreadCount} unread ${unreadCount === 1 ? 'message' : 'messages'}`,
  } as const;
}

export type UnreadChatUpdate = ReturnType<typeof unreadChatItem> | { eventId: string; unreadCount: 0 };

function toFeedItem(row: NotificationFeedRow) {
  if (row.type === UNREAD_CHAT_TYPE) return unreadChatItem(row);

  const { id, title, createdAt, type, eventId, body, readAt } = row;
  const notification = { id, type, eventId, title, body, createdAt, readAt };
  // Invitation-created events retain the invitation ID as their outbox key.
  return type === NotificationEventType.EVENT_INVITATION_CREATED
    ? { ...notification, invitationId: row.outboxEventId }
    : notification;
}

@Injectable()
export class NotificationsService {
  constructor(private readonly feed: NotificationFeedRepository) {}

  async unreadChatUpdates(eventId: string, recipientIds: string[]) {
    const rows = await this.feed.findUnreadChats(eventId, recipientIds);
    return new Map(rows.map(row => [row.recipientId, unreadChatItem(row)]));
  }

  async listForRecipient(recipientId: string, query: CursorPaginationQueryDto) {
    const { items, nextCursor } = await paginateByCursor(query, (take, cursor) =>
      this.feed.findPage(recipientId, take, cursor));
    return { items: items.map(toFeedItem), nextCursor };
  }
}
