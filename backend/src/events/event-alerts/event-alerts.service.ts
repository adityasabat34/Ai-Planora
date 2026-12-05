import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { NotificationEventType, Prisma } from '../../generated/prisma/client.js';
import { visibleEventWhere } from '../event-access.js';
import { eventAlertDueTime, hasEventAlertAccess, lockAlertEvent } from './event-alert-schedule.js';

@Injectable()
export class EventAlertsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(eventId: string, userId: string) {
    const event = await this.prisma.event.findUnique({
      where: { id: eventId, ...visibleEventWhere(userId) },
      select: { alerts: { where: { userId }, select: { offsetMinutes: true } } },
    });
    if (!event) throw new NotFoundException('Event not found');
    return { offsetMinutes: event.alerts[0]?.offsetMinutes ?? null };
  }

  set(eventId: string, userId: string, offsetMinutes: number) {
    // Keep the access check, setting change, and delivery intent on the same locked schedule.
    return this.prisma.$transaction(async tx => {
      const event = await lockAlertEvent(tx, eventId);
      if (!event || !(await hasEventAlertAccess(tx, event, userId))) throw new NotFoundException('Event not found');

      const where = { eventId_userId: { eventId, userId } };
      const existing = await tx.eventAlert.findUnique({ where, select: { offsetMinutes: true } });
      if (existing?.offsetMinutes === offsetMinutes) return { offsetMinutes };
      if (eventAlertDueTime(event.startTime, offsetMinutes) <= Date.now()) {
        throw new ConflictException('Choose an alert time in the future');
      }

      const alert = await tx.eventAlert.upsert({
        where,
        create: { eventId, userId, offsetMinutes },
        update: { offsetMinutes, revision: { increment: 1 }, lastDeliveredScheduleVersion: null },
        select: { id: true, revision: true },
      });
      await tx.outboxEvent.create({
        data: {
          type: NotificationEventType.EVENT_ALERT_DUE,
          payload: { eventId, scheduleVersion: event.scheduleVersion, alertId: alert.id, revision: alert.revision },
        },
        select: { id: true },
      });
      return { offsetMinutes };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  remove(eventId: string, userId: string) {
    // Serialize removal with delivery and membership changes so a removed alert cannot subsequently be sent.
    return this.prisma.$transaction(async tx => {
      const event = await lockAlertEvent(tx, eventId);
      if (!event || !(await hasEventAlertAccess(tx, event, userId))) throw new NotFoundException('Event not found');
      await tx.eventAlert.deleteMany({ where: { eventId, userId } });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
