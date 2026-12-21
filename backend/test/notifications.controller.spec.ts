import type { INestApplication } from '@nestjs/common';
import { AuthRepository } from '../src/auth/auth.repository.js';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { IncomingMessage, ServerResponse, type Server } from 'node:http';
import { Socket } from 'node:net';
import { PrismaService } from '../src/database/prisma.service.js';
import { NotificationFeedRepository } from '../src/notifications/notification-feed.repository.js';
import { NotificationsModule } from '../src/notifications/notifications.module.js';
import { verifiedAuthRepository, verifiedEmailClaims } from './fixtures/verified-email.js';

describe('GET /notifications', () => {
  const recipient = {
    id: '53b47e46-dd35-4019-a0cf-f64190dcacc5', fullName: 'Test recipient',
    email: 'recipient@example.test', username: 'recipient',
  };
  const notification = {
    id: 'aa0c57e3-64ad-4e2e-8d64-02d0eed8a04d', type: 'EVENT_RESCHEDULED',
    eventId: 'e2676ae2-f4ad-4011-becc-cf0980b07b63', title: 'Event rescheduled',
    body: 'Please confirm whether you can still attend.', createdAt: new Date('2026-12-02T09:00:00Z'), readAt: null,
  };
  const next = {
    ...notification, id: '051998d9-05b7-478d-a52d-eccb6fe0c2bb',
    type: 'EVENT_INVITATION_CREATED', title: 'New event invitation', body: 'You were invited to “Weekend Plan”.',
    readAt: new Date('2026-12-02T10:00:00Z'),
  };
  const rescheduleRow = { ...notification, outboxEventId: '0af96ec3-7927-490d-9769-0f91e624a4ac', unreadCount: null };
  const invitationId = '5d580fed-5721-4ccf-b935-ec9ecad383e4';
  const invitationRow = { ...next, outboxEventId: invitationId, unreadCount: null };
  const findUser = vi.fn();
  const findNotifications = vi.fn();
  let app: INestApplication<Server>;
  let cookie: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [NotificationsModule] })
      .overrideProvider(AuthRepository).useValue(verifiedAuthRepository)
      .overrideProvider(PrismaService).useValue({ user: { findUnique: findUser } })
      .overrideProvider(NotificationFeedRepository).useValue({ findPage: findNotifications })
      .overrideProvider(ConfigService).useValue(new ConfigService({ JWT_ACCESS_SECRET: 'notification-feed-test-secret' }))
      .compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    cookie = `access_token=${await module.get(JwtService).signAsync(verifiedEmailClaims(recipient.id))}`;
  });

  beforeEach(() => {
    vi.resetAllMocks();
    findUser.mockResolvedValue(recipient);
    findNotifications.mockResolvedValue([rescheduleRow]);
  });

  afterAll(async () => {
    await app?.close();
  });

  function getFeed(query = '', accessCookie = cookie) {
    // Exercise the Nest HTTP pipeline without opening a loopback connection.
    const request = new IncomingMessage(new Socket());
    request.method = 'GET';
    request.url = `/notifications${query}`;
    request.headers.cookie = accessCookie;
    const response = new ServerResponse(request);
    return new Promise<{ status: number; cacheControl: unknown; body: unknown }>(resolve => {
      vi.spyOn(response, 'end').mockImplementation(chunk => {
        resolve({
          status: response.statusCode,
          cacheControl: response.getHeader('Cache-Control'),
          body: JSON.parse(String(chunk)),
        });
        return response;
      });
      app.getHttpServer().emit('request', request, response);
    });
  }

  it('returns only public fields for the caller with a bounded default page', async () => {
    expect(await getFeed()).toEqual({
      status: 200,
      cacheControl: 'no-store',
      body: { items: [{ ...notification, createdAt: notification.createdAt.toISOString() }], nextCursor: null },
    });
    expect(findNotifications).toHaveBeenCalledExactlyOnceWith(recipient.id, 21, undefined);
  });

  it.each([[1, '1 unread message'], [5, '5 unread messages']] as const)(
    'presents an event with %i unread messages without exposing receipt or outbox details', async (unreadCount, body) => {
      const chat = { ...notification, type: 'EVENT_CHAT_UNREAD', title: 'Goa Trip', unreadCount };
      findNotifications.mockResolvedValue([{ ...chat, outboxEventId: null, body: null }]);
      expect(await getFeed()).toEqual({
        status: 200, cacheControl: 'no-store',
        body: { items: [{ ...chat, body, createdAt: chat.createdAt.toISOString() }], nextCursor: null },
      });
    },
  );

  it('pages across tied creation times and returns the exact invitation link', async () => {
    findNotifications.mockResolvedValue([rescheduleRow, invitationRow]);
    expect(await getFeed('?limit=1')).toMatchObject({
      status: 200, body: { items: [{ id: notification.id }], nextCursor: notification.id },
    });

    expect(await getFeed(`?limit=1&cursor=${notification.id}`)).toEqual({
      status: 200,
      cacheControl: 'no-store',
      body: {
        items: [{ ...next, createdAt: next.createdAt.toISOString(), readAt: next.readAt.toISOString(), invitationId }],
        nextCursor: null,
      },
    });
    expect(findNotifications).toHaveBeenLastCalledWith(recipient.id, 3, notification.id);
  });

  it('returns an empty feed and rejects a cursor outside the caller’s feed', async () => {
    findNotifications.mockResolvedValue([]);
    expect(await getFeed()).toMatchObject({ status: 200, body: { items: [], nextCursor: null } });
    expect(await getFeed(`?cursor=${next.id}`)).toMatchObject({ status: 400, body: { message: 'Invalid cursor' } });
  });

  it('requires authentication and completed username setup', async () => {
    expect((await getFeed('', '')).status).toBe(401);
    findUser.mockResolvedValue({ ...recipient, username: null });
    expect((await getFeed()).status).toBe(403);
    expect(findNotifications).not.toHaveBeenCalled();
  });

  it.each(['?cursor=invalid', '?limit=101', '?limit=0', '?recipientId=another-user'])(
    'rejects an invalid query (%s) before reading notifications', async query => {
      expect((await getFeed(query)).status).toBe(400);
      expect(findNotifications).not.toHaveBeenCalled();
    },
  );
});
