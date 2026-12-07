import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaService } from '../src/database/prisma.service.js';
import { OutboxDispatcherService } from '../src/outbox/outbox-dispatcher.service.js';
import { EVENT_ALERT_QUEUE, INVITATION_EMAIL_QUEUE, NOTIFICATION_QUEUE, REMINDER_QUEUE } from '../src/outbox/outbox.constants.js';
import { OutboxRepository } from '../src/outbox/outbox.repository.js';

const first = { id: '00000000-0000-4000-8000-000000000001', type: 'EVENT_RESCHEDULED' };
const second = { id: '00000000-0000-4000-8000-000000000002', type: 'EVENT_RESCHEDULED' };
const invitation = { id: '00000000-0000-4000-8000-000000000003', type: 'EVENT_INVITATION_CREATED' };

describe('OutboxDispatcherService', () => {
  const prismaOutbox = { findMany: vi.fn(), updateMany: vi.fn() };
  const queue = { add: vi.fn() };
  const emailQueue = { add: vi.fn() };
  const alertQueue = { add: vi.fn() };
  const reminderQueue = { add: vi.fn() };
  let module: TestingModule;
  let dispatcher: OutboxDispatcherService;

  beforeEach(async () => {
    vi.resetAllMocks();
    prismaOutbox.findMany.mockResolvedValue([first]);
    prismaOutbox.updateMany.mockResolvedValue({ count: 1 });
    queue.add.mockResolvedValue(undefined);

    module = await Test.createTestingModule({
      providers: [
        OutboxDispatcherService,
        OutboxRepository,
        { provide: PrismaService, useValue: { outboxEvent: prismaOutbox } },
        { provide: getQueueToken(NOTIFICATION_QUEUE), useValue: queue },
        { provide: getQueueToken(INVITATION_EMAIL_QUEUE), useValue: emailQueue },
        { provide: getQueueToken(EVENT_ALERT_QUEUE), useValue: alertQueue },
        { provide: getQueueToken(REMINDER_QUEUE), useValue: reminderQueue },
      ],
    }).compile();
    dispatcher = module.get(OutboxDispatcherService);
  });

  afterEach(async () => {
    await module.close();
  });

  it('loads a bounded batch of pending rows and publishes each after enqueue succeeds', async () => {
    prismaOutbox.findMany.mockResolvedValue([first, second]);

    await dispatcher.dispatchPending();

    expect(prismaOutbox.findMany).toHaveBeenCalledExactlyOnceWith({
      where: { publishedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 100,
      select: { id: true, type: true },
    });
    expect(queue.add.mock.calls).toEqual([
      [first.type, { outboxEventId: first.id }, { jobId: first.id }],
      [second.type, { outboxEventId: second.id }, { jobId: second.id }],
    ]);
    expect(prismaOutbox.updateMany.mock.calls).toEqual([
      [{ where: { id: first.id, publishedAt: null }, data: { publishedAt: expect.any(Date) } }],
      [{ where: { id: second.id, publishedAt: null }, data: { publishedAt: expect.any(Date) } }],
    ]);
    expect(queue.add.mock.invocationCallOrder[0]).toBeLessThan(prismaOutbox.updateMany.mock.invocationCallOrder[0]);
    expect(queue.add.mock.invocationCallOrder[1]).toBeLessThan(prismaOutbox.updateMany.mock.invocationCallOrder[1]);
  });

  it('leaves the batch pending if Redis rejects the first job', async () => {
    prismaOutbox.findMany.mockResolvedValue([first, second]);
    queue.add.mockRejectedValueOnce(new Error('Redis unavailable'));

    await dispatcher.dispatchPending();

    expect(queue.add).toHaveBeenCalledExactlyOnceWith(first.type, { outboxEventId: first.id }, { jobId: first.id });
    expect(prismaOutbox.updateMany).not.toHaveBeenCalled();

    await dispatcher.dispatchPending();

    expect(prismaOutbox.updateMany).toHaveBeenCalledTimes(2);
  });

  it.each(['email', 'in-app'])('leaves the invitation pending if its %s enqueue fails and reuses both job IDs', async delivery => {
    prismaOutbox.findMany.mockResolvedValueOnce([first, invitation]).mockResolvedValueOnce([invitation]);
    if (delivery === 'email') {
      emailQueue.add.mockRejectedValueOnce(new Error('Email enqueue failed'));
    } else {
      queue.add.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('In-app enqueue failed'));
    }

    await dispatcher.dispatchPending();
    expect(prismaOutbox.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: first.id, publishedAt: null }, data: { publishedAt: expect.any(Date) },
    });

    await dispatcher.dispatchPending();
    const job = [invitation.type, { outboxEventId: invitation.id }, { jobId: invitation.id }];
    expect(emailQueue.add.mock.calls).toEqual([job, job]);
    expect(queue.add.mock.calls).toEqual([
      [first.type, { outboxEventId: first.id }, { jobId: first.id }], job, job,
    ]);
    expect(prismaOutbox.updateMany).toHaveBeenCalledTimes(2);
    expect(prismaOutbox.updateMany).toHaveBeenLastCalledWith({
      where: { id: invitation.id, publishedAt: null }, data: { publishedAt: expect.any(Date) },
    });
    expect(emailQueue.add.mock.invocationCallOrder[1]).toBeLessThan(prismaOutbox.updateMany.mock.invocationCallOrder[1]);
    expect(queue.add.mock.invocationCallOrder[2]).toBeLessThan(prismaOutbox.updateMany.mock.invocationCallOrder[1]);
  });

  it('reuses the job ID when the database write fails after enqueue', async () => {
    prismaOutbox.updateMany.mockRejectedValueOnce(new Error('Database unavailable'));

    await dispatcher.dispatchPending();
    await dispatcher.dispatchPending();

    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(queue.add.mock.calls[1]).toEqual(queue.add.mock.calls[0]);
    expect(prismaOutbox.updateMany).toHaveBeenCalledTimes(2);
  });

  it('queues an RSVP notification for in-app delivery', async () => {
    const rsvp = { id: '00000000-0000-4000-8000-000000000004', type: 'EVENT_INVITATION_RESPONDED' };
    prismaOutbox.findMany.mockResolvedValue([rsvp]);

    await dispatcher.dispatchPending();

    expect(queue.add).toHaveBeenCalledExactlyOnceWith(rsvp.type, { outboxEventId: rsvp.id }, { jobId: rsvp.id });
    expect(emailQueue.add).not.toHaveBeenCalled();
    expect(prismaOutbox.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: rsvp.id, publishedAt: null }, data: { publishedAt: expect.any(Date) },
    });
  });

  it('queues an event alert on its own queue', async () => {
    const alert = { id: '00000000-0000-4000-8000-000000000005', type: 'EVENT_ALERT_DUE' };
    prismaOutbox.findMany.mockResolvedValue([alert]);

    await dispatcher.dispatchPending();

    expect(alertQueue.add).toHaveBeenCalledExactlyOnceWith(alert.type, { outboxEventId: alert.id }, { jobId: alert.id });
    expect(queue.add).not.toHaveBeenCalled();
    expect(emailQueue.add).not.toHaveBeenCalled();
    expect(prismaOutbox.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: alert.id, publishedAt: null }, data: { publishedAt: expect.any(Date) },
    });
  });

  it('queues a reminder on its own queue with a stable job ID', async () => {
    const reminder = { id: '00000000-0000-4000-8000-000000000006', type: 'REMINDER_DUE' };
    prismaOutbox.findMany.mockResolvedValue([reminder]);

    await dispatcher.dispatchPending();

    expect(reminderQueue.add).toHaveBeenCalledExactlyOnceWith(reminder.type, { outboxEventId: reminder.id }, { jobId: reminder.id });
    expect(alertQueue.add).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(emailQueue.add).not.toHaveBeenCalled();
    expect(prismaOutbox.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: reminder.id, publishedAt: null }, data: { publishedAt: expect.any(Date) },
    });
  });
});
