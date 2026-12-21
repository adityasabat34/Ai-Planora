import { Processor } from '@nestjs/bullmq';
import { UnrecoverableError, type Job } from 'bullmq';
import { isUUID } from 'class-validator';
import { PrismaService } from '../database/prisma.service.js';
import { InvitationStatus, NotificationEventType, Prisma, type Event, type EventInvitation } from '../generated/prisma/client.js';
import { getInvitationIdFromPayload } from '../outbox/invitation.payload.js';
import { LoggedWorkerHost } from '../outbox/logged-worker.host.js';
import { NOTIFICATION_QUEUE, type OutboxJobData } from '../outbox/outbox.constants.js';

@Processor(NOTIFICATION_QUEUE)
export class NotificationsProcessor extends LoggedWorkerHost {
  constructor(private readonly prisma: PrismaService) {
    super(NOTIFICATION_QUEUE);
  }

  async process(job: Job<OutboxJobData>): Promise<void> {
    const outboxEventId = job.data?.outboxEventId;
    if (!isUUID(outboxEventId)) {
      throw new UnrecoverableError('Invalid in-app notification job');
    }

    // The worker may start before the dispatcher records publishedAt.
    const outboxEvent = await this.prisma.outboxEvent.findUnique({
      where: { id: outboxEventId },
      select: { type: true, payload: true },
    });
    if (!outboxEvent || outboxEvent.type !== job.name) {
      throw new UnrecoverableError('Notification outbox event is missing or has an unexpected type');
    }

    switch (outboxEvent.type) {
      case NotificationEventType.EVENT_INVITATION_CREATED:
        return this.saveInvitationNotification(outboxEventId, outboxEvent.payload);
      case NotificationEventType.EVENT_INVITATION_RESPONDED:
        return this.saveInvitationResponseNotification(outboxEventId, outboxEvent.payload);
      case NotificationEventType.EVENT_RESCHEDULED:
        return this.saveRescheduleNotifications(outboxEventId, outboxEvent.payload);
      default:
        throw new UnrecoverableError('Unsupported in-app notification event type');
    }
  }

  private async saveInvitationNotification(outboxEventId: string, payload: Prisma.JsonValue) {
    const invitationId = getInvitationIdFromPayload(payload);
    // Accept an old queued reissue from before verification moved to registration.
    if (!invitationId) throw new UnrecoverableError('Invalid invitation outbox payload');
    if (invitationId !== outboxEventId) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.verificationCodeId !== outboxEventId) {
        throw new UnrecoverableError('Invalid invitation outbox payload');
      }
    }

    await this.prisma.$transaction(async tx => {
      const event = await this.lockInvitationEvent(tx, invitationId);
      if (!event) return;

      // Read after taking the event lock. PostgreSQL compares the deadline on its own clock in any session time zone.
      await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
      const [recipient] = await tx.$queryRaw<Pick<EventInvitation, 'inviteeUserId' | 'createdAt'>[]>`
        SELECT i."inviteeUserId", i."createdAt" FROM "EventInvitation" i
        JOIN "User" u ON u.id = i."inviteeUserId" AND u.email = i."inviteeEmail"
        WHERE i.id = ${invitationId}::uuid AND i.status = ${InvitationStatus.PENDING}::"InvitationStatus"
          AND i."expiresAt" > statement_timestamp() AND u."emailVerifiedAt" IS NOT NULL
        FOR SHARE OF u`;
      if (!recipient?.inviteeUserId) return;

      await tx.notification.createMany({
        data: {
          recipientId: recipient.inviteeUserId,
          id: invitationId,
          outboxEventId: invitationId,
          eventId: event.id,
          type: NotificationEventType.EVENT_INVITATION_CREATED,
          title: 'New event invitation',
          body: `You were invited to “${event.title}”. Open your invitations to respond.`,
          createdAt: recipient.createdAt,
        },
        skipDuplicates: true,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private async saveInvitationResponseNotification(outboxEventId: string, payload: Prisma.JsonValue) {
    const invitationId = getInvitationIdFromPayload(payload);
    if (!invitationId) throw new UnrecoverableError('Invalid invitation response outbox payload');

    await this.prisma.$transaction(async tx => {
      const event = await this.lockInvitationEvent(tx, invitationId);
      if (!event) return;

      const invitation = await tx.eventInvitation.findUnique({
        where: { id: invitationId, status: { in: [InvitationStatus.ACCEPTED, InvitationStatus.DECLINED] } },
        select: { status: true, invitee: { select: { fullName: true } } },
      });
      if (!invitation?.invitee) return;

      const response = invitation.status === InvitationStatus.ACCEPTED ? 'accepted' : 'declined';
      await tx.notification.createMany({
        data: {
          recipientId: event.ownerId,
          outboxEventId,
          eventId: event.id,
          type: NotificationEventType.EVENT_INVITATION_RESPONDED,
          title: `Invitation ${response}`,
          body: `${invitation.invitee.fullName} ${response} your invitation to “${event.title}”.`,
        },
        skipDuplicates: true,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private async lockInvitationEvent(tx: Prisma.TransactionClient, invitationId: string) {
    // Hold the shared event lock through the insert so an RSVP, reschedule, or deletion cannot change eligibility.
    const [event] = await tx.$queryRaw<Pick<Event, 'id' | 'ownerId' | 'title'>[]>`
      SELECT e."id", e."ownerId", e."title" FROM "Event" e
      JOIN "EventInvitation" i ON i."eventId" = e."id"
      WHERE i."id" = ${invitationId}::uuid AND e."deletedAt" IS NULL
      FOR SHARE OF e`;
    return event;
  }

  private async saveRescheduleNotifications(outboxEventId: string, payload: Prisma.JsonValue) {
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new UnrecoverableError('Invalid reschedule outbox payload');
    }
    const { eventId, scheduleVersion } = payload;
    if (typeof eventId !== 'string' || !isUUID(eventId) || typeof scheduleVersion !== 'number'
      || !Number.isInteger(scheduleVersion) || scheduleVersion < 2 || scheduleVersion > 2_147_483_647) {
      throw new UnrecoverableError('Invalid reschedule outbox payload');
    }

    await this.prisma.$transaction(async tx => {
      // Prisma cannot lock a row on read. Hold a shared event lock through the insert so a
      // reschedule, deletion, or RSVP cannot change eligibility between the check and the write.
      const [event] = await tx.$queryRaw<Pick<Event, 'title' | 'ownerId'>[]>`
        SELECT "title", "ownerId" FROM "Event"
        WHERE "id" = ${eventId}::uuid AND "scheduleVersion" = ${scheduleVersion}::integer AND "deletedAt" IS NULL
        FOR SHARE`;
      if (!event) return;

      const recipients = await tx.eventMember.findMany({
        where: { eventId, userId: { not: event.ownerId }, user: { emailVerifiedAt: { not: null } }, confirmedScheduleVersion: { lt: scheduleVersion } },
        select: { userId: true },
        orderBy: { userId: 'asc' },
      });
      if (recipients.length === 0) return;

      await tx.notification.createMany({
        data: recipients.map(({ userId }) => ({
          recipientId: userId,
          outboxEventId,
          eventId,
          type: NotificationEventType.EVENT_RESCHEDULED,
          title: 'Event rescheduled',
          body: `“${event.title}” has a new schedule. Please confirm whether you can still attend.`,
        })),
        skipDuplicates: true,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
