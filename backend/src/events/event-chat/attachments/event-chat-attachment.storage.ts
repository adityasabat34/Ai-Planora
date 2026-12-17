import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrivateR2MediaStorage } from '../../../common/media/private-r2-media.storage.js';

export const CHAT_ATTACHMENT_PREFIX = 'event-chat/';

@Injectable()
export class EventChatAttachmentStorage extends PrivateR2MediaStorage {
  constructor(config: ConfigService) {
    super(config, CHAT_ATTACHMENT_PREFIX, 'Chat attachment storage is unavailable');
  }
}
