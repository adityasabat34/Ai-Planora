import {
  Controller, Get, Header, Param, ParseFilePipe, ParseUUIDPipe, Post, Redirect, Res,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AccessTokenGuard } from '../../auth/access-token.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { UsernameRequiredGuard } from '../../users/username-required.guard.js';
import { EventChatAttachmentService } from './event-chat-attachment.service.js';
import { MAX_CHAT_ATTACHMENT_BYTES, MAX_CHAT_IMAGE_BYTES, type ChatUploadFile } from './event-chat-upload.js';

@Controller('events/:eventId/messages')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class EventChatAttachmentController {
  constructor(private readonly attachments: EventChatAttachmentService) {}

  @Post('images')
  @Header('Cache-Control', 'no-store')
  // The multipart parser reports the limit when it is reached. Accept exactly 3 MB.
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_CHAT_IMAGE_BYTES + 1, files: 1, fields: 0 } }))
  async uploadImage(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser('id') senderId: string,
    @UploadedFile(new ParseFilePipe()) file: ChatUploadFile,
    @Res({ passthrough: true }) response: Response,
  ) {
    const message = await this.attachments.upload(eventId, senderId, file, { imagesOnly: true });
    response.location(`/events/${message.eventId}/messages/${message.id}`);
    return message;
  }

  @Post('attachments')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_CHAT_ATTACHMENT_BYTES + 1, files: 1, fields: 0 } }))
  async upload(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser('id') senderId: string,
    @UploadedFile(new ParseFilePipe()) file: ChatUploadFile,
    @Res({ passthrough: true }) response: Response,
  ) {
    const message = await this.attachments.upload(eventId, senderId, file);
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
