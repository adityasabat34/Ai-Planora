import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventsModule } from '../src/events/events.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

const testDatabaseUrl = process.env.PLANORA_TEST_DATABASE_URL;

describe.runIf(testDatabaseUrl)('Event chat with PostgreSQL', () => {
  let app: INestApplication;
  let db: PrismaClient;
  let socketUrl: string;
  let jwt: JwtService;
  let ownerCookie: string;
  let attendeeCookie: string;
  let inviteeCookie: string;
  const ownerId = randomUUID();
  const attendeeId = randomUUID();
  const otherMemberId = randomUUID();
  const inviteeId = randomUUID();
  const userIds = [ownerId, attendeeId, otherMemberId, inviteeId];
  const frontendOrigin = 'http://localhost:3000';
  const sockets = new Set<Socket>();

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: testDatabaseUrl, options: '-c timezone=UTC' }) });
    const module = await Test.createTestingModule({ imports: [EventsModule] })
      .overrideProvider(PrismaService).useValue(db)
      .overrideProvider(ConfigService).useValue(new ConfigService({
        JWT_ACCESS_SECRET: 'postgres-event-chat-test-secret', NODE_ENV: 'test',
        FRONTEND_INVITATION_URL: `${frontendOrigin}/register`,
      })).compile();
    app = module.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    socketUrl = `${await app.getUrl()}/event-chat`;
    await db.user.createMany({ data: userIds.map(id => ({
      id, fullName: 'Chat participant', email: `${id}@example.test`,
      username: id.replaceAll('-', '').slice(0, 30), signInMethod: 'PASSWORD',
    })) });
    jwt = module.get(JwtService);
    [ownerCookie, attendeeCookie, inviteeCookie] = await Promise.all(
      [ownerId, attendeeId, inviteeId].map(async id => `access_token=${await jwt.signAsync({ sub: id })}`),
    );
  });

  afterEach(() => {
    for (const socket of sockets) socket.disconnect();
    sockets.clear();
  });

  afterAll(async () => {
    try {
      await db?.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await app?.close();
      await db?.$disconnect();
    }
  });

  function createEvent({ group = true, ended = false } = {}) {
    const now = Date.now();
    return db.event.create({ data: {
      ownerId, title: 'Chat event', scheduleVersion: 2,
      startTime: new Date(now + (ended ? -120 : 60) * 60_000),
      endTime: new Date(now + (ended ? -60 : 120) * 60_000),
      members: { create: group ? [
        { userId: attendeeId, confirmedScheduleVersion: 1 },
        { userId: otherMemberId, confirmedScheduleVersion: 2 },
      ] : [] },
    } });
  }

  const messagesPath = (eventId: string) => `/events/${eventId}/messages`;
  const send = (eventId: string, cookie = ownerCookie) => request(app.getHttpServer())
    .post(messagesPath(eventId)).set('Cookie', cookie).send({ text: 'Meet at the entrance.' });
  const history = (eventId: string, cookie = ownerCookie) => request(app.getHttpServer())
    .get(messagesPath(eventId)).set('Cookie', cookie);

  function connectSocket(cookie?: string, origin = frontendOrigin) {
    const socket = io(socketUrl, {
      transports: ['websocket'], autoConnect: false, forceNew: true, reconnection: false, timeout: 3000,
      extraHeaders: { Origin: origin, ...(cookie && { Cookie: cookie }) },
    });
    sockets.add(socket);
    return new Promise<Socket>((resolve, reject) => {
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
      socket.connect();
    });
  }

  const joinChat = (socket: Socket, eventId: string) => socket.timeout(6000).emitWithAck('chat:join', { eventId });
  const nextSocketEvent = (socket: Socket, event: string) => new Promise<unknown>(resolve => socket.once(event, resolve));

  async function recipientIds(messageId: string) {
    const recipients = await db.eventChatMessageRecipient.findMany({
      where: { messageId }, select: { recipientId: true },
    });
    return recipients.map(({ recipientId }) => recipientId).sort();
  }

  it('preserves the original recipients and removes chat access when an attendee declines', async () => {
    const event = await createEvent();
    const uppercaseCookie = `access_token=${await jwt.signAsync({ sub: attendeeId.toUpperCase() })}`;
    const attendeeSockets = await Promise.all([connectSocket(attendeeCookie), connectSocket(attendeeCookie)]);
    for (const socket of attendeeSockets) expect(await joinChat(socket, event.id)).toEqual({ ok: true });
    const first = await send(event.id).expect(201);
    expect(await recipientIds(first.body.id)).toEqual([attendeeId, otherMemberId].sort());
    await history(event.id, attendeeCookie).expect(200);
    const reply = await send(event.id, uppercaseCookie).expect(201);
    expect(await recipientIds(reply.body.id)).toEqual([ownerId, otherMemberId].sort());
    await history(event.id, inviteeCookie).expect(404);

    const revoked = attendeeSockets.map(socket => nextSocketEvent(socket, 'chat:access-revoked'));
    await request(app.getHttpServer()).put(`/events/${event.id}/reconfirmation`).set('Cookie', uppercaseCookie)
      .send({ status: 'DECLINED', scheduleVersion: event.scheduleVersion }).expect(204);
    expect(await Promise.all(revoked)).toEqual([{ eventId: event.id }, { eventId: event.id }]);
    const receivedAfterDecline = vi.fn();
    for (const socket of attendeeSockets) socket.on('chat:message', receivedAfterDecline);

    await history(event.id, attendeeCookie).expect(404);
    await request(app.getHttpServer()).get(first.headers.location).set('Cookie', attendeeCookie).expect(404);
    await send(event.id, attendeeCookie).expect(404);
    const second = await send(event.id).expect(201);
    expect(await recipientIds(second.body.id)).toEqual([otherMemberId]);
    expect(await recipientIds(first.body.id)).toEqual([attendeeId, otherMemberId].sort());
    for (const socket of attendeeSockets) {
      expect(socket.connected).toBe(true);
      expect(await joinChat(socket, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    }
    expect(receivedAfterDecline).not.toHaveBeenCalled();
  });

  it('rejects missing and expired cookies and a browser origin outside Planora', async () => {
    const expired = await jwt.signAsync({ sub: attendeeId }, { expiresIn: -1 });
    await expect(connectSocket()).rejects.toThrow('Unauthorized');
    await expect(connectSocket(`access_token=${expired}`)).rejects.toThrow('Unauthorized');
    await expect(connectSocket(attendeeCookie, 'https://unrelated.example.test')).rejects.toThrow('Unauthorized');
  });

  it('pushes the saved message to the event room and lets an offline attendee catch up over HTTP', async () => {
    const event = await createEvent();
    const attendee = await connectSocket(attendeeCookie);
    const invitee = await connectSocket(inviteeCookie);
    const attendeeMessages = vi.fn();
    const inviteeMessages = vi.fn();
    attendee.on('chat:message', attendeeMessages);
    invitee.on('chat:message', inviteeMessages);
    expect(await joinChat(attendee, 'invalid')).toEqual({ ok: false, code: 'INVALID_EVENT_ID' });
    expect(await joinChat(invitee, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    expect(await joinChat(attendee, event.id.toUpperCase())).toEqual({ ok: true });

    const delivered = nextSocketEvent(attendee, 'chat:message');
    const sent = await send(event.id).expect(201);
    expect(await delivered).toEqual(sent.body);
    expect(await db.eventChatMessage.count({ where: { id: sent.body.id } })).toBe(1);

    const otherEvent = await createEvent();
    await send(otherEvent.id).expect(201);
    expect(await joinChat(attendee, event.id)).toEqual({ ok: true });
    expect(await joinChat(invitee, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    expect(attendeeMessages).toHaveBeenCalledExactlyOnceWith(sent.body);
    expect(inviteeMessages).not.toHaveBeenCalled();

    expect(await attendee.timeout(3000).emitWithAck('chat:leave', { eventId: event.id })).toEqual({ ok: true });
    await send(event.id).expect(201);
    expect(await joinChat(attendee, event.id)).toEqual({ ok: true });
    expect(attendeeMessages).toHaveBeenCalledExactlyOnceWith(sent.body);

    attendee.disconnect();
    const missed = await send(event.id).expect(201);
    const reconnected = await connectSocket(attendeeCookie);
    expect(await joinChat(reconnected, event.id)).toEqual({ ok: true });
    const page = await history(event.id, attendeeCookie).expect(200);
    expect(page.body.items).toContainEqual(missed.body);
  });

  it('removes joined sockets when the organizer deletes the event', async () => {
    const event = await createEvent();
    const socket = await connectSocket(attendeeCookie);
    expect(await joinChat(socket, event.id)).toEqual({ ok: true });
    const revoked = nextSocketEvent(socket, 'chat:access-revoked');
    await request(app.getHttpServer()).delete(`/events/${event.id}`).set('Cookie', ownerCookie).expect(204);
    expect(await revoked).toEqual({ eventId: event.id });
    expect(await joinChat(socket, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    await history(event.id, attendeeCookie).expect(404);
  });

  it('pages tied timestamps in a closed chat and rejects a cursor from another event', async () => {
    const event = await createEvent({ ended: true });
    const foreignEvent = await createEvent();
    const foreign = await send(foreignEvent.id).expect(201);
    const ids = Array.from({ length: 4 }, () => randomUUID()).sort().reverse();
    await db.eventChatMessage.createMany({ data: ids.map(id => ({
      id, eventId: event.id, senderId: ownerId, text: 'Earlier message', createdAt: event.startTime,
    })) });

    const first = await history(event.id).query({ limit: 2 }).expect(200);
    expect(first.body).toMatchObject({ items: ids.slice(0, 2).map(id => ({ id })), nextCursor: ids[1] });
    const second = await history(event.id).query({ limit: 2, cursor: first.body.nextCursor }).expect(200);
    expect(second.body).toMatchObject({ items: ids.slice(2).map(id => ({ id })), nextCursor: null });
    await history(event.id).query({ cursor: foreign.body.id }).expect(400);
    await request(app.getHttpServer()).get(`${messagesPath(event.id)}/${foreign.body.id}`)
      .set('Cookie', ownerCookie).expect(404);
    await send(event.id).expect(409);
  });

  it('opens a group chat after an invitation and excludes the pending invitee', async () => {
    const event = await createEvent({ group: false });
    await history(event.id).expect(404);
    await send(event.id).expect(404);
    await db.eventInvitation.create({ data: {
      eventId: event.id, inviteeUserId: inviteeId, inviteeEmail: `${inviteeId}@example.test`, expiresAt: event.startTime,
    } });

    const message = await send(event.id).expect(201);
    expect(await recipientIds(message.body.id)).toEqual([]);
    await history(event.id, inviteeCookie).expect(404);
  });

  it('waits for an in-flight membership removal before checking a send or room join', async () => {
    const event = await createEvent();
    const socket = await connectSocket(attendeeCookie);
    let pendingStatus: Promise<number> | undefined;
    let pendingJoin: Promise<unknown> | undefined;

    await db.$transaction(async tx => {
      const [backend] = await tx.$queryRaw<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid FROM "Event" WHERE "id" = ${event.id}::uuid FOR NO KEY UPDATE`;
      await tx.eventMember.delete({ where: { eventId_userId: { eventId: event.id, userId: attendeeId } } });
      pendingStatus = send(event.id, attendeeCookie).then(({ status }) => status);
      pendingJoin = joinChat(socket, event.id);

      await vi.waitFor(async () => {
        const [activity] = await db.$queryRaw<{ blocked: number }[]>`
          SELECT count(*)::integer AS blocked FROM pg_stat_activity
          WHERE ${backend!.pid}::integer = ANY(pg_blocking_pids(pid))`;
        expect(activity?.blocked).toBe(2);
      }, { timeout: 5000 });
    }, { timeout: 10_000 });

    expect(await pendingStatus).toBe(404);
    expect(await pendingJoin).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    expect(await db.eventChatMessage.count({ where: { eventId: event.id } })).toBe(0);
  }, 15_000);
});
