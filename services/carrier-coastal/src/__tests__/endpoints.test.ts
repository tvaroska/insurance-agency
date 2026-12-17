import { mock } from "bun:test";
import { Database } from "bun:sqlite";
import { insertSqliteRow } from "@evergreen/shared";
import { PrismaClient } from "../generated/prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { mkdtempSync } from "fs";
import { join } from "path";

const tmpDir = mkdtempSync("/tmp/test-carrier-coastal-");
const dbPath = join(tmpDir, "test.db");
const testSqlite = new Database(dbPath);
testSqlite.exec("PRAGMA journal_mode = WAL;");
testSqlite.exec("PRAGMA foreign_keys = ON;");

const testAdapter = new PrismaLibSql({ url: `file:${dbPath}` });
const testPrisma = new PrismaClient({ adapter: testAdapter });
mock.module("../prisma", () => ({ prisma: testPrisma }));

import { describe, it, expect, beforeAll } from "bun:test";
import { quotesRouter } from "../routes/quotes";
import { bindingRouter } from "../routes/binding";
import {
  createTables,
  createTestApp,
  authHeader,
  makeQuote,
  makePolicy,
} from "./setup";

const app = createTestApp({
  quotes: quotesRouter,
  binding: bindingRouter,
});

beforeAll(() => {
  createTables(testSqlite);

  // Seed test quotes
  const quoteRows = [
    makeQuote({
      quote_id: "QT-001-CSTL",
      status: "quoted",
    }),
    makeQuote({
      quote_id: "QT-ASSESSED-CSTL",
      status: "assessed",
      risk_score: 72,
      risk_tier: "standard",
      risk_factors: JSON.stringify([
        { factor: "driver_age", impact: "positive", detail: "Preferred age range" },
        { factor: "vehicle_value", impact: "positive", detail: "Low-risk tier" },
        { factor: "claims_history", impact: "positive", detail: "No claims" },
      ]),
      assessed_at: new Date().toISOString(),
    }),
    makeQuote({
      quote_id: "QT-BOUND-CSTL",
      status: "bound",
      risk_score: 80,
      risk_tier: "preferred",
      risk_factors: JSON.stringify([]),
      assessed_at: new Date().toISOString(),
      bind_status: "bound",
      bound_at: new Date().toISOString(),
      policy_id: "POL-EXISTING",
    }),
    makeQuote({
      quote_id: "QT-NOASSESS-CSTL",
      status: "quoted",
    }),
  ];
  for (const q of quoteRows) {
    insertSqliteRow(testSqlite, "quotes", q);
  }

  // Seed test policies
  const policyRows = [
    makePolicy({ policy_id: "POL-EXISTING" }),
  ];
  for (const p of policyRows) {
    insertSqliteRow(testSqlite, "policies", p);
  }
});

// ── Quote Submission Routes ──

describe("POST /v1/coastal/quotes/submit", () => {
  it("submits a quote and generates risk assessment", async () => {
    const headers = await authHeader(["carrier:quotes:write"]);
    const res = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ quote_id: "QT-001-CSTL" }),
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.quote_id).toBe("QT-001-CSTL");
    expect(body.status).toBe("assessed");
    expect(body.risk_score).toBeGreaterThanOrEqual(30);
    expect(body.risk_score).toBeLessThanOrEqual(89);
    expect(body.risk_tier).toBeDefined();
    expect(body.assessed_at).toBeDefined();
  });

  it("returns 404 for non-existent quote", async () => {
    const headers = await authHeader(["carrier:quotes:write"]);
    const res = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ quote_id: "QT-NONEXISTENT" }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 409 when quote already submitted", async () => {
    const headers = await authHeader(["carrier:quotes:write"]);
    const res = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ quote_id: "QT-ASSESSED-CSTL" }),
    });
    expect(res.status).toBe(409);
  });

  it("returns 400 when quote_id is missing", async () => {
    const headers = await authHeader(["carrier:quotes:write"]);
    const res = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it("returns 401 without auth token", async () => {
    const res = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quote_id: "QT-001-CSTL" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 403 with wrong scope", async () => {
    const headers = await authHeader(["carrier:policies:read"]);
    const res = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ quote_id: "QT-001-CSTL" }),
    });
    expect(res.status).toBe(403);
  });
});

