import { Transform } from 'class-transformer';
import { IsString, Length, NotContains } from 'class-validator';

export class CreateEventNoticeCommentDto {
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 2000)
  @NotContains('\0', { message: 'body cannot contain null characters' })
  body!: string;
}
