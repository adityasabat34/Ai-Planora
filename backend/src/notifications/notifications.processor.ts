import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';
import { isUUID } from 'class-validator';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationEventType, Prisma, type Event } from '../generated/prisma/client.js';
import { NOTIFICATION_QUEUE, type NotificationJobData } from '../outbox/outbox.constants.js';

@Processor(NOTIFICATION_QUEUE)
export class NotificationsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  @OnWorkerEvent('error')
  logWorkerError(error: Error) {
    this.logger.error(error.message);
  }

  async process(job: Job<NotificationJobData>): Promise<void> {
    const { EVENT_RESCHEDULED } = NotificationEventType;
    const outboxEventId = job.data?.outboxEventId;
    if (job.name !== EVENT_RESCHEDULED || !isUUID(outboxEventId)) {
      throw new UnrecoverableError('Invalid reschedule notification job');
    }

    // The worker may start before the dispatcher records publishedAt.
    const outboxEvent = await this.prisma.outboxEvent.findUnique({
      where: { id: outboxEventId },
      select: { type: true, payload: true },
    });
    if (outboxEvent?.type !== EVENT_RESCHEDULED) {
      throw new UnrecoverableError('Reschedule outbox event is missing or has an unexpected type');
    }

    const { payload } = outboxEvent;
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
        where: { eventId, userId: { not: event.ownerId }, confirmedScheduleVersion: { lt: scheduleVersion } },
        select: { userId: true },
        orderBy: { userId: 'asc' },
      });
      if (recipients.length === 0) return;

      await tx.notification.createMany({
        data: recipients.map(({ userId }) => ({
          recipientId: userId,
          outboxEventId,
          eventId,
          type: EVENT_RESCHEDULED,
          title: 'Event rescheduled',
          body: `“${event.title}” has a new schedule. Please confirm whether you can still attend.`,
        })),
        skipDuplicates: true,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
