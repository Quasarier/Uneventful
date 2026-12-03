import { describe, expect, it } from 'vitest';
import {
  decryptPushSubscriptionField,
  encryptPushSubscriptionField,
} from './push-subscription-crypto';
import { reencryptPushSubscriptionRecord } from './push-subscription-migration';

const oldKey = Buffer.alloc(32, 0x11).toString('base64');
const newKey = Buffer.alloc(32, 0x22).toString('base64');

describe('push subscription key rotation', () => {
  it('re-encrypts all fields with the new key and is idempotent', () => {
    const record = {
      id: '00000000-0000-4000-8000-000000000001',
      endpoint: encryptPushSubscriptionField('https://push.example.edu/endpoint', oldKey),
      p256dh: encryptPushSubscriptionField('public-key-material', oldKey),
      auth: encryptPushSubscriptionField('auth-secret', oldKey),
    };

    const reencrypted = reencryptPushSubscriptionRecord(record, oldKey, newKey);
    expect(reencrypted).not.toBeNull();
    expect(decryptPushSubscriptionField(reencrypted?.endpoint ?? '', newKey)).toBe(
      'https://push.example.edu/endpoint',
    );
    expect(decryptPushSubscriptionField(reencrypted?.p256dh ?? '', newKey)).toBe(
      'public-key-material',
    );
    expect(decryptPushSubscriptionField(reencrypted?.auth ?? '', newKey)).toBe('auth-secret');

    const rotatedRecord = { ...record, ...reencrypted };
    expect(reencryptPushSubscriptionRecord(rotatedRecord, oldKey, newKey)).toBeNull();
  });
});
