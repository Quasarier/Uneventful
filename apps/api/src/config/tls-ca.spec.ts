import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getRedisCaCertificate, loadTlsCaCertificate } from './tls-ca';

describe('loadTlsCaCertificate', () => {
  it('refuses a missing CA path', () => {
    expect(() => loadTlsCaCertificate(undefined, 'DATABASE_TLS_CA_CERT_PATH')).toThrow(
      /DATABASE_TLS_CA_CERT_PATH/,
    );
  });

  it('refuses a configured CA file that is missing', () => {
    const missingPath = join(tmpdir(), `uneventful-missing-ca-${randomUUID()}.pem`);
    expect(() => loadTlsCaCertificate(missingPath, 'DATABASE_TLS_CA_CERT_PATH')).toThrow(
      /readable CA certificate bundle/,
    );
  });

  it('refuses a configured file that does not contain a valid CA certificate', () => {
    const directory = mkdtempSync(join(tmpdir(), 'uneventful-invalid-ca-'));
    const invalidPath = join(directory, 'ca.pem');
    try {
      // The path is created inside a fresh, test-owned temporary directory.
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      writeFileSync(invalidPath, 'not a certificate');
      expect(() => loadTlsCaCertificate(invalidPath, 'DATABASE_TLS_CA_CERT_PATH')).toThrow(
        /valid PEM CA certificate bundle/,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('getRedisCaCertificate', () => {
  it('requires an explicit CA for production rediss connections', () => {
    expect(() => getRedisCaCertificate('rediss://redis:6379', 'production', undefined)).toThrow(
      /REDIS_TLS_CA_CERT_PATH/,
    );
    expect(getRedisCaCertificate('rediss://redis:6379', 'production', 'valid CA bundle')).toBe(
      'valid CA bundle',
    );
  });

  it.each(['development', 'test'] as const)(
    'leaves non-production plaintext Redis connections unchanged in %s',
    (nodeEnv) => {
      expect(getRedisCaCertificate('redis://localhost:6379', nodeEnv, undefined)).toBeUndefined();
    },
  );
});
