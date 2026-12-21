import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { isPrismaError, PRISMA_ERROR_CODES } from '../database/prisma-errors.js';
import { NotificationEventType, Prisma, type EventMember } from '../generated/prisma/client.js';
import { visibleEventWhere } from './event-access.js';
import { formatEventSchedule } from './event-schedule.js';
import type { CreateEventInput, EventSchedule, UpdateEventInput } from './events.types.js';
import { EVENT_CLEANUP_BATCH_SIZE } from './events.constants.js';
import { INITIAL_INVITATION_LIFETIME_MS } from '../invitations/invitation-expiry.js';

function visibleEventQuery(viewerId: string) {
  return {
    where: visibleEventWhere(viewerId),
    select: {
      id: true, ownerId: true, title: true, startTime: true, endTime: true,
      location: true, privateNote: true, createdAt: true, updatedAt: true, scheduleVersion: true,
      members: { where: { userId: viewerId }, select: { privateNote: true, confirmedScheduleVersion: true } },
    },
  } satisfies { where: Prisma.EventWhereInput; select: Prisma.EventSelect };
}

type VisibleEvent = Prisma.EventGetPayload<{ select: ReturnType<typeof visibleEventQuery>['select'] }>;
type MemberSchedule = EventSchedule & Pick<EventMember, 'confirmedScheduleVersion'>;

function toVisibleEvent({ members, privateNote, scheduleVersion, ...event }: VisibleEvent, viewerId: string) {
  const isOwner = event.ownerId === viewerId;
  const [membership] = members;
  return {
    ...event,
    scheduleVersion,
    privateNote: isOwner ? privateNote : (membership?.privateNote ?? null),
    awaitingReconfirmation: !isOwner && membership !== undefined && membership.confirmedScheduleVersion !== scheduleVersion,
  };
}

@Injectable()
export class EventsRepository {
  constructor(private readonly prisma: PrismaService) { }

  softDelete(id: string, ownerId: string, deletedAt: Date) {
    return this.prisma.event.updateMany({
      where: { id, ownerId, deletedAt: null },
      data: { deletedAt },
    });
  }

  findRecoverableDeleted(id: string, ownerId: string, cutoff: Date, now: Date) {
    return this.prisma.event.findUnique({
      where: { id, ownerId, deletedAt: { gt: cutoff, lte: now } },
      select: { id: true },
    });
  }

  findTrash(ownerId: string, cutoff: Date, now: Date, take?: number, cursor?: string) {
    return this.prisma.event.findMany({
      where: { ownerId, deletedAt: { gt: cutoff, lte: now } },
      orderBy: [{ deletedAt: 'desc' }, { id: 'asc' }],
      ...(take !== undefined && { take }),
      ...(cursor !== undefined && { cursor: { id: cursor } }),
      select: {
        id: true, ownerId: true, title: true, startTime: true, endTime: true,
        location: true, privateNote: true, createdAt: true, updatedAt: true, deletedAt: true,
      },
    });
  }

  async restore(id: string, ownerId: string, cutoff: Date, now: Date) {
    try {
      return await this.prisma.event.update({
        where: { id, ownerId, deletedAt: { gt: cutoff, lte: now } },
        data: { deletedAt: null },
        select: {
          id: true, ownerId: true, title: true, startTime: true, endTime: true,
          location: true, privateNote: true, createdAt: true, updatedAt: true,
        },
      });
    } catch (error) {
      if (isPrismaError(error, PRISMA_ERROR_CODES.RECORD_NOT_FOUND)) return null;
      throw error;
    }
  }

