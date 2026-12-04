import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { defineConfig, env } from 'prisma/config';
import { loadTlsCaCertificate } from './src/config/tls-ca';

if (process.env.CI !== 'true') {
  loadEnv({ path: resolve(process.cwd(), '../../.env') });
}

const shadowDatabaseUrl = process.env.SHADOW_DATABASE_URL;

function validateMigrationTlsUrl(name: string, value: string | undefined): void {
  const caPath = process.env.DATABASE_TLS_CA_CERT_PATH;
  if (!value || !caPath) {
    throw new Error(`${name} and DATABASE_TLS_CA_CERT_PATH are required in production.`);
  }

  const url = new URL(value);
  if (
    url.searchParams.get('sslmode') !== 'verify-full' ||
    url.searchParams.get('sslrootcert') !== caPath
  ) {
    throw new Error(`${name} must use sslmode=verify-full and the configured database CA path.`);
  }
  loadTlsCaCertificate(caPath, 'DATABASE_TLS_CA_CERT_PATH');
}

if (process.env.NODE_ENV === 'production') {
  validateMigrationTlsUrl('MIGRATION_DATABASE_URL', process.env.MIGRATION_DATABASE_URL);
  if (shadowDatabaseUrl) {
    validateMigrationTlsUrl('SHADOW_DATABASE_URL', shadowDatabaseUrl);
  }
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: env('MIGRATION_DATABASE_URL'),
    ...(shadowDatabaseUrl ? { shadowDatabaseUrl } : {}),
  },
});
