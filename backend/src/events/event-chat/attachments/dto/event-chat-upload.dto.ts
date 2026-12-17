import { IsBoolean, IsInt, IsJWT, IsString, Length, Matches, Min, ValidateIf } from 'class-validator';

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

export class CompleteEventChatUploadDto {
  @IsJWT()
  @Length(1, 4096)
  uploadToken: string;

  @IsString()
  @Matches(/^"[a-f0-9]{32}"$/i)
  etag: string;
}
