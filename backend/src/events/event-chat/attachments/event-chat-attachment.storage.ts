import { ConflictException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Disk, StorageFileNotFoundError, StorageMultipartUploadError } from '@nestjs/storage';
import { buffer } from 'node:stream/consumers';
import type { ChatUploadMetadata } from './event-chat-upload.js';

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
      timeout: '10s',
    });
  }

  get configured() {
    return this.disk !== undefined;
  }

  async createDirectUpload(objectKey: string, { contentType, fileName, sizeBytes }: ChatUploadMetadata) {
    const disk = this.requireDisk();
    let uploadId: string | undefined;
    try {
      // Use one part. Closing the R2 upload session invalidates its write URL and keeps server-set metadata.
      ({ uploadId } = await disk.createMultipartUpload(objectKey, {
        contentType,
        contentDisposition: `attachment; filename="${fileName}"`,
        cacheControl: 'private, no-store',
      }));
      const upload = await disk.signedUploadPart(objectKey, uploadId, 1, {
        contentLength: sizeBytes,
        expiresIn: '5m',
      });
      return { ...upload, uploadId };
    } catch {
      if (uploadId) await disk.abortMultipartUpload(objectKey, uploadId).catch(() => undefined);
      this.logger.warn('R2 upload session creation failed');
      throw new ServiceUnavailableException('Chat attachment storage is unavailable');
    }
  }

  async completeDirectUpload(
    objectKey: string, uploadId: string, etag: string, expected: Pick<ChatUploadMetadata, 'contentType' | 'sizeBytes'>,
  ) {
    const disk = this.requireDisk();
    try {
      await disk.completeMultipartUpload(objectKey, uploadId, [{ partNumber: 1, etag }]);
    } catch (error) {
      if (!(error instanceof StorageMultipartUploadError)) {
        this.logger.warn('R2 upload completion failed');
        throw new ServiceUnavailableException('Chat attachment storage is unavailable');
      }
      // A retry can arrive after R2 completed the upload but before the message was saved.
      if (error.code !== 'NoSuchUpload') throw new ConflictException('The uploaded file is incomplete or has changed');
    }

    try {
      const file = await disk.get(objectKey, { signal: AbortSignal.timeout(10_000) });
      if (file.size !== expected.sizeBytes || file.contentType !== expected.contentType) {
        file.body.destroy();
        throw new ConflictException('The file does not match the upload request');
      }
      const bytes = await buffer(file.body);
      if (bytes.length !== expected.sizeBytes) throw new ConflictException('The file does not match the upload request');
      return bytes;
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      if (error instanceof StorageFileNotFoundError) throw new ConflictException('No completed upload was found');
      this.logger.warn('R2 uploaded file verification failed');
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
