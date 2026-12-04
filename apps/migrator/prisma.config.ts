import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, env } from 'prisma/config';

function validateMigrationTlsUrl(): void {
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  const caPath = process.env.DATABASE_TLS_CA_CERT_PATH;
  if (!migrationUrl || !caPath) {
    throw new Error('MIGRATION_DATABASE_URL and DATABASE_TLS_CA_CERT_PATH are required.');
  }

  const url = new URL(migrationUrl);
  if (
    url.searchParams.get('sslmode') !== 'verify-full' ||
    url.searchParams.get('sslrootcert') !== caPath
  ) {
    throw new Error('MIGRATION_DATABASE_URL must use verified TLS and the configured CA path.');
  }

  let bundle: string;
  try {
    // This path comes from trusted migration-job configuration, never request input.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    bundle = readFileSync(caPath, 'utf8');
  } catch {
    throw new Error('DATABASE_TLS_CA_CERT_PATH must reference a readable CA bundle.');
  }
  const certificates = [
    ...bundle.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g),
  ];
  try {
    if (certificates.length === 0 || certificates.some(([pem]) => !new X509Certificate(pem).ca)) {
      throw new Error('Not a CA bundle.');
    }
  } catch {
    throw new Error('DATABASE_TLS_CA_CERT_PATH must reference a valid PEM CA bundle.');
  }
}

if (process.env.NODE_ENV === 'production') {
  validateMigrationTlsUrl();
}

export default defineConfig({
  schema: '../api/prisma/schema.prisma',
  migrations: {
    path: '../api/prisma/migrations',
  },
  datasource: {
    url: env('MIGRATION_DATABASE_URL'),
  },
});
