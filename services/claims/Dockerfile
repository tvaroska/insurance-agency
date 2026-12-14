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

# Build & Runtime
FROM base AS runner
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/packages/shared/node_modules packages/shared/node_modules
COPY --from=deps /app/services/claims/node_modules services/claims/node_modules
COPY packages/shared packages/shared
COPY services/claims services/claims
COPY data/seed data/seed
COPY data/seed-clean data/seed-clean
COPY scripts/entrypoint.sh /app/entrypoint.sh

WORKDIR /app/services/claims
RUN bunx prisma generate

EXPOSE 3007
CMD ["/app/entrypoint.sh"]
