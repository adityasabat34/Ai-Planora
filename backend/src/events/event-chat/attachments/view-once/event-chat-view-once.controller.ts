import {
  Controller, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, StreamableFile, UseGuards,
} from '@nestjs/common';
import { AccessTokenGuard } from '../../../../auth/access-token.guard.js';
import { CurrentUser } from '../../../../common/decorators/current-user.decorator.js';
import { UsernameRequiredGuard } from '../../../../users/username-required.guard.js';
import { EventChatViewOnceService } from './event-chat-view-once.service.js';

@Controller('events/:eventId/messages')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class EventChatViewOnceController {
  constructor(private readonly viewOnce: EventChatViewOnceService) {}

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
