import type { PrismaClient } from '../../generated/prisma/client';
import { ServiceUnavailableException } from '@nestjs/common';
import {
  decryptPushSubscriptionField,
  encryptPushSubscriptionField,
  hashPushEndpoint,
} from './push-subscription-crypto';

const BATCH_SIZE = 500;
const INITIAL_CURSOR = '00000000-0000-0000-0000-000000000000';

interface LegacySubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface EncryptedSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export function reencryptPushSubscriptionRecord(
  row: EncryptedSubscription,
  oldKey: string,
  newKey: string,
): Omit<EncryptedSubscription, 'id'> | null {
  if (isEncryptedWithKey(row, newKey)) return null;
  const endpoint = decryptPushSubscriptionField(row.endpoint, oldKey);
  const p256dh = decryptPushSubscriptionField(row.p256dh, oldKey);
  const auth = decryptPushSubscriptionField(row.auth, oldKey);
  return {
    endpoint: encryptPushSubscriptionField(endpoint, newKey),
    p256dh: encryptPushSubscriptionField(p256dh, newKey),
    auth: encryptPushSubscriptionField(auth, newKey),
  };
}

function isEncryptedWithKey(row: EncryptedSubscription, key: string): boolean {
  if (
    !row.endpoint.startsWith('enc:v1:') ||
    !row.p256dh.startsWith('enc:v1:') ||
    !row.auth.startsWith('enc:v1:')
  ) {
    return false;
  }
  try {
    decryptPushSubscriptionField(row.endpoint, key);
    decryptPushSubscriptionField(row.p256dh, key);
    decryptPushSubscriptionField(row.auth, key);
    return true;
  } catch (error) {
    if (error instanceof ServiceUnavailableException) return false;
    throw error;
  }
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

export async function reencryptPushSubscriptions(
  prisma: PrismaClient,
  oldKey: string,
  newKey: string,
  dryRun = false,
): Promise<number> {
  if (Buffer.from(oldKey, 'base64').equals(Buffer.from(newKey, 'base64'))) {
    throw new Error('Old and new push-subscription encryption keys must differ.');
  }

  let changedCount = 0;
  let cursor = INITIAL_CURSOR;
  while (true) {
    const processBatch = async (
      query: (cursorId: string) => Promise<EncryptedSubscription[]>,
      update?: (
        row: EncryptedSubscription,
        encrypted: Omit<EncryptedSubscription, 'id'>,
      ) => Promise<unknown>,
    ): Promise<EncryptedSubscription[]> => {
      const rows = await query(cursor);
      for (const row of rows) {
        const encrypted = reencryptPushSubscriptionRecord(row, oldKey, newKey);
        if (encrypted) {
          if (update) await update(row, encrypted);
          changedCount += 1;
        }
      }
      return rows;
    };

    const rows = dryRun
      ? await processBatch(
          (cursorId) =>
            prisma.$queryRaw<EncryptedSubscription[]>`
            SELECT "id", "endpoint", "p256dh", "auth"
            FROM "push_subscriptions"
            WHERE "endpoint" LIKE 'enc:v1:%' AND "id" > ${cursorId}::uuid
            ORDER BY "id"
            LIMIT ${BATCH_SIZE}
          `,
        )
      : await prisma.$transaction((transaction) =>
          processBatch(
            (cursorId) =>
              transaction.$queryRaw<EncryptedSubscription[]>`
                SELECT "id", "endpoint", "p256dh", "auth"
                FROM "push_subscriptions"
                WHERE "endpoint" LIKE 'enc:v1:%' AND "id" > ${cursorId}::uuid
                ORDER BY "id"
                LIMIT ${BATCH_SIZE}
                FOR UPDATE
              `,
            (row, encrypted) =>
              transaction.pushSubscription.update({
                where: { id: row.id },
                data: encrypted,
              }),
          ),
        );

    const lastRow = rows.at(-1);
    if (!lastRow || rows.length < BATCH_SIZE) return changedCount;
    cursor = lastRow.id;
  }
}
