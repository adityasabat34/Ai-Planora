import {
  Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Redirect, Res, UseGuards, ValidationPipe,
} from '@nestjs/common';
import type { Response } from 'express';
import { AccessTokenGuard } from '../../auth/access-token.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { CompleteMediaUploadDto } from '../../common/dto/complete-media-upload.dto.js';
import { UsernameRequiredGuard } from '../../users/username-required.guard.js';
import { CreateEventPhotoUploadDto } from './dto/create-event-photo-upload.dto.js';
import { EventPhotosService } from './event-photos.service.js';

@Controller('events/:eventId')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class EventPhotosController {
  constructor(private readonly photos: EventPhotosService) {}

  @Post('photo-uploads')
  @Header('Cache-Control', 'no-store')
  createUpload(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser('id') ownerId: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    input: CreateEventPhotoUploadDto,
  ) {
    return this.photos.createUpload(eventId, ownerId, input);
  }

  @Post('photo-uploads/:photoId/completions')
  @Header('Cache-Control', 'no-store')
  async completeUpload(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('photoId', ParseUUIDPipe) photoId: string,
    @CurrentUser('id') ownerId: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
    input: CompleteMediaUploadDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const photo = await this.photos.completeUpload(eventId, photoId, ownerId, input);
    response.location(`/events/${photo.eventId}/photos/${photo.id}`);
    return photo;
  }

  @Get('photos')
  @Header('Cache-Control', 'no-store')
  list(@Param('eventId', ParseUUIDPipe) eventId: string, @CurrentUser('id') viewerId: string) {
    return this.photos.list(eventId, viewerId);
  }

  @Get('photos/:photoId')
  @Redirect(undefined, HttpStatus.FOUND)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async preview(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('photoId', ParseUUIDPipe) photoId: string,
    @CurrentUser('id') viewerId: string,
  ) {
    const url = await this.photos.preview(eventId, photoId, viewerId);
    return { url };
  }

  @Delete('photos/:photoId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  remove(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('photoId', ParseUUIDPipe) photoId: string,
    @CurrentUser('id') ownerId: string,
  ) {
    return this.photos.remove(eventId, photoId, ownerId);
  }
}
