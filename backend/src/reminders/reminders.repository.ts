import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { NotificationEventType, Prisma, type Reminder } from '../generated/prisma/client.js';

@Injectable()
export class RemindersRepository {
  constructor(private readonly prisma: PrismaService) {}

  withUtcTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    // The PostgreSQL adapter reads and binds timestamp wall times as UTC.
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
      return work(tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async lockReminder(tx: Prisma.TransactionClient, id: string, userId?: string) {
    const ownership = userId === undefined ? Prisma.empty : Prisma.sql`AND "userId" = ${userId}::uuid`;
    // Prisma cannot lock a row on read. Serialize changes and delivery until the transaction commits.
    const [reminder] = await tx.$queryRaw<Reminder[]>`
      SELECT "id", "userId", "message", "dueAt", "revision", "deliveredAt" FROM "Reminder"
      WHERE "id" = ${id}::uuid ${ownership} FOR NO KEY UPDATE`;
    return reminder;
  }

  recordDeliveryRequest(tx: Prisma.TransactionClient, reminderId: string, revision: number) {
    return tx.outboxEvent.create({
      data: { type: NotificationEventType.REMINDER_DUE, payload: { reminderId, revision } },
      select: { id: true },
    });
  }
}
