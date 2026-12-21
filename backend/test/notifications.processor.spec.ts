import { Test, type TestingModule } from '@nestjs/testing';
import { UnrecoverableError, type Job } from 'bullmq';
import { PrismaService } from '../src/database/prisma.service.js';
import { InvitationStatus, NotificationEventType, Prisma } from '../src/generated/prisma/client.js';
import { InvitationsRepository } from '../src/invitations/invitations.repository.js';
import { InvitationsService } from '../src/invitations/invitations.service.js';
import { NotificationsProcessor } from '../src/notifications/notifications.processor.js';
import type { OutboxJobData } from '../src/outbox/outbox.constants.js';

const { EVENT_INVITATION_CREATED, EVENT_INVITATION_RESPONDED, EVENT_RESCHEDULED } = NotificationEventType;
const { ACCEPTED, DECLINED, PENDING } = InvitationStatus;
const invitationId = '8e35472b-9995-44d2-acad-ad16283955cf';
const outboxEventId = invitationId;
const inviteeUserId = '72c593fc-8581-4d5f-ab50-43300cc7ad77';
const event = {
  id: '4b60ef0d-cc26-45d3-8eae-5de727d1a706', title: 'Weekend Plan',
  ownerId: '7cd85429-6274-4c34-81fe-1db3a72cd598',
};
const outbox = { type: EVENT_INVITATION_CREATED, payload: { invitationId } };
const job = { name: EVENT_INVITATION_CREATED, data: { outboxEventId } } as Job<OutboxJobData>;

