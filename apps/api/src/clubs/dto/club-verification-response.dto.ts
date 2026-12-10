import type { ClubVerificationStatus } from '../../../generated/prisma/client';

export interface ClubVerificationResponseDto {
  verificationStatus: ClubVerificationStatus;
  updatedAt: Date;
  verificationReason?: string | null;
}
