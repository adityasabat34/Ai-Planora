import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { DelayedError, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventAlertsProcessor } from '../src/events/event-alerts/event-alerts.processor.js';
import { NotificationEventType } from '../src/generated/prisma/client.js';
import { EVENT_ALERT_QUEUE } from '../src/outbox/outbox.constants.js';

const { EVENT_ALERT_DUE } = NotificationEventType;
const outboxEventId = 'afc4e4d4-2d1c-4378-9aba-c13d5b3aaf2d';
const alertId = '8e35472b-9995-44d2-acad-ad16283955cf';
const userId = '72c593fc-8581-4d5f-ab50-43300cc7ad77';
const event = {
  id: '4b60ef0d-cc26-45d3-8eae-5de727d1a706', ownerId: '7cd85429-6274-4c34-81fe-1db3a72cd598', title: 'Weekend Plan',
  startTime: new Date('2035-01-02T09:00:00Z'), scheduleVersion: 2,
};
const alert = { userId, offsetMinutes: 30, lastDeliveredScheduleVersion: null };
const schedule = { eventId: event.id, scheduleVersion: event.scheduleVersion };
const target = { alertId, revision: 1 };

describe('Event alert jobs', () => {
  const findOutbox = vi.fn();
  const readStart = vi.fn();
  const findAlerts = vi.fn();
  const addBulk = vi.fn();
  const moveToDelayed = vi.fn();
  const tx = {
    $queryRaw: vi.fn(), eventMember: { findUnique: vi.fn() },
    eventAlert: { findUnique: vi.fn(), update: vi.fn() }, notification: { createMany: vi.fn() },
  };
  const transaction = vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx));
  let module: TestingModule;
  let worker: EventAlertsProcessor;

  beforeAll(async () => {
    module = await Test.createTestingModule({ providers: [
      EventAlertsProcessor,
      { provide: getQueueToken(EVENT_ALERT_QUEUE), useValue: { addBulk } },
      { provide: PrismaService, useValue: {
        outboxEvent: { findUnique: findOutbox }, $queryRaw: readStart,
        eventAlert: { findMany: findAlerts }, $transaction: transaction,
      } },
    ] }).compile();
    worker = module.get(EventAlertsProcessor);
  });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2035-01-02T08:30:00Z'));
    findOutbox.mockResolvedValue({ type: EVENT_ALERT_DUE, payload: { ...schedule, ...target } });
    tx.$queryRaw.mockResolvedValue([event]);
    tx.eventMember.findUnique.mockResolvedValue({ userId });
    tx.eventAlert.findUnique.mockResolvedValue(alert);
    tx.notification.createMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => vi.useRealTimers());
  afterAll(async () => { await module?.close(); });

  function job(delivery?: typeof target) {
    return {
      name: EVENT_ALERT_DUE, data: { outboxEventId, target: delivery }, moveToDelayed,
    } as unknown as Parameters<EventAlertsProcessor['process']>[0];
  }

  it('delays an early job until the current event starts minus the offset', async () => {
    vi.setSystemTime(new Date('2035-01-02T08:00:00Z'));

    await expect(worker.process(job(), 'worker-token')).rejects.toBeInstanceOf(DelayedError);

    expect(moveToDelayed).toHaveBeenCalledExactlyOnceWith(Date.parse('2035-01-02T08:30:00Z'), 'worker-token');
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });

  it('delivers once for the current alert revision and event schedule', async () => {
    tx.eventAlert.findUnique.mockResolvedValueOnce(alert).mockResolvedValueOnce({ ...alert, lastDeliveredScheduleVersion: 2 });

    await worker.process(job());
    await worker.process(job());

    expect(tx.notification.createMany).toHaveBeenCalledExactlyOnceWith({
      data: {
        recipientId: userId, outboxEventId, eventId: event.id, type: EVENT_ALERT_DUE,
        title: 'Upcoming event', body: 'Your alert for “Weekend Plan” is due.',
      },
      skipDuplicates: true,
    });
    expect(tx.eventAlert.update).toHaveBeenCalledExactlyOnceWith({
      where: { id: alertId }, data: { lastDeliveredScheduleVersion: 2 }, select: { id: true },
    });
  });

  it.each(['canceled event', 'changed schedule', 'deleted or edited alert', 'departed member', 'event already started'])(
    'skips delivery for a %s', async reason => {
      if (reason === 'canceled event') tx.$queryRaw.mockResolvedValue([]);
      if (reason === 'changed schedule') tx.$queryRaw.mockResolvedValue([{ ...event, scheduleVersion: 3 }]);
      if (reason === 'deleted or edited alert') tx.eventAlert.findUnique.mockResolvedValue(null);
      if (reason === 'departed member') tx.eventMember.findUnique.mockResolvedValue(null);
      if (reason === 'event already started') vi.setSystemTime(event.startTime);

      await worker.process(job());

      expect(tx.notification.createMany).not.toHaveBeenCalled();
      expect(moveToDelayed).not.toHaveBeenCalled();
    },
  );

  it('uses the new start time to queue delayed jobs for rescheduled alerts', async () => {
    const movedStart = new Date('2035-01-02T10:00:00Z');
    findOutbox.mockResolvedValue({ type: EVENT_ALERT_DUE, payload: schedule });
    readStart.mockResolvedValue([{ startTime: movedStart }]);
    findAlerts.mockResolvedValue([{ id: alertId, revision: 1, offsetMinutes: 30 }]);

    await worker.process(job());
    await worker.process(job());

    const queued = {
      name: EVENT_ALERT_DUE,
      data: { outboxEventId, target },
      opts: { jobId: `${outboxEventId}-${alertId}-1`, delay: 60 * 60 * 1_000 },
    };
    expect(addBulk.mock.calls).toEqual([[[queued]], [[queued]]]);
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });

  it('uses the selected alert on a rescheduled delivery job', async () => {
    findOutbox.mockResolvedValue({ type: EVENT_ALERT_DUE, payload: schedule });

    await worker.process(job(target));

    expect(tx.eventAlert.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: target.alertId, eventId: event.id, revision: target.revision },
    }));
    expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
    expect(addBulk).not.toHaveBeenCalled();
  });

  it('fails invalid jobs before trying to schedule or deliver', async () => {
    findOutbox.mockResolvedValue({ type: EVENT_ALERT_DUE, payload: { ...schedule, alertId, revision: 0 } });
    await expect(worker.process(job())).rejects.toBeInstanceOf(UnrecoverableError);
    expect(transaction).not.toHaveBeenCalled();
    expect(addBulk).not.toHaveBeenCalled();
  });
});
