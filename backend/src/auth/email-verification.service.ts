import { HttpException, HttpStatus, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Mailer } from '@nestjs/mail';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { lockInvitationEmail } from '../database/lock-invitation-email.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

export const EMAIL_CODE_PATTERN = /^\d{6}$/;
export type EmailVerificationResult = 'verified' | 'invalid' | 'limited';

const CODE_TTL_MS = 15 * 60_000;
const RESEND_COOLDOWN_MS = 60_000;
const MAX_FAILED_ATTEMPTS = 5;
const BUDGET_WINDOW_MS = 60 * 60_000;
const BUDGETS = { start: { email: 5, ip: 25 }, confirm: { email: 10, ip: 60 } };

export function rejectEmailVerification(result: 'invalid' | 'limited'): never {
  if (result === 'limited') {
    throw new HttpException('Too many email verification requests. Try again later', HttpStatus.TOO_MANY_REQUESTS);
  }
  throw new UnauthorizedException('Invalid or expired email verification code');
}

@Injectable()
export class EmailVerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly mailer: Mailer,
  ) {}

  async start(email: string, ip: string) {
    // Each address has one active code. Resends and verification share the email lock.
    const challenge = await this.prisma.$transaction(async tx => {
      await lockInvitationEmail(tx, email);
      if (!await this.takeBudget(tx, 'start', email, ip)) return null;
      const now = new Date();
      const previous = await tx.emailVerification.findUnique({ where: { email } });
      if (previous && now.getTime() - previous.issuedAt.getTime() < RESEND_COOLDOWN_MS) return null;

      const id = randomUUID();
      let code = randomInt(1_000_000).toString().padStart(6, '0');
      if (previous && this.codeDigest(email, previous.id, code) === previous.codeDigest) {
        code = ((Number(code) + 1) % 1_000_000).toString().padStart(6, '0');
      }
      const expiresAt = new Date(now.getTime() + CODE_TTL_MS);
      const issue = { id, issuedAt: now, expiresAt, codeDigest: this.codeDigest(email, id, code) };
      await tx.emailVerification.upsert({
        where: { email },
        create: { ...issue, email },
        update: { ...issue, failedAttempts: 0, consumedAt: null },
      });
      return { id, code, expiresAt };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    if (!challenge) rejectEmailVerification('limited');

    try {
      await this.mailer.send({
        to: email,
        subject: 'Your Planora email verification code',
        text: `Your Planora email verification code is ${challenge.code}. It expires in 15 minutes.\n\nIf you did not request this code, you can ignore this email.`,
        idempotencyKey: `email-verification-${challenge.id}`,
        retry: false,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ServiceUnavailableException('Could not send verification email. Try again in a minute');
    }
    return { expiresAt: challenge.expiresAt };
  }

  async consume(tx: Prisma.TransactionClient, email: string, code: string, ip: string): Promise<EmailVerificationResult> {
    // Caller holds the email lock and commits this result with account creation or verification.
    if (!await this.takeBudget(tx, 'confirm', email, ip)) return 'limited';
    const now = new Date();
    const challenge = await tx.emailVerification.findUnique({ where: { email } });
    if (!challenge || challenge.expiresAt <= now || challenge.consumedAt || challenge.failedAttempts >= MAX_FAILED_ATTEMPTS) {
      return 'invalid';
    }

    const digest = Buffer.from(this.codeDigest(email, challenge.id, code), 'hex');
    const stored = Buffer.from(challenge.codeDigest, 'hex');
    if (stored.length !== digest.length || !timingSafeEqual(stored, digest)) {
      await tx.emailVerification.update({ where: { id: challenge.id }, data: { failedAttempts: { increment: 1 } } });
      return 'invalid';
    }
    await tx.emailVerification.update({ where: { id: challenge.id }, data: { consumedAt: now } });
    return 'verified';
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'email-verification-cleanup', waitForCompletion: true })
  async deleteExpiredVerificationData() {
    const cutoff = new Date(Date.now() - 10 * 60_000);
    await Promise.all([
      this.prisma.emailVerification.deleteMany({ where: { expiresAt: { lte: cutoff } } }),
      this.prisma.emailVerificationBudget.deleteMany({ where: { expiresAt: { lte: cutoff } } }),
    ]);
  }

  private codeDigest(email: string, id: string, code: string) {
    return this.digest('email-code', email, id, code);
  }

  private digest(...values: string[]) {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_ACCESS_SECRET'))
      .update(JSON.stringify(values)).digest('hex');
  }

  private async takeBudget(tx: Prisma.TransactionClient, action: keyof typeof BUDGETS, email: string, ip: string) {
    for (const [scope, value] of [['ip', ip], ['email', email]] as const) {
      const key = this.digest('email-verification-budget', action, scope, value);
      // Hold a transaction lock across read, rollover and update of the shared counter.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}::text, 1))`;
      const now = new Date();
      const window = await tx.emailVerificationBudget.findUnique({ where: { key } });
      if (!window || window.expiresAt <= now) {
        const reset = { requests: 1, expiresAt: new Date(now.getTime() + BUDGET_WINDOW_MS) };
        await tx.emailVerificationBudget.upsert({ where: { key }, create: { key, ...reset }, update: reset });
      } else {
        if (window.requests >= BUDGETS[action][scope]) return false;
        await tx.emailVerificationBudget.update({ where: { key }, data: { requests: { increment: 1 } } });
      }
    }
    return true;
  }
}
