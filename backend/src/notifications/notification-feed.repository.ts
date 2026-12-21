import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma, type Notification } from '../generated/prisma/client.js';

export const UNREAD_CHAT_TYPE = 'EVENT_CHAT_UNREAD';

export type UnreadChatRow = Pick<Notification, 'id' | 'title' | 'createdAt'> & { eventId: string; unreadCount: number };

export type NotificationFeedRow =
  | (Omit<Notification, 'recipientId'> & { unreadCount: null })
  | (UnreadChatRow & { type: typeof UNREAD_CHAT_TYPE; body: null; readAt: null; outboxEventId: null });

type ChatScope = { recipientId: string; cursor?: string } | { eventId: string; recipientIds: string[] };

// The bell lists one account's chats. Live updates need the same result for multiple accounts
// in one event. Prisma groupBy cannot also select the newest related message in each group.
function unreadChats(scope: ChatScope) {
  const filter = 'recipientId' in scope
    ? Prisma.sql`r."recipientId" = ${scope.recipientId}::uuid`
    : Prisma.sql`m."eventId" = ${scope.eventId}::uuid AND r."recipientId" = ANY(${scope.recipientIds}::uuid[])`;
  // Keep the original cursor even after a read or new arrival. paginateByCursor removes it.
  const cursor = 'recipientId' in scope ? scope.cursor : undefined;
  const includeCursor = cursor ? Prisma.sql`OR m.id = ${cursor}::uuid` : Prisma.empty;
  const preferCursor = cursor ? Prisma.sql`(m.id = ${cursor}::uuid) DESC,` : Prisma.empty;
  return Prisma.sql`
    SELECT DISTINCT ON (r."recipientId", m."eventId")
      r."recipientId", m.id, m."eventId", e.title, m."createdAt",
      (COUNT(*) FILTER (WHERE r."readAt" IS NULL)
        OVER (PARTITION BY r."recipientId", m."eventId"))::integer AS "unreadCount"
    FROM "EventChatMessageRecipient" r
    JOIN "EventChatMessage" m ON m.id = r."messageId"
    JOIN "Event" e ON e.id = m."eventId"
    JOIN "User" u ON u.id = r."recipientId"
    WHERE ${filter} AND m."senderId" <> r."recipientId" AND m.text <> ''
      AND (r."readAt" IS NULL ${includeCursor})
      AND e."deletedAt" IS NULL
      AND (e."ownerId" = r."recipientId" OR (u."emailVerifiedAt" IS NOT NULL AND EXISTS (
        SELECT 1 FROM "EventMember" member
        WHERE member."eventId" = e.id AND member."userId" = r."recipientId"
      )))
    ORDER BY r."recipientId", m."eventId", ${preferCursor} m."createdAt" DESC, m.id DESC`;
}

@Injectable()
export class NotificationFeedRepository {
  constructor(private readonly prisma: PrismaService) {}

  findUnreadChats(eventId: string, recipientIds: string[]) {
    return this.prisma.$queryRaw<(UnreadChatRow & { recipientId: string })[]>(unreadChats({ eventId, recipientIds }));
  }

  findPage(recipientId: string, take: number, cursor?: string) {
    const boundary = cursor ? Prisma.sql`
      WHERE ("createdAt", id) <= (SELECT "createdAt", id FROM feed WHERE id = ${cursor}::uuid)
    ` : Prisma.empty;

    // Prisma's model APIs cannot UNION saved notifications with one ranked row per chat.
    // Apply a single ordering and limit in PostgreSQL so both sources share the same snapshot.
    return this.prisma.$queryRaw<NotificationFeedRow[]>`
      WITH chats AS MATERIALIZED (${unreadChats({ recipientId, cursor })}), feed AS NOT MATERIALIZED (
        SELECT n.id, n.type::text, n."eventId", n.title, n.body, n."createdAt", n."readAt", n."outboxEventId", NULL::integer AS "unreadCount"
        FROM "Notification" n
        JOIN "User" u ON u.id = n."recipientId"
        LEFT JOIN "Event" e ON e.id = n."eventId"
        WHERE n."recipientId" = ${recipientId}::uuid
          AND (n.type = 'REMINDER_DUE' OR e."ownerId" = u.id OR u."emailVerifiedAt" IS NOT NULL)
          AND (n.type <> 'EVENT_INVITATION_CREATED' OR EXISTS (
            SELECT 1 FROM "EventInvitation" i
            WHERE i.id = n."outboxEventId" AND i."inviteeUserId" = u.id
              AND i."inviteeEmail" = u.email AND u."emailVerifiedAt" IS NOT NULL
          ))
        UNION ALL
        SELECT i.id, 'EVENT_INVITATION_CREATED', i."eventId", 'New event invitation',
          'You were invited to “' || e.title || '”. Open your invitations to respond.',
          i."createdAt", NULL, i.id, NULL::integer
        FROM "EventInvitation" i
        JOIN "User" u ON u.id = i."inviteeUserId" AND u.email = i."inviteeEmail"
        JOIN "Event" e ON e.id = i."eventId"
        WHERE i."inviteeUserId" = ${recipientId}::uuid AND u."emailVerifiedAt" IS NOT NULL
          AND i.status = 'PENDING' AND i."expiresAt" > statement_timestamp() AND e."deletedAt" IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM "Notification" n WHERE n."outboxEventId" = i.id AND n."recipientId" = u.id
          )
        UNION ALL
        SELECT id, ${UNREAD_CHAT_TYPE}::text, "eventId", title, NULL, "createdAt", NULL, NULL, "unreadCount"
        FROM chats
      )
      SELECT id, type, "eventId", title, body, "createdAt", "readAt", "outboxEventId", "unreadCount"
      FROM feed
      ${boundary}
      ORDER BY "createdAt" DESC, id DESC
      LIMIT ${take}`;
  }
}
