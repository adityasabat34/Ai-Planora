import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Res, UseGuards, ValidationPipe } from '@nestjs/common';
import type { Response } from 'express';
import { AccessTokenGuard } from '../auth/access-token.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { CursorPaginationQueryDto } from '../common/dto/cursor-pagination-query.dto.js';
import { UsernameRequiredGuard } from '../users/username-required.guard.js';
import { CreateReminderDto } from './dto/create-reminder.dto.js';
import { UpdateReminderDto } from './dto/update-reminder.dto.js';
import { RemindersService } from './reminders.service.js';

@Controller('reminders')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  async create(
    @CurrentUser('id') userId: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) body: CreateReminderDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const reminder = await this.reminders.create(userId, body);
    response.location(`/reminders/${reminder.id}`);
    return reminder;
  }

  /** Lists the caller's reminders by due time. The default page has 20 and the maximum is 100. */
  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @CurrentUser('id') userId: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) query: CursorPaginationQueryDto,
  ) {
    return this.reminders.list(userId, query);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  update(
    @CurrentUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) body: UpdateReminderDto,
  ) {
    return this.reminders.update(userId, id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  remove(@CurrentUser('id') userId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.reminders.remove(userId, id);
  }
}
