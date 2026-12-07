import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import webPush from 'web-push';
import { validateEnvironment } from './environment';

const jwtKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ticketKeys = generateKeyPairSync('ed25519');
const vapidKeys = webPush.generateVAPIDKeys();

function makeDatabaseUrl(
  username: string,
  password: string,
  sslMode: string | undefined = 'verify-full',
  sslRootCert = '/run/uneventful-tls/postgres-ca.pem',
): string {
  const url = new URL('postgresql://db:5432/uneventful');
  url.username = username;
  url.password = password;
  if (sslMode) {
    url.searchParams.set('sslmode', sslMode);
  }
  if (sslRootCert) {
    url.searchParams.set('sslrootcert', sslRootCert);
  }
  return url.toString();
}

const validEnvironment = {
  NODE_ENV: 'test',
  PORT: '3001',
  DATABASE_URL: 'postgresql://user:password@localhost:5432/uneventful',
  REDIS_URL: 'redis://:password@localhost:6379',
  OBJECT_STORAGE_BUCKET: 'uneventful-test-assets',
  OBJECT_STORAGE_REGION: 'us-east-1',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  GOOGLE_CALLBACK_URL: 'http://localhost:3001/api/v1/auth/google/callback',
  UNIVERSITY_EMAIL_DOMAIN: 'example.edu',
  CAMPUS_TIME_ZONE: 'America/New_York',
  WEB_ORIGIN: 'http://localhost:3000',
  SESSION_SECRET: 'a-test-session-secret-with-at-least-32-characters',
  JWT_PRIVATE_KEY_B64: Buffer.from('test-private-key').toString('base64'),
  JWT_PUBLIC_KEY_B64: Buffer.from('test-public-key').toString('base64'),
  JWT_KEY_ID: 'test-key',
  TICKET_SIGNING_PRIVATE_KEY_B64: Buffer.from('test-ticket-private-key').toString('base64'),
  TICKET_SIGNING_PUBLIC_KEY_B64: Buffer.from('test-ticket-public-key').toString('base64'),
  TICKET_SIGNING_KEY_ID: 'test-ticket-key',
  JWT_ISSUER: 'https://api.uneventful.test',
  JWT_AUDIENCE: 'uneventful-api',
  REFRESH_TOKEN_TTL_DAYS: '30',
};

const validProductionEnvironment = {
  ...validEnvironment,
  NODE_ENV: 'production',
  TRUST_PROXY_HOPS: '1',
  DATABASE_URL: makeDatabaseUrl(
    'uneventful_app',
    randomBytes(32).toString('hex'),
    'verify-full',
    '/run/uneventful-tls/postgres-ca.pem',
  ),
  DATABASE_TLS_CA_CERT_PATH: '/run/uneventful-tls/postgres-ca.pem',
  REDIS_URL: `rediss://:${randomBytes(32).toString('hex')}@redis:6379`,
  REDIS_TLS_CA_CERT_PATH: '/run/uneventful-tls/redis-ca.pem',
  GOOGLE_CLIENT_SECRET: randomBytes(32).toString('base64url'),
  GOOGLE_CALLBACK_URL: 'https://api.example.edu/api/v1/auth/google/callback',
  WEB_ORIGIN: 'https://campus.example.edu',
  JWT_ISSUER: 'https://api.example.edu',
  SESSION_SECRET: randomBytes(32).toString('base64url'),
  JWT_PRIVATE_KEY_B64: Buffer.from(
    jwtKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  ).toString('base64'),
  JWT_PUBLIC_KEY_B64: Buffer.from(
    jwtKeys.publicKey.export({ type: 'spki', format: 'pem' }),
  ).toString('base64'),
  TICKET_SIGNING_PRIVATE_KEY_B64: Buffer.from(
    ticketKeys.privateKey.export({ type: 'pkcs8', format: 'der' }),
  ).toString('base64'),
  TICKET_SIGNING_PUBLIC_KEY_B64: Buffer.from(
    ticketKeys.publicKey.export({ type: 'spki', format: 'der' }),
  ).toString('base64'),
  NOTIFICATION_EMAIL_PROVIDER: 'resend',
  NOTIFICATION_EMAIL_API_KEY: randomBytes(32).toString('base64url'),
  NOTIFICATION_EMAIL_FROM_ADDRESS: 'notifications@example.edu',
  NOTIFICATION_UNSUBSCRIBE_SECRET: randomBytes(32).toString('base64url'),
  WEB_PUSH_VAPID_PUBLIC_KEY: vapidKeys.publicKey,
  WEB_PUSH_VAPID_PRIVATE_KEY: vapidKeys.privateKey,
  WEB_PUSH_VAPID_SUBJECT: 'mailto:security@example.edu',
  PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64: randomBytes(32).toString('base64'),
  METRICS_BEARER_TOKEN: randomBytes(32).toString('base64url'),
};

