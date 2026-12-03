import { Injectable } from '@nestjs/common';
import { paginateByCursor } from '../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../common/dto/cursor-pagination-query.dto.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationEventType } from '../generated/prisma/client.js';

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async listForRecipient(recipientId: string, query: CursorPaginationQueryDto) {
    const { items, nextCursor } = await paginateByCursor(query, (take, cursor) => this.prisma.notification.findMany({
      where: { recipientId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      cursor: cursor ? { id: cursor } : undefined,
      take,
      select: { id: true, type: true, eventId: true, title: true, body: true, createdAt: true, readAt: true, outboxEventId: true },
    }));

    return {
      // Invitation-created events use the invitation ID as their outbox ID. The saved notification retains that key.
      items: items.map(({ outboxEventId, ...notification }) => notification.type === NotificationEventType.EVENT_INVITATION_CREATED
        ? { ...notification, invitationId: outboxEventId }
        : notification),
      nextCursor,
    };
  }
}
