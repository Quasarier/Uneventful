import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client';
import type { Environment } from '../config/environment';
import { loadTlsCaCertificate } from '../config/tls-ca';

export function getDatabaseTlsOptions(nodeEnv: Environment['NODE_ENV'], caBundle?: string) {
  if (nodeEnv !== 'production') {
    return false;
  }
  if (!caBundle) {
    throw new Error('DATABASE_TLS_CA_CERT_PATH is required for production TLS connections.');
  }
  return { ca: caBundle, rejectUnauthorized: true };
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService<Environment, true>) {
    const nodeEnv = config.get('NODE_ENV', { infer: true });
    super({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL', { infer: true }),
        ssl: getDatabaseTlsOptions(
          nodeEnv,
          nodeEnv === 'production'
            ? loadTlsCaCertificate(
                config.get('DATABASE_TLS_CA_CERT_PATH', { infer: true }),
                'DATABASE_TLS_CA_CERT_PATH',
              )
            : undefined,
        ),
        max: config.get('DATABASE_POOL_MAX', { infer: true }),
        idleTimeoutMillis: config.get('DATABASE_POOL_IDLE_TIMEOUT_MS', { infer: true }),
        connectionTimeoutMillis: config.get('DATABASE_POOL_CONNECTION_TIMEOUT_MS', { infer: true }),
      }),
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
