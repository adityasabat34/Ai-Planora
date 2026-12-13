import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { UsersModule } from '../users/users.module.js';
import { NotificationFeedRepository } from './notification-feed.repository.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';

@Module({
  imports: [AuthModule, UsersModule, DatabaseModule],
  controllers: [NotificationsController],
  providers: [NotificationFeedRepository, NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
