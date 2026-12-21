import { AuthRepository } from '../src/auth/auth.repository.js';
import type { EmailVerificationService } from '../src/auth/email-verification.service.js';
import type { PrismaService } from '../src/database/prisma.service.js';

describe('Registration and invitation ownership', () => {
  const input = { email: 'signup@example.test', fullName: 'New user', passwordHash: 'password-hash' };
  const id = 'f675ad5d-77ea-49ec-9b5a-b33be5bc2aca';
  const tx = {
    $executeRaw: vi.fn(),
    user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    session: { deleteMany: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    eventInvitation: { updateMany: vi.fn() },
  };
  const emailVerification = { consume: vi.fn() };
  const prisma = { user: tx.user, $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx) };
  const repository = new AuthRepository(prisma as unknown as PrismaService, emailVerification as unknown as EmailVerificationService);

  beforeEach(() => {
    vi.resetAllMocks();
    tx.user.findUnique.mockResolvedValue(null);
    tx.user.create.mockImplementation(async ({ data }) => ({
      id, fullName: data.fullName, email: data.email, username: null, emailVerifiedAt: data.emailVerifiedAt,
    }));
  });

  it('consumes a valid code before creating and linking a verified password account', async () => {
    emailVerification.consume.mockResolvedValue('verified');
    expect(await repository.createPasswordUser(input, '012345', 'ip')).toMatchObject({
      id, emailVerifiedAt: expect.any(Date),
    });
    expect(emailVerification.consume).toHaveBeenCalledWith(tx, input.email, '012345', 'ip');
    expect(emailVerification.consume).toHaveBeenCalledBefore(tx.user.create);
    expect(tx.user.create).toHaveBeenCalledBefore(tx.eventInvitation.updateMany);
  });

  it.each(['invalid', 'limited'])('leaves the unsuccessful verification result committed (%s)', async result => {
    emailVerification.consume.mockResolvedValue(result);
    expect(await repository.createPasswordUser(input, '012345', 'ip')).toBe(result);
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.eventInvitation.updateMany).not.toHaveBeenCalled();
  });

  it('verifies an authoritative Google mailbox without consuming a code', async () => {
    const google = {
      email: 'signup@gmail.com', fullName: input.fullName, googleSub: 'google-subject', authoritativeEmail: true,
    };
    expect(await repository.createGoogleUser(google, undefined, 'ip')).toMatchObject({
      id, emailVerifiedAt: expect.any(Date),
    });
    expect(emailVerification.consume).not.toHaveBeenCalled();
    expect(tx.eventInvitation.updateMany).toHaveBeenCalledOnce();
    expect(tx.user.create.mock.calls[0]![0].data).not.toHaveProperty('authoritativeEmail');
  });

  it('requires a third-party Google mailbox to prove ownership', async () => {
    const google = {
      email: input.email, fullName: input.fullName, googleSub: 'google-subject', authoritativeEmail: false,
    };
    expect(await repository.createGoogleUser(google, undefined, 'ip')).toBe('invalid');
    expect(tx.user.create).not.toHaveBeenCalled();
    emailVerification.consume.mockResolvedValue('verified');
    expect(await repository.createGoogleUser(google, '012345', 'ip')).toMatchObject({
      id, emailVerifiedAt: expect.any(Date),
    });
    expect(emailVerification.consume).toHaveBeenCalledOnce();
  });

  it('rejects a Google email change to an address owned by another account', async () => {
    const user = {
      id, fullName: input.fullName, email: input.email, username: null, emailVerifiedAt: new Date(),
    };
    tx.user.findUnique.mockResolvedValueOnce(user).mockResolvedValueOnce({ id: 'c3710842-2710-4c23-aaee-0f1202d109da' });

    await expect(repository.updateGoogleEmail(user, 'taken@example.test', false)).rejects.toMatchObject({
      status: 409, message: 'Email is already in use',
    });
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.session.deleteMany).not.toHaveBeenCalled();
  });

  it('updates an available Google email and requires new mailbox verification', async () => {
    const user = {
      id, fullName: input.fullName, email: input.email, username: null, emailVerifiedAt: new Date(),
    };
    const email = 'available@example.test';
    const updated = { ...user, email, emailVerifiedAt: null };
    tx.user.findUnique.mockResolvedValueOnce(user);
    tx.user.update.mockResolvedValue(updated);

    expect(await repository.updateGoogleEmail(user, email, false)).toEqual(updated);
    expect(tx.user.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { email, emailVerifiedAt: null },
    }));
    expect(tx.session.deleteMany).toHaveBeenCalledWith({ where: { userId: id } });
  });

  it.each(['signup@gmail.com', 'available@gmail.com'])('uses Google proof for the returning mailbox %s', async email => {
    const user = {
      id, fullName: input.fullName, email: 'signup@gmail.com', username: null, emailVerifiedAt: null,
    };
    const updated = { ...user, email, emailVerifiedAt: new Date() };
    tx.user.findUnique.mockResolvedValueOnce(user);
    tx.user.update.mockResolvedValue(updated);

    expect(await repository.updateGoogleEmail(user, email, true)).toEqual(updated);
    expect(tx.user.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { email, emailVerifiedAt: expect.any(Date) },
    }));
    if (email === user.email) {
      expect(tx.session.updateMany).toHaveBeenCalledWith({
        where: { userId: id, emailVerifiedAt: null, expiresAt: { gt: expect.any(Date) } },
        data: { emailVerifiedAt: updated.emailVerifiedAt },
      });
      expect(tx.session.deleteMany).not.toHaveBeenCalled();
    } else {
      expect(tx.session.deleteMany).toHaveBeenCalledWith({ where: { userId: id } });
    }
    expect(tx.eventInvitation.updateMany).toHaveBeenCalledWith({
      where: { inviteeEmail: email, inviteeUserId: null }, data: { inviteeUserId: id },
    });
  });

  it('preserves active sessions when an existing account verifies its email with an email code', async () => {
    const user = { id, fullName: input.fullName, email: input.email, username: 'signup', emailVerifiedAt: null };
    tx.user.findUnique.mockResolvedValueOnce(user).mockResolvedValueOnce({ id });
    emailVerification.consume.mockResolvedValue('verified');
    tx.user.update.mockImplementation(async ({ data }) => ({ ...user, emailVerifiedAt: data.emailVerifiedAt }));

    const verified = await repository.verifyExistingAccount(id, '012345', 'ip');
    expect(typeof verified === 'object' && verified.emailVerifiedAt).toBeInstanceOf(Date);
    expect(tx.session.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { userId: id, emailVerifiedAt: null, expiresAt: { gt: expect.any(Date) } },
      data: { emailVerifiedAt: typeof verified === 'object' ? verified.emailVerifiedAt : null },
    });
    expect(tx.session.deleteMany).not.toHaveBeenCalled();
    expect(tx.eventInvitation.updateMany).toHaveBeenCalledOnce();
  });

  it('creates a session with the current verification timestamp if the email was verified during sign-in', async () => {
    const emailVerifiedAt = new Date();
    const session = { userId: id, emailVerifiedAt: null, expiresAt: new Date(), refreshTokenHash: 'hash' };
    tx.user.findUnique.mockResolvedValue({ emailVerifiedAt });
    tx.session.create.mockResolvedValue({ id: 'session', expiresAt: session.expiresAt, emailVerifiedAt });

    expect(await repository.createSession(session, input.email)).toMatchObject({ emailVerifiedAt });
    expect(tx.session.create).toHaveBeenCalledWith({
      data: { ...session, emailVerifiedAt },
      select: { id: true, expiresAt: true, emailVerifiedAt: true },
    });
  });
});
