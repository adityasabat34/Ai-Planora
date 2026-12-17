import {
  Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Redirect, Res, UseGuards, ValidationPipe,
} from '@nestjs/common';
import type { Response } from 'express';
import { AccessTokenGuard } from '../../../auth/access-token.guard.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { CompleteMediaUploadDto } from '../../../common/dto/complete-media-upload.dto.js';
import { UsernameRequiredGuard } from '../../../users/username-required.guard.js';
import { CreateEventChatUploadDto } from './dto/event-chat-upload.dto.js';
import { EventChatAttachmentService } from './event-chat-attachment.service.js';

@Controller('events/:eventId/messages')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class EventChatAttachmentController {
  constructor(private readonly attachments: EventChatAttachmentService) {}

  @Post('attachment-uploads')
  @Header('Cache-Control', 'no-store')
  async createUpload(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser('id') senderId: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) dto: CreateEventChatUploadDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const upload = await this.attachments.createUpload(eventId, senderId, dto);
    response.location(`/events/${eventId}/messages/attachment-uploads/${upload.id}`);
    return upload;
  }

  @Post('attachment-uploads/:attachmentId/completions')
  @Header('Cache-Control', 'no-store')
  async completeUpload(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @CurrentUser('id') senderId: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) dto: CompleteMediaUploadDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const message = await this.attachments.completeUpload(eventId, senderId, attachmentId, dto);
    response.location(`/events/${message.eventId}/messages/${message.id}`);
    return message;
  }

  @Get(':messageId/attachments/:attachmentId')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Redirect()
  async preview(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @CurrentUser('id') viewerId: string,
  ) {
    return { url: await this.attachments.getReadUrl(eventId, messageId, attachmentId, viewerId, 'inline') };
  }

  @Get(':messageId/attachments/:attachmentId/download')
  @Header('Cache-Control', 'no-store')
  @Redirect()
  async download(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @CurrentUser('id') viewerId: string,
  ) {
    return { url: await this.attachments.getReadUrl(eventId, messageId, attachmentId, viewerId) };
  }
}
