import { Transform } from 'class-transformer';
import { IsString, Length, Matches } from 'class-validator';
import { EMAIL_CODE_PATTERN } from '../email-verification.service.js';
import { EmailDto } from '../../common/dto/email.dto.js';

export class RegisterDto extends EmailDto {
    @Transform(({ value }: { value: unknown }) =>
        typeof value === 'string' ? value.trim() : value,
    )
    @IsString()
    @Length(1, 100)
    fullName!: string;

    @IsString()
    @Length(7, 50)
    password!: string;

    @IsString()
    @Matches(EMAIL_CODE_PATTERN)
    code!: string;
}
