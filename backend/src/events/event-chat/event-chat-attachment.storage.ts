import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Disk } from '@nestjs/storage';
import { MAX_CHAT_ATTACHMENT_BYTES } from './event-chat-upload.js';

const CHAT_ATTACHMENT_LINK_LIFETIME = '60s';
export const CHAT_ATTACHMENT_PREFIX = 'event-chat/';

@Injectable()
export class EventChatAttachmentStorage {
  private readonly logger = new Logger(EventChatAttachmentStorage.name);
  private readonly disk?: S3Disk;

  constructor(config: ConfigService) {
    const endpoint = config.get<string>('R2_ENDPOINT')?.trim();
    const bucket = config.get<string>('R2_BUCKET')?.trim();
    const accessKeyId = config.get<string>('R2_ACCESS_KEY_ID')?.trim();
    const secretAccessKey = config.get<string>('R2_SECRET_ACCESS_KEY')?.trim();
    if (!endpoint && !bucket && !accessKeyId && !secretAccessKey) return;
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      throw new Error('Set R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY together');
    }
    const url = URL.parse(endpoint);
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      throw new Error('R2_ENDPOINT must be an HTTPS origin');
    }
    this.disk = new S3Disk({
      endpoint: url,
      bucket,
      region: 'auto',
      credentials: { accessKeyId, secretAccessKey },
      // Every attachment fits in a single R2 PUT.
      multipart: { partSize: MAX_CHAT_ATTACHMENT_BYTES },
      timeout: '10s',
    });
  }

  get configured() {
    return this.disk !== undefined;
  }

  async put(objectKey: string, bytes: Buffer, { contentType, fileName }: { contentType: string; fileName: string }) {
    const disk = this.requireDisk();
    try {
      await disk.put(objectKey, bytes, {
        contentType,
        contentDisposition: `attachment; filename="${fileName}"`,
        cacheControl: 'private, no-store',
      });
    } catch {
      this.logger.warn('R2 upload failed');
      throw new ServiceUnavailableException('Chat attachment storage is unavailable');
    }
  }

  async signReadUrl(objectKey: string, disposition?: 'inline') {
    const disk = this.requireDisk();
    try {
      return await disk.signedUrl(objectKey, { expiresIn: CHAT_ATTACHMENT_LINK_LIFETIME, disposition });
    } catch {
      this.logger.warn('R2 attachment link signing failed');
      throw new ServiceUnavailableException('Chat attachment storage is unavailable');
    }
  }

  async read(objectKey: string) {
    const disk = this.requireDisk();
    try {
      return await disk.getBuffer(objectKey);
    } catch {
      this.logger.warn('R2 photo read failed');
      throw new ServiceUnavailableException('Chat attachment storage is unavailable');
    }
  }

  list(cursor?: string) {
    return this.requireDisk().list({ prefix: CHAT_ATTACHMENT_PREFIX, limit: 1000, cursor });
  }

  delete(keys: string | string[]) {
    return this.requireDisk().delete(keys);
  }

  private requireDisk() {
    if (!this.disk) throw new ServiceUnavailableException('Chat attachment storage is unavailable');
    return this.disk;
  }
}
