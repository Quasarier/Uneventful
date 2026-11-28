import type { PrismaClient } from '../../generated/prisma/client';
import { encryptPushSubscriptionField, hashPushEndpoint } from './push-subscription-crypto';

const BATCH_SIZE = 500;

interface LegacySubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export async function encryptLegacyPushSubscriptions(
  prisma: PrismaClient,
  encryptionKey: string,
  dryRun = false,
): Promise<number> {
  if (dryRun) {
    const pending = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::integer AS "count"
      FROM "push_subscriptions"
      WHERE "endpoint" NOT LIKE 'enc:v1:%'
    `;
    return pending[0]?.count ?? 0;
  }

  let encryptedCount = 0;
  while (true) {
    const batchCount = await prisma.$transaction(async (transaction) => {
      const rows = await transaction.$queryRaw<LegacySubscription[]>`
        SELECT "id", "endpoint", "p256dh", "auth"
        FROM "push_subscriptions"
        WHERE "endpoint" NOT LIKE 'enc:v1:%'
        ORDER BY "id"
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED
      `;
      for (const row of rows) {
        await transaction.pushSubscription.update({
          where: { id: row.id },
          data: {
            endpointHash: hashPushEndpoint(row.endpoint),
            endpoint: encryptPushSubscriptionField(row.endpoint, encryptionKey),
            p256dh: encryptPushSubscriptionField(row.p256dh, encryptionKey),
            auth: encryptPushSubscriptionField(row.auth, encryptionKey),
          },
        });
      }
      return rows.length;
    });
    encryptedCount += batchCount;
    if (batchCount < BATCH_SIZE) return encryptedCount;
  }
}
