import {
  Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query, Res, UseGuards, ValidationPipe,
} from '@nestjs/common';
import type { Response } from 'express';
import { AccessTokenGuard } from '../../auth/access-token.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { CursorPaginationQueryDto } from '../../common/dto/cursor-pagination-query.dto.js';
import { UsernameRequiredGuard } from '../../users/username-required.guard.js';
import { CreateEventChatMessageDto } from './dto/create-event-chat-message.dto.js';
import { EventChatService } from './event-chat.service.js';

@Controller('events/:eventId/messages')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class EventChatController {
  constructor(private readonly chat: EventChatService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  async create(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser('id') senderId: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    body: CreateEventChatMessageDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const message = await this.chat.create(eventId, senderId, body.text);
    response.location(`/events/${message.eventId}/messages/${message.id}`);
    return message;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser('id') viewerId: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    query: CursorPaginationQueryDto,
  ) {
    return this.chat.list(eventId, viewerId, query);
  }

  @Get(':messageId')
  @Header('Cache-Control', 'no-store')
  findOne(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser('id') viewerId: string,
  ) {
    return this.chat.findOne(eventId, messageId, viewerId);
  }

  @Get(':messageId/receipts')
  @Header('Cache-Control', 'no-store')
  listReceipts(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @CurrentUser('id') senderId: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    query: CursorPaginationQueryDto,
  ) {
    return this.chat.listReceipts(eventId, messageId, senderId, query);
  }
}
