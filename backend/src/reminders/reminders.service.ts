import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { paginateByCursor } from '../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../common/dto/cursor-pagination-query.dto.js';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateReminderDto } from './dto/create-reminder.dto.js';
import type { UpdateReminderDto } from './dto/update-reminder.dto.js';
import { RemindersRepository } from './reminders.repository.js';

const reminderSelect = { id: true, message: true, dueAt: true, deliveredAt: true } as const;

function requireFutureTime(dueAt: Date) {
  if (!Number.isFinite(dueAt.getTime()) || dueAt.getTime() <= Date.now()) {
    throw new ConflictException('Choose a reminder time in the future');
  }
}

@Injectable()
export class RemindersService {
  constructor(private readonly prisma: PrismaService, private readonly reminders: RemindersRepository) {}

  create(userId: string, input: CreateReminderDto) {
    const dueAt = new Date(input.dueAt);
    return this.reminders.withUtcTransaction(async tx => {
      requireFutureTime(dueAt);
      const { revision, ...reminder } = await tx.reminder.create({
        data: { userId, message: input.message, dueAt }, select: { ...reminderSelect, revision: true },
      });
      await this.reminders.recordDeliveryRequest(tx, reminder.id, revision);
      return reminder;
    });
  }

  list(userId: string, query: CursorPaginationQueryDto) {
    return this.reminders.withUtcTransaction(tx => paginateByCursor(query, (take, cursor) => tx.reminder.findMany({
      where: { userId }, orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
      cursor: cursor ? { id: cursor } : undefined, take, select: reminderSelect,
    })));
  }

  update(userId: string, id: string, { message, dueAt }: UpdateReminderDto) {
    if (message === undefined && dueAt === undefined) throw new BadRequestException('Provide a reminder field to update');
    const requestedDueAt = dueAt === undefined ? undefined : new Date(dueAt);

    return this.reminders.withUtcTransaction(async tx => {
      const existing = await this.reminders.lockReminder(tx, id, userId);
      if (!existing) throw new NotFoundException('Reminder not found');

      const newDueAt = requestedDueAt?.getTime() === existing.dueAt.getTime() ? undefined : requestedDueAt;
      if (newDueAt) requireFutureTime(newDueAt);

      const { revision, ...reminder } = await tx.reminder.update({
        where: { id, userId },
        data: { message, ...(newDueAt && { dueAt: newDueAt, deliveredAt: null, revision: { increment: 1 } }) },
        select: { ...reminderSelect, revision: true },
      });
      if (newDueAt) await this.reminders.recordDeliveryRequest(tx, id, revision);
      return reminder;
    });
  }

  async remove(userId: string, id: string) {
    const result = await this.prisma.reminder.deleteMany({ where: { id, userId } });
    if (result.count === 0) throw new NotFoundException('Reminder not found');
  }
}
