import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { lockActiveEvent, visibleGroupEventWhere } from '../../event-access.js';

const commentSelect = {
  id: true,
  noticeId: true,
  body: true,
  createdAt: true,
  author: { select: { id: true, fullName: true, username: true } },
} satisfies Prisma.EventNoticeCommentSelect;

@Injectable()
export class EventNoticeCommentsRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(eventId: string, noticeId: string, authorId: string, body: string) {
    // Serialize access and creation with membership removal and event soft deletion.
    return this.prisma.$transaction(async tx => {
      const event = await lockActiveEvent(tx, eventId);
      if (!event) return null;

      const notice = await tx.eventNotice.findUnique({
        where: { id: noticeId, event: visibleGroupEventWhere(event.id, authorId) },
        select: { id: true },
      });
      if (!notice) return null;

      return tx.eventNoticeComment.create({
        data: { noticeId: notice.id, authorId, body },
        select: commentSelect,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  findPageForViewer(eventId: string, noticeId: string, viewerId: string, take: number, cursor?: string) {
    // Keep the membership check and the comment page on one snapshot when Prisma loads them separately.
    return this.prisma.$transaction(async tx => {
      const notice = await tx.eventNotice.findUnique({
        where: { id: noticeId, event: visibleGroupEventWhere(eventId, viewerId) },
        select: {
          comments: {
            select: commentSelect,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take,
            ...(cursor && { cursor: { id: cursor } }),
          },
        },
      });
      return notice?.comments ?? null;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
}
