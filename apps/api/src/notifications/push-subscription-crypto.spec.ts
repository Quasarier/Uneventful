import { describe, expect, it } from 'vitest';
import { ConfigService } from '@nestjs/config';
import type { Environment } from '../config/environment';
import {
  decryptPushSubscriptionField,
  encryptPushSubscriptionField,
  hashPushEndpoint,
  PushSubscriptionCryptoService,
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

  it.each([1, 4, 8])('rejects an authentication tag truncated to %i bytes', (tagLength) => {
    const encrypted = encryptPushSubscriptionField('subscription value', encryptionKey);
    const [iv, tag, ciphertext] = encrypted.slice('enc:v1:'.length).split(':');
    const truncatedTag = Buffer.from(tag ?? '', 'base64url')
      .subarray(0, tagLength)
      .toString('base64url');

    expect(() =>
      decryptPushSubscriptionField(`enc:v1:${iv}:${truncatedTag}:${ciphertext}`, encryptionKey),
    ).toThrow('Push subscription data is unavailable.');
  });

  it('rejects modified ciphertext and IV while preserving legacy 16-byte-tag data', () => {
    const encrypted = encryptPushSubscriptionField('subscription value', encryptionKey);
    const [iv, tag, ciphertext] = encrypted.slice('enc:v1:'.length).split(':');
    const modifiedCiphertext = Buffer.from(ciphertext ?? '', 'base64url');
    modifiedCiphertext[0] = (modifiedCiphertext[0] ?? 0) ^ 1;
    const modifiedIv = Buffer.from(iv ?? '', 'base64url');
    modifiedIv[0] = (modifiedIv[0] ?? 0) ^ 1;

    expect(() =>
      decryptPushSubscriptionField(
        `enc:v1:${iv}:${tag}:${modifiedCiphertext.toString('base64url')}`,
        encryptionKey,
      ),
    ).toThrow('Push subscription data is unavailable.');
    expect(() =>
      decryptPushSubscriptionField(
        `enc:v1:${modifiedIv.toString('base64url')}:${tag}:${ciphertext}`,
        encryptionKey,
      ),
    ).toThrow('Push subscription data is unavailable.');
    expect(
      decryptPushSubscriptionField(
        'enc:v1:AQEBAQEBAQEBAQEB:Sl2Zh3hWV5taP8-P3WRY1A:EDiqGQ7gFppCxZHkyEwOAMwRhTRhxlZff910wouK35g',
        encryptionKey,
      ),
    ).toBe('existing subscription ciphertext');
  });

  it('uses a stable endpoint hash and supports reads during the explicit legacy migration', () => {
    const endpoint = 'https://push.example.edu/subscription-secret';
    const encrypted = encryptPushSubscriptionField(endpoint, encryptionKey);

    expect(hashPushEndpoint(endpoint)).toBe(hashPushEndpoint(endpoint));
    expect(hashPushEndpoint(endpoint)).not.toContain(endpoint);
    expect(decryptPushSubscriptionField(encrypted, encryptionKey)).toBe(endpoint);
    expect(decryptPushSubscriptionField('legacy-value', encryptionKey)).toBe('legacy-value');
  });

  it('reads with the previous key during rotation and encrypts new values with the current key', () => {
    const previousKey = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
    const currentKey = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=';
    const config = {
      get: (name: string) =>
        name === 'PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64'
          ? currentKey
          : name === 'PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64'
            ? previousKey
            : undefined,
    } as ConfigService<Environment, true>;
    const service = new PushSubscriptionCryptoService(config);
    const previousCiphertext = encryptPushSubscriptionField('old-key-value', previousKey);

    expect(service.decrypt(previousCiphertext)).toBe('old-key-value');
    expect(decryptPushSubscriptionField(service.encrypt('new-key-value'), currentKey)).toBe(
      'new-key-value',
    );
  });
});
