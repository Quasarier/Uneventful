import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { collectHttpRoutes } from '../src/security/route-metadata';

Object.assign(process.env, {
  NODE_ENV: 'test',
  PORT: '3001',
  DATABASE_URL: 'postgresql://route:route@localhost:5432/route_inventory',
  REDIS_URL: 'redis://localhost:6379',
  ANONYMOUS_RATE_LIMIT_PER_MINUTE: '1200',
  OBJECT_STORAGE_BUCKET: 'route-inventory-assets',
  OBJECT_STORAGE_REGION: 'us-east-1',
  GOOGLE_CLIENT_ID: randomBytes(16).toString('hex'),
  GOOGLE_CLIENT_SECRET: randomBytes(32).toString('base64'),
  GOOGLE_CALLBACK_URL: 'http://localhost:3001/api/v1/auth/google/callback',
  UNIVERSITY_EMAIL_DOMAIN: 'example.edu',
  CAMPUS_TIME_ZONE: 'America/New_York',
  WEB_ORIGIN: 'http://localhost:3000',
  SESSION_SECRET: randomBytes(32).toString('base64'),
  JWT_PRIVATE_KEY_B64: randomBytes(32).toString('base64'),
  JWT_PUBLIC_KEY_B64: randomBytes(32).toString('base64'),
  JWT_KEY_ID: 'route-inventory-key',
  TICKET_SIGNING_PRIVATE_KEY_B64: randomBytes(32).toString('base64'),
  TICKET_SIGNING_PUBLIC_KEY_B64: randomBytes(32).toString('base64'),
  TICKET_SIGNING_KEY_ID: 'route-ticket-inventory-key',
  JWT_ISSUER: 'https://api.uneventful.test',
  JWT_AUDIENCE: 'uneventful-api',
  REFRESH_TOKEN_TTL_DAYS: '30',
});

async function main(): Promise<void> {
  const { AppModule } = await import('../src/app.module');
  for (const route of collectHttpRoutes(AppModule)) {
    process.stdout.write(`${route.key}\n`);
  }
}

void main();
