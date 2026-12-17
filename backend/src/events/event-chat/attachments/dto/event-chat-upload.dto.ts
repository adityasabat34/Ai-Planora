import { IsBoolean, IsInt, IsString, Length, Min, ValidateIf } from 'class-validator';

export class CreateEventChatUploadDto {
  @IsString()
  @Length(1, 255)
  fileName: string;

  @IsString()
  @Length(1, 100)
  contentType: string;

  @IsInt()
  @Min(1)
  sizeBytes: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  viewOnce?: boolean;
}
