import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Queue } from 'bullmq';
import { NotificationEventType } from '../generated/prisma/client.js';
import { EVENT_ALERT_QUEUE, INVITATION_EMAIL_QUEUE, NOTIFICATION_QUEUE, REMINDER_QUEUE, type OutboxJobData } from './outbox.constants.js';
import { OutboxRepository } from './outbox.repository.js';

const OUTBOX_BATCH_SIZE = 100;

@Injectable()
export class OutboxDispatcherService {
  private readonly logger = new Logger(OutboxDispatcherService.name);

  constructor(
    private readonly outboxRepository: OutboxRepository,
    @InjectQueue(NOTIFICATION_QUEUE) private readonly notifications: Queue<OutboxJobData>,
    @InjectQueue(INVITATION_EMAIL_QUEUE) private readonly invitationEmails: Queue<OutboxJobData>,
    @InjectQueue(EVENT_ALERT_QUEUE) private readonly eventAlerts: Queue<OutboxJobData>,
    @InjectQueue(REMINDER_QUEUE) private readonly reminders: Queue<OutboxJobData>,
  ) {}

  @Cron(CronExpression.EVERY_5_SECONDS, { name: 'outbox-dispatch', waitForCompletion: true })
  async dispatchPending() {
    const queues = {
      [NotificationEventType.EVENT_RESCHEDULED]: [this.notifications],
      [NotificationEventType.EVENT_INVITATION_CREATED]: [this.invitationEmails, this.notifications],
      [NotificationEventType.EVENT_INVITATION_RESPONDED]: [this.notifications],
      [NotificationEventType.EVENT_ALERT_DUE]: [this.eventAlerts],
      [NotificationEventType.REMINDER_DUE]: [this.reminders],
    } satisfies Record<NotificationEventType, Queue<OutboxJobData>[]>;
    const pending = await this.outboxRepository.findPending(OUTBOX_BATCH_SIZE);
    for (const event of pending) {
      try {
        // Each queue reuses its job ID if a delivery was queued before publication failed.
        await Promise.all(queues[event.type].map(async queue => {
          await queue.add(event.type, { outboxEventId: event.id }, { jobId: event.id });
          this.logger.log(`${event.type} jobId=${event.id} queue=${queue.name} state=enqueued`);
        }));
        await this.outboxRepository.markPublished(event.id);
      } catch {
        this.logger.warn(`Outbox event ${event.id} is still pending. Dispatch will retry.`);
        break;
      }
    }
  }
}
