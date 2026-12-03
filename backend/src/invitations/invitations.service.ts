import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { paginateByCursor } from '../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../common/dto/cursor-pagination-query.dto.js';
import type { ScheduleResponseDto } from '../common/dto/schedule-response.dto.js';
import { eventScheduleChanged, formatEventSchedule } from '../events/event-schedule.js';
import { InvitationStatus, type EventInvitation } from '../generated/prisma/client.js';
import { getPendingInvitationExpiry } from './invitation-expiry.js';
import { InvitationsRepository } from './invitations.repository.js';

function withCurrentStatus<T extends Pick<EventInvitation, 'status' | 'expiresAt'>>(invitation: T, nowMs = Date.now()) {
  if (invitation.status === InvitationStatus.PENDING && invitation.expiresAt.getTime() <= nowMs) {
    return { ...invitation, status: InvitationStatus.EXPIRED };
  }
  return invitation;
}

@Injectable()
export class InvitationsService {
  constructor(private readonly invitationsRepository: InvitationsRepository) {}

  create(ownerId: string, eventId: string, email: string) {
    return this.invitationsRepository.withLockedEvent(ownerId, eventId, async (tx, event) => {
      if (!event) throw new NotFoundException('Event not found');
      if (email === event.ownerEmail) throw new BadRequestException('You already organize this event');

      // A repeated send returns the original invitation with its current status and deadline.
      const existing = await this.invitationsRepository.findByEventAndEmail(tx, eventId, email);
      if (existing) {
        const { emailRetryAt, ...savedInvitation } = existing;
        const invitation = withCurrentStatus(savedInvitation);
        if (invitation.status === InvitationStatus.PENDING && emailRetryAt) {
          // A repeated POST also moves a pending legacy email into the outbox.
          await this.invitationsRepository.recordInvitationCreated(tx, invitation.id);
        }
        return { created: false, invitation };
      }

      const inviteeUserId = await this.invitationsRepository.lockRecipientIdByEmail(tx, email);
      const now = new Date();
      const { expiresAt, status } = getPendingInvitationExpiry({
        issuedAt: now, startTime: event.startTime, previousExpiresAt: null, now,
      });
      if (status === InvitationStatus.EXPIRED) throw new ConflictException('The event has already started');
      const invitation = await this.invitationsRepository.insert(tx, { eventId, inviteeEmail: email, inviteeUserId, createdAt: now, expiresAt });
      await this.invitationsRepository.recordInvitationCreated(tx, invitation.id);
      return { created: true, invitation };
    });
  }

  async findForOrganizer(ownerId: string, eventId: string, invitationId: string) {
    const invitation = await this.invitationsRepository.findForOrganizer(ownerId, eventId, invitationId);
    if (!invitation) throw new NotFoundException('Invitation not found');
    return withCurrentStatus(invitation);
  }

  async findPreviewForRecipient(recipientId: string, invitationId: string) {
    const invitation = await this.invitationsRepository.findPreviewForRecipient(recipientId, invitationId);
    if (!invitation) throw new NotFoundException('Invitation not found');

    const { id, status, event } = withCurrentStatus(invitation);
    return {
      id, status,
      organizer: event.owner,
      event: { title: event.title, ...formatEventSchedule(event) },
    };
  }

  respond(recipientId: string, invitationId: string, { status, scheduleVersion }: ScheduleResponseDto) {
    return this.invitationsRepository.withLockedInvitationForRecipient(recipientId, invitationId, async (tx, invitation) => {
      if (!invitation) throw new NotFoundException('Invitation not found');
      if (invitation.event.scheduleVersion !== scheduleVersion) throw eventScheduleChanged(invitation.event);
      if (invitation.status === status) return { id: invitation.id, status, respondedAt: invitation.respondedAt };

      const now = new Date();
      const current = withCurrentStatus(invitation, now.getTime());
      if (current.status === InvitationStatus.EXPIRED) throw new ConflictException('Invitation has expired');
      if (current.status !== InvitationStatus.PENDING) throw new ConflictException('Invitation already has a response');

      const response = await this.invitationsRepository.recordResponse(tx, invitation.id, status, now);
      if (status === InvitationStatus.ACCEPTED) {
        await this.invitationsRepository.addMember(tx, {
          eventId: invitation.eventId, userId: recipientId, joinedAt: now,
          confirmedScheduleVersion: invitation.event.scheduleVersion,
        });
      }
      await this.invitationsRepository.recordInvitationResponseEvent(tx, invitation.id);
      return response;
    });
  }

  async listForRecipient(recipientId: string, query: CursorPaginationQueryDto) {
    const { items, nextCursor } = await paginateByCursor(
      query,
      (take, cursor) => this.invitationsRepository.findForRecipient(recipientId, take, cursor),
      'Invalid inbox cursor',
    );
    const nowMs = Date.now();
    return { items: items.map(invitation => withCurrentStatus(invitation, nowMs)), nextCursor };
  }
}
