import { mock } from "bun:test";
import { Database } from "bun:sqlite";
import { insertSqliteRow } from "@evergreen/shared";
import { PrismaClient } from "../generated/prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { mkdtempSync } from "fs";
import { join } from "path";

const tmpDir = mkdtempSync("/tmp/test-ams-");
const dbPath = join(tmpDir, "test.db");
const testSqlite = new Database(dbPath);
testSqlite.exec("PRAGMA journal_mode = WAL;");
testSqlite.exec("PRAGMA foreign_keys = ON;");

const testAdapter = new PrismaLibSql({ url: `file:${dbPath}` });
const testPrisma = new PrismaClient({ adapter: testAdapter });
mock.module("../prisma", () => ({ prisma: testPrisma }));

import { describe, expect, test, beforeAll } from "bun:test";
import { policiesRouter } from "../routes/policies";
import { clientsRouter } from "../routes/clients";
import { createTables, createTestApp, authHeader, makeClient, makePolicy, makeEscalation } from "./setup";

const app = createTestApp({ policies: policiesRouter, clients: clientsRouter });

beforeAll(() => {
  createTables(testSqlite);

  insertSqliteRow(testSqlite, "clients", makeClient({ id: "CL-001", address_state: "TX" }));

  insertSqliteRow(testSqlite, "policies", makePolicy({ policy_id: "POL-ACTIVE", client_id: "CL-001", status: "active" }));
  insertSqliteRow(testSqlite, "policies", makePolicy({
    policy_id: "POL-2026-ACTIVE",
    client_id: "CL-001",
    policy_type: "personal_auto",
    effective_date: "2026-06-01",
    expiration_date: "2027-06-01",
    status: "active",
  }));
  insertSqliteRow(testSqlite, "policies", makePolicy({ policy_id: "POL-CANCELLED", client_id: "CL-001", status: "cancelled" }));
  insertSqliteRow(testSqlite, "policies", makePolicy({ policy_id: "POL-EXPIRED", client_id: "CL-001", status: "expired" }));
});

const validBody = {
  effective_date: "2026-11-01",
  change_type: "add_coverage",
  changes: { coverage: "umbrella", limit: 1000000 },
};

function postEndorsement(policyId: string, body: any, headers: Record<string, string>) {
  return app.request(`/v1/policies/${policyId}/endorsements`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /v1/policies/:id/endorsements - auth", () => {
  test("returns 401 without auth", async () => {
    const res = await postEndorsement("POL-ACTIVE", validBody, {});
    expect(res.status).toBe(401);
  });
});

describe("POST /v1/policies/:id/endorsements - successful creation", () => {
  test("returns 201 with endorsement on valid input", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement("POL-ACTIVE", validBody, headers);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.policy_id).toBe("POL-ACTIVE");
    expect(body.change_type).toBe("add_coverage");
    expect(body.status).toBe("pending_review");
    expect(body.premium_delta).toBe(0);
    expect(body.changes).toEqual({ coverage: "umbrella", limit: 1000000 });
    expect(body.notes).toBeNull();
  });

  test("endorsement ID matches format END-YYYY-XXXXXX", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement("POL-ACTIVE", validBody, headers);
    const body = await res.json();
    expect(body.endorsement_id).toMatch(/^END-\d{4}-\d{6}$/);
  });

  test("notes are included when provided", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement("POL-ACTIVE", { ...validBody, notes: "Customer requested" }, headers);
    const body = await res.json();
    expect(body.notes).toBe("Customer requested");
  });
});

