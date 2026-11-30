import { ConflictException, HttpStatus } from '@nestjs/common';
import type { EventSchedule } from './events.types.js';

export function formatEventSchedule({ startTime, endTime, scheduleVersion }: EventSchedule) {
  return { startTime, endTime, scheduleVersion, timeZone: 'UTC' };
}

export function eventScheduleChanged(schedule: EventSchedule) {
  return new ConflictException({
    statusCode: HttpStatus.CONFLICT,
    error: 'Conflict',
    code: 'EVENT_SCHEDULE_CHANGED',
    message: 'Event schedule changed. Review the new schedule before replying',
    event: formatEventSchedule(schedule),
  });
}
