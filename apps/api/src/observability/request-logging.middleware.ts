import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { DeniedAccessProbeTracker } from './denied-access-probe-tracker';
import { MetricsService } from './metrics.service';
import { normalizeRouteTemplate } from './route-template';

export interface CorrelatedRequest extends Request {
  correlationId?: string;
}

export function getSafeRouteTemplate(request: Request): string {
  const route = request.route?.path;
  const path = typeof route === 'string' ? `${request.baseUrl}${route}` : '/unmatched';
  return normalizeRouteTemplate(request.method, path);
}

export function createRequestLoggingMiddleware(
  metrics: MetricsService,
  probeTracker: DeniedAccessProbeTracker,
): (request: CorrelatedRequest, response: Response, next: NextFunction) => void {
  return (request, response, next) => {
    const correlationId = randomUUID();
    const startedAt = process.hrtime.bigint();
    request.correlationId = correlationId;
    response.setHeader('X-Correlation-ID', correlationId);

    response.once('finish', () => {
      const status = response.statusCode;
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
      const route = getSafeRouteTemplate(request);
      metrics.recordHttpRequest(request.method, route, status, durationMs);
      if (status === 403 || status === 404) {
        probeTracker.record(request.ip, correlationId);
      }

      process.stdout.write(
        `${JSON.stringify({
          timestamp: new Date().toISOString(),
          level: status >= 500 ? 'error' : 'info',
          event: 'http.request.completed',
          correlationId,
          method: /^[A-Z]{3,8}$/.test(request.method) ? request.method : 'OTHER',
          route,
          status,
          durationMs: Number(durationMs.toFixed(3)),
        })}\n`,
      );
    });
    next();
  };
}
