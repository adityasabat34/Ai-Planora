import { FileTypeValidator, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';

export const MAX_CHAT_IMAGE_BYTES = 3_000_000;
export const MAX_CHAT_ATTACHMENT_BYTES = 10_000_000;

export type ChatUploadMetadata = { fileName: string; contentType: string; sizeBytes: number };

const attachmentExtensions = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['video/mp4', 'mp4'],
  ['video/webm', 'webm'],
  ['application/pdf', 'pdf'],
]);

// Detect the MIME type from the bytes. The extension map is the allowlist.
const fileTypeDetector = new FileTypeValidator({
  fileType: /./,
  overrideMimeType: true,
});

export async function validateChatUpload(bytes: Buffer, contentType: string) {
  const file = { buffer: bytes, size: bytes.length, mimetype: contentType };
  if (!(await fileTypeDetector.isValid(file)) || file.mimetype !== contentType) {
    throw new UnsupportedMediaTypeException('File type does not match the upload request');
  }
}

export function chatUploadMetadata({ fileName, contentType, sizeBytes }: ChatUploadMetadata, { imagesOnly = false } = {}) {
  const extension = attachmentExtensions.get(contentType);
  const isImage = contentType.startsWith('image/');
  if (!extension || (imagesOnly && !isImage)) {
    throw new UnsupportedMediaTypeException(imagesOnly
      ? 'Upload a JPEG, PNG, or WebP image'
      : 'Upload a JPEG, PNG, WebP, MP4, WebM, or PDF file');
  }
  if (isImage && sizeBytes > MAX_CHAT_IMAGE_BYTES) throw new PayloadTooLargeException('Images must be 3 MB or smaller');
  if (sizeBytes > MAX_CHAT_ATTACHMENT_BYTES) throw new PayloadTooLargeException('Attachments must be 10 MB or smaller');
  const baseName = fileName.replaceAll('\\', '/').split('/').at(-1) ?? '';
  const stem = baseName.replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9 _.-]/g, '_')
    .slice(0, 180).replace(/^[. ]+|[. ]+$/g, '');
  return { fileName: `${stem || (isImage ? 'photo' : 'attachment')}.${extension}`, contentType, sizeBytes };
}
