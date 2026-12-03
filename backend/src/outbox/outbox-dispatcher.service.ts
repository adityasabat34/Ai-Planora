import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Queue } from 'bullmq';
import { NOTIFICATION_QUEUE, type NotificationJobData } from './outbox.constants.js';
import { OutboxRepository } from './outbox.repository.js';

const OUTBOX_BATCH_SIZE = 100;

@Injectable()
export class OutboxDispatcherService {
  private readonly logger = new Logger(OutboxDispatcherService.name);

  constructor(
    private readonly outboxRepository: OutboxRepository,
    @InjectQueue(NOTIFICATION_QUEUE) private readonly queue: Queue<NotificationJobData>,
  ) {}

  @Cron(CronExpression.EVERY_5_SECONDS, { name: 'outbox-dispatch', waitForCompletion: true })
  async dispatchPending() {
    const pending = await this.outboxRepository.findPending(OUTBOX_BATCH_SIZE);
    for (const event of pending) {
      try {
        // Reuse the job ID if the queue accepted the job before we could mark the row published.
        await this.queue.add(event.type, { outboxEventId: event.id }, { jobId: event.id });
        await this.outboxRepository.markPublished(event.id);
      } catch {
        this.logger.warn(`Outbox event ${event.id} is still pending. Dispatch will retry.`);
        break;
      }
    }
  }
}
