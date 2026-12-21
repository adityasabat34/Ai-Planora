import { Body, Controller, Cookies, Header, Headers, HttpCode, HttpStatus, Ip, Post, Req, Res, UnsupportedMediaTypeException, UseGuards, ValidationPipe } from "@nestjs/common"
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { AuthService } from './auth.service.js';
import { RegisterDto } from './dto/register.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { AUTH_COOKIE_NAMES, createAuthCookieClearOptions, createAuthCookieOptions } from './auth.cookies.js';
import type { AuthSession } from './auth.types.js';
import type { AuthenticatedRequest } from './auth.types.js';
import { AccessTokenGuard } from './access-token.guard.js';
import { EmailVerificationCodeDto } from './dto/email-verification-code.dto.js';
import { EmailVerificationService } from './email-verification.service.js';
import { EmailDto } from '../common/dto/email.dto.js';
import { toUserProfile } from '../users/user-profile.js';

@Controller("auth")
export class AuthController {
    constructor(
        private readonly authService: AuthService,
        private readonly config: ConfigService,
        private readonly emailVerification: EmailVerificationService,
    ) { }

    @Post("register")
    @Header('Cache-Control', 'no-store')
    async register(
        @Body(new ValidationPipe({
            transform: true,
            whitelist: true,
            forbidNonWhitelisted: true,
        }))
        body: RegisterDto,
        @Ip() ip: string,
        @Res({ passthrough: true }) response: Response,
    ) {
        const session = await this.authService.register(body, ip);
        return this.sendSession(response, session);
    }

    @Post('email-verifications')
    @HttpCode(HttpStatus.ACCEPTED)
    @Header('Cache-Control', 'no-store')
    startEmailVerification(
        @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) body: EmailDto,
        @Ip() ip: string,
        @Headers('content-type') contentType: string | undefined,
    ) {
        this.requireJson(contentType);
        return this.emailVerification.start(body.email, ip);
    }

    @Post('email-verifications/confirm')
    @UseGuards(AccessTokenGuard)
    @HttpCode(HttpStatus.OK)
    @Header('Cache-Control', 'no-store')
    async verifyEmailCode(
        @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) body: EmailVerificationCodeDto,
        @Req() request: AuthenticatedRequest,
        @Ip() ip: string,
        @Headers('content-type') contentType: string | undefined,
        @Res({ passthrough: true }) response: Response,
    ) {
        this.requireJson(contentType);
        const session = await this.authService.verifyEmailCode(request.user.id, body.code, ip);
        return this.sendSession(response, session);
    }

    @Post('logout')
    @HttpCode(HttpStatus.NO_CONTENT)
    @Header('Cache-Control', 'no-store')
    async logout(
        @Cookies(AUTH_COOKIE_NAMES.refreshToken) refreshToken: unknown,
        @Res({ passthrough: true }) response: Response,
    ) {
        await this.authService.logout(refreshToken);

        const cookieOptions = createAuthCookieClearOptions(
            this.config.get<string>('NODE_ENV') === 'production',
        );
        response.clearCookie(AUTH_COOKIE_NAMES.accessToken, cookieOptions.accessToken);
        response.clearCookie(AUTH_COOKIE_NAMES.refreshToken, cookieOptions.refreshToken);
    }

    @Post('refresh')
    @HttpCode(HttpStatus.OK)
    @Header('Cache-Control', 'no-store')
    async refresh(
        @Cookies(AUTH_COOKIE_NAMES.refreshToken) refreshToken: unknown,
        @Res({ passthrough: true }) response: Response,
    ) {
        const { accessToken, refreshExpiresAt } = await this.authService.refresh(refreshToken);
        const cookieOptions = createAuthCookieOptions(
            this.config.get<string>('NODE_ENV') === 'production',
            refreshExpiresAt,
        );

        response.cookie(AUTH_COOKIE_NAMES.accessToken, accessToken, cookieOptions.accessToken);
        return { token: accessToken };
    }

    @Post('login')
    @HttpCode(HttpStatus.OK)
    @Header('Cache-Control', 'no-store')
    async login(
        @Body(new ValidationPipe({
            transform: true,
            whitelist: true,
            forbidNonWhitelisted: true,
        }))
        body: LoginDto,
        @Res({ passthrough: true }) response: Response,
    ) {
        const session = await this.authService.login(body);
        return this.sendSession(response, session);
    }

    private requireJson(contentType: string | undefined) {
        if (contentType?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
            throw new UnsupportedMediaTypeException('Send email verification requests as application/json');
        }
    }

    private sendSession(
        response: Response,
        { user, accessToken, refreshToken, refreshExpiresAt }: AuthSession,
    ) {
        const cookieOptions = createAuthCookieOptions(
            this.config.get<string>('NODE_ENV') === 'production',
            refreshExpiresAt,
        );

        response.cookie(AUTH_COOKIE_NAMES.accessToken, accessToken, cookieOptions.accessToken);
        response.cookie(AUTH_COOKIE_NAMES.refreshToken, refreshToken, cookieOptions.refreshToken);

        return {
            ...toUserProfile(user),
            token: accessToken,
        };
    }
}
