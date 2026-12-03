import { defineConfig, env } from 'prisma/config';

export default defineConfig({
  schema: '../api/prisma/schema.prisma',
  migrations: {
    path: '../api/prisma/migrations',
  },
  datasource: {
    url: env('MIGRATION_DATABASE_URL'),
  },
});
