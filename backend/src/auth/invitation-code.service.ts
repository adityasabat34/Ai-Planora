import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID } from 'node:crypto';
import type { Prisma } from '../generated/prisma/client.js';

export const INVITATION_CODE_PATTERN = /^\d{6}$/;
export const MAX_INVITATION_CODE_ATTEMPTS = 5;

@Injectable()
export class InvitationCodeService {
  constructor(private readonly config: ConfigService) {}

  codeFor(verificationCodeId: string) {
    const digest = this.sign('invitation-code', verificationCodeId);
    return (Buffer.from(digest, 'hex').readUInt32BE(0) % 1_000_000).toString().padStart(6, '0');
  }

  async issue(tx: Prisma.TransactionClient, email: string, startTime: Date) {
    // The caller holds the per-email lock. Give each outstanding invitation its own code.
    for (let attempt = 0; attempt < 10; attempt++) {
      const verificationCodeId = randomUUID();
      const verificationCodeDigest = this.digestFor(email, this.codeFor(verificationCodeId));

      ///Check for duplicate codes
      const collision = await tx.eventInvitation.findUnique({
        where: { inviteeEmail_verificationCodeDigest: { inviteeEmail: email, verificationCodeDigest } },
        select: { id: true },
      });
      if (collision) continue;
      return {
        verificationCodeId, verificationCodeDigest, verificationCodeExpiresAt: startTime,
        verificationCodeConsumedAt: null, verificationCodeFailedAttempts: 0,
      };
    }
    throw new ServiceUnavailableException('Could not issue an invitation code. Try again');
  }

  async hasUpcomingInvitation(tx: Prisma.TransactionClient, email: string) {
    return !!await tx.eventInvitation.findFirst({
      where: { inviteeEmail: email, inviteeUserId: null, event: { deletedAt: null, startTime: { gt: new Date() } } },
      select: { id: true },
    });
  }

  async consume(tx: Prisma.TransactionClient, email: string, code: string) {
    // The email lock serializes guesses and successful uses. PostgreSQL checks its current
    // clock at the write, including when a reschedule changed the code deadline.
    const digest = this.digestFor(email, code);
    const count = await tx.$executeRaw`
      UPDATE "EventInvitation" i SET "verificationCodeConsumedAt" = clock_timestamp()
      FROM "Event" e
      WHERE i."eventId" = e.id AND i."inviteeEmail" = ${email}
        AND i."verificationCodeDigest" = ${digest}
        AND i."verificationCodeConsumedAt" IS NULL
        AND i."verificationCodeFailedAttempts" < ${MAX_INVITATION_CODE_ATTEMPTS}
        AND i."verificationCodeExpiresAt" > clock_timestamp()
        AND e."startTime" > clock_timestamp() AND e."deletedAt" IS NULL`;
    if (count === 1) return true;

    // Count a wrong submission against all still-usable codes for this email. Issuing a
    // second invitation cannot reset the first invitation's remaining guesses.
    await tx.eventInvitation.updateMany({
      where: {
        inviteeEmail: email, verificationCodeConsumedAt: null,
        verificationCodeExpiresAt: { gt: new Date() },
        verificationCodeFailedAttempts: { lt: MAX_INVITATION_CODE_ATTEMPTS },
        event: { deletedAt: null, startTime: { gt: new Date() } },
      },
      data: { verificationCodeFailedAttempts: { increment: 1 } },
    });
    return false;
  }

  private digestFor(email: string, code: string) {
    return this.sign('invitation-code-digest', email, code);
  }

  private sign(...values: string[]) {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_ACCESS_SECRET'))
      .update(JSON.stringify(values)).digest('hex');
  }
}
