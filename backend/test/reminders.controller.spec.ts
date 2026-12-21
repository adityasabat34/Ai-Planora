import type { INestApplication } from '@nestjs/common';
import { AuthRepository } from '../src/auth/auth.repository.js';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { IncomingMessage, ServerResponse, type Server } from 'node:http';
import { Socket } from 'node:net';
import { PrismaService } from '../src/database/prisma.service.js';
import { RemindersModule } from '../src/reminders/reminders.module.js';
import { verifiedAuthRepository, verifiedEmailClaims } from './fixtures/verified-email.js';

describe('Standalone reminders', () => {
  const user = {
    id: '72c593fc-8581-4d5f-ab50-43300cc7ad77', fullName: 'Riya', email: 'riya@example.test', username: 'riya',
  };
  const reminder = {
    id: '8e35472b-9995-44d2-acad-ad16283955cf', message: 'Pay the electricity bill',
    dueAt: new Date('2035-01-03T13:30:00Z'), deliveredAt: null,
  };
  const idPath = `/reminders/${reminder.id}`;
  const input = { message: ' Pay the electricity bill ', dueAt: '2035-01-03T19:00:00+05:30' };
  const reminderResponse = { ...reminder, dueAt: reminder.dueAt.toISOString() };
  const findUser = vi.fn();
  const deleteMany = vi.fn();
  const tx = {
    $queryRaw: vi.fn(), $executeRaw: vi.fn(), outboxEvent: { create: vi.fn() },
    reminder: { create: vi.fn(), findMany: vi.fn(), update: vi.fn() },
  };
  const transaction = vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx));
  let app: INestApplication<Server>;
  let cookie: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [RemindersModule] })
      .overrideProvider(AuthRepository).useValue(verifiedAuthRepository)
      .overrideProvider(PrismaService).useValue({
        user: { findUnique: findUser }, reminder: { deleteMany }, $transaction: transaction,
      })
      .overrideProvider(ConfigService).useValue(new ConfigService({ JWT_ACCESS_SECRET: 'reminders-test-secret' }))
      .compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    cookie = `access_token=${await module.get(JwtService).signAsync(verifiedEmailClaims(user.id))}`;
  });

  beforeEach(() => {
    vi.resetAllMocks();
    findUser.mockResolvedValue(user);
    tx.reminder.create.mockResolvedValue({ ...reminder, revision: 1 });
    tx.reminder.findMany.mockResolvedValue([reminder]);
    tx.reminder.update.mockResolvedValue({ ...reminder, revision: 1 });
    tx.$queryRaw.mockResolvedValue([{ ...reminder, userId: user.id, revision: 1 }]);
    deleteMany.mockResolvedValue({ count: 1 });
  });

  afterAll(async () => { await app?.close(); });

  function request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path = '/reminders', body?: object, accessCookie = cookie) {
    const incoming = new IncomingMessage(new Socket());
    incoming.method = method;
    incoming.url = path;
    incoming.headers.cookie = accessCookie;
    if (body) {
      const content = Buffer.from(JSON.stringify(body));
      incoming.headers['content-type'] = 'application/json';
      incoming.headers['content-length'] = String(content.length);
      incoming.push(content);
    }
    incoming.push(null);

    const response = new ServerResponse(incoming);
    return new Promise<{ status: number; location: unknown; body: unknown }>(resolve => {
      vi.spyOn(response, 'end').mockImplementation(chunk => {
        resolve({ status: response.statusCode, location: response.getHeader('location'), body: chunk ? JSON.parse(String(chunk)) : undefined });
        return response;
      });
      app.getHttpServer().emit('request', incoming, response);
    });
  }

  it('creates a reminder at the supplied instant and writes its delivery request in the same transaction', async () => {
    expect(await request('POST', '/reminders', input)).toEqual({
      status: 201, location: idPath, body: reminderResponse,
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(tx.reminder.create).toHaveBeenCalledWith(expect.objectContaining({
      data: { userId: user.id, message: reminder.message, dueAt: reminder.dueAt },
    }));
    expect(tx.outboxEvent.create).toHaveBeenCalledExactlyOnceWith({
      data: { type: 'REMINDER_DUE', payload: { reminderId: reminder.id, revision: 1 } }, select: { id: true },
    });
    expect(tx.reminder.create).toHaveBeenCalledBefore(tx.outboxEvent.create);
  });

  it('pages through the caller’s reminders with a stable tie-breaker', async () => {
    const next = { ...reminder, id: '931ace46-11f3-408b-9bac-908bc5d6959a' };
    tx.reminder.findMany.mockResolvedValue([reminder, next]);

    expect(await request('GET', '/reminders?limit=1')).toMatchObject({
      status: 200, body: { items: [reminderResponse], nextCursor: reminder.id },
    });
    expect(tx.reminder.findMany).toHaveBeenCalledWith({
      where: { userId: user.id }, orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], cursor: undefined, take: 2,
      select: { id: true, message: true, dueAt: true, deliveredAt: true },
    });
    expect(await request('GET', `/reminders?limit=1&cursor=${reminder.id}`)).toMatchObject({
      status: 200, body: { items: [{ ...reminderResponse, id: next.id }], nextCursor: null },
    });

    tx.reminder.findMany.mockResolvedValue([]);
    expect(await request('GET', `/reminders?cursor=${next.id}`)).toMatchObject({ status: 400 });
  });

  it('keeps the existing delivery job when the message changes and the due instant is the same', async () => {
    const message = 'Pay the utility bill';
    tx.reminder.update.mockResolvedValue({ ...reminder, message, revision: 1 });

    expect(await request('PATCH', idPath, { message, dueAt: input.dueAt })).toMatchObject({
      status: 200, body: { ...reminderResponse, message },
    });
    expect(tx.reminder.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: reminder.id, userId: user.id }, data: { message },
    }));
    expect(tx.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('reschedules the reminder and clears the delivery marker when the due instant changes', async () => {
    const dueAt = new Date('2035-01-03T14:30:00Z');
    tx.$queryRaw.mockResolvedValue([{ ...reminder, userId: user.id, revision: 1, deliveredAt: new Date() }]);
    tx.reminder.update.mockResolvedValue({ ...reminder, dueAt, revision: 2 });

    expect(await request('PATCH', idPath, { dueAt: dueAt.toISOString() })).toMatchObject({
      status: 200, body: { ...reminderResponse, dueAt: dueAt.toISOString() },
    });
    expect(tx.reminder.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { message: undefined, dueAt, deliveredAt: null, revision: { increment: 1 } },
    }));
    expect(tx.outboxEvent.create).toHaveBeenCalledExactlyOnceWith({
      data: { type: 'REMINDER_DUE', payload: { reminderId: reminder.id, revision: 2 } }, select: { id: true },
    });
  });

  it('deletes only a reminder owned by the caller', async () => {
    expect(await request('DELETE', idPath)).toMatchObject({ status: 204, body: undefined });
    expect(deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { id: reminder.id, userId: user.id } });
  });

  it('rejects new or rescheduled reminders with a past due time', async () => {
    const dueAt = new Date(Date.now() - 60_000).toISOString();
    expect(await request('POST', '/reminders', { ...input, dueAt })).toMatchObject({ status: 409 });
    expect(await request('PATCH', idPath, { dueAt })).toMatchObject({ status: 409 });
    expect(tx.reminder.create).not.toHaveBeenCalled();
    expect(tx.reminder.update).not.toHaveBeenCalled();
  });

  it('requires authentication and hides reminders the caller does not own', async () => {
    expect(await request('GET', '/reminders', undefined, '')).toMatchObject({ status: 401 });
    tx.$queryRaw.mockResolvedValue([]);
    deleteMany.mockResolvedValue({ count: 0 });

    expect(await request('PATCH', idPath, { message: 'Changed' })).toMatchObject({ status: 404 });
    expect(tx.$queryRaw).toHaveBeenCalledExactlyOnceWith(expect.any(Array), reminder.id, expect.objectContaining({ values: [user.id] }));
    expect(await request('DELETE', idPath)).toMatchObject({ status: 404 });
    expect(tx.reminder.update).not.toHaveBeenCalled();
  });

  it.each([
    { ...input, message: '  ' }, { ...input, dueAt: '2035-01-03T19:00:00' }, { ...input, userId: user.id },
  ])('rejects invalid creation input (%j)', async body => {
    expect(await request('POST', '/reminders', body)).toMatchObject({ status: 400 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects empty edits, explicit nulls, and malformed reminder IDs', async () => {
    expect(await request('PATCH', idPath, {})).toMatchObject({ status: 400 });
    expect(await request('PATCH', idPath, { dueAt: null })).toMatchObject({ status: 400 });
    expect(await request('DELETE', '/reminders/invalid')).toMatchObject({ status: 400 });
    expect(transaction).not.toHaveBeenCalled();
    expect(deleteMany).not.toHaveBeenCalled();
  });
});
