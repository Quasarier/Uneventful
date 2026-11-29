import 'reflect-metadata';
import {
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  type Type,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AdminAccessGuard } from '../admin/admin-access.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { AuthPrincipal } from '../auth/auth.types';
import type { AuthService } from '../auth/auth.service';
import type { AuthRateLimitService } from '../auth/auth-rate-limit.service';
import type { Environment } from '../config/environment';
import { REALTIME_CLIENT_EVENTS, REALTIME_SOCKET_EVENTS } from '../realtime/realtime-events';
import { collectHttpRoutes, type HttpRouteMetadata, type RoutePermission } from './route-metadata';
import { expectedHttpPermissions, expectedSocketPermissions } from './permission-matrix';

const testEnvironment = {
  NODE_ENV: 'test',
  PORT: '3001',
  DATABASE_URL: 'postgresql://route:route@localhost:5432/route_inventory',
  REDIS_URL: 'redis://localhost:6379',
  OBJECT_STORAGE_BUCKET: 'route-inventory-assets',
  OBJECT_STORAGE_REGION: 'us-east-1',
  GOOGLE_CLIENT_ID: 'route-test-client',
  GOOGLE_CLIENT_SECRET: 'route-test-secret',
  GOOGLE_CALLBACK_URL: 'http://localhost:3001/api/v1/auth/google/callback',
  UNIVERSITY_EMAIL_DOMAIN: 'example.edu',
  CAMPUS_TIME_ZONE: 'America/New_York',
  WEB_ORIGIN: 'http://localhost:3000',
  SESSION_SECRET: 'route-test-session-secret-000000000000',
  JWT_PRIVATE_KEY_B64: Buffer.from('unused-private-key').toString('base64'),
  JWT_PUBLIC_KEY_B64: Buffer.from('unused-public-key').toString('base64'),
  JWT_KEY_ID: 'route-matrix-key',
  TICKET_SIGNING_PRIVATE_KEY_B64: Buffer.from('unused-ticket-private-key').toString('base64'),
  TICKET_SIGNING_PUBLIC_KEY_B64: Buffer.from('unused-ticket-public-key').toString('base64'),
  TICKET_SIGNING_KEY_ID: 'route-matrix-ticket-key',
  JWT_ISSUER: 'https://api.uneventful.test',
  JWT_AUDIENCE: 'uneventful-api',
  REFRESH_TOKEN_TTL_DAYS: '30',
  ANONYMOUS_RATE_LIMIT_PER_MINUTE: '1200',
  ADMIN_RATE_LIMIT_PER_MINUTE: '30',
};

type Caller = {
  name: string;
  role?: AuthPrincipal['role'];
  id: string;
};

const callers: Caller[] = [
  { name: 'anonymous', id: 'anonymous' },
  { name: 'student', role: 'STUDENT', id: randomUUID() },
  { name: 'organizer-own-club', role: 'ORGANIZER', id: randomUUID() },
  { name: 'organizer-other-club', role: 'ORGANIZER', id: randomUUID() },
  { name: 'admin', role: 'ADMIN', id: randomUUID() },
];

function policyAllows(permission: RoutePermission, role: Caller['role']): boolean {
  if (permission === 'PUBLIC' || permission === 'OPTIONAL_AUTH') return true;
  if (!role) return false;
  if (permission === 'AUTHENTICATED') return true;
  if (permission === 'STUDENT') return role === 'STUDENT';
  if (permission === 'STUDENT_ORGANIZER') return role === 'STUDENT' || role === 'ORGANIZER';
  if (permission === 'ORGANIZER_OR_ADMIN') return role === 'ORGANIZER' || role === 'ADMIN';
  return role === 'ADMIN';
}

function makeContext(
  controller: Type<unknown>,
  handler: HttpRouteMetadata['handler'],
  request: Record<string, unknown>,
): ExecutionContext {
  return {
    getClass: () => controller,
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({ setHeader: vi.fn() }),
    }),
  } as unknown as ExecutionContext;
}

function hasAdminGuard(controller: Type<unknown>, handler: HttpRouteMetadata['handler']): boolean {
  const classGuards =
    (Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[] | undefined) ?? [];
  const methodGuards =
    (Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[] | undefined) ?? [];
  return [...classGuards, ...methodGuards].includes(AdminAccessGuard);
}

