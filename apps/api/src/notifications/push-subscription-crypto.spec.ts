import { describe, expect, it } from 'vitest';
import {
  decryptPushSubscriptionField,
  encryptPushSubscriptionField,
  hashPushEndpoint,
} from './push-subscription-crypto';

const encryptionKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

describe('push subscription encryption', () => {
  it('encrypts subscription fields at rest and decrypts only with the configured key', () => {
    const plaintext = 'https://push.example.edu/subscription-secret';
    const encrypted = encryptPushSubscriptionField(plaintext, encryptionKey);

    expect(encrypted).toMatch(/^enc:v1:/);
    expect(encrypted).not.toContain(plaintext);
    expect(decryptPushSubscriptionField(encrypted, encryptionKey)).toBe(plaintext);
    expect(() =>
      decryptPushSubscriptionField(encrypted, 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE='),
    ).toThrow('Push subscription data is unavailable.');
  });

  it('uses a stable endpoint hash and supports reads during the explicit legacy migration', () => {
    const endpoint = 'https://push.example.edu/subscription-secret';
    const encrypted = encryptPushSubscriptionField(endpoint, encryptionKey);

    expect(hashPushEndpoint(endpoint)).toBe(hashPushEndpoint(endpoint));
    expect(hashPushEndpoint(endpoint)).not.toContain(endpoint);
    expect(decryptPushSubscriptionField(encrypted, encryptionKey)).toBe(endpoint);
    expect(decryptPushSubscriptionField('legacy-value', encryptionKey)).toBe('legacy-value');
  });
});
