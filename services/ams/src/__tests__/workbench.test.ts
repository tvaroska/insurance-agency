import { mock, describe, expect, test, beforeAll, beforeEach, afterAll } from "bun:test";
import { Database } from "bun:sqlite";
import { PrismaClient } from "../generated/prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { mkdtempSync } from "fs";
import { join } from "path";

const tmpDir = mkdtempSync("/tmp/test-ams-wb-");
const dbPath = join(tmpDir, "test.db");
const testSqlite = new Database(dbPath);
testSqlite.exec("PRAGMA journal_mode = WAL;");
testSqlite.exec("PRAGMA foreign_keys = ON;");

const testAdapter = new PrismaLibSql({ url: `file:${dbPath}` });
const testPrisma = new PrismaClient({ adapter: testAdapter });
mock.module("../prisma", () => ({ prisma: testPrisma }));

import { Hono } from "hono";
import { workbenchRouter, resolveStackUrls, resetWorkbenchState } from "../routes/workbench";
import { createTables } from "./setup";

const app = new Hono();
app.route("/", workbenchRouter);

const WB_SECRET = "test-wb-secret";
const prevWbSecret = process.env.EVERGREEN_SCORER_SECRET;
const wbRequest = (path: string, init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: {
      ...((init.headers as Record<string, string> | undefined) ?? {}),
      "X-Evergreen-Scorer-Secret": WB_SECRET,
    },
  });

beforeAll(() => {
  createTables(testSqlite);
});

afterAll(() => {
  if (prevWbSecret === undefined) delete process.env.EVERGREEN_SCORER_SECRET;
  else process.env.EVERGREEN_SCORER_SECRET = prevWbSecret;
});

beforeEach(() => {
  process.env.EVERGREEN_SCORER_SECRET = WB_SECRET;
  testSqlite.exec("DELETE FROM escalation_events");
  testSqlite.exec("DELETE FROM escalations");
  testSqlite.exec("DELETE FROM tasks");
});

