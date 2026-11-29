import { IsIn } from 'class-validator';
import { InvitationStatus } from '../../generated/prisma/client.js';

const responseStatuses = [InvitationStatus.ACCEPTED, InvitationStatus.DECLINED] as const;

export type InvitationResponseStatus = typeof responseStatuses[number];

export class RespondToInvitationDto {
  @IsIn(responseStatuses)
  status!: InvitationResponseStatus;
}
