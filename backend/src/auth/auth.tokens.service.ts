import { Injectable, UnauthorizedException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'node:crypto';
import { REFRESH_TOKEN_TTL_MS } from './auth.constants.js';
import { AuthRepository } from './auth.repository.js';
import type { AuthTokens } from './auth.types.js';

@Injectable()
export class AuthTokensService {
    constructor(private readonly jwtService: JwtService, private readonly authRepository: AuthRepository) { }

    createAccessToken(userId: string, emailVerifiedAt: Date | null): Promise<string> {
        return this.jwtService.signAsync({ sub: userId, emailVerifiedAt: emailVerifiedAt?.getTime() ?? null });
    }

    hashRefreshToken(refreshToken: string): string {
        return createHash('sha256').update(refreshToken).digest('hex');
    }

    async verifyAccessToken(accessToken: string): Promise<string> {
        return (await this.verifyAccessTokenClaims(accessToken)).userId;
    }

    async verifyAccessTokenClaims(accessToken: string) {
        const payload: unknown = await this.jwtService.verifyAsync(accessToken);

        if (
            typeof payload !== 'object' || payload === null ||
            !('sub' in payload) || typeof payload.sub !== 'string' || !isUUID(payload.sub) ||
            !('exp' in payload) || typeof payload.exp !== 'number' ||
            !('emailVerifiedAt' in payload) || (payload.emailVerifiedAt !== null && typeof payload.emailVerifiedAt !== 'number')
        ) {
            throw new UnauthorizedException('Invalid or expired access token');
        }

        const account = await this.authRepository.findEmailVerificationForUser(payload.sub);
        if (!account || (account.emailVerifiedAt?.getTime() ?? null) !== payload.emailVerifiedAt) {
            throw new UnauthorizedException('Invalid or expired access token');
        }
        return { userId: payload.sub, expiresAt: payload.exp * 1000 };
    }


    async createTokens(userId: string, emailVerifiedAt: Date | null): Promise<AuthTokens> {
        const refreshToken = randomBytes(32).toString('hex');
        const refreshTokenHash = this.hashRefreshToken(refreshToken);
        const refreshExpiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);
        const accessToken = await this.createAccessToken(userId, emailVerifiedAt);

        return { accessToken, refreshToken, refreshTokenHash, refreshExpiresAt };
    }
}
