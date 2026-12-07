import { Test, type TestingModule } from '@nestjs/testing';
import { DelayedError, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../src/database/prisma.service.js';
import { NotificationEventType } from '../src/generated/prisma/client.js';
import { RemindersProcessor } from '../src/reminders/reminders.processor.js';
import { RemindersRepository } from '../src/reminders/reminders.repository.js';

const { REMINDER_DUE } = NotificationEventType;
const outboxEventId = 'afc4e4d4-2d1c-4378-9aba-c13d5b3aaf2d';
const reminder = {
  id: '8e35472b-9995-44d2-acad-ad16283955cf', userId: '72c593fc-8581-4d5f-ab50-43300cc7ad77',
  message: 'Pay the electricity bill', dueAt: new Date('2035-01-03T13:30:00Z'), revision: 1, deliveredAt: null,
};
const outbox = { type: REMINDER_DUE, payload: { reminderId: reminder.id, revision: reminder.revision } };

describe('Reminder delivery', () => {
  const findOutbox = vi.fn();
  const moveToDelayed = vi.fn();
  const tx = {
    $queryRaw: vi.fn(), $executeRaw: vi.fn(), reminder: { update: vi.fn() }, notification: { createMany: vi.fn() },
  };
  const transaction = vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx));
  const job = { name: REMINDER_DUE, data: { outboxEventId }, moveToDelayed } as unknown as Parameters<RemindersProcessor['process']>[0];
  let module: TestingModule;
  let processor: RemindersProcessor;

  beforeAll(async () => {
    module = await Test.createTestingModule({ providers: [
      RemindersProcessor, RemindersRepository,
      { provide: PrismaService, useValue: { outboxEvent: { findUnique: findOutbox }, $transaction: transaction } },
    ] }).compile();
    processor = module.get(RemindersProcessor);
  });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(reminder.dueAt);
    findOutbox.mockResolvedValue(outbox);
    tx.$queryRaw.mockResolvedValue([reminder]);
  });

  afterEach(() => vi.useRealTimers());
  afterAll(async () => { await module?.close(); });

  it('delays a job until the stored due time', async () => {
    vi.setSystemTime(new Date(reminder.dueAt.getTime() - 60_000));

    await expect(processor.process(job, 'worker-token')).rejects.toBeInstanceOf(DelayedError);

    expect(moveToDelayed).toHaveBeenCalledExactlyOnceWith(reminder.dueAt.getTime(), 'worker-token');
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });

  it('saves the latest message for the owner and records delivery once', async () => {
    const edited = { ...reminder, message: 'Pay the water bill' };
    tx.$queryRaw.mockResolvedValueOnce([edited]).mockResolvedValueOnce([{ ...edited, deliveredAt: reminder.dueAt }]);

    await processor.process(job);
    await processor.process(job);

    expect(tx.notification.createMany).toHaveBeenCalledExactlyOnceWith({
      data: { recipientId: reminder.userId, outboxEventId, type: REMINDER_DUE, title: 'Reminder', body: edited.message },
      skipDuplicates: true,
    });
    expect(tx.reminder.update).toHaveBeenCalledExactlyOnceWith({
      where: { id: reminder.id }, data: { deliveredAt: reminder.dueAt }, select: { id: true },
    });
  });

  it.each([
    { reason: 'deleted reminders', rows: [] },
    { reason: 'superseded revisions', rows: [{ ...reminder, revision: 2 }] },
  ])('skips $reason without delivering or requeueing', async ({ rows }) => {
    tx.$queryRaw.mockResolvedValue(rows);

    await processor.process(job);

    expect(tx.notification.createMany).not.toHaveBeenCalled();
    expect(moveToDelayed).not.toHaveBeenCalled();
  });

  it('delivers an overdue reminder when the worker catches up', async () => {
    vi.setSystemTime(new Date(reminder.dueAt.getTime() + 3_600_000));

    await processor.process(job);

    expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
    expect(moveToDelayed).not.toHaveBeenCalled();
  });

  it('leaves the reminder pending when saving the notification fails', async () => {
    const failure = new Error('Database temporarily unavailable');
    tx.notification.createMany.mockRejectedValue(failure);

    await expect(processor.process(job)).rejects.toBe(failure);

    expect(tx.reminder.update).not.toHaveBeenCalled();
  });

  it('rejects a malformed reminder event before starting a transaction', async () => {
    findOutbox.mockResolvedValue({ ...outbox, payload: { reminderId: reminder.id, revision: 0 } });

    await expect(processor.process(job)).rejects.toBeInstanceOf(UnrecoverableError);

    expect(transaction).not.toHaveBeenCalled();
  });
});
