import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaService } from '../src/database/prisma.service.js';
import { OutboxDispatcherService } from '../src/outbox/outbox-dispatcher.service.js';
import { NOTIFICATION_QUEUE } from '../src/outbox/outbox.constants.js';
import { OutboxRepository } from '../src/outbox/outbox.repository.js';

const first = { id: '00000000-0000-4000-8000-000000000001', type: 'EVENT_RESCHEDULED' };
const second = { id: '00000000-0000-4000-8000-000000000002', type: 'EVENT_RESCHEDULED' };

describe('OutboxDispatcherService', () => {
  const prismaOutbox = { findMany: vi.fn(), updateMany: vi.fn() };
  const queue = { add: vi.fn() };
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

  it('reuses the job ID when the database write fails after enqueue', async () => {
    prismaOutbox.updateMany.mockRejectedValueOnce(new Error('Database unavailable'));

    await dispatcher.dispatchPending();
    await dispatcher.dispatchPending();

    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(queue.add.mock.calls[1]).toEqual(queue.add.mock.calls[0]);
    expect(prismaOutbox.updateMany).toHaveBeenCalledTimes(2);
  });
});
