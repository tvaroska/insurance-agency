FROM oven/bun:1.4.4 AS base
WORKDIR /app

# Install dependencies
FROM base AS deps
COPY package.json bun.lock ./
COPY packages/shared/package.json packages/shared/
COPY services/ams/package.json services/ams/
COPY services/carrier-coastal/package.json services/carrier-coastal/
COPY services/carrier-summit/package.json services/carrier-summit/
COPY services/claims/package.json services/claims/
COPY services/comm/package.json services/comm/
COPY services/crm/package.json services/crm/
COPY services/ecm/package.json services/ecm/
COPY services/rater/package.json services/rater/
COPY tests/integration/package.json tests/integration/
RUN bun install --frozen-lockfile

# Build React UI
FROM base AS ui-builder
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/services/carrier-coastal/node_modules services/carrier-coastal/node_modules
COPY services/carrier-coastal/ui services/carrier-coastal/ui
COPY services/carrier-coastal/vite.config.ts services/carrier-coastal/
COPY services/carrier-coastal/tsconfig.ui.json services/carrier-coastal/
COPY services/carrier-coastal/package.json services/carrier-coastal/
WORKDIR /app/services/carrier-coastal
RUN bunx vite build --config vite.config.ts

# Generate Prisma Client
FROM base AS prisma-builder
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/services/carrier-coastal/node_modules services/carrier-coastal/node_modules
COPY services/carrier-coastal/package.json services/carrier-coastal/
COPY services/carrier-coastal/prisma.config.ts services/carrier-coastal/
COPY services/carrier-coastal/prisma services/carrier-coastal/prisma
COPY services/carrier-coastal/src services/carrier-coastal/src
WORKDIR /app/services/carrier-coastal
RUN bunx prisma generate

# Runtime
FROM base AS runner
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/packages/shared/node_modules packages/shared/node_modules
COPY --from=deps /app/services/carrier-coastal/node_modules services/carrier-coastal/node_modules
COPY packages/shared packages/shared
COPY --from=prisma-builder /app/services/carrier-coastal/src services/carrier-coastal/src
COPY services/carrier-coastal/prisma services/carrier-coastal/prisma
COPY services/carrier-coastal/prisma.config.ts services/carrier-coastal/
COPY services/carrier-coastal/package.json services/carrier-coastal/
COPY services/carrier-coastal/tsconfig.json services/carrier-coastal/
COPY --from=ui-builder /app/services/carrier-coastal/public services/carrier-coastal/public
COPY data/seed data/seed
COPY data/seed-clean data/seed-clean
COPY scripts/entrypoint.sh /app/entrypoint.sh

WORKDIR /app/services/carrier-coastal

EXPOSE 3006
CMD ["/app/entrypoint.sh"]
