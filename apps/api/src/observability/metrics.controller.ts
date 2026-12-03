import { Controller, Get, NotFoundException, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { Public, SkipGlobalRateLimit } from '../auth/auth.decorators';
import type { Environment } from '../config/environment';
import { MetricsService } from './metrics.service';

function hasValidBearerToken(request: Request, expectedToken: string | undefined): boolean {
  const authorization = request.header('authorization') ?? '';
  if (!expectedToken || !authorization.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(authorization.slice('Bearer '.length));
  const expected = Buffer.from(expectedToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

@Controller()
export class MetricsController {
  constructor(
    private readonly metrics: MetricsService,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  @Get('metrics')
  @Public()
  @SkipGlobalRateLimit()
  getMetrics(@Req() request: Request, @Res() response: Response): void {
    response.setHeader('Cache-Control', 'no-store');
    const token = this.config.get('METRICS_BEARER_TOKEN', { infer: true });
    if (!hasValidBearerToken(request, token)) {
      throw new NotFoundException('Resource not found.');
    }
    response.type('text/plain; version=0.0.4; charset=utf-8');
    response.send(this.metrics.renderPrometheus());
  }
}
