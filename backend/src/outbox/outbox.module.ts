import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { NotificationsProcessor } from '../notifications/notifications.processor.js';
import { OutboxDispatcherService } from './outbox-dispatcher.service.js';
import { NOTIFICATION_QUEUE } from './outbox.constants.js';
import { OutboxRepository } from './outbox.repository.js';

@Module({
  imports: [
    DatabaseModule,
    BullModule.registerQueue({
      name: NOTIFICATION_QUEUE,
      defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 1_000 } },
    }),
  ],
  providers: [OutboxDispatcherService, OutboxRepository, NotificationsProcessor],
})
export class OutboxModule {}