describe('In-app notifications', () => {
  const tx = {
    $queryRaw: vi.fn(), $executeRaw: vi.fn(), notification: { createMany: vi.fn() },
    eventMember: { findMany: vi.fn(), create: vi.fn() }, eventInvitation: { findUnique: vi.fn(), update: vi.fn() },
    outboxEvent: { create: vi.fn() },
  };
  const findOutbox = vi.fn();
  const transaction = vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx));
  let module: TestingModule;
  let processor: NotificationsProcessor;
  let invitations: InvitationsService;

  beforeAll(async () => {
    module = await Test.createTestingModule({ providers: [
      NotificationsProcessor, InvitationsService, InvitationsRepository,
      { provide: PrismaService, useValue: { $transaction: transaction, outboxEvent: { findUnique: findOutbox } } },
    ] }).compile();
    processor = module.get(NotificationsProcessor);
    invitations = module.get(InvitationsService);
  });

  beforeEach(() => {
    vi.resetAllMocks();
    findOutbox.mockResolvedValue(outbox);
  });

  afterAll(async () => { await module?.close(); });

  it('saves the invitation notification for the linked recipient with duplicate protection', async () => {
    const createdAt = new Date();
    tx.$queryRaw.mockResolvedValueOnce([event]).mockResolvedValueOnce([{ inviteeUserId, createdAt }]);

    await processor.process(job);

    expect(findOutbox).toHaveBeenCalledExactlyOnceWith({
      where: { id: outboxEventId }, select: { type: true, payload: true },
    });
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    expect(tx.$queryRaw).toHaveBeenNthCalledWith(1, expect.any(Array), invitationId);
    expect(tx.$queryRaw).toHaveBeenNthCalledWith(2, expect.any(Array), invitationId, 'PENDING');
    expect(tx.notification.createMany).toHaveBeenCalledExactlyOnceWith({
      data: {
        id: invitationId, recipientId: inviteeUserId, outboxEventId, eventId: event.id, type: EVENT_INVITATION_CREATED, createdAt,
        title: 'New event invitation', body: 'You were invited to “Weekend Plan”. Open your invitations to respond.',
      },
      skipDuplicates: true,
    });
  });

  it.each([
    { reason: 'the invitation is no longer pending', rows: [] },
    { reason: 'there is no linked account', rows: [{ inviteeUserId: null }] },
  ])('skips delivery when $reason', async ({ rows }) => {
    tx.$queryRaw.mockResolvedValueOnce([event]).mockResolvedValueOnce(rows);

    await processor.process(job);

    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });

  it('skips an invitation whose event is unavailable', async () => {
    tx.$queryRaw.mockResolvedValueOnce([]);

    await processor.process(job);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });

  it('still routes reschedule jobs to attendee notifications', async () => {
    findOutbox.mockResolvedValue({ type: EVENT_RESCHEDULED, payload: { eventId: event.id, scheduleVersion: 2 } });
    tx.$queryRaw.mockResolvedValueOnce([{ title: event.title, ownerId: 'event-owner' }]);
    tx.eventMember.findMany.mockResolvedValue([{ userId: inviteeUserId }]);

    await processor.process({ name: EVENT_RESCHEDULED, data: { outboxEventId } } as Job<OutboxJobData>);

    expect(tx.notification.createMany).toHaveBeenCalledExactlyOnceWith({
      data: [expect.objectContaining({ recipientId: inviteeUserId, type: EVENT_RESCHEDULED, eventId: event.id })],
      skipDuplicates: true,
    });
  });

  it.each([
    { type: EVENT_RESCHEDULED, payload: { eventId: event.id, scheduleVersion: 2 } },
    { type: EVENT_INVITATION_CREATED, payload: { invitationId: 'invalid' } },
    { type: EVENT_INVITATION_CREATED, payload: { invitationId: '435a9aa5-1bda-407c-a668-a1679ad7b1c7' } },
  ])('rejects a mismatched or invalid outbox event (%j)', async entry => {
    findOutbox.mockResolvedValue(entry);

    await expect(processor.process(job)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(transaction).not.toHaveBeenCalled();
  });

  describe('Organizer RSVP notifications', () => {
    const schedule = {
      ...event, scheduleVersion: 2, startTime: new Date('2035-01-02T09:00:00Z'), endTime: new Date('2035-01-02T10:00:00Z'),
    };
    const pending = { id: invitationId, eventId: event.id, status: PENDING, expiresAt: schedule.startTime, respondedAt: null };
    const replyOutbox = { type: EVENT_INVITATION_RESPONDED, payload: { invitationId } };
    const replyOutboxEventId = 'c958efcd-a1c8-44df-81a6-30882aa5b67b';
    const replyJob = { name: replyOutbox.type, data: { outboxEventId: replyOutboxEventId } } as Job<OutboxJobData>;

    it.each([ACCEPTED, DECLINED])('records an outbox event when an invitation first becomes %s', async status => {
      const saved = { id: invitationId, status, respondedAt: new Date() };
      tx.$queryRaw.mockResolvedValue([schedule]);
      tx.eventInvitation.findUnique.mockResolvedValueOnce(pending).mockResolvedValueOnce({ ...pending, ...saved });
      tx.eventInvitation.update.mockResolvedValue(saved);
      const response = { status, scheduleVersion: schedule.scheduleVersion };

      expect(await invitations.respond(inviteeUserId, invitationId, response)).toEqual(saved);
      expect(await invitations.respond(inviteeUserId, invitationId, response)).toEqual(saved);

      expect(tx.eventInvitation.update).toHaveBeenCalledTimes(1);
      expect(tx.eventMember.create).toHaveBeenCalledTimes(status === ACCEPTED ? 1 : 0);
      expect(tx.outboxEvent.create).toHaveBeenCalledExactlyOnceWith({ data: replyOutbox, select: { id: true } });
      expect(tx.eventInvitation.update).toHaveBeenCalledBefore(tx.outboxEvent.create);
    });

    it('skips the outbox write for a stale RSVP and propagates a failed outbox write on a current RSVP', async () => {
      tx.$queryRaw.mockResolvedValue([schedule]);
      tx.eventInvitation.findUnique.mockResolvedValue(pending);
      await expect(invitations.respond(inviteeUserId, invitationId, { status: DECLINED, scheduleVersion: 1 }))
        .rejects.toThrow('Event schedule changed');
      expect(tx.outboxEvent.create).not.toHaveBeenCalled();

      const failure = new Error('Outbox write failed');
      tx.outboxEvent.create.mockRejectedValue(failure);
      await expect(invitations.respond(inviteeUserId, invitationId, { status: DECLINED, scheduleVersion: 2 })).rejects.toBe(failure);
    });

    it.each([
      { status: ACCEPTED, verb: 'accepted' }, { status: DECLINED, verb: 'declined' },
    ])('notifies the organizer that the invitee $verb', async ({ status, verb }) => {
      findOutbox.mockResolvedValue(replyOutbox);
      tx.$queryRaw.mockResolvedValue([event]);
      tx.eventInvitation.findUnique.mockResolvedValue({ status, invitee: { fullName: 'Riya' } });

      await processor.process(replyJob);

      expect(tx.eventInvitation.findUnique).toHaveBeenCalledExactlyOnceWith({
        where: { id: invitationId, status: { in: [ACCEPTED, DECLINED] } },
        select: { status: true, invitee: { select: { fullName: true } } },
      });
      expect(tx.notification.createMany).toHaveBeenCalledExactlyOnceWith({
        data: {
          recipientId: event.ownerId, eventId: event.id, outboxEventId: replyOutboxEventId, type: EVENT_INVITATION_RESPONDED,
          title: `Invitation ${verb}`, body: `Riya ${verb} your invitation to “Weekend Plan”.`,
        },
        skipDuplicates: true,
      });
    });

    it('skips delivery when the reply is unavailable', async () => {
      findOutbox.mockResolvedValue(replyOutbox);
      tx.$queryRaw.mockResolvedValue([event]);
      tx.eventInvitation.findUnique.mockResolvedValue(null);

      await processor.process(replyJob);

      expect(tx.notification.createMany).not.toHaveBeenCalled();
    });
  });
});
