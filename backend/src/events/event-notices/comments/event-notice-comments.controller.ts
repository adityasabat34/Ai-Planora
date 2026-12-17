import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query, UseGuards, ValidationPipe } from '@nestjs/common';
import { AccessTokenGuard } from '../../../auth/access-token.guard.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { CursorPaginationQueryDto } from '../../../common/dto/cursor-pagination-query.dto.js';
import { UsernameRequiredGuard } from '../../../users/username-required.guard.js';
import { CreateEventNoticeCommentDto } from './dto/create-event-notice-comment.dto.js';
import { EventNoticeCommentsService } from './event-notice-comments.service.js';

@Controller('events/:eventId/notices/:noticeId/comments')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class EventNoticeCommentsController {
  constructor(private readonly comments: EventNoticeCommentsService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  create(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('noticeId', ParseUUIDPipe) noticeId: string,
    @CurrentUser('id') authorId: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    input: CreateEventNoticeCommentDto,
  ) {
    return this.comments.create(eventId, noticeId, authorId, input.body);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('noticeId', ParseUUIDPipe) noticeId: string,
    @CurrentUser('id') viewerId: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    query: CursorPaginationQueryDto,
  ) {
    return this.comments.list(eventId, noticeId, viewerId, query);
  }
}
