import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { z } from 'zod';
import {
  pushSubscriptionEncryptionKeySchema,
  validateEnvironment,
} from '../src/config/environment';
import { getDatabaseTlsOptions } from '../src/database/prisma.service';
import { loadTlsCaCertificate } from '../src/config/tls-ca';
import { encryptLegacyPushSubscriptions } from '../src/notifications/push-subscription-migration';

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  if (process.argv.slice(2).some((argument) => argument !== '--dry-run')) {
    throw new Error('Usage: encrypt-push-subscriptions.ts [--dry-run].');
  }
  const nodeEnv = process.env.NODE_ENV === 'production' ? 'production' : 'test';
  const databaseUrl = z.string().url().parse(process.env.DATABASE_URL);
  const databaseCa =
    nodeEnv === 'production'
      ? loadTlsCaCertificate(
          validateEnvironment(process.env).DATABASE_TLS_CA_CERT_PATH,
          'DATABASE_TLS_CA_CERT_PATH',
        )
      : undefined;
  const encryptionKey = pushSubscriptionEncryptionKeySchema.parse(
    process.env.PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64,
  );

  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: databaseUrl,
      ssl: getDatabaseTlsOptions(nodeEnv, databaseCa),
    }),
  });
  try {
    const count = await encryptLegacyPushSubscriptions(prisma, encryptionKey, dryRun);
    process.stdout.write(
      dryRun
        ? `Dry run: ${count} legacy push-subscription records would be encrypted.\n`
        : `Encrypted ${count} legacy push-subscription records.\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Push-subscription encryption failed (${error instanceof Error ? error.name : 'unknown error'}).\n`,
  );
  process.exitCode = 1;
});
