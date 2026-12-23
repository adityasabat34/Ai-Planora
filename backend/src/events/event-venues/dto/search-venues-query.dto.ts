import { Transform } from 'class-transformer';
import { IsString, Length, NotContains } from 'class-validator';

export class SearchVenuesQueryDto {
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(3, 200)
  @NotContains('\0')
  q!: string;
}
