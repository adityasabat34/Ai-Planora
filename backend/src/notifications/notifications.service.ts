import { Injectable } from '@nestjs/common';
import { paginateByCursor } from '../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../common/dto/cursor-pagination-query.dto.js';
import { PrismaService } from '../database/prisma.service.js';

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  listForRecipient(recipientId: string, query: CursorPaginationQueryDto) {
    return paginateByCursor(query, (take, cursor) => this.prisma.notification.findMany({
      where: { recipientId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      cursor: cursor ? { id: cursor } : undefined,
      take,
      select: { id: true, type: true, eventId: true, title: true, body: true, createdAt: true, readAt: true },
    }));
  }
}
