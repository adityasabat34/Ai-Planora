import { IsIn, IsInt, Max, Min } from 'class-validator';
import { InvitationStatus } from '../../generated/prisma/client.js';

const responseStatuses = [InvitationStatus.ACCEPTED, InvitationStatus.DECLINED] as const;

export type ScheduleResponseStatus = typeof responseStatuses[number];

export class ScheduleResponseDto {
  @IsIn(responseStatuses)
  status!: ScheduleResponseStatus;

  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  scheduleVersion!: number;
}
