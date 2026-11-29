import { IsString, MaxLength, MinLength } from 'class-validator';

export class AccountDeletionReasonDto {
  @IsString()
  @MinLength(10)
  @MaxLength(1000)
  reason!: string;
}
