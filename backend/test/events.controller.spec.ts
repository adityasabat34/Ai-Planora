import { Test } from '@nestjs/testing';
import { AuthRepository } from '../src/auth/auth.repository.js';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { EventsModule } from '../src/events/events.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { GeoapifyVenueService } from '../src/events/event-venues/geoapify-venue.service.js';
import { Prisma } from '../src/generated/prisma/client.js';
import type { PublicUser } from '../src/auth/auth.types.js';
import type { CreateEventInput } from '../src/events/events.types.js';
import { verifiedAuthRepository, verifiedEmailClaims } from './fixtures/verified-email.js';

describe('Events endpoints', () => {
  let app: INestApplication;
  let cookie: string;
  const user: PublicUser = {
    id: '3aab047c-2d7d-4d42-bd4f-f231369c6f98',
    fullName: 'Event Owner', email: 'owner@example.com', username: 'event_owner',
  };
  const body = {
    title: 'Personal plan', startTime: '2026-12-01T09:00:00Z', endTime: '2026-12-01T10:00:00Z',
  };
  const findUnique = vi.fn<() => Promise<PublicUser | null>>();
  const create = vi.fn<(args: { data: CreateEventInput }) => Promise<unknown>>();
  const findEvent = vi.fn<(args: Prisma.EventFindUniqueArgs) => Promise<unknown>>();
  const findRevision = vi.fn<(args: Prisma.EventScheduleRevisionFindUniqueArgs) => Promise<unknown>>();
  const searchVenues = vi.fn();
  const reverseVenue = vi.fn();
  const database = {
    user: { findUnique }, event: { create, findUnique: findEvent }, eventScheduleRevision: { findUnique: findRevision },
  };
  const savedEvent = {
    id: '9877aa6d-9c1e-4320-9db6-83cb979833a0', ownerId: user.id, ...body,
    location: null, meetingLink: null, privateNote: 'Only the owner can read this',
    createdAt: '2026-11-23T00:00:00.000Z', updatedAt: '2026-11-23T00:00:00.000Z',
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [EventsModule] })
      .overrideProvider(AuthRepository).useValue(verifiedAuthRepository)
      .overrideProvider(GeoapifyVenueService).useValue({ search: searchVenues, reverse: reverseVenue })
      .overrideProvider(PrismaService).useValue({
        ...database, $transaction: (work: (tx: typeof database) => Promise<unknown>) => work(database),
      })
      .overrideProvider(ConfigService).useValue(new ConfigService({
        JWT_ACCESS_SECRET: 'events-secret-used-only-in-tests', NODE_ENV: 'test',
      })).compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    cookie = `access_token=${await module.get(JwtService).signAsync(verifiedEmailClaims(user.id))}`;
  });

  beforeEach(() => {
    vi.resetAllMocks();
    findUnique.mockResolvedValue(user);
    findEvent.mockResolvedValue({ ...savedEvent, scheduleVersion: 1, members: [] });
    findRevision.mockResolvedValue(null);
    create.mockImplementation(async ({ data }) => ({
      id: '9877aa6d-9c1e-4320-9db6-83cb979833a0', ...data,
      location: data.location ?? null, meetingLink: data.meetingLink ?? null, privateNote: data.privateNote ?? null,
      createdAt: new Date('2026-11-23T00:00:00Z'), updatedAt: new Date('2026-11-23T00:00:00Z'),
    }));
  });

  afterAll(async () => { await app?.close(); });

  describe('Venue lookup endpoints', () => {
    const pin = { latitude: 19.13, longitude: 72.83 };
    const match = { name: 'Sports Centre', address: 'Sports Centre, Mumbai', pin };

    it('calls the search service with the authenticated, trimmed query', async () => {
      searchVenues.mockResolvedValue([match]);
      await request(app.getHttpServer()).get('/venues').query({ q: ' Sports Centre ' })
        .set('Cookie', cookie).expect('Cache-Control', 'no-store').expect(200, [match]);
      expect(searchVenues).toHaveBeenCalledExactlyOnceWith('Sports Centre');
    });

    it('passes numeric coordinates to reverse lookup', async () => {
      reverseVenue.mockResolvedValue(match);
      await request(app.getHttpServer()).get('/venues/address').query(pin).set('Cookie', cookie).expect(200, match);
      expect(reverseVenue).toHaveBeenCalledExactlyOnceWith(pin);
    });

    it('rejects invalid queries and requests without access before calling the provider', async () => {
      await request(app.getHttpServer()).get('/venues').query({ q: 'Mu' }).set('Cookie', cookie).expect(400);
      await request(app.getHttpServer()).get('/venues/address').query({ latitude: '91', longitude: '72.83' })
        .set('Cookie', cookie).expect(400);
      await request(app.getHttpServer()).get('/venues').query({ q: 'Mumbai' }).expect(401);
      expect(searchVenues).not.toHaveBeenCalled();
      expect(reverseVenue).not.toHaveBeenCalled();
    });
  });

  describe('GET /events/:id', () => {
    it('returns the owned event including its private note', async () => {
      const response = await request(app.getHttpServer()).get(`/events/${savedEvent.id}`)
        .set('Cookie', cookie).expect(200);
      expect(response.body).toEqual({ ...savedEvent, scheduleVersion: 1, awaitingReconfirmation: false, previousSchedule: null });
      expect(response.headers['cache-control']).toBe('no-store');
      expect(findEvent).toHaveBeenCalledExactlyOnceWith({
        where: {
          id: savedEvent.id, deletedAt: null,
          OR: [{ ownerId: user.id }, { members: { some: { userId: user.id, user: { emailVerifiedAt: { not: null } } } } }],
        },
        select: {
          id: true, ownerId: true, title: true, startTime: true, endTime: true,
          location: true, meetingLink: true, privateNote: true, createdAt: true, updatedAt: true, scheduleVersion: true,
          members: { where: { userId: user.id }, select: { privateNote: true, confirmedScheduleVersion: true } },
        },
      });
      expect(findRevision).not.toHaveBeenCalled();
    });

    it('returns the current event when the confirmed version predates schedule history', async () => {
      const attendee = { ...user, id: '97356276-fcad-4ca2-bd41-091ce2344ebe' };
      findUnique.mockResolvedValue(attendee);
      findEvent.mockResolvedValue({
        ...savedEvent, scheduleVersion: 3, members: [{ privateNote: null, confirmedScheduleVersion: 1 }],
      });
      const attendeeCookie = `access_token=${await app.get(JwtService).signAsync(verifiedEmailClaims(attendee.id))}`;
      const response = await request(app.getHttpServer()).get(`/events/${savedEvent.id}`)
        .set('Cookie', attendeeCookie).expect(200);
      expect(response.body).toMatchObject({ scheduleVersion: 3, awaitingReconfirmation: true, previousSchedule: null });
      expect(findRevision).toHaveBeenCalledExactlyOnceWith({
        where: { eventId_version: { eventId: savedEvent.id, version: 1 } },
        select: { version: true, startTime: true, endTime: true },
      });
    });

    it('returns 404 when no visible event matches', async () => {
      findEvent.mockResolvedValue(null);
      const response = await request(app.getHttpServer()).get(`/events/${savedEvent.id}`)
        .set('Cookie', cookie).expect(404);
      expect(response.body.message).toBe('Event not found');
      expect(response.body).not.toHaveProperty('privateNote');
      expect(findRevision).not.toHaveBeenCalled();
    });

    it('uses the requesting account to prevent another user from reading the event', async () => {
      const otherUser = { ...user, id: '97356276-fcad-4ca2-bd41-091ce2344ebe' };
      findUnique.mockResolvedValue(otherUser);
      findEvent.mockResolvedValue(null);
      const jwt = app.get(JwtService);
      const otherCookie = `access_token=${await jwt.signAsync(verifiedEmailClaims(otherUser.id))}`;
      const response = await request(app.getHttpServer()).get(`/events/${savedEvent.id}`)
        .set('Cookie', otherCookie).expect(404);
      expect(findEvent).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          id: savedEvent.id, deletedAt: null,
          OR: [{ ownerId: otherUser.id }, { members: { some: { userId: otherUser.id, user: { emailVerifiedAt: { not: null } } } } }],
        },
      }));
      expect(response.body.message).toBe('Event not found');
      expect(response.body).not.toHaveProperty('privateNote');
    });

    it.each(['invalid', '123', '9877aa6d-9c1e-4320-9db6-83cb979833aX'])(
      'rejects a malformed ID (%s) before event lookup', async id => {
        await request(app.getHttpServer()).get(`/events/${id}`).set('Cookie', cookie).expect(400);
        expect(findEvent).not.toHaveBeenCalled();
      },
    );

    it.each([undefined, 'access_token=invalid'])('requires authentication (%s)', async authCookie => {
      const pending = request(app.getHttpServer()).get(`/events/${savedEvent.id}`);
      if (authCookie) pending.set('Cookie', authCookie);
      await pending.expect(401);
      expect(findEvent).not.toHaveBeenCalled();
    });

    it('requires completed username setup', async () => {
      findUnique.mockResolvedValue({ ...user, username: null });
      await request(app.getHttpServer()).get(`/events/${savedEvent.id}`).set('Cookie', cookie).expect(403);
      expect(findEvent).not.toHaveBeenCalled();
    });

    it('rejects a deleted account', async () => {
      findUnique.mockResolvedValue(null);
      await request(app.getHttpServer()).get(`/events/${savedEvent.id}`).set('Cookie', cookie).expect(401);
      expect(findEvent).not.toHaveBeenCalled();
    });

    it('preserves database failures as server errors', async () => {
      findEvent.mockRejectedValue(new Error('database unavailable'));
      const response = await request(app.getHttpServer()).get(`/events/${savedEvent.id}`)
        .set('Cookie', cookie).expect(500);
      expect(response.body.message).toBe('Internal server error');
    });
  });

  it('persists an event for the authenticated owner and returns 201 with its canonical URL', async () => {
    const response = await request(app.getHttpServer()).post('/events').set('Cookie', cookie)
      .send({ ...body, title: ' Personal plan ', location: ' Office ', privateNote: 'Bring notes' })
      .expect(201).expect('Location', `/events/${savedEvent.id}`);
    expect(create).toHaveBeenCalledExactlyOnceWith({
      data: {
        ownerId: user.id, title: body.title,
        startTime: new Date(body.startTime), endTime: new Date(body.endTime),
        location: 'Office', meetingLink: undefined, privateNote: 'Bring notes',
      },
      select: {
        id: true, ownerId: true, title: true, startTime: true, endTime: true,
        location: true, meetingLink: true, privateNote: true, createdAt: true, updatedAt: true,
      },
    });
    expect(response.body).toMatchObject({
      ...body, startTime: new Date(body.startTime).toISOString(), endTime: new Date(body.endTime).toISOString(),
      ownerId: user.id, location: 'Office', privateNote: 'Bring notes',
    });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('allows omitted optional fields', async () => {
    const response = await request(app.getHttpServer()).post('/events').set('Cookie', cookie).send(body).expect(201);
    expect(response.body.location).toBeNull();
    expect(response.body.meetingLink).toBeNull();
    expect(response.body.privateNote).toBeNull();
  });

  it('compares instants across different offsets', async () => {
    await request(app.getHttpServer()).post('/events').set('Cookie', cookie)
      .send({ ...body, startTime: '2026-12-01T14:30:00+05:30' }).expect(201);
    expect(create.mock.calls[0]![0].data.startTime.toISOString()).toBe(new Date(body.startTime).toISOString());
  });

  it('allows multi-day events and repeated time ranges', async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      await request(app.getHttpServer()).post('/events').set('Cookie', cookie)
        .send({ ...body, endTime: '2027-01-02T10:00:00Z' }).expect(201);
    }
    expect(create).toHaveBeenCalledTimes(2);
  });

  it.each([
    { title: '' }, { title: '   ' }, { title: 'a'.repeat(201) }, { title: null },
    { startTime: 'invalid' }, { startTime: '2026-02-30T09:00:00Z' },
    { startTime: '2026-12-01' }, { startTime: '2026-12-01T09:00:00' },
    { endTime: 'invalid' }, { endTime: body.startTime },
    { endTime: '2026-12-01T08:59:59Z' },
    { startTime: '2026-12-01T14:30:00+05:30', endTime: '2026-12-01T09:00:00Z' },
    { location: null }, { location: 123 }, { location: 'a'.repeat(501) },
    { privateNote: null }, { privateNote: ['note'] }, { privateNote: 'a'.repeat(10001) },
    { ownerId: 'another-account' }, { unexpected: true },
  ])('rejects invalid or unauthorized fields (%j)', async (overrides) => {
    await request(app.getHttpServer()).post('/events').set('Cookie', cookie)
      .send({ ...body, ...overrides }).expect(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects missing required fields', async () => {
    await request(app.getHttpServer()).post('/events').set('Cookie', cookie).send({}).expect(400);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([undefined, 'access_token=invalid'])('requires a valid login (%s)', async authCookie => {
    const pending = request(app.getHttpServer()).post('/events');
    if (authCookie) pending.set('Cookie', authCookie);
    await pending.send(body).expect(401);
    expect(findUnique).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('requires username completion', async () => {
    findUnique.mockResolvedValue({ ...user, username: null });
    const response = await request(app.getHttpServer()).post('/events').set('Cookie', cookie).send(body).expect(403);
    expect(response.body.onboardingRequired).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a deleted account', async () => {
    findUnique.mockResolvedValue(null);
    await request(app.getHttpServer()).post('/events').set('Cookie', cookie).send(body).expect(401);
    expect(create).not.toHaveBeenCalled();
  });

  it('handles an owner deleted between authorization and insertion', async () => {
    create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Foreign key failed', {
      code: 'P2003', clientVersion: '7.10.1',
    }));
    await request(app.getHttpServer()).post('/events').set('Cookie', cookie).send(body).expect(401);
  });

  it('keeps database failures as server errors', async () => {
    create.mockRejectedValue(new Error('database unavailable'));
    const response = await request(app.getHttpServer()).post('/events').set('Cookie', cookie).send(body).expect(500);
    expect(response.body.message).toBe('Internal server error');
  });
});
