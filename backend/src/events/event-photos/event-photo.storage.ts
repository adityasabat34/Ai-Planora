import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrivateR2MediaStorage } from '../../common/media/private-r2-media.storage.js';

export const EVENT_PHOTO_PREFIX = 'event-photos/';

@Injectable()
export class EventPhotoStorage extends PrivateR2MediaStorage {
  constructor(config: ConfigService) {
    super(config, EVENT_PHOTO_PREFIX, 'Event photo storage is unavailable');
  }
}
