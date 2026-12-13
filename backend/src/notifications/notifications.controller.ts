import { Controller, Get, Header, Query, UseGuards, ValidationPipe } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { CursorPaginationQueryDto } from '../common/dto/cursor-pagination-query.dto.js';
import { UsernameRequiredGuard } from '../users/username-required.guard.js';
import { NotificationsService } from './notifications.service.js';

@Controller('notifications')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  /** Lists saved notifications and one entry per unread chat, newest first. Pages default to 20 and allow up to 100. */
  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @CurrentUser('id') recipientId: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    query: CursorPaginationQueryDto,
  ) {
    return this.notificationsService.listForRecipient(recipientId, query);
  }
}
