import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateEventPhotoUploadDto } from '../src/events/event-photos/dto/create-event-photo-upload.dto.js';

describe('CreateEventPhotoUploadDto', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const valid = { fileName: 'venue.jpg', contentType: 'image/jpeg', sizeBytes: 3_000_000 };
  const validate = (body: unknown) => pipe.transform(body, { type: 'body', metatype: CreateEventPhotoUploadDto });

  it.each(['image/jpeg', 'image/png', 'image/webp'])('accepts a %s photo at the 3 MB limit', async contentType => {
    const input = { ...valid, contentType };
    await expect(validate(input)).resolves.toEqual(input);
  });

  it.each([
    { reason: 'a photo over 3 MB', input: { ...valid, sizeBytes: 3_000_001 } },
    { reason: 'a zero-byte file', input: { ...valid, sizeBytes: 0 } },
    { reason: 'a non-integer size', input: { ...valid, sizeBytes: 10.5 } },
    { reason: 'a PDF', input: { ...valid, contentType: 'application/pdf' } },
    { reason: 'an omitted file name', input: { contentType: valid.contentType, sizeBytes: valid.sizeBytes } },
    { reason: 'a client-supplied object key', input: { ...valid, objectKey: 'some-key' } },
  ])('rejects $reason', async ({ input }) => {
    await expect(validate(input)).rejects.toBeInstanceOf(BadRequestException);
  });
});
