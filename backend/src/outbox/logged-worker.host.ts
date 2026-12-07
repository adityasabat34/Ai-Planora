import { OnWorkerEvent, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { DelayedError, type Job } from 'bullmq';
import type { OutboxJobData } from './outbox.constants.js';

function errorDetails(error: Error) {
  const code = 'code' in error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
    ? ` code=${error.code}` : '';
  return `${error.name}${code}`;
}

export abstract class LoggedWorkerHost extends WorkerHost {
  protected readonly logger: Logger;

  protected constructor(queueName: string) {
    super();
    this.logger = new Logger(`BullMQ:${queueName}`);
  }

  @OnWorkerEvent('ready')
  logReady() {
    this.logger.log('Worker ready');
  }

  @OnWorkerEvent('active')
  logActive(job: Job<OutboxJobData>) {
    this.logger.log(`${job.name} jobId=${job.id} state=active attempt=${job.attemptsMade + 1}`);
  }

  @OnWorkerEvent('completed')
  logCompleted(job: Job<OutboxJobData>) {
    this.logger.log(`${job.name} jobId=${job.id} state=completed attemptsMade=${job.attemptsMade}`);
  }

  @OnWorkerEvent('failed')
  logFailed(job: Job<OutboxJobData> | undefined, error: Error) {
    const details = job
      ? `${job.name} jobId=${job.id} attemptsMade=${job.attemptsMade} maxAttempts=${job.opts.attempts ?? 1}`
      : 'Job details unavailable';
    this.logger.warn(`${details} state=attempt-failed error=${errorDetails(error)}`);
  }

  @OnWorkerEvent('stalled')
  logStalled(jobId: string) {
    this.logger.warn(`jobId=${jobId} state=stalled`);
  }

  @OnWorkerEvent('error')
  logWorkerError(error: Error) {
    this.logger.error(`Worker error=${errorDetails(error)}`);
  }

  protected async delayUntil(job: Job<OutboxJobData>, dueAt: number, token?: string): Promise<never> {
    await job.moveToDelayed(dueAt, token);
    this.logger.log(`${job.name} jobId=${job.id} state=delayed until=${new Date(dueAt).toISOString()}`);
    throw new DelayedError();
  }
}
