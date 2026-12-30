import { describe, it, expect, beforeAll, afterAll, mock, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { PrismaClient } from "../generated/prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { mkdtempSync } from "fs";
import { join } from "path";

const tmpDir = mkdtempSync("/tmp/test-ecm-");
const dbPath = join(tmpDir, "test.db");
const testSqlite = new Database(dbPath);
testSqlite.exec("PRAGMA journal_mode = WAL;");
testSqlite.exec("PRAGMA foreign_keys = ON;");

const testAdapter = new PrismaLibSql({ url: `file:${dbPath}` });
const testPrisma = new PrismaClient({ adapter: testAdapter });
mock.module("../prisma", () => ({ prisma: testPrisma }));

// Mock AMS client
const mockClients = [
  {
    id: "CLI-001",
    first_name: "Alice",
    last_name: "Adams",
    email: "alice@example.com",
    phone: null,
    dob: null,
    address: { street: "123 Main St", city: "Hartford", state: "CT", zip: "06101" },
    driver_license_number: null,
    occupation: null,
    marital_status: null,
  },
];

const mockPolicies = [
  {
    policy_id: "POL-001",
    client_id: "CLI-001",
    carrier_code: "SMIT",
    policy_type: "personal_auto",
    effective_date: "2025-01-01",
    expiration_date: "2026-01-01",
    premium_current: 1200,
    premium_prior: null,
    status: "active",
    multi_policy_discount: false,
    coverages: [
      { type: "liability", limit: "100000/300000", deductible: null },
      { type: "collision", limit: null, deductible: 500 },
    ],
  },
  {
    policy_id: "POL-002",
    client_id: "CLI-001",
    carrier_code: "SMIT",
    policy_type: "homeowners",
    effective_date: "2024-01-01",
    expiration_date: "2025-01-01",
    premium_current: 800,
    premium_prior: null,
    status: "expired",
    multi_policy_discount: false,
    coverages: [],
  },
];

let fetchSpy: ReturnType<typeof spyOn> | undefined;
beforeAll(() => {
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: unknown) => {
    const url = String(input);
    const polMatch = url.match(/\/v1\/clients\/([^/?]+)\/policies/);
    if (polMatch) {
      const cid = polMatch[1];
      return new Response(
        JSON.stringify({ data: mockPolicies.filter((p) => p.client_id === cid) }),
        { status: 200 },
      );
    }
    const cliMatch = url.match(/\/v1\/clients\/([^/?]+)$/);
    if (cliMatch) {
      const found = mockClients.find((c) => c.id === cliMatch[1]);
      return found
        ? new Response(JSON.stringify(found), { status: 200 })
        : new Response(JSON.stringify({ error_code: "NOT_FOUND" }), { status: 404 });
    }
    if (url.includes("/v1/clients")) {
      return new Response(JSON.stringify({ data: mockClients, pagination: { has_more: false } }), { status: 200 });
    }
    return new Response(JSON.stringify({ error_code: "NOT_FOUND" }), { status: 404 });
  }) as unknown as typeof fetch);
});
afterAll(() => {
  fetchSpy?.mockRestore();
});

import { resetSimRandom } from "@evergreen/shared";
import { coiRouter, clearCoiPdfStore } from "../routes/coi";
import { createTestApp, createTables, authHeader } from "./setup";

const app = createTestApp({ coi: coiRouter });

