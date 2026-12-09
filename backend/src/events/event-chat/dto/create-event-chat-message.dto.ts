import { IsString, Matches, MaxLength, NotContains } from 'class-validator';

export class CreateEventChatMessageDto {
  @IsString()
  @Matches(/\S/u, { message: 'text must contain a non-whitespace character' })
  @MaxLength(4000)
  @NotContains('\0', { message: 'text cannot contain null characters' })
  text!: string;
}
