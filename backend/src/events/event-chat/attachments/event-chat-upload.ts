import { PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import {
  IMAGE_UPLOAD_EXTENSIONS, MAX_IMAGE_UPLOAD_BYTES, type MediaUploadMetadata, safeUploadFileName,
} from '../../../common/media/media-upload.js';

export const MAX_CHAT_IMAGE_BYTES = MAX_IMAGE_UPLOAD_BYTES;
export const MAX_CHAT_ATTACHMENT_BYTES = 10_000_000;

const attachmentExtensions = new Map([
  ...Object.entries(IMAGE_UPLOAD_EXTENSIONS),
  ['video/mp4', 'mp4'],
  ['video/webm', 'webm'],
  ['application/pdf', 'pdf'],
]);

export function chatUploadMetadata({ fileName, contentType, sizeBytes }: MediaUploadMetadata, { imagesOnly = false } = {}) {
  const extension = attachmentExtensions.get(contentType);
  const isImage = contentType.startsWith('image/');
  if (!extension || (imagesOnly && !isImage)) {
    throw new UnsupportedMediaTypeException(imagesOnly
      ? 'Upload a JPEG, PNG, or WebP image'
      : 'Upload a JPEG, PNG, WebP, MP4, WebM, or PDF file');
  }
  if (isImage && sizeBytes > MAX_CHAT_IMAGE_BYTES) throw new PayloadTooLargeException('Images must be 3 MB or smaller');
  if (sizeBytes > MAX_CHAT_ATTACHMENT_BYTES) throw new PayloadTooLargeException('Attachments must be 10 MB or smaller');
  return { fileName: safeUploadFileName(fileName, extension, isImage ? 'photo' : 'attachment'), contentType, sizeBytes };
}
