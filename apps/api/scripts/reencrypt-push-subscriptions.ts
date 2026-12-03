import { config as loadDotenv } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { pushSubscriptionEncryptionKeySchema } from '../src/config/environment';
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
  const databaseUrl = z.string().url().parse(process.env.DATABASE_URL);
  const oldKey = pushSubscriptionEncryptionKeySchema.parse(
    process.env.PUSH_SUBSCRIPTION_OLD_ENCRYPTION_KEY_B64,
  );
  const newKey = pushSubscriptionEncryptionKeySchema.parse(
    process.env.PUSH_SUBSCRIPTION_NEW_ENCRYPTION_KEY_B64,
  );
  const dryRun = !args.includes('--apply');
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl, max: 1 }),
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
