import { ConfigService } from '@nestjs/config';
import type { Mailer } from '@nestjs/mail';
import { EmailVerificationService } from '../src/auth/email-verification.service.js';
import type { PrismaService } from '../src/database/prisma.service.js';
import type { Prisma } from '../src/generated/prisma/client.js';

describe('Email verification codes', () => {
  const email = 'signup@example.test';
  const ip = '127.0.0.1';
  const send = vi.fn();
  const tx = {
    $executeRaw: vi.fn(),
    emailVerification: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    emailVerificationBudget: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  };
  const prisma = { $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx) };
  const service = new EmailVerificationService(prisma as unknown as PrismaService,
    new ConfigService({ JWT_ACCESS_SECRET: 'test-secret-for-email-codes' }), { send } as unknown as Mailer);
  const client = tx as unknown as Prisma.TransactionClient;

  beforeEach(() => {
    vi.resetAllMocks();
    tx.emailVerification.findUnique.mockResolvedValue(null);
    tx.emailVerificationBudget.findUnique.mockResolvedValue(null);
  });

  async function issue() {
    const response = await service.start(email, ip);
    const stored = tx.emailVerification.upsert.mock.calls[0]![0].create;
    const code = /verification code is (\d{6})\./.exec(send.mock.calls[0]![0].text)?.[1];
    if (!code) throw new Error('Verification email is missing its code');
    return { response, stored, code };
  }

  it('sends six digits and stores their digest, with a 15-minute expiry', async () => {
    const { response, stored, code } = await issue();
    expect(code).toMatch(/^\d{6}$/);
    expect(response).toEqual({ expiresAt: stored.expiresAt });
    expect(stored.expiresAt.getTime() - stored.issuedAt.getTime()).toBe(15 * 60_000);
    expect(stored.codeDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(stored).not.toHaveProperty('code');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: email }));
  });

  it('consumes a matching code exactly once', async () => {
    const { stored, code } = await issue();
    tx.emailVerification.findUnique.mockResolvedValue({ ...stored, failedAttempts: 0, consumedAt: null });
    expect(await service.consume(client, email, code, ip)).toBe('verified');
    expect(tx.emailVerification.update).toHaveBeenCalledWith({
      where: { id: stored.id }, data: { consumedAt: expect.any(Date) },
    });
    tx.emailVerification.findUnique.mockResolvedValue({ ...stored, consumedAt: new Date() });
    expect(await service.consume(client, email, code, ip)).toBe('invalid');
  });

  it('counts incorrect guesses and refuses exhausted or expired codes', async () => {
    const { stored, code } = await issue();
    tx.emailVerification.findUnique.mockResolvedValue({ ...stored, failedAttempts: 4, consumedAt: null });
    const incorrect = ((Number(code) + 1) % 1_000_000).toString().padStart(6, '0');
    expect(await service.consume(client, email, incorrect, ip)).toBe('invalid');
    expect(tx.emailVerification.update).toHaveBeenCalledWith({
      where: { id: stored.id }, data: { failedAttempts: { increment: 1 } },
    });
    tx.emailVerification.findUnique.mockResolvedValue({ ...stored, failedAttempts: 5 });
    expect(await service.consume(client, email, code, ip)).toBe('invalid');
    tx.emailVerification.findUnique.mockResolvedValue({ ...stored, expiresAt: new Date(0), failedAttempts: 0 });
    expect(await service.consume(client, email, code, ip)).toBe('invalid');
  });

  it('rejects rapid resends and limited requests', async () => {
    const { stored } = await issue();
    tx.emailVerification.findUnique.mockResolvedValue(stored);
    await expect(service.start(email, ip)).rejects.toMatchObject({ status: 429 });
    expect(send).toHaveBeenCalledOnce();
    tx.emailVerificationBudget.findUnique.mockResolvedValue({ requests: 100, expiresAt: new Date(Date.now() + 60_000) });
    expect(await service.consume(client, email, '123456', ip)).toBe('limited');
  });
});
