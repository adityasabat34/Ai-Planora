import { IsJWT, IsString, Length, Matches } from 'class-validator';

export class CompleteMediaUploadDto {
  @IsJWT()
  @Length(1, 4096)
  uploadToken!: string;

  @IsString()
  @Matches(/^"[a-f0-9]{32}"$/i)
  etag!: string;
}
