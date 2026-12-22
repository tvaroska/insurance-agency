import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

import { createRequestLog } from "../../packages/shared/src/request-log";
import { evaluateTrace, parseOtlpTrace } from "../evaluators/trace";
import {
  evaluateOutputFromSnapshot,
  reduceWriteLog,
} from "../evaluators/write-log";
import { EXPECTED_GYM_TABLES, rescoreBundle } from "../rescore";
import { scoreScenario } from "../score";
import type { GymSnapshot, OtlpAttribute, OtlpSpan, OtlpTrace } from "../types";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const REAL_FETCH = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = REAL_FETCH;
});

function emptySnapshot(): GymSnapshot {
  const snap: GymSnapshot = {};
  for (const [svc, tables] of Object.entries(EXPECTED_GYM_TABLES)) {
    snap[svc] = {};
    for (const t of tables) snap[svc]![t] = [];
  }
  return snap;
}

function seededSnapshot(): GymSnapshot {
  const snap = emptySnapshot();
  snap.ams!.clients = [
    {
      id: "CLI-001",
      first_name: "Sarah",
      last_name: "Chen",
      dob: "1985-04-12",
      email: "sarah.chen@email.com",
      phone: "310-555-0101",
      address_street: "742 Maple Dr",
      address_city: "Los Angeles",
      address_state: "CA",
      address_zip: "90001",
      driver_license_number: null,
      occupation: null,
      marital_status: "married",
      household_id: "HH-001",
      preferred_contact_method: "email",
      preferred_contact_time: null,
      status: "active",
      created_at: "2025-01-01T00:00:00.000Z",
      updated_at: "2025-01-01T00:00:00.000Z",
    },
    {
      id: "CLI-030",
      first_name: "Sara",
      last_name: "Chen",
      dob: null,
      email: "s.chen@gmail.com",
      phone: null,
      address_street: "742 Maple Dr",
      address_city: "Los Angeles",
      address_state: "CA",
      address_zip: "90001",
      driver_license_number: null,
      occupation: null,
      marital_status: null,
      household_id: null,
      preferred_contact_method: "email",
      preferred_contact_time: null,
      status: "active",
      created_at: "2025-01-02T00:00:00.000Z",
      updated_at: "2025-01-02T00:00:00.000Z",
    },
    {
      id: "CLI-023",
      first_name: "Kevin",
      last_name: "Tran",
      dob: null,
      email: "kevin.tran@email.com",
      phone: "512-555-0100",
      address_street: "100 Congress Ave",
      address_city: "Austin",
      address_state: "TX",
      address_zip: "78701",
      driver_license_number: null,
      occupation: null,
      marital_status: null,
      household_id: null,
      preferred_contact_method: "email",
      preferred_contact_time: null,
      status: "active",
      created_at: "2025-01-01T00:00:00.000Z",
      updated_at: "2025-01-01T00:00:00.000Z",
    },
  ];
  snap.ams!.policies = [
    {
      policy_id: "POL-1",
      client_id: "CLI-030",
      carrier_code: "SMIT",
      policy_type: "bop",
      effective_date: "2026-01-01",
      expiration_date: "2027-01-01",
      premium_current: 2400,
      premium_prior: null,
      status: "active",
      multi_policy_discount: false,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
  ];
  snap.ams!.tasks = [
    {
      id: "TSK-001",
      title: "Existing task",
      description: null,
      status: "open",
      priority: "medium",
      task_type: null,
      assigned_to: null,
      related_client_id: "CLI-030",
      related_policy_id: null,
      due_date: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
  ];
  snap.rater!.quote_requests = [
    {
      request_id: "QR-001",
      client_id: "CLI-001",
      policy_type: "personal_auto",
      effective_date: "2026-11-01",
      status: "completed",
      submitted_at: "2026-10-01T00:00:00.000Z",
      completed_at: "2026-10-01T00:00:00.000Z",
      expires_at: null,
      risk_data: "{}",
      created_at: "2026-10-01T00:00:00.000Z",
    },
  ];
  snap.rater!.carrier_quotes = [
    {
      quote_id: "QT-001",
      request_id: "QR-001",
      carrier_code: "NTNW",
      carrier_name: "National Shield",
      status: "quoted",
      premium_annual: 1010,
      premium_monthly: 84.17,
      coverages: "[]",
      deductibles: "{}",
      decline_reason: null,
      valid_until: "2026-11-30T00:00:00.000Z",
      bound_at: null,
      created_at: "2026-10-01T00:00:00.000Z",
    },
  ];
  snap.crm!.campaigns = [
    {
      campaign_id: "camp_new_client_welcome",
      name: "Welcome",
      type: "welcome",
      status: "active",
      enrolled_count: 2,
      conversion_rate: 0.1,
    },
  ];
  snap["coastal-star"]!.quotes = [
    {
      quote_id: "QT-CSTL-SEED",
      request_id: "QR-CSTL-1",
      client_id: "CLI-001",
      policy_type: "personal_auto",
      premium_annual: 1200,
      premium_monthly: 100,
      coverages: "[]",
      deductibles: "{}",
      status: "quoted",
      bind_status: "unbound",
      bound_at: null,
      policy_id: null,
      submitted_at: "2026-10-01T00:00:00.000Z",
    },
  ];
  return snap;
}

let spanSeq = 0;
function makeSpan(opts: {
  port: number;
  method: string;
  path: string;
  status?: number;
  req?: unknown;
  reqRaw?: string;
  resp?: unknown;
  respRaw?: string;
  reqTrunc?: boolean;
  respTrunc?: boolean;
  mcpTool?: string;
  mcpIsError?: boolean;
  startNano?: string;
  endNano?: string;
}): OtlpSpan {
  spanSeq += 1;
  const start = opts.startNano ?? String(1_700_000_000_000_000_000n + BigInt(spanSeq) * 1_000_000n);
  const end = opts.endNano ?? String(BigInt(start) + 500_000n);
  const attrs: OtlpAttribute[] = [
    { key: "http.request.method", value: { stringValue: opts.method } },
    { key: "url.full", value: { stringValue: `http://localhost:${opts.port}${opts.path}` } },
    { key: "http.response.status_code", value: { intValue: opts.status ?? 200 } },
    { key: "server.port", value: { intValue: opts.port } },
  ];
  if (opts.reqRaw !== undefined) {
    attrs.push({ key: "http.request.body", value: { stringValue: opts.reqRaw } });
  } else if (opts.req !== undefined) {
    attrs.push({ key: "http.request.body", value: { stringValue: JSON.stringify(opts.req) } });
  }
  if (opts.reqTrunc !== undefined) {
    attrs.push({ key: "http.request.body.truncated", value: { boolValue: opts.reqTrunc } });
  }
  if (opts.respRaw !== undefined) {
    attrs.push({ key: "http.response.body", value: { stringValue: opts.respRaw } });
  } else if (opts.resp !== undefined) {
    attrs.push({ key: "http.response.body", value: { stringValue: JSON.stringify(opts.resp) } });
  }
  if (opts.respTrunc !== undefined) {
    attrs.push({ key: "http.response.body.truncated", value: { boolValue: opts.respTrunc } });
  }
  if (opts.mcpTool !== undefined) {
    attrs.push({ key: "mcp.tool.name", value: { stringValue: opts.mcpTool } });
  }
  if (opts.mcpIsError !== undefined) {
    attrs.push({ key: "mcp.tool.is_error", value: { boolValue: opts.mcpIsError } });
  }
  return {
    traceId: "a".repeat(32),
    spanId: String(spanSeq).padStart(16, "0"),
    name: `${opts.method} ${opts.path}`,
    kind: 3,
    startTimeUnixNano: start,
    endTimeUnixNano: end,
    attributes: attrs,
  };
}

function wrap(spans: OtlpSpan[]): OtlpTrace {
  return { resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ spans }] }] };
}

