import type { INestApplication } from '@nestjs/common';
import { AuthRepository } from '../src/auth/auth.repository.js';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { IncomingMessage, ServerResponse, type Server } from 'node:http';
import { Socket } from 'node:net';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventsModule } from '../src/events/events.module.js';
import { verifiedAuthRepository, verifiedEmailClaims } from './fixtures/verified-email.js';

describe('Personal event alerts', () => {
  const user = {
    id: '72c593fc-8581-4d5f-ab50-43300cc7ad77', fullName: 'Attendee', email: 'attendee@example.test', username: 'attendee',
  };
  const event = {
    id: '4b60ef0d-cc26-45d3-8eae-5de727d1a706', ownerId: '7cd85429-6274-4c34-81fe-1db3a72cd598',
    startTime: new Date('2035-01-02T09:00:00Z'), scheduleVersion: 2,
  };
  const alertId = '8e35472b-9995-44d2-acad-ad16283955cf';
  const findUser = vi.fn();
  const findEvent = vi.fn();
  const updateEvent = vi.fn();
  const createRevision = vi.fn();
  const recordScheduleEvent = vi.fn();
  const updateDeadlines = vi.fn();
  const carryDeliveries = vi.fn();
  const tx = {
    $queryRaw: vi.fn(), eventMember: { findUnique: vi.fn() },
    eventAlert: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    outboxEvent: { create: vi.fn() },
  };
  const transaction = vi.fn((work: ((client: typeof tx) => Promise<unknown>) | Promise<unknown>[]) =>
    typeof work === 'function' ? work(tx) : Promise.all(work),
  );
  let app: INestApplication<Server>;
  let cookie: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [EventsModule] })
      .overrideProvider(AuthRepository).useValue(verifiedAuthRepository)
      .overrideProvider(PrismaService).useValue({
        user: { findUnique: findUser }, event: { findUnique: findEvent, update: updateEvent },
        eventScheduleRevision: { create: createRevision }, eventAlert: { updateMany: carryDeliveries },
        outboxEvent: { create: recordScheduleEvent }, $executeRaw: updateDeadlines, $transaction: transaction,
      })
      .overrideProvider(ConfigService).useValue(new ConfigService({ JWT_ACCESS_SECRET: 'event-alerts-test-secret' }))
      .compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    cookie = `access_token=${await module.get(JwtService).signAsync(verifiedEmailClaims(user.id))}`;
  });

  beforeEach(() => {
    vi.resetAllMocks();
    findUser.mockResolvedValue(user);
    findEvent.mockResolvedValue({ alerts: [] });
    tx.$queryRaw.mockResolvedValue([event]);
    tx.eventMember.findUnique.mockResolvedValue({ userId: user.id });
    tx.eventAlert.findUnique.mockResolvedValue(null);
    tx.eventAlert.upsert.mockResolvedValue({ id: alertId, revision: 1 });
  });

  afterAll(async () => { await app?.close(); });

  function requestEvent(method: 'GET' | 'PUT' | 'DELETE' | 'PATCH', body?: object, accessCookie = cookie, path = `/events/${event.id}/alerts/me`) {
    const request = new IncomingMessage(new Socket());
    request.method = method;
    request.url = path;
    request.headers.cookie = accessCookie;
    if (body) {
      const content = Buffer.from(JSON.stringify(body));
      request.headers['content-type'] = 'application/json';
      request.headers['content-length'] = String(content.length);
      request.push(content);
    }
    request.push(null);
    const response = new ServerResponse(request);
    return new Promise<{ status: number; body: unknown }>(resolve => {
      vi.spyOn(response, 'end').mockImplementation(chunk => {
        resolve({ status: response.statusCode, body: chunk ? JSON.parse(String(chunk)) : undefined });
        return response;
      });
      app.getHttpServer().emit('request', request, response);
    });
  }

  it('shows an alert as off until the caller sets one and scopes the read to their account', async () => {
    expect(await requestEvent('GET')).toEqual({ status: 200, body: { offsetMinutes: null } });
    expect(findEvent).toHaveBeenCalledExactlyOnceWith({
      where: { id: event.id, deletedAt: null, OR: [{ ownerId: user.id }, { members: { some: { userId: user.id, user: { emailVerifiedAt: { not: null } } } } }] },
      select: { alerts: { where: { userId: user.id }, select: { offsetMinutes: true } } },
    });
  });

  it('saves an alert and its delivery request once for identical PUTs', async () => {
    tx.eventAlert.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ offsetMinutes: 30 });
    for (const _ of [1, 2]) {
      expect(await requestEvent('PUT', { offsetMinutes: 30 })).toEqual({ status: 200, body: { offsetMinutes: 30 } });
    }
    expect(tx.eventAlert.upsert).toHaveBeenCalledExactlyOnceWith({
      where: { eventId_userId: { eventId: event.id, userId: user.id } },
      create: { eventId: event.id, userId: user.id, offsetMinutes: 30 },
      update: { offsetMinutes: 30, revision: { increment: 1 }, lastDeliveredScheduleVersion: null },
      select: { id: true, revision: true },
    });
    expect(tx.outboxEvent.create).toHaveBeenCalledExactlyOnceWith({
      data: { type: 'EVENT_ALERT_DUE', payload: { eventId: event.id, scheduleVersion: 2, alertId, revision: 1 } },
      select: { id: true },
    });
    expect(tx.eventAlert.upsert).toHaveBeenCalledBefore(tx.outboxEvent.create);
  });

  it('resets delivery state and schedules the next revision when the organizer changes their alert', async () => {
    tx.$queryRaw.mockResolvedValue([{ ...event, ownerId: user.id }]);
    tx.eventAlert.findUnique.mockResolvedValue({ offsetMinutes: 30 });
    tx.eventAlert.upsert.mockResolvedValue({ id: alertId, revision: 2 });

    expect(await requestEvent('PUT', { offsetMinutes: 15 })).toEqual({ status: 200, body: { offsetMinutes: 15 } });
    expect(tx.eventMember.findUnique).not.toHaveBeenCalled();
    expect(tx.eventAlert.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: { offsetMinutes: 15, revision: { increment: 1 }, lastDeliveredScheduleVersion: null },
    }));
    expect(tx.outboxEvent.create).toHaveBeenCalledWith(expect.objectContaining({
      data: { type: 'EVENT_ALERT_DUE', payload: { eventId: event.id, scheduleVersion: 2, alertId, revision: 2 } },
    }));
  });

  it('rejects alerts whose trigger time has already passed', async () => {
    tx.$queryRaw.mockResolvedValue([{ ...event, startTime: new Date(Date.now() + 60_000) }]);
    expect(await requestEvent('PUT', { offsetMinutes: 30 })).toMatchObject({ status: 409 });
    expect(tx.eventAlert.upsert).not.toHaveBeenCalled();
  });

  it('turns off only the caller’s alert with a repeatable DELETE', async () => {
    for (const _ of [1, 2]) {
      expect(await requestEvent('DELETE')).toEqual({ status: 204, body: undefined });
    }
    expect(tx.eventAlert.deleteMany.mock.calls).toEqual([
      [{ where: { eventId: event.id, userId: user.id } }], [{ where: { eventId: event.id, userId: user.id } }],
    ]);
    expect(tx.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('requires authentication and hides events the caller cannot access', async () => {
    expect(await requestEvent('GET', undefined, '')).toMatchObject({ status: 401 });
    findEvent.mockResolvedValue(null);
    tx.eventMember.findUnique.mockResolvedValue(null);
    expect(await requestEvent('GET')).toMatchObject({ status: 404 });
    expect(await requestEvent('PUT', { offsetMinutes: 30 })).toMatchObject({ status: 404 });
    expect(await requestEvent('DELETE')).toMatchObject({ status: 404 });
    expect(tx.eventAlert.upsert).not.toHaveBeenCalled();
    expect(tx.eventAlert.deleteMany).not.toHaveBeenCalled();
  });

  it.each([{}, { offsetMinutes: 0 }, { offsetMinutes: '30' }, { offsetMinutes: 2.5 }, { offsetMinutes: 30, userId: 'other' }])(
    'rejects invalid or unrecognized fields (%j)', async body => {
      expect(await requestEvent('PUT', body)).toMatchObject({ status: 400 });
      expect(transaction).not.toHaveBeenCalled();
    },
  );

  it.each([
    { field: 'startTime', value: '2035-01-02T09:30:00Z', preservesDelivery: false },
    { field: 'endTime', value: '2035-01-02T11:00:00Z', preservesDelivery: true },
  ])('queues alert rescheduling on an event $field edit', async ({ field, value, preservesDelivery }) => {
    const owned = { ...event, ownerId: user.id, endTime: new Date('2035-01-02T10:00:00Z') };
    findEvent.mockResolvedValue(owned);
    updateEvent.mockResolvedValue({ ...owned, [field]: new Date(value) });

    expect(await requestEvent('PATCH', { [field]: value }, cookie, `/events/${event.id}`)).toMatchObject({ status: 200 });

    expect(recordScheduleEvent).toHaveBeenCalledWith({
      data: { type: 'EVENT_ALERT_DUE', payload: { eventId: event.id, scheduleVersion: 3 } }, select: { id: true },
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(carryDeliveries).toHaveBeenCalledTimes(preservesDelivery ? 1 : 0);
    if (preservesDelivery) {
      expect(carryDeliveries).toHaveBeenCalledWith({
        where: { eventId: event.id, lastDeliveredScheduleVersion: 2 }, data: { lastDeliveredScheduleVersion: 3 },
      });
    }
  });
});
