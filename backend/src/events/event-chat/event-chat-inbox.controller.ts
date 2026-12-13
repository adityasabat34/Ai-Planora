import { Controller, Get, Header, Query, UseGuards, ValidationPipe } from '@nestjs/common';
import { AccessTokenGuard } from '../../auth/access-token.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { CursorPaginationQueryDto } from '../../common/dto/cursor-pagination-query.dto.js';
import { UsernameRequiredGuard } from '../../users/username-required.guard.js';
import { EventChatService } from './event-chat.service.js';

@Controller('event-chats')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class EventChatInboxController {
  constructor(private readonly chat: EventChatService) {}

  /** Lists the caller's unread counts by event, 20 events by default and at most 100 per page. */
  @Get('unread-counts')
  @Header('Cache-Control', 'no-store')
  listUnreadCounts(
    @CurrentUser('id') recipientId: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    query: CursorPaginationQueryDto,
  ) {
    return this.chat.listUnreadCounts(recipientId, query);
  }
}