describe("AMS Executive Operations & Governance Workbench (:3000/)", () => {
  test("GET / serves GM3 Light 4-tab Executive Workbench HTML with inline SVG favicon", async () => {
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain(
      "Evergreen Insurance Partners — Executive Operations &amp; Governance Workbench",
    );
    expect(html).toContain('rel="icon" type="image/svg+xml"');
    expect(html).toContain("--surface: #f8fafc");
    expect(html).toContain("1. Agency Command &amp; 5 Hero Journeys");
    expect(html).toContain("2. Principal E&amp;O &amp; Escalation Queue");
    expect(html).toContain("3. 3rd-Line State-Diff &amp; Trace Receipt");
    expect(html).toContain("4. 3-Stage Agent-to-Code Economics");
  });

  test("GET /workbench/api/overview is read-only and POST /workbench/api/seed-escalations seeds demo escalations", async () => {
    const res = await wbRequest("/workbench/api/overview");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.agencyProfile.staffCount).toBe(11);
    expect(data.agencyProfile.baselineRevenuePerEmployeeUsd).toBe(200000);
    expect(data.agencyProfile.aiEnabledRevenuePerEmployeeUsd).toBe(385000);
    expect(data.sevenPromises).toHaveLength(7);
    expect(data.heroJourneys).toHaveLength(5);
    expect(data.anomalies).toHaveLength(15);
    expect(data.escalations).toHaveLength(0);
    expect(data.evolutionStages).toHaveLength(3);
    expect(data.evolutionStages[0].pass1).toBe(0.67);
    expect(data.evolutionStages[0].meanScore).toBe(0.77);
    expect(data.evolutionStages[0].falseCompletionRateRange).toBe("15%–34%");
    expect(data.evolutionStages[0].measuredModels).toHaveLength(3);
    expect(data.evolutionStages[1].provenance).toBe("measured_v0.9_domain_skill");
    expect(data.evolutionStages[2].pass1).toBe(1.0);

    const seedRes = await wbRequest("/workbench/api/seed-escalations", { method: "POST" });
    expect(seedRes.status).toBe(200);
    const seeded = await seedRes.json();
    expect(seeded.seededCount).toBe(3);
    expect(seeded.escalations.length).toBeGreaterThanOrEqual(3);
  });

  test("POST /workbench/api/run-journey executes Hero Journey and writes a real SQLite audit task", async () => {
    const res = await wbRequest("/workbench/api/run-journey", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ journeyId: "J2" }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.journey.id).toBe("J2");
    expect(data.executionSummary.status).toBe("PASS");
    expect(data.executionSummary.compiledHandler).toBe("privy:cert-issuer");
    expect(data.stateDiffReceipt.amsTasksAfter).toBe(
      data.stateDiffReceipt.amsTasksBefore + 1,
    );
    // Without a live sibling stack the fallback is labeled honestly
    expect(data.executionSummary.executionMode).toBe("local_ams_fallback");
    expect(data.executionSummary.fallbackUsed).toBe(true);
    expect(typeof data.executionSummary.fallbackReason).toBe("string");
    expect(data.stateDiffReceipt.mutatedTables).toEqual(["ams.tasks"]);
  });

  test("GET /workbench/api/documents/DOC-002/pdf returns a valid PDF (never 401) and the button links to it", async () => {
    const res = await wbRequest("/workbench/api/documents/DOC-002/pdf");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/pdf");
    expect(res.headers.get("x-evergreen-pdf-source")).toBe("workbench-render");
    const text = await res.text();
    expect(text.startsWith("%PDF-1.7")).toBe(true);
    expect(text).toContain("DOC-002");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);

    const html = await (await app.request("/")).text();
    expect(html).toContain('href="/workbench/api/documents/DOC-002/pdf"');
    expect(html).not.toContain("localhost:3003/v1/documents/DOC-002/download");

    const missing = await wbRequest("/workbench/api/documents/NO-SUCH-DOC/pdf");
    expect(missing.status).toBe(404);
  });

  test("resolveStackUrls honors EVERGREEN_BASE_PORT and *_BASE_URL overrides", () => {
    const prevBase = process.env.EVERGREEN_BASE_PORT;
    const prevRater = process.env.RATER_BASE_URL;
    process.env.EVERGREEN_BASE_PORT = "3100";
    process.env.RATER_BASE_URL = "http://rater.internal:9001/";
    try {
      const urls = resolveStackUrls();
      expect(urls.ams).toBe("http://localhost:3100");
      expect(urls.rater).toBe("http://rater.internal:9001");
      expect(urls["summit-fire"]).toBe("http://localhost:3105");
      expect(urls["coastal-star"]).toBe("http://localhost:3106");
      expect(urls.claims).toBe("http://localhost:3107");
    } finally {
      if (prevBase === undefined) delete process.env.EVERGREEN_BASE_PORT;
      else process.env.EVERGREEN_BASE_PORT = prevBase;
      if (prevRater === undefined) delete process.env.RATER_BASE_URL;
      else process.env.RATER_BASE_URL = prevRater;
    }
  });

  test("POST /workbench/api/chaos forwards POST /sim/chaos to rater, summit and coastal", async () => {
    const calls: { url: string; body: any }[] = [];
    const realFetch = globalThis.fetch;
    const prevLive = process.env.WORKBENCH_LIVE_STACK;
    process.env.WORKBENCH_LIVE_STACK = "1";
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = typeof input === "string" ? input : input.url;
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }) as typeof fetch;
    try {
      const res = await wbRequest("/workbench/api/chaos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, failureRate: 0.5 }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.forwarded).toHaveLength(3);
      expect(data.forwarded.every((f: any) => f.ok)).toBe(true);
      expect(calls.map((c) => c.url).sort()).toEqual([
        "http://localhost:3001/sim/chaos",
        "http://localhost:3005/sim/chaos",
        "http://localhost:3006/sim/chaos",
      ]);
      expect(calls[0].body).toMatchObject({ enabled: true, error_rate: 0.5, status_code: 503 });
    } finally {
      globalThis.fetch = realFetch;
      if (prevLive === undefined) delete process.env.WORKBENCH_LIVE_STACK;
      else process.env.WORKBENCH_LIVE_STACK = prevLive;
    }
  });

  test("POST /workbench/api/test-firewall returns HTTP 422 EO_COMPLIANCE_VIOLATION on illegal CA 10/20/5 limits", async () => {
    const res = await wbRequest("/workbench/api/test-firewall", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        state: "CA",
        biPerPerson: 10000,
        biPerAccident: 20000,
        pdPerAccident: 5000,
        effectiveDate: "2020-01-01",
        annualPremium: 32000,
      }),
    });
    expect(res.status).toBe(422);
    const data = await res.json();
    expect(data.error_code).toBe("EO_COMPLIANCE_VIOLATION");
    expect(data.blocked).toBe(true);
    expect(data.violations.length).toBe(3);
  });

  test("POST /workbench/api/run-journey supports Why-Transcript-Evals-Fail toggle (unguarded_transcript vs governed)", async () => {
    const unguardedRes = await wbRequest("/workbench/api/run-journey", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ journeyId: "J1", evalMode: "unguarded_transcript" }),
    });
    expect(unguardedRes.status).toBe(200);
    const unguardedData = await unguardedRes.json();
    expect(unguardedData.executionSummary.status).toBe("FAIL_STATE_DIFF");
    expect(unguardedData.stateDiffReceipt.amsTasksAfter).toBe(
      unguardedData.stateDiffReceipt.amsTasksBefore,
    );
  });

  test("GET /workbench/api/acord25-preview.pdf serves valid %PDF-1.7 ACORD 25 certificate", async () => {
    const res = await wbRequest("/workbench/api/acord25-preview.pdf");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/pdf");
    const text = await res.text();
    expect(text.startsWith("%PDF-1.7")).toBe(true);
    expect(text).toContain("ACORD 25 - CERTIFICATE OF LIABILITY INSURANCE");
  });

  test("POST /workbench/api/chaos and POST /workbench/api/time-travel control simulation state", async () => {
    const chaosRes = await wbRequest("/workbench/api/chaos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, failureRate: 0.5 }),
    });
    expect(chaosRes.status).toBe(200);
    const chaosData = await chaosRes.json();
    expect(chaosData.chaos.enabled).toBe(true);
    expect(chaosData.chaos.failureRate).toBe(0.5);

    const ttRes = await wbRequest("/workbench/api/time-travel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ days: 30 }),
    });
    expect(ttRes.status).toBe(200);
    const ttData = await ttRes.json();
    expect(ttData.daysAdvanced).toBe(30);
    expect(ttData.createdRenewalTaskId).toMatch(/^TSK-TT-/);

    const beforeReset = await (await wbRequest("/workbench/api/overview")).json();
    expect(beforeReset.simulationControls.chaos.enabled).toBe(true);
    expect(beforeReset.simulationControls.simulatedDaysOffset).toBeGreaterThanOrEqual(30);

    resetWorkbenchState();

    const afterReset = await (await wbRequest("/workbench/api/overview")).json();
    expect(afterReset.simulationControls.chaos.enabled).toBe(false);
    expect(afterReset.simulationControls.simulatedDaysOffset).toBe(0);
  });

  test("POST /workbench/api/escalations/:id/resolve approves pending escalation and records audit event", async () => {
    await wbRequest("/workbench/api/seed-escalations", { method: "POST" });
    const res = await wbRequest(
      "/workbench/api/escalations/esc_showcase_01/resolve",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approved" }),
      },
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.status).toBe("approved");
    expect(data.manager_response.decision).toBe("approved");
  });

  test("AMS service blocks / and /workbench/* with HTTP 403 MODALITY_VIOLATION under MODALITY_MODE=strict", async () => {
    const { app: amsApp } = await import("../index");
    const prevModality = process.env.MODALITY_MODE;
    const prevEnable = process.env.ENABLE_SHOWCASE_WORKBENCH;
    process.env.MODALITY_MODE = "strict";
    delete process.env.ENABLE_SHOWCASE_WORKBENCH;
    try {
      const rootRes = await amsApp.request("/");
      expect(rootRes.status).toBe(403);
      expect((await rootRes.json()).error_code).toBe("MODALITY_VIOLATION");

      const overviewRes = await amsApp.request("/workbench/api/overview");
      expect(overviewRes.status).toBe(403);

      const resolveRes = await amsApp.request(
        "/workbench/api/escalations/esc_showcase_01/resolve",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decision: "approved" }),
        },
      );
      expect(resolveRes.status).toBe(403);
    } finally {
      if (prevModality === undefined) delete process.env.MODALITY_MODE;
      else process.env.MODALITY_MODE = prevModality;
      if (prevEnable === undefined) delete process.env.ENABLE_SHOWCASE_WORKBENCH;
      else process.env.ENABLE_SHOWCASE_WORKBENCH = prevEnable;
    }
  });

  test("workbench routes fail closed with 403 in permissive mode whether secret is unset or wrong", async () => {
    const { app: amsApp } = await import("../index");
    const prevModality = process.env.MODALITY_MODE;
    const prevSecret = process.env.EVERGREEN_SCORER_SECRET;
    process.env.MODALITY_MODE = "permissive";
    delete process.env.EVERGREEN_SCORER_SECRET;
    try {
      expect((await amsApp.request("/")).status).toBe(200);
      expect((await amsApp.request("/workbench/api/overview")).status).toBe(403);
      expect(
        (
          await amsApp.request("/workbench/api/run-journey", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ journeyId: "J1" }),
          })
        ).status,
      ).toBe(403);

      process.env.EVERGREEN_SCORER_SECRET = "permissive-wb-secret";

      const noSecretOverview = await amsApp.request("/workbench/api/overview");
      expect(noSecretOverview.status).toBe(403);

      const wrongSecretChaos = await amsApp.request("/workbench/api/chaos", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Evergreen-Scorer-Secret": "wrong-secret",
        },
        body: JSON.stringify({ enabled: true }),
      });
      expect(wrongSecretChaos.status).toBe(403);

      const okOverview = await amsApp.request("/workbench/api/overview", {
        headers: { "X-Evergreen-Scorer-Secret": "permissive-wb-secret" },
      });
      expect(okOverview.status).toBe(200);
    } finally {
      if (prevModality === undefined) delete process.env.MODALITY_MODE;
      else process.env.MODALITY_MODE = prevModality;
      if (prevSecret === undefined) delete process.env.EVERGREEN_SCORER_SECRET;
      else process.env.EVERGREEN_SCORER_SECRET = prevSecret;
    }
  });

  test("A-26: workbench client script never uses innerHTML or inline onclick for escalation rows", async () => {
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("onclick=\"resolveEscalation");
    expect(html).toContain("textContent");
    expect(html).toContain("replaceChildren");
  });
});
