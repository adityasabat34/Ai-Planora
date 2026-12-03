import { ConfigService } from '@nestjs/config';
import { MailError, Mailer } from '@nestjs/mail';
import { Test, type TestingModule } from '@nestjs/testing';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { PrismaService } from '../src/database/prisma.service.js';
import { InvitationStatus, NotificationEventType } from '../src/generated/prisma/client.js';
import { InvitationEmailProcessor } from '../src/invitations/invitation-email.processor.js';
import { InvitationMailService } from '../src/invitations/invitation-mail.service.js';
import { InvitationsRepository } from '../src/invitations/invitations.repository.js';
import { InvitationsService } from '../src/invitations/invitations.service.js';
import type { OutboxJobData } from '../src/outbox/outbox.constants.js';

const { EVENT_INVITATION_CREATED } = NotificationEventType;
const invitation = {
  id: '1b2ea88e-eac6-4fce-8534-3f81ee57d07b', eventId: '2f4661fd-af08-4827-864a-35054a69c45e',
  inviteeEmail: 'guest@example.test', status: InvitationStatus.PENDING, respondedAt: null,
  createdAt: new Date('2026-12-03T09:00:00Z'), expiresAt: new Date('2026-12-04T09:00:00Z'),
};
const ownerId = 'eb1d411a-fc72-4f5c-b054-b3a609983b11';
const outbox = { id: invitation.id, type: EVENT_INVITATION_CREATED, payload: { invitationId: invitation.id } };
const frontendUrl = 'https://planora.example.test/register';