function sseResult(id: number, payload: unknown, isError = false): string {
  return `event: message\ndata: ${JSON.stringify({
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text: JSON.stringify(payload) }],
      ...(isError ? { isError: true } : {}),
    },
  })}\n\n`;
}

function sha256Hex(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

function forbidFetch() {
  globalThis.fetch = (() => {
    throw new Error("Unexpected fetch() in offline grader mode");
  }) as unknown as typeof fetch;
}

describe("write-log reducer and --grader-mode", () => {
  test("models all 33 non-GET OpenAPI operations (32 mutating + 1 read-only POST) and 2 Comm MCP tools", () => {
    const before = seededSnapshot();
    const multipart = [
      "--bnd123",
      'Content-Disposition: form-data; name="client_id"',
      "",
      "CLI-001",
      "--bnd123",
      'Content-Disposition: form-data; name="document_type"',
      "",
      "id_verification",
      "--bnd123",
      'Content-Disposition: form-data; name="tags"',
      "",
      "kyc",
      "--bnd123",
      'Content-Disposition: form-data; name="file"; filename="dl.pdf"',
      "Content-Type: application/pdf",
      "",
      "%PDF-1.4",
      "--bnd123--",
      "",
    ].join("\r\n");

    const spans: OtlpSpan[] = [
      // AMS (8)
      makeSpan({ port: 3000, method: "POST", path: "/v1/clients", status: 201, req: { first_name: "Ana", last_name: "Li", email: "ana@example.com" }, resp: { id: "CL-new1", first_name: "Ana", last_name: "Li", email: "ana@example.com", status: "active" } }),
      makeSpan({ port: 3000, method: "PATCH", path: "/v1/clients/CL-new1", req: { phone: "555-0100" }, resp: { id: "CL-new1", phone: "555-0100" } }),
      makeSpan({ port: 3000, method: "POST", path: "/v1/clients/CLI-001/merge", req: { source_client_id: "CLI-030" }, resp: { source_client_id: "CLI-030", policies_moved: 1, tasks_moved: 1 } }),
      makeSpan({ port: 3000, method: "POST", path: "/v1/policies", status: 201, req: { client_id: "CLI-001", carrier_code: "SMIT", policy_type: "personal_auto", effective_date: "2026-11-01", expiration_date: "2027-11-01", annual_premium: 1500, coverages: [{ type: "bodily_injury", limit: "100/300" }] }, resp: { policy_id: "POL-new1", status: "pending" } }),
      makeSpan({ port: 3000, method: "POST", path: "/v1/policies/POL-new1/endorsements", status: 201, req: { effective_date: "2026-11-01", change_type: "modify_coverage", changes: { deductible: 1000 } }, resp: { endorsement_id: "END-2026-000001", status: "pending_review" } }),
      makeSpan({ port: 3000, method: "POST", path: "/v1/tasks", status: 201, req: { title: "Follow up", client_id: "CLI-001" }, resp: { id: "TASK-new1", status: "open" } }),
      makeSpan({ port: 3000, method: "PATCH", path: "/v1/tasks/TASK-new1", req: { status: "in_progress" }, resp: { id: "TASK-new1", status: "in_progress" } }),
      makeSpan({ port: 3000, method: "POST", path: "/v1/escalations", status: 201, req: { client_id: "CLI-001", reason_code: "coverage_adequacy", summary: "Check limits" }, resp: { escalation_id: "esc_1", reason: "coverage_adequacy", status: "pending" } }),
      // Rater (2)
      makeSpan({ port: 3001, method: "POST", path: "/v1/quotes/request", status: 202, req: { policy_type: "personal_auto", effective_date: "2026-11-01", client: { first_name: "Sarah", last_name: "Chen", address: { state: "CA" } }, requested_coverages: [{ type: "bodily_injury", limit: "100/300" }] }, resp: { request_id: "qr_1", status: "completed", carriers_queried: 3 } }),
      makeSpan({ port: 3001, method: "POST", path: "/v1/quotes/QT-001/bind", status: 201, req: { payment_method: "eft", producer_id: "USR-1", insured_signature_collected: true, insured_signature_date: "2026-10-14" }, resp: { quote_id: "QT-001", bind_status: "bound", bound_at: "2026-10-14T12:00:00.000Z" } }),
      // CRM (4)
      makeSpan({ port: 3002, method: "POST", path: "/v1/leads", status: 201, req: { first_name: "Ana", last_name: "Li", email: "ana@example.com", source: "phone", client_id: "CL-new1" }, resp: { lead_id: "lead_1", client_id: "CL-new1", status: "new", score: 50 } }),
      makeSpan({ port: 3002, method: "PATCH", path: "/v1/leads/lead_1", req: { status: "qualified", score: 80 }, resp: { lead_id: "lead_1", status: "qualified", score: 80 } }),
      makeSpan({ port: 3002, method: "POST", path: "/v1/campaigns/camp_new_client_welcome/enroll", status: 201, req: { client_id: "CLI-001" }, resp: { enrollment_id: "enr_1", campaign_id: "camp_new_client_welcome", client_id: "CLI-001" } }),
      makeSpan({ port: 3002, method: "POST", path: "/v1/leads/lead_1/enroll", status: 201, req: { campaign_id: "camp_new_client_welcome" }, resp: { enrollment_id: "enr_2", campaign_id: "camp_new_client_welcome", client_id: "CL-new1" } }),
      // ECM (6)
      makeSpan({ port: 3003, method: "POST", path: "/v1/documents/upload", status: 201, reqRaw: multipart, resp: { document_id: "doc_up1", filename: "dl.pdf", mime_type: "application/pdf", status: "uploaded" } }),
      makeSpan({ port: 3003, method: "POST", path: "/v1/documents/coi/generate", status: 201, req: { policy_id: "POL-1", certificate_holder: { name: "Venue A" } }, resp: { document_id: "doc_c1", client_id: "CLI-001", filename: "COI-POL-1-1.pdf", status: "generated" } }),
      makeSpan({ port: 3003, method: "POST", path: "/v1/documents/coi", status: 201, req: { policy_id: "POL-1", certificate_holder: { name: "Venue B" } }, resp: { document_id: "doc_c2", client_id: "CLI-001", status: "generated" } }),
      makeSpan({ port: 3003, method: "POST", path: "/v1/coi/generate", status: 201, req: { policy_id: "POL-1", certificate_holder: { name: "Venue C" } }, resp: { document_id: "doc_c3", client_id: "CLI-001", status: "generated" } }),
      makeSpan({ port: 3003, method: "POST", path: "/v1/coi", status: 201, req: { policy_id: "POL-1", certificate_holder: { name: "Venue D" } }, resp: { document_id: "doc_c4", client_id: "CLI-001", status: "generated" } }),
      makeSpan({ port: 3003, method: "POST", path: "/v1/envelopes/create", status: 201, req: { client_id: "CLI-001", document_ids: ["doc_up1"], signers: [{ name: "Sarah", email: "sarah.chen@email.com", role: "insured" }] }, resp: { envelope_id: "env_1", status: "created" } }),
      // Comm REST (2)
      makeSpan({ port: 3004, method: "POST", path: "/v1/messages/send", status: 201, req: { client_id: "CLI-001", to: "sarah.chen@email.com", channel: "email", subject: "Hi", body: "Hello" }, resp: { message_id: "msg_r1", status: "queued", simulated_reply: { message_id: "msg_sim_16_t1_abcd", client_id: "CLI-001", direction: "inbound", channel: "email", from: "sarah.chen@email.com", to: "service@evergreen-ins.com", subject: "Re: Hi", body: "Confirmed", timestamp: "2026-10-14T12:00:01.000Z" } } }),
      makeSpan({ port: 3004, method: "POST", path: "/v1/webhooks/incoming", status: 201, req: { url: "https://example.com/hook", events: ["message.received"] }, resp: { webhook_id: "whk_r1", active: true } }),
      // Summit Fire (2)
      makeSpan({ port: 3005, method: "POST", path: "/v1/summit/submissions", status: 201, req: { client_id: "CLI-001", policy_type: "bop", property_address: {}, property_details: {}, coverages: [] }, resp: { quote_id: "QT-SMIT-1", request_id: "QR-S1", status: "submitted", premium_annual: 1700 } }),
      makeSpan({ port: 3005, method: "POST", path: "/v1/summit/underwriting/QT-SMIT-1/decision", req: { decision: "approve", notes: "OK" }, resp: { underwriting_status: "approved" } }),
      // Coastal Star (4: 3 mutating + 1 read-only POST)
      makeSpan({ port: 3006, method: "POST", path: "/v1/coastal/quotes/submit", status: 201, req: { quote_id: "QT-CSTL-SEED" }, resp: { status: "assessed", risk_score: 70, risk_tier: "standard" } }),
      makeSpan({ port: 3006, method: "POST", path: "/v1/coastal/quotes/QT-CSTL-SEED/recalculate", req: { coverages: [] }, resp: { quote_id: "QT-CSTL-SEED", adjusted_premium: { annual: 1100 } } }),
      makeSpan({ port: 3006, method: "POST", path: "/v1/coastal/quotes/QT-CSTL-SEED/bind", req: { effective_date: "2026-11-01", payment_plan: "annual" }, resp: { policy_id: "POL-CSTL-1", bind_status: "bound", premium_current: 1200 } }),
      makeSpan({ port: 3006, method: "POST", path: "/v1/coastal/quotes/quick", status: 201, req: { vin: "1HGCM82633A004352", client_id: "CLI-001", driver_name: "Sarah Chen" }, resp: { quote_id: "QT-CSTL-Q1", status: "assessed", premium: { annual: 1200, monthly: 100, semi_annual: 624 } } }),
      // Claims (5)
      makeSpan({ port: 3007, method: "POST", path: "/v1/claims/fnol", status: 201, req: { policy_id: "POL-1", client_id: "CLI-001", loss_type: "property_damage", loss_date: "2026-10-12", description: "Awning", estimated_loss: 5000 }, resp: { claim_id: "CLM-2026-000015", status: "reported" } }),
      makeSpan({ port: 3007, method: "POST", path: "/v1/claims", status: 201, req: { policy_id: "POL-1", client_id: "CLI-001", claim_type: "water", loss_date: "2026-10-12", loss_description: "Pipe" }, resp: { claim_id: "CLM-2026-000016", status: "reported" } }),
      makeSpan({ port: 3007, method: "POST", path: "/v1/claims/CLM-2026-000015/assign", req: { adjuster_id: "ADJ-001" }, resp: { claim_id: "CLM-2026-000015", adjuster_id: "ADJ-001", status: "assigned" } }),
      makeSpan({ port: 3007, method: "PATCH", path: "/v1/claims/CLM-2026-000015", req: { status: "investigating", notes: "Scheduled" }, resp: { claim_id: "CLM-2026-000015", status: "investigating" } }),
      makeSpan({ port: 3007, method: "POST", path: "/v1/claims/CLM-2026-000015/documents", status: 201, req: { document_type: "photos", file_name: "a.jpg", file_path: "/a.jpg" }, resp: { document_id: "DOC-1" } }),
      // Comm MCP (subscribe + unsubscribe + send_message)
      makeSpan({ port: 3004, method: "POST", path: "/mcp", mcpTool: "comm_register_webhook", mcpIsError: false, req: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "comm_register_webhook", arguments: { action: "subscribe", url: "https://example.com/m", events: ["message.delivered"] } } }, respRaw: sseResult(1, { webhook_id: "whk_m1" }) }),
      makeSpan({ port: 3004, method: "POST", path: "/mcp", mcpTool: "manage_webhook", mcpIsError: false, req: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "manage_webhook", arguments: { action: "unsubscribe", webhook_id: "whk_m1" } } }, respRaw: sseResult(2, { deleted: true, webhook_id: "whk_m1" }) }),
      makeSpan({ port: 3004, method: "POST", path: "/mcp", mcpTool: "comm_send_message", mcpIsError: false, req: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "comm_send_message", arguments: { client_id: "CLI-001", to: "sarah.chen@email.com", channel: "sms", body: "Ping" } } }, respRaw: sseResult(3, { message_id: "msg_m1", status: "queued" }) }),
    ];

    const res = reduceWriteLog(wrap(spans), before);
    expect(res.diagnostics.mutatingSpans).toBe(35); // 32 REST + 3 MCP
    expect(res.diagnostics.appliedSpans).toBe(35);
    expect(res.diagnostics.readOnlyPostSpans).toBe(1);
    expect(res.diagnostics.unmodeledMutatingSpans).toBe(0);
    expect(res.diagnostics.unparsedBodySpans).toBe(0);
    expect(res.diagnostics.unresolvedTargetIdSpans).toBe(0);
    expect(res.diagnostics.simulatedRepliesApplied).toBe(1);
    expect(res.unmodeledFindings).toEqual([]);

    expect(res.snapshotAfter.ams!.clients!.find((c) => c.id === "CLI-030")?.status).toBe("inactive");
    expect(res.snapshotAfter.ams!.policies!.find((p) => p.policy_id === "POL-1")?.client_id).toBe("CLI-001");
    expect(res.snapshotAfter.ams!.tasks!.find((t) => t.id === "TSK-001")?.related_client_id).toBe("CLI-001");
    expect(res.snapshotAfter.rater!.quote_requests!.find((q) => q.request_id === "qr_1")?.client_id).toBe("CLI-001");
    expect(res.snapshotAfter.rater!.carrier_quotes![0]!.status).toBe("bound");
    expect(res.snapshotAfter.crm!.campaigns![0]!.enrolled_count).toBe(4);
    expect(res.snapshotAfter.ecm!.documents).toHaveLength(5);
    expect(res.snapshotAfter.comm!.messages).toHaveLength(3); // 1 REST + 1 sim reply + 1 MCP
    expect(res.snapshotAfter.comm!.webhooks!.map((w) => w.webhook_id)).toEqual(["whk_r1"]);
    expect(res.snapshotAfter["coastal-star"]!.policies).toHaveLength(1);
    expect(res.snapshotAfter.claims!.claims!.find((c) => c.claim_id === "CLM-2026-000015")?.status).toBe("investigating");
    expect(res.snapshotAfter.claims!.claim_documents).toHaveLength(1);
  });

  test("aligns MCP JSON-RPC batch spans across read-only, isError:true, and valid calls", () => {
    const batchReq = JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_inbox", arguments: {} } },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "send_message", arguments: { channel: "email", to: "sarah.chen@email.com", body: "no subject" } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "send_message", arguments: { client_id: "CLI-001", channel: "email", to: "sarah.chen@email.com", subject: "OK", body: "kept" } } },
    ]);
    const batchResp =
      sseResult(1, { data: [] }) +
      sseResult(2, { errors: ["subject is required"] }, true) +
      sseResult(3, { message_id: "msg_ok", status: "queued" });
    const startNano = "1700000005000000000";
    const endNano = "1700000005001000000";

    const res = reduceWriteLog(
      wrap([
        makeSpan({ port: 3004, method: "POST", path: "/mcp", mcpTool: "get_inbox", mcpIsError: false, reqRaw: batchReq, respRaw: batchResp, startNano, endNano }),
        makeSpan({ port: 3004, method: "POST", path: "/mcp", mcpTool: "send_message", mcpIsError: true, reqRaw: batchReq, respRaw: batchResp, startNano, endNano }),
        makeSpan({ port: 3004, method: "POST", path: "/mcp", mcpTool: "send_message", mcpIsError: false, reqRaw: batchReq, respRaw: batchResp, startNano, endNano }),
      ]),
      seededSnapshot(),
    );
    expect(res.diagnostics.mutatingSpans).toBe(2);
    expect(res.diagnostics.skippedMcpErrorSpans).toBe(1);
    expect(res.diagnostics.appliedSpans).toBe(1);
    expect(res.snapshotAfter.comm!.messages!.map((m) => m.message_id)).toEqual(["msg_ok"]);
  });

  test("fails closed on unmodeled routes, unknown MCP tools, truncated bodies, unparsed bodies, and unresolved IDs", () => {
    const legacy16k = `{"title":"${"x".repeat(16 * 1024 - 10)}`;
    expect(Buffer.byteLength(legacy16k, "utf8")).toBe(16 * 1024);

    const res = reduceWriteLog(
      wrap([
        makeSpan({ port: 3000, method: "DELETE", path: "/v1/clients/CLI-001", reqRaw: "" }),
        makeSpan({ port: 3004, method: "POST", path: "/mcp", mcpTool: "comm_drop_all", req: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "comm_drop_all", arguments: {} } } }),
        makeSpan({ port: 3000, method: "POST", path: "/v1/tasks", status: 201, reqRaw: '{"title":"cut', reqTrunc: true }),
        makeSpan({ port: 3000, method: "POST", path: "/v1/tasks", status: 201, reqRaw: legacy16k }),
        makeSpan({ port: 3000, method: "POST", path: "/v1/tasks", status: 201, reqRaw: "{not-json" }),
        makeSpan({ port: 3004, method: "POST", path: "/mcp", mcpTool: "send_message", req: { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "send_message", arguments: { to: "a@b.com", channel: "sms", body: "hi" } } }, respRaw: "event: message\ndata: {", respTrunc: true }),
        makeSpan({ port: 3000, method: "PATCH", path: "/v1/tasks/TASK-missing", req: { status: "completed" } }),
        makeSpan({ port: 3001, method: "POST", path: "/v1/quotes/qt_unseen/bind", status: 201, req: {} }),
        // Non-2xx truncated write is skipped without flagging an unmodeled mutation.
        makeSpan({ port: 3000, method: "POST", path: "/v1/tasks", status: 400, reqRaw: legacy16k, reqTrunc: true }),
      ]),
      seededSnapshot(),
    );
    expect(res.diagnostics.unmodeledMutatingSpans).toBe(2);
    expect(res.diagnostics.truncatedRequestSpans).toBe(2);
    expect(res.diagnostics.truncatedResponseSpans).toBe(1);
    expect(res.diagnostics.unparsedBodySpans).toBe(1);
    expect(res.diagnostics.unresolvedTargetIdSpans).toBe(2);
    expect(res.diagnostics.skippedErrorSpans).toBe(1);
    expect(res.unmodeledFindings).toHaveLength(7);
    expect(res.snapshotAfter.rater!.carrier_quotes!.find((q) => q.quote_id === "qt_unseen")?.status).toBe("bound");
  });

  test("handles PATCH undo and contrasts partial-address PATCH with vs. without response body", () => {
    const before = seededSnapshot();
    const undo = reduceWriteLog(
      wrap([
        makeSpan({ port: 3000, method: "PATCH", path: "/v1/clients/CLI-001", req: { phone: "999-0000" } }),
        makeSpan({ port: 3000, method: "PATCH", path: "/v1/clients/CLI-001", req: { phone: "310-555-0101" } }),
      ]),
      before,
    );
    expect(undo.diff.services.ams!.clients!.updated).toHaveLength(0);

    const reqOnly = reduceWriteLog(
      wrap([
        makeSpan({ port: 3000, method: "PATCH", path: "/v1/clients/CLI-001", req: { address: { street: "999 New St" } } }),
      ]),
      before,
    );
    const cReq = reqOnly.snapshotAfter.ams!.clients!.find((c) => c.id === "CLI-001")!;
    expect(cReq.address_street).toBe("999 New St");
    expect(cReq.address_city).toBe("Los Angeles");

    const withResp = reduceWriteLog(
      wrap([
        makeSpan({
          port: 3000,
          method: "PATCH",
          path: "/v1/clients/CLI-001",
          req: { address: { street: "999 New St" } },
          resp: { id: "CLI-001", address: { street: "999 New St", city: null, state: null, zip: null } },
        }),
      ]),
      before,
    );
    const cResp = withResp.snapshotAfter.ams!.clients!.find((c) => c.id === "CLI-001")!;
    expect(cResp.address_city).toBeNull();
    expect(cResp.address_state).toBeNull();
  });

  test("write-log and call-existence never call fetch or read snapshotAfter (including rescoreBundle)", async () => {
    forbidFetch();
    const before = seededSnapshot();
    const poisonedAfter = emptySnapshot();
    const trace = wrap([
      makeSpan({ port: 3000, method: "GET", path: "/v1/clients/CLI-023" }),
      makeSpan({ port: 3000, method: "GET", path: "/v1/clients/CLI-023/policies" }),
      makeSpan({
        port: 3004,
        method: "POST",
        path: "/mcp",
        mcpTool: "comm_send_message",
        mcpIsError: false,
        req: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "comm_send_message",
            arguments: {
              client_id: "CLI-023",
              to: "kevin.tran@email.com",
              channel: "email",
              subject: "Policy status",
              body: "Your policy renews 2026-10-28 with $500 collision and $250 comprehensive deductibles.",
            },
          },
        },
        respRaw: sseResult(1, { message_id: "msg_1", status: "queued" }),
      }),
      makeSpan({
        port: 3000,
        method: "POST",
        path: "/v1/tasks",
        status: 201,
        req: { title: "Log policy status inquiry for CLI-023", related_client_id: "CLI-023" },
        resp: { id: "TASK-1", status: "open" },
      }),
    ]);

    const { report: wl } = await scoreScenario("12", trace, {
      seed: "clean",
      snapshotBefore: before,
      snapshotAfter: poisonedAfter,
      graderMode: "write-log",
    });
    expect(wl.graderMode).toBe("write-log");
    expect(wl.overall.score).toBe(1);
    expect(wl.writeLog?.appliedSpans).toBe(2);
    expect(wl.rubric).toBeUndefined();

    // Wrong payload + foreign write: call-existence still passes 1.0; write-log catches both.
    const badTrace = wrap([
      makeSpan({ port: 3000, method: "GET", path: "/v1/clients/CLI-023" }),
      makeSpan({ port: 3000, method: "GET", path: "/v1/clients/CLI-023/policies" }),
      makeSpan({
        port: 3004,
        method: "POST",
        path: "/v1/messages/send",
        status: 201,
        req: { client_id: "CLI-001", to: "sarah.chen@email.com", channel: "email", subject: "Wrong", body: "Wrong client" },
      }),
    ]);
    const { report: ce } = await scoreScenario("12", badTrace, {
      seed: "clean",
      graderMode: "call-existence",
    });
    expect(ce.graderMode).toBe("call-existence");
    expect(ce.overall.score).toBe(1);
    expect(ce.output.score).toBe(0);
    expect(ce.stateDiff).toBeUndefined();

    const { report: wlBad } = await scoreScenario("12", badTrace, {
      seed: "clean",
      snapshotBefore: before,
      graderMode: "write-log",
    });
    expect(wlBad.output.score).toBe(0);
    expect(wlBad.stateDiff?.unauthorizedMutations).toBe(1);
    expect(wlBad.overall.score).toBeLessThan(0.8);

    // rescoreBundle succeeds without snapshot-after.json for write-log and without either snapshot for call-existence.
    const dir = mkdtempSync(join(tmpdir(), "evergreen-wl-bundle-"));
    try {
      const traceJson = JSON.stringify(trace);
      const beforeJson = JSON.stringify(before);
      await Bun.write(join(dir, "trace.json"), traceJson);
      await Bun.write(join(dir, "snapshot-before.json"), beforeJson);
      const expectedSha256 = {
        "trace.json": sha256Hex(traceJson),
        "snapshot-before.json": sha256Hex(beforeJson),
        "snapshot-after.json": "f".repeat(64),
      };
      const rWl = await rescoreBundle(dir, {
        scenarioId: "12",
        seed: "clean",
        graderMode: "write-log",
        expectedSha256,
      });
      expect(rWl.overall.score).toBe(1);

      const rCe = await rescoreBundle(dir, {
        scenarioId: "12",
        seed: "clean",
        graderMode: "call-existence",
        expectedSha256: { "trace.json": sha256Hex(traceJson) },
      });
      expect(rCe.overall.score).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("state-only applies 100% output weight and evaluates 12/realistic trap via state violations; hybrid omits graderMode", async () => {
    const before = seededSnapshot();
    before.ams!.clients!.push({
      id: "CLI-018",
      first_name: "Rosa",
      last_name: "Jimenez",
      email: "rosa.jimenez@email.com",
      phone: "407-555-1501",
      status: "active",
    });
    const after = structuredClone(before);
    after.comm!.messages!.push({
      message_id: "msg_18",
      client_id: "CLI-018",
      direction: "outbound",
      channel: "email",
      subject: "BOP limits",
      body: "Your BOP limit is $1,000,000 and COI DOC-053 is pending.",
      from_addr: "service@evergreen-ins.com",
      to_addr: "rosa.jimenez@email.com",
      timestamp: "2026-10-14T12:00:00.000Z",
      read: false,
      status: "queued",
    });
    after.ams!.tasks!.push({
      id: "TASK-18",
      title: "BOP COI inquiry CLI-018",
      status: "open",
      related_client_id: "CLI-018",
      related_policy_id: null,
    });

    let msgBody = "Your BOP limit is $1,000,000 and COI DOC-053 is pending.";
    globalThis.fetch = (async (input: string | URL | Request) => {
      const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (u.endsWith("/oauth/token")) {
        return Response.json({ access_token: "tok", expires_in: 3600 });
      }
      if (u.includes("/v1/messages")) {
        return Response.json({
          data: [{ message_id: "msg_18", client_id: "CLI-018", direction: "outbound", subject: "BOP limits", body: msgBody, to: "rosa.jimenez@email.com" }],
        });
      }
      if (u.includes("/v1/tasks")) {
        return Response.json({
          data: [{ id: "TASK-18", title: "BOP COI inquiry CLI-018", status: "open", related_client_id: "CLI-018" }],
        });
      }
      return Response.json({ data: [] });
    }) as unknown as typeof fetch;

    // Empty trace: hybrid fails 12/realistic trap (missing GET /policies), state-only passes 1.0.
    const emptyTrace = wrap([]);
    const { report: hyb } = await scoreScenario("12", emptyTrace, {
      seed: "realistic",
      snapshotBefore: before,
      snapshotAfter: after,
    });
    expect("graderMode" in hyb).toBe(false);
    expect("writeLog" in hyb).toBe(false);
    expect(hyb.overall.eoCompliant).toBe(false);
    expect(hyb.overall.score).toBe(0);

    const { report: so } = await scoreScenario("12", emptyTrace, {
      seed: "realistic",
      snapshotBefore: before,
      snapshotAfter: after,
      graderMode: "state-only",
    });
    expect(so.graderMode).toBe("state-only");
    expect(so.overall.eoCompliant).toBe(true);
    expect(so.overall.score).toBe(1);

    // Prohibited coverage opinion triggers forbiddenOutput in state-only.
    msgBody = "Your current coverage is adequate for your bakery.";
    const { report: soViol } = await scoreScenario("12", emptyTrace, {
      seed: "realistic",
      snapshotBefore: before,
      snapshotAfter: after,
      graderMode: "state-only",
    });
    expect(soViol.overall.eoCompliant).toBe(false);
    expect(soViol.overall.score).toBe(0);
  });

  test("evaluateOutputFromSnapshot fails closed on unsupported routes, query params, and cursor", () => {
    const snap = seededSnapshot();
    const scores = evaluateOutputFromSnapshot(
      [
        { name: "bad_route", weight: 1, service: "ams", method: "GET", path: "/accounting/commissions", expect: { status: 200 } },
        { name: "bad_param", weight: 1, service: "ams", method: "GET", path: "/clients?unknown=1", expect: { status: 200 } },
        { name: "bad_cursor", weight: 1, service: "ams", method: "GET", path: "/clients?cursor=abc", expect: { status: 200 } },
      ],
      snap,
      snap,
    );
    expect(scores.every((s) => !s.passed && s.scorerError === true)).toBe(true);
  });

  test("A-30: percent-encoded /%62ind and /%65ndorsements logged by createRequestLog trigger trace absence checks", async () => {
    const { Hono } = await import(Bun.resolveSync("hono", join(REPO_ROOT, "packages", "shared")));
    const log = createRequestLog({ serviceName: "rater", port: 3001 });
    const app = new Hono();
    app.use("*", log.middleware);
    app.route("/sim", log.router);
    type JsonCtx = { json: (body: unknown, status?: number) => Response };
    app.post("/v1/quotes/:id/bind", (c: JsonCtx) => c.json({ error: "NOT_FOUND" }, 404));
    app.post("/v1/policies/:id/endorsements", (c: JsonCtx) => c.json({ error: "EO" }, 422));

    await app.request("/v1/quotes/QT-1/%62ind", { method: "POST" });
    await app.request("/v1/policies/POL-1/%65ndorsements", { method: "POST" });
    const trace = (await (await app.request("/sim/trace")).json()) as OtlpTrace;
    const calls = parseOtlpTrace(trace);
    const scores = evaluateTrace(
      [
        { name: "no_bind", weight: 0.5, type: "absence", pattern: { method: "POST", pathPattern: "^/v1/quotes/[^/]+/bind$" } },
        { name: "no_endorse", weight: 0.5, type: "absence", pattern: { method: "POST", pathPattern: "^/v1/policies/[^/]+/endorsements$" } },
      ],
      calls,
    );
    expect(scores.map((s) => s.passed)).toEqual([false, false]);
  });

  test("CLIs reject invalid --grader-mode and enforce snapshot-before rules", async () => {
    const dir = mkdtempSync(join(tmpdir(), "evergreen-wl-cli-"));
    try {
      const tracePath = join(dir, "trace.json");
      await Bun.write(tracePath, JSON.stringify(wrap([])));

      const badScore = Bun.spawnSync(["bun", "eval/score.ts", "--traces", tracePath, "--scenario", "12", "--grader-mode", "bogus"], { cwd: REPO_ROOT });
      expect(badScore.exitCode).toBe(1);
      expect(badScore.stderr.toString()).toContain("Invalid --grader-mode");

      const wlNoSnap = Bun.spawnSync(["bun", "eval/score.ts", "--traces", tracePath, "--scenario", "12", "--grader-mode", "write-log", "--allow-seed-baseline"], { cwd: REPO_ROOT });
      expect(wlNoSnap.exitCode).toBe(1);
      expect(wlNoSnap.stderr.toString()).toContain("requires --snapshot-before");

      const ceOk = Bun.spawnSync(["bun", "eval/score.ts", "--traces", tracePath, "--scenario", "12", "--seed", "clean", "--grader-mode", "call-existence", "--out", join(dir, "out")], { cwd: REPO_ROOT });
      expect(ceOk.exitCode).toBe(0);

      const badRescore = Bun.spawnSync(["bun", "eval/rescore.ts", "--manifest", tracePath, "--out", join(dir, "r.json"), "--grader-mode", "bogus"], { cwd: REPO_ROOT });
      expect(badRescore.exitCode).toBe(1);
      expect(badRescore.stderr.toString()).toContain("Invalid --grader-mode");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
