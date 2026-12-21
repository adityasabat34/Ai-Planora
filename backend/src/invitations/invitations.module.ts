import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { UsersModule } from '../users/users.module.js';
import { InvitationEmailProcessor } from './invitation-email.processor.js';
import { InvitationInboxController } from './invitation-inbox.controller.js';
import { PlanoraMailModule } from '../common/mail/planora-mail.module.js';
import { InvitationMailService } from './invitation-mail.service.js';
import { InvitationsController } from './invitations.controller.js';
import { InvitationsRepository } from './invitations.repository.js';
import { InvitationsService } from './invitations.service.js';

@Module({
  imports: [AuthModule, UsersModule, DatabaseModule, ConfigModule, PlanoraMailModule],
  controllers: [InvitationsController, InvitationInboxController],
  providers: [InvitationsService, InvitationsRepository, InvitationMailService, InvitationEmailProcessor],
})
export class InvitationsModule {}
