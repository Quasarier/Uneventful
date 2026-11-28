import {
  Body,
  BadRequestException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { AdminOnly } from '../auth/auth.decorators';
import { AuthRateLimitService, type RateLimitMessages } from '../auth/auth-rate-limit.service';
import type { AuthenticatedRequest, AuthPrincipal } from '../auth/auth.types';
import { AdminAccessGuard } from '../admin/admin-access.guard';
import type { Environment } from '../config/environment';
import { AccountDeletionReasonDto } from './dto/account-deletion-reason.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { PrivacyConsentDto } from './dto/privacy-consent.dto';
import { PrivacyService } from './privacy.service';

const privacyRateLimitMessages: RateLimitMessages = {
  exceeded: 'Too many privacy requests. Try again later.',
  unavailable: 'Privacy services are temporarily unavailable.',
};

function requirePrincipal(request: AuthenticatedRequest): AuthPrincipal {
  if (!request.user) throw new UnauthorizedException();
  return request.user;
}

function getClientIp(request: AuthenticatedRequest): string {
  return request.ip || request.socket.remoteAddress || '';
}

@Controller()
export class PrivacyController {
  constructor(
    private readonly privacy: PrivacyService,
    private readonly rateLimit: AuthRateLimitService,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  @Get('me/data-export')
  @Header('Cache-Control', 'private, no-store')
  @Header('Content-Disposition', 'attachment; filename="campuspulse-data-export.json"')
  async exportMyData(@Req() request: AuthenticatedRequest) {
    const principal = requirePrincipal(request);
    await this.rateLimit.consume(
      'privacy-export-user',
      principal.id,
      this.config.get('PRIVACY_EXPORTS_PER_DAY', { infer: true }),
      24 * 60 * 60_000,
      privacyRateLimitMessages,
    );
    return this.privacy.getDataExport(principal, request.accessSession, getClientIp(request));
  }

  @Get('me/privacy-consents')
  @Header('Cache-Control', 'private, no-store')
  async getPrivacyConsents(@Req() request: AuthenticatedRequest) {
    return this.privacy.getPrivacyConsents(requirePrincipal(request).id);
  }

  @Patch('me/privacy-consents')
  @Header('Cache-Control', 'private, no-store')
  async updatePrivacyConsents(
    @Req() request: AuthenticatedRequest,
    @Body() dto: PrivacyConsentDto,
  ) {
    const principal = requirePrincipal(request);
    await this.consumeActionLimit(principal.id);
    return this.privacy.updatePrivacyConsents(principal, dto);
  }

  @Post('me/account-deletion-request')
  @Header('Cache-Control', 'private, no-store')
  async requestAccountDeletion(@Req() request: AuthenticatedRequest) {
    const principal = requirePrincipal(request);
    await this.consumeActionLimit(principal.id);
    return this.privacy.recordAccountDeletionRequest(
      principal,
      request.accessSession,
      getClientIp(request),
    );
  }

  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'private, no-store')
  async deleteMyAccount(
    @Req() request: AuthenticatedRequest,
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const principal = requirePrincipal(request);
    await this.consumeActionLimit(principal.id);
    if (dto.confirmation !== 'DELETE') {
      throw new BadRequestException('Type DELETE to confirm account deletion.');
    }
    await this.privacy.deleteOwnAccount(principal, request.accessSession, getClientIp(request));
    response.clearCookie('__Secure-uneventful_refresh', {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/api/v1/auth',
    });
  }

  private consumeActionLimit(userId: string): Promise<void> {
    return this.rateLimit.consume(
      'privacy-action-user',
      userId,
      this.config.get('PRIVACY_ACTIONS_PER_HOUR', { infer: true }),
      60 * 60_000,
      privacyRateLimitMessages,
    );
  }
}

@Controller('admin')
@UseGuards(AdminAccessGuard)
@AdminOnly()
export class AdminPrivacyController {
  constructor(
    private readonly privacy: PrivacyService,
    private readonly rateLimit: AuthRateLimitService,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  @Post('users/:id/account-deletion-requests')
  @Header('Cache-Control', 'private, no-store')
  async requestDeletion(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) userId: string,
    @Body() dto: AccountDeletionReasonDto,
  ) {
    const principal = requirePrincipal(request);
    await this.consumeAdminActionLimit(principal.id);
    return this.privacy.createAdminDeletionRequest(
      principal,
      request.accessSession,
      userId,
      dto.reason,
      getClientIp(request),
    );
  }

  @Post('account-deletion-requests/:id/approve')
  @Header('Cache-Control', 'private, no-store')
  async approveDeletion(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) requestId: string,
    @Body() dto: AccountDeletionReasonDto,
  ) {
    const principal = requirePrincipal(request);
    await this.consumeAdminActionLimit(principal.id);
    return this.privacy.approveAdminDeletionRequest(
      principal,
      request.accessSession,
      requestId,
      dto.reason,
      getClientIp(request),
    );
  }

  private consumeAdminActionLimit(userId: string): Promise<void> {
    return this.rateLimit.consume(
      'privacy-action-user',
      userId,
      this.config.get('PRIVACY_ACTIONS_PER_HOUR', { infer: true }),
      60 * 60_000,
      privacyRateLimitMessages,
    );
  }
}
