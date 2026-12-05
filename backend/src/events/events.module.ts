import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { UsersModule } from '../users/users.module.js';
import { EventAlertsController } from './event-alerts/event-alerts.controller.js';
import { EventAlertsService } from './event-alerts/event-alerts.service.js';
import { EventsController } from './events.controller.js';
import { EventsRepository } from './events.repository.js';
import { EventsService } from './events.service.js';
import { EventsCleanupService } from './events-cleanup.service.js';

@Module({
  imports: [AuthModule, UsersModule, DatabaseModule],
  controllers: [EventsController, EventAlertsController],
  providers: [EventsService, EventsRepository, EventsCleanupService, EventAlertsService],
})
export class EventsModule { }
