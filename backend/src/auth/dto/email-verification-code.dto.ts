import { IsString, Matches } from 'class-validator';
import { EMAIL_CODE_PATTERN } from '../email-verification.service.js';

export class EmailVerificationCodeDto {
  @IsString()
  @Matches(EMAIL_CODE_PATTERN)
  code!: string;
}
