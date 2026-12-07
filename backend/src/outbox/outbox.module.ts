import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { EventAlertsProcessor } from '../events/event-alerts/event-alerts.processor.js';
import { NotificationsProcessor } from '../notifications/notifications.processor.js';
import { OutboxDispatcherService } from './outbox-dispatcher.service.js';
import { EVENT_ALERT_QUEUE, INVITATION_EMAIL_QUEUE, NOTIFICATION_QUEUE, REMINDER_QUEUE } from './outbox.constants.js';
import { OutboxRepository } from './outbox.repository.js';

@Module({
  imports: [
    DatabaseModule,
    BullModule.registerQueue(
      { name: NOTIFICATION_QUEUE, defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 1_000 } } },
      { name: INVITATION_EMAIL_QUEUE, defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 30_000 } } },
      { name: EVENT_ALERT_QUEUE, defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 1_000 } } },
      { name: REMINDER_QUEUE, defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 1_000 } } },
    ),
  ],
  providers: [OutboxDispatcherService, OutboxRepository, NotificationsProcessor, EventAlertsProcessor],
})
export class OutboxModule {}
