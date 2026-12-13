import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { UsersModule } from '../users/users.module.js';
import { EventAlertsController } from './event-alerts/event-alerts.controller.js';
import { EventAlertsService } from './event-alerts/event-alerts.service.js';
import { EventChatAttachmentController } from './event-chat/event-chat-attachment.controller.js';
import { EventChatAttachmentService } from './event-chat/event-chat-attachment.service.js';
import { EventChatAttachmentStorage } from './event-chat/event-chat-attachment.storage.js';
import { EventChatDeliveryService } from './event-chat/event-chat-delivery.service.js';
import { EventChatInboxController } from './event-chat/event-chat-inbox.controller.js';
import { EventChatController } from './event-chat/event-chat.controller.js';
import { EventChatGateway } from './event-chat/event-chat.gateway.js';
import { EventChatService } from './event-chat/event-chat.service.js';
import { EventChatViewOnceController } from './event-chat/event-chat-view-once.controller.js';
import { EventChatViewOnceService } from './event-chat/event-chat-view-once.service.js';
import { EventsController } from './events.controller.js';
import { EventsRepository } from './events.repository.js';
import { EventsService } from './events.service.js';
import { EventsCleanupService } from './events-cleanup.service.js';

@Module({
  imports: [AuthModule, UsersModule, DatabaseModule, ConfigModule, NotificationsModule],
  controllers: [
    EventsController, EventAlertsController, EventChatController, EventChatInboxController,
    EventChatAttachmentController, EventChatViewOnceController,
  ],
  providers: [
    EventsService, EventsRepository, EventsCleanupService, EventAlertsService,
    EventChatService, EventChatGateway, EventChatDeliveryService,
    EventChatAttachmentService, EventChatAttachmentStorage, EventChatViewOnceService,
  ],
})
export class EventsModule { }