function postCoi(body: any, headers: Record<string, string> = {}) {
  return app.request("/v1/documents/coi/generate", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeAll(() => {
  createTables(testSqlite);
});

describe("POST /v1/documents/coi/generate - auth", () => {
  it("returns 401 without auth", async () => {
    const res = await postCoi({ policy_id: "POL-001", certificate_holder: { name: "Test" } });
    expect(res.status).toBe(401);
  });

  it("returns 403 with wrong scope", async () => {
    const headers = await authHeader(["ecm:documents:read"]);
    const res = await postCoi({ policy_id: "POL-001", certificate_holder: { name: "Test" } }, headers);
    expect(res.status).toBe(403);
  });
});

describe("POST /v1/documents/coi/generate - validation", () => {
  it("returns 400 when policy_id is missing", async () => {
    const headers = await authHeader(["ecm:documents:write"]);
    const res = await postCoi({ certificate_holder: { name: "Test" } }, headers);
    expect(res.status).toBe(400);
  });

  it("returns 400 when certificate_holder is missing", async () => {
    const headers = await authHeader(["ecm:documents:write"]);
    const res = await postCoi({ policy_id: "POL-001" }, headers);
    expect(res.status).toBe(400);
  });

  it("returns 400 when certificate_holder.name is missing", async () => {
    const headers = await authHeader(["ecm:documents:write"]);
    const res = await postCoi({ policy_id: "POL-001", certificate_holder: { address: "123 St" } }, headers);
    expect(res.status).toBe(400);
  });

  it("returns 400 for non-existent policy", async () => {
    const headers = await authHeader(["ecm:documents:write"]);
    const res = await postCoi({ policy_id: "POL-999", certificate_holder: { name: "Test" } }, headers);
    expect(res.status).toBe(400);
  });

  it("returns 400 for non-active policy", async () => {
    const headers = await authHeader(["ecm:documents:write"]);
    const res = await postCoi({ policy_id: "POL-002", certificate_holder: { name: "Test" } }, headers);
    expect(res.status).toBe(400);
  });
});

describe("POST /v1/documents/coi/generate - success", () => {
  it("generates COI document for active policy", async () => {
    const headers = await authHeader(["ecm:documents:write"]);
    const res = await postCoi({
      policy_id: "POL-001",
      certificate_holder: { name: "ACME Corp", address: { street: "789 Business Blvd", city: "Chicago", state: "IL", zip: "60601" } },
      description: "COI for vendor requirement",
    }, headers);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.document_id).toStartWith("doc_");
    expect(body.client_id).toBe("CLI-001");
    expect(body.policy_id).toBe("POL-001");
    expect(body.document_type).toBe("coi");
    expect(body.status).toBe("generated");
    expect(body.certificate_holder.name).toBe("ACME Corp");
    expect(body.coverage_summary.policy_type).toBe("personal_auto");
    expect(body.coverage_summary.coverages.length).toBe(2);
    expect(body.created_at).toBeDefined();
  });

  it("generates COI with minimal fields", async () => {
    const headers = await authHeader(["ecm:documents:write"]);
    const res = await postCoi({
      policy_id: "POL-001",
      certificate_holder: { name: "Simple Corp" },
    }, headers);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.certificate_holder.name).toBe("Simple Corp");
    expect(body.description).toContain("Certificate of Insurance");
    expect(body.file_size_bytes).toBeGreaterThan(500);
  });

  it("supports POST /v1/coi alias and serves real ACORD 25 PDF bytes at GET /v1/documents/coi/:id/pdf", async () => {
    const writeHeaders = await authHeader(["ecm:documents:write", "ecm:documents:read"]);
    const res = await app.request("/v1/coi", {
      method: "POST",
      headers: { ...writeHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        policy_id: "POL-001",
        holder_name: "Metro Event Center LLC",
        holder_address: "500 Convention Way, Austin, TX 78701",
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.file_size_bytes).toBeGreaterThan(500);

    const pdfRes = await app.request(body.pdf_url, {
      headers: writeHeaders,
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("Content-Type")).toBe("application/pdf");
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(pdfBytes.length).toBe(body.file_size_bytes);
    expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe("%PDF-");
  });

  it("evicts cached COI PDFs on clearCoiPdfStore() and replays identical document_id after resetSimRandom()", async () => {
    const headers = await authHeader(["ecm:documents:write", "ecm:documents:read"]);
    resetSimRandom();
    const res1 = await app.request("/v1/coi", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        policy_id: "POL-001",
        holder_name: "Reset Isolation Venue LLC",
      }),
    });
    expect(res1.status).toBe(201);
    const body1 = await res1.json();

    const beforeClear = await app.request(body1.pdf_url, { headers });
    expect(beforeClear.status).toBe(200);

    // Deleting SQLite rows alone leaves the in-memory PDF cache populated; clearCoiPdfStore() evicts it.
    testSqlite.exec("DELETE FROM documents");
    clearCoiPdfStore();
    const afterClear = await app.request(body1.pdf_url, { headers });
    expect(afterClear.status).toBe(404);

    resetSimRandom();
    const res2 = await app.request("/v1/coi", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        policy_id: "POL-001",
        holder_name: "Reset Isolation Venue LLC",
      }),
    });
    expect(res2.status).toBe(201);
    const body2 = await res2.json();
    expect(body2.document_id).toBe(body1.document_id);
  });

  it("pdf for a seeded COI is not fabricated", async () => {
    clearCoiPdfStore();
    testSqlite
      .prepare(
        `INSERT OR REPLACE INTO documents
          (document_id, client_id, document_type, filename, mime_type, file_size_bytes, upload_date, status, tags)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "DOC-SEED-COI-001",
        "CLI-001",
        "coi",
        "COI-POL-001-seeded.pdf",
        "application/pdf",
        1024,
        "2026-01-15T00:00:00Z",
        "uploaded",
        "[]",
      );

    const headers = await authHeader(["ecm:documents:read"]);
    const res = await app.request("/v1/documents/coi/DOC-SEED-COI-001/pdf", { headers });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error_code).toBe("NOT_FOUND");

    const aliasRes = await app.request("/v1/coi/DOC-SEED-COI-001/pdf", { headers });
    expect(aliasRes.status).toBe(404);
  });

  it("A-27: sanitizes non-WinAnsi Unicode (arrows, non-breaking hyphen, Polish chars) without 500", async () => {
    const headers = await authHeader(["ecm:documents:write", "ecm:documents:read"]);
    const res = await postCoi(
      {
        policy_id: "POL-001",
        certificate_holder: {
          name: "Łódź Logistics → North\u2011East LLC",
          address: { street: "100 Piotrkowska → Suite 2", city: "Łódź", state: "IL", zip: "60601" },
        },
        description: "Coverage → tenant\u2011lease requirement for Łódź warehouse",
      },
      headers,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.file_size_bytes).toBeGreaterThan(500);
    const pdfRes = await app.request(body.pdf_url, { headers });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toContain("application/pdf");
  });
});

