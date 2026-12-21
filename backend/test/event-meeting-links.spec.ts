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

describe('Event meeting links', () => {
  const owner = {
    id: '11cc53ea-b39f-4933-80f3-4aade578bf91', fullName: 'Organizer', email: 'owner@example.test', username: 'owner',
  };
  const attendee = {
    id: '72c593fc-8581-4d5f-ab50-43300cc7ad77', fullName: 'Attendee', email: 'attendee@example.test', username: 'attendee',
  };
  const newEvent = { title: 'Weekend Plan', startTime: '2035-01-02T09:00:00Z', endTime: '2035-01-02T10:00:00Z' };
  const link = 'https://meet.example.test/weekend-plan?code=123';
  const saved = {
    ...newEvent, id: '4b60ef0d-cc26-45d3-8eae-5de727d1a706', ownerId: owner.id, meetingLink: link,
    startTime: new Date(newEvent.startTime), endTime: new Date(newEvent.endTime),
    scheduleVersion: 2, location: null, privateNote: 'Organizer only',
  };
  const path = `/events/${saved.id}`;
  const outbox = { create: vi.fn() };
  const db = {
    user: { findUnique: vi.fn() }, event: { create: vi.fn(), update: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    eventScheduleRevision: { findUnique: vi.fn() }, outboxEvent: outbox,
  };
  let app: INestApplication<Server>;
  let ownerCookie: string;
  let attendeeCookie: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [EventsModule] })
      .overrideProvider(AuthRepository).useValue(verifiedAuthRepository)
      .overrideProvider(PrismaService).useValue({ ...db, $transaction: (work: (tx: typeof db) => Promise<unknown>) => work(db) })
      .overrideProvider(ConfigService).useValue(new ConfigService({ JWT_ACCESS_SECRET: 'meeting-link-test-secret' }))
      .compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    const jwt = module.get(JwtService);
    ownerCookie = `access_token=${await jwt.signAsync(verifiedEmailClaims(owner.id))}`;
    attendeeCookie = `access_token=${await jwt.signAsync(verifiedEmailClaims(attendee.id))}`;
  });

  beforeEach(() => {
    vi.resetAllMocks();
    db.user.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
      where.id === owner.id ? owner : attendee,
    );
    db.event.findUnique.mockResolvedValue(saved);
    db.eventScheduleRevision.findUnique.mockResolvedValue(null);
  });

  afterAll(async () => { await app?.close(); });

  function request(method: 'GET' | 'POST' | 'PATCH', url: string, body?: object, cookie = ownerCookie) {
    const incoming = new IncomingMessage(new Socket());
    incoming.method = method;
    incoming.url = url;
    incoming.headers.cookie = cookie;
    if (body) {
      const content = Buffer.from(JSON.stringify(body));
      incoming.headers['content-type'] = 'application/json';
      incoming.headers['content-length'] = String(content.length);
      incoming.push(content);
    }
    incoming.push(null);
    const response = new ServerResponse(incoming);
    return new Promise<{ status: number; body: unknown }>(resolve => {
      vi.spyOn(response, 'end').mockImplementation(chunk => {
        resolve({ status: response.statusCode, body: chunk ? JSON.parse(String(chunk)) : undefined });
        return response;
      });
      app.getHttpServer().emit('request', incoming, response);
    });
  }

  it('saves a trimmed meeting link on event creation', async () => {
    db.event.create.mockResolvedValue(saved);

    expect(await request('POST', '/events', { ...newEvent, meetingLink: ` ${link} ` })).toMatchObject({ status: 201, body: { meetingLink: link } });
    expect(db.event.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      data: expect.objectContaining({ ownerId: owner.id, meetingLink: link }),
      select: expect.objectContaining({ meetingLink: true }),
    }));
  });

  it.each(['http://internal-room/meet', null])('lets the organizer set or clear the link (%s) without rescheduling', async meetingLink => {
    db.event.update.mockResolvedValue({ ...saved, meetingLink });

    expect(await request('PATCH', path, { meetingLink })).toMatchObject({ status: 200, body: { meetingLink } });
    expect(db.event.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { id: saved.id, ownerId: owner.id, deletedAt: null }, data: { meetingLink },
      select: expect.objectContaining({ meetingLink: true }),
    }));
    expect(outbox.create).not.toHaveBeenCalled();
  });

  it('keeps the link when a PATCH omits it', async () => {
    db.event.update.mockResolvedValue({ ...saved, title: 'New title' });

    expect(await request('PATCH', path, { title: 'New title' })).toMatchObject({ status: 200, body: { meetingLink: link } });
    expect(db.event.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { title: 'New title' } }));
  });

  it.each([
    { userType: 'organizer', isOwner: true, version: 2, awaitingReconfirmation: false },
    { userType: 'accepted attendee', isOwner: false, version: 2, awaitingReconfirmation: false },
    { userType: 'attendee awaiting reconfirmation', isOwner: false, version: 1, awaitingReconfirmation: true },
  ])('shows the link in event details for the $userType', async ({ isOwner, version, awaitingReconfirmation }) => {
    const viewer = isOwner ? owner : attendee;
    db.event.findUnique.mockResolvedValue({
      ...saved, members: isOwner ? [] : [{ privateNote: null, confirmedScheduleVersion: version }],
    });

    expect(await request('GET', path, undefined, isOwner ? ownerCookie : attendeeCookie)).toMatchObject({
      status: 200, body: { meetingLink: link, awaitingReconfirmation },
    });
    expect(db.event.findUnique).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { id: saved.id, deletedAt: null, OR: [{ ownerId: viewer.id }, { members: { some: { userId: viewer.id, user: { emailVerifiedAt: { not: null } } } } }] },
      select: expect.objectContaining({ meetingLink: true }),
    }));
  });

  it('requires access to view a link and ownership to edit it', async () => {
    db.event.findUnique.mockResolvedValue(null);

    expect(await request('GET', path, undefined, attendeeCookie)).toMatchObject({ status: 404 });
    expect(await request('PATCH', path, { meetingLink: link }, attendeeCookie)).toMatchObject({ status: 404 });
    expect(db.event.findUnique).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { id: saved.id, ownerId: attendee.id, deletedAt: null },
    }));
    expect(db.event.update).not.toHaveBeenCalled();
  });

  it('omits meeting links from calendar lists', async () => {
    db.event.findMany.mockResolvedValue([]);

    expect(await request('GET', '/events?from=2035-01-02T00:00:00Z&to=2035-01-03T00:00:00Z')).toMatchObject({ status: 200, body: [] });
    expect(db.event.findMany.mock.calls[0]?.[0].select).not.toHaveProperty('meetingLink');
  });

  it.each(['javascript:alert(1)', 'ftp://meet.example.test/room', 'https:meet.example.test', 'https://user:pass@meet.example.test/room', ''])
  ('rejects invalid link input (%s) in create and update', async meetingLink => {
    expect(await request('POST', '/events', { ...newEvent, meetingLink })).toMatchObject({ status: 400 });
    expect(await request('PATCH', path, { meetingLink })).toMatchObject({ status: 400 });
    expect(db.event.create).not.toHaveBeenCalled();
    expect(db.event.update).not.toHaveBeenCalled();
  });
});
