import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Socket as ServerSocket } from 'socket.io';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { AuthTokensService } from '../src/auth/auth.tokens.service.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventChatGateway } from '../src/events/event-chat/event-chat.gateway.js';
import { EventsModule } from '../src/events/events.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

const testDatabaseUrl = process.env.PLANORA_TEST_DATABASE_URL;

describe.runIf(testDatabaseUrl)('Event chat with PostgreSQL', () => {
  let app: INestApplication;
  let chatNamespace: Parameters<EventChatGateway['afterInit']>[0];
  let db: PrismaClient;
  let socketUrl: string;
  let jwt: JwtService;
  let authTokens: AuthTokensService;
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
        EVENT_CHAT_MAX_CONNECTIONS_PER_ACCOUNT: '2',
      })).compile();
    const gatewayInit = vi.spyOn(module.get(EventChatGateway), 'afterInit');
    app = module.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    [chatNamespace] = gatewayInit.mock.calls[0]!;
    gatewayInit.mockRestore();
    socketUrl = `${await app.getUrl()}/event-chat`;
    await db.user.createMany({ data: userIds.map(id => ({
      id, fullName: 'Chat participant', email: `${id}@example.test`,
      username: id.replaceAll('-', '').slice(0, 30), signInMethod: 'PASSWORD',
    })) });
    jwt = module.get(JwtService);
    authTokens = module.get(AuthTokensService);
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
  const messageDetail = (eventId: string, messageId: string, cookie = ownerCookie) => request(app.getHttpServer())
    .get(`${messagesPath(eventId)}/${messageId}`).set('Cookie', cookie);
  const receipts = (eventId: string, messageId: string, cookie = ownerCookie) => request(app.getHttpServer())
    .get(`${messagesPath(eventId)}/${messageId}/receipts`).set('Cookie', cookie);

  function messageForRecipient(message: Record<string, unknown>) {
    const payload = { ...message };
    delete payload.deliveryStatus;
    return payload;
  }

  function createSocket(cookie?: string, origin = frontendOrigin, query?: Record<string, string>) {
    const socket = io(socketUrl, {
      transports: ['websocket'], autoConnect: false, forceNew: true, reconnection: false, timeout: 3000,
      extraHeaders: { Origin: origin, ...(cookie && { Cookie: cookie }) },
      query,
    });
    sockets.add(socket);
    return socket;
  }

  function connectSocket(cookie?: string, origin = frontendOrigin) {
    const socket = createSocket(cookie, origin);
    return new Promise<Socket>((resolve, reject) => {
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
      socket.connect();
    });
  }

  const joinChat = (socket: Socket, eventId: string) => socket.timeout(6000).emitWithAck('chat:join', { eventId });
  const renewChat = (socket: Socket, accessToken: unknown) =>
    socket.timeout(6000).emitWithAck('chat:renew-auth', { accessToken });
  const acknowledgeDelivery = (socket: Socket, eventId: string, messageId: string) =>
    socket.timeout(6000).emitWithAck('chat:ack-delivery', { eventId, messageId });
  const acknowledgeRead = (socket: Socket, eventId: string, messageId: string) =>
    socket.timeout(6000).emitWithAck('chat:ack-read', { eventId, messageId });
  const nextSocketEvent = (socket: Socket, event: string) => new Promise<unknown>(resolve => socket.once(event, resolve));

  function trackReceipts(socket: Socket) {
    const updates: [string, unknown][] = [];
    for (const name of ['chat:delivery-receipt', 'chat:read-receipt', 'chat:delivery-status']) {
      socket.on(name, (payload: unknown) => updates.push([name, payload]));
    }
    return updates;
  }

  async function signAccessToken(expiresIn: number, userId: string = attendeeId) {
    const token = await jwt.signAsync({ sub: userId }, { expiresIn });
    return { token, expiresAt: jwt.decode<{ exp: number }>(token).exp * 1000 };
  }

  async function joinForPresence(socket: Socket, eventId: string) {
    const snapshot = nextSocketEvent(socket, 'chat:presence-snapshot');
    expect(await joinChat(socket, eventId)).toEqual({ ok: true });
    return snapshot;
  }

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

  it('keeps a renewed socket in its room and connection slot until the new deadline', async () => {
    const event = await createEvent();
    await connectSocket(attendeeCookie);
    const initial = await signAccessToken(4);
    const attendee = await connectSocket(`access_token=${initial.token}`);
    const initialSocketId = attendee.id;
    expect(await joinChat(attendee, event.id)).toEqual({ ok: true });

    const renewed = await signAccessToken(8);
    const disconnected = new Promise<{ reason: string; at: number }>(resolve => {
      attendee.once('disconnect', reason => resolve({ reason, at: Date.now() }));
    });
    expect(await renewChat(attendee, renewed.token)).toEqual({ ok: true, expiresAt: renewed.expiresAt });

    await delay(Math.max(0, initial.expiresAt - Date.now() + 25));
    expect(attendee.connected).toBe(true);
    expect(attendee.id).toBe(initialSocketId);
    const delivered = nextSocketEvent(attendee, 'chat:message');
    const sent = await send(event.id).expect(201);
    expect(await delivered).toEqual(messageForRecipient(sent.body));
    await expect(connectSocket(attendeeCookie)).rejects.toMatchObject({ data: { code: 'CONNECTION_LIMIT_REACHED' } });

    const expiry = await disconnected;
    expect(expiry.reason).toBe('io server disconnect');
    expect(expiry.at).toBeGreaterThanOrEqual(renewed.expiresAt);
    const missed = await send(event.id).expect(201);
    const reconnected = await connectSocket(attendeeCookie);
    expect(await joinChat(reconnected, event.id)).toEqual({ ok: true });
    expect((await history(event.id, attendeeCookie).expect(200)).body.items).toContainEqual(messageForRecipient(missed.body));
  }, 15_000);

  it('rejects malformed, expired, and different-account renewal tokens', async () => {
    const initial = await signAccessToken(30);
    const attendee = await connectSocket(`access_token=${initial.token}`);
    const expired = await jwt.signAsync({ sub: attendeeId }, { expiresIn: -1 });
    const other = await signAccessToken(60, ownerId);

    for (const token of [undefined, 42, 'malformed-token', expired, other.token]) {
      expect(await renewChat(attendee, token)).toEqual({ ok: false, code: 'INVALID_ACCESS_TOKEN' });
    }
    expect(await renewChat(attendee, initial.token)).toEqual({ ok: true, expiresAt: initial.expiresAt });
  });

  it('keeps the later deadline when an older renewal finishes last', async () => {
    const initial = await signAccessToken(30);
    const attendee = await connectSocket(`access_token=${initial.token}`);
    const older = await signAccessToken(45);
    const newer = await signAccessToken(60, attendeeId.toUpperCase());
    const verifyClaims = authTokens.verifyAccessTokenClaims.bind(authTokens);
    let olderStarted!: () => void;
    let finishOlder!: () => void;
    const olderVerifying = new Promise<void>(resolve => { olderStarted = resolve; });
    const olderHeld = new Promise<void>(resolve => { finishOlder = resolve; });
    const verifier = vi.spyOn(authTokens, 'verifyAccessTokenClaims').mockImplementation(async token => {
      const claims = await verifyClaims(token);
      if (token === older.token) {
        olderStarted();
        await olderHeld;
      }
      return claims;
    });
    try {
      const olderResult = renewChat(attendee, older.token);
      await olderVerifying;
      expect(await renewChat(attendee, newer.token)).toEqual({ ok: true, expiresAt: newer.expiresAt });
      finishOlder();
      expect(await olderResult).toEqual({ ok: true, expiresAt: newer.expiresAt });
    } finally {
      finishOlder();
      verifier.mockRestore();
    }
  });

  it('renews with the HTTP refresh token response and still removes access when the attendee declines', async () => {
    const event = await createEvent();
    const initial = await signAccessToken(30);
    const attendee = await connectSocket(`access_token=${initial.token}`);
    expect(await joinChat(attendee, event.id)).toEqual({ ok: true });
    const session = await authTokens.createTokens(attendeeId);
    await db.session.create({ data: {
      userId: attendeeId, refreshTokenHash: session.refreshTokenHash, expiresAt: session.refreshExpiresAt,
    } });

    const refreshed = await request(app.getHttpServer()).post('/auth/refresh')
      .set('Cookie', `refresh_token=${session.refreshToken}`).expect(200);
    const { token } = refreshed.body as { token: string };
    const cookie = `access_token=${token}`;
    expect(refreshed.headers['set-cookie']).toEqual([expect.stringContaining(`${cookie};`)]);
    const { expiresAt } = await authTokens.verifyAccessTokenClaims(token);
    expect(await renewChat(attendee, token)).toEqual({ ok: true, expiresAt });
    await history(event.id, cookie).expect(200);

    const revoked = nextSocketEvent(attendee, 'chat:access-revoked');
    await request(app.getHttpServer()).put(`/events/${event.id}/reconfirmation`).set('Cookie', cookie)
      .send({ status: 'DECLINED', scheduleVersion: event.scheduleVersion }).expect(204);
    expect(await revoked).toEqual({ eventId: event.id });
    expect(attendee.connected).toBe(true);

    const received = vi.fn();
    attendee.on('chat:message', received);
    await send(event.id).expect(201);
    expect(await joinChat(attendee, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    expect(received).not.toHaveBeenCalled();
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
    expect(await delivered).toEqual(messageForRecipient(sent.body));
    expect(await db.eventChatMessage.count({ where: { id: sent.body.id } })).toBe(1);

    const otherEvent = await createEvent();
    await send(otherEvent.id).expect(201);
    expect(await joinChat(attendee, event.id)).toEqual({ ok: true });
    expect(await joinChat(invitee, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    expect(attendeeMessages).toHaveBeenCalledExactlyOnceWith(messageForRecipient(sent.body));
    expect(inviteeMessages).not.toHaveBeenCalled();

    expect(await attendee.timeout(3000).emitWithAck('chat:leave', { eventId: event.id })).toEqual({ ok: true });
    await send(event.id).expect(201);
    expect(await joinChat(attendee, event.id)).toEqual({ ok: true });
    expect(attendeeMessages).toHaveBeenCalledExactlyOnceWith(messageForRecipient(sent.body));

    attendee.disconnect();
    const missed = await send(event.id).expect(201);
    const reconnected = await connectSocket(attendeeCookie);
    expect(await joinChat(reconnected, event.id)).toEqual({ ok: true });
    const page = await history(event.id, attendeeCookie).expect(200);
    expect(page.body.items).toContainEqual(messageForRecipient(missed.body));
    expect(await acknowledgeDelivery(reconnected, event.id, missed.body.id)).toEqual({
      ok: true, deliveredAt: expect.any(String),
    });
  });

  it('records one delivery timestamp for concurrent acknowledgments from the same account', async () => {
    const event = await createEvent();
    const sockets = await Promise.all([connectSocket(attendeeCookie), connectSocket(attendeeCookie)]);
    for (const socket of sockets) expect(await joinChat(socket, event.id)).toEqual({ ok: true });
    const received = Promise.all(sockets.map(socket => nextSocketEvent(socket, 'chat:message')));
    const sent = await send(event.id).expect(201);
    const recipientMessage = messageForRecipient(sent.body);
    expect(await received).toEqual([recipientMessage, recipientMessage]);

    const messageId: string = sent.body.id;
    const acknowledgments = await Promise.all(sockets.map(socket => acknowledgeDelivery(socket, event.id, messageId)));
    const saved = await db.eventChatMessageRecipient.findUniqueOrThrow({
      where: { messageId_recipientId: { messageId, recipientId: attendeeId } },
    });
    expect(saved.deliveredAt).toBeInstanceOf(Date);
    const result = { ok: true, deliveredAt: saved.deliveredAt!.toISOString() };
    expect(acknowledgments).toEqual([result, result]);
    await delay(20);
    expect(await acknowledgeDelivery(sockets[0], event.id, messageId)).toEqual(result);
    const otherRecipient = await db.eventChatMessageRecipient.findUniqueOrThrow({
      where: { messageId_recipientId: { messageId, recipientId: otherMemberId } },
    });
    expect(otherRecipient.deliveredAt).toBeNull();
  });

  it('requires an original recipient with current access to acknowledge delivery or a read', async () => {
    const event = await createEvent();
    const otherEvent = await createEvent();
    const sent = await send(event.id).expect(201);
    const messageId: string = sent.body.id;
    const [owner, attendee, laterMember] = await Promise.all([
      connectSocket(ownerCookie), connectSocket(attendeeCookie), connectSocket(inviteeCookie),
    ]);
    const unavailable = { ok: false, code: 'MESSAGE_NOT_FOUND' };
    expect(await acknowledgeDelivery(attendee, 'invalid', messageId)).toEqual({ ok: false, code: 'INVALID_EVENT_ID' });
    expect(await acknowledgeDelivery(attendee, event.id, 'invalid')).toEqual({ ok: false, code: 'INVALID_MESSAGE_ID' });
    expect(await acknowledgeDelivery(attendee, otherEvent.id, messageId)).toEqual(unavailable);
    expect(await owner.timeout(6000).emitWithAck('chat:ack-delivery', {
      eventId: event.id, messageId, recipientId: attendeeId,
    })).toEqual(unavailable);

    await db.eventMember.create({ data: {
      eventId: event.id, userId: inviteeId, confirmedScheduleVersion: event.scheduleVersion,
    } });
    expect((await history(event.id, inviteeCookie).expect(200)).body.items).toContainEqual(messageForRecipient(sent.body));
    expect(await acknowledgeDelivery(laterMember, event.id, messageId)).toEqual(unavailable);
    for (const socket of [owner, attendee, laterMember]) {
      expect(await joinChat(socket, event.id)).toEqual({ ok: true });
    }
    expect(await acknowledgeRead(owner, event.id, messageId)).toEqual(unavailable);
    expect(await acknowledgeRead(laterMember, event.id, messageId)).toEqual(unavailable);

    expect(await acknowledgeDelivery(attendee, event.id, messageId)).toEqual({ ok: true, deliveredAt: expect.any(String) });
    await request(app.getHttpServer()).put(`/events/${event.id}/reconfirmation`).set('Cookie', attendeeCookie)
      .send({ status: 'DECLINED', scheduleVersion: event.scheduleVersion }).expect(204);
    expect(await acknowledgeDelivery(attendee, event.id, messageId)).toEqual(unavailable);
    expect(await acknowledgeRead(attendee, event.id, messageId)).toEqual({ ok: false, code: 'CHAT_NOT_JOINED' });
  });

  it('records the first text read across tabs after the recipient joins the room', async () => {
    const event = await createEvent();
    const sent = await send(event.id).expect(201);
    const messageId: string = sent.body.id;
    const sockets = await Promise.all([connectSocket(attendeeCookie), connectSocket(attendeeCookie)]);
    expect(await acknowledgeRead(sockets[0], event.id, messageId)).toEqual({ ok: false, code: 'CHAT_NOT_JOINED' });
    for (const socket of sockets) expect(await joinChat(socket, event.id)).toEqual({ ok: true });

    const delivery = await acknowledgeDelivery(sockets[0], event.id, messageId);
    expect(delivery).toEqual({ ok: true, deliveredAt: expect.any(String) });
    await delay(20);
    const results = await Promise.all(sockets.map(socket => acknowledgeRead(socket, event.id, messageId)));
    const receipt = await db.eventChatMessageRecipient.findUniqueOrThrow({
      where: { messageId_recipientId: { messageId, recipientId: attendeeId } },
    });
    expect(receipt.deliveredAt?.toISOString()).toBe(delivery.deliveredAt);
    expect(receipt.readAt).toBeInstanceOf(Date);
    const result = { ok: true, readAt: receipt.readAt!.toISOString() };
    expect(results).toEqual([result, result]);
    await delay(20);
    expect(await acknowledgeRead(sockets[0], event.id, messageId)).toEqual(result);

    expect(await sockets[0].timeout(6000).emitWithAck('chat:leave', { eventId: event.id })).toEqual({ ok: true });
    expect(await acknowledgeRead(sockets[0], event.id, messageId)).toEqual({ ok: false, code: 'CHAT_NOT_JOINED' });
    expect(await acknowledgeRead(sockets[1], event.id, messageId)).toEqual(result);
  });

  it('shows the sender one receipt per account as delivery and reads arrive from multiple tabs', async () => {
    const event = await createEvent();
    const sent = await send(event.id).expect(201);
    const messageId: string = sent.body.id;
    const tabs = await Promise.all([connectSocket(attendeeCookie), connectSocket(attendeeCookie)]);
    for (const tab of tabs) expect(await joinChat(tab, event.id)).toEqual({ ok: true });
    const delivery = await acknowledgeDelivery(tabs[0], event.id, messageId);
    expect(delivery).toEqual({ ok: true, deliveredAt: expect.any(String) });
    const pending = { deliveryStatus: 'PENDING', deliveredAt: null, readAt: null };
    const delivered = { deliveryStatus: 'DELIVERED', deliveredAt: delivery.deliveredAt, readAt: null };
    const expected = (readAt: string | null) => [attendeeId, otherMemberId].sort().map(id => ({
      id, fullName: 'Chat participant', username: id.replaceAll('-', '').slice(0, 30),
      ...(id === attendeeId ? { ...delivered, readAt } : pending),
    }));
    await receipts(event.id, messageId).expect(200, { items: expected(null), nextCursor: null });

    const [first, second] = await Promise.all(tabs.map(tab => acknowledgeRead(tab, event.id, messageId)));
    expect(first).toEqual({ ok: true, readAt: expect.any(String) });
    expect(second).toEqual(first);
    await receipts(event.id, messageId).expect(200, { items: expected(first.readAt), nextCursor: null });
  });

  it('pages the original recipient list even when one member leaves and another joins', async () => {
    const event = await createEvent();
    const sent = await send(event.id).expect(201);
    const messageId: string = sent.body.id;
    const [firstId, secondId] = [attendeeId, otherMemberId].sort();
    const first = await receipts(event.id, messageId).query({ limit: 1 }).expect(200);
    expect(first.body).toMatchObject({ items: [{ id: firstId }], nextCursor: firstId });

    await request(app.getHttpServer()).put(`/events/${event.id}/reconfirmation`).set('Cookie', attendeeCookie)
      .send({ status: 'DECLINED', scheduleVersion: event.scheduleVersion }).expect(204);
    await db.eventMember.create({ data: {
      eventId: event.id, userId: inviteeId, confirmedScheduleVersion: event.scheduleVersion,
    } });
    const next = await receipts(event.id, messageId).query({ limit: 1, cursor: firstId.toUpperCase() }).expect(200);
    expect(next.body).toMatchObject({ items: [{ id: secondId }], nextCursor: null });
    const all = await receipts(event.id, messageId).expect(200);
    expect(all.body.items).toEqual([...first.body.items, ...next.body.items]);
    const invalid = await receipts(event.id, messageId).query({ cursor: inviteeId }).expect(400);
    expect(invalid.body.message).toBe('Invalid cursor');
  });

  it('only exposes receipts to the original sender while they retain access to this event', async () => {
    const event = await createEvent();
    const otherEvent = await createEvent();
    const sent = await send(event.id, attendeeCookie).expect(201);
    const messageId: string = sent.body.id;
    await receipts(event.id, messageId, attendeeCookie).expect(200);
    await receipts(event.id, messageId, ownerCookie).expect(404);
    await receipts(event.id, messageId, inviteeCookie).expect(404);
    await receipts(otherEvent.id, messageId, attendeeCookie).expect(404);
    await receipts(event.id, randomUUID(), attendeeCookie).expect(404);

    await request(app.getHttpServer()).put(`/events/${event.id}/reconfirmation`).set('Cookie', attendeeCookie)
      .send({ status: 'DECLINED', scheduleVersion: event.scheduleVersion }).expect(204);
    await receipts(event.id, messageId, attendeeCookie).expect(404);
  });

  it('pushes each recipient change once to the sender’s watching tabs before everyone has acknowledged', async () => {
    const event = await createEvent();
    const otherCookie = `access_token=${(await signAccessToken(60, otherMemberId)).token}`;
    const [sender, secondTab, recipient, secondDevice, observer] = await Promise.all([
      connectSocket(ownerCookie), connectSocket(ownerCookie), connectSocket(attendeeCookie),
      connectSocket(attendeeCookie), connectSocket(otherCookie),
    ]);
    const clients = [sender, secondTab, recipient, secondDevice, observer];
    for (const client of clients) expect(await joinChat(client, event.id)).toEqual({ ok: true });
    const [firstTabUpdates, secondTabUpdates, ...privateUpdates] = clients.map(trackReceipts);
    const sent = await send(event.id).expect(201);
    const messageId: string = sent.body.id;

    const delivered = nextSocketEvent(sender, 'chat:delivery-receipt');
    const [delivery, retry] = await Promise.all([recipient, secondDevice].map(socket =>
      acknowledgeDelivery(socket, event.id, messageId)));
    expect(delivery).toEqual({ ok: true, deliveredAt: expect.any(String) });
    expect(retry).toEqual(delivery);
    const update = { eventId: event.id, messageId, recipientId: attendeeId, deliveredAt: delivery.deliveredAt };
    expect(await delivered).toEqual(update);
    expect((await messageDetail(event.id, messageId).expect(200)).body.deliveryStatus).toBe('PENDING');

    const read = nextSocketEvent(sender, 'chat:read-receipt');
    const [seen, duplicate] = await Promise.all([recipient, secondDevice].map(socket =>
      acknowledgeRead(socket, event.id, messageId)));
    expect(seen).toEqual({ ok: true, readAt: expect.any(String) });
    expect(duplicate).toEqual(seen);
    const readUpdate = { ...update, readAt: seen.readAt };
    expect(await read).toEqual(readUpdate);

    // A round trip on each socket ensures all earlier packets have arrived before checking for duplicates.
    await Promise.all(clients.map(client => joinChat(client, event.id)));
    const expected = [['chat:delivery-receipt', update], ['chat:read-receipt', readUpdate]];
    expect(firstTabUpdates).toEqual(expected);
    expect(secondTabUpdates).toEqual(expected);
    expect(privateUpdates).toEqual([[], [], []]);
  });

  it('keeps receipts private when the sender has lost access but their socket is still in the room', async () => {
    const event = await createEvent();
    const sender = await connectSocket(attendeeCookie);
    const owner = await connectSocket(ownerCookie);
    const other = await connectSocket(`access_token=${(await signAccessToken(60, otherMemberId)).token}`);
    for (const socket of [sender, owner]) expect(await joinChat(socket, event.id)).toEqual({ ok: true });
    const sent = await send(event.id, attendeeCookie).expect(201);
    const messageId: string = sent.body.id;
    const updates = trackReceipts(sender);

    // Simulate the interval between committing membership removal and evicting the sender's sockets.
    await db.eventMember.delete({ where: { eventId_userId: { eventId: event.id, userId: attendeeId } } });
    expect(await acknowledgeDelivery(other, event.id, messageId)).toMatchObject({ ok: true });
    const read = await acknowledgeRead(owner, event.id, messageId);
    expect(read).toEqual({ ok: true, readAt: expect.any(String) });
    expect(await joinChat(sender, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    expect(updates).toEqual([]);
    const receipt = await db.eventChatMessageRecipient.findUniqueOrThrow({
      where: { messageId_recipientId: { messageId, recipientId: ownerId } },
    });
    expect(receipt.readAt?.toISOString()).toBe(read.readAt);
  });

  it('uses a read as the final delivery acknowledgment when it arrives first', async () => {
    const event = await createEvent();
    const sender = await connectSocket(ownerCookie);
    const otherTab = await connectSocket(ownerCookie);
    const otherEvent = await createEvent();
    expect(await joinChat(otherTab, otherEvent.id)).toEqual({ ok: true });
    const otherTabUpdates = trackReceipts(otherTab);
    const attendee = await connectSocket(attendeeCookie);
    const other = await connectSocket(`access_token=${(await signAccessToken(60, otherMemberId)).token}`);
    for (const socket of [sender, attendee]) expect(await joinChat(socket, event.id)).toEqual({ ok: true });
    const sent = await send(event.id).expect(201);
    const messageId: string = sent.body.id;
    const updates = trackReceipts(sender);
    const otherDelivery = await acknowledgeDelivery(other, event.id, messageId);
    expect(otherDelivery).toEqual({ ok: true, deliveredAt: expect.any(String) });
    const delivered = nextSocketEvent(sender, 'chat:delivery-status');

    const result = await acknowledgeRead(attendee, event.id, messageId);
    expect(result).toEqual({ ok: true, readAt: expect.any(String) });
    const update = { eventId: event.id, messageId, deliveryStatus: 'DELIVERED' };
    expect(await delivered).toEqual(update);
    expect(await acknowledgeDelivery(attendee, event.id, messageId)).toEqual({ ok: true, deliveredAt: result.readAt });
    expect(await acknowledgeRead(attendee, event.id, messageId)).toEqual(result);
    expect((await messageDetail(event.id, messageId).expect(200)).body.deliveryStatus).toBe('DELIVERED');
    expect(await joinChat(sender, event.id)).toEqual({ ok: true });
    expect(await joinChat(otherTab, event.id)).toEqual({ ok: true });
    const receipt = { eventId: event.id, messageId, recipientId: attendeeId, deliveredAt: result.readAt };
    expect(updates).toEqual([
      ['chat:delivery-receipt', { eventId: event.id, messageId, recipientId: otherMemberId, deliveredAt: otherDelivery.deliveredAt }],
      ['chat:delivery-receipt', receipt],
      ['chat:read-receipt', { ...receipt, readAt: result.readAt }],
      ['chat:delivery-status', update],
    ]);
    expect(otherTabUpdates).toEqual([]);
    const info = await receipts(event.id, messageId).expect(200);
    expect(info.body.items).toContainEqual(expect.objectContaining({
      id: attendeeId, deliveredAt: result.readAt, readAt: result.readAt,
    }));
  });

  it('shows delivery status only to the sender and marks delivery after every original recipient acknowledges', async () => {
    const event = await createEvent();
    const otherCookie = `access_token=${(await signAccessToken(60, otherMemberId)).token}`;
    const senderSockets = await Promise.all([connectSocket(ownerCookie), connectSocket(ownerCookie)]);
    const attendee = await connectSocket(attendeeCookie);
    const other = await connectSocket(otherCookie);
    for (const socket of [...senderSockets, attendee, other]) {
      expect(await joinChat(socket, event.id)).toEqual({ ok: true });
    }

    const senderMessages = Promise.all(senderSockets.map(socket => nextSocketEvent(socket, 'chat:message')));
    const recipientMessage = nextSocketEvent(attendee, 'chat:message');
    const sent = await send(event.id).expect(201);
    const messageId: string = sent.body.id;
    expect(sent.body.deliveryStatus).toBe('PENDING');
    expect(await senderMessages).toEqual([sent.body, sent.body]);
    expect(await recipientMessage).toEqual(messageForRecipient(sent.body));
    expect((await messageDetail(event.id, messageId, attendeeCookie).expect(200)).body).toEqual(messageForRecipient(sent.body));

    const senderUpdates = vi.fn();
    const recipientUpdates = vi.fn();
    senderSockets[0].on('chat:delivery-status', senderUpdates);
    attendee.on('chat:delivery-status', recipientUpdates);
    other.on('chat:delivery-status', recipientUpdates);
    expect(await acknowledgeDelivery(attendee, event.id, messageId)).toMatchObject({ ok: true });
    expect((await messageDetail(event.id, messageId).expect(200)).body.deliveryStatus).toBe('PENDING');
    expect(senderUpdates).not.toHaveBeenCalled();

    await db.eventMember.create({ data: {
      eventId: event.id, userId: inviteeId, confirmedScheduleVersion: event.scheduleVersion,
    } });
    const delivered = Promise.all(senderSockets.map(socket => nextSocketEvent(socket, 'chat:delivery-status')));
    const deliveryUpdate = { eventId: event.id, messageId, deliveryStatus: 'DELIVERED' };
    const acknowledgment = await acknowledgeDelivery(other, event.id, messageId);
    expect(acknowledgment).toMatchObject({ ok: true });
    expect(await delivered).toEqual([deliveryUpdate, deliveryUpdate]);
    expect(await acknowledgeDelivery(other, event.id, messageId)).toEqual(acknowledgment);

    const savedMessage = { ...sent.body, deliveryStatus: 'DELIVERED' };
    expect((await messageDetail(event.id, messageId).expect(200)).body).toEqual(savedMessage);
    expect((await history(event.id).expect(200)).body.items).toContainEqual(savedMessage);
    expect((await history(event.id, attendeeCookie).expect(200)).body.items).toContainEqual(messageForRecipient(sent.body));
    expect(senderUpdates).toHaveBeenCalledExactlyOnceWith(deliveryUpdate);
    expect(recipientUpdates).not.toHaveBeenCalled();
  });

  it('sends one delivered update when two different recipients acknowledge at the same time', async () => {
    const event = await createEvent();
    const sender = await connectSocket(ownerCookie);
    expect(await joinChat(sender, event.id)).toEqual({ ok: true });
    const otherCookie = `access_token=${(await signAccessToken(60, otherMemberId)).token}`;
    const recipients = await Promise.all([connectSocket(attendeeCookie), connectSocket(otherCookie)]);
    const sent = await send(event.id).expect(201);
    const messageId: string = sent.body.id;
    const updates = vi.fn();
    sender.on('chat:delivery-status', updates);
    const delivered = nextSocketEvent(sender, 'chat:delivery-status');

    const acknowledgments = await Promise.all(recipients.map(socket => acknowledgeDelivery(socket, event.id, messageId)));
    for (const acknowledgment of acknowledgments) expect(acknowledgment).toMatchObject({ ok: true });
    const update = { eventId: event.id, messageId, deliveryStatus: 'DELIVERED' };
    expect(await delivered).toEqual(update);
    expect(await joinChat(sender, event.id)).toEqual({ ok: true });
    expect(updates).toHaveBeenCalledExactlyOnceWith(update);
  });

  it('shows an account as online until its last authenticated connection ends', async () => {
    const event = await createEvent();
    const owner = await connectSocket(ownerCookie);
    expect(await joinForPresence(owner, event.id)).toEqual({ eventId: event.id, onlineUserIds: [ownerId] });

    const updates = vi.fn();
    owner.on('chat:presence', updates);
    const online = nextSocketEvent(owner, 'chat:presence');
    const phone = await connectSocket(attendeeCookie);
    expect(await online).toEqual({ eventId: event.id, userId: attendeeId, online: true });

    const uppercaseCookie = `access_token=${await jwt.signAsync({ sub: attendeeId.toUpperCase() })}`;
    const laptop = await connectSocket(uppercaseCookie);
    expect(await joinForPresence(laptop, event.id)).toEqual({ eventId: event.id, onlineUserIds: [ownerId, attendeeId] });
    expect(await laptop.timeout(3000).emitWithAck('chat:leave', { eventId: event.id })).toEqual({ ok: true });
    phone.disconnect();
    expect(await joinForPresence(owner, event.id)).toEqual({ eventId: event.id, onlineUserIds: [ownerId, attendeeId] });

    const offline = nextSocketEvent(owner, 'chat:presence');
    laptop.disconnect();
    expect(await offline).toEqual({ eventId: event.id, userId: attendeeId, online: false });
    expect(updates.mock.calls).toEqual([
      [{ eventId: event.id, userId: attendeeId, online: true }],
      [{ eventId: event.id, userId: attendeeId, online: false }],
    ]);
    expect(await joinForPresence(owner, event.id)).toEqual({ eventId: event.id, onlineUserIds: [ownerId] });
  });

  it('enforces the per-account cap during concurrent handshakes and admits a replacement after disconnect', async () => {
    const event = await createEvent();
    const uppercaseCookie = `access_token=${await jwt.signAsync({ sub: attendeeId.toUpperCase() })}`;
    const attempts = await Promise.allSettled([attendeeCookie, uppercaseCookie, attendeeCookie].map(cookie => connectSocket(cookie)));
    const connections = attempts.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    expect(connections).toHaveLength(2);
    expect(attempts).toContainEqual({
      status: 'rejected',
      reason: expect.objectContaining({
        message: 'Connection limit reached. Close a Planora tab or disconnect a device.',
        data: { code: 'CONNECTION_LIMIT_REACHED' },
      }),
    });

    const owner = await connectSocket(ownerCookie);
    expect(await joinChat(owner, event.id)).toEqual({ ok: true });
    const [first, second] = connections;
    expect(await joinChat(first, event.id)).toEqual({ ok: true });
    expect(await first.timeout(3000).emitWithAck('chat:leave', { eventId: event.id })).toEqual({ ok: true });
    await expect(connectSocket(attendeeCookie)).rejects.toMatchObject({ data: { code: 'CONNECTION_LIMIT_REACHED' } });

    first.disconnect();
    await vi.waitFor(async () => {
      const replacement = await connectSocket(attendeeCookie);
      expect(await joinChat(replacement, event.id)).toEqual({ ok: true });
    }, { timeout: 3000 });
    expect(await joinChat(second, event.id)).toEqual({ ok: true });
  });

  it('counts a pending handshake and frees its reserved slot when the transport closes early', async () => {
    const reserved = new Promise<ServerSocket['conn']>(resolve => {
      chatNamespace.use((socket, next) => {
        if (socket.handshake.query.pauseAdmission === '1') {
          socket.conn.once('close', () => next());
          resolve(socket.conn);
          return;
        }
        next();
      });
    });

    await connectSocket(attendeeCookie);
    const pending = createSocket(attendeeCookie, frontendOrigin, { pauseAdmission: '1' });
    pending.connect();
    const transport = await reserved;
    expect(pending.connected).toBe(false);
    await expect(connectSocket(attendeeCookie)).rejects.toMatchObject({ data: { code: 'CONNECTION_LIMIT_REACHED' } });

    const closed = new Promise<void>(resolve => transport.once('close', () => resolve()));
    pending.disconnect();
    await closed;
    const replacement = await connectSocket(attendeeCookie);
    expect(replacement.connected).toBe(true);
  });

  it('limits snapshots and live presence to the current participants in each chat', async () => {
    const event = await createEvent();
    const otherEvent = await createEvent({ group: false });
    await db.eventInvitation.createMany({ data: [event, otherEvent].map(({ id, startTime }) => ({
      eventId: id, inviteeUserId: inviteeId, inviteeEmail: `${inviteeId}@example.test`, expiresAt: startTime,
    })) });
    const owner = await connectSocket(ownerCookie);
    await joinForPresence(owner, event.id);
    await joinForPresence(owner, otherEvent.id);
    const updates = vi.fn();
    owner.on('chat:presence', updates);

    const invitee = await connectSocket(inviteeCookie);
    const inviteePresence = vi.fn();
    invitee.on('chat:presence-snapshot', inviteePresence);
    invitee.on('chat:presence', inviteePresence);
    expect(await joinChat(invitee, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });

    const online = nextSocketEvent(owner, 'chat:presence');
    const attendee = await connectSocket(attendeeCookie);
    expect(await online).toEqual({ eventId: event.id, userId: attendeeId, online: true });
    expect(await joinForPresence(attendee, event.id)).toEqual({ eventId: event.id, onlineUserIds: [ownerId, attendeeId] });
    expect(await joinForPresence(owner, otherEvent.id)).toEqual({ eventId: otherEvent.id, onlineUserIds: [ownerId] });

    const attendeePresence = vi.fn();
    attendee.on('chat:presence', attendeePresence);
    attendee.on('chat:presence-snapshot', attendeePresence);
    const revoked = nextSocketEvent(attendee, 'chat:access-revoked');
    const cleared = nextSocketEvent(owner, 'chat:presence');
    await request(app.getHttpServer()).put(`/events/${event.id}/reconfirmation`).set('Cookie', attendeeCookie)
      .send({ status: 'DECLINED', scheduleVersion: event.scheduleVersion }).expect(204);
    expect(await revoked).toEqual({ eventId: event.id });
    expect(await cleared).toEqual({ eventId: event.id, userId: attendeeId, online: false });
    expect(attendee.connected).toBe(true);
    expect(await joinChat(attendee, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });

    const otherOnline = nextSocketEvent(owner, 'chat:presence');
    await connectSocket(`access_token=${await jwt.signAsync({ sub: otherMemberId })}`);
    expect(await otherOnline).toEqual({ eventId: event.id, userId: otherMemberId, online: true });
    expect(await joinForPresence(owner, event.id)).toEqual({ eventId: event.id, onlineUserIds: [ownerId, otherMemberId] });
    expect(updates.mock.calls).toEqual([
      [{ eventId: event.id, userId: attendeeId, online: true }],
      [{ eventId: event.id, userId: attendeeId, online: false }],
      [{ eventId: event.id, userId: otherMemberId, online: true }],
    ]);
    expect(inviteePresence).not.toHaveBeenCalled();
    expect(attendeePresence).not.toHaveBeenCalled();
  });

  it('clears presence at the deadline while a renewal is still being verified', async () => {
    const event = await createEvent();
    const owner = await connectSocket(ownerCookie);
    await joinForPresence(owner, event.id);

    const shortLivedCookie = `access_token=${await jwt.signAsync({ sub: attendeeId }, { expiresIn: 3 })}`;
    const online = nextSocketEvent(owner, 'chat:presence');
    const attendee = await connectSocket(shortLivedCookie);
    const disconnected = nextSocketEvent(attendee, 'disconnect');
    expect(await online).toEqual({ eventId: event.id, userId: attendeeId, online: true });

    const serverSocket = chatNamespace.sockets.get(attendee.id!)!;
    const renewed = await signAccessToken(30);
    const claims = await authTokens.verifyAccessTokenClaims(renewed.token);
    let finishVerification!: () => void;
    const verification = new Promise<typeof claims>(resolve => { finishVerification = () => resolve(claims); });
    const verifier = vi.spyOn(authTokens, 'verifyAccessTokenClaims').mockReturnValueOnce(verification);
    const offline = nextSocketEvent(owner, 'chat:presence');
    try {
      const renewal = app.get(EventChatGateway).renewAuth(serverSocket, renewed.token);
      expect(await offline).toEqual({ eventId: event.id, userId: attendeeId, online: false });
      expect(await disconnected).toBe('io server disconnect');
      finishVerification();
      expect(await renewal).toEqual({ ok: false, code: 'AUTH_EXPIRED' });
    } finally {
      finishVerification();
      verifier.mockRestore();
    }
  }, 10_000);

  it('removes joined sockets when the organizer deletes the event', async () => {
    const event = await createEvent();
    const sent = await send(event.id).expect(201);
    const socket = await connectSocket(attendeeCookie);
    expect(await joinChat(socket, event.id)).toEqual({ ok: true });
    const revoked = nextSocketEvent(socket, 'chat:access-revoked');
    await request(app.getHttpServer()).delete(`/events/${event.id}`).set('Cookie', ownerCookie).expect(204);
    expect(await revoked).toEqual({ eventId: event.id });
    expect(await joinChat(socket, event.id)).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    await history(event.id, attendeeCookie).expect(404);
    await receipts(event.id, sent.body.id).expect(404);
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
    await receipts(event.id, ids[0]).expect(200, { items: [], nextCursor: null });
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
    expect(message.body.deliveryStatus).toBe('DELIVERED');
    expect((await history(event.id).expect(200)).body.items).toContainEqual(message.body);
    await history(event.id, inviteeCookie).expect(404);
  });

  it('waits for an in-flight membership removal before checking a send, join, or receipt', async () => {
    const event = await createEvent();
    const sent = await send(event.id).expect(201);
    const messageId: string = sent.body.id;
    const socket = await connectSocket(attendeeCookie);
    expect(await joinChat(socket, event.id)).toEqual({ ok: true });
    let pendingStatus: Promise<number> | undefined;
    let pendingJoin: Promise<unknown> | undefined;
    let pendingReceipt: Promise<unknown> | undefined;
    let pendingRead: Promise<unknown> | undefined;

    await db.$transaction(async tx => {
      const [backend] = await tx.$queryRaw<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid FROM "Event" WHERE "id" = ${event.id}::uuid FOR NO KEY UPDATE`;
      await tx.eventMember.delete({ where: { eventId_userId: { eventId: event.id, userId: attendeeId } } });
      pendingStatus = send(event.id, attendeeCookie).then(({ status }) => status);
      pendingJoin = joinChat(socket, event.id);
      pendingReceipt = acknowledgeDelivery(socket, event.id, messageId);
      pendingRead = acknowledgeRead(socket, event.id, messageId);

      await vi.waitFor(async () => {
        const [activity] = await db.$queryRaw<{ blocked: number }[]>`
          SELECT count(*)::integer AS blocked FROM pg_stat_activity
          WHERE ${backend!.pid}::integer = ANY(pg_blocking_pids(pid))`;
        expect(activity?.blocked).toBe(4);
      }, { timeout: 5000 });
    }, { timeout: 10_000 });

    expect(await pendingStatus).toBe(404);
    expect(await pendingJoin).toEqual({ ok: false, code: 'EVENT_CHAT_NOT_FOUND' });
    expect(await pendingReceipt).toEqual({ ok: false, code: 'MESSAGE_NOT_FOUND' });
    expect(await pendingRead).toEqual({ ok: false, code: 'MESSAGE_NOT_FOUND' });
    expect(await db.eventChatMessage.count({ where: { eventId: event.id } })).toBe(1);
    const receipt = await db.eventChatMessageRecipient.findUniqueOrThrow({
      where: { messageId_recipientId: { messageId, recipientId: attendeeId } },
    });
    expect(receipt.deliveredAt).toBeNull();
    expect(receipt.readAt).toBeNull();
    const remainingRecipient = await connectSocket(`access_token=${(await signAccessToken(60, otherMemberId)).token}`);
    expect(await acknowledgeDelivery(remainingRecipient, event.id, messageId)).toMatchObject({ ok: true });
    expect((await messageDetail(event.id, messageId).expect(200)).body.deliveryStatus).toBe('PENDING');
  }, 15_000);
});
