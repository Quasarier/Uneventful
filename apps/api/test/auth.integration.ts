import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { decodeProtectedHeader, exportPKCS8, exportSPKI, generateKeyPair } from 'jose';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../src/database/prisma.service';
import { validateEnvironment, type Environment } from '../src/config/environment';
import { AuthRepository } from '../src/auth/auth.repository';
import { hashGoogleSubject } from '../src/auth/google-subject-hash';
import { AuthController } from '../src/auth/auth.controller';
import { AuthRateLimitService } from '../src/auth/auth-rate-limit.service';
import { AuthService } from '../src/auth/auth.service';
import { GoogleOidcService, type GoogleIdentity } from '../src/auth/google-oidc.service';
import { HttpExceptionFilter } from '../src/http-exception.filter';

let authService: AuthService;
let authConfig: ConfigService<Environment, true>;
const publishSessionRevocation = vi.fn(async () => undefined);
const callbackIdentities = new Map<string, GoogleIdentity>();
const callbackEmails: string[] = [];

const googleOidcMock = {
  verifyCallback: async (code: string): Promise<GoogleIdentity> => {
    const identity = callbackIdentities.get(code);
    if (!identity) {
      throw new Error('The integration test did not register a Google identity.');
    }
    return identity;
  },
};

Reflect.defineMetadata(
  'design:paramtypes',
  [AuthService, GoogleOidcService, ConfigService, AuthRateLimitService],
  AuthController,
);

@Module({
  controllers: [AuthController],
  providers: [
    { provide: AuthService, useFactory: () => authService },
    { provide: GoogleOidcService, useValue: googleOidcMock },
    { provide: ConfigService, useFactory: () => authConfig },
    {
      provide: AuthRateLimitService,
      useValue: { consume: async () => undefined, publishSessionRevocation },
    },
  ],
})
class AuthHttpIntegrationModule {}

const databaseUrl = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379';

if (!databaseUrl) {
  throw new Error('TEST_DATABASE_URL is required for API integration tests.');
}