describe('Invitation email delivery', () => {
  const tx = {
    $queryRaw: vi.fn(), $executeRaw: vi.fn(), outboxEvent: { upsert: vi.fn() },
    eventInvitation: { findUnique: vi.fn(), create: vi.fn(), updateManyAndReturn: vi.fn(), updateMany: vi.fn() },
  };
  const findOutbox = vi.fn();
  const send = vi.fn();
  const moveToDelayed = vi.fn();
  const transaction = vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx));
  const job = { name: outbox.type, data: { outboxEventId: outbox.id }, moveToDelayed } as unknown as Job<OutboxJobData>;
  const now = invitation.createdAt;
  const reservedUntil = new Date('2026-12-03T09:05:00Z');
  let module: TestingModule;
  let invitations: InvitationsService;
  let worker: InvitationEmailProcessor;

  beforeAll(async () => {
    module = await Test.createTestingModule({ providers: [
      InvitationsService, InvitationsRepository, InvitationEmailProcessor, InvitationMailService,
      { provide: PrismaService, useValue: { $transaction: transaction, outboxEvent: { findUnique: findOutbox } } },
      { provide: Mailer, useValue: { send } },
      { provide: ConfigService, useValue: new ConfigService({ FRONTEND_INVITATION_URL: frontendUrl }) },
    ] }).compile();
    invitations = module.get(InvitationsService);
    worker = module.get(InvitationEmailProcessor);
  });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    tx.$queryRaw.mockResolvedValueOnce([{ startTime: invitation.expiresAt, ownerEmail: 'owner@example.test' }])
      .mockResolvedValueOnce([]);
    tx.eventInvitation.findUnique.mockResolvedValue(null);
    tx.eventInvitation.create.mockResolvedValue(invitation);
    tx.eventInvitation.updateManyAndReturn.mockResolvedValue([{ inviteeEmail: invitation.inviteeEmail }]);
    findOutbox.mockResolvedValue(outbox);
  });

  afterEach(() => vi.useRealTimers());
  afterAll(async () => { await module?.close(); });

  it('saves the invitation and its outbox record in one transaction without sending email', async () => {
    expect(await invitations.create(ownerId, invitation.eventId, invitation.inviteeEmail)).toEqual({ created: true, invitation });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(tx.eventInvitation.create).toHaveBeenCalledBefore(tx.outboxEvent.upsert);
    expect(tx.outboxEvent.upsert).toHaveBeenCalledExactlyOnceWith({
      where: { id: invitation.id }, update: {}, create: outbox, select: { id: true },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('propagates an outbox write failure so the invitation transaction cannot commit', async () => {
    const failure = new Error('Outbox write failed');
    tx.outboxEvent.upsert.mockRejectedValue(failure);

    await expect(invitations.create(ownerId, invitation.eventId, invitation.inviteeEmail)).rejects.toBe(failure);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([now, null])('returns a repeated invitation and records a legacy email only when pending (%s)', async emailRetryAt => {
    tx.eventInvitation.findUnique.mockResolvedValue({ ...invitation, emailRetryAt });

    expect(await invitations.create(ownerId, invitation.eventId, invitation.inviteeEmail)).toEqual({ created: false, invitation });
    expect(tx.eventInvitation.create).not.toHaveBeenCalled();
    expect(tx.outboxEvent.upsert).toHaveBeenCalledTimes(emailRetryAt ? 1 : 0);
    expect(send).not.toHaveBeenCalled();
  });

  it('reads the outbox event, claims an eligible invitation, sends, and clears its lease', async () => {
    await worker.process(job);

    expect(findOutbox).toHaveBeenCalledExactlyOnceWith({ where: { id: outbox.id }, select: { type: true, payload: true } });
    expect(tx.eventInvitation.updateManyAndReturn).toHaveBeenCalledExactlyOnceWith({
      where: { id: invitation.id, status: 'PENDING', expiresAt: { gt: now }, event: { deletedAt: null }, emailRetryAt: { lte: now } },
      data: { emailRetryAt: reservedUntil }, select: { inviteeEmail: true },
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      to: invitation.inviteeEmail, text: expect.stringContaining(frontendUrl),
      idempotencyKey: `invitation-${invitation.id}`, retry: false, signal: expect.any(AbortSignal),
    }));
    expect(tx.eventInvitation.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: invitation.id, emailRetryAt: reservedUntil }, data: { emailRetryAt: null },
    });
  });

  it('skips an invitation without an eligible email to send', async () => {
    tx.eventInvitation.updateManyAndReturn.mockResolvedValue([]);

    await worker.process(job);
    expect(send).not.toHaveBeenCalled();
    expect(moveToDelayed).not.toHaveBeenCalled();
  });

  it('defers a replay while an earlier attempt holds the lease', async () => {
    tx.eventInvitation.updateManyAndReturn.mockResolvedValue([]);
    tx.eventInvitation.findUnique.mockResolvedValue({ emailRetryAt: reservedUntil });

    await expect(worker.process(job, 'worker-token')).rejects.toBeInstanceOf(DelayedError);
    expect(moveToDelayed).toHaveBeenCalledExactlyOnceWith(reservedUntil.getTime(), 'worker-token');
    expect(send).not.toHaveBeenCalled();
  });

  it('releases the lease on temporary failure and reuses the same mail key on retry', async () => {
    send.mockRejectedValueOnce(new MailError('Temporary error for guest@example.test', { permanent: false }));

    await expect(worker.process(job)).rejects.toThrow(/^Invitation email delivery failed$/);
    expect(tx.eventInvitation.updateMany).toHaveBeenCalledWith({
      where: { id: invitation.id, emailRetryAt: reservedUntil }, data: { emailRetryAt: now },
    });

    await worker.process(job);
    expect(send.mock.calls.map(([message]) => message.idempotencyKey)).toEqual(Array(2).fill(`invitation-${invitation.id}`));
  });

  it('fails a permanent mail rejection without spending the remaining BullMQ retries', async () => {
    send.mockRejectedValue(new MailError('Invalid address', { permanent: true }));

    await expect(worker.process(job)).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('leaves the lease in place if recording success fails after the transport accepts the email', async () => {
    tx.eventInvitation.updateMany.mockRejectedValueOnce(new Error('Database unavailable'));

    await expect(worker.process(job)).rejects.toThrow('Database unavailable');
    expect(send).toHaveBeenCalledTimes(1);
    expect(tx.eventInvitation.updateMany).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid outbox data before claiming or sending anything', async () => {
    findOutbox.mockResolvedValue({ ...outbox, payload: { invitationId: 'invalid' } });

    await expect(worker.process(job)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(transaction).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
