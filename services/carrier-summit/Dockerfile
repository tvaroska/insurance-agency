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
COPY --from=deps /app/services/carrier-summit/node_modules services/carrier-summit/node_modules
COPY services/carrier-summit/ui services/carrier-summit/ui
COPY services/carrier-summit/vite.config.ts services/carrier-summit/
COPY services/carrier-summit/tsconfig.ui.json services/carrier-summit/
COPY services/carrier-summit/package.json services/carrier-summit/
WORKDIR /app/services/carrier-summit
RUN bunx vite build --config vite.config.ts

# Generate Prisma Client
FROM base AS prisma-builder
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/services/carrier-summit/node_modules services/carrier-summit/node_modules
COPY services/carrier-summit/package.json services/carrier-summit/
COPY services/carrier-summit/prisma.config.ts services/carrier-summit/
COPY services/carrier-summit/prisma services/carrier-summit/prisma
COPY services/carrier-summit/src services/carrier-summit/src
WORKDIR /app/services/carrier-summit
RUN bunx prisma generate

# Runtime
FROM base AS runner
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/packages/shared/node_modules packages/shared/node_modules
COPY --from=deps /app/services/carrier-summit/node_modules services/carrier-summit/node_modules
COPY packages/shared packages/shared
COPY --from=prisma-builder /app/services/carrier-summit/src services/carrier-summit/src
COPY services/carrier-summit/prisma services/carrier-summit/prisma
COPY services/carrier-summit/prisma.config.ts services/carrier-summit/
COPY services/carrier-summit/package.json services/carrier-summit/
COPY services/carrier-summit/tsconfig.json services/carrier-summit/
COPY --from=ui-builder /app/services/carrier-summit/public services/carrier-summit/public
COPY data/seed data/seed
COPY data/seed-clean data/seed-clean
COPY scripts/entrypoint.sh /app/entrypoint.sh

WORKDIR /app/services/carrier-summit

EXPOSE 3005
CMD ["/app/entrypoint.sh"]
