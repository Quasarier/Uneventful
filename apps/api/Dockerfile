FROM node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS base
WORKDIR /workspace
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate

FROM base AS dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/migrator/package.json apps/migrator/package.json
COPY apps/web/package.json apps/web/package.json
RUN corepack pnpm install --frozen-lockfile

FROM dependencies AS build
COPY . .
ENV CI=true
ENV MIGRATION_DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build
RUN corepack pnpm --filter @uneventful/api db:generate \
    && corepack pnpm --filter @uneventful/api build \
    && corepack pnpm --filter @uneventful/api deploy --prod --legacy /prod/api \
    && corepack pnpm --filter @uneventful/migrator deploy --prod --legacy /prod/migrator

FROM build AS seed
USER node
CMD ["corepack", "pnpm", "--filter", "@uneventful/api", "exec", "prisma", "db", "seed"]

FROM node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS runtime-base
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

FROM runtime-base AS migrate
ENV NODE_ENV=production
WORKDIR /workspace/apps/migrator
COPY --from=build --chown=node:node /prod/migrator ./
COPY --from=build --chown=node:node /workspace/apps/migrator/prisma.config.ts ./prisma.config.ts
COPY --from=build --chown=node:node /workspace/apps/api/prisma/schema.prisma /workspace/apps/api/prisma/schema.prisma
COPY --from=build --chown=node:node /workspace/apps/api/prisma/migrations /workspace/apps/api/prisma/migrations
COPY --from=build --chown=node:node /workspace/apps/api/prisma/grant-app-privileges.sql /workspace/apps/api/prisma/grant-app-privileges.sql
COPY --from=build --chown=node:node /workspace/node_modules/.pnpm/@prisma+engines@7.10.1/node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x /workspace/apps/migrator/node_modules/.pnpm/@prisma+engines@7.10.1/node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x
USER node
CMD ["/bin/sh", "-c", "node_modules/.bin/prisma migrate deploy && node_modules/.bin/prisma db execute --file ../api/prisma/grant-app-privileges.sql"]

FROM runtime-base AS runtime
ENV NODE_ENV=production
ENV PORT=3001
WORKDIR /app
COPY --from=build --chown=node:node /prod/api ./
COPY --from=build --chown=node:node /workspace/apps/api/dist ./dist
USER node
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=6 CMD ["node", "-e", "fetch('http://127.0.0.1:3001/api/v1/health/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/src/main.js"]
