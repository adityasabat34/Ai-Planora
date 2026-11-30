import { BadRequestException, ConflictException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { paginateByCursor } from '../common/cursor-pagination.js';
import type { CursorPaginationQueryDto } from '../common/dto/cursor-pagination-query.dto.js';
import type { EventSchedule } from '../events/events.types.js';
import { InvitationStatus, type EventInvitation } from '../generated/prisma/client.js';
import type { RespondToInvitationDto } from './dto/respond-to-invitation.dto.js';
import { getPendingInvitationExpiry } from './invitation-expiry.js';
import { InvitationMailService } from './invitation-mail.service.js';
import { InvitationsRepository } from './invitations.repository.js';

function withCurrentStatus<T extends Pick<EventInvitation, 'status' | 'expiresAt'>>(invitation: T, nowMs = Date.now()) {
  if (invitation.status === InvitationStatus.PENDING && invitation.expiresAt.getTime() <= nowMs) {
    return { ...invitation, status: InvitationStatus.EXPIRED };
  }
  return invitation;
}

function invitationSchedule({ startTime, endTime, scheduleVersion }: EventSchedule) {
  return { startTime, endTime, scheduleVersion, timeZone: 'UTC' };
}

@Injectable()
export class InvitationsService {
  constructor(
    private readonly invitationsRepository: InvitationsRepository,
    private readonly invitationMail: InvitationMailService,
  ) {}

  async create(ownerId: string, eventId: string, email: string) {
    const { created, invitation, reservedUntil } = await this.invitationsRepository.withLockedEvent(ownerId, eventId, async (tx, event) => {
      if (!event) throw new NotFoundException('Event not found');
      if (email === event.ownerEmail) throw new BadRequestException('You already organize this event');

      // A repeated send returns the original invitation with its current status and deadline.
      const existing = await this.invitationsRepository.findByEventAndEmail(tx, eventId, email);
      let invitation = existing && withCurrentStatus(existing);
      if (!invitation) {
        // A new invite expires 24 hours from now or at the event start, whichever comes first.
        const inviteeUserId = await this.invitationsRepository.lockRecipientIdByEmail(tx, email);
        const now = new Date();
        const { expiresAt, status } = getPendingInvitationExpiry({
          issuedAt: now, startTime: event.startTime, previousExpiresAt: null, now,
        });
        if (status === InvitationStatus.EXPIRED) throw new ConflictException('The event has already started');
        invitation = await this.invitationsRepository.insert(tx, { eventId, inviteeEmail: email, inviteeUserId, createdAt: now, expiresAt });
      }
      const reservedUntil = invitation.status === InvitationStatus.PENDING
        ? await this.invitationsRepository.reserveEmailAttempt(tx, invitation.id) : undefined;
      return { created: !existing, invitation, reservedUntil };
    });
    if (reservedUntil) await this.invitationMail.deliver(invitation.id, email, reservedUntil);
    return { created, invitation };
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
      event: { title: event.title, ...invitationSchedule(event) },
    };
  }

  respond(recipientId: string, invitationId: string, { status, scheduleVersion }: RespondToInvitationDto) {
    return this.invitationsRepository.withLockedInvitationForRecipient(recipientId, invitationId, async (tx, invitation) => {
      if (!invitation) throw new NotFoundException('Invitation not found');
      if (invitation.event.scheduleVersion !== scheduleVersion) {
        throw new ConflictException({
          statusCode: HttpStatus.CONFLICT,
          error: 'Conflict',
          code: 'EVENT_SCHEDULE_CHANGED',
          message: 'Event schedule changed. Review the new schedule before replying',
          event: invitationSchedule(invitation.event),
        });
      }
      if (invitation.status === status) return { id: invitation.id, status, respondedAt: invitation.respondedAt };

      const now = new Date();
      const current = withCurrentStatus(invitation, now.getTime());
      if (current.status === InvitationStatus.EXPIRED) throw new ConflictException('Invitation has expired');
      if (current.status !== InvitationStatus.PENDING) throw new ConflictException('Invitation already has a response');

      const response = await this.invitationsRepository.recordResponse(tx, invitation.id, status, now);
      if (status === InvitationStatus.ACCEPTED) {
        await this.invitationsRepository.addMember(tx, invitation.eventId, recipientId, now);
      }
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
