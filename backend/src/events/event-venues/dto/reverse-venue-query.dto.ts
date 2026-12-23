import { Transform } from 'class-transformer';
import { IsLatitude, IsLongitude, IsNumber } from 'class-validator';

function queryCoordinate(value: unknown) {
  return typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
    ? Number(value)
    : value;
}

export class ReverseVenueQueryDto {
  @Transform(({ value }: { value: unknown }) => queryCoordinate(value))
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsLatitude()
  latitude!: number;

  @Transform(({ value }: { value: unknown }) => queryCoordinate(value))
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsLongitude()
  longitude!: number;
}
