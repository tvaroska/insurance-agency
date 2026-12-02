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
import { submissionsRouter } from "../routes/submissions";
import { inspectionsRouter } from "../routes/inspections";

export { getTestDatabaseUrl, insertSqliteRow };

export const TEST_SECRET = "test-secret-for-carrier-summit-tests";
process.env.JWT_SECRET = TEST_SECRET;

// ── Database helpers ──

export function createTestPrisma() {
  const ctx = createTestPrismaClient(PrismaClient, "test-carrier-summit-");
  createTables(ctx.sqlite);
  return ctx;
}

export function createTables(sqlite: Database) {
  applyDataContractSchema(sqlite, "carrier-summit");
}

// ── App factory ──

export function createTestApp(routers: {
  quotes?: Hono<{ Variables: AppVariables }>;
  underwriting?: Hono<{ Variables: AppVariables }>;
  policies?: Hono<{ Variables: AppVariables }>;
}) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", correlationId);
  app.onError(errorHandler);

  const api = new Hono<{ Variables: AppVariables }>();
  api.use("*", jwtAuth);
  if (routers.quotes) api.route("/quotes", routers.quotes);
  if (routers.underwriting) api.route("/underwriting", routers.underwriting);
  if (routers.policies) api.route("/policies", routers.policies);
  api.route("/submissions", submissionsRouter);
  api.route("/inspections", inspectionsRouter);

  app.route("/v1/summit", api);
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
    quote_id: `QT-${Math.random().toString(36).slice(2, 8)}-SMIT`,
    request_id: "QR-001",
    client_id: "CLI-001",
    policy_type: "personal_auto",
    premium_annual: 1085.0,
    premium_monthly: 94.5,
    coverages: JSON.stringify([
      { type: "bodily_injury", limit: "100000/300000" },
      { type: "property_damage", limit: "50000" },
    ]),
    deductibles: JSON.stringify({ collision: 500, comprehensive: 250 }),
    status: "quoted",
    decline_reason: null,
    valid_until: "2026-03-08",
    submitted_at: now,
    underwriting_status: "pending_review",
    underwriting_notes: null,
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

export function makeDocument(overrides: Record<string, any> = {}) {
  return {
    document_id: `TDOC-${Math.random().toString(36).slice(2, 8)}`,
    policy_id: "POL-001",
    document_type: "dec_page",
    filename: "pol_001_declarations.pdf",
    file_size_bytes: 180000,
    created_at: now,
    ...overrides,
  };
}