// ── Risk Assessment Routes ──

describe("GET /v1/coastal/quotes/:quote_id/risk-assessment", () => {
  it("returns risk assessment for assessed quote", async () => {
    const headers = await authHeader(["carrier:quotes:read"]);
    const res = await app.request(
      "/v1/coastal/quotes/QT-ASSESSED-CSTL/risk-assessment",
      { headers },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.quote_id).toBe("QT-ASSESSED-CSTL");
    expect(body.risk_score).toBe(72);
    expect(body.risk_tier).toBe("standard");
    expect(body.factors).toBeArray();
    expect(body.recommendation).toBeDefined();
    expect(body.assessed_at).toBeDefined();
  });

  it("returns 404 for non-existent quote", async () => {
    const headers = await authHeader(["carrier:quotes:read"]);
    const res = await app.request(
      "/v1/coastal/quotes/QT-NONEXISTENT/risk-assessment",
      { headers },
    );
    expect(res.status).toBe(404);
  });

  it("returns 404 when quote has no assessment", async () => {
    const headers = await authHeader(["carrier:quotes:read"]);
    const res = await app.request(
      "/v1/coastal/quotes/QT-NOASSESS-CSTL/risk-assessment",
      { headers },
    );
    expect(res.status).toBe(404);
  });

  it("returns 401 without auth token", async () => {
    const res = await app.request(
      "/v1/coastal/quotes/QT-ASSESSED-CSTL/risk-assessment",
    );
    expect(res.status).toBe(401);
  });

  it("returns 403 with wrong scope", async () => {
    const headers = await authHeader(["carrier:underwriting:write"]);
    const res = await app.request(
      "/v1/coastal/quotes/QT-ASSESSED-CSTL/risk-assessment",
      { headers },
    );
    expect(res.status).toBe(403);
  });
});

// ── Binding Routes ──

