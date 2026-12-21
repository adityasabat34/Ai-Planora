import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockInvitationEmail } from '../database/lock-invitation-email.js';
import { Prisma, SignInMethod } from '../generated/prisma/client.js';
import { isPrismaError, PRISMA_ERROR_CODES } from '../database/prisma-errors.js';
import type { CreateGoogleUserInput, CreatePasswordUserInput, CreateSessionInput } from './auth.types.js';
import type { AccountUser } from './auth.types.js';
import { EmailVerificationService } from './email-verification.service.js';

const accountSelect = {
    id: true, fullName: true, email: true, username: true, emailVerifiedAt: true,
} satisfies Prisma.UserSelect;

type SignupResult = AccountUser | 'invalid' | 'limited';

export class DuplicateAccountError extends Error { }

@Injectable()
export class AuthRepository {
    constructor(private readonly prisma: PrismaService, private readonly emailVerification: EmailVerificationService) { }

    createPasswordUser(input: CreatePasswordUserInput, code: string, ip: string) {
        return this.createUser({ ...input, signInMethod: SignInMethod.PASSWORD }, code, ip);
    }

    createGoogleUser({ authoritativeEmail, ...input }: CreateGoogleUserInput, code: string | undefined, ip: string) {
        return this.createUser({ ...input, signInMethod: SignInMethod.GOOGLE }, code, ip, authoritativeEmail);
    }