  async deleteExpiredBatch(cutoff: Date) {
    const expired = await this.prisma.event.findMany({
      where: { deletedAt: { lte: cutoff } },
      orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }],
      take: EVENT_CLEANUP_BATCH_SIZE,
      select: { id: true },
    });
    if (expired.length === 0) return { count: 0 };
    // Recheck expiry in the delete itself: a restored event must survive a stale batch selection.
    return this.prisma.event.deleteMany({
      where: { id: { in: expired.map(event => event.id) }, deletedAt: { lte: cutoff } },
    });
  }

  async updateOwned(id: string, ownerId: string, data: UpdateEventInput, expectedSchedule?: EventSchedule) {
    const { startTime, endTime } = data;
    const startChanged = startTime !== undefined && startTime.getTime() !== expectedSchedule?.startTime.getTime();
    const endChanged = endTime !== undefined && endTime.getTime() !== expectedSchedule?.endTime.getTime();
    const scheduleChanged = startChanged || endChanged;
    try {
      const updateEvent = this.prisma.event.update({
        // The version also catches a concurrent edit that moved the schedule back to the same times.
        where: { id, ownerId, deletedAt: null, ...expectedSchedule },
        data: { ...data, ...(scheduleChanged && { scheduleVersion: { increment: 1 } }) },
        select: {
          id: true, ownerId: true, title: true, startTime: true, endTime: true,
          location: true, meetingLink: true, privateNote: true, createdAt: true, updatedAt: true,
        },
      });
      if (!scheduleChanged) return await updateEvent;
      if (!expectedSchedule) throw new Error('The previous schedule is required for a time change');

      const saveRevision = this.prisma.eventScheduleRevision.create({
        data: {
          eventId: id, version: expectedSchedule.scheduleVersion,
          startTime: expectedSchedule.startTime, endTime: expectedSchedule.endTime,
        },
        select: { version: true },
      });
      const recordReschedule = this.prisma.outboxEvent.create({
        data: {
          type: NotificationEventType.EVENT_RESCHEDULED,
          payload: { eventId: id, scheduleVersion: expectedSchedule.scheduleVersion + 1 },
        },
        select: { id: true },
      });
      const recordAlertReschedule = this.prisma.outboxEvent.create({
        data: {
          type: NotificationEventType.EVENT_ALERT_DUE,
          payload: { eventId: id, scheduleVersion: expectedSchedule.scheduleVersion + 1 },
        },
        select: { id: true },
      });
      if (!startChanged) {
        // An end-only edit changes the schedule version but leaves the alert time as it was.
        const carryAlertDeliveries = this.prisma.eventAlert.updateMany({
          where: { eventId: id, lastDeliveredScheduleVersion: expectedSchedule.scheduleVersion },
          data: { lastDeliveredScheduleVersion: expectedSchedule.scheduleVersion + 1 },
        });
        const [event] = await this.prisma.$transaction([updateEvent, recordReschedule, recordAlertReschedule, saveRevision, carryAlertDeliveries]);
        return event;
      }

      // The event update locks the row first, exactly as invitation creation does.
      // Update all pending deadlines in one statement, preserving a deadline that already elapsed.
      const startInstant = startTime.toISOString();
      const [event] = await this.prisma.$transaction([updateEvent, recordReschedule, recordAlertReschedule, saveRevision, this.prisma.$executeRaw`
        UPDATE "EventInvitation"
        SET "expiresAt" = CASE WHEN "expiresAt" <= statement_timestamp() THEN "expiresAt"
            ELSE LEAST("createdAt" + ${INITIAL_INVITATION_LIFETIME_MS} * INTERVAL '1 millisecond', ${startInstant}::timestamptz) END,
            "status" = CASE WHEN LEAST("expiresAt", ${startInstant}::timestamptz) <= statement_timestamp()
                THEN 'EXPIRED'::"InvitationStatus" ELSE "status" END
        WHERE "eventId" = ${id}::uuid AND "status" = 'PENDING'`]);
      return event;
    } catch (error) {
      if (isPrismaError(error, PRISMA_ERROR_CODES.RECORD_NOT_FOUND)) return null;
      throw error;
    }
  }

  async findOverlapping(viewerId: string, from: Date, to: Date, take?: number, cursor?: string) {
    const { where, select } = visibleEventQuery(viewerId);
    const events = await this.prisma.event.findMany({
      // Half-open intervals: merely touching either boundary is not an overlap.
      where: { ...where, startTime: { lt: to }, endTime: { gt: from } },
      orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
      ...(take !== undefined && { take }),
      ...(cursor !== undefined && { cursor: { id: cursor } }),
      select,
    });
    return events.map(event => toVisibleEvent(event, viewerId));
  }

  findByIdForViewer(id: string, viewerId: string) {
    const { where, select } = visibleEventQuery(viewerId);
    // Keep access, the current schedule, and the confirmed revision on the same snapshot.
    return this.prisma.$transaction(async tx => {
      const row = await tx.event.findUnique({ where: { id, ...where }, select: { ...select, meetingLink: true } });
      if (!row) return null;

      const { meetingLink, ...event } = row;
      const details = toVisibleEvent(event, viewerId);
      const [membership] = event.members;
      const revision = details.awaitingReconfirmation && membership
        ? await tx.eventScheduleRevision.findUnique({
          where: { eventId_version: { eventId: id, version: membership.confirmedScheduleVersion } },
          select: { version: true, startTime: true, endTime: true },
        })
        : null;
      return {
        ...details,
        meetingLink,
        previousSchedule: revision && formatEventSchedule({
          startTime: revision.startTime, endTime: revision.endTime, scheduleVersion: revision.version,
        }),
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  withLockedMemberSchedule<T>(
    eventId: string,
    userId: string,
    work: (tx: Prisma.TransactionClient, schedule: MemberSchedule | null) => Promise<T>,
  ) {
    return this.prisma.$transaction(async tx => {
      // Take the event lock before reading the membership, so replies use the same order as reschedules.
      const [event] = await tx.$queryRaw<EventSchedule[]>`
        SELECT e."startTime", e."endTime", e."scheduleVersion" FROM "Event" e
        JOIN "EventMember" m ON m."eventId" = e."id"
        JOIN "User" u ON u.id = m."userId" AND u."emailVerifiedAt" IS NOT NULL
        WHERE e."id" = ${eventId}::uuid AND m."userId" = ${userId}::uuid
          AND e."deletedAt" IS NULL AND e."ownerId" <> m."userId"
        FOR NO KEY UPDATE OF e FOR SHARE OF u`;
      if (!event) return work(tx, null);

      const membership = await tx.eventMember.findUnique({
        where: { eventId_userId: { eventId, userId } }, select: { confirmedScheduleVersion: true },
      });
      return work(tx, membership && { ...event, ...membership });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  confirmMembershipSchedule(tx: Prisma.TransactionClient, eventId: string, userId: string, confirmedScheduleVersion: number) {
    return tx.eventMember.updateMany({ where: { eventId, userId }, data: { confirmedScheduleVersion } });
  }

  removeMembership(tx: Prisma.TransactionClient, eventId: string, userId: string) {
    return tx.eventMember.deleteMany({ where: { eventId, userId } });
  }

  findByIdAndOwner(id: string, ownerId: string) {
    return this.prisma.event.findUnique({
      where: { id, ownerId, deletedAt: null },
      select: {
        id: true,
        ownerId: true,
        title: true,
        startTime: true,
        endTime: true,
        scheduleVersion: true,
        location: true,
        privateNote: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async create(input: CreateEventInput) {
    try {
      return await this.prisma.event.create({
        data: input,
        select: {
          id: true,
          ownerId: true,
          title: true,
          startTime: true,
          endTime: true,
          location: true,
          meetingLink: true,
          privateNote: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    } catch (error) {
      // The owner can be deleted after the onboarding guard has checked the account.
      if (isPrismaError(error, PRISMA_ERROR_CODES.FOREIGN_KEY_CONSTRAINT)) {
        throw new UnauthorizedException('Account is no longer available');
      }
      throw error;
    }
  }
}
