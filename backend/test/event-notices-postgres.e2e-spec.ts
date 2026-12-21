import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import request from 'supertest';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventsModule } from '../src/events/events.module.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { emailVerifiedAt, verifiedEmailClaims } from './fixtures/verified-email.js';

const testDatabaseUrl = process.env.PLANORA_TEST_DATABASE_URL;

describe.runIf(testDatabaseUrl)('Event notices with PostgreSQL', () => {
  let app: INestApplication;
  let db: PrismaClient;
  const owner = { id: randomUUID(), cookie: '' };
  const attendee = { id: randomUUID(), cookie: '' };
  const reconfirming = { id: randomUUID(), cookie: '' };
  const invitee = { id: randomUUID(), cookie: '' };
  const users = [owner, attendee, reconfirming, invitee];
  const announcement = { title: 'Updated venue', body: 'Meet at the north entrance.' };

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: testDatabaseUrl, options: '-c timezone=UTC' }) });
    const module = await Test.createTestingModule({ imports: [EventsModule] })
      .overrideProvider(PrismaService).useValue(db)
      .overrideProvider(ConfigService).useValue(new ConfigService({
        JWT_ACCESS_SECRET: 'postgres-event-notice-test-secret', NODE_ENV: 'test',
      })).compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    await db.user.createMany({ data: users.map(({ id }) => ({
      id, fullName: 'Notice participant', email: `${id}@example.test`,
      username: id.replaceAll('-', '').slice(0, 30), signInMethod: 'PASSWORD', emailVerifiedAt,
    })) });
    const jwt = module.get(JwtService);
    await Promise.all(users.map(async user => {
      user.cookie = `access_token=${await jwt.signAsync(verifiedEmailClaims(user.id))}`;
    }));
  });

  afterAll(async () => {
    try {
      await db?.user.deleteMany({ where: { id: { in: users.map(user => user.id) } } });
    } finally {
      await app?.close();
      await db?.$disconnect();
    }
  });

  function createEvent({ ended = false, members = [attendee, reconfirming] } = {}) {
    const now = Date.now();
    return db.event.create({ data: {
      ownerId: owner.id,
      title: 'Notice event',
      scheduleVersion: 2,
      startTime: new Date(now + (ended ? -120 : 60) * 60_000),
      endTime: new Date(now + (ended ? -60 : 120) * 60_000),
      members: { create: members.map(({ id }) => ({ userId: id, confirmedScheduleVersion: id === reconfirming.id ? 1 : 2 })) },
    } });
  }

  const path = (eventId: string) => `/events/${eventId}/notices`;
  const post = (eventId: string, cookie = owner.cookie, body: Record<string, unknown> = announcement) =>
    request(app.getHttpServer()).post(path(eventId)).set('Cookie', cookie).send(body);
  const list = (eventId: string, cookie = owner.cookie) =>
    request(app.getHttpServer()).get(path(eventId)).set('Cookie', cookie);
  const detail = (eventId: string, noticeId: string, cookie = owner.cookie) =>
    request(app.getHttpServer()).get(`${path(eventId)}/${noticeId}`).set('Cookie', cookie);

  it('lets the organizer post multiple notices after the event ends and returns the canonical detail URL', async () => {
    const event = await createEvent({ ended: true });
    const { body, headers } = await post(event.id, owner.cookie, {
      title: ` ${announcement.title} `, body: ` ${announcement.body}\n`,
    }).expect('Cache-Control', 'no-store').expect(201);
    expect(body).toEqual({ ...announcement, id: expect.any(String), authorId: owner.id, eventId: event.id, createdAt: expect.any(String) });
    expect(headers.location).toBe(`${path(event.id)}/${body.id}`);
    await detail(event.id, body.id).expect('Cache-Control', 'no-store').expect(200, body);

    const second = await post(event.id, owner.cookie, { title: 'Follow-up', body: 'Thanks for coming.' }).expect(201);
    expect(second.body.id).not.toBe(body.id);
    const notices = await db.eventNotice.findMany({ where: { eventId: event.id }, select: { id: true } });
    expect(notices.map(({ id }) => id)).toEqual(expect.arrayContaining([body.id, second.body.id]));
    expect((await db.event.findUniqueOrThrow({ where: { id: event.id } })).updatedAt).toEqual(event.updatedAt);
  });

  it('allows accepted and reconfirming attendees to list and read notices while denying them posting access', async () => {
    const event = await createEvent();
    await list(event.id, attendee.cookie).expect(200, { items: [], nextCursor: null });
    const { body } = await post(event.id).expect(201);

    for (const member of [attendee, reconfirming]) {
      await list(event.id, member.cookie).expect('Cache-Control', 'no-store').expect(200, { items: [body], nextCursor: null });
      await detail(event.id, body.id, member.cookie).expect(200, body);
      await post(event.id, member.cookie).expect(404);
    }
    expect(await db.eventNotice.count({ where: { eventId: event.id } })).toBe(1);
  });

  it('lets the organizer post for an invite-only group and keeps notices private from a pending invitee', async () => {
    const event = await createEvent({ members: [] });
    await post(event.id).expect(404);
    await db.eventInvitation.create({ data: {
      eventId: event.id, inviteeUserId: invitee.id, inviteeEmail: `${invitee.id}@example.test`, expiresAt: event.startTime,
    } });

    const { body } = await post(event.id).expect(201);
    await list(event.id, invitee.cookie).expect(404);
    await detail(event.id, body.id, invitee.cookie).expect(404);
    await post(event.id, invitee.cookie).expect(404);
    await request(app.getHttpServer()).get(path(event.id)).expect(401);
  });

  it('revokes access to existing notices when the last attendee declines reconfirmation', async () => {
    const event = await createEvent({ members: [reconfirming] });
    const { body } = await post(event.id).expect(201);
    await detail(event.id, body.id, reconfirming.cookie).expect(200, body);
    await request(app.getHttpServer()).put(`/events/${event.id}/reconfirmation`).set('Cookie', reconfirming.cookie)
      .send({ status: 'DECLINED', scheduleVersion: event.scheduleVersion }).expect(204);

    await list(event.id, reconfirming.cookie).expect(404);
    await detail(event.id, body.id, reconfirming.cookie).expect(404);
    await list(event.id).expect(200, { items: [body], nextCursor: null });
  });

  it('hides notices and blocks posting while the event is deleted and restores notice access with the event', async () => {
    const event = await createEvent();
    const { body } = await post(event.id).expect(201);
    await request(app.getHttpServer()).delete(`/events/${event.id}`).set('Cookie', owner.cookie).expect(204);

    await post(event.id).expect(404);
    await list(event.id).expect(404);
    await detail(event.id, body.id, attendee.cookie).expect(404);

    await request(app.getHttpServer()).post(`/events/${event.id}/restore`).set('Cookie', owner.cookie).expect(200);
    await list(event.id, attendee.cookie).expect(200, { items: [body], nextCursor: null });
  });

  it('uses a stable cursor across timestamp ties and rejects IDs from another event', async () => {
    const first = await createEvent();
    const second = await createEvent();
    const createdAt = new Date();
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort().reverse();
    await db.eventNotice.createMany({ data: ids.map(id => ({
      ...announcement, id, eventId: first.id, authorId: owner.id, createdAt,
    })) });
    const { body: foreignNotice } = await post(second.id).expect(201);

    const page = await list(first.id, attendee.cookie).query({ limit: 2 }).expect(200);
    expect(page.body.items.map(({ id }: { id: string }) => id)).toEqual(ids.slice(0, 2));
    expect(page.body.nextCursor).toBe(ids[1]);
    const finalPage = await list(first.id, attendee.cookie).query({ limit: 2, cursor: page.body.nextCursor }).expect(200);
    expect(finalPage.body.items.map(({ id }: { id: string }) => id)).toEqual(ids.slice(2));
    expect(finalPage.body.nextCursor).toBeNull();

    await detail(first.id, foreignNotice.id, attendee.cookie).expect(404);
    await list(first.id, attendee.cookie).query({ cursor: foreignNotice.id }).expect(400);
    await list(first.id, attendee.cookie).query({ limit: 101 }).expect(400);
    await post(first.id, owner.cookie, { ...announcement, authorId: attendee.id }).expect(400);
  });

  describe('notice comments', () => {
    const commentsPath = (eventId: string, noticeId: string) => `${path(eventId)}/${noticeId}/comments`;
    const postComment = (eventId: string, noticeId: string, cookie = owner.cookie, input = { body: 'Thanks for the update.' }) =>
      request(app.getHttpServer()).post(commentsPath(eventId, noticeId)).set('Cookie', cookie).send(input);
    const listComments = (eventId: string, noticeId: string, cookie = owner.cookie) =>
      request(app.getHttpServer()).get(commentsPath(eventId, noticeId)).set('Cookie', cookie);
    async function postNotice(eventId: string): Promise<string> {
      const { body } = await post(eventId).expect(201);
      return body.id;
    }

    it('lets the organizer and both kinds of current attendee post and list after the event ends', async () => {
      const event = await createEvent({ ended: true });
      const noticeId = await postNotice(event.id);
      const currentParticipants = [owner, attendee, reconfirming];
      await listComments(event.id, noticeId, attendee.cookie).expect(200, { items: [], nextCursor: null });

      const body = 'a'.repeat(2000);
      const comments = await Promise.all(currentParticipants.map(async author => {
        const { body: saved } = await postComment(event.id, noticeId, author.cookie, { body: ` ${body}\n` })
          .expect('Cache-Control', 'no-store').expect(201);
        expect(saved).toEqual({
          id: expect.any(String), noticeId, body, createdAt: expect.any(String),
          author: { id: author.id, fullName: 'Notice participant', username: author.id.replaceAll('-', '').slice(0, 30) },
        });
        return saved;
      }));

      for (const viewer of currentParticipants) {
        const { body: page } = await listComments(event.id, noticeId, viewer.cookie).expect('Cache-Control', 'no-store').expect(200);
        expect(page.items).toHaveLength(comments.length);
        expect(page.items).toEqual(expect.arrayContaining(comments));
        expect(page.nextCursor).toBeNull();
      }
    });

    it('requires authentication, excludes pending invitees, and rejects invalid comment bodies', async () => {
      const event = await createEvent();
      const noticeId = await postNotice(event.id);
      await db.eventInvitation.create({ data: {
        eventId: event.id, inviteeUserId: invitee.id, inviteeEmail: `${invitee.id}@example.test`, expiresAt: event.startTime,
      } });

      await listComments(event.id, noticeId, invitee.cookie).expect(404);
      await postComment(event.id, noticeId, invitee.cookie).expect(404);
      await request(app.getHttpServer()).get(commentsPath(event.id, noticeId)).expect(401);
      await request(app.getHttpServer()).post(commentsPath(event.id, noticeId)).send({ body: 'Hello' }).expect(401);
      await postComment(event.id, noticeId, owner.cookie, { body: 'a'.repeat(2001) }).expect(400);
      await postComment(event.id, noticeId, owner.cookie, { body: ' \n\t ' }).expect(400);
      await listComments(event.id, 'invalid-notice-id').expect(400);
      expect(await db.eventNoticeComment.count({ where: { noticeId } })).toBe(0);
    });

    it('keeps existing comments visible to current members when their author declines reconfirmation', async () => {
      const event = await createEvent();
      const noticeId = await postNotice(event.id);
      const { body } = await postComment(event.id, noticeId, reconfirming.cookie).expect(201);

      await request(app.getHttpServer()).put(`/events/${event.id}/reconfirmation`).set('Cookie', reconfirming.cookie)
        .send({ status: 'DECLINED', scheduleVersion: event.scheduleVersion }).expect(204);

      await postComment(event.id, noticeId, reconfirming.cookie).expect(404);
      await listComments(event.id, noticeId, reconfirming.cookie).expect(404);
      await listComments(event.id, noticeId, attendee.cookie).expect(200, { items: [body], nextCursor: null });
    });

    it('hides comments in Trash and restores access with the event', async () => {
      const event = await createEvent();
      const noticeId = await postNotice(event.id);
      const { body } = await postComment(event.id, noticeId, attendee.cookie).expect(201);

      await request(app.getHttpServer()).delete(`/events/${event.id}`).set('Cookie', owner.cookie).expect(204);
      await listComments(event.id, noticeId, attendee.cookie).expect(404);
      await postComment(event.id, noticeId).expect(404);

      await request(app.getHttpServer()).post(`/events/${event.id}/restore`).set('Cookie', owner.cookie).expect(200);
      await listComments(event.id, noticeId, attendee.cookie).expect(200, { items: [body], nextCursor: null });
    });

    it('paginates from oldest to newest, breaks timestamp ties, and keeps IDs scoped to their parent', async () => {
      const event = await createEvent();
      const otherEvent = await createEvent();
      const noticeId = await postNotice(event.id);
      const otherNoticeId = await postNotice(event.id);
      const createdAt = new Date();
      const [newestId, ...tiedIds] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()].sort();
      const commentData = { noticeId, body: 'Comment', authorId: owner.id };
      await db.eventNoticeComment.createMany({ data: [
        ...tiedIds.map(id => ({ ...commentData, id, createdAt })),
        { ...commentData, id: newestId, createdAt: new Date(createdAt.getTime() + 1000) },
      ] });
      const { body: otherComment } = await postComment(event.id, otherNoticeId).expect(201);

      const first = await listComments(event.id, noticeId).query({ limit: 2 }).expect(200);
      expect(first.body.items.map(({ id }: { id: string }) => id)).toEqual(tiedIds.slice(0, 2));
      expect(first.body.nextCursor).toBe(tiedIds[1]);
      const second = await listComments(event.id, noticeId).query({ limit: 2, cursor: first.body.nextCursor }).expect(200);
      expect(second.body.items.map(({ id }: { id: string }) => id)).toEqual([tiedIds[2], newestId]);
      expect(second.body.nextCursor).toBeNull();

      await listComments(event.id, noticeId).query({ cursor: otherComment.id }).expect(400);
      await listComments(otherEvent.id, noticeId).expect(404);
      await postComment(otherEvent.id, noticeId).expect(404);
    });

    it('waits for an in-flight membership removal before allowing a comment insert', async () => {
      const event = await createEvent();
      const noticeId = await postNotice(event.id);
      let pendingStatus: Promise<number> | undefined;

      await db.$transaction(async tx => {
        const [backend] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid FROM "Event" WHERE "id" = ${event.id}::uuid FOR NO KEY UPDATE`;
        await tx.eventMember.delete({ where: { eventId_userId: { eventId: event.id, userId: attendee.id } } });
        pendingStatus = postComment(event.id, noticeId, attendee.cookie).then(({ status }) => status);

        await vi.waitFor(async () => {
          const [activity] = await db.$queryRaw<{ blocked: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${backend!.pid}::integer = ANY(pg_blocking_pids(pid))) AS blocked`;
          expect(activity?.blocked).toBe(true);
        }, { timeout: 5000 });
      }, { timeout: 10_000 });

      expect(await pendingStatus).toBe(404);
      expect(await db.eventNoticeComment.count({ where: { noticeId } })).toBe(0);
    }, 15_000);
  });
});
