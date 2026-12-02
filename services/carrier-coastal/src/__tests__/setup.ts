import { Hono } from "hono";
import { Database } from "bun:sqlite";
import {
  correlationId,
  jwtAuth,
  errorHandler,
  createTestPrismaClient,
  applyDataContractSchema,
  getTestDatabaseUrl,
  insertSqliteRow,
  authHeader as _authHeader,
  type AppVariables,
} from "@evergreen/shared";
import { PrismaClient } from "../generated/prisma/client";
import { quickQuoteRouter } from "../routes/quickquote";
import { customizeRouter } from "../routes/customize";
import { idCardsRouter } from "../routes/idcards";

export { getTestDatabaseUrl, insertSqliteRow };

export const TEST_SECRET = "test-secret-for-carrier-coastal-tests";
process.env.JWT_SECRET = TEST_SECRET;

// ── Database helpers ──

export function createTestPrisma() {
  const ctx = createTestPrismaClient(PrismaClient, "test-carrier-coastal-");
  createTables(ctx.sqlite);
  return ctx;
}

export function createTables(sqlite: Database) {
  applyDataContractSchema(sqlite, "carrier-coastal");
}

// ── App factory ──

export function createTestApp(routers: {
  quotes?: Hono<{ Variables: AppVariables }>;
  binding?: Hono<{ Variables: AppVariables }>;
}) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", correlationId);
  app.onError(errorHandler);

  const api = new Hono<{ Variables: AppVariables }>();
  api.use("*", jwtAuth);
  if (routers.quotes) api.route("/quotes", routers.quotes);
  if (routers.binding) api.route("/quotes", routers.binding);
  api.route("/quotes", quickQuoteRouter);
  api.route("/quotes", customizeRouter);
  api.route("/policies", idCardsRouter);

  app.route("/v1/coastal", api);
  return app;
}

// ── Auth helpers ──

export async function authHeader(scopes: string[]) {
  return _authHeader(TEST_SECRET, scopes);
}

// ── Entity factories ──

const now = new Date().toISOString();

export function makeQuote(overrides: Record<string, any> = {}) {
  return {
    quote_id: `QT-${Math.random().toString(36).slice(2, 8)}-CSTL`,
    request_id: "QR-001",
    client_id: "CLI-001",
    policy_type: "personal_auto",
    premium_annual: 1020.0,
    premium_monthly: 88.5,
    coverages: JSON.stringify([
      { type: "bodily_injury", limit: "100000/300000" },
      { type: "property_damage", limit: "50000" },
    ]),
    deductibles: JSON.stringify({ collision: 500, comprehensive: 250 }),
    status: "quoted",
    decline_reason: null,
    valid_until: "2026-03-08",
    submitted_at: now,
    risk_score: null,
    risk_tier: null,
    risk_factors: null,
    assessed_at: null,
    bind_status: "unbound",
    bound_at: null,
    policy_id: null,
    ...overrides,
  };
}

export function makePolicy(overrides: Record<string, any> = {}) {
  return {
    policy_id: `POL-${Math.random().toString(36).slice(2, 8)}`,
    client_id: "CLI-001",
    policy_type: "personal_auto",
    effective_date: "2025-06-01",
    expiration_date: "2026-06-01",
    premium_current: 1450.0,
    status: "active",
    coverages: JSON.stringify([
      { type: "bodily_injury", limit: "100000/300000" },
      { type: "collision", deductible: 500 },
    ]),
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}
