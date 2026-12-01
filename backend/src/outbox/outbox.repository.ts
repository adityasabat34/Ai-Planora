import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';

@Injectable()
export class OutboxRepository {
  constructor(private readonly prisma: PrismaService) {}

  findPending(take: number) {
    return this.prisma.outboxEvent.findMany({
      where: { publishedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take,
      select: { id: true, type: true },
    });
  }

  markPublished(id: string) {
    return this.prisma.outboxEvent.updateMany({
      where: { id, publishedAt: null },
      data: { publishedAt: new Date() },
    });
  }
}
