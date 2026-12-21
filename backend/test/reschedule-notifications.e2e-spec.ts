import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventAlertsProcessor } from '../src/events/event-alerts/event-alerts.processor.js';
import { NotificationEventType, PrismaClient, type Prisma } from '../src/generated/prisma/client.js';
import { NotificationsProcessor } from '../src/notifications/notifications.processor.js';
import { EVENT_ALERT_QUEUE, INVITATION_EMAIL_QUEUE, NOTIFICATION_QUEUE, REMINDER_QUEUE, type OutboxJobData } from '../src/outbox/outbox.constants.js';
import { OutboxModule } from '../src/outbox/outbox.module.js';
import { createRedisQueueOptions } from '../src/outbox/redis-queue.config.js';
import { emailVerifiedAt } from './fixtures/verified-email.js';

const testDatabaseUrl = process.env.PLANORA_TEST_DATABASE_URL;
const testRedisPort = process.env.PLANORA_TEST_REDIS_PORT;
const { EVENT_INVITATION_CREATED, EVENT_RESCHEDULED } = NotificationEventType;

describe.runIf(testDatabaseUrl && testRedisPort)('In-app notifications with Redis and PostgreSQL', () => {
  const ownerId = randomUUID();
  const awaitingIds = [randomUUID(), randomUUID()].sort();
  const reconfirmedId = randomUUID();
  const departedId = randomUUID();
  const pendingId = randomUUID();
  const userIds = [ownerId, ...awaitingIds, reconfirmedId, departedId, pendingId];
  const outboxIds: string[] = [];
  let db: PrismaClient;
  let module: TestingModule;
  let queue: Queue<OutboxJobData>;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: testDatabaseUrl }) });
    await db.user.createMany({ data: userIds.map(id => ({
      id, fullName: 'Notification test user', email: `${id}@example.test`, signInMethod: 'PASSWORD', emailVerifiedAt,
    })) });

    module = await Test.createTestingModule({
      imports: [BullModule.forRoot({
        ...createRedisQueueOptions(new ConfigService({ REDIS_HOST: '127.0.0.1', REDIS_PORT: testRedisPort })),
        prefix: `planora-test-${randomUUID()}`,
      }), OutboxModule],
    }).overrideProvider(PrismaService).useValue(db)
      .overrideProvider(getQueueToken(INVITATION_EMAIL_QUEUE)).useValue({ add: vi.fn() })
      .overrideProvider(getQueueToken(EVENT_ALERT_QUEUE)).useValue({ add: vi.fn() })
      .overrideProvider(getQueueToken(REMINDER_QUEUE)).useValue({ add: vi.fn() })
      .overrideProvider(EventAlertsProcessor).useValue({})
      .compile();
    await module.init();
    queue = module.get(getQueueToken(NOTIFICATION_QUEUE));
    await module.get(NotificationsProcessor).worker.waitUntilReady();
  });

  afterAll(async () => {
    try {
      if (queue) {
        await module.get(NotificationsProcessor).worker.pause();
        await queue.obliterate({ force: true });
      }
    } finally {
      await module?.close();
      try {
        await db?.outboxEvent.deleteMany({ where: { id: { in: outboxIds } } });
        await db?.user.deleteMany({ where: { id: { in: userIds } } });
      } finally {
        await db?.$disconnect();
      }
    }
  });

  function createEvent(scheduleVersion: number, deletedAt: Date | null = null) {
    return db.event.create({ data: {
      ownerId, title: 'Planning session', scheduleVersion, deletedAt,
      startTime: '2035-01-02T09:00:00Z', endTime: '2035-01-02T10:00:00Z',
    } });
  }

  async function enqueueNotification(type: NotificationEventType, payload: Prisma.InputJsonObject, id: string = randomUUID()) {
    await db.outboxEvent.create({ data: { id, type, payload } });
    outboxIds.push(id);
    const job = await queue.add(type, { outboxEventId: id }, { jobId: id });
    return { id, job };
  }

  function enqueueReschedule(eventId: string, scheduleVersion: number) {
    return enqueueNotification(EVENT_RESCHEDULED, { eventId, scheduleVersion });
  }

  function savedNotifications(outboxEventId: string) {
    return db.notification.findMany({ where: { outboxEventId }, orderBy: { recipientId: 'asc' } });
  }

  it('saves one notification for a linked invitee and skips expired, answered, and unlinked invitations', async () => {
    const event = await createEvent(1);
    const invitations = await db.eventInvitation.createManyAndReturn({ data: [
      { eventId: event.id, inviteeEmail: `${pendingId}@example.test`, inviteeUserId: pendingId, expiresAt: event.startTime },
      { eventId: event.id, inviteeEmail: `${departedId}@example.test`, inviteeUserId: departedId, expiresAt: new Date(0) },
      { eventId: event.id, inviteeEmail: `${reconfirmedId}@example.test`, inviteeUserId: reconfirmedId, expiresAt: event.startTime, status: 'ACCEPTED' },
      { eventId: event.id, inviteeEmail: 'unlinked@example.test', inviteeUserId: null, expiresAt: event.startTime },
    ], select: { id: true, inviteeUserId: true } });
    expect(invitations).toHaveLength(4);

    for (const invite of invitations) {
      const { id, job } = await enqueueNotification(EVENT_INVITATION_CREATED, { invitationId: invite.id }, invite.id);
      await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
      if (invite.inviteeUserId === pendingId) {
        const saved = await savedNotifications(id);
        expect(saved).toMatchObject([{ recipientId: pendingId, eventId: event.id, type: EVENT_INVITATION_CREATED }]);
        await job.retry('completed');
        await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
        expect(await savedNotifications(id)).toEqual(saved);
      } else {
        expect(await savedNotifications(id)).toEqual([]);
      }
    }
  });

  it('notifies only attendees who still need to reply and preserves their notifications on replay', async () => {
    const event = await createEvent(3);
    await db.eventMember.createMany({ data: [
      ...awaitingIds.map((userId, index) => ({ eventId: event.id, userId, confirmedScheduleVersion: index + 1 })),
      { eventId: event.id, userId: reconfirmedId, confirmedScheduleVersion: 3 },
    ] });
    await db.eventInvitation.createMany({ data: ([
      { inviteeUserId: departedId, status: 'ACCEPTED' },
      { inviteeUserId: pendingId, status: 'PENDING' },
    ] as const).map(({ inviteeUserId, status }) => ({
      eventId: event.id, inviteeUserId, status,
      inviteeEmail: `${inviteeUserId}@example.test`, expiresAt: event.startTime,
    })) });

    // A job can run before the dispatcher writes publishedAt.
    const { id, job } = await enqueueReschedule(event.id, 3);
    await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
    const notifications = await savedNotifications(id);
    expect(notifications.map(notification => notification.recipientId)).toEqual(awaitingIds);
    expect(notifications[0]).toMatchObject({
      eventId: event.id, type: EVENT_RESCHEDULED, title: 'Event rescheduled', body: expect.stringContaining(event.title),
    });

    await db.notification.updateMany({ where: { outboxEventId: id }, data: { readAt: new Date() } });
    const readNotifications = await savedNotifications(id);
    await job.retry('completed');
    await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
    expect(await savedNotifications(id)).toEqual(readNotifications);
  });

  it('completes superseded and deleted event jobs without creating notifications', async () => {
    const stale = await createEvent(3);
    const deleted = await createEvent(2, new Date());
    await db.eventMember.createMany({ data: [stale, deleted].map(event => ({
      eventId: event.id, userId: awaitingIds[0]!, confirmedScheduleVersion: 1,
    })) });

    for (const event of [stale, deleted]) {
      const { id, job } = await enqueueReschedule(event.id, 2);
      await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
      expect(await savedNotifications(id)).toEqual([]);
    }
  });

  it('waits for an in-flight reconfirmation before checking membership', async () => {
    const event = await createEvent(2);
    const userId = awaitingIds[0]!;
    await db.eventMember.create({ data: { eventId: event.id, userId, confirmedScheduleVersion: 1 } });

    const { id, job } = await db.$transaction(async tx => {
      // Take the event lock before saving the reply, just as the RSVP flow does.
      const [backend] = await tx.$queryRaw<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid FROM "Event" WHERE "id" = ${event.id}::uuid FOR NO KEY UPDATE`;
      await tx.eventMember.update({
        where: { eventId_userId: { eventId: event.id, userId } }, data: { confirmedScheduleVersion: 2 },
      });
      const queued = await enqueueReschedule(event.id, 2);
      // Verify the worker has reached PostgreSQL and is waiting on this transaction.
      await vi.waitFor(async () => {
        const [activity] = await db.$queryRaw<{ blocked: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${backend!.pid}::integer = ANY(pg_blocking_pids(pid))) AS blocked`;
        expect(activity?.blocked).toBe(true);
      }, { timeout: 2_500 });
      return queued;
    });

    await vi.waitFor(async () => expect(await job.getState()).toBe('completed'));
    expect(await savedNotifications(id)).toEqual([]);
  });

  it('fails malformed outbox data without using up the retry budget', async () => {
    const { id, job } = await enqueueReschedule('invalid event ID', 2);
    await vi.waitFor(async () => expect(await job.getState()).toBe('failed'));
    expect(await queue.getJob(id)).toMatchObject({ attemptsMade: 1, failedReason: 'Invalid reschedule outbox payload' });
    expect(await savedNotifications(id)).toEqual([]);
  });
});
