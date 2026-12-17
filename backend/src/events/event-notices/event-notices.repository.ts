import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma, type EventNotice } from '../../generated/prisma/client.js';
import { lockActiveEvent, visibleGroupEventWhere } from '../event-access.js';

const noticeSelect = {
  id: true,
  eventId: true,
  authorId: true,
  title: true,
  body: true,
  createdAt: true,
} satisfies Prisma.EventNoticeSelect;

@Injectable()
export class EventNoticesRepository {
  constructor(private readonly prisma: PrismaService) {}

  createOwned(eventId: string, authorId: string, { title, body }: Pick<EventNotice, 'title' | 'body'>) {
    // Hold the event row through creation so a concurrent soft delete cannot slip past the check.
    return this.prisma.$transaction(async tx => {
      const activeEvent = await lockActiveEvent(tx, eventId);
      if (!activeEvent) return null;

      const event = await tx.event.findUnique({
        where: { ...visibleGroupEventWhere(activeEvent.id, authorId), ownerId: authorId },
        select: { id: true },
      });
      if (!event) return null;

      return tx.eventNotice.create({
        data: { eventId: event.id, authorId, title, body },
        select: noticeSelect,
      });
    });
  }

  findPageForViewer(eventId: string, viewerId: string, take: number, cursor?: string) {
    // Prisma can load the event and its notices in separate queries. Use one snapshot for both.
    return this.prisma.$transaction(async tx => {
      const event = await tx.event.findUnique({
        where: visibleGroupEventWhere(eventId, viewerId),
        select: {
          notices: {
            select: noticeSelect,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
            ...(cursor && { cursor: { id: cursor } }),
          },
        },
      });
      return event?.notices ?? null;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  findByIdForViewer(eventId: string, noticeId: string, viewerId: string) {
    return this.prisma.eventNotice.findUnique({
      where: { id: noticeId, event: visibleGroupEventWhere(eventId, viewerId) },
      select: noticeSelect,
    });
  }
}
