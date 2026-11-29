import { IsBoolean } from 'class-validator';

export class PrivacyConsentDto {
  @IsBoolean()
  acceptPrivacyNotice!: boolean;

  @IsBoolean()
  shareAttendeeNameWithOrganizers!: boolean;
}
