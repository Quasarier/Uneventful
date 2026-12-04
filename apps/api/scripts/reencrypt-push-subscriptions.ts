import { config as loadDotenv } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import {
  pushSubscriptionEncryptionKeySchema,
  validateEnvironment,
} from '../src/config/environment';
import { getDatabaseTlsOptions } from '../src/database/prisma.service';
import { loadTlsCaCertificate } from '../src/config/tls-ca';
import { reencryptPushSubscriptions } from '../src/notifications/push-subscription-migration';
import { z } from 'zod';

async function main(): Promise<void> {
  loadDotenv();
  const args = process.argv.slice(2);
  if (args.some((argument) => argument !== '--dry-run' && argument !== '--apply')) {
    throw new Error('Usage: reencrypt-push-subscriptions.ts [--dry-run | --apply].');
  }
  if (args.includes('--dry-run') && args.includes('--apply')) {
    throw new Error('Choose either --dry-run or --apply.');
  }
  const environment = validateEnvironment(process.env);
  const databaseUrl = z.string().url().parse(environment.DATABASE_URL);
  const oldKey = pushSubscriptionEncryptionKeySchema.parse(
    process.env.PUSH_SUBSCRIPTION_OLD_ENCRYPTION_KEY_B64,
  );
  const newKey = pushSubscriptionEncryptionKeySchema.parse(
    process.env.PUSH_SUBSCRIPTION_NEW_ENCRYPTION_KEY_B64,
  );
  const dryRun = !args.includes('--apply');
  const databaseCa =
    environment.NODE_ENV === 'production'
      ? loadTlsCaCertificate(environment.DATABASE_TLS_CA_CERT_PATH, 'DATABASE_TLS_CA_CERT_PATH')
      : undefined;
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: databaseUrl,
      ssl: getDatabaseTlsOptions(environment.NODE_ENV, databaseCa),
      max: 1,
    }),
  });
  try {
    const count = await reencryptPushSubscriptions(prisma, oldKey, newKey, dryRun);
    process.stdout.write(
      dryRun
        ? `Dry run: ${count} push-subscription records need re-encryption.\n`
        : `Re-encrypted ${count} push-subscription records.\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (process.env.NODE_ENV !== 'test') {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `Push-subscription key rotation failed (${error instanceof Error ? error.name : 'unknown error'}).\n`,
    );
    process.exitCode = 1;
  });
}