describe("POST /v1/coastal/quotes/:quote_id/bind", () => {
  it("binds an assessed quote and creates a policy", async () => {
    const headers = await authHeader(["carrier:underwriting:write"]);
    const res = await app.request("/v1/coastal/quotes/QT-ASSESSED-CSTL/bind", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        effective_date: "2026-11-15",
        payment_plan: "annual",
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.quote_id).toBe("QT-ASSESSED-CSTL");
    expect(body.policy_id).toBeDefined();
    expect(body.bind_status).toBe("bound");
    expect(body.effective_date).toBe("2026-11-15");
    expect(body.expiration_date).toBe("2027-11-15");
    expect(body.bound_at).toBeDefined();
  });

  it("rejects backdated effective_date with 422 and impossible calendar date with 400", async () => {
    insertSqliteRow(
      testSqlite,
      "quotes",
      makeQuote({
        quote_id: "QT-BACKDATE-CSTL",
        status: "assessed",
        risk_score: 70,
        risk_tier: "standard",
        risk_factors: JSON.stringify([]),
        assessed_at: new Date().toISOString(),
      }),
    );
    const headers = await authHeader(["carrier:underwriting:write"]);
    const backdated = await app.request("/v1/coastal/quotes/QT-BACKDATE-CSTL/bind", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ effective_date: "2026-03-15", payment_plan: "annual" }),
    });
    expect(backdated.status).toBe(422);
    expect((await backdated.json()).error_code).toBe("E_EO_BACKDATING_PROHIBITED");

    const invalidCal = await app.request("/v1/coastal/quotes/QT-BACKDATE-CSTL/bind", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ effective_date: "2026-13-45", payment_plan: "annual" }),
    });
    expect(invalidCal.status).toBe(400);
  });

  it("rejects personal_auto submit and bind below state minimums with 422", async () => {
    const quoteHeaders = await authHeader(["carrier:quotes:write"]);
    const submitRes = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { ...quoteHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: "CLI-001",
        policy_type: "personal_auto",
        effective_date: "2026-11-15",
        coverages: [
          { type: "bodily_injury", limit: "10/20" },
          { type: "property_damage", limit: 5000 },
        ],
      }),
    });
    expect(submitRes.status).toBe(422);
    expect((await submitRes.json()).error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");

    insertSqliteRow(
      testSqlite,
      "quotes",
      makeQuote({
        quote_id: "QT-LOWLIM-CSTL",
        status: "assessed",
        coverages: JSON.stringify([
          { type: "bodily_injury", limit: "10/20" },
          { type: "property_damage", limit: 5000 },
        ]),
        risk_score: 70,
        risk_tier: "standard",
        risk_factors: JSON.stringify([]),
        assessed_at: new Date().toISOString(),
      }),
    );
    const bindHeaders = await authHeader(["carrier:underwriting:write"]);
    const bindRes = await app.request("/v1/coastal/quotes/QT-LOWLIM-CSTL/bind", {
      method: "POST",
      headers: { ...bindHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ effective_date: "2026-11-15", payment_plan: "annual" }),
    });
    expect(bindRes.status).toBe(422);
    expect((await bindRes.json()).error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");
  });

  it("returns 404 for non-existent quote", async () => {
    const headers = await authHeader(["carrier:underwriting:write"]);
    const res = await app.request("/v1/coastal/quotes/QT-NONEXISTENT/bind", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        effective_date: "2026-11-15",
        payment_plan: "annual",
      }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 409 when quote already bound", async () => {
    const headers = await authHeader(["carrier:underwriting:write"]);
    const res = await app.request("/v1/coastal/quotes/QT-BOUND-CSTL/bind", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        effective_date: "2026-11-15",
        payment_plan: "annual",
      }),
    });
    expect(res.status).toBe(409);
  });

  it("returns 400 when quote not yet assessed", async () => {
    const headers = await authHeader(["carrier:underwriting:write"]);
    const res = await app.request("/v1/coastal/quotes/QT-NOASSESS-CSTL/bind", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        effective_date: "2026-11-15",
        payment_plan: "annual",
      }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 400 for missing effective_date", async () => {
    const headers = await authHeader(["carrier:underwriting:write"]);
    const res = await app.request("/v1/coastal/quotes/QT-ASSESSED-CSTL/bind", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ payment_plan: "annual" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 401 without auth token", async () => {
    const res = await app.request("/v1/coastal/quotes/QT-ASSESSED-CSTL/bind", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        effective_date: "2026-03-15",
        payment_plan: "annual",
      }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 403 with wrong scope", async () => {
    const headers = await authHeader(["carrier:quotes:read"]);
    const res = await app.request("/v1/coastal/quotes/QT-ASSESSED-CSTL/bind", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        effective_date: "2026-03-15",
        payment_plan: "annual",
      }),
    });
    expect(res.status).toBe(403);
  });
});

// ── Quick Quote Routes ──

describe("POST /v1/coastal/quotes/quick", () => {
  it("returns instant premium with VIN decode", async () => {
    const headers = await authHeader(["carrier:quotes:write"]);
    const res = await app.request("/v1/coastal/quotes/quick", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        vin: "1HGBH41JXMN109186",
        client_id: "CL-001",
        driver_name: "Jane Smith",
        driver_dob: "1990-05-20",
        driver_license: "S123456789",
        state: "IL",
      }),
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.quote_id).toBeDefined();
    expect(body.vehicle.vin).toBe("1HGBH41JXMN109186");
    expect(body.premium.annual).toBeGreaterThan(0);
    expect(body.premium.semi_annual).toBeGreaterThan(0);
    expect(body.premium.monthly).toBeGreaterThan(0);
  });

  it("returns 400 when VIN is missing", async () => {
    const headers = await authHeader(["carrier:quotes:write"]);
    const res = await app.request("/v1/coastal/quotes/quick", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        driver_name: "Jane Smith",
        driver_dob: "1990-05-20",
      }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 401 without auth token", async () => {
    const res = await app.request("/v1/coastal/quotes/quick", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vin: "1HGBH41JXMN109186" }),
    });
    expect(res.status).toBe(401);
  });
});