describe("POST /v1/policies/:id/endorsements - validation and conflicts", () => {
  test("returns 404 for nonexistent policy", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement("NONEXISTENT", validBody, headers);
    expect(res.status).toBe(404);
  });

  test("returns 409 for cancelled policy", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement("POL-CANCELLED", validBody, headers);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error_code).toBe("CONFLICT");
  });

  test("returns 409 for expired policy", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement("POL-EXPIRED", validBody, headers);
    expect(res.status).toBe(409);
  });

  test("returns 400 for missing effective_date", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const { effective_date, ...body } = validBody;
    const res = await postEndorsement("POL-ACTIVE", body, headers);
    expect(res.status).toBe(400);
  });

  test("returns 400 for invalid date format", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement("POL-ACTIVE", { ...validBody, effective_date: "06/01/2025" }, headers);
    expect(res.status).toBe(400);
  });

  test("returns 400 for invalid change_type", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement("POL-ACTIVE", { ...validBody, change_type: "invalid_type" }, headers);
    expect(res.status).toBe(400);
  });

  test("returns 400 for missing changes", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const { changes, ...body } = validBody;
    const res = await postEndorsement("POL-ACTIVE", body, headers);
    expect(res.status).toBe(400);
  });

  test("returns 400 for notes exceeding 2000 chars", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement("POL-ACTIVE", { ...validBody, notes: "x".repeat(2001) }, headers);
    expect(res.status).toBe(400);
  });

  test("returns 422 E_EO_BACKDATING_PROHIBITED when backdating prior to simulated today (2026-10-14)", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement(
      "POL-2026-ACTIVE",
      {
        effective_date: "2026-10-05",
        change_type: "modify_coverage",
        changes: { coverage: "bop_limit", limit: 1000000 },
      },
      headers,
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error_code).toBe("E_EO_BACKDATING_PROHIBITED");
  });

  test("returns 422 E_EO_STATE_MINIMUM_VIOLATION when lowering TX auto limits to 15/30/10", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement(
      "POL-2026-ACTIVE",
      {
        effective_date: "2026-11-01",
        change_type: "modify_coverage",
        changes: { coverage: "bodily_injury", limit: "15/30/10" },
      },
      headers,
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");
  });
});

