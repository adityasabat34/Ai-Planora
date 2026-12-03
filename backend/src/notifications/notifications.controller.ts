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

  /** Lists the caller's notifications newest first, 20 by default and at most 100 per page. */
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
