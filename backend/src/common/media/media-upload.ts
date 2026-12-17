import { FileTypeValidator, UnsupportedMediaTypeException } from '@nestjs/common';

export const MAX_IMAGE_UPLOAD_BYTES = 3_000_000;
export const IMAGE_UPLOAD_EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
export type MediaUploadMetadata = { fileName: string; contentType: string; sizeBytes: number };

const fileTypeDetector = new FileTypeValidator({ fileType: /./, overrideMimeType: true });

export async function validateUploadedType(bytes: Buffer, contentType: string) {
  const file = { buffer: bytes, size: bytes.length, mimetype: contentType };
  if (!(await fileTypeDetector.isValid(file)) || file.mimetype !== contentType) {
    throw new UnsupportedMediaTypeException('File type does not match the upload request');
  }
}

export function safeUploadFileName(fileName: string, extension: string, fallback: string) {
  const baseName = fileName.replaceAll('\\', '/').split('/').at(-1) ?? '';
  const stem = baseName.replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9 _.-]/g, '_')
    .slice(0, 180).replace(/^[. ]+|[. ]+$/g, '');
  return `${stem || fallback}.${extension}`;
}
