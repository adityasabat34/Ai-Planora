import {
  Controller, Header, HttpCode, HttpStatus, Param, ParseFilePipe, ParseUUIDPipe, Post, Put, Res, StreamableFile,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AccessTokenGuard } from '../../auth/access-token.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { UsernameRequiredGuard } from '../../users/username-required.guard.js';
import { EventChatAttachmentService } from './event-chat-attachment.service.js';
import { MAX_CHAT_IMAGE_BYTES, type ChatUploadFile } from './event-chat-upload.js';
import { EventChatViewOnceService } from './event-chat-view-once.service.js';

@Controller('events/:eventId/messages')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class EventChatViewOnceController {
  constructor(
    private readonly attachments: EventChatAttachmentService,
    private readonly viewOnce: EventChatViewOnceService,
  ) {}

  @Post('view-once-photos')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: MAX_CHAT_IMAGE_BYTES + 1, files: 1, fields: 0 } }))
  async upload(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser('id') senderId: string,
    @UploadedFile(new ParseFilePipe()) file: ChatUploadFile,
    @Res({ passthrough: true }) response: Response,
  ) {
    const message = await this.attachments.upload(eventId, senderId, file, { viewOnce: true });
    response.location(`/events/${message.eventId}/messages/${message.id}`);
    return message;
  }

  @Post(':messageId/attachments/:attachmentId/openings')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async open(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @CurrentUser('id') recipientId: string,
  ) {
    const { bytes, contentType } = await this.viewOnce.open({ eventId, messageId, attachmentId, recipientId });
    return new StreamableFile(bytes, { type: contentType, disposition: 'inline' });
  }

  @Put(':messageId/attachments/:attachmentId/seen')
  @Header('Cache-Control', 'no-store')
  markSeen(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @CurrentUser('id') recipientId: string,
  ) {
    return this.viewOnce.markSeen({ eventId, messageId, attachmentId, recipientId });
  }
}