describe('Nest route permission matrix', () => {
  it('covers every HTTP route and checks all caller classes against the recorded policy', async () => {
    Object.assign(process.env, testEnvironment);
    const { AppModule } = await import('../app.module');
    const routes = collectHttpRoutes(AppModule);
    const actualKeys = routes.map(({ key }) => key);
    const expectedKeys = Object.keys(expectedHttpPermissions).sort((a, b) => a.localeCompare(b));
    expect(actualKeys).toEqual(expectedKeys);

    const sessions = new Map<
      string,
      { principal: AuthPrincipal; familyId: string; expiresAt: number }
    >();
    for (const caller of callers) {
      if (!caller.role) continue;
      const principal: AuthPrincipal = {
        id: caller.id,
        role: caller.role,
        tokenVersion: 0,
      };
      sessions.set(`${caller.name}-test-token`, {
        principal,
        familyId: randomUUID(),
        expiresAt: Date.now() + 60_000,
      });
    }

    const auth = {
      authenticateAccessTokenSession: vi.fn(async (token: string) => {
        const session = sessions.get(token);
        if (!session) throw new UnauthorizedException();
        return session;
      }),
      isAccessSessionActive: vi.fn(async () => true),
    } as unknown as AuthService;
    const rateLimit = { consume: vi.fn(async () => undefined) } as unknown as AuthRateLimitService;
    const config = {
      get: (key: string) => {
        if (key === 'ADMIN_IP_ALLOWLIST') return '';
        if (key === 'ADMIN_RATE_LIMIT_PER_MINUTE') return 30;
        if (key === 'ANONYMOUS_RATE_LIMIT_PER_MINUTE') return 1_200;
        return undefined;
      },
    } as unknown as ConfigService<Environment, true>;
    const reflector = new Reflector();
    const jwtGuard = new JwtAuthGuard(reflector, auth, rateLimit, config);
    const rolesGuard = new RolesGuard(reflector);
    const adminGuard = new AdminAccessGuard(auth, config, rateLimit);

    for (const route of routes) {
      const permission = expectedHttpPermissions[route.key as keyof typeof expectedHttpPermissions];
      expect(route.permission, route.key).toBe(permission);
      if (route.adminOnly) {
        expect(hasAdminGuard(route.controller, route.handler), route.key).toBe(true);
      }

      for (const caller of callers) {
        const request: Record<string, unknown> = {
          headers: {
            authorization: caller.role ? `Bearer ${caller.name}-test-token` : undefined,
          },
          ip: '127.0.0.1',
          socket: { remoteAddress: '127.0.0.1' },
        };
        const context = makeContext(route.controller, route.handler, request);
        let allowed = true;
        let observedError: unknown;

        try {
          await jwtGuard.canActivate(context);
          rolesGuard.canActivate(context);
          if (route.adminOnly) await adminGuard.canActivate(context);
        } catch (error) {
          allowed = false;
          observedError = error;
        }

        expect(allowed, `${route.key} for ${caller.name}`).toBe(
          policyAllows(permission, caller.role),
        );
        if (observedError) {
          if (route.adminOnly) {
            expect(observedError).toBeInstanceOf(NotFoundException);
          } else if (!caller.role) {
            expect(observedError).toBeInstanceOf(UnauthorizedException);
          } else {
            expect(observedError).toBeInstanceOf(ForbiddenException);
          }
        }
      }
    }
  }, 30_000);

  it('keeps the incoming and outgoing dashboard socket event contract explicit', () => {
    expect(REALTIME_CLIENT_EVENTS).toEqual(['dashboard:join', 'dashboard:leave']);
    expect(Object.values(REALTIME_SOCKET_EVENTS).sort()).toEqual(
      Object.keys(expectedSocketPermissions)
        .map((key) => key.replace(/^(?:IN|OUT) /, '').replace(/^CONNECT /, ''))
        .filter((name) => name !== '/realtime')
        .sort(),
    );
    expect(expectedSocketPermissions['CONNECT /realtime']).toBe('AUTHENTICATED_SESSION');
    expect(expectedSocketPermissions['IN dashboard:join']).toBe('AUTHENTICATED_EVENT_MEMBER');
  });
});
