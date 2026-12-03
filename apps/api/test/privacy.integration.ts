import { Module, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import Redis from 'ioredis';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import {
  CheckInMethod,
  EventStatus,
  ModerationAction,
  ModerationReportReason,
  ModerationReportStatus,
  NotificationChannel,
  NotificationDeliveryStatus,
  NotificationType,
  RsvpStatus,
  UserRole,
} from '../generated/prisma/client';
import type { AuthenticatedRequest, AuthPrincipal } from '../src/auth/auth.types';
import type { AuthenticatedAccessSession } from '../src/auth/auth.service';
import {
  AuthRateLimitService,
  SESSION_REVOCATION_CHANNEL,
} from '../src/auth/auth-rate-limit.service';
import { AuthRepository } from '../src/auth/auth.repository';
import { AuthService } from '../src/auth/auth.service';
import { validateEnvironment, type Environment } from '../src/config/environment';
import { PrismaService } from '../src/database/prisma.service';
import { AnalyticsCacheService } from '../src/analytics/analytics-cache.service';
import { PrivacyService } from '../src/privacy/privacy.service';
import { PrivacyController } from '../src/privacy/privacy.controller';
import { PrivacyRetentionService } from '../src/privacy/privacy-retention.worker';
import { AdminService } from '../src/admin/admin.service';
import { VenueBookingsRepository } from '../src/venues/venue-bookings.repository';
import { VenueBookingsService } from '../src/venues/venue-bookings.service';
import { TicketSigningService } from '../src/rsvps/ticket-signing.service';
import { RsvpsRepository } from '../src/rsvps/rsvps.repository';
import { NotificationsService } from '../src/notifications/notifications.service';
import { PushSubscriptionCryptoService } from '../src/notifications/push-subscription-crypto';
import { encryptLegacyPushSubscriptions } from '../src/notifications/push-subscription-migration';
import { NotificationDeliveryService } from '../src/notifications/notification-delivery.service';
import { NotificationDeliveryProcessor } from '../src/notifications/notification-delivery.processor';
import {
  MAX_NOTIFICATION_JOB_ATTEMPTS,
  NOTIFICATION_DELIVERY_JOB,
} from '../src/notifications/notification.constants';
import { UnsubscribeService } from '../src/notifications/unsubscribe.service';
import { E2eHttpExceptionFilter } from './e2e/e2e-http-exception.filter';
import { HttpExceptionFilter } from '../src/http-exception.filter';
import {
  decryptPushSubscriptionField,
  encryptPushSubscriptionField,
  hashPushEndpoint,
} from '../src/notifications/push-subscription-crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import type { NotificationEmail } from '../src/notifications/email-provider';

const databaseUrl = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
if (!databaseUrl || !redisUrl) {
  throw new Error(
    'TEST_DATABASE_URL and TEST_REDIS_URL are required for privacy integration tests.',
  );
}

const accessKeyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ticketKeyPair = generateKeyPairSync('ed25519');
const pushEncryptionKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

function createConfig(): ConfigService<Environment, true> {
  const environment = validateEnvironment({
    NODE_ENV: 'test',
    PORT: 3001,
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    GOOGLE_CLIENT_ID: 'privacy-integration-client',
    GOOGLE_CLIENT_SECRET: 'privacy-integration-secret',
    GOOGLE_CALLBACK_URL: 'http://localhost:3001/api/v1/auth/google/callback',
    UNIVERSITY_EMAIL_DOMAIN: 'example.edu',
    CAMPUS_TIME_ZONE: 'America/New_York',
    WEB_ORIGIN: 'http://localhost:3000',
    SESSION_SECRET: `${randomUUID()}${randomUUID()}`,
    JWT_PRIVATE_KEY_B64: Buffer.from(
      accessKeyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    ).toString('base64'),
    JWT_PUBLIC_KEY_B64: Buffer.from(
      accessKeyPair.publicKey.export({ type: 'spki', format: 'pem' }),
    ).toString('base64'),
    JWT_KEY_ID: 'privacy-integration-key',
    TICKET_SIGNING_PRIVATE_KEY_B64: Buffer.from(
      ticketKeyPair.privateKey.export({ format: 'der', type: 'pkcs8' }),
    ).toString('base64'),
    TICKET_SIGNING_PUBLIC_KEY_B64: Buffer.from(
      ticketKeyPair.publicKey.export({ format: 'der', type: 'spki' }),
    ).toString('base64'),
    TICKET_SIGNING_KEY_ID: 'privacy-integration-ticket-key',
    JWT_ISSUER: 'https://api.uneventful.test',
    JWT_AUDIENCE: 'uneventful-api',
    REFRESH_TOKEN_TTL_DAYS: 30,
    OBJECT_STORAGE_BUCKET: 'privacy-integration',
    OBJECT_STORAGE_REGION: 'us-east-1',
    RETENTION_BATCH_SIZE: 500,
    PRIVACY_EXPORTS_PER_DAY: 1,
    NOTIFICATION_EMAIL_PROVIDER: 'test',
    NOTIFICATION_UNSUBSCRIBE_SECRET: 'privacy-integration-unsubscribe-secret',
    PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64: pushEncryptionKey,
  });
  return new ConfigService<Environment, true>(environment);
}

let config: ConfigService<Environment, true>;
let prisma: PrismaService;
let redis: Redis;
let rateLimit: AuthRateLimitService;
let cache: AnalyticsCacheService;
let privacy: PrivacyService;
let retention: PrivacyRetentionService;
let auth: AuthService;
let rsvps: RsvpsRepository;
let ticketSigner: TicketSigningService;
let admin: AdminService;
let notifications: NotificationsService;
let privacyHttpApp: INestApplication | undefined;
let privacyHttpBaseUrl: string;

Reflect.defineMetadata(
  'design:paramtypes',
  [PrivacyService, AuthRateLimitService, ConfigService],
  PrivacyController,
);
Reflect.defineMetadata('design:paramtypes', [Object], PrivacyController.prototype, 'exportMyData');

@Module({
  controllers: [PrivacyController],
  providers: [
    { provide: PrivacyService, useFactory: () => privacy },
    { provide: AuthRateLimitService, useFactory: () => rateLimit },
    { provide: ConfigService, useFactory: () => config },
  ],
})
class PrivacyHttpIntegrationModule {}

interface AccountFixture {
  id: string;
  email: string;
  principal: AuthPrincipal;
  session: AuthenticatedAccessSession;
  accessToken?: string;
  refreshToken?: string;
}

async function createSessionAccount(
  role: (typeof UserRole)[keyof typeof UserRole] = UserRole.STUDENT,
): Promise<AccountFixture> {
  const id = randomUUID();
  const email = `privacy-${id}@example.edu`;
  if (role === UserRole.STUDENT) {
    const login = await auth.completeGoogleLogin({
      googleSubject: `privacy-subject-${id}`,
      email,
      firstName: 'Privacy',
      lastName: 'Student',
      avatarUrl: null,
      googleAuthenticatedAt: new Date(),
    });
    const session = await auth.authenticateAccessTokenSession(login.accessToken);
    return {
      id: session.principal.id,
      email,
      principal: session.principal,
      session,
      accessToken: login.accessToken,
      refreshToken: login.refreshToken,
    };
  }

  const user = await prisma.user.create({
    data: {
      id,
      email,
      googleSubject: `privacy-subject-${id}`,
      firstName: 'Privacy',
      lastName: role === UserRole.ADMIN ? 'Admin' : 'Organizer',
      role,
    },
  });
  const familyId = randomUUID();
  await prisma.refreshToken.create({
    data: {
      userId: id,
      familyId,
      tokenHash: randomBytes(32).toString('hex'),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      tokenVersion: user.tokenVersion,
      googleAuthenticatedAt: new Date(),
    },
  });
  const principal = { id, role, tokenVersion: user.tokenVersion };
  return {
    id,
    email,
    principal,
    session: { principal, familyId, expiresAt: Date.now() + 15 * 60_000 },
  };
}

async function createClubAndEvent(
  creatorId: string,
  endAt = new Date(Date.now() + 24 * 60 * 60_000),
) {
  const suffix = randomUUID();
  const category = await prisma.eventCategory.create({
    data: { name: `Privacy ${suffix}`, slug: `privacy-${suffix}` },
  });
  const club = await prisma.club.create({
    data: {
      name: `Privacy Club ${suffix}`,
      slug: `privacy-club-${suffix}`,
      createdById: creatorId,
    },
  });
  const event = await prisma.event.create({
    data: {
      title: `Privacy Event ${suffix}`,
      slug: `privacy-event-${suffix}`,
      description: 'Privacy integration fixture',
      status: EventStatus.APPROVED,
      startAt: new Date(endAt.getTime() - 2 * 60 * 60_000),
      endAt,
      capacity: 1,
      isPublic: true,
      clubId: club.id,
      categoryId: category.id,
      createdById: creatorId,
      approvedById: creatorId,
      approvedAt: new Date(),
    },
  });
  return { club, event };
}

describe('privacy and data protection integration', () => {
  beforeAll(async () => {
    config = createConfig();
    prisma = new PrismaService(config);
    await prisma.$connect();
    redis = new Redis(redisUrl);
    await redis.ping();
    rateLimit = new AuthRateLimitService(redis);
    cache = new AnalyticsCacheService(redis, prisma);
    privacy = new PrivacyService(prisma, config, rateLimit, cache);
    retention = new PrivacyRetentionService(prisma, config, cache);
    auth = new AuthService(config, new AuthRepository(prisma));
    await auth.onModuleInit();
    ticketSigner = new TicketSigningService(config);
    rsvps = new RsvpsRepository(prisma, ticketSigner);
    const venueBookings = new VenueBookingsService(new VenueBookingsRepository(prisma), config);
    admin = new AdminService(prisma, rateLimit, cache, venueBookings);
    const subscriptionCrypto = new PushSubscriptionCryptoService(config);
    notifications = new NotificationsService(
      prisma,
      config,
      async () => [{ address: '8.8.8.8', family: 4 }],
      subscriptionCrypto,
    );

    privacyHttpApp = await NestFactory.create(PrivacyHttpIntegrationModule, { logger: false });
    privacyHttpApp.setGlobalPrefix('api/v1');
    privacyHttpApp.useGlobalFilters(new HttpExceptionFilter());
    privacyHttpApp.useGlobalGuards({
      canActivate: async (context) => {
        const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
        const authorization = request.headers.authorization;
        if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
          throw new UnauthorizedException();
        }
        const session = await auth.authenticateAccessTokenSession(authorization.slice(7));
        request.user = session.principal;
        request.accessSession = session;
        return true;
      },
    });
    await privacyHttpApp.listen(0, '127.0.0.1');
    const address = privacyHttpApp.getHttpServer().address();
    if (!address || typeof address === 'string') {
      throw new Error('Could not determine privacy integration server address.');
    }
    privacyHttpBaseUrl = `http://127.0.0.1:${address.port}/api/v1`;
  });

  afterAll(async () => {
    await privacyHttpApp?.close();
    rateLimit.onModuleDestroy();
    await prisma.$disconnect();
  });

  it('exports only the caller’s allowlisted data and rejects stale re-authentication', async () => {
    const caller = await createSessionAccount();
    const other = await createSessionAccount();
    const storedIdentity = await prisma.user.findUniqueOrThrow({ where: { id: caller.id } });
    expect(storedIdentity.googleSubject).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(storedIdentity.googleSubject).not.toContain('privacy-subject-');
    const data = await privacy.getDataExport(caller.principal, caller.session, '127.0.0.1');

    expect(Object.keys(data).sort()).toEqual([
      'exportedAt',
      'notificationConsents',
      'notificationPreferences',
      'personalization',
      'privacyConsents',
      'profile',
      'pushSubscriptionCount',
      'reportsFiled',
      'rsvps',
    ]);
    expect(data.profile.email).toBe(caller.email);
    expect(JSON.stringify(data)).not.toContain(other.email);
    expect(JSON.stringify(data)).not.toContain(caller.accessToken ?? '');
    expect(JSON.stringify(data)).not.toContain(caller.refreshToken ?? '');
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { actorId: caller.id, action: 'USER_DATA_EXPORTED' },
    });
    expect(JSON.stringify(audit)).not.toContain(caller.email);
    expect(JSON.stringify(audit)).not.toContain('Privacy Student');

    await prisma.refreshToken.updateMany({
      where: { userId: caller.id, familyId: caller.session.familyId },
      data: { googleAuthenticatedAt: new Date(Date.now() - 11 * 60_000) },
    });
    await expect(
      privacy.getDataExport(caller.principal, caller.session, '127.0.0.1'),
    ).rejects.toThrow('A recent Google sign-in is required.');
  });

  it('serves a self-scoped, allowlisted export with no-store and a tight Redis limit', async () => {
    const caller = await createSessionAccount();
    const other = await createSessionAccount();
    const organizer = await createSessionAccount(UserRole.ORGANIZER);
    const { event } = await createClubAndEvent(organizer.id);
    await rsvps.rsvp(event.id, caller.id, false);

    const exportUrl = `${privacyHttpBaseUrl}/me/data-export?userId=${encodeURIComponent(other.id)}`;
    const response = await fetch(exportUrl, {
      headers: { Authorization: `Bearer ${caller.accessToken}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('private');
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('content-disposition')).toContain('campuspulse-data-export.json');

    const data = (await response.json()) as {
      profile: Record<string, unknown> & { email: string };
      rsvps: Array<{
        event: Record<string, unknown>;
        ticket: Record<string, unknown> | null;
      }>;
      [key: string]: unknown;
    };
    expect(Object.keys(data).sort()).toEqual([
      'exportedAt',
      'notificationConsents',
      'notificationPreferences',
      'personalization',
      'privacyConsents',
      'profile',
      'pushSubscriptionCount',
      'reportsFiled',
      'rsvps',
    ]);
    expect(Object.keys(data.profile).sort()).toEqual([
      'avatarUrl',
      'createdAt',
      'email',
      'firstName',
      'lastName',
      'role',
    ]);
    expect(data.profile.email).toBe(caller.email);
    expect(JSON.stringify(data)).not.toContain(other.email);
    expect(JSON.stringify(data)).not.toContain(caller.accessToken ?? '');
    expect(data.rsvps).toHaveLength(1);
    expect(Object.keys(data.rsvps[0] ?? {}).sort()).toEqual([
      'checkedInAt',
      'createdAt',
      'event',
      'status',
      'ticket',
      'waitlistPosition',
    ]);
    expect(Object.keys(data.rsvps[0]?.event ?? {}).sort()).toEqual([
      'categoryName',
      'clubName',
      'endAt',
      'startAt',
      'title',
    ]);
    expect(Object.keys(data.rsvps[0]?.ticket ?? {}).sort()).toEqual(['expiresAt', 'status']);

    const limited = await fetch(exportUrl, {
      headers: { Authorization: `Bearer ${caller.accessToken}` },
    });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);

    const stale = await createSessionAccount();
    await prisma.refreshToken.updateMany({
      where: { userId: stale.id, familyId: stale.session.familyId },
      data: { googleAuthenticatedAt: new Date(Date.now() - 11 * 60_000) },
    });
    const staleResponse = await fetch(`${privacyHttpBaseUrl}/me/data-export`, {
      headers: { Authorization: `Bearer ${stale.accessToken}` },
    });
    expect(staleResponse.status).toBe(403);
    expect(staleResponse.headers.get('cache-control')).toContain('no-store');
  });

  it('retains partial unique indexes for every reusable user identity field', async () => {
    const indexes = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT "indexname", "indexdef"
      FROM "pg_indexes"
      WHERE "schemaname" = 'public'
        AND "tablename" = 'users'
        AND "indexname" IN ('users_email_active_key', 'users_google_subject_active_key')
      ORDER BY "indexname"
    `;
    expect(indexes.map(({ indexname }) => indexname)).toEqual([
      'users_email_active_key',
      'users_google_subject_active_key',
    ]);
    for (const index of indexes) {
      expect(index.indexdef).toMatch(/CREATE UNIQUE INDEX/i);
      expect(index.indexdef).toMatch(/WHERE \(deleted_at IS NULL\)$/i);
    }
    const primaryKey = await prisma.$queryRaw<Array<{ indexdef: string }>>`
      SELECT "indexdef" FROM "pg_indexes"
      WHERE "schemaname" = 'public' AND "tablename" = 'users' AND "indexname" = 'users_pkey'
    `;
    expect(primaryKey[0]?.indexdef).toMatch(/UNIQUE.*\(id\)/i);
  });

  it('allows the same email and Google identity to register after account deletion', async () => {
    const identity = {
      googleSubject: `reusable-subject-${randomUUID()}`,
      email: `reusable-${randomUUID()}@example.edu`,
      firstName: 'Reusable',
      lastName: 'Identity',
      avatarUrl: null,
    };
    const first = await auth.completeGoogleLogin(identity);
    const firstSession = await auth.authenticateAccessTokenSession(first.accessToken);
    const originalId = firstSession.principal.id;
    await privacy.deleteOwnAccount(firstSession.principal, firstSession, '127.0.0.1');

    const replacement = await auth.completeGoogleLogin(identity);
    const replacementSession = await auth.authenticateAccessTokenSession(replacement.accessToken);
    expect(replacementSession.principal.id).not.toBe(originalId);
    expect(
      await prisma.user.count({
        where: { email: identity.email, deletedAt: null, isActive: true },
      }),
    ).toBe(1);
    expect(
      await prisma.user.count({
        where: {
          googleSubject: `sha256:${createHash('sha256').update(identity.googleSubject).digest('hex')}`,
          deletedAt: null,
        },
      }),
    ).toBe(1);
  });

  it('allows only one concurrent registration for the same email', async () => {
    const email = `registration-race-${randomUUID()}@example.edu`;
    const registrations = await Promise.allSettled([
      auth.completeGoogleLogin({
        googleSubject: `registration-race-a-${randomUUID()}`,
        email,
        firstName: 'Race',
        lastName: 'First',
        avatarUrl: null,
      }),
      auth.completeGoogleLogin({
        googleSubject: `registration-race-b-${randomUUID()}`,
        email,
        firstName: 'Race',
        lastName: 'Second',
        avatarUrl: null,
      }),
    ]);
    expect(registrations.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = registrations.filter(
      (registration): registration is PromiseRejectedResult => registration.status === 'rejected',
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ status: 409 });
    expect(await prisma.user.count({ where: { email, deletedAt: null, isActive: true } })).toBe(1);
  });

  it('supports a non-mutating dry run and repeatable push-subscription encryption', async () => {
    const owner = await createSessionAccount();
    const endpoint = `https://push.example.test/${randomBytes(32).toString('base64url')}`;
    const p256dh = randomBytes(32).toString('base64url');
    const authKey = randomBytes(16).toString('base64url');
    const subscription = await prisma.pushSubscription.create({
      data: {
        userId: owner.id,
        endpointHash: hashPushEndpoint(endpoint),
        endpoint,
        p256dh,
        auth: authKey,
      },
    });

    expect(await encryptLegacyPushSubscriptions(prisma, pushEncryptionKey, true)).toBe(1);
    const afterDryRun = await prisma.pushSubscription.findUniqueOrThrow({
      where: { id: subscription.id },
    });
    expect(afterDryRun.endpoint).toBe(endpoint);
    expect(afterDryRun.p256dh).toBe(p256dh);
    expect(afterDryRun.auth).toBe(authKey);

    expect(await encryptLegacyPushSubscriptions(prisma, pushEncryptionKey)).toBe(1);
    const encrypted = await prisma.pushSubscription.findUniqueOrThrow({
      where: { id: subscription.id },
    });
    expect(encrypted.endpoint).toMatch(/^enc:v1:/);
    expect(encrypted.p256dh).toMatch(/^enc:v1:/);
    expect(encrypted.auth).toMatch(/^enc:v1:/);
    expect(encrypted.endpointHash).toBe(hashPushEndpoint(endpoint));
    expect(decryptPushSubscriptionField(encrypted.endpoint, pushEncryptionKey)).toBe(endpoint);
    expect(decryptPushSubscriptionField(encrypted.p256dh, pushEncryptionKey)).toBe(p256dh);
    expect(decryptPushSubscriptionField(encrypted.auth, pushEncryptionKey)).toBe(authKey);
    expect(await encryptLegacyPushSubscriptions(prisma, pushEncryptionKey, true)).toBe(0);
    expect(await encryptLegacyPushSubscriptions(prisma, pushEncryptionKey)).toBe(0);
    expect(
      await prisma.pushSubscription.count({ where: { endpointHash: hashPushEndpoint(endpoint) } }),
    ).toBe(1);
  });

  it('scrubs personal and hostile values from logs and error-report payloads across privacy paths', async () => {
    const id = randomUUID();
    const sentinels = {
      email: `log-scrub-${id}@example.edu`,
      name: `=LOG_SCRUB_NAME_${id}\r\n<script>alert(1)</script>`,
      accessToken: '',
      refreshToken: '',
      ticketToken: '',
      pushEndpoint: `https://push.example.test/${randomBytes(32).toString('base64url')}`,
    };
    const capturedLogs: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const consoleLogs = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
      vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    ];

    try {
      const login = await auth.completeGoogleLogin({
        googleSubject: `log-scrub-subject-${id}`,
        email: sentinels.email,
        firstName: sentinels.name,
        lastName: `Log Scrub ${id}`,
        avatarUrl: null,
      });
      sentinels.accessToken = login.accessToken;
      sentinels.refreshToken = login.refreshToken;
      const session = await auth.authenticateAccessTokenSession(login.accessToken);
      const organizer = await createSessionAccount(UserRole.ORGANIZER);
      const { event } = await createClubAndEvent(organizer.id);
      await prisma.event.update({
        where: { id: event.id },
        data: { title: `<img src=x onerror=alert(1)> ${id}` },
      });
      const rsvp = await rsvps.rsvp(event.id, session.principal.id, false);
      sentinels.ticketToken = rsvp.ticketToken ?? '';
      expect(sentinels.ticketToken).not.toBe('');

      const exportData = await privacy.getDataExport(session.principal, session, '127.0.0.1');
      expect(exportData.profile.email).toBe(sentinels.email);

      const matchingAdminSearch = await admin.searchUsers({
        page: 1,
        limit: 10,
        search: `LOG_SCRUB_NAME_${id}`,
      });
      expect(matchingAdminSearch.data).toHaveLength(1);
      expect(matchingAdminSearch.data[0]?.email).toBe(sentinels.email);

      await notifications.addPushSubscription(session.principal, {
        endpoint: sentinels.pushEndpoint,
        keys: {
          p256dh: randomBytes(32).toString('base64url'),
          auth: randomBytes(16).toString('base64url'),
        },
      });

      const notice = await prisma.notification.create({
        data: {
          userId: session.principal.id,
          eventId: event.id,
          type: NotificationType.EVENT_APPROVED,
          title: sentinels.name,
          body: sentinels.ticketToken,
        },
      });
      const deliveryRecord = await prisma.notificationDelivery.create({
        data: {
          notificationId: notice.id,
          channel: NotificationChannel.EMAIL,
          status: NotificationDeliveryStatus.PENDING,
        },
      });
      const delivery = new NotificationDeliveryService(
        prisma,
        config,
        rateLimit,
        new UnsubscribeService(prisma, config),
        {
          async send(email: NotificationEmail) {
            throw new Error(
              `${email.to} ${email.subject} ${sentinels.accessToken} ${sentinels.ticketToken} ${sentinels.pushEndpoint}`,
            );
          },
        },
        {
          async send() {},
        },
        async () => [{ address: '8.8.8.8', family: 4 }],
        new PushSubscriptionCryptoService(config),
      );
      await expect(delivery.deliver(deliveryRecord.id)).rejects.toThrow(
        'Notification delivery failed.',
      );
      await new NotificationDeliveryProcessor(delivery).onFailed({
        name: NOTIFICATION_DELIVERY_JOB,
        data: { deliveryId: deliveryRecord.id },
        attemptsMade: MAX_NOTIFICATION_JOB_ATTEMPTS,
        opts: { attempts: MAX_NOTIFICATION_JOB_ATTEMPTS },
      } as never);

      const reportResponse = {
        setHeader: vi.fn(),
        getHeader: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      };
      const reportHost = {
        switchToHttp: () => ({
          getResponse: () => reportResponse,
          getRequest: () => ({
            path: '/api/v1/test',
            method: 'GET',
            baseUrl: '/api/v1',
            route: { path: '/test' },
            correlationId: randomUUID(),
          }),
        }),
      };
      new E2eHttpExceptionFilter().catch(
        new Error(Object.values(sentinels).join(' ')),
        reportHost as never,
      );
      const serializedErrorReport = JSON.stringify(reportResponse.json.mock.calls);

      await privacy.deleteOwnAccount(session.principal, session, '127.0.0.1');
      expect(
        await prisma.user.findUniqueOrThrow({ where: { id: session.principal.id } }),
      ).toMatchObject({
        isActive: false,
        deletedAt: expect.any(Date),
      });
      for (const sentinel of Object.values(sentinels)) {
        expect(serializedErrorReport).not.toContain(sentinel);
      }
    } finally {
      capturedLogs.push(
        ...stdout.mock.calls.map(([chunk]) => String(chunk)),
        ...stderr.mock.calls.map(([chunk]) => String(chunk)),
        ...consoleLogs.flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' '))),
      );
      stdout.mockRestore();
      stderr.mockRestore();
      consoleLogs.forEach((spy) => spy.mockRestore());
    }

    for (const sentinel of Object.values(sentinels)) {
      expect(capturedLogs.join('\n')).not.toContain(sentinel);
    }
  });

  it('records privacy notice versions and attendee-name sharing consent', async () => {
    const caller = await createSessionAccount();
    const choices = await privacy.updatePrivacyConsents(caller.principal, {
      acceptPrivacyNotice: true,
      shareAttendeeNameWithOrganizers: true,
    });

    expect(choices.privacyNoticeVersion).toBe('1.0');
    expect(choices.shareAttendeeNameWithOrganizers).toBe(true);
    const consent = await prisma.privacyConsent.findFirstOrThrow({
      where: { userId: caller.id, type: 'PRIVACY_NOTICE' },
    });
    expect(consent.noticeVersion).toBe('1.0');
  });

  it('deletes personal data, revokes sessions, cancels RSVPs, and queues waitlist promotion', async () => {
    const caller = await createSessionAccount();
    const organizer = await createSessionAccount(UserRole.ORGANIZER);
    const waitlisted = await createSessionAccount();
    const { event } = await createClubAndEvent(organizer.id);
    const rsvp = await prisma.rsvp.create({
      data: { eventId: event.id, userId: caller.id, status: RsvpStatus.GOING },
    });
    await prisma.rsvp.create({
      data: {
        eventId: event.id,
        userId: waitlisted.id,
        status: RsvpStatus.WAITLISTED,
        waitlistPosition: 1,
      },
    });
    const originalTicketHash = createHash('sha256').update(randomUUID()).digest('hex');
    const ticket = await prisma.ticket.create({
      data: {
        rsvpId: rsvp.id,
        ticketIdHash: originalTicketHash,
        expiresAt: event.endAt,
      },
    });
    await prisma.checkIn.create({
      data: {
        ticketId: ticket.id,
        checkedInById: organizer.id,
        method: CheckInMethod.MANUAL,
      },
    });
    const notification = await prisma.notification.create({
      data: {
        userId: caller.id,
        type: NotificationType.EVENT_APPROVED,
        title: 'Private notification',
        body: 'Private notification body',
      },
    });
    await prisma.notificationDelivery.create({
      data: {
        notificationId: notification.id,
        channel: NotificationChannel.EMAIL,
        status: NotificationDeliveryStatus.PENDING,
      },
    });
    const endpoint = `https://push.example.test/${randomUUID()}`;
    const p256dh = randomBytes(32).toString('base64url');
    const pushAuthKey = randomBytes(16).toString('base64url');
    await prisma.pushSubscription.create({
      data: {
        userId: caller.id,
        endpointHash: hashPushEndpoint(endpoint),
        endpoint: encryptPushSubscriptionField(endpoint, pushEncryptionKey),
        p256dh: encryptPushSubscriptionField(p256dh, pushEncryptionKey),
        auth: encryptPushSubscriptionField(pushAuthKey, pushEncryptionKey),
      },
    });
    await prisma.recommendationPreference.create({ data: { userId: caller.id } });
    await prisma.privacyConsent.create({
      data: {
        userId: caller.id,
        type: 'ATTENDEE_NAME_VISIBILITY',
        action: 'GRANTED',
        source: 'INTEGRATION_TEST',
      },
    });
    const immutableAudit = await prisma.auditLog.create({
      data: {
        actorId: caller.id,
        action: 'PRIVACY_PSEUDONYM_REFERENCE_TEST',
        entityType: 'User',
        entityId: caller.id,
        reason: 'Stable pseudonymous account reference.',
        beforeValues: { role: UserRole.STUDENT },
        afterValues: { role: UserRole.STUDENT },
        actorIp: '127.0.0.1',
      },
    });
    await privacy.getDataExport(caller.principal, caller.session, '127.0.0.1');
    const ticketToken = ticketSigner.issue(
      { ticketId: ticket.id, eventId: event.id, rsvpId: rsvp.id },
      event.endAt,
    );

    const subscriber = redis.duplicate();
    await subscriber.subscribe(SESSION_REVOCATION_CHANNEL);
    const revocation = new Promise<string>((resolve) => {
      subscriber.once('message', (_channel, message) => resolve(message));
    });
    await privacy.deleteOwnAccount(caller.principal, caller.session, '127.0.0.1');
    expect(JSON.parse(await revocation)).toEqual({ userId: caller.id });
    await subscriber.quit();

    const deletedUser = await prisma.user.findUniqueOrThrow({ where: { id: caller.id } });
    expect(deletedUser.deletedAt).toBeInstanceOf(Date);
    expect(deletedUser.isActive).toBe(false);
    expect(deletedUser.email).not.toBe(caller.email);
    expect(deletedUser.tokenVersion).toBe(caller.principal.tokenVersion + 1);
    expect(await prisma.rsvp.findUniqueOrThrow({ where: { id: rsvp.id } })).toMatchObject({
      userId: null,
      status: RsvpStatus.CANCELLED,
      waitlistPosition: null,
    });
    expect(await prisma.rsvpPromotionOutbox.count({ where: { eventId: event.id } })).toBe(1);
    const anonymizedTicket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
    expect(anonymizedTicket.status).toBe('REVOKED');
    expect(anonymizedTicket.ticketIdHash).not.toBe(originalTicketHash);
    expect(await prisma.checkIn.count({ where: { ticketId: ticket.id } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: caller.id } })).toBe(0);
    expect(await prisma.pushSubscription.count({ where: { userId: caller.id } })).toBe(0);
    expect(await prisma.recommendationPreference.count({ where: { userId: caller.id } })).toBe(0);
    expect(await prisma.privacyConsent.count({ where: { userId: caller.id } })).toBe(0);
    expect(await prisma.refreshToken.count({ where: { userId: caller.id } })).toBe(0);
    const retainedAudit = await prisma.auditLog.findUniqueOrThrow({
      where: { id: immutableAudit.id },
    });
    expect(retainedAudit).toMatchObject({
      actorId: caller.id,
      entityType: 'User',
      entityId: caller.id,
      reason: 'Stable pseudonymous account reference.',
      beforeValues: { role: UserRole.STUDENT },
      afterValues: { role: UserRole.STUDENT },
    });
    const allAccountAuditRows = await prisma.auditLog.findMany({
      where: { OR: [{ actorId: caller.id }, { entityId: caller.id }] },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(allAccountAuditRows.some((row) => row.action === 'USER_DATA_EXPORTED')).toBe(true);
    expect(allAccountAuditRows.some((row) => row.action === 'USER_ACCOUNT_DELETED')).toBe(true);
    const serializedAuditRows = JSON.stringify(allAccountAuditRows);
    for (const personalValue of [
      caller.email,
      'Privacy Student',
      caller.accessToken ?? '',
      caller.refreshToken ?? '',
      endpoint,
      p256dh,
      pushAuthKey,
      ticketToken,
    ]) {
      expect(serializedAuditRows).not.toContain(personalValue);
    }
    const deletionAudit = allAccountAuditRows.find((row) => row.action === 'USER_ACCOUNT_DELETED');
    expect(deletionAudit?.beforeValues).toMatchObject({
      role: UserRole.STUDENT,
      isActive: true,
      deleted: false,
    });
    expect(deletionAudit?.afterValues).toMatchObject({
      role: UserRole.STUDENT,
      isActive: false,
      deleted: true,
      attendanceAnonymized: true,
    });
    await expect(
      prisma.auditLog.update({
        where: { id: immutableAudit.id },
        data: { reason: 'changed' },
      }),
    ).rejects.toThrow();
    await expect(prisma.auditLog.delete({ where: { id: immutableAudit.id } })).rejects.toThrow();
    await expect(prisma.$executeRaw`TRUNCATE TABLE "audit_logs"`).rejects.toThrow();
    await expect(auth.authenticateAccessTokenSession(caller.accessToken ?? '')).rejects.toThrow();
    await expect(auth.refresh(caller.refreshToken)).rejects.toThrow();

    const pendingPromotion = await prisma.rsvpPromotionOutbox.findFirstOrThrow({
      where: { eventId: event.id, processedAt: null },
    });
    await rsvps.promoteNextWaitlisted(event.id, pendingPromotion.id);
    const promotedRsvp = await prisma.rsvp.findUniqueOrThrow({
      where: { eventId_userId: { eventId: event.id, userId: waitlisted.id } },
    });
    expect(promotedRsvp.status).toBe(RsvpStatus.GOING);
    expect(
      await prisma.ticket.count({ where: { rsvpId: promotedRsvp.id, status: 'ISSUED' } }),
    ).toBe(1);
    expect(
      await prisma.rsvpPromotionOutbox.findUniqueOrThrow({
        where: { id: pendingPromotion.id },
      }),
    ).toMatchObject({ processedAt: expect.any(Date) });

    const reRegistered = await auth.completeGoogleLogin({
      googleSubject: `re-registered-${randomUUID()}`,
      email: caller.email,
      firstName: 'Re-registered',
      lastName: 'Student',
      avatarUrl: null,
    });
    const replacement = await prisma.user.findUniqueOrThrow({
      where: {
        id: (await auth.authenticateAccessTokenSession(reRegistered.accessToken)).principal.id,
      },
    });
    expect(replacement.email).toBe(caller.email);
    expect(replacement.id).not.toBe(caller.id);
  });

  it('protects the last active administrator and the sole club organizer', async () => {
    const previouslyActiveAdmins = await prisma.user.findMany({
      where: { role: UserRole.ADMIN, isActive: true, deletedAt: null },
      select: { id: true },
    });
    await prisma.user.updateMany({
      where: { role: UserRole.ADMIN, isActive: true, deletedAt: null },
      data: { isActive: false },
    });
    try {
      const lastAdmin = await createSessionAccount(UserRole.ADMIN);
      await expect(
        privacy.deleteOwnAccount(lastAdmin.principal, lastAdmin.session, '127.0.0.1'),
      ).rejects.toThrow('The last active administrator cannot be deleted.');
    } finally {
      await prisma.user.updateMany({
        where: { id: { in: previouslyActiveAdmins.map(({ id }) => id) } },
        data: { isActive: true },
      });
    }

    const organizer = await createSessionAccount(UserRole.ORGANIZER);
    const { club } = await createClubAndEvent(organizer.id);
    await prisma.clubMembership.create({
      data: {
        clubId: club.id,
        userId: organizer.id,
        role: 'PRESIDENT',
        status: 'ACTIVE',
        joinedAt: new Date(),
      },
    });
    await expect(
      privacy.deleteOwnAccount(organizer.principal, organizer.session, '127.0.0.1'),
    ).rejects.toThrow('Transfer the club to another organizer before deletion.');
  });

  it('requires a distinct administrator to approve an admin-initiated deletion', async () => {
    const target = await createSessionAccount();
    const requester = await createSessionAccount(UserRole.ADMIN);
    const approver = await createSessionAccount(UserRole.ADMIN);
    await prisma.user.update({
      where: { id: target.id },
      data: { deletionRequestedAt: new Date() },
    });

    const deletionRequest = await privacy.createAdminDeletionRequest(
      requester.principal,
      requester.session,
      target.id,
      'User requested account removal.',
      '127.0.0.1',
    );
    expect(deletionRequest.status).toBe('PENDING');
    await expect(
      privacy.approveAdminDeletionRequest(
        requester.principal,
        requester.session,
        deletionRequest.id,
        'Approval by requester is invalid.',
        '127.0.0.1',
      ),
    ).rejects.toThrow('Account deletion request not found.');

    await expect(
      privacy.approveAdminDeletionRequest(
        approver.principal,
        approver.session,
        deletionRequest.id,
        'Independent administrator approval.',
        '127.0.0.1',
      ),
    ).resolves.toMatchObject({ status: 'COMPLETED' });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).toMatchObject({
      isActive: false,
      deletedAt: expect.any(Date),
    });
    expect(
      await prisma.auditLog.count({
        where: {
          entityId: target.id,
          action: { in: ['ADMIN_ACCOUNT_DELETION_REQUESTED', 'ADMIN_ACCOUNT_DELETION_APPROVED'] },
        },
      }),
    ).toBe(2);
  });

  it('serializes account deletion against RSVP creation without leaving an active attendee', async () => {
    const caller = await createSessionAccount();
    const organizer = await createSessionAccount(UserRole.ORGANIZER);
    const { event } = await createClubAndEvent(organizer.id);
    const outcomes = await Promise.allSettled([
      rsvps.rsvp(event.id, caller.id, false),
      privacy.deleteOwnAccount(caller.principal, caller.session, '127.0.0.1'),
    ]);
    expect(outcomes[1]?.status).toBe('fulfilled');
    const creation = outcomes[0];
    if (creation?.status === 'fulfilled') {
      expect(creation.value.status).toBe(RsvpStatus.GOING);
    } else if (creation?.status === 'rejected') {
      expect(creation.reason).toMatchObject({ status: 403 });
    } else {
      throw new Error('The concurrent RSVP attempt did not settle.');
    }
    const user = await prisma.user.findUniqueOrThrow({ where: { id: caller.id } });
    expect(user.deletedAt).toBeInstanceOf(Date);
    const activeRsvps = await prisma.rsvp.findMany({
      where: { eventId: event.id, userId: caller.id },
    });
    expect(activeRsvps).toHaveLength(0);
    const anonymousRsvps = await prisma.rsvp.count({
      where: {
        eventId: event.id,
        userId: null,
        status: { in: [RsvpStatus.GOING, RsvpStatus.WAITLISTED] },
      },
    });
    expect(anonymousRsvps).toBe(0);
  });

  it('serializes duplicate account deletions and writes the deletion audit once', async () => {
    const caller = await createSessionAccount();
    const outcomes = await Promise.allSettled([
      privacy.deleteOwnAccount(caller.principal, caller.session, '127.0.0.1'),
      privacy.deleteOwnAccount(caller.principal, caller.session, '127.0.0.1'),
    ]);
    expect(outcomes.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
    );
    expect(rejected?.reason).toMatchObject({
      message: expect.stringMatching(/Account not found|recent Google sign-in is required/i),
    });
    expect(
      await prisma.auditLog.count({
        where: { entityId: caller.id, action: 'USER_ACCOUNT_DELETED' },
      }),
    ).toBe(1);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: caller.id } })).toMatchObject({
      isActive: false,
      deletedAt: expect.any(Date),
    });
  });

  it('serializes deletion of one admin against demotion of the other', async () => {
    const previouslyActiveAdmins = await prisma.user.findMany({
      where: { role: UserRole.ADMIN, isActive: true, deletedAt: null },
      select: { id: true },
    });
    await prisma.user.updateMany({
      where: { role: UserRole.ADMIN, isActive: true, deletedAt: null },
      data: { isActive: false },
    });
    try {
      const deletingAdmin = await createSessionAccount(UserRole.ADMIN);
      const demotingAdmin = await createSessionAccount(UserRole.ADMIN);
      const outcomes = await Promise.allSettled([
        privacy.deleteOwnAccount(deletingAdmin.principal, deletingAdmin.session, '127.0.0.1'),
        admin.revokeAdminRole(
          deletingAdmin.principal,
          demotingAdmin.id,
          'Concurrent deletion and demotion test.',
          '127.0.0.1',
        ),
      ]);
      expect(outcomes.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.filter(({ status }) => status === 'rejected')).toHaveLength(1);
      expect(
        await prisma.user.count({
          where: {
            id: { in: [deletingAdmin.id, demotingAdmin.id] },
            role: UserRole.ADMIN,
            isActive: true,
            deletedAt: null,
          },
        }),
      ).toBe(1);
    } finally {
      await prisma.user.updateMany({
        where: { id: { in: previouslyActiveAdmins.map(({ id }) => id) } },
        data: { isActive: true },
      });
    }
  });

  it('runs idempotent bounded retention and preserves non-expired records', async () => {
    const user = await createSessionAccount();
    const organizer = await createSessionAccount(UserRole.ORGANIZER);
    const old = new Date(Date.now() - 400 * 24 * 60 * 60_000);
    const future = new Date(Date.now() + 24 * 60 * 60_000);
    const { event: oldEvent } = await createClubAndEvent(organizer.id, old);
    const oldRsvp = await prisma.rsvp.create({
      data: {
        eventId: oldEvent.id,
        userId: user.id,
        status: RsvpStatus.CHECKED_IN,
        checkedInAt: old,
        createdAt: old,
        updatedAt: old,
      },
    });
    const oldTicket = await prisma.ticket.create({
      data: {
        rsvpId: oldRsvp.id,
        ticketIdHash: createHash('sha256').update(randomUUID()).digest('hex'),
        expiresAt: new Date(old.getTime() + 1),
        createdAt: old,
        updatedAt: old,
      },
    });
    await prisma.checkIn.create({
      data: {
        ticketId: oldTicket.id,
        checkedInById: organizer.id,
        method: CheckInMethod.MANUAL,
        checkedInAt: old,
        createdAt: old,
        updatedAt: old,
      },
    });
    const oldTokenId = randomUUID();
    await prisma.refreshToken.create({
      data: {
        id: oldTokenId,
        userId: user.id,
        familyId: randomUUID(),
        tokenHash: randomBytes(32).toString('hex'),
        expiresAt: new Date(old.getTime() + 1),
        tokenVersion: 0,
        googleAuthenticatedAt: old,
        createdAt: old,
        updatedAt: old,
      },
    });
    const revokedTokenId = randomUUID();
    await prisma.refreshToken.create({
      data: {
        id: revokedTokenId,
        userId: user.id,
        familyId: randomUUID(),
        tokenHash: randomBytes(32).toString('hex'),
        expiresAt: future,
        revokedAt: old,
        tokenVersion: 0,
        googleAuthenticatedAt: old,
        createdAt: old,
        updatedAt: old,
      },
    });
    const expiredEndpoint = `https://push.example.test/${randomUUID()}`;
    const expiredSubscription = await prisma.pushSubscription.create({
      data: {
        userId: user.id,
        endpointHash: hashPushEndpoint(expiredEndpoint),
        endpoint: encryptPushSubscriptionField(expiredEndpoint, pushEncryptionKey),
        p256dh: encryptPushSubscriptionField(
          randomBytes(32).toString('base64url'),
          pushEncryptionKey,
        ),
        auth: encryptPushSubscriptionField(
          randomBytes(16).toString('base64url'),
          pushEncryptionKey,
        ),
        expiresAt: old,
        updatedAt: old,
      },
    });
    const validEndpoint = `https://push.example.test/${randomUUID()}`;
    const validSubscription = await prisma.pushSubscription.create({
      data: {
        userId: user.id,
        endpointHash: hashPushEndpoint(validEndpoint),
        endpoint: encryptPushSubscriptionField(validEndpoint, pushEncryptionKey),
        p256dh: encryptPushSubscriptionField(
          randomBytes(32).toString('base64url'),
          pushEncryptionKey,
        ),
        auth: encryptPushSubscriptionField(
          randomBytes(16).toString('base64url'),
          pushEncryptionKey,
        ),
        expiresAt: future,
      },
    });
    const oldNotification = await prisma.notification.create({
      data: {
        userId: user.id,
        type: NotificationType.EVENT_APPROVED,
        title: 'Old notification',
        body: 'Old notification body',
        createdAt: old,
        updatedAt: old,
      },
    });
    await prisma.notificationDelivery.create({
      data: {
        notificationId: oldNotification.id,
        channel: NotificationChannel.EMAIL,
        status: NotificationDeliveryStatus.SENT,
        sentAt: old,
        createdAt: old,
        updatedAt: old,
      },
    });
    await prisma.moderationReport.create({
      data: {
        reporterId: user.id,
        targetType: 'EVENT',
        targetId: oldEvent.id,
        reason: ModerationReportReason.OTHER,
        status: ModerationReportStatus.RESOLVED,
        resolutionAction: ModerationAction.DISMISS,
        resolvedById: organizer.id,
        createdAt: old,
        resolvedAt: old,
      },
    });
    await redis.set(`recommendations:user:${user.id}:cache`, 'derived');
    const counts = await retention.runBatch();
    expect(counts.refreshTokensDeleted).toBeGreaterThanOrEqual(2);
    expect(counts.notificationsDeleted).toBeGreaterThanOrEqual(1);
    expect(counts.pushSubscriptionsDeleted).toBeGreaterThanOrEqual(1);
    expect(counts.ticketsDeleted).toBeGreaterThanOrEqual(1);
    expect(counts.checkInsDeleted).toBeGreaterThanOrEqual(1);
    expect(counts.attendanceRowsAnonymized).toBeGreaterThanOrEqual(1);
    expect(counts.reportsDeleted).toBeGreaterThanOrEqual(1);
    expect(await prisma.refreshToken.findUnique({ where: { id: oldTokenId } })).toBeNull();
    expect(await prisma.refreshToken.findUnique({ where: { id: revokedTokenId } })).toBeNull();
    expect(
      await prisma.pushSubscription.findUnique({ where: { id: expiredSubscription.id } }),
    ).toBeNull();
    expect(
      await prisma.pushSubscription.findUnique({ where: { id: validSubscription.id } }),
    ).not.toBeNull();
    expect(await prisma.rsvp.findUniqueOrThrow({ where: { id: oldRsvp.id } })).toMatchObject({
      userId: null,
      status: RsvpStatus.CHECKED_IN,
    });
    const secondRun = await retention.runBatch();
    expect(secondRun.refreshTokensDeleted).toBe(0);
    expect(secondRun.notificationsDeleted).toBe(0);
    expect(secondRun.ticketsDeleted).toBe(0);
    expect(secondRun.reportsDeleted).toBe(0);
    expect(
      await prisma.auditLog.count({ where: { action: 'PRIVACY_RETENTION_BATCH_COMPLETED' } }),
    ).toBeGreaterThanOrEqual(2);
  });
});
