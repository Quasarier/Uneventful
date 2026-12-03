import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { DeniedAccessProbeTracker } from './denied-access-probe-tracker';
import { MetricsService } from './metrics.service';
import {
  createRequestLoggingMiddleware,
  type CorrelatedRequest,
} from './request-logging.middleware';

describe('request observability middleware', () => {
  it('returns and logs a correlation ID without recording raw request data', () => {
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const metrics = new MetricsService();
    const tracker = new DeniedAccessProbeTracker();
    const request = Object.assign(new EventEmitter(), {
      method: 'GET',
      path: '/api/v1/events/private.student@example.edu?token=hostile',
      baseUrl: '/api/v1',
      route: { path: '/events/:id' },
      ip: '127.0.0.1',
    }) as unknown as CorrelatedRequest;
    const response = Object.assign(new EventEmitter(), {
      statusCode: 404,
      setHeader: vi.fn(),
    }) as unknown as Response;
    const next = vi.fn();

    try {
      createRequestLoggingMiddleware(metrics, tracker)(request, response, next);
      const correlationId = request.correlationId;
      expect(correlationId).toMatch(/^[0-9a-f-]{36}$/);
      expect(response.setHeader).toHaveBeenCalledWith('X-Correlation-ID', correlationId);
      expect(next).toHaveBeenCalledOnce();
      response.emit('finish');

      const entries = output.mock.calls.map(([chunk]) => String(chunk));
      expect(entries).toHaveLength(1);
      const log = JSON.parse(entries[0] ?? '{}') as Record<string, unknown>;
      expect(log).toMatchObject({
        event: 'http.request.completed',
        correlationId,
        method: 'GET',
        route: '/api/v1/events/:id',
        status: 404,
      });
      expect(entries.join('\n')).not.toContain('private.student@example.edu');
      expect(entries.join('\n')).not.toContain('hostile');
      expect(metrics.renderPrometheus()).toContain('uneventful_masked_404_total');
    } finally {
      output.mockRestore();
    }
  });
});
