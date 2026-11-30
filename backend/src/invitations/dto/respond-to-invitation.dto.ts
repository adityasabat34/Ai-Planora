import { IsIn, IsInt, Max, Min } from 'class-validator';
import { InvitationStatus } from '../../generated/prisma/client.js';

const responseStatuses = [InvitationStatus.ACCEPTED, InvitationStatus.DECLINED] as const;

export type InvitationResponseStatus = typeof responseStatuses[number];

export class RespondToInvitationDto {
  @IsIn(responseStatuses)
  status!: InvitationResponseStatus;

  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  scheduleVersion!: number;
}
