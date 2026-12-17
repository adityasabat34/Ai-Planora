import { Injectable, NotFoundException } from '@nestjs/common';
import { paginateByCursor } from '../../../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../../../common/dto/cursor-pagination-query.dto.js';
import { EventNoticeCommentsRepository } from './event-notice-comments.repository.js';

@Injectable()
export class EventNoticeCommentsService {
  constructor(private readonly commentsRepository: EventNoticeCommentsRepository) {}

  async create(eventId: string, noticeId: string, authorId: string, body: string) {
    const comment = await this.commentsRepository.create(eventId, noticeId, authorId, body);
    if (!comment) throw new NotFoundException('Notice not found');
    return comment;
  }

  list(eventId: string, noticeId: string, viewerId: string, query: CursorPaginationQueryDto) {
    return paginateByCursor(query, async (take, cursor) => {
      const comments = await this.commentsRepository.findPageForViewer(eventId, noticeId, viewerId, take, cursor);
      if (!comments) throw new NotFoundException('Notice not found');
      return comments;
    });
  }
}
