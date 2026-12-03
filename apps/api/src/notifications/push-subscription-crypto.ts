import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Environment } from '../config/environment';

const PREFIX = 'enc:v1:';
const AUTH_TAG_LENGTH = 16;

export function hashPushEndpoint(endpoint: string): string {
  return createHash('sha256').update(endpoint, 'utf8').digest('hex');
}

export function encryptPushSubscriptionField(value: string, keyB64: string): string {
  const key = Buffer.from(keyB64, 'base64');
  if (key.length !== 32) {
    throw new ServiceUnavailableException('Push subscription encryption is unavailable.');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_LENGTH });
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `${PREFIX}${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function decryptPushSubscriptionField(value: string, keyB64: string): string {
  if (!value.startsWith(PREFIX)) {
    return value;
  }
  const key = Buffer.from(keyB64, 'base64');
  const [ivPart, tagPart, ciphertextPart, extraPart] = value.slice(PREFIX.length).split(':');
  if (key.length !== 32 || !ivPart || !tagPart || ciphertextPart === undefined || extraPart) {
    throw new ServiceUnavailableException('Push subscription data is unavailable.');
  }
  const authTag = Buffer.from(tagPart, 'base64url');
  if (authTag.length !== AUTH_TAG_LENGTH) {
    throw new ServiceUnavailableException('Push subscription data is unavailable.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivPart, 'base64url'), {
      authTagLength: AUTH_TAG_LENGTH,
    });
    decipher.setAuthTag(authTag);
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextPart, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new ServiceUnavailableException('Push subscription data is unavailable.');
  }
}

@Injectable()
export class PushSubscriptionCryptoService {
  constructor(private readonly config: ConfigService<Environment, true>) {}

  hashEndpoint(endpoint: string): string {
    return hashPushEndpoint(endpoint);
  }

  encrypt(value: string): string {
    const key = this.config.get('PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64', { infer: true });
    if (!key) {
      throw new ServiceUnavailableException('Push subscription encryption is unavailable.');
    }
    return encryptPushSubscriptionField(value, key);
  }

  decrypt(value: string): string {
    const key = this.config.get('PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64', { infer: true });
    const previousKey = this.config.get('PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64', {
      infer: true,
    });
    if (!key && !previousKey && value.startsWith(PREFIX)) {
      throw new ServiceUnavailableException('Push subscription data is unavailable.');
    }
    if (!value.startsWith(PREFIX)) return value;
    if (key) {
      try {
        return decryptPushSubscriptionField(value, key);
      } catch (error) {
        if (!previousKey) throw error;
      }
    }
    if (previousKey) return decryptPushSubscriptionField(value, previousKey);
    throw new ServiceUnavailableException('Push subscription data is unavailable.');
  }
}
