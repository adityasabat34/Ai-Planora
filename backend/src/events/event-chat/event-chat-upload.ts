import { FileTypeValidator, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';

export const MAX_CHAT_IMAGE_BYTES = 3_000_000;
export const MAX_CHAT_ATTACHMENT_BYTES = 10_000_000;

export type ChatUploadFile = { buffer: Buffer; size: number; mimetype: string; originalname: string };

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

export async function validateChatUpload(file: ChatUploadFile, { imagesOnly = false } = {}) {
  const sizeBytes = file.buffer.length;
  const uploadLimit = imagesOnly ? MAX_CHAT_IMAGE_BYTES : MAX_CHAT_ATTACHMENT_BYTES;
  if (sizeBytes > uploadLimit) {
    throw new PayloadTooLargeException(imagesOnly ? 'Images must be 3 MB or smaller' : 'Attachments must be 10 MB or smaller');
  }
  const extension = await fileTypeDetector.isValid(file) ? attachmentExtensions.get(file.mimetype) : undefined;
  const isImage = file.mimetype.startsWith('image/');
  if (!extension || (imagesOnly && !isImage)) {
    throw new UnsupportedMediaTypeException(imagesOnly
      ? 'Upload a JPEG, PNG, or WebP image'
      : 'Upload a JPEG, PNG, WebP, MP4, WebM, or PDF file');
  }
  if (isImage && sizeBytes > MAX_CHAT_IMAGE_BYTES) throw new PayloadTooLargeException('Images must be 3 MB or smaller');
  const baseName = file.originalname.replaceAll('\\', '/').split('/').at(-1) ?? '';
  const stem = baseName.replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9 _.-]/g, '_')
    .slice(0, 180).replace(/^[. ]+|[. ]+$/g, '');
  return { fileName: `${stem || (isImage ? 'photo' : 'attachment')}.${extension}`, contentType: file.mimetype, sizeBytes };
}
