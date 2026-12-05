import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { DelayedError, UnrecoverableError, type Job, type Queue } from 'bullmq';
import { isUUID } from 'class-validator';
import { PrismaService } from '../../database/prisma.service.js';
import { NotificationEventType, Prisma, type Event } from '../../generated/prisma/client.js';
import { EVENT_ALERT_QUEUE, type OutboxJobData } from '../../outbox/outbox.constants.js';
import { eventAlertDueTime, hasEventAlertAccess, lockAlertEvent } from './event-alert-schedule.js';

const ALERT_BATCH_SIZE = 100;
const { EVENT_ALERT_DUE } = NotificationEventType;

type AlertSchedule = { eventId: string; scheduleVersion: number };
type AlertTarget = { alertId: string; revision: number };
type AlertJob = OutboxJobData & { target?: AlertTarget };

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
}

@Processor(EVENT_ALERT_QUEUE)
export class EventAlertsProcessor extends WorkerHost {
  private readonly logger = new Logger(EventAlertsProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(EVENT_ALERT_QUEUE) private readonly queue: Queue<AlertJob>,
  ) {
    super();
  }

  @OnWorkerEvent('error')
  logWorkerError(error: Error) {
    this.logger.error(error.message);
  }

  async process(job: Job<AlertJob>, token?: string): Promise<void> {
    const outboxEventId = job.data?.outboxEventId;
    if (job.name !== EVENT_ALERT_DUE || !isUUID(outboxEventId)) {
      throw new UnrecoverableError('Invalid event alert job');
    }
    const outboxEvent = await this.prisma.outboxEvent.findUnique({
      where: { id: outboxEventId }, select: { type: true, payload: true },
    });
    if (outboxEvent?.type !== EVENT_ALERT_DUE) throw new UnrecoverableError('Invalid event alert outbox event');

    const { payload } = outboxEvent;
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)
      || typeof payload.eventId !== 'string' || !isUUID(payload.eventId) || !isVersion(payload.scheduleVersion)) {
      throw new UnrecoverableError('Invalid event alert schedule');
    }
    const schedule = { eventId: payload.eventId, scheduleVersion: payload.scheduleVersion };
    const target = 'alertId' in payload || 'revision' in payload ? payload : job.data.target;
    if (target === undefined) return this.enqueueRescheduledAlerts(outboxEventId, schedule);
    if (!target || typeof target.alertId !== 'string' || !isUUID(target.alertId) || !isVersion(target.revision)) {
      throw new UnrecoverableError('Invalid event alert target');
    }

    const dueAt = await this.deliverIfDue(outboxEventId, schedule, { alertId: target.alertId, revision: target.revision });
    if (dueAt !== undefined) {
      await job.moveToDelayed(dueAt, token);
      throw new DelayedError();
    }
  }

  private async enqueueRescheduledAlerts(outboxEventId: string, { eventId, scheduleVersion }: AlertSchedule) {
    // Read the absolute start time consistently even on PostgreSQL connections with a non-UTC session time zone.
    const [event] = await this.prisma.$queryRaw<Pick<Event, 'startTime'>[]>`
      SELECT "startTime" AT TIME ZONE 'UTC' AS "startTime" FROM "Event"
      WHERE "id" = ${eventId}::uuid AND "scheduleVersion" = ${scheduleVersion}::integer
        AND "deletedAt" IS NULL AND "startTime" > statement_timestamp()`;
    if (!event) return;

    let afterId: string | undefined;
    while (true) {
      const alerts = await this.prisma.eventAlert.findMany({
        where: {
          eventId, id: afterId ? { gt: afterId } : undefined,
          event: { scheduleVersion, deletedAt: null },
          OR: [{ lastDeliveredScheduleVersion: null }, { lastDeliveredScheduleVersion: { lt: scheduleVersion } }],
        },
        orderBy: { id: 'asc' }, select: { id: true, revision: true, offsetMinutes: true }, take: ALERT_BATCH_SIZE,
      });
      if (!alerts.length) return;

      const now = Date.now();
      await this.queue.addBulk(alerts.map(alert => ({
        name: EVENT_ALERT_DUE,
        data: { outboxEventId, target: { alertId: alert.id, revision: alert.revision } },
        opts: {
          jobId: `${outboxEventId}-${alert.id}-${alert.revision}`,
          delay: Math.max(0, eventAlertDueTime(event.startTime, alert.offsetMinutes) - now),
        },
      })));
      if (alerts.length < ALERT_BATCH_SIZE) return;
      afterId = alerts.at(-1)!.id;
    }
  }

  private deliverIfDue(outboxEventId: string, { eventId, scheduleVersion }: AlertSchedule, { alertId, revision }: AlertTarget) {
    // Serialize the delivery check and notification write with changes to this event, alert, or membership.
    return this.prisma.$transaction(async tx => {
      const event = await lockAlertEvent(tx, eventId);
      if (!event || event.scheduleVersion !== scheduleVersion) return;

      const alert = await tx.eventAlert.findUnique({
        where: { id: alertId, eventId, revision },
        select: { userId: true, offsetMinutes: true, lastDeliveredScheduleVersion: true },
      });
      if (!alert || alert.lastDeliveredScheduleVersion === scheduleVersion || !(await hasEventAlertAccess(tx, event, alert.userId))) return;

      const now = Date.now();
      if (event.startTime.getTime() <= now) return;
      const dueAt = eventAlertDueTime(event.startTime, alert.offsetMinutes);
      if (dueAt > now) return dueAt;

      const notification = await tx.notification.createMany({
        data: {
          recipientId: alert.userId, outboxEventId, eventId, type: EVENT_ALERT_DUE,
          title: 'Upcoming event', body: `Your alert for “${event.title}” is due.`,
        },
        skipDuplicates: true,
      });
      if (notification.count > 0) {
        await tx.eventAlert.update({ where: { id: alertId }, data: { lastDeliveredScheduleVersion: scheduleVersion }, select: { id: true } });
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