describe('validateEnvironment', () => {
  it('parses valid configuration and coerces the port', () => {
    expect(validateEnvironment(validEnvironment).PORT).toBe(3001);
    expect(validateEnvironment(validEnvironment).RSVP_RATE_LIMIT_PER_MINUTE).toBe(10);
    expect(validateEnvironment(validEnvironment).CHECKIN_RATE_LIMIT_PER_MINUTE).toBe(120);
  });

  it.each(['development', 'test'] as const)(
    'keeps plaintext local data-store URLs valid in %s',
    (nodeEnv) => {
      const environment = validateEnvironment({ ...validEnvironment, NODE_ENV: nodeEnv });
      expect(new URL(environment.DATABASE_URL).protocol).toBe('postgresql:');
      expect(new URL(environment.REDIS_URL).protocol).toBe('redis:');
      expect(environment.DATABASE_TLS_CA_CERT_PATH).toBeUndefined();
      expect(environment.REDIS_TLS_CA_CERT_PATH).toBeUndefined();
    },
  );

  it('accepts a distinct previous push encryption key and rejects reuse of the current key', () => {
    const currentKey = randomBytes(32).toString('base64');
    const previousKey = randomBytes(32).toString('base64');
    expect(
      validateEnvironment({
        ...validProductionEnvironment,
        PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64: currentKey,
        PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64: previousKey,
      }).PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64,
    ).toBe(previousKey);

    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64: currentKey,
        PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64: currentKey,
      }),
    ).toThrow(/PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64/);

    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64: previousKey,
      }),
    ).toThrow(/PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64/);
  });

  it('fails when required keys are missing', () => {
    expect(() => validateEnvironment({ NODE_ENV: 'test' })).toThrow(/DATABASE_URL/);
  });

  it('reports invalid keys without exposing their values', () => {
    let message: string | undefined;

    try {
      validateEnvironment({
        ...validEnvironment,
        UNIVERSITY_EMAIL_DOMAIN: 'invalid domain',
        SESSION_SECRET: 'sensitive-test-value',
      });
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      message = error.message;
    }

    expect(message).toContain('UNIVERSITY_EMAIL_DOMAIN');
    expect(message).toContain('SESSION_SECRET');
    expect(message).not.toContain('sensitive-test-value');
  });

  it('requires HTTPS callback and web origins in production', () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        TRUST_PROXY_HOPS: '0',
      }),
    ).toThrow(/GOOGLE_CALLBACK_URL, WEB_ORIGIN/);
  });

  it('refuses production without a real email provider, unsubscribe key, and VAPID keys', () => {
    let message: string | undefined;
    try {
      validateEnvironment({
        ...validEnvironment,
        NODE_ENV: 'production',
        TRUST_PROXY_HOPS: '0',
        GOOGLE_CALLBACK_URL: 'https://api.example.edu/api/v1/auth/google/callback',
        WEB_ORIGIN: 'https://campus.example.edu',
        JWT_ISSUER: 'https://api.example.edu',
      });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      message = error.message;
    }

    expect(message).toContain('NOTIFICATION_EMAIL_PROVIDER');
    expect(message).toContain('NOTIFICATION_UNSUBSCRIBE_SECRET');
    expect(message).toContain('WEB_PUSH_VAPID_PUBLIC_KEY');
    expect(message).toContain('PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64');
    expect(message).not.toContain('test-session-secret');
  });

  it('requires a strong bearer token for the private metrics endpoint in production', () => {
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        METRICS_BEARER_TOKEN: undefined,
      }),
    ).toThrow(/METRICS_BEARER_TOKEN/);
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        METRICS_BEARER_TOKEN: 'short',
      }),
    ).toThrow(/METRICS_BEARER_TOKEN/);
  });

  it('requires Resend credentials when the real email adapter is selected', () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        NOTIFICATION_EMAIL_PROVIDER: 'resend',
      }),
    ).toThrow(/NOTIFICATION_EMAIL_API_KEY/);
    expect(
      validateEnvironment({
        ...validEnvironment,
        NOTIFICATION_EMAIL_PROVIDER: 'resend',
        NOTIFICATION_EMAIL_API_KEY: 'test-provider-key',
        NOTIFICATION_EMAIL_FROM_ADDRESS: 'notifications@example.edu',
      }).NOTIFICATION_EMAIL_PROVIDER,
    ).toBe('resend');
  });

  it('requires WEB_ORIGIN to be an origin rather than a path', () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        WEB_ORIGIN: 'http://localhost:3000/callback',
      }),
    ).toThrow(/WEB_ORIGIN/);
  });

  it('requires a valid IANA campus time zone', () => {
    expect(validateEnvironment(validEnvironment).CAMPUS_TIME_ZONE).toBe('America/New_York');
    expect(() =>
      validateEnvironment({ ...validEnvironment, CAMPUS_TIME_ZONE: 'Not/A_Timezone' }),
    ).toThrow(/CAMPUS_TIME_ZONE/);
  });

  it('requires valid object storage configuration', () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        OBJECT_STORAGE_BUCKET: 'Invalid Bucket',
      }),
    ).toThrow(/OBJECT_STORAGE_BUCKET/);
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        OBJECT_STORAGE_ENDPOINT: 'http://user:password@localhost:9000',
      }),
    ).toThrow(/OBJECT_STORAGE_ENDPOINT/);
  });

  it('accepts only the configured Google callback endpoint without redirects', () => {
    for (const callbackUrl of [
      'http://localhost:3001/api/v1/auth/other',
      'http://localhost:3001/api/v1/auth/google/callback?next=https://attacker.invalid',
      'http://user@localhost:3001/api/v1/auth/google/callback',
      'javascript://localhost/api/v1/auth/google/callback',
      'http://attacker.invalid/api/v1/auth/google/callback',
    ]) {
      expect(() =>
        validateEnvironment({
          ...validEnvironment,
          GOOGLE_CALLBACK_URL: callbackUrl,
        }),
      ).toThrow(/GOOGLE_CALLBACK_URL/);
    }
  });

  it('defaults trusted proxy hops to zero', () => {
    expect(validateEnvironment(validEnvironment).TRUST_PROXY_HOPS).toBe(0);
  });

  it('refuses production when TRUST_PROXY_HOPS is unset', () => {
    expect(() =>
      validateEnvironment({ ...validProductionEnvironment, TRUST_PROXY_HOPS: undefined }),
    ).toThrow(/TRUST_PROXY_HOPS/);
  });

  it('refuses the migration database role and passwordless Redis in production', () => {
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        DATABASE_URL: validProductionEnvironment.DATABASE_URL.replace(
          'uneventful_app',
          'uneventful_migrator',
        ),
      }),
    ).toThrow(/DATABASE_URL/);
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        REDIS_URL: 'redis://redis:6379',
      }),
    ).toThrow(/REDIS_URL/);
  });

  it.each(['E2E_TEST_AUTH_BYPASS', 'TEST_DATABASE_URL', 'RSVP_LOAD_TIMING'])(
    'refuses production when test-only flag %s is set',
    (flag) => {
      expect(() =>
        validateEnvironment({
          ...validProductionEnvironment,
          [flag]: '1',
        }),
      ).toThrow(flag);
    },
  );

  it.each([
    ['SESSION_SECRET', 'short'],
    ['JWT_PRIVATE_KEY_B64', 'short'],
    ['JWT_PUBLIC_KEY_B64', 'short'],
    ['TICKET_SIGNING_PRIVATE_KEY_B64', 'short'],
    ['TICKET_SIGNING_PUBLIC_KEY_B64', 'short'],
    ['GOOGLE_CLIENT_SECRET', 'short'],
    ['NOTIFICATION_UNSUBSCRIBE_SECRET', 'short'],
    ['NOTIFICATION_EMAIL_API_KEY', 'short'],
    ['WEB_PUSH_VAPID_PRIVATE_KEY', 'short'],
    ['PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64', 'short'],
    ['PUSH_SUBSCRIPTION_PREVIOUS_ENCRYPTION_KEY_B64', 'short'],
    ['METRICS_BEARER_TOKEN', 'short'],
  ])('refuses production when secret %s is shorter than its minimum', (key, value) => {
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        [key]: value,
      }),
    ).toThrow(key);
  });

  it.each([
    'SESSION_SECRET',
    'JWT_PRIVATE_KEY_B64',
    'JWT_PUBLIC_KEY_B64',
    'TICKET_SIGNING_PRIVATE_KEY_B64',
    'TICKET_SIGNING_PUBLIC_KEY_B64',
    'GOOGLE_CLIENT_SECRET',
    'NOTIFICATION_UNSUBSCRIBE_SECRET',
    'NOTIFICATION_EMAIL_API_KEY',
    'WEB_PUSH_VAPID_PRIVATE_KEY',
    'PUSH_SUBSCRIPTION_ENCRYPTION_KEY_B64',
    'METRICS_BEARER_TOKEN',
  ])('refuses an example placeholder in production secret %s', (key) => {
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        [key]: 'replace-this-placeholder',
      }),
    ).toThrow(key);
  });

  it.each([
    ['DATABASE_URL', makeDatabaseUrl('uneventful_app', 'short')],
    ['REDIS_URL', 'redis://:short@redis:6379'],
  ])('refuses a short production %s password', (key, value) => {
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        [key]: value,
      }),
    ).toThrow(key);
  });

  it.each([
    ['DATABASE_URL', makeDatabaseUrl('uneventful_app', 'replace-this-local-application-password')],
    ['REDIS_URL', 'redis://:replace-this-local-redis-password@redis:6379'],
  ])('refuses a placeholder production %s password', (key, value) => {
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        [key]: value,
      }),
    ).toThrow(key);
  });

  it('refuses production with a test auth bypass flag set', () => {
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        E2E_TEST_AUTH_BYPASS: '0',
      }),
    ).toThrow(/E2E_TEST_AUTH_BYPASS/);
  });

  it('rejects short secrets and sample placeholders in production', () => {
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        GOOGLE_CLIENT_SECRET: 'too-short',
      }),
    ).toThrow(/GOOGLE_CLIENT_SECRET/);
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        SESSION_SECRET: 'replace-this-local-session-secret',
      }),
    ).toThrow(/SESSION_SECRET/);
  });

  it('accepts properly provisioned production configuration', () => {
    expect(validateEnvironment(validProductionEnvironment).DATABASE_POOL_MAX).toBe(10);
  });

  it.each([
    [
      'DATABASE_URL',
      makeDatabaseUrl('uneventful_app', randomBytes(32).toString('hex')).replace(
        'sslmode=verify-full&',
        '',
      ),
    ],
    [
      'DATABASE_URL',
      makeDatabaseUrl(
        'uneventful_app',
        randomBytes(32).toString('hex'),
        'require',
        '/run/uneventful-tls/postgres-ca.pem',
      ),
    ],
    [
      'DATABASE_URL',
      makeDatabaseUrl(
        'uneventful_app',
        randomBytes(32).toString('hex'),
        'verify-full',
        '/run/uneventful-tls/wrong-ca.pem',
      ),
    ],
    ['REDIS_URL', `redis://:${randomBytes(32).toString('hex')}@redis:6379`],
  ])('refuses production data-store URL without verified TLS: %s', (key, value) => {
    expect(() =>
      validateEnvironment({
        ...validProductionEnvironment,
        [key]: value,
      }),
    ).toThrow(key);
  });

  it.each(['DATABASE_TLS_CA_CERT_PATH', 'REDIS_TLS_CA_CERT_PATH'])(
    'refuses production when CA path %s is missing',
    (key) => {
      expect(() =>
        validateEnvironment({
          ...validProductionEnvironment,
          [key]: undefined,
        }),
      ).toThrow(key);
    },
  );

  it('bounds database pool and Redis connection settings', () => {
    expect(validateEnvironment(validEnvironment)).toMatchObject({
      DATABASE_POOL_MAX: 10,
      DATABASE_POOL_IDLE_TIMEOUT_MS: 10_000,
      DATABASE_POOL_CONNECTION_TIMEOUT_MS: 15_000,
      REDIS_MAX_CLIENTS: 256,
      REDIS_CONNECT_TIMEOUT_MS: 5_000,
      REDIS_MAX_RETRIES_PER_REQUEST: 1,
    });
    expect(() => validateEnvironment({ ...validEnvironment, DATABASE_POOL_MAX: '101' })).toThrow(
      /DATABASE_POOL_MAX/,
    );
    expect(() => validateEnvironment({ ...validEnvironment, REDIS_MAX_CLIENTS: '9' })).toThrow(
      /REDIS_MAX_CLIENTS/,
    );
  });

  it('defaults the anonymous IP limit above the authenticated-user limit', () => {
    expect(validateEnvironment(validEnvironment).ANONYMOUS_RATE_LIMIT_PER_MINUTE).toBe(1200);
    expect(
      validateEnvironment({
        ...validEnvironment,
        ANONYMOUS_RATE_LIMIT_PER_MINUTE: '301',
      }).ANONYMOUS_RATE_LIMIT_PER_MINUTE,
    ).toBe(301);
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        ANONYMOUS_RATE_LIMIT_PER_MINUTE: '300',
      }),
    ).toThrow(/ANONYMOUS_RATE_LIMIT_PER_MINUTE/);
  });

  it('validates the RSVP rate limit and Redis URL protocol', () => {
    expect(
      validateEnvironment({ ...validEnvironment, RSVP_RATE_LIMIT_PER_MINUTE: '24' })
        .RSVP_RATE_LIMIT_PER_MINUTE,
    ).toBe(24);
    expect(() =>
      validateEnvironment({ ...validEnvironment, RSVP_RATE_LIMIT_PER_MINUTE: '121' }),
    ).toThrow(/RSVP_RATE_LIMIT_PER_MINUTE/);
    expect(() =>
      validateEnvironment({ ...validEnvironment, REDIS_URL: 'https://localhost' }),
    ).toThrow(/REDIS_URL/);
  });

  it('defaults OAuth IP limits to campus-NAT-friendly values and accepts overrides', () => {
    const defaults = validateEnvironment(validEnvironment);
    expect(defaults.GOOGLE_OAUTH_START_RATE_LIMIT_PER_15_MINUTES).toBe(1200);
    expect(defaults.GOOGLE_OAUTH_CALLBACK_RATE_LIMIT_PER_15_MINUTES).toBe(1200);
    expect(
      validateEnvironment({
        ...validEnvironment,
        GOOGLE_OAUTH_START_RATE_LIMIT_PER_15_MINUTES: '1800',
        GOOGLE_OAUTH_CALLBACK_RATE_LIMIT_PER_15_MINUTES: '2400',
      }),
    ).toMatchObject({
      GOOGLE_OAUTH_START_RATE_LIMIT_PER_15_MINUTES: 1800,
      GOOGLE_OAUTH_CALLBACK_RATE_LIMIT_PER_15_MINUTES: 2400,
    });
  });

  it('requires the previous JWT key ID and public key to be configured together', () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        JWT_PREVIOUS_KEY_ID: 'previous-key',
      }),
    ).toThrow(/JWT_PREVIOUS_KEY_ID/);
  });

  it('treats empty optional rotation values as unset', () => {
    const config = validateEnvironment({
      ...validEnvironment,
      JWT_PREVIOUS_KEY_ID: '',
      JWT_PREVIOUS_PUBLIC_KEY_B64: '',
      TICKET_SIGNING_PREVIOUS_KEY_ID: '',
      TICKET_SIGNING_PREVIOUS_PUBLIC_KEY_B64: '',
    });

    expect(config.JWT_PREVIOUS_KEY_ID).toBeUndefined();
    expect(config.JWT_PREVIOUS_PUBLIC_KEY_B64).toBeUndefined();
    expect(config.TICKET_SIGNING_PREVIOUS_KEY_ID).toBeUndefined();
    expect(config.TICKET_SIGNING_PREVIOUS_PUBLIC_KEY_B64).toBeUndefined();
  });

  it('rejects duplicate current and previous JWT key IDs', () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        JWT_PREVIOUS_KEY_ID: 'test-key',
        JWT_PREVIOUS_PUBLIC_KEY_B64: Buffer.from('previous-public-key').toString('base64'),
      }),
    ).toThrow(/JWT_PREVIOUS_KEY_ID/);
  });

  it('requires previous ticket key metadata as a distinct pair', () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        TICKET_SIGNING_PREVIOUS_KEY_ID: 'previous-ticket-key',
      }),
    ).toThrow(/TICKET_SIGNING_PREVIOUS_KEY_ID/);
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        TICKET_SIGNING_PREVIOUS_KEY_ID: 'test-ticket-key',
        TICKET_SIGNING_PREVIOUS_PUBLIC_KEY_B64:
          Buffer.from('previous-public-key').toString('base64'),
      }),
    ).toThrow(/TICKET_SIGNING_PREVIOUS_KEY_ID/);
  });
});
