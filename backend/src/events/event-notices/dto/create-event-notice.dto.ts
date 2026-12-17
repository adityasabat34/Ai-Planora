import { Transform } from 'class-transformer';
import { IsString, Length, NotContains } from 'class-validator';

export class CreateEventNoticeDto {
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 120)
  @NotContains('\0', { message: 'title cannot contain null characters' })
  title!: string;

  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 5000)
  @NotContains('\0', { message: 'body cannot contain null characters' })
  body!: string;
}