    private async createUser(
        input: Prisma.UserCreateInput, code: string | undefined, ip: string, authoritativeEmail = false,
    ): Promise<SignupResult> {
        try {
            return await this.prisma.$transaction<SignupResult>(async tx => {
                await lockInvitationEmail(tx, input.email);
                if (await tx.user.findUnique({ where: { email: input.email }, select: { id: true } })) {
                    throw new DuplicateAccountError('Email is already in use');
                }
                if (!authoritativeEmail) {
                    if (code === undefined) return 'invalid';
                    const verification = await this.emailVerification.consume(tx, input.email, code, ip);
                    if (verification !== 'verified') return verification;
                }
                const user = await tx.user.create({
                    data: { ...input, emailVerifiedAt: new Date() },
                    select: accountSelect,
                });
                // Code consumption, account creation and invitation linking commit together.
                await this.linkInvitations(tx, user.id, user.email);
                return user;
            }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        } catch (error) {
            if (isPrismaError(error, PRISMA_ERROR_CODES.UNIQUE_CONSTRAINT)) {
                throw new DuplicateAccountError('Email is already in use');
            }

            throw error;
        }
    }

    async verifyExistingAccount(userId: string, code: string, ip: string): Promise<SignupResult> {
        const account = await this.prisma.user.findUnique({
            where: { id: userId }, select: { email: true, emailVerifiedAt: true },
        });
        if (!account) throw new UnauthorizedException('Sign in again');
        if (account.emailVerifiedAt) throw new ConflictException('Email is already verified');

        return this.prisma.$transaction(async tx => {
            await lockInvitationEmail(tx, account.email);
            const current = await tx.user.findUnique({
                where: { id: userId, email: account.email, emailVerifiedAt: null },
                select: { id: true },
            });
            if (!current) throw new UnauthorizedException('Sign in again');
            const verification = await this.emailVerification.consume(tx, account.email, code, ip);
            if (verification !== 'verified') return verification;
            const verifiedAt = new Date();
            const user = await tx.user.update({
                where: { id: userId, email: account.email, emailVerifiedAt: null },
                data: { emailVerifiedAt: verifiedAt }, select: accountSelect,
            });
            await this.updateVerifiedSessions(tx, user.id, verifiedAt);
            await this.linkInvitations(tx, user.id, user.email);
            return user;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    }

    async updateGoogleEmail(user: AccountUser, email: string, authoritativeEmail: boolean) {
        if (user.email === email && (!authoritativeEmail || user.emailVerifiedAt)) return user;
        const emails = [...new Set([user.email, email])].sort();
        try {
            return await this.prisma.$transaction(async tx => {
                // The account's old and new addresses share the locks used by invitation sends.
                for (const address of emails) await lockInvitationEmail(tx, address);
                const current = await tx.user.findUnique({ where: { id: user.id }, select: accountSelect });
                if (!current || (current.email !== user.email && current.email !== email)) {
                    throw new UnauthorizedException('Restart Google sign-in');
                }
                if (current.email === email && (!authoritativeEmail || current.emailVerifiedAt)) return current;

                const conflict = await tx.user.findUnique({ where: { email }, select: { id: true } });
                if (conflict && conflict.id !== user.id) throw new ConflictException('Email is already in use');

                const account = await tx.user.update({
                    where: { id: current.id, email: current.email, emailVerifiedAt: current.emailVerifiedAt },
                    data: { email, emailVerifiedAt: authoritativeEmail ? new Date() : null },
                    select: accountSelect,
                });
                if (current.email !== email) {
                    await tx.session.deleteMany({ where: { userId: user.id } });
                } else if (account.emailVerifiedAt) {
                    await this.updateVerifiedSessions(tx, account.id, account.emailVerifiedAt);
                }
                if (account.emailVerifiedAt) await this.linkInvitations(tx, account.id, account.email);
                return account;
            }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        } catch (error) {
            if (isPrismaError(error, PRISMA_ERROR_CODES.UNIQUE_CONSTRAINT)) {
                throw new ConflictException('Email is already in use');
            }
            throw error;
        }
    }

    private linkInvitations(tx: Prisma.TransactionClient, userId: string, email: string) {
        return tx.eventInvitation.updateMany({
            where: { inviteeEmail: email, inviteeUserId: null },
            data: { inviteeUserId: userId },
        });
    }

    private updateVerifiedSessions(tx: Prisma.TransactionClient, userId: string, emailVerifiedAt: Date) {
        // Keep sessions that were still active for the unverified account, with their original expiry.
        return tx.session.updateMany({
            where: { userId, emailVerifiedAt: null, expiresAt: { gt: new Date() } },
            data: { emailVerifiedAt },
        });
    }

    findEmailVerificationForUser(id: string) {
        return this.prisma.user.findUnique({ where: { id }, select: { emailVerifiedAt: true } });
    }

    findUserByGoogleSub(googleSub: string) {
        return this.prisma.user.findUnique({
            where: { googleSub, signInMethod: SignInMethod.GOOGLE },
            select: accountSelect,
        });
    }

    async findUserByEmail(email: string) {
        return this.prisma.user.findUnique({
            where: { email },
            select: {
                ...accountSelect,
                signInMethod: true,
                passwordHash: true,
            },
        });
    }

    async findSessionByRefreshTokenHash(refreshTokenHash: string) {
        // Read both verification timestamps from one snapshot while verification may be updating them.
        return this.prisma.$transaction(tx => tx.session.findUnique({
            where: { refreshTokenHash },
            select: {
                userId: true,
                expiresAt: true,
                emailVerifiedAt: true,
                user: { select: { emailVerifiedAt: true } },
            },
        }), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    }

    async deleteSessionByRefreshTokenHash(refreshTokenHash: string) {
        return this.prisma.session.deleteMany({
            where: { refreshTokenHash },
        });
    }

    async createSession(input: CreateSessionInput, email: string) {
        return this.prisma.$transaction(async tx => {
            // Verification and session creation share this lock so a concurrent sign-in
            // cannot insert an outdated verification timestamp after sessions were updated.
            await lockInvitationEmail(tx, email);
            const account = await tx.user.findUnique({
                where: { id: input.userId, email }, select: { emailVerifiedAt: true },
            });
            if (!account || (input.emailVerifiedAt && input.emailVerifiedAt.getTime() !== account.emailVerifiedAt?.getTime())) {
                throw new UnauthorizedException('Sign in again');
            }
            return tx.session.create({
                data: { ...input, emailVerifiedAt: account.emailVerifiedAt },
                select: { id: true, expiresAt: true, emailVerifiedAt: true },
            });
        }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    }
}
