import type { INestApplication } from '@nestjs/common';
import { AuthRepository } from '../src/auth/auth.repository.js';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InMemoryMailTransport, MailTransport } from '@nestjs/mail';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../src/database/prisma.service.js';
import { InvitationStatus, Prisma } from '../src/generated/prisma/client.js';
import { InvitationsModule } from '../src/invitations/invitations.module.js';
import { verifiedAuthRepository, verifiedEmailClaims } from './fixtures/verified-email.js';

describe('Event invitations', () => {
  const now = new Date('2026-11-25T12:00:00Z');
  const organizer = { id: '0a61ccf4-12d8-4797-9c74-7d2f622ca51d', email: 'owner@example.com', fullName: 'Owner', username: 'owner' };
  const eventId = 'e4c6b8c5-b6cd-4719-a93e-b17013ce1056';
  const inviteeId = 'ccb5d43d-06a2-42ae-a475-b665cdf8d11d';
  const invitation = {
    id: 'd43bc536-725b-4ad5-9c58-b369c6ce1c48', eventId, inviteeEmail: 'guest@example.com',
    status: InvitationStatus.PENDING, createdAt: now, expiresAt: new Date('2026-11-26T12:00:00Z'), respondedAt: null,
  };
  const collection = `/events/${eventId}/invitations`;
  const resource = `${collection}/${invitation.id}`;
  const selected = { id: true, eventId: true, inviteeEmail: true, status: true, createdAt: true, expiresAt: true, respondedAt: true };
  const event = { ownerEmail: organizer.email, startTime: new Date('2026-11-29T12:00:00Z') };
  const findUser = vi.fn();
  const query = vi.fn();
  const findExisting = vi.fn();
  const findUniqueOrThrow = vi.fn();
  const insert = vi.fn();
  const findOne = vi.fn();
  const findMany = vi.fn();
  const recordOutbox = vi.fn();
  const recordResponseOutbox = vi.fn();
  const updateResponse = vi.fn();
  const createMember = vi.fn();
  const tx = {
    $queryRaw: query, $executeRaw: vi.fn(),
    user: { findUnique: findUser },
    eventInvitation: { findUnique: findExisting, findUniqueOrThrow, findFirst: findOne, findMany, create: insert, update: updateResponse },
    eventMember: { create: createMember },
    outboxEvent: { upsert: recordOutbox, create: recordResponseOutbox },
  };
  const transaction = vi.fn<(
    work: (client: typeof tx) => Promise<unknown>, options?: { isolationLevel: Prisma.TransactionIsolationLevel },
  ) => Promise<unknown>>();
  let app: INestApplication;
  let cookie: string;
  let recipientCookie: string;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const module = await Test.createTestingModule({ imports: [InvitationsModule] })
      .overrideProvider(MailTransport).useValue(new InMemoryMailTransport())
      .overrideProvider(AuthRepository).useValue(verifiedAuthRepository)
      .overrideProvider(PrismaService).useValue({
        $transaction: transaction, user: { findUnique: findUser },
      })
      .overrideProvider(ConfigService).useValue(new ConfigService({ JWT_ACCESS_SECRET: 'organizer-invitation-test-secret' }))
      .compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    cookie = `access_token=${await module.get(JwtService).signAsync(verifiedEmailClaims(organizer.id))}`;
    recipientCookie = `access_token=${await module.get(JwtService).signAsync(verifiedEmailClaims(inviteeId))}`;
  });

  beforeEach(() => {
    vi.resetAllMocks();
    findUser.mockResolvedValue(organizer);
    transaction.mockImplementation(work => work(tx));
    findExisting.mockResolvedValue(null);
    insert.mockResolvedValue(invitation);
    findOne.mockResolvedValue(invitation);
  });

  afterAll(async () => {
    await app?.close();
    vi.useRealTimers();
  });

  function post(email: string) {
    return request(app.getHttpServer()).post(collection).set('Cookie', cookie).send({ email });
  }

  it('normalizes the address, binds an existing account, and provides the organizer resource URL', async () => {
    query.mockResolvedValueOnce([event]).mockResolvedValueOnce([{ id: inviteeId }]);
    const response = await post('  Guest@Example.com  ').expect(201);
    expect(insert).toHaveBeenCalledExactlyOnceWith({
      data: { eventId, inviteeEmail: invitation.inviteeEmail, inviteeUserId: inviteeId, createdAt: now, expiresAt: invitation.expiresAt, emailRetryAt: now },
      select: selected,
    });
    expect(findExisting).toHaveBeenCalledExactlyOnceWith({
      where: { eventId_inviteeEmail: { eventId, inviteeEmail: invitation.inviteeEmail } },
      select: { ...selected, emailRetryAt: true },
    });
    expect(recordOutbox).toHaveBeenCalledExactlyOnceWith({
      where: { id: invitation.id }, update: {}, select: { id: true },
      create: { id: invitation.id, type: 'EVENT_INVITATION_CREATED', payload: { invitationId: invitation.id } },
    });
    expect(response.headers.location).toBe(resource);
    expect(response.headers['cache-control']).toBe('no-store');
    const reading = await request(app.getHttpServer()).get(resource).set('Cookie', cookie).expect(200);
    expect(reading.body).toEqual(response.body);
    expect(findOne).toHaveBeenCalledExactlyOnceWith({ where: { id: invitation.id, eventId, event: { ownerId: organizer.id, deletedAt: null } }, select: selected });
  });

  it('records an invitation before signup and uses an earlier event start as its deadline', async () => {
    const startTime = new Date('2026-11-25T13:00:00Z');
    query.mockResolvedValueOnce([{ ...event, startTime }]).mockResolvedValueOnce([]);
    await post(invitation.inviteeEmail).expect(201);
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      data: { eventId, inviteeEmail: invitation.inviteeEmail, inviteeUserId: null, createdAt: now, expiresAt: startTime, emailRetryAt: now },
    }));
  });

  it.each(Object.values(InvitationStatus))('preserves the original %s invite on a retry', async status => {
    query.mockResolvedValueOnce([event]);
    findExisting.mockResolvedValue({ ...invitation, status });
    const response = await post(invitation.inviteeEmail).expect(200);
    expect(response.body).toMatchObject({ id: invitation.id, status, expiresAt: invitation.expiresAt.toISOString() });
    expect(insert).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('reports an elapsed pending invite as expired on retry and lookup, including the exact cutoff', async () => {
    const elapsed = { ...invitation, expiresAt: now };
    query.mockResolvedValueOnce([{ ...event, startTime: now }]);
    findExisting.mockResolvedValue(elapsed);
    findOne.mockResolvedValue(elapsed);
    const replay = await post(invitation.inviteeEmail).expect(200);
    const read = await request(app.getHttpServer()).get(resource).set('Cookie', cookie).expect(200);
    expect(replay.body.status).toBe('EXPIRED');
    expect(read.body).toEqual(replay.body);
    expect(insert).not.toHaveBeenCalled();
  });

  it('requires an active event owned by the caller and hides inaccessible invitations', async () => {
    query.mockResolvedValueOnce([]);
    findOne.mockResolvedValue(null);
    await post(invitation.inviteeEmail).expect(404);
    expect(query.mock.calls[0]!.slice(1)).toEqual([eventId, organizer.id]);
    await request(app.getHttpServer()).get(resource).set('Cookie', cookie).expect(404);
    expect(findExisting).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it('rejects a self-invitation', async () => {
    query.mockResolvedValueOnce([event]);
    await post('OWNER@example.com').expect(400);
    expect(insert).not.toHaveBeenCalled();
  });

  it('rejects a new invitation at event start', async () => {
    query.mockResolvedValueOnce([{ ...event, startTime: now }]).mockResolvedValueOnce([]);
    await post(invitation.inviteeEmail).expect(409);
    expect(insert).not.toHaveBeenCalled();
  });

  it.each([{}, { email: 'invalid' }, { email: null }, { email: ['guest@example.com'] },
    { email: 'a'.repeat(245) + '@example.com' }, { email: invitation.inviteeEmail, status: 'ACCEPTED' },
    { email: invitation.inviteeEmail, inviteeUserId: inviteeId }])('rejects invalid inputs (%j)', async body => {
    await request(app.getHttpServer()).post(collection).set('Cookie', cookie).send(body).expect(400);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('requires login and completed username setup for both operations', async () => {
    await request(app.getHttpServer()).post(collection).send({ email: invitation.inviteeEmail }).expect(401);
    await request(app.getHttpServer()).get(resource).expect(401);
    findUser.mockResolvedValue({ ...organizer, username: null });
    await post(invitation.inviteeEmail).expect(403);
    await request(app.getHttpServer()).get(resource).set('Cookie', cookie).expect(403);
    expect(transaction).not.toHaveBeenCalled();
    expect(findOne).not.toHaveBeenCalled();
  });

  it('validates the event and invitation UUIDs', async () => {
    await request(app.getHttpServer()).post('/events/invalid/invitations').set('Cookie', cookie).send({ email: invitation.inviteeEmail }).expect(400);
    await request(app.getHttpServer()).get(`${collection}/invalid`).set('Cookie', cookie).expect(400);
    expect(transaction).not.toHaveBeenCalled();
    expect(findOne).not.toHaveBeenCalled();
  });

  describe('GET /invitations', () => {
    const entry = { id: invitation.id, status: InvitationStatus.PENDING, createdAt: now, expiresAt: invitation.expiresAt };

    function inbox(queryString = '') {
      return request(app.getHttpServer()).get(`/invitations${queryString}`).set('Cookie', recipientCookie);
    }

    beforeEach(() => {
      findUser.mockResolvedValue({ id: inviteeId, fullName: 'Riya', email: invitation.inviteeEmail, username: 'riya' });
      findMany.mockResolvedValue([]);
    });

    afterEach(() => { vi.setSystemTime(now); });

    it('uses the signed-in account, selects inbox fields, and returns an empty first page', async () => {
      const response = await inbox().expect(200).expect('Cache-Control', 'no-store');
      expect(response.body).toEqual({ items: [], nextCursor: null });
      expect(findMany).toHaveBeenCalledExactlyOnceWith({
        where: { inviteeUserId: inviteeId, inviteeEmail: invitation.inviteeEmail, event: { deletedAt: null } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 21, cursor: undefined,
        select: { id: true, status: true, createdAt: true, expiresAt: true },
      });
    });

    it('shows an unanswered invite as pending just before 6 PM and expired at 6 PM and 6:10 PM', async () => {
      const cutoff = new Date('2026-11-25T18:00:00+05:30');
      vi.setSystemTime(cutoff.getTime() - 60_000);
      const session = `access_token=${await app.get(JwtService).signAsync(verifiedEmailClaims(inviteeId))}`;
      findMany.mockResolvedValue([{ ...entry, expiresAt: cutoff }]);
      for (const [offsetMs, expectedStatus] of [[-1, 'PENDING'], [0, 'EXPIRED'], [600_000, 'EXPIRED']] as const) {
        vi.setSystemTime(cutoff.getTime() + offsetMs);
        const response = await request(app.getHttpServer()).get('/invitations').set('Cookie', session).expect(200);
        expect(response.body).toEqual({
          items: [{ id: entry.id, status: expectedStatus, createdAt: now.toISOString(), expiresAt: cutoff.toISOString() }],
          nextCursor: null,
        });
      }
    });

    it.each([InvitationStatus.ACCEPTED, InvitationStatus.DECLINED, InvitationStatus.EXPIRED])(
      'preserves a recorded %s after the deadline', async status => {
        findMany.mockResolvedValue([{ ...entry, status, expiresAt: now }]);
        const response = await inbox().expect(200);
        expect(response.body.items[0].status).toBe(status);
      },
    );

    it.each(['limit=0', 'limit=101', 'limit=1.5', 'limit=1&limit=2', 'cursor=invalid',
      `inviteeUserId=${organizer.id}`, 'email=other@example.com'])('rejects query input %s', async queryString => {
      await inbox(`?${queryString}`).expect(400);
      expect(findMany).not.toHaveBeenCalled();
    });

    it('requires login and a completed username', async () => {
      await request(app.getHttpServer()).get('/invitations').expect(401);
      findUser.mockResolvedValue({ id: inviteeId, username: null });
      await inbox().expect(403);
      expect(findMany).not.toHaveBeenCalled();
    });
  });

  describe('GET /invitations/:invitationId', () => {
    const path = `/invitations/${invitation.id}`;
    const preview = {
      id: invitation.id, status: InvitationStatus.PENDING,
      event: {
        title: 'Study weekend', startTime: event.startTime, endTime: new Date('2026-11-30T15:00:00Z'), scheduleVersion: 2,
        owner: { fullName: organizer.fullName, username: organizer.username, email: organizer.email },
      },
    };

    function open(invitationId = invitation.id) {
      return request(app.getHttpServer()).get(`/invitations/${invitationId}`).set('Cookie', recipientCookie);
    }

    beforeEach(() => {
      findUser.mockResolvedValue({ id: inviteeId, fullName: 'Riya', email: invitation.inviteeEmail, username: 'riya' });
      findExisting.mockResolvedValue(preview);
      findUniqueOrThrow.mockResolvedValue({ expiresAt: now });
    });

    it('returns only the preview fields and computes expiry at the deadline', async () => {
      const response = await open().expect(200).expect('Cache-Control', 'no-store');
      expect(response.body).toEqual({
        id: preview.id, status: 'EXPIRED',
        organizer: preview.event.owner,
        event: {
          title: preview.event.title, startTime: preview.event.startTime.toISOString(),
          endTime: preview.event.endTime.toISOString(), scheduleVersion: 2, timeZone: 'UTC',
        },
      });
      expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
      expect(findExisting).toHaveBeenCalledExactlyOnceWith({
        where: { id: preview.id, inviteeUserId: inviteeId, inviteeEmail: invitation.inviteeEmail, event: { deletedAt: null } },
        select: {
          id: true, status: true,
          event: { select: {
            title: true, startTime: true, endTime: true, scheduleVersion: true,
            owner: { select: { fullName: true, username: true, email: true } },
          } },
        },
      });
      expect(findUniqueOrThrow).toHaveBeenCalledExactlyOnceWith({ where: { id: preview.id }, select: { expiresAt: true } });
      expect(query).not.toHaveBeenCalled();
    });

    it.each([InvitationStatus.PENDING, InvitationStatus.ACCEPTED, InvitationStatus.DECLINED, InvitationStatus.EXPIRED])(
      'returns %s before the deadline or when already recorded', async status => {
        findExisting.mockResolvedValue({ ...preview, status });
        if (status === InvitationStatus.PENDING) findUniqueOrThrow.mockResolvedValue({ expiresAt: invitation.expiresAt });
        const response = await open().expect(200);
        expect(response.body.status).toBe(status);
      },
    );

    it('returns 404 when the recipient has no visible invitation with that ID', async () => {
      findExisting.mockResolvedValue(null);
      const response = await open().expect(404);
      expect(response.body.message).toBe('Invitation not found');
      expect(findUniqueOrThrow).not.toHaveBeenCalled();
    });

    it('requires login, completed username setup, and a valid UUID', async () => {
      await request(app.getHttpServer()).get(path).expect(401);
      await open('invalid').expect(400);
      findUser.mockResolvedValue({ id: inviteeId, username: null });
      await open().expect(403);
      expect(transaction).not.toHaveBeenCalled();
    });
  });

  describe('PUT /invitations/:invitationId/response', () => {
    const path = `/invitations/${invitation.id}/response`;
    const schedule = { id: eventId, startTime: event.startTime, endTime: new Date('2026-11-30T15:00:00Z'), scheduleVersion: 2 };
    const accept = { status: 'ACCEPTED', scheduleVersion: schedule.scheduleVersion };

    function respond(body: object, invitationId = invitation.id) {
      return request(app.getHttpServer()).put(`/invitations/${invitationId}/response`).set('Cookie', recipientCookie).send(body);
    }

    beforeEach(() => {
      findUser.mockResolvedValue({ id: inviteeId, fullName: 'Riya', email: invitation.inviteeEmail, username: 'riya' });
      query.mockResolvedValue([schedule]);
      findExisting.mockResolvedValue(invitation);
    });

    it.each([InvitationStatus.ACCEPTED, InvitationStatus.DECLINED])('records %s on the recipient invitation', async status => {
      updateResponse.mockResolvedValue({ id: invitation.id, status, respondedAt: now });
      const response = await respond({ status, scheduleVersion: schedule.scheduleVersion }).expect(200).expect('Cache-Control', 'no-store');

      expect(response.body).toEqual({ id: invitation.id, status, respondedAt: now.toISOString() });
      expect(query.mock.calls[0]!.slice(1)).toEqual([invitation.id, inviteeId]);
      expect(updateResponse).toHaveBeenCalledExactlyOnceWith({
        where: { id: invitation.id }, data: { status, respondedAt: now },
        select: { id: true, status: true, respondedAt: true },
      });
      expect(recordResponseOutbox).toHaveBeenCalledExactlyOnceWith({
        data: { type: 'EVENT_INVITATION_RESPONDED', payload: { invitationId: invitation.id } }, select: { id: true },
      });
      if (status === InvitationStatus.ACCEPTED) {
        expect(createMember).toHaveBeenCalledExactlyOnceWith({
          data: { eventId, userId: inviteeId, joinedAt: now, confirmedScheduleVersion: schedule.scheduleVersion },
          select: { eventId: true },
        });
      } else {
        expect(createMember).not.toHaveBeenCalled();
      }
    });

    it.each(['ACCEPTED', 'DECLINED'])('rejects stale %s and returns the current schedule', async status => {
      const response = await respond({ status, scheduleVersion: 1 }).expect(409);
      expect(response.body).toMatchObject({
        code: 'EVENT_SCHEDULE_CHANGED',
        event: {
          startTime: schedule.startTime.toISOString(), endTime: schedule.endTime.toISOString(),
          scheduleVersion: schedule.scheduleVersion, timeZone: 'UTC',
        },
      });
      expect(updateResponse).not.toHaveBeenCalled();
      expect(createMember).not.toHaveBeenCalled();
      expect(recordResponseOutbox).not.toHaveBeenCalled();
    });

    it('returns a completed response again after the deadline and rejects the opposite response', async () => {
      const respondedAt = new Date(now.getTime() - 60_000);
      findExisting.mockResolvedValue({ ...invitation, status: InvitationStatus.ACCEPTED, expiresAt: now, respondedAt });
      const replay = await respond(accept).expect(200);
      expect(replay.body).toEqual({ id: invitation.id, status: 'ACCEPTED', respondedAt: respondedAt.toISOString() });
      await respond({ ...accept, status: 'DECLINED' }).expect(409);
      expect(updateResponse).not.toHaveBeenCalled();
      expect(createMember).not.toHaveBeenCalled();
      expect(recordResponseOutbox).not.toHaveBeenCalled();
    });

    it('rejects a pending invitation at the exact deadline', async () => {
      findExisting.mockResolvedValue({ ...invitation, expiresAt: now });
      const expired = await respond(accept).expect(409);
      expect(expired.body.message).toBe('Invitation has expired');
      expect(updateResponse).not.toHaveBeenCalled();
      expect(createMember).not.toHaveBeenCalled();
    });

    it('hides invitations outside the recipient’s active inbox', async () => {
      query.mockResolvedValue([]);
      await respond(accept).expect(404);
      expect(findExisting).not.toHaveBeenCalled();
      expect(updateResponse).not.toHaveBeenCalled();
    });

    it.each([{}, { ...accept, status: 'PENDING' }, { ...accept, status: 'EXPIRED' }, { ...accept, status: null },
      { ...accept, status: ['ACCEPTED'] }, { ...accept, userId: inviteeId }, { status: 'ACCEPTED' },
      { ...accept, scheduleVersion: 0 }, { ...accept, scheduleVersion: 1.5 },
      { ...accept, scheduleVersion: '2' }, { ...accept, scheduleVersion: 2_147_483_648 },
    ])('rejects an invalid response body (%j)', async body => {
      await respond(body).expect(400);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('requires authentication, completed username setup, and a valid UUID', async () => {
      await request(app.getHttpServer()).put(path).send(accept).expect(401);
      await respond(accept, 'invalid').expect(400);
      findUser.mockResolvedValue({ id: inviteeId, username: null });
      await respond(accept).expect(403);
      expect(transaction).not.toHaveBeenCalled();
    });
  });
});
