import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { AuthRepository } from './auth.repository.js';
import { createJwtOptions } from './config/jwt.config.js';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthTokensService } from './auth.tokens.service.js';
import { AccessTokenGuard } from './access-token.guard.js';
import { GoogleAuthController } from './google.auth.controller.js';
import { GoogleAuthService } from './google.auth.service.js';
import { GoogleIdentityService } from './google.identity.service.js';
import { OAuth2Client } from 'google-auth-library';
import { EmailVerificationService } from './email-verification.service.js';
import { PlanoraMailModule } from '../common/mail/planora-mail.module.js';
import { AuthVerificationEvents } from './auth-verification.events.js';

@Module({
    imports: [
        ConfigModule.forRoot(),
        DatabaseModule,
        PlanoraMailModule,
        JwtModule.registerAsync({
            imports: [ConfigModule],
            inject: [ConfigService],
            useFactory: createJwtOptions,
        }),
    ],
    controllers: [AuthController, GoogleAuthController],
    providers: [
        AuthService, AuthRepository, AuthTokensService, AccessTokenGuard,
        GoogleAuthService, GoogleIdentityService, EmailVerificationService, AuthVerificationEvents,
        { provide: OAuth2Client, useFactory: () => new OAuth2Client() },
    ],
    exports: [AccessTokenGuard, AuthTokensService, AuthVerificationEvents, JwtModule],
})
export class AuthModule { }
