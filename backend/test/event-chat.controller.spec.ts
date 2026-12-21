import type { INestApplication } from '@nestjs/common';
import { AuthRepository } from '../src/auth/auth.repository.js';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { PublicUser } from '../src/auth/auth.types.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventsModule } from '../src/events/events.module.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { verifiedAuthRepository, verifiedEmailClaims } from './fixtures/verified-email.js';

describe('Event chat API', () => {
  let app: INestApplication;
  let cookie: string;
  const eventId = '263c240c-f5d3-4fd3-a1d6-2c900c2089f9';
  const ownerId = '72718036-4005-4ad7-a733-f5cd70d726aa';
  const user: PublicUser = {
    id: 'ae71af0f-963c-4b9c-83bf-9133ef610820',
    fullName: 'Chat attendee',
    email: 'attendee@example.test',
    username: 'chat_attendee',
  };
  const message = {
    id: 'a0a7c7f8-15d9-47ab-87bf-555f70aaa8b7',
    eventId,
    text: '  Meet by the entrance.\nBring a jacket.',
    createdAt: new Date('2026-12-07T10:00:00Z'),
    sender: { id: user.id, fullName: user.fullName, username: user.username },
  };
  const path = `/events/${eventId}/messages`;
  const receiptsPath = `${path}/${message.id}/receipts`;
  const unreadPath = '/event-chats/unread-counts';
  const findUser = vi.fn<() => Promise<PublicUser | null>>();
  const lockEvent = vi.fn<() => Promise<{ id: string }[]>>();
  const findEvent = vi.fn<(args: Prisma.EventFindUniqueArgs) => Promise<unknown>>();
  const findUnreadEvents = vi.fn<(args: Prisma.EventFindManyArgs) => Promise<{
    id: string; title: string; _count: { chatMessages: number };
  }[]>>();
  const createMessage = vi.fn<(args: Prisma.EventChatMessageCreateArgs) => Promise<typeof message>>();
  const findMessage = vi.fn<
    (args: Prisma.EventChatMessageFindUniqueArgs) => Promise<
      (typeof message & { recipients: { recipientId: string }[]; attachments: [] }) | null
    >
  >();
  const findReceiptPage = vi.fn<(args: Prisma.EventChatMessageFindUniqueArgs) => Promise<unknown>>();

  beforeAll(async () => {
    const tx = {
      $queryRaw: lockEvent, event: { findUnique: findEvent },
      eventChatMessage: { create: createMessage, findUnique: findReceiptPage },
    };
    const module = await Test.createTestingModule({ imports: [EventsModule] })
      .overrideProvider(AuthRepository).useValue(verifiedAuthRepository)
      .overrideProvider(PrismaService).useValue({
        user: { findUnique: findUser },
        event: { findMany: findUnreadEvents },
        eventChatMessage: { findUnique: findMessage },
        $transaction: <T>(work: (client: typeof tx) => Promise<T>) => work(tx),
      })
      .overrideProvider(ConfigService).useValue(new ConfigService({
        JWT_ACCESS_SECRET: 'test-event-chat-access-secret', NODE_ENV: 'test',
      })).compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    cookie = `access_token=${await module.get(JwtService).signAsync(verifiedEmailClaims(user.id))}`;
  });

  beforeEach(() => {
    vi.resetAllMocks();
    findUser.mockResolvedValue(user);
    lockEvent.mockResolvedValue([{ id: eventId }]);
    createMessage.mockResolvedValue(message);
  });

  afterAll(async () => { await app?.close(); });

  const send = (body: object) => request(app.getHttpServer()).post(path).set('Cookie', cookie).send(body);
  const unreadCounts = () => request(app.getHttpServer()).get(unreadPath).set('Cookie', cookie);

  it('counts only the caller’s unread messages in accessible events with one bounded query', async () => {
    findUnreadEvents.mockResolvedValue([{ id: eventId, title: 'Trip', _count: { chatMessages: 3 } }]);
    await unreadCounts().expect('Cache-Control', 'no-store').expect(200, {
      items: [{ eventId, eventTitle: 'Trip', unreadCount: 3 }], nextCursor: null,
    });
    const unreadMessage = {
      senderId: { not: user.id }, text: { not: '' }, recipients: { some: { recipientId: user.id, readAt: null } },
    };
    expect(findUnreadEvents).toHaveBeenCalledExactlyOnceWith({
      where: {
        AND: [
          { OR: [{ ownerId: user.id }, { members: { some: { userId: user.id, user: { emailVerifiedAt: { not: null } } } } }], deletedAt: null },
          { chatMessages: { some: unreadMessage } },
        ],
      },
      orderBy: { id: 'asc' }, take: 21,
      select: { id: true, title: true, _count: { select: { chatMessages: { where: unreadMessage } } } },
    });
  });

  it('returns an empty unread page and rejects a cursor outside the caller’s visible events', async () => {
    findUnreadEvents.mockResolvedValue([]);
    await unreadCounts().expect(200, { items: [], nextCursor: null });
    const invalid = await unreadCounts().query({ cursor: eventId }).expect(400);
    expect(invalid.body.message).toBe('Invalid cursor');
  });

  it('requires authentication and a completed username to list unread counts', async () => {
    await request(app.getHttpServer()).get(unreadPath).expect(401);
    findUser.mockResolvedValue({ ...user, username: null });
    await unreadCounts().expect(403);
    expect(findUnreadEvents).not.toHaveBeenCalled();
  });

  it.each([{ limit: 0 }, { limit: 101 }, { limit: '1.5' }, { cursor: 'bad' }, { recipientId: ownerId }])(
    'rejects invalid unread count queries before looking up events (%j)', async query => {
      await unreadCounts().query(query).expect(400);
      expect(findUnreadEvents).not.toHaveBeenCalled();
    },
  );

  it('returns a canonical location and saves the original recipients with the message', async () => {
    findEvent.mockResolvedValue({
      id: eventId, ownerId, endTime: new Date(Date.now() + 60_000),
      members: [{ userId: ownerId }, { userId: user.id }],
    });

    const response = await send({ text: message.text }).expect(201)
      .expect('Location', `${path}/${message.id}`).expect('Cache-Control', 'no-store');
    expect(response.body).toEqual({ ...message, createdAt: message.createdAt.toISOString(), deliveryStatus: 'PENDING' });
    expect(createMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      data: {
        eventId, senderId: user.id, text: message.text, createdAt: expect.any(Date),
        recipients: { createMany: { data: [{ recipientId: ownerId }] } },
      },
    }));
  });

  it.each([
    ['blank', { text: ' \n\t' }],
    ['oversized', { text: 'a'.repeat(4001) }],
    ['with a null character', { text: 'hello\0' }],
    ['with a sender override', { text: 'Hello', senderId: ownerId }],
  ])('rejects a %s message before writing', async (_, body) => {
    await send(body).expect(400);
    expect(lockEvent).not.toHaveBeenCalled();
  });

  it('requires authentication and a completed username', async () => {
    await request(app.getHttpServer()).get(path).expect(401);
    findUser.mockResolvedValue({ ...user, username: null });
    await send({ text: message.text }).expect(403);
    expect(lockEvent).not.toHaveBeenCalled();
  });

  it('rejects posting after the event ends', async () => {
    findEvent.mockResolvedValue({ id: eventId, ownerId, endTime: new Date(Date.now() - 60_000), members: [{ userId: user.id }] });
    await send({ text: message.text }).expect(409);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it('scopes a single message to the requested event and its current participants', async () => {
    findMessage.mockResolvedValueOnce({ ...message, recipients: [{ recipientId: ownerId }], attachments: [] })
      .mockResolvedValueOnce(null);
    const get = () => request(app.getHttpServer()).get(`${path}/${message.id}`).set('Cookie', cookie);
    const response = await get().expect(200).expect('Cache-Control', 'no-store');
    expect(response.body).toEqual({ ...message, createdAt: message.createdAt.toISOString(), deliveryStatus: 'PENDING' });
    await get().expect(404);
    expect(findMessage).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: message.id, eventId,
        event: { OR: [{ ownerId: user.id }, { members: { some: { userId: user.id, user: { emailVerifiedAt: { not: null } } } } }], deletedAt: null },
      },
    }));
  });

  it('lists only the sender’s original recipients with a bounded page and public account fields', async () => {
    const recipient = { id: ownerId, fullName: 'Chat organizer', username: 'organizer' };
    const deliveredAt = new Date('2026-12-07T10:01:00Z');
    findReceiptPage.mockResolvedValue({ attachments: [], recipients: [{ recipient, deliveredAt, readAt: null, viewOnceOpenings: [] }] });

    const response = await request(app.getHttpServer()).get(receiptsPath).set('Cookie', cookie)
      .expect(200).expect('Cache-Control', 'no-store');
    expect(response.body).toEqual({
      items: [{ ...recipient, deliveryStatus: 'DELIVERED', deliveredAt: deliveredAt.toISOString(), readAt: null }],
      nextCursor: null,
    });
    expect(findReceiptPage).toHaveBeenCalledExactlyOnceWith({
      where: {
        id: message.id, eventId, senderId: user.id,
        event: { OR: [{ ownerId: user.id }, { members: { some: { userId: user.id, user: { emailVerifiedAt: { not: null } } } } }], deletedAt: null },
      },
      select: {
        attachments: { where: { viewOnce: { isNot: null } }, select: { id: true }, take: 1 },
        recipients: {
          orderBy: { recipientId: 'asc' }, take: 21,
          select: {
            recipient: { select: { id: true, fullName: true, username: true } }, deliveredAt: true, readAt: true,
            viewOnceOpenings: { select: { seenAt: true }, take: 1 },
          },
        },
      },
    });
  });

  it('distinguishes an empty receipt list from an inaccessible message even with a cursor', async () => {
    findReceiptPage.mockResolvedValueOnce({ attachments: [], recipients: [] }).mockResolvedValueOnce(null);
    const get = () => request(app.getHttpServer()).get(receiptsPath).set('Cookie', cookie);
    await get().expect(200, { items: [], nextCursor: null });
    const missing = await get().query({ cursor: ownerId }).expect(404);
    expect(missing.body.message).toBe('Message not found');
  });

  it('requires authentication and a completed username to view receipts', async () => {
    await request(app.getHttpServer()).get(receiptsPath).expect(401);
    findUser.mockResolvedValue({ ...user, username: null });
    await request(app.getHttpServer()).get(receiptsPath).set('Cookie', cookie).expect(403);
    expect(findReceiptPage).not.toHaveBeenCalled();
  });

  it.each([
    receiptsPath.replace(eventId, 'invalid'), receiptsPath.replace(message.id, 'invalid'),
    `${receiptsPath}?limit=0`, `${receiptsPath}?limit=101`, `${receiptsPath}?cursor=invalid`,
    `${receiptsPath}?senderId=${ownerId}`,
  ])('rejects invalid receipt input before querying the message (%s)', async url => {
    await request(app.getHttpServer()).get(url).set('Cookie', cookie).expect(400);
    expect(findReceiptPage).not.toHaveBeenCalled();
  });
});
