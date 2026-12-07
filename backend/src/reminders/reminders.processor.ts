import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { isUUID } from 'class-validator';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationEventType } from '../generated/prisma/client.js';
import { REMINDER_QUEUE, type OutboxJobData } from '../outbox/outbox.constants.js';
import { RemindersRepository } from './reminders.repository.js';

const { REMINDER_DUE } = NotificationEventType;

@Processor(REMINDER_QUEUE)
export class RemindersProcessor extends WorkerHost {
  private readonly logger = new Logger(RemindersProcessor.name);

  constructor(private readonly prisma: PrismaService, private readonly reminders: RemindersRepository) {
    super();
  }

  @OnWorkerEvent('error')
  logWorkerError(error: Error) {
    this.logger.error(error.message);
  }

  async process(job: Job<OutboxJobData>, token?: string): Promise<void> {
    const outboxEventId = job.data?.outboxEventId;
    if (job.name !== REMINDER_DUE || !isUUID(outboxEventId)) throw new UnrecoverableError('Invalid reminder job');

    const event = await this.prisma.outboxEvent.findUnique({
      where: { id: outboxEventId }, select: { type: true, payload: true },
    });
    if (event?.type !== REMINDER_DUE) throw new UnrecoverableError('Invalid reminder outbox event');
    const { payload } = event;
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new UnrecoverableError('Invalid reminder payload');
    }
    const { reminderId, revision } = payload;
    if (typeof reminderId !== 'string' || !isUUID(reminderId)
      || typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1 || revision > 2_147_483_647) {
      throw new UnrecoverableError('Invalid reminder payload');
    }

    const dueAt = await this.reminders.withUtcTransaction(async tx => {
      const reminder = await this.reminders.lockReminder(tx, reminderId);
      if (!reminder || reminder.revision !== revision || reminder.deliveredAt !== null) return;

      const now = new Date();
      if (reminder.dueAt > now) return reminder.dueAt.getTime();

      await tx.notification.createMany({
        data: {
          recipientId: reminder.userId, outboxEventId, type: REMINDER_DUE, title: 'Reminder', body: reminder.message,
        },
        skipDuplicates: true,
      });
      await tx.reminder.update({ where: { id: reminderId }, data: { deliveredAt: now }, select: { id: true } });
    });

    if (dueAt !== undefined) {
      await job.moveToDelayed(dueAt, token);
      throw new DelayedError();
    }
  }
}
