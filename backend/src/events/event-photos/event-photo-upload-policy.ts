import { ConflictException } from '@nestjs/common';

export const MAX_EVENT_PHOTOS = 5;

export function checkPhotoUploadWindow(endTime: Date, now: Date) {
  if (endTime <= now) throw new ConflictException('Photos can only be added before the event ends');
}

export function checkPhotoCapacity(photoCount: number) {
  if (photoCount >= MAX_EVENT_PHOTOS) throw new ConflictException(`An event can have up to ${MAX_EVENT_PHOTOS} photos`);
}
