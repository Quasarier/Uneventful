import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Environment } from '../config/environment';
import { AuthRateLimitService } from '../auth/auth-rate-limit.service';
import { AuthService } from '../auth/auth.service';
import { MetricsService } from '../observability/metrics.service';
import { EventDashboardGateway } from './event-dashboard.gateway';
import { EventDashboardRepository } from './event-dashboard.repository';

describe('EventDashboardGateway session revocation', () => {
  it('disconnects every active socket for a global revocation event', () => {
    const gateway = new EventDashboardGateway(
      {} as AuthService,
      {} as AuthRateLimitService,
      {} as ConfigService<Environment, true>,
      {} as EventDashboardRepository,
      new MetricsService(),
    );
    const disconnect = vi.fn();
    const socket = {
      data: {
        session: {
          principal: {
            id: randomUUID(),
            role: 'STUDENT',
            tokenVersion: 0,
          },
          familyId: randomUUID(),
          expiresAt: Date.now() + 60_000,
        },
      },
      disconnect,
    };
    Object.defineProperty(gateway, 'namespace', {
      value: { sockets: new Map([['socket-id', socket]]) },
    });

    const handler = Reflect.get(gateway, 'handleSessionRevocation');
    if (typeof handler !== 'function') {
      throw new Error('Session revocation handler is unavailable.');
    }
    handler.call(gateway, JSON.stringify({ all: true }));

    expect(disconnect).toHaveBeenCalledWith(true);
  });
});
