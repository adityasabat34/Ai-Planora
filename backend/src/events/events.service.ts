import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { paginateByCursor } from '../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../common/dto/cursor-pagination-query.dto.js';
import type { ScheduleResponseDto } from '../common/dto/schedule-response.dto.js';
import { InvitationStatus } from '../generated/prisma/client.js';
import type { CreateEventDto } from './dto/create-event.dto.js';
import { EventChatGateway } from './event-chat/event-chat.gateway.js';
import { eventScheduleChanged } from './event-schedule.js';
import { EventsRepository } from './events.repository.js';
import type { ListEventsQueryDto } from './dto/list-events-query.dto.js';
import type { UpdateEventDto } from './dto/update-event.dto.js';
import type { UpdateEventInput } from './events.types.js';
import { EVENT_TRASH_RETENTION_MS } from './events.constants.js';

@Injectable()
export class EventsService {
  constructor(
    private readonly eventsRepository: EventsRepository,
    private readonly chatGateway: EventChatGateway,
  ) { }

  async remove(ownerId: string, id: string) {
    const now = new Date();
    const result = await this.eventsRepository.softDelete(id, ownerId, now);
    if (result.count === 0) {
      const cutoff = new Date(now.getTime() - EVENT_TRASH_RETENTION_MS);
      const deleted = await this.eventsRepository.findRecoverableDeleted(id, ownerId, cutoff, now);
      if (!deleted) throw new NotFoundException('Event not found');
    }
    this.chatGateway.revokeAccess(id);
  }

  listTrash(ownerId: string, query: CursorPaginationQueryDto) {
    const now = new Date();
    const cutoff = new Date(now.getTime() - EVENT_TRASH_RETENTION_MS);
    if (query.limit === undefined && query.cursor === undefined) {
      return this.eventsRepository.findTrash(ownerId, cutoff, now);
    }
    return paginateByCursor(query, (take, cursor) =>
      this.eventsRepository.findTrash(ownerId, cutoff, now, take, cursor),
    );
  }

  async restore(ownerId: string, id: string) {
    const now = new Date();
    const event = await this.eventsRepository.restore(
      id, ownerId, new Date(now.getTime() - EVENT_TRASH_RETENTION_MS), now,
    );
    if (!event) throw new NotFoundException('Recoverable event not found');
    this.chatGateway.refreshUnreadCounts(event.id);
    return event;
  }

  async update(ownerId: string, id: string, input: UpdateEventDto) {
    if (!Object.values(input).some(value => value !== undefined)) {
      throw new BadRequestException('Provide at least one event field to update');
    }
    const existing = await this.findOwnedById(ownerId, id);
    const startTime = input.startTime === undefined ? existing.startTime : new Date(input.startTime);
    const endTime = input.endTime === undefined ? existing.endTime : new Date(input.endTime);
    if (!(startTime.getTime() < endTime.getTime())) {
      throw new BadRequestException('End time must be after start time');
    }

    const data: UpdateEventInput = {};
    if (input.title !== undefined) data.title = input.title;
    if (input.startTime !== undefined) data.startTime = startTime;
    if (input.endTime !== undefined) data.endTime = endTime;
    if (input.location !== undefined) data.location = input.location;
    if (input.meetingLink !== undefined) data.meetingLink = input.meetingLink;
    if (input.privateNote !== undefined) data.privateNote = input.privateNote;

    const includesSchedule = input.startTime !== undefined || input.endTime !== undefined;
    const updated = await this.eventsRepository.updateOwned(
      id, ownerId, data,
      includesSchedule ? {
        startTime: existing.startTime, endTime: existing.endTime, scheduleVersion: existing.scheduleVersion,
      } : undefined,
    );
    if (!updated) {
      await this.findOwnedById(ownerId, id);
      throw new ConflictException('Event schedule changed. Reload and retry');
    }
    if (updated.title !== existing.title) this.chatGateway.refreshUnreadCounts(updated.id);
    return updated;
  }

  list(viewerId: string, query: ListEventsQueryDto) {
    const from = new Date(query.from);
    const to = new Date(query.to);
    if (!(from.getTime() < to.getTime())) {
      throw new BadRequestException('to must be after from');
    }
    if (query.limit === undefined && query.cursor === undefined) {
      return this.eventsRepository.findOverlapping(viewerId, from, to);
    }
    return paginateByCursor(query, (take, cursor) =>
      this.eventsRepository.findOverlapping(viewerId, from, to, take, cursor),
    );
  }

  async findById(viewerId: string, id: string) {
    const event = await this.eventsRepository.findByIdForViewer(id, viewerId);
    if (!event) throw new NotFoundException('Event not found');
    return event;
  }

  async reconfirm(attendeeId: string, id: string, { status, scheduleVersion }: ScheduleResponseDto) {
    await this.eventsRepository.withLockedMemberSchedule(id, attendeeId, async (tx, schedule) => {
      if (!schedule) throw new NotFoundException('Event not found');
      if (schedule.scheduleVersion !== scheduleVersion) throw eventScheduleChanged(schedule);

      const accepted = status === InvitationStatus.ACCEPTED;
      if (schedule.confirmedScheduleVersion === scheduleVersion) {
        if (accepted) return;
        throw new ConflictException('No reconfirmation is pending');
      }

      const result = accepted
        ? await this.eventsRepository.confirmMembershipSchedule(tx, id, attendeeId, scheduleVersion)
        : await this.eventsRepository.removeMembership(tx, id, attendeeId);
      if (result.count === 0) throw new NotFoundException('Event not found');
    });
    if (status === InvitationStatus.DECLINED) this.chatGateway.revokeAccess(id, attendeeId);
  }

  private async findOwnedById(ownerId: string, id: string) {
    const event = await this.eventsRepository.findByIdAndOwner(id, ownerId);
    if (!event) {
      throw new NotFoundException('Event not found');
    }
    return event;
  }

  create(ownerId: string, input: CreateEventDto) {
    const startTime = new Date(input.startTime);
    const endTime = new Date(input.endTime);
    if (!(startTime.getTime() < endTime.getTime())) {
      throw new BadRequestException('End time must be after start time');
    }

    return this.eventsRepository.create({
      ownerId,
      title: input.title,
      startTime,
      endTime,
      location: input.location,
      meetingLink: input.meetingLink,
      privateNote: input.privateNote,
    });
  }
}