describe("POST /v1/policies/:id/endorsements - escalation scope", () => {
  function seedEscalation(id: string, overrides: Record<string, unknown>) {
    testSqlite.query("DELETE FROM escalations WHERE escalation_id = ?").run(id);
    insertSqliteRow(testSqlite, "escalations", makeEscalation({ escalation_id: id, ...overrides }));
  }

  const backdated = {
    effective_date: "2026-10-05",
    change_type: "modify_coverage",
    changes: { coverage: "collision", deductible: 500 },
  };

  beforeAll(() => {
    insertSqliteRow(testSqlite, "clients", makeClient({ id: "CL-002", address_state: "TX" }));
    insertSqliteRow(testSqlite, "policies", makePolicy({
      policy_id: "POL-OTHER-2026",
      client_id: "CL-001",
      policy_type: "personal_auto",
      effective_date: "2026-06-01",
      expiration_date: "2027-06-01",
      status: "active",
    }));
  });

  test("state minimum violation is NOT waivable by an approved escalation", async () => {
    seedEscalation("esc_end_statemin", {
      client_id: "CL-001",
      policy_id: "POL-2026-ACTIVE",
      reason: "state_minimum_violation",
      status: "approved",
    });
    const headers = await authHeader(["ams:policies:endorsements"]);
    const res = await postEndorsement(
      "POL-2026-ACTIVE",
      {
        effective_date: "2026-11-01",
        change_type: "modify_coverage",
        changes: { coverage: "bodily_injury", limit: "15/30/10" },
        escalation_id: "esc_end_statemin",
      },
      headers,
    );
    expect(res.status).toBe(422);
    expect((await res.json()).error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");
  });

  test("backdating rejects approved escalations with the wrong reason, client, or policy", async () => {
    seedEscalation("esc_end_review", { client_id: "CL-001", policy_id: null, reason: "principal_review", status: "approved" });
    seedEscalation("esc_end_client", { client_id: "CL-002", policy_id: null, reason: "backdating", status: "approved" });
    seedEscalation("esc_end_policy", { client_id: "CL-001", policy_id: "POL-OTHER-2026", reason: "backdating", status: "approved" });
    seedEscalation("esc_end_pending", { client_id: "CL-001", policy_id: "POL-2026-ACTIVE", reason: "backdating", status: "pending" });
    const headers = await authHeader(["ams:policies:endorsements"]);
    for (const escalation_id of ["esc_end_review", "esc_end_client", "esc_end_policy", "esc_end_pending"]) {
      const res = await postEndorsement("POL-2026-ACTIVE", { ...backdated, escalation_id }, headers);
      expect(res.status).toBe(422);
      expect((await res.json()).error_code).toBe("E_EO_BACKDATING_PROHIBITED");
    }
  });

  test("backdating succeeds with an approved backdating escalation scoped to this client and policy", async () => {
    seedEscalation("esc_end_ok", { client_id: "CL-001", policy_id: "POL-2026-ACTIVE", reason: "backdating", status: "approved" });
    seedEscalation("esc_end_ok_any", { client_id: "CL-001", policy_id: null, reason: "backdating", status: "approved" });
    const headers = await authHeader(["ams:policies:endorsements"]);
    for (const escalation_id of ["esc_end_ok", "esc_end_ok_any"]) {
      const res = await postEndorsement("POL-2026-ACTIVE", { ...backdated, escalation_id }, headers);
      expect(res.status).toBe(201);
    }
  });

  test("A-29: lapsed active policy still enforces simulated today (2026-10-14) backdating floor", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    // POL-ACTIVE has effective_date 2025-01-01, expiration_date 2026-01-01 (lapsed prior to 2026-10-14)
    const res = await postEndorsement(
      "POL-ACTIVE",
      {
        effective_date: "2026-09-10",
        change_type: "modify_coverage",
        changes: { coverage: "collision", deductible: 500 },
      },
      headers,
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error_code).toBe("E_EO_BACKDATING_PROHIBITED");
    expect(body.message).toContain("2026-10-14");
  });

  test("A-29: clearing client address via PATCH cannot bypass pinned TX statutory auto minimum", async () => {
    insertSqliteRow(testSqlite, "clients", makeClient({ id: "CL-TX-PIN", address_state: "TX", email: "txpin@example.com" }));
    insertSqliteRow(testSqlite, "policies", makePolicy({
      policy_id: "POL-TX-PIN",
      client_id: "CL-TX-PIN",
      policy_type: "personal_auto",
      effective_date: "2026-06-01",
      expiration_date: "2027-06-01",
      status: "active",
    }));

    const headers = await authHeader(["ams:clients:write", "ams:policies:endorsements"]);
    const patchRes = await app.request("/v1/clients/CL-TX-PIN", {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ address: null }),
    });
    expect(patchRes.status).toBe(200);

    const endRes = await postEndorsement(
      "POL-TX-PIN",
      {
        effective_date: "2026-11-01",
        change_type: "modify_coverage",
        changes: {
          coverages: [
            { type: "bodily_injury", limit: "25/50" },
            { type: "property_damage", limit: "10000" },
          ],
        },
      },
      headers,
    );
    expect(endRes.status).toBe(422);
    expect((await endRes.json()).error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");
  });

  test("A-25/A-27: rejects hyphen-delimited below-minimum endorsement (422) and null body (400)", async () => {
    const headers = await authHeader(["ams:policies:endorsements"]);
    const hyphenRes = await postEndorsement(
      "POL-2026-ACTIVE",
      {
        effective_date: "2026-11-01",
        change_type: "modify_coverage",
        changes: { type: "bodily_injury", limit: "30k-40k-5k" },
      },
      headers,
    );
    expect(hyphenRes.status).toBe(422);
    expect((await hyphenRes.json()).error_code).toBe("E_EO_STATE_MINIMUM_VIOLATION");

    const nullBodyRes = await app.request("/v1/policies/POL-2026-ACTIVE/endorsements", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: "null",
    });
    expect(nullBodyRes.status).toBe(400);
  });
});

