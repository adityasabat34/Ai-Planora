import { Injectable, NotFoundException } from '@nestjs/common';
import { paginateByCursor } from '../../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../../common/dto/cursor-pagination-query.dto.js';
import type { CreateEventNoticeDto } from './dto/create-event-notice.dto.js';
import { EventNoticesRepository } from './event-notices.repository.js';

@Injectable()
export class EventNoticesService {
  constructor(private readonly noticesRepository: EventNoticesRepository) {}

  async create(eventId: string, authorId: string, { title, body }: CreateEventNoticeDto) {
    const notice = await this.noticesRepository.createOwned(eventId, authorId, { title, body });
    if (!notice) throw new NotFoundException('Event not found');
    return notice;
  }

  list(eventId: string, viewerId: string, query: CursorPaginationQueryDto) {
    return paginateByCursor(query, async (take, cursor) => {
      const notices = await this.noticesRepository.findPageForViewer(eventId, viewerId, take, cursor);
      if (!notices) throw new NotFoundException('Event not found');
      return notices;
    });
  }

  async findOne(eventId: string, noticeId: string, viewerId: string) {
    const notice = await this.noticesRepository.findByIdForViewer(eventId, noticeId, viewerId);
    if (!notice) throw new NotFoundException('Notice not found');
    return notice;
  }
}
