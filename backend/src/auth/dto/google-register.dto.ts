import { Transform } from 'class-transformer';
import { IsString, Length, Matches, ValidateIf } from 'class-validator';
import { EMAIL_CODE_PATTERN } from '../email-verification.service.js';

export class GoogleRegisterDto {
    @Transform(({ value }: { value: unknown }) =>
        typeof value === 'string' ? value.trim() : value,
    )
    @IsString()
    @Length(1, 100)
    fullName!: string;

    @ValidateIf((_, value) => value !== undefined)
    @IsString()
    @Matches(EMAIL_CODE_PATTERN)
    code?: string;

}
