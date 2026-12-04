import { config as loadDotenv } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../generated/prisma/client';
import { createClient } from 'redis';
import { validateEnvironment } from '../src/config/environment';
import { getDatabaseTlsOptions } from '../src/database/prisma.service';
import { getRedisCaCertificate, loadTlsCaCertificate } from '../src/config/tls-ca';
import { SESSION_REVOCATION_CHANNEL } from '../src/auth/auth-rate-limit.service';

interface RevocationTransaction {
  refreshToken: {
    count(args: Prisma.RefreshTokenCountArgs): Promise<number>;
    updateMany(args: Prisma.RefreshTokenUpdateManyArgs): Promise<{ count: number }>;
  };
  user: {
    count(args?: Prisma.UserCountArgs): Promise<number>;
    updateMany(args: Prisma.UserUpdateManyArgs): Promise<{ count: number }>;
  };
  auditLog: {
    create(args: Prisma.AuditLogCreateArgs): Promise<unknown>;
  };
}

interface RevocationStore {
  $transaction(
    callback: (transaction: RevocationTransaction) => Promise<RevocationResult>,
  ): Promise<RevocationResult>;
}

interface RevocationPublisher {
  publish(channel: string, message: string): Promise<number>;
}

export interface RevocationResult {
  revokedRefreshTokens: number;
  tokenVersionsIncremented: number;
}

export function assertForceLogoutInvocation(
  args: string[],
  configuredDatabaseUrl: string,
  expectedDatabaseUrl: string | undefined,
): void {
  if (
    !args.includes('--confirm-force-logout-all') ||
    !expectedDatabaseUrl ||
    expectedDatabaseUrl !== configuredDatabaseUrl
  ) {
    throw new Error(
      'Explicit confirmation and an exact configured database URL match are required.',
    );
  }
}

export async function revokeAllSessions(
  store: RevocationStore,
  publisher: RevocationPublisher,
  now = new Date(),
): Promise<RevocationResult> {
  const result = await store.$transaction(async (transaction) => {
    const [activeRefreshTokens, users] = await Promise.all([
      transaction.refreshToken.count({ where: { revokedAt: null } }),
      transaction.user.count(),
    ]);
    const [revoked, updated] = await Promise.all([
      transaction.refreshToken.updateMany({
        where: { revokedAt: null },
        data: { revokedAt: now },
      }),
      transaction.user.updateMany({ data: { tokenVersion: { increment: 1 } } }),
    ]);
    await transaction.auditLog.create({
      data: {
        action: 'security.force_logout_all',
        entityType: 'session',
        reason: 'Operator initiated global session revocation.',
        beforeValues: { activeRefreshTokens, users },
        afterValues: {
          revokedRefreshTokens: revoked.count,
          tokenVersionsIncremented: updated.count,
        },
      },
    });
    return {
      revokedRefreshTokens: revoked.count,
      tokenVersionsIncremented: updated.count,
    };
  });

  await publisher.publish(SESSION_REVOCATION_CHANNEL, JSON.stringify({ all: true }));
  return result;
}

async function main(): Promise<void> {
  loadDotenv();
  const environment = validateEnvironment(process.env);
  const databaseCa =
    environment.NODE_ENV === 'production'
      ? loadTlsCaCertificate(environment.DATABASE_TLS_CA_CERT_PATH, 'DATABASE_TLS_CA_CERT_PATH')
      : undefined;
  const redisCa =
    environment.NODE_ENV === 'production'
      ? loadTlsCaCertificate(environment.REDIS_TLS_CA_CERT_PATH, 'REDIS_TLS_CA_CERT_PATH')
      : undefined;
  const redisTls = getRedisCaCertificate(environment.REDIS_URL, environment.NODE_ENV, redisCa);
  assertForceLogoutInvocation(
    process.argv.slice(2),
    environment.DATABASE_URL,
    process.env.FORCE_LOGOUT_EXPECTED_DATABASE_URL,
  );

  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: environment.DATABASE_URL,
      ssl: getDatabaseTlsOptions(environment.NODE_ENV, databaseCa),
      max: 1,
      idleTimeoutMillis: environment.DATABASE_POOL_IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: environment.DATABASE_POOL_CONNECTION_TIMEOUT_MS,
    }),
  });
  const redis = createClient({
    url: environment.REDIS_URL,
    socket: {
      ...(new URL(environment.REDIS_URL).protocol === 'rediss:'
        ? { tls: true, rejectUnauthorized: true, ...(redisTls ? { ca: redisTls } : {}) }
        : {}),
    },
  });
  try {
    await redis.connect();
    await redis.ping();
    const result = await revokeAllSessions(prisma, redis);
    process.stdout.write(
      `Global logout completed: ${result.revokedRefreshTokens} refresh tokens revoked; ${result.tokenVersionsIncremented} user token versions incremented.\n`,
    );
  } finally {
    await Promise.all([prisma.$disconnect(), redis.quit()]);
  }
}

if (process.env.NODE_ENV !== 'test') {
  void main().catch(() => {
    console.error('Global logout failed. Check service availability and operator configuration.');
    process.exitCode = 1;
  });
}
