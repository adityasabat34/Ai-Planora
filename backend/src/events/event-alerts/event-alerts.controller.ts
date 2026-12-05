import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Put, UseGuards, ValidationPipe } from '@nestjs/common';
import { AccessTokenGuard } from '../../auth/access-token.guard.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { UsernameRequiredGuard } from '../../users/username-required.guard.js';
import { SetEventAlertDto } from './dto/set-event-alert.dto.js';
import { EventAlertsService } from './event-alerts.service.js';

@Controller('events/:eventId/alerts/me')
@UseGuards(AccessTokenGuard, UsernameRequiredGuard)
export class EventAlertsController {
  constructor(private readonly alerts: EventAlertsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(@Param('eventId', ParseUUIDPipe) eventId: string, @CurrentUser('id') userId: string) {
    return this.alerts.get(eventId, userId);
  }

  @Put()
  @Header('Cache-Control', 'no-store')
  set(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser('id') userId: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) body: SetEventAlertDto,
  ) {
    return this.alerts.set(eventId, userId, body.offsetMinutes);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  remove(@Param('eventId', ParseUUIDPipe) eventId: string, @CurrentUser('id') userId: string) {
    return this.alerts.remove(eventId, userId);
  }
}
