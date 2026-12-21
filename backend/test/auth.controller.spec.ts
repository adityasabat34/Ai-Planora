import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import bcrypt from 'bcrypt';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { AuthController } from '../src/auth/auth.controller.js';
import { AuthRepository, DuplicateAccountError } from '../src/auth/auth.repository.js';
import { EmailVerificationService } from '../src/auth/email-verification.service.js';
import { AuthService } from '../src/auth/auth.service.js';
import { AuthTokensService } from '../src/auth/auth.tokens.service.js';
import { createJwtOptions } from '../src/auth/config/jwt.config.js';
import { SignInMethod } from '../src/generated/prisma/client.js';
import type { CreateSessionInput } from '../src/auth/auth.types.js';
import { AuthVerificationEvents } from '../src/auth/auth-verification.events.js';
import { emailVerifiedAt } from './fixtures/verified-email.js';

describe('Auth endpoints', () => {
  let app: INestApplication;
  let passwordHash: string;
  let jwt: JwtService;
  const password = 'PlanoraTest2026!';
  const publicUser = {
    id: '3aab047c-2d7d-4d42-bd4f-f231369c6f98',
    fullName: 'Login Test',
    email: 'login@example.com',
    username: 'login_test',
  };
  const repository = {
    createPasswordUser: vi.fn<AuthRepository['createPasswordUser']>(),
    findUserByEmail: vi.fn<AuthRepository['findUserByEmail']>(),
    findEmailVerificationForUser: vi.fn<AuthRepository['findEmailVerificationForUser']>(),
    verifyExistingAccount: vi.fn<AuthRepository['verifyExistingAccount']>(),
    createSession: vi.fn<AuthRepository['createSession']>(),
    findSessionByRefreshTokenHash: vi.fn<AuthRepository['findSessionByRefreshTokenHash']>(),
    deleteSessionByRefreshTokenHash: vi.fn<AuthRepository['deleteSessionByRefreshTokenHash']>(),
  };
  const emailVerification = { start: vi.fn() };
  const config = new ConfigService({
    JWT_ACCESS_SECRET: 'login-test-secret-used-only-in-tests',
    NODE_ENV: 'production',
  });

  beforeAll(async () => {
    passwordHash = await bcrypt.hash(password, 4);
    const module = await Test.createTestingModule({
      imports: [JwtModule.register(createJwtOptions(config))],
      controllers: [AuthController],
      providers: [
        AuthService,
        AuthTokensService,
        AuthVerificationEvents,
        { provide: AuthRepository, useValue: repository },
        { provide: EmailVerificationService, useValue: emailVerification },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    jwt = module.get(JwtService);
  });

  beforeEach(() => {
    vi.resetAllMocks();
    repository.findUserByEmail.mockResolvedValue({
      ...publicUser,
      emailVerifiedAt,
      signInMethod: SignInMethod.PASSWORD,
      passwordHash,
    });
    repository.findEmailVerificationForUser.mockResolvedValue({ emailVerifiedAt });
    repository.createSession.mockImplementation(async (input: CreateSessionInput) => ({
      id: 'test-session',
      expiresAt: input.expiresAt,
      emailVerifiedAt: input.emailVerifiedAt,
    }));
  });

  afterAll(async () => {
    await app?.close();
  });

  it('normalizes email, stores only the refresh hash, and sets secure token cookies', async () => {
    const startedAt = Date.now();
    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: ' LOGIN@EXAMPLE.COM ', password })
      .expect(200);

    expect(response.body).toEqual({ ...publicUser, emailVerified: true, onboardingRequired: false, token: expect.any(String) });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(repository.findUserByEmail).toHaveBeenCalledWith(publicUser.email);

    const cookies = response.headers['set-cookie'] as unknown as string[];
    const accessCookie = cookies.find((cookie) => cookie.startsWith('access_token='))!;
    const refreshCookie = cookies.find((cookie) => cookie.startsWith('refresh_token='))!;
    for (const cookie of cookies) {
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('Secure');
      expect(cookie).toContain('SameSite=Strict');
    }
    expect(accessCookie).toContain('Max-Age=900');
    expect(accessCookie).toContain('Path=/;');
    expect(refreshCookie).toContain('Path=/auth;');

    const accessToken = accessCookie.split(';')[0]!.slice('access_token='.length);
    const refreshToken = refreshCookie.split(';')[0]!.slice('refresh_token='.length);
    const claims = await jwt.verifyAsync<{ sub: string; iat: number; exp: number }>(accessToken);
    expect(response.body.token).toBe(accessToken);
    expect(claims.sub).toBe(publicUser.id);
    expect(claims.exp - claims.iat).toBe(900);
    expect(refreshToken).toMatch(/^[a-f0-9]{64}$/);

    const session = repository.createSession.mock.calls[0]![0];
    expect(session.userId).toBe(publicUser.id);
    expect(session.refreshTokenHash).toBe(createHash('sha256').update(refreshToken).digest('hex'));
    const ttl = 7 * 24 * 60 * 60 * 1000;
    expect(session.expiresAt.getTime()).toBeGreaterThanOrEqual(startedAt + ttl);
    expect(session.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + ttl);
  });

  it('registers without a username, hashes the password, and creates a login session', async () => {
    repository.findUserByEmail.mockResolvedValue(null);
    repository.createPasswordUser.mockResolvedValue({ ...publicUser, username: null, emailVerifiedAt });
    const response = await request(app.getHttpServer()).post('/auth/register')
      .send({ fullName: ' Login Test ', email: ' LOGIN@EXAMPLE.COM ', password, code: '012345' })
      .expect(201);

    expect(response.body).toEqual({
      ...publicUser, emailVerified: true, username: null, onboardingRequired: true, token: expect.any(String),
    });
    const input = repository.createPasswordUser.mock.calls[0]![0];
    expect(input).toEqual({
      fullName: publicUser.fullName, email: publicUser.email, passwordHash: expect.any(String),
    });
    expect(await bcrypt.compare(password, input.passwordHash)).toBe(true);
    expect(repository.createSession).toHaveBeenCalledOnce();
    expect(response.headers['set-cookie']).toHaveLength(2);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('sends a verification email to a normalized address without exposing the code', async () => {
    const expiresAt = new Date(Date.now() + 15 * 60_000);
    emailVerification.start.mockResolvedValue({ expiresAt });
    const response = await request(app.getHttpServer()).post('/auth/email-verifications')
      .send({ email: ' LOGIN@EXAMPLE.COM ' }).expect(202);
    expect(response.body).toEqual({ expiresAt: expiresAt.toISOString() });
    expect(emailVerification.start).toHaveBeenCalledWith(publicUser.email, expect.any(String));
  });

  it('requires a six-digit code before creating a password account', async () => {
    const body = { fullName: publicUser.fullName, email: publicUser.email, password };
    await request(app.getHttpServer()).post('/auth/register').send(body).expect(400);
    expect(repository.createPasswordUser).not.toHaveBeenCalled();
    expect(repository.createSession).not.toHaveBeenCalled();
    repository.createPasswordUser.mockResolvedValue({ ...publicUser, username: null, emailVerifiedAt });
    const registration = await request(app.getHttpServer()).post('/auth/register').send({ ...body, code: '012345' }).expect(201);
    expect(registration.body).toMatchObject({ emailVerified: true, username: null, onboardingRequired: true });
    expect(repository.createPasswordUser.mock.calls[0]![1]).toBe('012345');
  });

  it('rejects a failed code check without issuing session cookies', async () => {
    repository.findUserByEmail.mockResolvedValue(null);
    repository.createPasswordUser.mockResolvedValue('invalid');
    const response = await request(app.getHttpServer()).post('/auth/register')
      .send({ fullName: publicUser.fullName, email: publicUser.email, password, code: '012345' }).expect(401);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(repository.createSession).not.toHaveBeenCalled();
  });

  it('verifies an existing mailbox and lets another device refresh its existing session', async () => {
    repository.findEmailVerificationForUser.mockResolvedValue({ emailVerifiedAt: null });
    repository.verifyExistingAccount.mockResolvedValue({ ...publicUser, emailVerifiedAt });
    const refreshToken = 'a'.repeat(64);
    const expiresAt = new Date(Date.now() + 86400000);
    repository.findSessionByRefreshTokenHash.mockResolvedValueOnce({
      userId: publicUser.id, expiresAt, emailVerifiedAt: null, user: { emailVerifiedAt: null },
    }).mockResolvedValueOnce({
      userId: publicUser.id, expiresAt, emailVerifiedAt, user: { emailVerifiedAt },
    });
    const refresh = () => request(app.getHttpServer()).post('/auth/refresh').set('Cookie', `refresh_token=${refreshToken}`);
    const before = await refresh().expect(200);
    expect(jwt.decode(before.body.token)).toMatchObject({ emailVerifiedAt: null });
    const token = await jwt.signAsync({ sub: publicUser.id, emailVerifiedAt: null });
    const response = await request(app.getHttpServer()).post('/auth/email-verifications/confirm')
      .set('Cookie', `access_token=${token}`).send({ code: '012345' }).expect(200);
    expect(repository.verifyExistingAccount).toHaveBeenCalledExactlyOnceWith(publicUser.id, '012345', expect.any(String));
    expect(repository.createSession).toHaveBeenCalledWith(expect.objectContaining({ emailVerifiedAt }), publicUser.email);
    expect(response.headers['set-cookie']).toHaveLength(2);
    const after = await refresh().expect(200);
    expect(jwt.decode(after.body.token)).toMatchObject({ emailVerifiedAt: emailVerifiedAt.getTime() });
    expect(after.headers['set-cookie']).toHaveLength(1);
  });

  it('lets a user log back in and resume unfinished username selection', async () => {
    repository.findUserByEmail.mockResolvedValue({
      ...publicUser, username: null, emailVerifiedAt, signInMethod: SignInMethod.PASSWORD, passwordHash,
    });
    const response = await request(app.getHttpServer()).post('/auth/login')
      .send({ email: publicUser.email, password }).expect(200);
    expect(response.body.username).toBeNull();
    expect(response.body.onboardingRequired).toBe(true);
    expect(response.headers['set-cookie']).toHaveLength(2);
  });

  it.each([
    { fullName: publicUser.fullName, email: publicUser.email, password, username: 'old_flow' },
    { fullName: publicUser.fullName, email: publicUser.email, password, onboardingRequired: false },
    { fullName: publicUser.fullName, password },
    { fullName: publicUser.fullName, email: 'invalid', password },
    { fullName: publicUser.fullName, email: publicUser.email },
    { fullName: publicUser.fullName, email: publicUser.email, password: 'é'.repeat(37) },
  ])('rejects invalid registration input (%j)', async body => {
    await request(app.getHttpServer()).post('/auth/register').send({ code: '012345', ...body }).expect(400);
    expect(repository.createPasswordUser).not.toHaveBeenCalled();
    expect(repository.createSession).not.toHaveBeenCalled();
  });

  it('returns a conflict for a duplicate password signup', async () => {
    repository.createPasswordUser.mockRejectedValue(new DuplicateAccountError('Email is already in use'));
    await request(app.getHttpServer()).post('/auth/register')
      .send({ fullName: publicUser.fullName, email: publicUser.email, password, code: '012345' }).expect(409);
    expect(repository.createSession).not.toHaveBeenCalled();
  });

  it('sends no cookies when registration session creation fails', async () => {
    repository.findUserByEmail.mockResolvedValue(null);
    repository.createPasswordUser.mockResolvedValue({ ...publicUser, username: null, emailVerifiedAt });
    repository.createSession.mockRejectedValue(new Error('database unavailable'));
    const response = await request(app.getHttpServer()).post('/auth/register')
      .send({ fullName: publicUser.fullName, email: publicUser.email, password, code: '012345' }).expect(500);
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it.each([
    { password },
    { email: 'invalid', password },
    { email: publicUser.email, password: '' },
    { email: publicUser.email, password: 12345 },
    { email: publicUser.email },
    { email: publicUser.email, password, unexpected: true },
  ])('rejects invalid input before accessing the database (%j)', async (body) => {
    await request(app.getHttpServer()).post('/auth/login').send(body).expect(400);
    expect(repository.findUserByEmail).not.toHaveBeenCalled();
    expect(repository.createSession).not.toHaveBeenCalled();
  });

  it.each(['unknown email', 'wrong password', 'missing hash', 'Google account', 'overlong UTF-8 password'])(
    'rejects %s without creating a session or setting cookies',
    async (scenario) => {
      let submittedPassword = password;
      if (scenario === 'unknown email') repository.findUserByEmail.mockResolvedValue(null);
      if (scenario === 'wrong password') submittedPassword = 'wrong-password';
      if (scenario === 'missing hash') {
        repository.findUserByEmail.mockResolvedValue({
          ...publicUser, emailVerifiedAt, signInMethod: SignInMethod.PASSWORD, passwordHash: null,
        });
      }
      if (scenario === 'Google account') {
        repository.findUserByEmail.mockResolvedValue({
          ...publicUser, emailVerifiedAt, signInMethod: SignInMethod.GOOGLE, passwordHash: null,
        });
      }
      if (scenario === 'overlong UTF-8 password') submittedPassword = 'é'.repeat(37);

      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: publicUser.email, password: submittedPassword })
        .expect(401);
      expect(response.body.message).toBe(scenario === 'Google account'
        ? 'Continue with Google to sign in'
        : 'Invalid email or password');
      expect(repository.createSession).not.toHaveBeenCalled();
      expect(response.headers['set-cookie']).toBeUndefined();
    },
  );

  it('refreshes repeatedly using the same session and sets only the access cookie', async () => {
    const refreshToken = 'a'.repeat(64);
    const expiresAt = new Date(Date.now() + 86400000);
    repository.findSessionByRefreshTokenHash.mockResolvedValue({
      userId: publicUser.id,
      expiresAt,
      emailVerifiedAt,
      user: { emailVerifiedAt },
    });

    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await request(app.getHttpServer())
        .post('/auth/refresh')
        .set('Cookie', `refresh_token=${refreshToken}`)
        .expect(200);

      const claims = await jwt.verifyAsync<{ sub: string; iat: number; exp: number }>(response.body.token);
      expect(claims.sub).toBe(publicUser.id);
      expect(claims.exp - claims.iat).toBe(900);
      expect(response.headers['cache-control']).toBe('no-store');
      const cookies = response.headers['set-cookie'] as unknown as string[];
      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toContain(`access_token=${response.body.token};`);
      expect(cookies[0]).toContain('Max-Age=900');
      expect(cookies[0]).toContain('HttpOnly');
      expect(cookies[0]).toContain('Secure');
      expect(cookies[0]).toContain('SameSite=Strict');
      expect(cookies[0]).toContain('Path=/;');
    }

    expect(repository.findSessionByRefreshTokenHash).toHaveBeenCalledTimes(2);
    expect(repository.findSessionByRefreshTokenHash).toHaveBeenCalledWith(
      createHash('sha256').update(refreshToken).digest('hex'),
    );
    expect(repository.createSession).not.toHaveBeenCalled();
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it.each([undefined, '', 'not-a-token', 'A'.repeat(64), 'b'.repeat(63)])(
    'rejects a missing or malformed refresh cookie (%s)', async (token) => {
      const pending = request(app.getHttpServer()).post('/auth/refresh');
      if (token !== undefined) pending.set('Cookie', `refresh_token=${token}`);
      const response = await pending.expect(401);
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(repository.findSessionByRefreshTokenHash).not.toHaveBeenCalled();
    },
  );

  it.each(['unknown', 'expired'])('rejects an %s refresh session', async (scenario) => {
    repository.findSessionByRefreshTokenHash.mockResolvedValue(scenario === 'unknown' ? null : {
      userId: publicUser.id,
      expiresAt: new Date(Date.now() - 1000),
      emailVerifiedAt,
      user: { emailVerifiedAt },
    });
    const response = await request(app.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${'b'.repeat(64)}`)
      .expect(401);
    expect(response.body.message).toBe('Invalid or expired refresh token');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(repository.createSession).not.toHaveBeenCalled();
  });

  it('rejects a refresh session whose verification timestamp belongs to an earlier email association', async () => {
    repository.findSessionByRefreshTokenHash.mockResolvedValue({
      userId: publicUser.id, expiresAt: new Date(Date.now() + 86400000), emailVerifiedAt,
      user: { emailVerifiedAt: null },
    });
    await request(app.getHttpServer()).post('/auth/refresh')
      .set('Cookie', `refresh_token=${'b'.repeat(64)}`).expect(401);
  });

  it('sends no access cookie if the refresh session lookup fails', async () => {
    repository.findSessionByRefreshTokenHash.mockRejectedValue(new Error('database unavailable'));
    const response = await request(app.getHttpServer())
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${'b'.repeat(64)}`)
      .expect(500);
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('logs out repeatedly, deleting by hash and expiring cookies at their original paths', async () => {
    const refreshToken = 'c'.repeat(64);
    repository.deleteSessionByRefreshTokenHash
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await request(app.getHttpServer())
        .post('/auth/logout')
        .set('Cookie', `refresh_token=${refreshToken}`)
        .expect(204);

      expect(response.text).toBe('');
      expect(response.headers['cache-control']).toBe('no-store');
      const cookies = response.headers['set-cookie'] as unknown as string[];
      expect(cookies).toHaveLength(2);
      expect(cookies.find(cookie => cookie.startsWith('access_token=;'))).toContain('Path=/;');
      expect(cookies.find(cookie => cookie.startsWith('refresh_token=;'))).toContain('Path=/auth;');
      for (const cookie of cookies) {
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('Secure');
        expect(cookie).toContain('SameSite=Strict');
        expect(cookie).not.toContain('Max-Age=900');
        const expiry = /Expires=([^;]+)/.exec(cookie)![1]!;
        expect(new Date(expiry).getTime()).toBeLessThan(Date.now());
      }
    }

    expect(repository.deleteSessionByRefreshTokenHash).toHaveBeenCalledTimes(2);
    expect(repository.deleteSessionByRefreshTokenHash).toHaveBeenCalledWith(
      createHash('sha256').update(refreshToken).digest('hex'),
    );
  });

  it.each([undefined, '', 'invalid-token'])(
    'clears cookies when logging out with a missing or malformed token (%s)', async (token) => {
      const pending = request(app.getHttpServer()).post('/auth/logout');
      if (token !== undefined) pending.set('Cookie', `refresh_token=${token}`);
      const response = await pending.expect(204);
      expect(response.headers['set-cookie']).toHaveLength(2);
      expect(repository.deleteSessionByRefreshTokenHash).not.toHaveBeenCalled();
    },
  );

  it('returns a failure when session deletion fails', async () => {
    repository.deleteSessionByRefreshTokenHash.mockRejectedValue(new Error('database unavailable'));
    const response = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Cookie', `refresh_token=${'d'.repeat(64)}`)
      .expect(500);
    expect(response.body.message).toBe('Internal server error');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('sends no cookies when saving the session fails', async () => {
    repository.createSession.mockRejectedValue(new Error('database unavailable'));
    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: publicUser.email, password })
      .expect(500);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.body.message).toBe('Internal server error');
  });
});
