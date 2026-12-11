import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { PublicUser } from '../src/auth/auth.types.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { EventsModule } from '../src/events/events.module.js';
import type { Prisma } from '../src/generated/prisma/client.js';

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
  const findUser = vi.fn<() => Promise<PublicUser | null>>();
  const lockEvent = vi.fn<() => Promise<{ id: string }[]>>();
  const findEvent = vi.fn<(args: Prisma.EventFindUniqueArgs) => Promise<unknown>>();
  const createMessage = vi.fn<(args: Prisma.EventChatMessageCreateArgs) => Promise<typeof message>>();
  const findMessage = vi.fn<
    (args: Prisma.EventChatMessageFindUniqueArgs) => Promise<(typeof message & { recipients: { recipientId: string }[] }) | null>
  >();

  beforeAll(async () => {
    const tx = { $queryRaw: lockEvent, event: { findUnique: findEvent }, eventChatMessage: { create: createMessage } };
    const module = await Test.createTestingModule({ imports: [EventsModule] })
      .overrideProvider(PrismaService).useValue({
        user: { findUnique: findUser },
        eventChatMessage: { findUnique: findMessage },
        $transaction: <T>(work: (client: typeof tx) => Promise<T>) => work(tx),
      })
      .overrideProvider(ConfigService).useValue(new ConfigService({
        JWT_ACCESS_SECRET: 'test-event-chat-access-secret', NODE_ENV: 'test',
      })).compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    cookie = `access_token=${await module.get(JwtService).signAsync({ sub: user.id })}`;
  });

  beforeEach(() => {
    vi.resetAllMocks();
    findUser.mockResolvedValue(user);
    lockEvent.mockResolvedValue([{ id: eventId }]);
    createMessage.mockResolvedValue(message);
  });

  afterAll(async () => { await app?.close(); });

  const send = (body: object) => request(app.getHttpServer()).post(path).set('Cookie', cookie).send(body);

  it('returns a canonical location and saves the original recipients with the message', async () => {
    findEvent.mockResolvedValue({
      ownerId, endTime: new Date(Date.now() + 60_000),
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
    findEvent.mockResolvedValue({ ownerId, endTime: new Date(Date.now() - 60_000), members: [{ userId: user.id }] });
    await send({ text: message.text }).expect(409);
    expect(createMessage).not.toHaveBeenCalled();
  });

  it('scopes a single message to the requested event and its current participants', async () => {
    findMessage.mockResolvedValueOnce({ ...message, recipients: [{ recipientId: ownerId }] }).mockResolvedValueOnce(null);
    const get = () => request(app.getHttpServer()).get(`${path}/${message.id}`).set('Cookie', cookie);
    const response = await get().expect(200).expect('Cache-Control', 'no-store');
    expect(response.body).toEqual({ ...message, createdAt: message.createdAt.toISOString(), deliveryStatus: 'PENDING' });
    await get().expect(404);
    expect(findMessage).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: message.id, eventId,
        event: { OR: [{ ownerId: user.id }, { members: { some: { userId: user.id } } }], deletedAt: null },
      },
    }));
  });
});
