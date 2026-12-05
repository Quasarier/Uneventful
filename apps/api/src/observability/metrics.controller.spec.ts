import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { Environment } from '../config/environment';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';

const TOKEN = 'metrics-test-token-'.padEnd(32, 'x');

function createRequest(authorization?: string) {
  return { header: vi.fn().mockReturnValue(authorization) };
}

function createResponse() {
  return {
    setHeader: vi.fn(),
    type: vi.fn().mockReturnThis(),
    send: vi.fn(),
  };
}

describe('MetricsController', () => {
  it.each([undefined, 'Bearer wrong-token', `Basic ${TOKEN}`])(
    'returns the masked 404 for missing or invalid bearer credentials',
    (authorization) => {
      const controller = new MetricsController(new MetricsService(), {
        get: () => TOKEN,
      } as unknown as ConfigService<Environment, true>);
      const response = createResponse();

      expect(() =>
        controller.getMetrics(createRequest(authorization) as never, response as never),
      ).toThrow(NotFoundException);
      expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
      expect(response.send).not.toHaveBeenCalled();
    },
  );

  it('returns the masked 404 when no metrics token is configured', () => {
    const controller = new MetricsController(new MetricsService(), {
      get: () => undefined,
    } as unknown as ConfigService<Environment, true>);
    const response = createResponse();

    expect(() => controller.getMetrics(createRequest() as never, response as never)).toThrow(
      NotFoundException,
    );
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(response.send).not.toHaveBeenCalled();
  });

  it('returns Prometheus text only for the configured bearer token', () => {
    const metrics = new MetricsService();
    const controller = new MetricsController(metrics, {
      get: () => TOKEN,
    } as unknown as ConfigService<Environment, true>);
    const response = createResponse();

    controller.getMetrics(createRequest(`Bearer ${TOKEN}`) as never, response as never);

    expect(response.type).toHaveBeenCalledWith('text/plain; version=0.0.4; charset=utf-8');
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(response.send).toHaveBeenCalledWith(metrics.renderPrometheus());
  });
});