describe('authentication database integration', () => {
  let prisma: PrismaService | undefined;
  let repository: AuthRepository;
  let userId: string | undefined;
  let httpApp: INestApplication | undefined;
  let httpBaseUrl: string;

  beforeAll(async () => {
    const keyPair = await generateKeyPair('RS256', {
      modulusLength: 2048,
      extractable: true,
    });
    const environment = validateEnvironment({
      NODE_ENV: 'test',
      PORT: 3001,
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      GOOGLE_CLIENT_ID: 'integration-test-client',
      GOOGLE_CLIENT_SECRET: 'integration-test-secret',
      GOOGLE_CALLBACK_URL: 'http://localhost:3001/api/v1/auth/google/callback',
      UNIVERSITY_EMAIL_DOMAIN: 'example.edu',
      CAMPUS_TIME_ZONE: 'America/New_York',
      WEB_ORIGIN: 'http://localhost:3000',
      SESSION_SECRET: randomUUID() + randomUUID(),
      JWT_PRIVATE_KEY_B64: Buffer.from(await exportPKCS8(keyPair.privateKey)).toString('base64'),
      JWT_PUBLIC_KEY_B64: Buffer.from(await exportSPKI(keyPair.publicKey)).toString('base64'),
      JWT_KEY_ID: 'integration-test-key',
      TICKET_SIGNING_PRIVATE_KEY_B64: Buffer.from('unused-ticket-private-key').toString('base64'),
      TICKET_SIGNING_PUBLIC_KEY_B64: Buffer.from('unused-ticket-public-key').toString('base64'),
      TICKET_SIGNING_KEY_ID: 'auth-integration-ticket-key',
      JWT_ISSUER: 'https://api.uneventful.test',
      JWT_AUDIENCE: 'uneventful-api',
      REFRESH_TOKEN_TTL_DAYS: 30,
      OBJECT_STORAGE_BUCKET: 'auth-integration',
      OBJECT_STORAGE_REGION: 'us-east-1',
    });
    authConfig = new ConfigService<Environment, true>(environment);
    prisma = new PrismaService(authConfig);
    await prisma.$connect();
    repository = new AuthRepository(prisma);
    authService = new AuthService(authConfig, repository);
    await authService.onModuleInit();

    httpApp = await NestFactory.create(AuthHttpIntegrationModule, { logger: false });
    httpApp.setGlobalPrefix('api/v1');
    httpApp.useGlobalFilters(new HttpExceptionFilter());
    await httpApp.listen(0, '127.0.0.1');
    const address = httpApp.getHttpServer().address();
    if (!address || typeof address === 'string') {
      throw new Error('Could not determine authentication integration server address.');
    }
    httpBaseUrl = `http://127.0.0.1:${address.port}/api/v1`;
  });

  beforeEach(async () => {
    publishSessionRevocation.mockClear();
    callbackIdentities.clear();
    callbackEmails.length = 0;
    userId = randomUUID();
    const subject = `integration-${userId}`;
    await prisma!.user.create({
      data: {
        id: userId,
        googleSubject: hashGoogleSubject(subject),
        email: `${subject}@example.edu`,
        firstName: 'Integration',
        lastName: 'Test',
      },
    });
  });

  afterEach(async () => {
    if (callbackEmails.length > 0) {
      const callbackUsers = await prisma!.user.findMany({
        where: { email: { in: callbackEmails } },
        select: { id: true },
      });
      const callbackUserIds = callbackUsers.map(({ id }) => id);
      if (callbackUserIds.length > 0) {
        await prisma!.refreshToken.deleteMany({ where: { userId: { in: callbackUserIds } } });
        await prisma!.user.deleteMany({ where: { id: { in: callbackUserIds } } });
      }
    }
    if (userId) {
      await prisma!.refreshToken.deleteMany({ where: { userId } });
      await prisma!.user.delete({ where: { id: userId } });
    }
    callbackIdentities.clear();
  });

  afterAll(async () => {
    await httpApp?.close();
    await prisma?.$disconnect();
  });

  it('rotates a refresh token and revokes its entire family on replay', async () => {
    const first = await createSessionForUser();
    const second = await authService.refresh(first.refreshToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);

    const previous = await prisma!.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hash(first.refreshToken) },
    });
    expect(previous.revokedAt).toBeInstanceOf(Date);
    expect(previous.replacedById).not.toBeNull();

    await expect(authService.refresh(first.refreshToken)).rejects.toThrow(
      'Refresh token reuse detected.',
    );
    const family = await prisma!.refreshToken.findMany({
      where: { familyId: previous.familyId },
    });
    expect(family.length).toBe(2);
    expect(family.every((token) => token.revokedAt !== null)).toBe(true);
  });

  it('allows only one of ten parallel HTTP refreshes and revokes the whole token family', async () => {
    const session = await createSessionForUser();
    const original = await prisma!.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hash(session.refreshToken) },
    });

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        fetch(`${httpBaseUrl}/auth/refresh`, {
          method: 'POST',
          headers: {
            Origin: 'http://localhost:3000',
            'X-Uneventful-CSRF': '1',
            Cookie: `__Secure-uneventful_refresh=${session.refreshToken}`,
          },
        }),
      ),
    );

    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    expect(responses.filter((response) => response.status === 401)).toHaveLength(9);
    const family = await prisma!.refreshToken.findMany({
      where: { familyId: original.familyId },
    });
    expect(family).toHaveLength(2);
    expect(family.every((token) => token.revokedAt !== null)).toBe(true);
  });

  it('requires exact Origin and CSRF headers for both cookie-backed auth routes', async () => {
    const session = await createSessionForUser();
    const refreshCookieName = '__Secure-uneventful_refresh';
    const invalidHeaders: Record<string, string>[] = [
      { Cookie: `${refreshCookieName}=${session.refreshToken}` },
      {
        Cookie: `${refreshCookieName}=${session.refreshToken}`,
        Origin: 'http://localhost:3000',
      },
      {
        Cookie: `${refreshCookieName}=${session.refreshToken}`,
        'X-Uneventful-CSRF': '1',
      },
      {
        Cookie: `${refreshCookieName}=${session.refreshToken}`,
        Origin: 'https://attacker.invalid',
        'X-Uneventful-CSRF': '1',
      },
    ];

    for (const route of ['refresh', 'logout']) {
      for (const headers of invalidHeaders) {
        const response = await fetch(`${httpBaseUrl}/auth/${route}`, {
          method: 'POST',
          headers,
        });
        expect(response.status, `${route} with incomplete or hostile cookie headers`).toBe(403);
      }
    }

    const validRefresh = await fetch(`${httpBaseUrl}/auth/refresh`, {
      method: 'POST',
      headers: {
        Cookie: `${refreshCookieName}=${session.refreshToken}`,
        Origin: 'http://localhost:3000',
        'X-Uneventful-CSRF': '1',
      },
    });
    expect(validRefresh.status).toBe(200);
    const rotatedCookie = validRefresh.headers
      .get('set-cookie')
      ?.match(new RegExp(`${refreshCookieName}=([^;]+)`))?.[1];
    expect(rotatedCookie).toBeTruthy();

    const validLogout = await fetch(`${httpBaseUrl}/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: `${refreshCookieName}=${rotatedCookie}`,
        Origin: 'http://localhost:3000',
        'X-Uneventful-CSRF': '1',
      },
    });
    expect(validLogout.status).toBe(204);
    expect(publishSessionRevocation).toHaveBeenCalledTimes(1);
  });

  it('updates the same user on repeat login instead of creating duplicates', async () => {
    const first = await createSessionForUser();
    const second = await createSessionForUser();
    const currentUserId = userId;
    if (!currentUserId) {
      throw new Error('Test user was not created.');
    }

    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(decodeProtectedHeader(second.accessToken).kid).toBe('integration-test-key');
    await expect(prisma!.user.count({ where: { id: currentUserId } })).resolves.toBe(1);
    await expect(prisma!.refreshToken.count({ where: { userId: currentUserId } })).resolves.toBe(2);
  });

  it('does not expose account existence through materially different Google login timings', async () => {
    if (!userId) {
      throw new Error('The existing-user login fixture was not created.');
    }
    const existingSubject = `integration-${userId}`;
    const existingCode = `existing-${randomUUID()}`;
    callbackIdentities.set(existingCode, {
      googleSubject: existingSubject,
      email: `${existingSubject}@example.edu`,
      firstName: 'Integration',
      lastName: 'Test',
      avatarUrl: null,
    });

    const addNewIdentity = () => {
      const code = `new-${randomUUID()}`;
      const googleSubject = `timing-${randomUUID()}`;
      const email = `${googleSubject}@example.edu`;
      callbackEmails.push(email);
      callbackIdentities.set(code, {
        googleSubject,
        email,
        firstName: 'Timing',
        lastName: 'Test',
        avatarUrl: null,
      });
      return code;
    };

    const sampleLogin = async (code: string): Promise<number> => {
      const startedAt = performance.now();
      const response = await fetch(
        `${httpBaseUrl}/auth/google/callback?code=${encodeURIComponent(code)}&state=${'s'.repeat(43)}`,
        { redirect: 'manual' },
      );
      const durationMs = performance.now() - startedAt;
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe(
        'http://localhost:3000/auth/popup?status=success',
      );
      return durationMs;
    };

    await sampleLogin(existingCode);
    await sampleLogin(addNewIdentity());

    const existingDurations: number[] = [];
    const newAccountDurations: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      if (index % 2 === 0) {
        existingDurations.push(await sampleLogin(existingCode));
        newAccountDurations.push(await sampleLogin(addNewIdentity()));
      } else {
        newAccountDurations.push(await sampleLogin(addNewIdentity()));
        existingDurations.push(await sampleLogin(existingCode));
      }
    }

    const median = (durations: number[]): number => {
      const sorted = [...durations].sort((left, right) => left - right);
      return (sorted[9]! + sorted[10]!) / 2;
    };
    const p90 = (durations: number[]): number => {
      const sorted = [...durations].sort((left, right) => left - right);
      return sorted[Math.ceil(sorted.length * 0.9) - 1]!;
    };
    const existingMedian = median(existingDurations);
    const newAccountMedian = median(newAccountDurations);

    expect(Math.abs(existingMedian - newAccountMedian)).toBeLessThan(
      Math.max(250, Math.min(existingMedian, newAccountMedian) * 6),
    );
    expect(Math.abs(p90(existingDurations) - p90(newAccountDurations))).toBeLessThan(1_000);
  }, 30_000);

  it('expires a refresh-token family when its token is expired', async () => {
    const session = await createSessionForUser();
    const token = await prisma!.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hash(session.refreshToken) },
    });
    await prisma!.refreshToken.update({
      where: { id: token.id },
      data: { expiresAt: new Date(Date.now() + 1) },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    await expect(authService.refresh(session.refreshToken)).rejects.toThrow(
      'Refresh token has expired.',
    );
    const stored = await prisma!.refreshToken.findUniqueOrThrow({
      where: { id: token.id },
    });
    expect(stored.revokedAt).toBeInstanceOf(Date);
  });

  it('invalidates access and refresh tokens when the role changes', async () => {
    const session = await createSessionForUser();
    await expect(authService.authenticateAccessToken(session.accessToken)).resolves.toMatchObject({
      id: userId,
      role: 'STUDENT',
      tokenVersion: 0,
    });

    await prisma!.user.update({
      where: { id: userId! },
      data: { role: 'ORGANIZER' },
    });
    const user = await prisma!.user.findUniqueOrThrow({ where: { id: userId! } });
    expect(user.tokenVersion).toBe(1);
    const storedToken = await prisma!.refreshToken.findUniqueOrThrow({
      where: { tokenHash: hash(session.refreshToken) },
    });
    expect(storedToken.revokedAt).toBeInstanceOf(Date);

    await expect(authService.authenticateAccessToken(session.accessToken)).rejects.toThrow(
      'Access token is no longer valid.',
    );
    await expect(authService.refresh(session.refreshToken)).rejects.toThrow(
      'Refresh token reuse detected.',
    );
  });

  it('invalidates every device after logout-all', async () => {
    const session = await createSessionForUser();
    await authService.logoutAll(userId!);

    await expect(authService.authenticateAccessToken(session.accessToken)).rejects.toThrow(
      'Access token is no longer valid.',
    );
    await expect(authService.refresh(session.refreshToken)).rejects.toThrow(
      'Refresh token reuse detected.',
    );
  });

  it('invalidates only the logged-out device access token immediately', async () => {
    const loggedOutSession = await createSessionForUser();
    const otherDeviceSession = await createSessionForUser();

    await authService.logout(loggedOutSession.refreshToken);

    await expect(authService.authenticateAccessToken(loggedOutSession.accessToken)).rejects.toThrow(
      'Access token is no longer valid.',
    );
    await expect(
      authService.authenticateAccessToken(otherDeviceSession.accessToken),
    ).resolves.toMatchObject({ id: userId, role: 'STUDENT' });
    await expect(authService.refresh(loggedOutSession.refreshToken)).rejects.toThrow(
      'Refresh token reuse detected.',
    );
  });

  async function createSessionForUser() {
    if (!userId) {
      throw new Error('Test user was not created.');
    }

    return authService.completeGoogleLogin({
      googleSubject: `integration-${userId}`,
      email: `integration-${userId}@example.edu`,
      firstName: 'Integration',
      lastName: 'Test',
      avatarUrl: null,
    });
  }
});

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
