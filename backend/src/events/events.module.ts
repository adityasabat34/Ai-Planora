import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { UsersModule } from '../users/users.module.js';
import { EventAlertsController } from './event-alerts/event-alerts.controller.js';
import { EventAlertsService } from './event-alerts/event-alerts.service.js';
import { EventChatDeliveryService } from './event-chat/event-chat-delivery.service.js';
import { EventChatController } from './event-chat/event-chat.controller.js';
import { EventChatGateway } from './event-chat/event-chat.gateway.js';
import { EventChatService } from './event-chat/event-chat.service.js';
import { EventsController } from './events.controller.js';
import { EventsRepository } from './events.repository.js';
import { EventsService } from './events.service.js';
import { EventsCleanupService } from './events-cleanup.service.js';

@Module({
  imports: [AuthModule, UsersModule, DatabaseModule, ConfigModule],
  controllers: [EventsController, EventAlertsController, EventChatController],
  providers: [
    EventsService, EventsRepository, EventsCleanupService, EventAlertsService,
    EventChatService, EventChatGateway, EventChatDeliveryService,
  ],
})
export class EventsModule { }
