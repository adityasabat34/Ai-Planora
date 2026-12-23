import { Transform, Type } from 'class-transformer';
import { IsLatitude, IsLongitude, IsNumber, IsObject, IsOptional, IsString, Length, MaxLength, NotContains, ValidateNested } from 'class-validator';

export class EventVenuePinDto {
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsLatitude()
  latitude!: number;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsLongitude()
  longitude!: number;
}

export class EventVenueDto {
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 500)
  @NotContains('\0')
  address!: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @MaxLength(200)
  @NotContains('\0')
  name?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @MaxLength(1000)
  @NotContains('\0')
  addressNotes?: string | null;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => EventVenuePinDto)
  pin?: EventVenuePinDto | null;
}
