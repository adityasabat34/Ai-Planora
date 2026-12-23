import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { UsersModule } from '../users/users.module.js';
import { EventAlertsController } from './event-alerts/event-alerts.controller.js';
import { EventAlertsService } from './event-alerts/event-alerts.service.js';
import { EventChatAttachmentController } from './event-chat/attachments/event-chat-attachment.controller.js';
import { EventChatAttachmentRepository } from './event-chat/attachments/event-chat-attachment.repository.js';
import { EventChatAttachmentService } from './event-chat/attachments/event-chat-attachment.service.js';
import { EventChatAttachmentStorage } from './event-chat/attachments/event-chat-attachment.storage.js';
import { EventChatViewOnceController } from './event-chat/attachments/view-once/event-chat-view-once.controller.js';
import { EventChatViewOnceService } from './event-chat/attachments/view-once/event-chat-view-once.service.js';
import { EventChatInboxController } from './event-chat/event-chat-inbox.controller.js';
import { EventChatReceiptsRepository } from './event-chat/event-chat-receipts.repository.js';
import { EventChatController } from './event-chat/event-chat.controller.js';
import { EventChatGateway } from './event-chat/event-chat.gateway.js';
import { EventChatRepository } from './event-chat/event-chat.repository.js';
import { EventChatService } from './event-chat/event-chat.service.js';
import { EventNoticeCommentsController } from './event-notices/comments/event-notice-comments.controller.js';
import { EventNoticeCommentsRepository } from './event-notices/comments/event-notice-comments.repository.js';
import { EventNoticeCommentsService } from './event-notices/comments/event-notice-comments.service.js';
import { EventNoticesController } from './event-notices/event-notices.controller.js';
import { EventNoticesRepository } from './event-notices/event-notices.repository.js';
import { EventNoticesService } from './event-notices/event-notices.service.js';
import { EventPhotoStorage } from './event-photos/event-photo.storage.js';
import { EventPhotosController } from './event-photos/event-photos.controller.js';
import { EventPhotosRepository } from './event-photos/event-photos.repository.js';
import { EventPhotosService } from './event-photos/event-photos.service.js';
import { GeoapifyLookupBudgetService } from './event-venues/geoapify-lookup-budget.service.js';
import { GeoapifyVenueService } from './event-venues/geoapify-venue.service.js';
import { VenueLookupsController } from './event-venues/venue-lookups.controller.js';
import { EventsController } from './events.controller.js';
import { EventsRepository } from './events.repository.js';
import { EventsService } from './events.service.js';
import { EventsCleanupService } from './events-cleanup.service.js';

@Module({
  imports: [AuthModule, UsersModule, DatabaseModule, ConfigModule, NotificationsModule],
  controllers: [
    EventsController, EventAlertsController, EventChatController, EventChatInboxController,
    EventChatAttachmentController, EventChatViewOnceController, EventNoticesController, EventNoticeCommentsController,
    EventPhotosController, VenueLookupsController,
  ],
  providers: [
    EventsService, EventsRepository, EventsCleanupService, EventAlertsService,
    EventChatService, EventChatGateway, EventChatRepository, EventChatReceiptsRepository,
    EventChatAttachmentRepository, EventChatAttachmentService, EventChatAttachmentStorage, EventChatViewOnceService,
    EventNoticesService, EventNoticesRepository,
    EventNoticeCommentsService, EventNoticeCommentsRepository,
    EventPhotosService, EventPhotosRepository, EventPhotoStorage,
    GeoapifyVenueService, GeoapifyLookupBudgetService,
  ],
})
export class EventsModule { }
