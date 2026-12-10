import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ClubMembershipStatus, UserRole } from '../../generated/prisma/client';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import type { ClubVerificationResponseDto } from './dto/club-verification-response.dto';

@Controller('clubs')
export class ClubVerificationController {
  constructor(private readonly prisma: PrismaService) {}

  @Get(':clubId/verification')
  @Header('Cache-Control', 'private, no-store')
  async getClubVerification(
    @Req() request: AuthenticatedRequest,
    @Param('clubId', ParseUUIDPipe) clubId: string,
  ) {
    const principal = request.user;
    if (!principal) throw new UnauthorizedException();
    const club = await this.prisma.club.findFirst({
      where: {
        id: clubId,
        deletedAt: null,
        memberships: {
          some: { userId: principal.id, status: ClubMembershipStatus.ACTIVE },
        },
      },
      select: {
        id: true,
        verificationStatus: true,
        verificationReason: true,
        updatedAt: true,
      },
    });
    if (!club) throw new NotFoundException('Club verification not found.');
    const response: ClubVerificationResponseDto = {
      verificationStatus: club.verificationStatus,
      updatedAt: club.updatedAt,
      ...(principal.role === UserRole.ADMIN ? { verificationReason: club.verificationReason } : {}),
    };
    return response;
  }
}
