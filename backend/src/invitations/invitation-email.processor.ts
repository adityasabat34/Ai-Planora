import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { MailError } from '@nestjs/mail';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { isUUID } from 'class-validator';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationEventType } from '../generated/prisma/client.js';
import { getInvitationIdFromPayload } from '../outbox/invitation.payload.js';
import { INVITATION_EMAIL_QUEUE, type OutboxJobData } from '../outbox/outbox.constants.js';
import { InvitationMailService } from './invitation-mail.service.js';
import { InvitationsRepository } from './invitations.repository.js';

@Processor(INVITATION_EMAIL_QUEUE)
export class InvitationEmailProcessor extends WorkerHost {
  private readonly logger = new Logger(InvitationEmailProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly invitationsRepository: InvitationsRepository,
    private readonly invitationMail: InvitationMailService,
  ) {
    super();
  }

  @OnWorkerEvent('error')
  logWorkerError(error: Error) {
    this.logger.error(error.message);
  }

  async process(job: Job<OutboxJobData>, token?: string): Promise<void> {
    const { EVENT_INVITATION_CREATED } = NotificationEventType;
    const outboxEventId = job.data?.outboxEventId;
    if (job.name !== EVENT_INVITATION_CREATED || !isUUID(outboxEventId)) {
      throw new UnrecoverableError('Invalid invitation email job');
    }

    const event = await this.prisma.outboxEvent.findUnique({
      where: { id: outboxEventId },
      select: { type: true, payload: true },
    });
    if (event?.type !== EVENT_INVITATION_CREATED) {
      throw new UnrecoverableError('Invitation outbox event is missing or has an unexpected type');
    }
    const invitationId = getInvitationIdFromPayload(event.payload);
    if (!invitationId) throw new UnrecoverableError('Invalid invitation outbox payload');

    const attempt = await this.invitationsRepository.claimEmailAttempt(invitationId);
    if (!attempt) return;
    if (attempt.retryAt) {
      // A stalled job can return while its earlier delivery attempt still holds the database lease.
      await job.moveToDelayed(Math.max(attempt.retryAt.getTime(), Date.now() + 1_000), token);
      throw new DelayedError();
    }

    try {
      await this.invitationMail.deliver(invitationId, attempt.inviteeEmail);
    } catch (error) {
      await this.invitationsRepository.finishEmailAttempt(invitationId, attempt.reservedUntil, new Date());
      // Transport errors can contain the recipient address. Keep failed job details generic.
      if (error instanceof MailError && error.permanent) {
        throw new UnrecoverableError('Invitation email was permanently rejected');
      }
      throw new Error('Invitation email delivery failed');
    }
    await this.invitationsRepository.finishEmailAttempt(invitationId, attempt.reservedUntil, null);
  }
}
