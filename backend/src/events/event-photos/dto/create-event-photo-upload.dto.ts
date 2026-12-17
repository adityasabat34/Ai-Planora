import { IsIn, IsInt, IsString, Length, Max, Min } from 'class-validator';
import { IMAGE_UPLOAD_EXTENSIONS, MAX_IMAGE_UPLOAD_BYTES } from '../../../common/media/media-upload.js';

export class CreateEventPhotoUploadDto {
  @IsString()
  @Length(1, 255)
  fileName!: string;

  @IsIn(Object.keys(IMAGE_UPLOAD_EXTENSIONS))
  contentType!: keyof typeof IMAGE_UPLOAD_EXTENSIONS;

  @IsInt()
  @Min(1)
  @Max(MAX_IMAGE_UPLOAD_BYTES)
  sizeBytes!: number;
}