// ── Recalculate Routes ──

describe("POST /v1/coastal/quotes/:id/recalculate", () => {
  it("recalculates premium with updated coverage config", async () => {
    const headers = await authHeader(["carrier:quotes:read"]);
    const res = await app.request("/v1/coastal/quotes/QT-001-CSTL/recalculate", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        coverage_config: {
          bodily_injury: "250000/500000",
          collision_deductible: 1000,
        },
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.quote_id).toBe("QT-001-CSTL");
    expect(body.adjusted_premium).toBeDefined();
    expect(body.adjusted_premium.annual).toBeGreaterThan(0);
    expect(body.adjusted_premium.monthly).toBeGreaterThan(0);
  });

  it("returns 404 for non-existent quote", async () => {
    const headers = await authHeader(["carrier:quotes:read"]);
    const res = await app.request("/v1/coastal/quotes/QT-NONEXISTENT/recalculate", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ coverage_config: {} }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 401 without auth token", async () => {
    const res = await app.request("/v1/coastal/quotes/QT-001-CSTL/recalculate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ coverage_config: {} }),
    });
    expect(res.status).toBe(401);
  });
});

// ── ID Card Routes ──

describe("GET /v1/coastal/policies/:id/id-card", () => {
  it("generates a digital ID card for an active policy", async () => {
    const headers = await authHeader(["carrier:policies:read"]);
    const res = await app.request("/v1/coastal/policies/POL-EXISTING/id-card", {
      headers,
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.policy_id).toBe("POL-EXISTING");
    expect(body.card_data).toBeDefined();
    expect(body.issued_at).toBeDefined();
  });

  it("returns 404 for non-existent policy", async () => {
    const headers = await authHeader(["carrier:policies:read"]);
    const res = await app.request("/v1/coastal/policies/POL-NONEXISTENT/id-card", {
      headers,
    });
    expect(res.status).toBe(404);
  });

  it("returns 401 without auth token", async () => {
    const res = await app.request("/v1/coastal/policies/POL-EXISTING/id-card");
    expect(res.status).toBe(401);
  });
});

describe("E&O firewall parity on Coastal Star submit & bind", () => {
  it("rejects dual-limit persisted sub-minimum coverage, CSL shortcut, and empty transition key on /submit and /bind", async () => {
    const submitHeaders = await authHeader(["carrier:quotes:write"]);
    const bindHeaders = await authHeader(["carrier:underwriting:write"]);

    // Dual-limit masking: persisted limit 15/30 must fail 422 even with compliant `to: 100/300`
    const dualSubmit = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { ...submitHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: "CLI-001",
        policy_type: "personal_auto",
        effective_date: "2026-11-01",
        state: "CA",
        coverages: [{ type: "bodily_injury", limit: "15/30", to: "100/300" }],
      }),
    });
    expect(dualSubmit.status).toBe(422);
    expect((await dualSubmit.json()).error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");

    // CSL shortcut key below CA 60k per-accident minimum
    const cslSubmit = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { ...submitHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: "CLI-001",
        policy_type: "personal_auto",
        effective_date: "2026-11-01",
        state: "CA",
        coverage_config: { csl: "40000" },
      }),
    });
    expect(cslSubmit.status).toBe(422);
    expect((await cslSubmit.json()).error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");

    // Empty transition key masking base sub-minimum limit
    const emptyToSubmit = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { ...submitHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: "CLI-001",
        policy_type: "personal_auto",
        effective_date: "2026-11-01",
        state: "CA",
        coverages: [{ type: "bodily_injury", limit: "15/30", to: "" }],
      }),
    });
    expect(emptyToSubmit.status).toBe(422);
    expect((await emptyToSubmit.json()).error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");

    // Existing assessed quote with persisted dual-limit sub-minimum must fail 422 on /bind
    insertSqliteRow(
      testSqlite,
      "quotes",
      makeQuote({
        quote_id: "QT-DUAL-MASK-CSTL",
        status: "assessed",
        coverages: JSON.stringify([{ type: "bodily_injury", limit: "15/30", to: "100/300" }]),
      }),
    );
    const dualBind = await app.request("/v1/coastal/quotes/QT-DUAL-MASK-CSTL/bind", {
      method: "POST",
      headers: { ...bindHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        effective_date: "2026-11-01",
        state: "CA",
      }),
    });
    expect(dualBind.status).toBe(422);
    expect((await dualBind.json()).error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");

    // Existing quoted quote with persisted dual-limit sub-minimum must fail 422 on /submit (kills M12b)
    insertSqliteRow(
      testSqlite,
      "quotes",
      makeQuote({
        quote_id: "QT-DUAL-QUOTED-CSTL",
        status: "quoted",
        coverages: JSON.stringify([{ type: "bodily_injury", limit: "15/30", to: "100/300" }]),
      }),
    );
    const existingSubmit = await app.request("/v1/coastal/quotes/submit", {
      method: "POST",
      headers: { ...submitHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ quote_id: "QT-DUAL-QUOTED-CSTL", state: "CA" }),
    });
    expect(existingSubmit.status).toBe(422);
    expect((await existingSubmit.json()).error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");

    // Alternate persisted coverage keys, JSON-stringified entries, non-arrays, and coverage_config masking
    for (const payload of [
      { coverages: [{ type: "bodily_injury", limits: "15/30", to: "100/300" }] },
      { coverages: [{ coverage: "bodily_injury", value: "15/30", to: "100/300" }] },
      { coverages: [{ coverageType: "bodily_injury", amount: "15/30", to: "100/300" }] },
      { coverages: [JSON.stringify({ type: "bodily_injury", limit: "15/30", to: "100/300" })] },
      { coverages: { type: "bodily_injury", limit: "15/30", to: "100/300" } },
      { coverages: [], coverage_config: { auto_csl: 40000 } },
      { coverages: [], coverage_config: { bodily_injury: "15/30", to: "100/300" } },
    ]) {
      const res = await app.request("/v1/coastal/quotes/submit", {
        method: "POST",
        headers: { ...submitHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: "CLI-001",
          policy_type: "personal_auto",
          effective_date: "2026-11-01",
          state: "CA",
          ...payload,
        }),
      });
      expect(res.status, JSON.stringify(payload)).toBe(422);
    }

    // Non-array policy.coverages must not crash GET /id-card with HTTP 500
    insertSqliteRow(testSqlite, "policies", {
      policy_id: "POL-CSTL-NONARR",
      client_id: "CLI-001",
      policy_type: "personal_auto",
      status: "active",
      effective_date: "2026-11-01",
      expiration_date: "2027-11-01",
      premium_current: 1400,
      coverages: JSON.stringify({ type: "bodily_injury", limit: "100/300" }),
      created_at: "2026-10-14T12:00:00.000Z",
      updated_at: "2026-10-14T12:00:00.000Z",
    });
    const readHeaders = await authHeader(["carrier:policies:read"]);
    const idCardRes = await app.request("/v1/coastal/policies/POL-CSTL-NONARR/id-card", {
      headers: readHeaders,
    });
    expect(idCardRes.status).toBe(200);
    expect((await idCardRes.json()).card_data.coverages_summary).toEqual([]);
  });
});
