import { Injectable } from '@nestjs/common';
import type { ScheduleResponseStatus } from '../common/dto/schedule-response.dto.js';
import { lockInvitationEmail } from '../database/lock-invitation-email.js';
import { PrismaService } from '../database/prisma.service.js';
import type { EventSchedule } from '../events/events.types.js';
import { InvitationStatus, NotificationEventType, Prisma, type EventInvitation, type EventMember } from '../generated/prisma/client.js';

const inboxInvitationSelect = {
  id: true, status: true, createdAt: true, expiresAt: true,
} satisfies Prisma.EventInvitationSelect;

const organizerInvitationSelect = {
  ...inboxInvitationSelect, eventId: true, inviteeEmail: true, respondedAt: true,
} satisfies Prisma.EventInvitationSelect;
const responseSelect = {
  id: true, status: true, respondedAt: true,
} satisfies Prisma.EventInvitationSelect;

type InvitationEvent = { startTime: Date; ownerEmail: string };
type NewInvitation = Pick<EventInvitation, 'eventId' | 'inviteeEmail' | 'inviteeUserId' | 'createdAt' | 'expiresAt'>;
type RespondableInvitation = Pick<EventInvitation, 'id' | 'eventId' | 'status' | 'respondedAt' | 'expiresAt'> & { event: EventSchedule };

// The PostgreSQL adapter binds JavaScript dates as UTC wall times without an offset.
const invitationTimeZone = Prisma.sql`SET LOCAL TIME ZONE 'UTC'`;
const EMAIL_ATTEMPT_LEASE_MS = 5 * 60 * 1000;

