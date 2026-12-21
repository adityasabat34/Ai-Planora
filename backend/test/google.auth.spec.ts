import { Test } from '@nestjs/testing';
import { ConflictException, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InMemoryMailTransport, MailTransport } from '@nestjs/mail';
import { JwtService } from '@nestjs/jwt';
import { LoginTicket, OAuth2Client, type TokenPayload } from 'google-auth-library';
import request from 'supertest';
import { AuthModule } from '../src/auth/auth.module.js';
import { AuthRepository, DuplicateAccountError } from '../src/auth/auth.repository.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { SignInMethod } from '../src/generated/prisma/client.js';
import { emailVerifiedAt } from './fixtures/verified-email.js';

describe('Google sign-in', () => {
  let app: INestApplication;
  let jwt: JwtService;
  let nonce: string;
  let nonceCookie: string;
  const clientId = 'planora-test.apps.googleusercontent.com';
  const profile = { googleSub: 'google-account-123', email: 'google@gmail.com', fullName: 'Google User' };
  const user = { id: '3aab047c-2d7d-4d42-bd4f-f231369c6f98', fullName: profile.fullName, email: profile.email, username: 'google_user' };
  const account = { ...user, emailVerifiedAt };
  const config = new ConfigService({
    JWT_ACCESS_SECRET: 'google-test-secret-used-only-in-tests',
    GOOGLE_CLIENT_ID: clientId,
    NODE_ENV: 'production',
    SMTP_URL: 'smtp://localhost:25', MAIL_FROM: 'Planora <test@example.test>',
  });
  const client = { verifyIdToken: vi.fn<() => Promise<LoginTicket>>() };
  const repository = {
    findUserByGoogleSub: vi.fn<AuthRepository['findUserByGoogleSub']>(),
    findUserByEmail: vi.fn<AuthRepository['findUserByEmail']>(),
    createGoogleUser: vi.fn<AuthRepository['createGoogleUser']>(),
    createPasswordUser: vi.fn<AuthRepository['createPasswordUser']>(),
    createSession: vi.fn<AuthRepository['createSession']>(),
    updateGoogleEmail: vi.fn<AuthRepository['updateGoogleEmail']>(),
  };

  function ticket(overrides: Partial<TokenPayload> = {}) {
    return new LoginTicket(undefined, {
      iss: 'https://accounts.google.com', aud: clientId,
      sub: profile.googleSub, email: profile.email,
      email_verified: true, name: profile.fullName, nonce,
      iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
      ...overrides,
    });
  }

  async function beginSignup() {
    const response = await request(app.getHttpServer())
      .post('/auth/google/login')
      .set('Cookie', nonceCookie)
      .send({ idToken: 'google-credential' })
      .expect(200);
    const cookies = response.headers['set-cookie'] as unknown as string[];
    return cookies.find(value => value.startsWith('google_signup='))!.split(';')[0]!;
  }

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AuthModule] })
      .overrideProvider(AuthRepository).useValue(repository)
      .overrideProvider(PrismaService).useValue({})
      .overrideProvider(ConfigService).useValue(config)
      .overrideProvider(MailTransport).useValue(new InMemoryMailTransport())
      .overrideProvider(OAuth2Client).useValue(client)
      .compile();
    app = module.createNestApplication({ logger: false });
    await app.init();
    jwt = module.get(JwtService);
  });

  beforeEach(async () => {
    vi.resetAllMocks();
    repository.findUserByGoogleSub.mockResolvedValue(null);
    repository.findUserByEmail.mockResolvedValue(null);
    repository.createGoogleUser.mockResolvedValue({ ...account, username: null });
    repository.updateGoogleEmail.mockImplementation(async (current, email, authoritativeEmail) => ({
      ...current, email, emailVerifiedAt: authoritativeEmail
        ? (current.email === email && current.emailVerifiedAt || emailVerifiedAt)
        : (current.email === email ? current.emailVerifiedAt : null),
    }));
    repository.createSession.mockImplementation(async input => ({
      id: 'session', expiresAt: input.expiresAt, emailVerifiedAt: input.emailVerifiedAt,
    }));
    const challenge = await request(app.getHttpServer()).get('/auth/google/nonce').expect(200);
    nonce = challenge.body.nonce;
    const cookies = challenge.headers['set-cookie'] as unknown as string[];
    nonceCookie = cookies[0]!.split(';')[0]!;
    client.verifyIdToken.mockResolvedValue(ticket());
  });

  afterAll(async () => { await app?.close(); });

  it('issues a browser-bound challenge before Google registration', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/google/login').set('Cookie', nonceCookie)
      .send({ idToken: 'google-credential' }).expect(200);
    expect(client.verifyIdToken).toHaveBeenCalledWith({ idToken: 'google-credential', audience: clientId });
    expect(response.body).toEqual({
      requiresSignup: true, requiresEmailVerification: false,
      profile: { email: profile.email, fullName: profile.fullName },
    });
    expect(response.headers['cache-control']).toBe('no-store');
    const cookies = response.headers['set-cookie'] as unknown as string[];
    const signupCookie = cookies.find(value => value.startsWith('google_signup='))!;
    expect(signupCookie).toContain('Path=/auth/google');
    expect(signupCookie).toContain('HttpOnly');
    expect(signupCookie).toContain('Secure');
    expect(signupCookie).toContain('SameSite=Strict');
    expect(signupCookie).toContain('Max-Age=600');
    expect(repository.createGoogleUser).not.toHaveBeenCalled();
    expect(repository.createSession).not.toHaveBeenCalled();
  });

  it('creates a Google account without a username and a normal Planora session', async () => {
    const cookie = await beginSignup();
    const response = await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: ' Google User ' }).expect(200);
    expect(repository.createGoogleUser).toHaveBeenCalledWith({ ...profile, authoritativeEmail: true }, undefined, expect.any(String));
    expect(response.body).toEqual({ ...user, emailVerified: true, username: null, onboardingRequired: true, token: expect.any(String) });
    const claims = await jwt.verifyAsync<{ sub: string }>(response.body.token);
    expect(claims.sub).toBe(user.id);
    expect(repository.createSession).toHaveBeenCalledOnce();
    const cookies = response.headers['set-cookie'] as unknown as string[];
    expect(cookies.some(value => value.startsWith('access_token='))).toBe(true);
    expect(cookies.some(value => value.startsWith('refresh_token='))).toBe(true);
  });

  it('signs in a returning Google user by sub even when the Google email changed', async () => {
    repository.findUserByGoogleSub.mockResolvedValue(account);
    client.verifyIdToken.mockResolvedValue(ticket({ email: 'changed@example.com' }));
    const response = await request(app.getHttpServer()).post('/auth/google/login')
      .set('Cookie', nonceCookie).send({ idToken: 'google-credential' }).expect(200);
    expect(repository.findUserByGoogleSub).toHaveBeenCalledWith(profile.googleSub);
    expect(repository.findUserByEmail).not.toHaveBeenCalled();
    expect(repository.createGoogleUser).not.toHaveBeenCalled();
    expect(response.body.id).toBe(user.id);
    expect(response.body.email).toBe('changed@example.com');
    expect(response.body.emailVerified).toBe(false);
    expect(response.body.onboardingRequired).toBe(false);
  });

  it('returns 409 and creates no session when a returning Google user changes to a registered email', async () => {
    const email = 'taken@example.com';
    repository.findUserByGoogleSub.mockResolvedValue(account);
    client.verifyIdToken.mockResolvedValue(ticket({ email }));
    repository.updateGoogleEmail.mockRejectedValue(new ConflictException('Email is already in use'));

    const response = await request(app.getHttpServer()).post('/auth/google/login')
      .set('Cookie', nonceCookie).send({ idToken: 'google-credential' }).expect(409);
    expect(response.body.message).toBe('Email is already in use');
    expect(repository.updateGoogleEmail).toHaveBeenCalledExactlyOnceWith(account, email, false);
    expect(repository.createSession).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('lets a returning Google user resume unfinished username selection', async () => {
    repository.findUserByGoogleSub.mockResolvedValue({ ...account, username: null });
    const response = await request(app.getHttpServer()).post('/auth/google/login')
      .set('Cookie', nonceCookie).send({ idToken: 'google-credential' }).expect(200);
    expect(response.body.username).toBeNull();
    expect(response.body.onboardingRequired).toBe(true);
    expect(repository.createGoogleUser).not.toHaveBeenCalled();
    expect(repository.createSession).toHaveBeenCalledOnce();
  });

  it('rejects a password-account email without linking the account', async () => {
    repository.findUserByEmail.mockResolvedValue({ ...account, signInMethod: SignInMethod.PASSWORD, passwordHash: 'hash' });
    const response = await request(app.getHttpServer()).post('/auth/google/login')
      .set('Cookie', nonceCookie).send({ idToken: 'google-credential' }).expect(409);
    expect(response.body.message).toContain('password sign-in');
    expect(repository.createGoogleUser).not.toHaveBeenCalled();
    expect(repository.createSession).not.toHaveBeenCalled();
  });

  it.each(['missing cookie', 'wrong nonce', 'unverified email', 'invalid token'])(
    'rejects %s before account lookup', async scenario => {
      if (scenario === 'wrong nonce') client.verifyIdToken.mockResolvedValue(ticket({ nonce: 'wrong' }));
      if (scenario === 'unverified email') client.verifyIdToken.mockResolvedValue(ticket({ email_verified: false }));
      if (scenario === 'invalid token') client.verifyIdToken.mockRejectedValue(new Error('bad signature, audience, or expiry'));
      const pending = request(app.getHttpServer()).post('/auth/google/login');
      if (scenario !== 'missing cookie') pending.set('Cookie', nonceCookie);
      await pending.send({ idToken: 'google-credential' }).expect(401);
      expect(repository.findUserByGoogleSub).not.toHaveBeenCalled();
      expect(repository.createSession).not.toHaveBeenCalled();
    },
  );

  it.each(['missing', 'expired', 'access token', 'nonce token'])(
    'rejects %s signup proof', async scenario => {
      let cookie: string | undefined;
      if (scenario === 'expired') cookie = 'google_signup=' + await jwt.signAsync(profile, { audience: 'planora:google-signup', expiresIn: -1 });
      if (scenario === 'access token') cookie = 'google_signup=' + await jwt.signAsync({ sub: user.id });
      if (scenario === 'nonce token') cookie = nonceCookie.replace('google_nonce=', 'google_signup=');
      const pending = request(app.getHttpServer()).post('/auth/google/register');
      if (cookie) pending.set('Cookie', cookie);
      await pending.send({ fullName: user.fullName }).expect(401);
      expect(repository.createGoogleUser).not.toHaveBeenCalled();
    },
  );

  it('keeps signup proof available when account creation fails', async () => {
    const cookie = await beginSignup();
    repository.createGoogleUser.mockRejectedValueOnce(new DuplicateAccountError('Email is already in use'));
    const response = await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName }).expect(409);
    expect(response.headers['set-cookie']).toBeUndefined();
    await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName }).expect(200);
  });

  it('recovers when another request created the same Google account concurrently', async () => {
    const cookie = await beginSignup();
    repository.findUserByGoogleSub.mockResolvedValueOnce(null).mockResolvedValueOnce(account);
    repository.createGoogleUser.mockRejectedValueOnce(new DuplicateAccountError('duplicate'));
    await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName }).expect(200);
  });

  it('retries session creation after an account was created successfully', async () => {
    const cookie = await beginSignup();
    repository.createSession.mockRejectedValueOnce(new Error('database unavailable'));
    await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName }).expect(500);
    repository.findUserByGoogleSub.mockResolvedValue(account);
    await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName }).expect(200);
    expect(repository.createGoogleUser).toHaveBeenCalledOnce();
  });

  it('rejects client-supplied identity fields in signup', async () => {
    const cookie = await beginSignup();
    await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName, email: 'attacker@example.com' }).expect(400);
    expect(repository.createGoogleUser).not.toHaveBeenCalled();
  });

  it('requires Google registration and username selection to be separate requests', async () => {
    const cookie = await beginSignup();
    await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName, username: user.username }).expect(400);
    expect(repository.createGoogleUser).not.toHaveBeenCalled();
  });

  it('keeps the signup cookie available while a third-party Google user verifies their email', async () => {
    client.verifyIdToken.mockResolvedValue(ticket({ email: 'external@example.com' }));
    const cookie = await beginSignup();
    const prompt = await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName }).expect(400);
    expect(prompt.headers['set-cookie']).toBeUndefined();
    expect(repository.createSession).not.toHaveBeenCalled();
    repository.createGoogleUser.mockResolvedValueOnce('invalid');
    await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName, code: '012345' }).expect(401);
    repository.createGoogleUser.mockResolvedValue({ ...account, email: 'external@example.com', username: null });
    const registration = await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName, code: '123456' }).expect(200);
    expect(registration.body.emailVerified).toBe(true);
    expect(repository.createGoogleUser).toHaveBeenLastCalledWith(
      { ...profile, email: 'external@example.com', authoritativeEmail: false }, '123456', expect.any(String),
    );
  });

  it.each([
    { email: 'invited@gmail.com', hd: undefined },
    { email: 'invited@workspace.example.com', hd: 'workspace.example.com' },
  ])('skips the email code for an authoritative Google mailbox ($email)', async ({ email, hd }) => {
    client.verifyIdToken.mockResolvedValue(ticket({ email, hd }));
    const login = await request(app.getHttpServer()).post('/auth/google/login')
      .set('Cookie', nonceCookie).send({ idToken: 'google-credential' }).expect(200);
    expect(login.body).toMatchObject({ requiresSignup: true, requiresEmailVerification: false });
    const cookie = (login.headers['set-cookie'] as unknown as string[])
      .find(value => value.startsWith('google_signup='))!.split(';')[0]!;

    repository.createGoogleUser.mockResolvedValue({ ...account, email, username: null });
    const response = await request(app.getHttpServer()).post('/auth/google/register')
      .set('Cookie', cookie).send({ fullName: user.fullName }).expect(200);
    expect(response.body).toMatchObject({ emailVerified: true, email, token: expect.any(String) });
    expect(repository.createGoogleUser).toHaveBeenCalledWith({ ...profile, email, authoritativeEmail: true }, undefined, expect.any(String));
    expect(repository.createSession).toHaveBeenCalledWith(expect.objectContaining({ emailVerifiedAt }), email);
  });

  it('asks for email verification for a verified Google account with an external mailbox', async () => {
    client.verifyIdToken.mockResolvedValue(ticket({ email: 'invited@example.com' }));
    const login = await request(app.getHttpServer()).post('/auth/google/login')
      .set('Cookie', nonceCookie).send({ idToken: 'google-credential' }).expect(200);
    expect(login.body).toMatchObject({ requiresSignup: true, requiresEmailVerification: true });
  });

  it('recognizes Google proof when a previously unverified Gmail user signs in', async () => {
    const email = 'existing@gmail.com';
    const unverified = { ...user, email, emailVerifiedAt: null };
    repository.findUserByGoogleSub.mockResolvedValue(unverified);
    client.verifyIdToken.mockResolvedValue(ticket({ email }));
    const response = await request(app.getHttpServer()).post('/auth/google/login')
      .set('Cookie', nonceCookie).send({ idToken: 'google-credential' }).expect(200);
    expect(response.body.emailVerified).toBe(true);
    expect(repository.updateGoogleEmail).toHaveBeenCalledExactlyOnceWith(unverified, email, true);
    expect(repository.createSession).toHaveBeenCalledWith(expect.objectContaining({ emailVerifiedAt }), email);
  });

  it('reports missing Google configuration without breaking password routes', async () => {
    config.set('GOOGLE_CLIENT_ID', '');
    try {
      await request(app.getHttpServer()).get('/auth/google/nonce').expect(503);
    } finally {
      config.set('GOOGLE_CLIENT_ID', clientId);
    }
  });
});
