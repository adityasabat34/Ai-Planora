import { Transform } from 'class-transformer';
import { IsISO8601, IsNotEmpty, IsString, Matches, ValidateIf } from 'class-validator';
import { TIMESTAMP_WITH_OFFSET } from '../../common/iso-timestamp.js';

export class UpdateReminderDto {
  @ValidateIf((_, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @IsNotEmpty()
  message?: string;

  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(TIMESTAMP_WITH_OFFSET, { message: 'dueAt must include a time and Z or a UTC offset' })
  dueAt?: string;
}