@Injectable()
export class InvitationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  withLockedEvent<T>(
    ownerId: string,
    eventId: string,
    work: (tx: Prisma.TransactionClient, event: InvitationEvent | undefined) => Promise<T>,
  ) {
    return this.prisma.$transaction(async tx => {
      // Read the calendar time in the connection's time zone. Edits and other sends wait until this transaction ends.
      const [event] = await tx.$queryRaw<InvitationEvent[]>`
        SELECT e."startTime", u."email" AS "ownerEmail" FROM "Event" e
        JOIN "User" u ON u."id" = e."ownerId"
        WHERE e."id" = ${eventId}::uuid AND e."ownerId" = ${ownerId}::uuid AND e."deletedAt" IS NULL
        FOR UPDATE OF e`;
      if (event) await tx.$executeRaw(invitationTimeZone);
      return work(tx, event);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  findByEventAndEmail(tx: Prisma.TransactionClient, eventId: string, email: string) {
    return tx.eventInvitation.findUnique({
      where: { eventId_inviteeEmail: { eventId, inviteeEmail: email } },
      select: { ...organizerInvitationSelect, emailRetryAt: true },
    });
  }

  async lockRecipientIdByEmail(tx: Prisma.TransactionClient, email: string) {
    await lockInvitationEmail(tx, email);
    // Keep a matching account alive until the invitation referencing it has been saved.
    const [recipient] = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "User" WHERE "email" = ${email} AND "emailVerifiedAt" IS NOT NULL FOR KEY SHARE`;
    return recipient?.id ?? null;
  }

  insert(tx: Prisma.TransactionClient, data: NewInvitation) {
    return tx.eventInvitation.create({ data: { ...data, emailRetryAt: data.createdAt }, select: organizerInvitationSelect });
  }

  recordInvitationCreated(tx: Prisma.TransactionClient, invitationId: string) {
    // The invitation ID deduplicates repeat POSTs and gives the notification feed a stable link.
    return tx.outboxEvent.upsert({
      where: { id: invitationId },
      update: {},
      create: { id: invitationId, type: NotificationEventType.EVENT_INVITATION_CREATED, payload: { invitationId } },
      select: { id: true },
    });
  }

  claimEmailAttempt(id: string) {
    // Keep the timestamp comparisons and write in UTC for the PostgreSQL adapter.
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw(invitationTimeZone);
      const now = new Date();
      const reservedUntil = new Date(now.getTime() + EMAIL_ATTEMPT_LEASE_MS);
      const eligible = { id, status: InvitationStatus.PENDING, expiresAt: { gt: now }, event: { deletedAt: null } };
      const [claimed] = await tx.eventInvitation.updateManyAndReturn({
        where: { ...eligible, emailRetryAt: { lte: now } },
        data: { emailRetryAt: reservedUntil },
        select: { inviteeEmail: true },
      });
      if (claimed) return { inviteeEmail: claimed.inviteeEmail, reservedUntil };

      const waiting = await tx.eventInvitation.findUnique({
        where: { ...eligible, emailRetryAt: { not: null } },
        select: { emailRetryAt: true },
      });
      return waiting?.emailRetryAt ? { retryAt: waiting.emailRetryAt } : null;
    });
  }

  finishEmailAttempt(id: string, reservedUntil: Date, retryAt: Date | null) {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw(invitationTimeZone);
      await tx.eventInvitation.updateMany({
        where: { id, emailRetryAt: reservedUntil },
        data: { emailRetryAt: retryAt },
      });
    });
  }

  findForOrganizer(ownerId: string, eventId: string, invitationId: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw(invitationTimeZone);
      return tx.eventInvitation.findFirst({
        where: { id: invitationId, eventId, event: { ownerId, deletedAt: null } },
        select: organizerInvitationSelect,
      });
    });
  }

  findPreviewForRecipient(recipientId: string, invitationId: string) {
    return this.prisma.$transaction(async tx => {
      const email = await this.verifiedEmail(tx, recipientId);
      if (!email) return null;
      const preview = await tx.eventInvitation.findUnique({
        where: { id: invitationId, inviteeUserId: recipientId, inviteeEmail: email, event: { deletedAt: null } },
        select: {
          id: true,
          status: true,
          event: {
            select: {
              title: true, startTime: true, endTime: true, scheduleVersion: true,
              owner: { select: { fullName: true, username: true, email: true } },
            },
          },
        },
      });
      if (!preview) return null;

      // Read the schedule with the calendar's time zone before switching to UTC for the deadline.
      await tx.$executeRaw(invitationTimeZone);
      const { expiresAt } = await tx.eventInvitation.findUniqueOrThrow({
        where: { id: preview.id }, select: { expiresAt: true },
      });
      return { ...preview, expiresAt };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  withLockedInvitationForRecipient<T>(
    recipientId: string,
    invitationId: string,
    work: (tx: Prisma.TransactionClient, invitation: RespondableInvitation | null) => Promise<T>,
  ) {
    return this.prisma.$transaction(async tx => {
      // Read the schedule in the calendar's time zone while taking the same event lock as reschedules.
      // Keep the recipient alive while changing membership.
      const [event] = await tx.$queryRaw<(EventSchedule & { id: string })[]>`
        SELECT e."id", e."startTime", e."endTime", e."scheduleVersion" FROM "Event" e
        JOIN "EventInvitation" i ON i."eventId" = e."id"
        JOIN "User" u ON u."id" = i."inviteeUserId"
        WHERE i."id" = ${invitationId}::uuid AND u."id" = ${recipientId}::uuid AND e."deletedAt" IS NULL
          AND u."emailVerifiedAt" IS NOT NULL AND i."inviteeEmail" = u.email
        FOR NO KEY UPDATE OF e FOR SHARE OF u`;
      if (!event) return work(tx, null);

      await tx.$executeRaw(invitationTimeZone);
      // Read the latest deadline and response after acquiring the event lock.
      const invitation = await tx.eventInvitation.findUnique({
        where: { id: invitationId, eventId: event.id, inviteeUserId: recipientId },
        select: { ...responseSelect, eventId: true, expiresAt: true },
      });
      return work(tx, invitation && { ...invitation, event });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  recordResponse(tx: Prisma.TransactionClient, id: string, status: ScheduleResponseStatus, respondedAt: Date) {
    return tx.eventInvitation.update({ where: { id }, data: { status, respondedAt }, select: responseSelect });
  }

  recordInvitationResponseEvent(tx: Prisma.TransactionClient, invitationId: string) {
    return tx.outboxEvent.create({
      data: { type: NotificationEventType.EVENT_INVITATION_RESPONDED, payload: { invitationId } },
      select: { id: true },
    });
  }

  addMember(tx: Prisma.TransactionClient, data: Pick<EventMember, 'eventId' | 'userId' | 'joinedAt' | 'confirmedScheduleVersion'>) {
    return tx.eventMember.create({ data, select: { eventId: true } });
  }

  findForRecipient(recipientId: string, take: number, cursor?: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw(invitationTimeZone);
      const email = await this.verifiedEmail(tx, recipientId);
      if (!email) return [];
      return tx.eventInvitation.findMany({
        where: { inviteeUserId: recipientId, inviteeEmail: email, event: { deletedAt: null } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        cursor: cursor ? { id: cursor } : undefined,
        take,
        select: inboxInvitationSelect,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async verifiedEmail(tx: Prisma.TransactionClient, id: string) {
    const user = await tx.user.findUnique({ where: { id, emailVerifiedAt: { not: null } }, select: { email: true } });
    return user?.email;
  }
}
