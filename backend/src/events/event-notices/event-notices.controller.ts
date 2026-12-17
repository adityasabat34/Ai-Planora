import {
  Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query, Res, UseGuards, ValidationPipe,
} from '@nestjs/common';
import type { Response } from 'express';
import { AccessTokenGuard } from '../../auth/access-token.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { CursorPaginationQueryDto } from '../../common/dto/cursor-pagination-query.dto.js';
import { UsernameRequiredGuard } from '../../users/username-required.guard.js';
import { CreateEventNoticeDto } from './dto/create-event-notice.dto.js';
import { EventNoticesService } from './event-notices.service.js';

@Controller('events/:eventId/notices')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class EventNoticesController {
  constructor(private readonly notices: EventNoticesService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  async create(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser('id') authorId: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    body: CreateEventNoticeDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const notice = await this.notices.create(eventId, authorId, body);
    response.location(`/events/${notice.eventId}/notices/${notice.id}`);
    return notice;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser('id') viewerId: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    query: CursorPaginationQueryDto,
  ) {
    return this.notices.list(eventId, viewerId, query);
  }

  @Get(':noticeId')
  @Header('Cache-Control', 'no-store')
  findOne(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('noticeId', ParseUUIDPipe) noticeId: string,
    @CurrentUser('id') viewerId: string,
  ) {
    return this.notices.findOne(eventId, noticeId, viewerId);
  }
}
