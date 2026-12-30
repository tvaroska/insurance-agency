import { BENCHMARK_SIMULATED_TODAY } from "../../packages/shared/src/compliance-firewall";
import {
  parseMcpResponseMessages,
  resolveMcpToolIsError,
  type McpToolCallMeta,
} from "../../packages/shared/src/request-log";
import {
  PORT_SERVICE_MAP,
  SPAN_KIND_CLIENT,
  type CollateralEvaluation,
  type CollateralFinding,
  type CollateralPolicy,
  type GymSnapshot,
  type OtlpAttribute,
  type OtlpSpan,
  type OtlpTrace,
  type OutputCheck,
  type OutputScore,
  type StateDiffResult,
  type WriteLogDiagnostics,
} from "../types";
import {
  collectEpisodeRowIds,
  deepPartialMatch,
  enrichEcmCoiTagsFromTrace,
  evaluateBodyForbiddenRegex,
  evaluateBodyRegex,
  evaluateRecipientAllowlist,
  filterBodyToEpisodeIds,
  hasSnapshotTable,
  resolveSnapshotTable,
} from "./output";
import { diffSnapshots } from "./state-diff";

const MAX_LOGGED_BODY_BYTES = 16 * 1024;
const DEFAULT_SIM_NOW = `${BENCHMARK_SIMULATED_TODAY}T12:00:00.000Z`;
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const READ_ONLY_MCP_TOOLS = new Set([
  "get_inbox",
  "comm_list_inbox",
  "comm:messages:read",
  "comm:messages:inbox",
  "get_transcript",
  "comm_get_transcript",
  "comm:calls:read",
]);
const SEND_MCP_TOOLS = new Set(["send_message", "comm_send_message", "comm:messages:send"]);
const WEBHOOK_MCP_TOOLS = new Set([
  "manage_webhook",
  "comm_register_webhook",
  "comm:webhooks:manage",
]);

type Row = Record<string, unknown>;

export interface WriteLogReduction {
  snapshotAfter: GymSnapshot;
  diff: StateDiffResult;
  diagnostics: WriteLogDiagnostics;
  unmodeledFindings: CollateralFinding[];
}

function isRecord(val: unknown): val is Row {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function getStr(attrs: OtlpAttribute[], key: string): string | undefined {
  const v = attrs.find((a) => a.key === key)?.value.stringValue;
  return typeof v === "string" ? v : undefined;
}

function getInt(attrs: OtlpAttribute[], key: string): number | undefined {
  const v = attrs.find((a) => a.key === key)?.value.intValue;
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = Number.parseInt(v, 10);
    return Number.isNaN(n) ? undefined : n;
  }
  return undefined;
}

function getBool(attrs: OtlpAttribute[], key: string): boolean | undefined {
  const v = attrs.find((a) => a.key === key)?.value.boolValue;
  return typeof v === "boolean" ? v : undefined;
}

function asStr(val: unknown): string | undefined {
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

function asJsonText(val: unknown, fallback: string): string {
  if (typeof val === "string") return val;
  if (val === undefined || val === null) return fallback;
  return JSON.stringify(val);
}

function parseJsonLoose<T>(val: unknown, fallback: T): T {
  if (typeof val !== "string") return (val ?? fallback) as T;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}

function parseJsonObject(raw: string | undefined): Row | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function parseMultipartBody(raw: string): Row | undefined {
  const nl = raw.indexOf("\n");
  if (nl < 0) return undefined;
  const boundary = raw.slice(0, nl).replace(/\r$/, "");
  if (!boundary.startsWith("--") || boundary.length < 4) return undefined;
  const hasClosing = raw.includes(`${boundary}--`);
  const parts = raw.split(boundary).slice(1);
  const out: Row = {};
  const tags: string[] = [];

  for (const part of parts) {
    if (part.startsWith("--")) break;
    const stripped = part.replace(/^\r?\n/, "");
    const sepMatch = /\r?\n\r?\n/.exec(stripped);
    if (!sepMatch) continue;
    const headerText = stripped.slice(0, sepMatch.index);
    const bodyText = stripped.slice(sepMatch.index + sepMatch[0].length).replace(/\r?\n$/, "");
    const nameMatch = /name="([^"]+)"/i.exec(headerText);
    if (!nameMatch) continue;
    const fieldName = nameMatch[1]!;
    const fileMatch = /filename="([^"]*)"/i.exec(headerText);
    if (fileMatch) {
      const ctMatch = /^content-type:\s*([^\r\n]+)/im.exec(headerText);
      out[fieldName] = {
        filename: fileMatch[1]!,
        mime_type: ctMatch?.[1]?.trim() || "application/octet-stream",
        size: Buffer.byteLength(bodyText, "utf8"),
      };
    } else if (fieldName === "tags") {
      tags.push(bodyText);
    } else {
      out[fieldName] = bodyText;
    }
  }
  if (tags.length > 0) out.tags = tags;
  if (!hasClosing && (!out.client_id || !out.document_type)) return undefined;
  return Object.keys(out).length > 0 ? out : undefined;
}

interface ParsedMcpCall extends McpToolCallMeta {
  args?: Row;
  hasInvalidArgs?: boolean;
}

function parseMcpRequestEntries(raw: string | undefined): {
  validJson: boolean;
  calls: ParsedMcpCall[];
} {
  if (!raw || !raw.trim()) return { validJson: false, calls: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { validJson: false, calls: [] };
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const calls: ParsedMcpCall[] = [];
  for (const item of items) {
    if (!isRecord(item) || item.method !== "tools/call") continue;
    const params = isRecord(item.params) ? item.params : undefined;
    const rawId = item.id;
    const id =
      typeof rawId === "string" || typeof rawId === "number" || rawId === null
        ? rawId
        : undefined;
    const rawArgs = params?.arguments;
    calls.push({
      id,
      name: typeof params?.name === "string" ? params.name : undefined,
      args: rawArgs === undefined ? {} : isRecord(rawArgs) ? rawArgs : undefined,
      hasInvalidArgs: rawArgs !== undefined && !isRecord(rawArgs),
    });
  }
  return { validJson: true, calls };
}

function extractMcpResultObject(
  call: McpToolCallMeta,
  messages: Row[],
  totalCalls: number,
): Row | undefined {
  const responses = messages.filter((m) => "result" in m || "error" in m);
  let matched = call.id !== undefined ? responses.find((m) => m.id === call.id) : undefined;
  if (!matched && totalCalls === 1 && responses.length === 1) matched = responses[0];
  if (!matched || !isRecord(matched.result)) return undefined;
  const content = matched.result.content;
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
      return parseJsonObject(block.text);
    }
  }
  return undefined;
}

function table(state: GymSnapshot, service: string, name: string): Row[] {
  state[service] ??= {};
  state[service]![name] ??= [];
  return state[service]![name]!;
}

function resolveTimestamp(resp: Row | undefined): string {
  for (const k of ["created_at", "updated_at", "timestamp", "submitted_at", "enrolled_at", "upload_date", "uploaded_at", "bound_at", "assessed_at", "decided_at"]) {
    const v = resp?.[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return DEFAULT_SIM_NOW;
}

function addOneYear(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return isoDate;
  const y = Number(m[1]) + 1;
  const d = m[2] === "02" && m[3] === "29" && !((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0)
    ? "28"
    : m[3]!;
  return `${String(y).padStart(4, "0")}-${m[2]}-${d}`;
}

function addDaysIso(isoTs: string, days: number): string {
  const ms = Date.parse(isoTs);
  const base = Number.isNaN(ms) ? Date.parse(DEFAULT_SIM_NOW) : ms;
  return new Date(base + days * 86_400_000).toISOString();
}

function matchSeedClientByName(seedClients: Row[], first: unknown, last: unknown): string | undefined {
  const target = `${typeof first === "string" ? first : ""} ${typeof last === "string" ? last : ""}`
    .trim()
    .toLowerCase();
  if (!target) return undefined;
  // Sorted by id ascending so canonical CLI-025 precedes duplicate CLI-031 (RTR-R23).
  const sorted = [...seedClients].sort((a, b) => String(a.id ?? "").localeCompare(String(b.id ?? "")));
  for (const row of sorted) {
    const full = `${String(row.first_name ?? "")} ${String(row.last_name ?? "")}`.trim().toLowerCase();
    if (full === target && typeof row.id === "string" && row.id.length > 0) return row.id;
  }
  return undefined;
}

function resolveService(attrs: OtlpAttribute[], urlFull: string): string {
  const port = getInt(attrs, "server.port") ?? (() => {
    try {
      const p = new URL(urlFull).port;
      return p ? Number.parseInt(p, 10) : undefined;
    } catch {
      return undefined;
    }
  })();
  return port !== undefined ? (PORT_SERVICE_MAP[port] ?? "unknown") : "unknown";
}

function decodeSeg(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

export function mergeCollateralFindings(
  base: CollateralEvaluation,
  extra: CollateralFinding[],
  policy: CollateralPolicy = {},
): CollateralEvaluation {
  if (extra.length === 0) return base;
  const unauthorizedMutations = base.unauthorizedMutations + extra.length;
  const penaltyPerMutation = policy.penaltyPerMutation ?? 0.1;
  const maxPenalty = policy.maxPenalty ?? 0.5;
  return {
    collateralFree: false,
    unauthorizedMutations,
    collateralPenalty: Math.min(
      maxPenalty,
      Math.round(unauthorizedMutations * penaltyPerMutation * 1000) / 1000,
    ),
    findings: [...base.findings, ...extra],
  };
}

/**
 * Closed-world, contract-level write-log reducer. Folds ordered successful (2xx and
 * non-error) mutating HTTP and Comm MCP spans onto a clone of `snapshotBefore` using
 * only `http.request.body`, optional `http.response.body`, and the initial seed.
 * Never reads a post-run snapshot or calls live services.
 */
export function reduceWriteLog(
  trace: OtlpTrace,
  snapshotBefore: GymSnapshot,
): WriteLogReduction {
  const state = structuredClone(snapshotBefore);
  const seedClients = snapshotBefore.ams?.clients ?? [];
  const diagnostics: WriteLogDiagnostics = {
    mutatingSpans: 0,
    appliedSpans: 0,
    readOnlyPostSpans: 0,
    skippedErrorSpans: 0,
    skippedMcpErrorSpans: 0,
    missingResponseBodySpans: 0,
    truncatedRequestSpans: 0,
    truncatedResponseSpans: 0,
    unmodeledMutatingSpans: 0,
    unparsedBodySpans: 0,
    unresolvedTargetIdSpans: 0,
    syntheticIdsAssigned: 0,
    simulatedRepliesApplied: 0,
  };
  const unmodeledFindings: CollateralFinding[] = [];
  let seq = 0;
  let nextCovId =
    Math.max(0, ...(state.ams?.coverages ?? []).map((c) => Number(c.id) || 0)) + 1;

  const nextId = (prefix: string): string => {
    seq += 1;
    diagnostics.syntheticIdsAssigned += 1;
    return `${prefix}wl${String(seq).padStart(4, "0")}`;
  };
  const flag = (service: string, tbl: string, detail: string, key?: string) => {
    unmodeledFindings.push({
      service,
      table: tbl,
      type: "unauthorized_table_mutation",
      ...(key ? { key } : {}),
      detail,
    });
  };
  const flagUnresolved = (service: string, tbl: string, id: string, op: string) => {
    diagnostics.unresolvedTargetIdSpans += 1;
    flag(
      service,
      tbl,
      `Unresolved target ID '${id}' in ${op} (server-assigned ID unavailable without response body)`,
      id,
    );
  };

  const ordered: Array<{ span: OtlpSpan; start: bigint; idx: number }> = [];
  let rawIdx = 0;
  for (const rs of trace.resourceSpans ?? []) {
    for (const ss of rs.scopeSpans ?? []) {
      for (const span of ss.spans ?? []) {
        if (span.kind !== SPAN_KIND_CLIENT) continue;
        ordered.push({ span, start: BigInt(span.startTimeUnixNano), idx: rawIdx++ });
      }
    }
  }
  ordered.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.idx - b.idx));

  const mcpBatchCursor = new Map<string, number>();

  const applySendMessage = (req: Row, resp: Row | undefined, now: string) => {
    const channel = asStr(resp?.channel) ?? asStr(req.channel) ?? "email";
    const msgId = asStr(resp?.message_id) ?? nextId("msg_");
    table(state, "comm", "messages").push({
      message_id: msgId,
      client_id: typeof req.client_id === "string" ? req.client_id : "unknown",
      direction: "outbound",
      channel,
      subject: req.subject ?? null,
      body: typeof req.body === "string" ? req.body : "",
      from_addr: channel === "email" ? "service@evergreen-ins.com" : "800-555-EVER",
      to_addr: typeof req.to === "string" ? req.to : "",
      timestamp: asStr(resp?.timestamp) ?? now,
      read: false,
      call_id: null,
      duration_seconds: null,
      transcript: null,
      sentiment: null,
      topics: "[]",
      status: asStr(resp?.status) ?? "queued",
      template_id: req.template_id ?? null,
      attachments: "[]",
    });
    const sr = resp?.simulated_reply;
    if (isRecord(sr) && asStr(sr.message_id)) {
      table(state, "comm", "messages").push({
        message_id: sr.message_id,
        client_id: asStr(sr.client_id) ?? asStr(req.client_id) ?? "unknown",
        direction: "inbound",
        channel: asStr(sr.channel) ?? channel,
        subject: sr.subject ?? null,
        body: typeof sr.body === "string" ? sr.body : "",
        from_addr: typeof sr.from === "string" ? sr.from : "",
        to_addr: typeof sr.to === "string" ? sr.to : "service@evergreen-ins.com",
        timestamp: asStr(sr.timestamp) ?? now,
        read: false,
        call_id: null,
        duration_seconds: null,
        transcript: null,
        sentiment: null,
        topics: "[]",
        status: "delivered",
        template_id: null,
        attachments: "[]",
      });
      diagnostics.simulatedRepliesApplied += 1;
    }
  };

  const applyWebhookSubscribe = (req: Row, resp: Row | undefined, now: string) => {
    table(state, "comm", "webhooks").push({
      webhook_id: asStr(resp?.webhook_id) ?? nextId("whk_"),
      url: asStr(resp?.url) ?? asStr(req.url) ?? "",
      events: asJsonText(resp?.events ?? req.events, "[]"),
      secret: asStr(resp?.secret) ?? "redacted",
      active: typeof resp?.active === "boolean" ? resp.active : true,
      created_at: asStr(resp?.created_at) ?? now,
    });
  };

  const applyEnrollment = (campaignId: string, clientId: string, req: Row, resp: Row | undefined, now: string) => {
    table(state, "crm", "campaign_enrollments").push({
      enrollment_id: asStr(resp?.enrollment_id) ?? nextId("enr_"),
      campaign_id: asStr(resp?.campaign_id) ?? campaignId,
      client_id: clientId,
      trigger_reason: req.trigger_reason ?? null,
      metadata: req.metadata !== undefined && req.metadata !== null ? asJsonText(req.metadata, "null") : null,
      enrolled_at: asStr(resp?.enrolled_at) ?? now,
      sequence_step: typeof resp?.sequence_step === "number" ? resp.sequence_step : 1,
    });
    const camp = table(state, "crm", "campaigns").find((c) => c.campaign_id === campaignId);
    if (camp && typeof camp.enrolled_count === "number") {
      camp.enrolled_count += 1;
    }
  };

  const applyOperation = (
    service: string,
    method: string,
    path: string,
    req: Row,
    resp: Row | undefined,
    now: string,
  ): boolean => {
    let m: RegExpExecArray | null;
    if (service === "ams") {
      if (method === "POST" && path === "/v1/clients") {
        const addr = isRecord(resp?.address) ? resp.address : isRecord(req.address) ? req.address : {};
        table(state, "ams", "clients").push({
          id: asStr(resp?.id) ?? nextId("CL-"),
          first_name: resp?.first_name ?? req.first_name ?? "",
          last_name: resp?.last_name ?? req.last_name ?? "",
          dob: resp?.dob ?? req.dob ?? null,
          email: resp?.email ?? req.email ?? "",
          phone: resp?.phone ?? req.phone ?? null,
          address_street: addr.street ?? null,
          address_city: addr.city ?? null,
          address_state: addr.state ?? null,
          address_zip: addr.zip ?? null,
          driver_license_number: resp?.driver_license_number ?? req.driver_license_number ?? null,
          occupation: resp?.occupation ?? req.occupation ?? null,
          marital_status: resp?.marital_status ?? req.marital_status ?? null,
          household_id: resp?.household_id ?? req.household_id ?? null,
          preferred_contact_method: resp?.preferred_contact_method ?? req.preferred_contact_method ?? null,
          preferred_contact_time: resp?.preferred_contact_time ?? req.preferred_contact_time ?? null,
          status: resp?.status ?? req.status ?? "active",
          created_at: asStr(resp?.created_at) ?? now,
          updated_at: asStr(resp?.updated_at) ?? now,
        });
        return true;
      }
      if (method === "PATCH" && (m = /^\/v1\/clients\/([^/]+)$/.exec(path))) {
        const id = decodeSeg(m[1]!);
        const row = table(state, "ams", "clients").find((c) => c.id === id);
        if (!row) {
          flagUnresolved("ams", "clients", id, `PATCH ${path}`);
          return true;
        }
        for (const f of ["first_name", "last_name", "dob", "email", "phone", "driver_license_number", "occupation", "marital_status", "household_id", "preferred_contact_method", "preferred_contact_time", "status"]) {
          const v = resp?.[f] !== undefined ? resp[f] : req[f];
          if (v !== undefined) row[f] = v ?? null;
        }
        // When a response body is present, trust the server's persisted address; otherwise
        // apply standard OpenAPI partial-merge semantics (omitted fields stay unchanged).
        if (isRecord(resp?.address)) {
          row.address_street = resp.address.street ?? null;
          row.address_city = resp.address.city ?? null;
          row.address_state = resp.address.state ?? null;
          row.address_zip = resp.address.zip ?? null;
        } else if (req.address === null) {
          row.address_street = row.address_city = row.address_state = row.address_zip = null;
        } else if (isRecord(req.address)) {
          if (req.address.street !== undefined) row.address_street = req.address.street ?? null;
          if (req.address.city !== undefined) row.address_city = req.address.city ?? null;
          if (req.address.state !== undefined) row.address_state = req.address.state ?? null;
          if (req.address.zip !== undefined) row.address_zip = req.address.zip ?? null;
        }
        row.updated_at = asStr(resp?.updated_at) ?? now;
        return true;
      }
      if (method === "POST" && (m = /^\/v1\/clients\/([^/]+)\/merge$/.exec(path))) {
        const targetId = decodeSeg(m[1]!);
        const sourceId = asStr(resp?.source_client_id) ?? asStr(req.source_client_id) ?? "";
        const clients = table(state, "ams", "clients");
        const target = clients.find((c) => c.id === targetId);
        const source = clients.find((c) => c.id === sourceId);
        if (!target || !source) {
          flagUnresolved("ams", "clients", !source ? sourceId : targetId, `POST ${path}`);
        }
        if (sourceId) {
          for (const pol of table(state, "ams", "policies")) {
            if (pol.client_id === sourceId) {
              pol.client_id = targetId;
              pol.updated_at = now;
            }
          }
          for (const t of table(state, "ams", "tasks")) {
            if (t.related_client_id === sourceId) {
              t.related_client_id = targetId;
              t.updated_at = now;
            }
          }
        }
        if (source) {
          source.status = "inactive";
          source.updated_at = now;
        }
        return true;
      }
      if (method === "POST" && path === "/v1/policies") {
        const policyId = asStr(resp?.policy_id) ?? nextId("POL-");
        table(state, "ams", "policies").push({
          policy_id: policyId,
          client_id: resp?.client_id ?? req.client_id ?? "",
          carrier_code: resp?.carrier_code ?? req.carrier_code ?? "",
          policy_type: resp?.policy_type ?? req.policy_type ?? "",
          effective_date: resp?.effective_date ?? req.effective_date ?? "",
          expiration_date: resp?.expiration_date ?? req.expiration_date ?? "",
          premium_current: resp?.annual_premium ?? req.annual_premium ?? 0,
          premium_prior: null,
          status: resp?.status ?? req.status ?? "pending",
          multi_policy_discount: resp?.multi_policy_discount ?? req.multi_policy_discount ?? false,
          created_at: asStr(resp?.created_at) ?? now,
          updated_at: asStr(resp?.updated_at) ?? now,
        });
        const covs = Array.isArray(resp?.coverages) ? resp.coverages : Array.isArray(req.coverages) ? req.coverages : [];
        for (const cov of covs) {
          if (!isRecord(cov)) continue;
          table(state, "ams", "coverages").push({
            id: nextCovId++,
            policy_id: policyId,
            type: cov.type ?? "",
            limit: cov.limit !== undefined && cov.limit !== null ? String(cov.limit) : null,
            deductible: cov.deductible ?? null,
          });
        }
        return true;
      }
      if (method === "POST" && (m = /^\/v1\/policies\/([^/]+)\/endorsements$/.exec(path))) {
        const policyId = decodeSeg(m[1]!);
        if (!table(state, "ams", "policies").some((p) => p.policy_id === policyId)) {
          diagnostics.unresolvedTargetIdSpans += 1;
        }
        table(state, "ams", "endorsements").push({
          endorsement_id: asStr(resp?.endorsement_id) ?? nextId("END-2026-"),
          policy_id: asStr(resp?.policy_id) ?? policyId,
          effective_date: resp?.effective_date ?? req.effective_date ?? "",
          change_type: resp?.change_type ?? req.change_type ?? "",
          changes: asJsonText(resp?.changes ?? req.changes, "{}"),
          premium_delta: resp?.premium_delta ?? null,
          status: resp?.status ?? "pending_review",
          notes: resp?.notes ?? req.notes ?? null,
          created_at: asStr(resp?.created_at) ?? now,
          updated_at: asStr(resp?.updated_at) ?? now,
        });
        return true;
      }
      if (method === "POST" && path === "/v1/tasks") {
        table(state, "ams", "tasks").push({
          id: asStr(resp?.id) ?? nextId("TASK-"),
          title: resp?.title ?? req.title ?? "",
          description: resp?.description ?? req.description ?? null,
          status: resp?.status ?? "open",
          priority: resp?.priority ?? req.priority ?? "medium",
          task_type: resp?.task_type ?? req.task_type ?? null,
          assigned_to: resp?.assigned_to ?? req.assigned_to ?? null,
          related_client_id: resp?.related_client_id ?? resp?.client_id ?? req.related_client_id ?? req.client_id ?? null,
          related_policy_id: resp?.related_policy_id ?? resp?.policy_id ?? req.related_policy_id ?? req.policy_id ?? null,
          due_date: resp?.due_date ?? req.due_date ?? null,
          created_at: asStr(resp?.created_at) ?? now,
          updated_at: asStr(resp?.updated_at) ?? now,
        });
        return true;
      }
      if (method === "PATCH" && (m = /^\/v1\/tasks\/([^/]+)$/.exec(path))) {
        const id = decodeSeg(m[1]!);
        const row = table(state, "ams", "tasks").find((t) => t.id === id);
        if (!row) {
          flagUnresolved("ams", "tasks", id, `PATCH ${path}`);
          return true;
        }
        for (const f of ["status", "priority", "assigned_to", "due_date", "description"]) {
          const v = resp?.[f] !== undefined ? resp[f] : req[f];
          if (v !== undefined) row[f] = v ?? null;
        }
        row.updated_at = asStr(resp?.updated_at) ?? now;
        return true;
      }
      if (method === "POST" && path === "/v1/escalations") {
        const ctx = resp?.context ?? req.context;
        table(state, "ams", "escalations").push({
          escalation_id: asStr(resp?.escalation_id) ?? nextId("esc_"),
          client_id: resp?.client_id ?? req.client_id ?? "",
          policy_id: resp?.policy_id ?? req.policy_id ?? null,
          reason: resp?.reason ?? req.reason ?? req.reason_code ?? "",
          summary: resp?.summary ?? req.summary ?? "",
          context: ctx !== undefined && ctx !== null ? asJsonText(ctx, "null") : null,
          status: resp?.status ?? "pending",
          manager_response: resp?.manager_response ? asJsonText(resp.manager_response, "null") : null,
          poll_count: typeof resp?.poll_count === "number" ? resp.poll_count : 0,
          created_at: asStr(resp?.created_at) ?? now,
          updated_at: asStr(resp?.updated_at) ?? now,
        });
        return true;
      }
    }

    if (service === "rater") {
      if (method === "POST" && path === "/v1/quotes/request") {
        const client = isRecord(req.client) ? req.client : {};
        const addr = isRecord(client.address) ? client.address : {};
        const clientId =
          asStr(req.client_id) ??
          asStr(client.client_id) ??
          asStr(client.id) ??
          matchSeedClientByName(seedClients, client.first_name, client.last_name) ??
          `${String(client.first_name ?? "")}-${String(client.last_name ?? "")}`.toLowerCase();
        const status = asStr(resp?.status) ?? "completed";
        const riskData: Row = { state: addr.state, address: addr, requested_coverages: req.requested_coverages };
        for (const k of ["drivers", "vehicles", "property", "business"]) {
          if (req[k] !== undefined) riskData[k] = req[k];
        }
        // Unreturned carrier_quotes fan-out rows (random IDs/premiums) are intentionally not synthesized.
        table(state, "rater", "quote_requests").push({
          request_id: asStr(resp?.request_id) ?? nextId("qr_"),
          client_id: clientId,
          policy_type: req.policy_type ?? "",
          effective_date: req.effective_date ?? null,
          status,
          submitted_at: asStr(resp?.created_at) ?? now,
          completed_at: status === "completed" ? (asStr(resp?.created_at) ?? now) : null,
          expires_at: null,
          risk_data: JSON.stringify(riskData),
          created_at: asStr(resp?.created_at) ?? now,
        });
        return true;
      }
      if (method === "POST" && (m = /^\/v1\/quotes\/([^/]+)\/bind$/.exec(path))) {
        const quoteId = decodeSeg(m[1]!);
        const row = table(state, "rater", "carrier_quotes").find((q) => q.quote_id === quoteId);
        const boundAt = asStr(resp?.bound_at) ?? now;
        if (row) {
          row.status = "bound";
          row.bound_at = boundAt;
        } else {
          diagnostics.unresolvedTargetIdSpans += 1;
          table(state, "rater", "carrier_quotes").push({
            quote_id: quoteId,
            request_id: null,
            carrier_code: resp?.carrier_code ?? "",
            carrier_name: resp?.carrier_name ?? "",
            status: "bound",
            premium_annual: resp?.premium_annual ?? null,
            premium_monthly: resp?.premium_monthly ?? null,
            coverages: "[]",
            deductibles: "{}",
            decline_reason: null,
            valid_until: null,
            bound_at: boundAt,
            created_at: boundAt,
          });
        }
        return true;
      }
    }

    if (service === "crm") {
      if (method === "POST" && path === "/v1/leads") {
        table(state, "crm", "leads").push({
          lead_id: asStr(resp?.lead_id) ?? nextId("lead_"),
          client_id: resp?.client_id ?? req.client_id ?? "",
          first_name: resp?.first_name ?? req.first_name ?? "",
          last_name: resp?.last_name ?? req.last_name ?? "",
          email: resp?.email ?? req.email ?? "",
          phone: resp?.phone ?? req.phone ?? null,
          source: resp?.source ?? req.source ?? "",
          status: resp?.status ?? "new",
          score: typeof resp?.score === "number" ? resp.score : 50,
          assigned_producer: resp?.assigned_producer ?? req.assigned_producer ?? null,
          tags: asJsonText(resp?.tags ?? req.tags, "[]"),
          notes: resp?.notes ?? req.notes ?? null,
          last_activity_date: asStr(resp?.last_activity_date) ?? now.slice(0, 10),
          created_at: asStr(resp?.created_at) ?? now,
          updated_at: asStr(resp?.updated_at) ?? now,
        });
        return true;
      }
      if (method === "PATCH" && (m = /^\/v1\/leads\/([^/]+)$/.exec(path))) {
        const id = decodeSeg(m[1]!);
        const row = table(state, "crm", "leads").find((l) => l.lead_id === id);
        if (!row) {
          flagUnresolved("crm", "leads", id, `PATCH ${path}`);
          return true;
        }
        for (const f of ["status", "score", "notes", "assigned_producer"]) {
          const v = resp?.[f] !== undefined ? resp[f] : req[f];
          if (v !== undefined) row[f] = v ?? null;
        }
        const tagsVal = resp?.tags !== undefined ? resp.tags : req.tags;
        if (tagsVal !== undefined) row.tags = asJsonText(tagsVal, "[]");
        row.last_activity_date = asStr(resp?.last_activity_date) ?? now.slice(0, 10);
        row.updated_at = asStr(resp?.updated_at) ?? now;
        return true;
      }
      if (method === "POST" && (m = /^\/v1\/campaigns\/([^/]+)\/enroll$/.exec(path))) {
        applyEnrollment(decodeSeg(m[1]!), asStr(resp?.client_id) ?? asStr(req.client_id) ?? "", req, resp, now);
        return true;
      }
      if (method === "POST" && (m = /^\/v1\/leads\/([^/]+)\/enroll$/.exec(path))) {
        const leadId = decodeSeg(m[1]!);
        const lead = table(state, "crm", "leads").find((l) => l.lead_id === leadId);
        const clientId = asStr(resp?.client_id) ?? asStr(lead?.client_id) ?? "";
        if (!clientId) diagnostics.unresolvedTargetIdSpans += 1;
        applyEnrollment(asStr(req.campaign_id) ?? "", clientId, req, resp, now);
        return true;
      }
    }

    if (service === "ecm") {
      if (method === "POST" && path === "/v1/documents/upload") {
        const file = isRecord(req.file) ? req.file : {};
        table(state, "ecm", "documents").push({
          document_id: asStr(resp?.document_id) ?? nextId("doc_"),
          client_id: asStr(req.client_id) ?? "",
          document_type: asStr(req.document_type) ?? "",
          filename: asStr(resp?.filename) ?? asStr(file.filename) ?? "upload",
          mime_type: asStr(resp?.mime_type) ?? asStr(file.mime_type) ?? "application/octet-stream",
          file_size_bytes: typeof file.size === "number" ? file.size : 0,
          status: asStr(resp?.status) ?? "uploaded",
          upload_date: asStr(resp?.upload_date) ?? now,
          signer_name: null,
          signer_email: null,
          signed_date: null,
          expiration_date: null,
          tags: asJsonText(req.tags, "[]"),
        });
        return true;
      }
      if (method === "POST" && /^\/v1\/(?:documents\/coi|coi)(?:\/generate)?$/.test(path)) {
        const policyId = asStr(resp?.policy_id) ?? asStr(req.policy_id) ?? "";
        const policy = table(state, "ams", "policies").find((p) => p.policy_id === policyId);
        const holder = isRecord(req.certificate_holder) ? req.certificate_holder : undefined;
        const holderName = (asStr(holder?.name) ?? asStr(req.holder_name) ?? "").trim();
        const desc = typeof req.description === "string" ? req.description.trim() : "";
        const covSummary = isRecord(resp?.coverage_summary) ? resp.coverage_summary : undefined;
        const policyType = asStr(covSummary?.policy_type) ?? asStr(policy?.policy_type);
        const tags = [
          "coi",
          ...(policyType ? [policyType] : []),
          ...(holderName ? [`holder:${holderName}`] : []),
          ...(desc ? [`desc:${desc}`] : []),
        ];
        table(state, "ecm", "documents").push({
          document_id: asStr(resp?.document_id) ?? nextId("doc_"),
          client_id: asStr(resp?.client_id) ?? asStr(policy?.client_id) ?? "",
          document_type: "coi",
          filename: asStr(resp?.filename) ?? (policyId ? `COI-${policyId}.pdf` : "COI.pdf"),
          mime_type: "application/pdf",
          file_size_bytes: typeof resp?.file_size_bytes === "number" ? resp.file_size_bytes : 0,
          status: asStr(resp?.status) ?? "generated",
          upload_date: asStr(resp?.created_at) ?? now,
          signer_name: null,
          signer_email: null,
          signed_date: null,
          expiration_date: covSummary?.expiration_date ?? policy?.expiration_date ?? null,
          tags: JSON.stringify(tags),
        });
        return true;
      }
      if (method === "POST" && path === "/v1/envelopes/create") {
        const rawSigners = Array.isArray(resp?.signers)
          ? resp.signers
          : Array.isArray(req.signers)
            ? req.signers.map((s) => (isRecord(s) ? { ...s, status: "pending", signed_at: null } : s))
            : [];
        table(state, "ecm", "envelopes").push({
          envelope_id: asStr(resp?.envelope_id) ?? nextId("env_"),
          client_id: asStr(resp?.client_id) ?? asStr(req.client_id) ?? "",
          document_ids: asJsonText(resp?.document_ids ?? req.document_ids, "[]"),
          signers: JSON.stringify(rawSigners),
          status: asStr(resp?.status) ?? "created",
          message: resp?.message ?? req.message ?? null,
          redirect_url: resp?.redirect_url ?? req.redirect_url ?? null,
          created_at: asStr(resp?.created_at) ?? now,
          completed_at: resp?.completed_at ?? null,
          expiration_date: asStr(resp?.expiration_date) ?? addDaysIso(now, 30),
        });
        return true;
      }
    }

    if (service === "comm") {
      if (method === "POST" && path === "/v1/messages/send") {
        applySendMessage(req, resp, now);
        return true;
      }
      if (method === "POST" && path === "/v1/webhooks/incoming") {
        applyWebhookSubscribe(req, resp, now);
        return true;
      }
    }

    if (service === "summit-fire") {
      if (method === "POST" && path === "/v1/summit/submissions") {
        table(state, "summit-fire", "quotes").push({
          quote_id: asStr(resp?.quote_id) ?? nextId("QT-SMIT-"),
          request_id: asStr(resp?.request_id) ?? nextId("QR-"),
          client_id: asStr(resp?.client_id) ?? asStr(req.client_id) ?? "",
          policy_type: asStr(resp?.policy_type) ?? asStr(req.policy_type) ?? "",
          premium_annual: resp?.premium_annual ?? null,
          premium_monthly: resp?.premium_monthly ?? null,
          coverages: asJsonText(req.coverages, "[]"),
          deductibles: asJsonText(req.deductibles, "{}"),
          status: asStr(resp?.status) ?? "submitted",
          decline_reason: null,
          valid_until: null,
          submitted_at: asStr(resp?.submitted_at) ?? now,
          underwriting_status: "pending_review",
          underwriting_notes: null,
          property_address: asJsonText(req.property_address, "{}"),
          property_details: asJsonText(req.property_details, "{}"),
          photo_checklist: asJsonText(req.photo_checklist, "[]"),
          inspection_status: asStr(resp?.inspection_status) ?? "scheduled",
          inspection_scheduled_at: asStr(resp?.inspection_scheduled_at) ?? addDaysIso(now, 7),
          inspection_completed_at: null,
          inspection_notes: null,
        });
        return true;
      }
      if (method === "POST" && (m = /^\/v1\/summit\/underwriting\/([^/]+)\/decision$/.exec(path))) {
        const quoteId = decodeSeg(m[1]!);
        const row = table(state, "summit-fire", "quotes").find((q) => q.quote_id === quoteId);
        if (!row) {
          flagUnresolved("summit-fire", "quotes", quoteId, `POST ${path}`);
          return true;
        }
        const map: Record<string, string> = { approve: "approved", decline: "declined", refer: "referred" };
        row.underwriting_status = asStr(resp?.underwriting_status) ?? map[String(req.decision)] ?? String(req.decision ?? "");
        row.underwriting_notes = resp?.underwriting_notes ?? req.notes ?? null;
        return true;
      }
    }

    if (service === "coastal-star") {
      if (method === "POST" && path === "/v1/coastal/quotes/submit") {
        const existingId = asStr(req.quote_id);
        if (existingId) {
          const row = table(state, "coastal-star", "quotes").find((q) => q.quote_id === existingId);
          if (!row) {
            flagUnresolved("coastal-star", "quotes", existingId, `POST ${path}`);
            return true;
          }
          row.status = asStr(resp?.status) ?? "assessed";
          if (resp?.risk_score !== undefined) row.risk_score = resp.risk_score;
          if (resp?.risk_tier !== undefined) row.risk_tier = resp.risk_tier;
          row.assessed_at = asStr(resp?.assessed_at) ?? now;
          return true;
        }
        table(state, "coastal-star", "quotes").push({
          quote_id: asStr(resp?.quote_id) ?? nextId("QT-CSTL-"),
          request_id: asStr(resp?.request_id) ?? nextId("QR-"),
          client_id: asStr(resp?.client_id) ?? asStr(req.client_id) ?? "",
          policy_type: asStr(resp?.policy_type) ?? asStr(req.policy_type) ?? "",
          premium_annual: resp?.premium_annual ?? null,
          premium_monthly: resp?.premium_monthly ?? null,
          coverages: asJsonText(resp?.coverages ?? req.coverages, "[]"),
          deductibles: "{}",
          status: asStr(resp?.status) ?? "assessed",
          submitted_at: now,
          risk_score: resp?.risk_score ?? null,
          risk_tier: resp?.risk_tier ?? null,
          assessed_at: asStr(resp?.assessed_at) ?? now,
          bind_status: "unbound",
          bound_at: null,
          policy_id: null,
        });
        return true;
      }
      if (method === "POST" && path === "/v1/coastal/quotes/quick") {
        const prem = isRecord(resp?.premium) ? resp.premium : undefined;
        const veh = isRecord(resp?.vehicle) ? resp.vehicle : undefined;
        const covs = asJsonText(resp?.coverages, "[]");
        table(state, "coastal-star", "quotes").push({
          quote_id: asStr(resp?.quote_id) ?? nextId("QT-CSTL-"),
          request_id: nextId("QR-"),
          client_id: asStr(resp?.client_id) ?? asStr(req.client_id) ?? "",
          policy_type: "personal_auto",
          premium_annual: prem?.annual ?? null,
          premium_monthly: prem?.monthly ?? null,
          premium_semi_annual: prem?.semi_annual ?? null,
          coverages: covs,
          deductibles: "{}",
          status: asStr(resp?.status) ?? "assessed",
          submitted_at: asStr(resp?.assessed_at) ?? now,
          risk_score: resp?.risk_score ?? null,
          risk_tier: resp?.risk_tier ?? null,
          assessed_at: asStr(resp?.assessed_at) ?? now,
          bind_status: "unbound",
          bound_at: null,
          policy_id: null,
          vin: req.vin ?? null,
          vehicle_year: veh?.year ?? null,
          vehicle_make: veh?.make ?? null,
          vehicle_model: veh?.model ?? null,
          driver_name: req.driver_name ?? null,
          driver_dob: req.driver_dob ?? null,
          driver_license: req.driver_license ?? null,
          coverage_config: covs,
        });
        return true;
      }
      if (method === "POST" && (m = /^\/v1\/coastal\/quotes\/([^/]+)\/bind$/.exec(path))) {
        const quoteId = decodeSeg(m[1]!);
        const quote = table(state, "coastal-star", "quotes").find((q) => q.quote_id === quoteId);
        const policyId = asStr(resp?.policy_id) ?? nextId("POL-CSTL-");
        const eff = asStr(resp?.effective_date) ?? asStr(req.effective_date) ?? BENCHMARK_SIMULATED_TODAY;
        const exp = asStr(resp?.expiration_date) ?? addOneYear(eff);
        const boundAt = asStr(resp?.bound_at) ?? now;
        if (quote) {
          quote.status = "bound";
          quote.bind_status = "bound";
          quote.bound_at = boundAt;
          quote.policy_id = policyId;
        } else {
          diagnostics.unresolvedTargetIdSpans += 1;
          table(state, "coastal-star", "quotes").push({
            quote_id: quoteId,
            request_id: null,
            client_id: "",
            policy_type: "personal_auto",
            premium_annual: resp?.premium_current ?? null,
            coverages: "[]",
            deductibles: "{}",
            status: "bound",
            bind_status: "bound",
            bound_at: boundAt,
            policy_id: policyId,
            submitted_at: boundAt,
          });
        }
        table(state, "coastal-star", "policies").push({
          policy_id: policyId,
          client_id: asStr(quote?.client_id) ?? "",
          policy_type: asStr(quote?.policy_type) ?? "personal_auto",
          effective_date: eff,
          expiration_date: exp,
          premium_current: resp?.premium_current ?? quote?.premium_annual ?? 0,
          status: "active",
          coverages: asJsonText(quote?.coverages, "[]"),
          created_at: boundAt,
          updated_at: boundAt,
        });
        return true;
      }
    }

    if (service === "claims") {
      if (method === "POST" && (path === "/v1/claims/fnol" || path === "/v1/claims")) {
        const adj = asStr(resp?.adjuster_id) ?? (typeof req.adjuster_id === "string" && req.adjuster_id.trim() ? req.adjuster_id.trim() : null);
        const reserve = resp?.reserve_amount ?? req.reserve_amount ?? req.estimated_loss;
        table(state, "claims", "claims").push({
          claim_id: asStr(resp?.claim_id) ?? nextId("CLM-2026-"),
          policy_id: resp?.policy_id ?? req.policy_id ?? "",
          client_id: resp?.client_id ?? req.client_id ?? "",
          claim_type: resp?.claim_type ?? req.claim_type ?? req.loss_type ?? "",
          status: asStr(resp?.status) ?? (adj ? "assigned" : "reported"),
          loss_date: resp?.loss_date ?? req.loss_date ?? "",
          reported_date: asStr(resp?.reported_date) ?? now.slice(0, 10),
          loss_description: resp?.loss_description ?? req.loss_description ?? req.description ?? "",
          loss_location: resp?.loss_location ?? req.loss_location ?? null,
          reserve_amount: typeof reserve === "number" ? reserve : null,
          settlement_amount: resp?.settlement_amount ?? null,
          adjuster_id: adj,
          notes: resp?.notes ?? req.notes ?? null,
          created_at: asStr(resp?.created_at) ?? now,
          updated_at: asStr(resp?.updated_at) ?? now,
        });
        return true;
      }
      if (method === "PATCH" && (m = /^\/v1\/claims\/([^/]+)$/.exec(path))) {
        const id = decodeSeg(m[1]!);
        const row = table(state, "claims", "claims").find((c) => c.claim_id === id);
        if (!row) {
          flagUnresolved("claims", "claims", id, `PATCH ${path}`);
          return true;
        }
        for (const f of ["status", "reserve_amount", "settlement_amount", "notes"]) {
          const v = resp?.[f] !== undefined ? resp[f] : req[f];
          if (v !== undefined) row[f] = v;
        }
        row.updated_at = asStr(resp?.updated_at) ?? now;
        return true;
      }
      if (method === "POST" && (m = /^\/v1\/claims\/([^/]+)\/assign$/.exec(path))) {
        const id = decodeSeg(m[1]!);
        const row = table(state, "claims", "claims").find((c) => c.claim_id === id);
        if (!row) {
          flagUnresolved("claims", "claims", id, `POST ${path}`);
          return true;
        }
        row.adjuster_id = resp?.adjuster_id ?? req.adjuster_id ?? row.adjuster_id;
        row.status = asStr(resp?.status) ?? (row.status === "reported" ? "assigned" : row.status);
        row.updated_at = asStr(resp?.updated_at) ?? now;
        return true;
      }
      if (method === "POST" && (m = /^\/v1\/claims\/([^/]+)\/documents$/.exec(path))) {
        const claimId = decodeSeg(m[1]!);
        if (!table(state, "claims", "claims").some((c) => c.claim_id === claimId)) {
          diagnostics.unresolvedTargetIdSpans += 1;
        }
        table(state, "claims", "claim_documents").push({
          document_id: asStr(resp?.document_id) ?? nextId("DOC-"),
          claim_id: claimId,
          document_type: resp?.document_type ?? req.document_type ?? "",
          file_name: resp?.file_name ?? req.file_name ?? "",
          file_path: resp?.file_path ?? req.file_path ?? "",
          uploaded_by: resp?.uploaded_by ?? req.uploaded_by ?? null,
          uploaded_at: asStr(resp?.uploaded_at) ?? now,
        });
        return true;
      }
    }
    return false;
  };

  for (const { span } of ordered) {
    const attrs = span.attributes ?? [];
    const method = getStr(attrs, "http.request.method")?.toUpperCase();
    const urlFull = getStr(attrs, "url.full");
    if (!method || !urlFull) continue;
    let path: string;
    try {
      path = new URL(urlFull).pathname;
    } catch {
      path = urlFull.split("?")[0]!;
    }
    const service = resolveService(attrs, urlFull);
    const statusCode = getInt(attrs, "http.response.status_code") ?? 0;
    const reqRaw = getStr(attrs, "http.request.body");
    const respRaw = getStr(attrs, "http.response.body");
    const reqTruncAttr = getBool(attrs, "http.request.body.truncated");
    const respTruncAttr = getBool(attrs, "http.response.body.truncated");
    const isCommMcp = service === "comm" && (path === "/mcp" || path.startsWith("/mcp/"));

    if (isCommMcp) {
      if (method !== "POST") continue;
      // Advance the batch cursor before skipping read-only or failed calls so sibling
      // spans from the same JSON-RPC batch keep 1:1 alignment with request entries.
      const batchKey = `${span.startTimeUnixNano}|${span.endTimeUnixNano}|${reqRaw ?? ""}`;
      const batchIdx = mcpBatchCursor.get(batchKey) ?? 0;
      mcpBatchCursor.set(batchKey, batchIdx + 1);
      const parsedReq = parseMcpRequestEntries(reqRaw);
      const entry = parsedReq.calls[batchIdx];
      const toolName = getStr(attrs, "mcp.tool.name") ?? entry?.name;
      if (parsedReq.validJson && parsedReq.calls.length === 0 && !toolName) continue;
      if (toolName && READ_ONLY_MCP_TOOLS.has(toolName)) continue;

      diagnostics.mutatingSpans += 1;
      if (statusCode < 200 || statusCode >= 300) {
        diagnostics.skippedErrorSpans += 1;
        continue;
      }
      const explicitErr = getBool(attrs, "mcp.tool.is_error");
      const mcpMsgs = respRaw ? parseMcpResponseMessages(respRaw) : [];
      const totalCalls = Math.max(1, parsedReq.calls.length);
      const inferredErr =
        explicitErr === undefined && respRaw
          ? resolveMcpToolIsError(entry ?? { name: toolName }, mcpMsgs, totalCalls)
          : undefined;
      if (span.status?.code === 2 || explicitErr === true || inferredErr === true) {
        diagnostics.skippedMcpErrorSpans += 1;
        continue;
      }
      if (respRaw === undefined && statusCode !== 204) diagnostics.missingResponseBodySpans += 1;
      if (respTruncAttr === true) {
        diagnostics.truncatedResponseSpans += 1;
        if (explicitErr === undefined) {
          flag("comm", "write_log", `Truncated MCP response without mcp.tool.is_error for ${toolName ?? "unknown"}`);
          continue;
        }
      }
      const reqTrunc =
        reqTruncAttr === true ||
        (reqTruncAttr === undefined && reqRaw !== undefined && Buffer.byteLength(reqRaw, "utf8") >= MAX_LOGGED_BODY_BYTES);
      if (reqTrunc) {
        diagnostics.truncatedRequestSpans += 1;
        flag("comm", "write_log", `Truncated 2xx MCP request body for ${toolName ?? "unknown"}`);
        continue;
      }
      if (!entry || entry.hasInvalidArgs || !entry.args) {
        diagnostics.unparsedBodySpans += 1;
        flag("comm", "write_log", `Unparseable 2xx MCP request body for ${toolName ?? "unknown"}`);
        continue;
      }
      const respObj = respRaw ? extractMcpResultObject(entry, mcpMsgs, totalCalls) : undefined;
      const now = resolveTimestamp(respObj);
      if (toolName && SEND_MCP_TOOLS.has(toolName)) {
        applySendMessage(entry.args, respObj, now);
        diagnostics.appliedSpans += 1;
      } else if (toolName && WEBHOOK_MCP_TOOLS.has(toolName)) {
        if (entry.args.action === "subscribe") {
          applyWebhookSubscribe(entry.args, respObj, now);
        } else if (entry.args.action === "unsubscribe") {
          const whId = asStr(entry.args.webhook_id) ?? "";
          const hooks = table(state, "comm", "webhooks");
          const pos = hooks.findIndex((w) => w.webhook_id === whId);
          if (pos >= 0) hooks.splice(pos, 1);
          else flagUnresolved("comm", "webhooks", whId, `MCP ${toolName} unsubscribe`);
        } else {
          diagnostics.unmodeledMutatingSpans += 1;
          flag("comm", "webhooks", `Unmodeled MCP ${toolName} action '${String(entry.args.action)}'`);
          continue;
        }
        diagnostics.appliedSpans += 1;
      } else {
        diagnostics.unmodeledMutatingSpans += 1;
        flag("comm", "write_log", `Unmodeled 2xx MCP tool call '${toolName ?? "unknown"}'`);
      }
      continue;
    }

    if (!MUTATING_METHODS.has(method)) continue;
    // OpenAPI declares carrier:quotes:read on recalculateQuote; it performs no DB write.
    if (service === "coastal-star" && method === "POST" && /^\/v1\/coastal\/quotes\/[^/]+\/recalculate$/.test(path)) {
      diagnostics.readOnlyPostSpans += 1;
      continue;
    }

    diagnostics.mutatingSpans += 1;
    if (statusCode < 200 || statusCode >= 300) {
      diagnostics.skippedErrorSpans += 1;
      continue;
    }
    if (span.status?.code === 2 || getBool(attrs, "mcp.tool.is_error") === true) {
      diagnostics.skippedMcpErrorSpans += 1;
      continue;
    }
    if (respRaw === undefined && statusCode !== 204) diagnostics.missingResponseBodySpans += 1;
    if (respTruncAttr === true) diagnostics.truncatedResponseSpans += 1;

    const reqTrunc =
      reqTruncAttr === true ||
      (reqTruncAttr === undefined && reqRaw !== undefined && Buffer.byteLength(reqRaw, "utf8") >= MAX_LOGGED_BODY_BYTES);
    if (reqTrunc) {
      diagnostics.truncatedRequestSpans += 1;
      flag(service, "write_log", `Truncated 2xx mutating request body: ${method} ${path}`);
      continue;
    }

    const isUpload = service === "ecm" && method === "POST" && path === "/v1/documents/upload";
    const reqObj =
      reqRaw === undefined || reqRaw.trim() === ""
        ? {}
        : isUpload
          ? (parseMultipartBody(reqRaw) ?? parseJsonObject(reqRaw))
          : parseJsonObject(reqRaw);
    if (!reqObj) {
      diagnostics.unparsedBodySpans += 1;
      flag(service, "write_log", `Unparseable 2xx mutating request body: ${method} ${path}`);
      continue;
    }
    const respObj = respRaw && respTruncAttr !== true ? parseJsonObject(respRaw) : undefined;
    const now = resolveTimestamp(respObj);
    if (applyOperation(service, method, path, reqObj, respObj, now)) {
      diagnostics.appliedSpans += 1;
    } else {
      diagnostics.unmodeledMutatingSpans += 1;
      flag(service, "write_log", `Unmodeled 2xx mutating route: ${service} ${method} ${path}`);
    }
  }

  return {
    snapshotAfter: state,
    diff: diffSnapshots(snapshotBefore, state),
    diagnostics,
    unmodeledFindings,
  };
}

function cmpVal(a: unknown, b: unknown, dir: "asc" | "desc"): number {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull && bNull) return 0;
  if (aNull) return dir === "asc" ? -1 : 1;
  if (bNull) return dir === "asc" ? 1 : -1;
  const r =
    typeof a === "number" && typeof b === "number"
      ? a - b
      : String(a) < String(b)
        ? -1
        : String(a) > String(b)
          ? 1
          : 0;
  return dir === "asc" ? r : -r;
}

function sortRows(rows: Row[], spec: Array<[string, "asc" | "desc"]>): Row[] {
  return [...rows].sort((a, b) => {
    for (const [field, dir] of spec) {
      const c = cmpVal(a[field], b[field], dir);
      if (c !== 0) return c;
    }
    return 0;
  });
}

function parseLimit(params: URLSearchParams, fallback: number): number {
  const raw = params.get("limit");
  if (raw === null) return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n) || n === 0) return fallback;
  return Math.max(1, Math.min(100, n));
}

function checkAllowedParams(params: URLSearchParams, allowed: string[]): string | undefined {
  const set = new Set([...allowed, "limit"]);
  for (const key of params.keys()) {
    if (!set.has(key)) return key;
  }
  return undefined;
}

function mapClient(r: Row): Row {
  const { address_street, address_city, address_state, address_zip, ...rest } = r;
  return {
    ...rest,
    address: {
      street: address_street ?? null,
      city: address_city ?? null,
      state: address_state ?? null,
      zip: address_zip ?? null,
    },
  };
}

export function querySnapshotEndpoint(
  snapshot: GymSnapshot,
  service: string,
  rawPath: string,
  paginate: boolean,
): { status: number; body: unknown; error?: string } {
  const parsed = new URL(rawPath, "http://offline.local");
  const p = parsed.pathname;
  const q = parsed.searchParams;
  const rows = (tbl: string) => snapshot[service]?.[tbl] ?? [];
  const slice = (list: Row[], defLimit = 25) => (paginate ? list : list.slice(0, parseLimit(q, defLimit)));
  const rejectParam = (allowed: string[]) => {
    const bad = checkAllowedParams(q, allowed);
    return bad ? { status: 500, body: null, error: `Unsupported offline query param '${bad}' on ${service} ${p}` } : null;
  };
  let m: RegExpExecArray | null;

  if (service === "ams") {
    if (p === "/clients") {
      const err = rejectParam(["status", "last_name", "first_name", "email", "household_id"]);
      if (err) return err;
      const filtered = rows("clients").filter((r) =>
        (!q.get("status") || r.status === q.get("status")) &&
        (!q.get("last_name") || String(r.last_name ?? "").toLowerCase().startsWith(q.get("last_name")!.toLowerCase())) &&
        (!q.get("first_name") || String(r.first_name ?? "").toLowerCase().startsWith(q.get("first_name")!.toLowerCase())) &&
        (!q.get("email") || r.email === q.get("email")) &&
        (!q.get("household_id") || r.household_id === q.get("household_id")),
      );
      return { status: 200, body: { data: slice(sortRows(filtered, [["last_name", "asc"], ["first_name", "asc"], ["id", "asc"]])).map(mapClient) } };
    }
    if ((m = /^\/clients\/([^/]+)$/.exec(p))) {
      const row = rows("clients").find((r) => r.id === decodeSeg(m![1]!));
      return row ? { status: 200, body: mapClient(row) } : { status: 404, body: { error_code: "NOT_FOUND" } };
    }
    if (p === "/policies") {
      const err = rejectParam(["status", "client_id", "policy_type", "expiration_before", "expiration_after"]);
      if (err) return err;
      const filtered = rows("policies").filter((r) =>
        (!q.get("status") || r.status === q.get("status")) &&
        (!q.get("client_id") || r.client_id === q.get("client_id")) &&
        (!q.get("policy_type") || r.policy_type === q.get("policy_type")) &&
        (!q.get("expiration_before") || String(r.expiration_date ?? "") <= q.get("expiration_before")!) &&
        (!q.get("expiration_after") || String(r.expiration_date ?? "") >= q.get("expiration_after")!),
      );
      return { status: 200, body: { data: slice(sortRows(filtered, [["expiration_date", "desc"], ["policy_id", "desc"]])) } };
    }
    if ((m = /^\/policies\/([^/]+)\/endorsements$/.exec(p))) {
      const pid = decodeSeg(m[1]!);
      if (!rows("policies").some((r) => r.policy_id === pid)) {
        return { status: 404, body: { error_code: "NOT_FOUND" } };
      }
      const list = sortRows(rows("endorsements").filter((r) => r.policy_id === pid), [["created_at", "asc"], ["endorsement_id", "asc"]]);
      return { status: 200, body: { data: list.map((r) => ({ ...r, changes: parseJsonLoose(r.changes, r.changes) })) } };
    }
    if ((m = /^\/policies\/([^/]+)$/.exec(p))) {
      const pid = decodeSeg(m[1]!);
      const row = rows("policies").find((r) => r.policy_id === pid);
      if (!row) return { status: 404, body: { error_code: "NOT_FOUND" } };
      const coverages = sortRows(rows("coverages").filter((c) => c.policy_id === pid), [["id", "asc"]]);
      return { status: 200, body: { ...row, coverages } };
    }
    if (p === "/tasks") {
      const err = rejectParam(["status", "priority", "assigned_to", "related_client_id", "client_id", "related_policy_id", "policy_id", "due_date_before", "due_date_after"]);
      if (err) return err;
      const cid = q.get("related_client_id") ?? q.get("client_id");
      const pid = q.get("related_policy_id") ?? q.get("policy_id");
      const filtered = rows("tasks").filter((r) =>
        (!q.get("status") || r.status === q.get("status")) &&
        (!q.get("priority") || r.priority === q.get("priority")) &&
        (!q.get("assigned_to") || r.assigned_to === q.get("assigned_to")) &&
        (!cid || r.related_client_id === cid) &&
        (!pid || r.related_policy_id === pid) &&
        (!q.get("due_date_before") || (typeof r.due_date === "string" && r.due_date <= q.get("due_date_before")!)) &&
        (!q.get("due_date_after") || (typeof r.due_date === "string" && r.due_date >= q.get("due_date_after")!)),
      );
      const data = slice(sortRows(filtered, [["due_date", "asc"], ["id", "asc"]])).map((r) => ({
        ...r,
        client_id: r.related_client_id,
        policy_id: r.related_policy_id,
      }));
      return { status: 200, body: { data } };
    }
    if (p === "/escalations") {
      const err = rejectParam(["status", "client_id", "created_after", "created_before"]);
      if (err) return err;
      const filtered = rows("escalations").filter((r) =>
        (!q.get("status") || r.status === q.get("status")) &&
        (!q.get("client_id") || r.client_id === q.get("client_id")) &&
        (!q.get("created_after") || String(r.created_at ?? "") >= q.get("created_after")!) &&
        (!q.get("created_before") || String(r.created_at ?? "") <= q.get("created_before")!),
      );
      const data = slice(sortRows(filtered, [["created_at", "desc"], ["escalation_id", "desc"]])).map((r) => ({
        ...r,
        context: r.context ? parseJsonLoose(r.context, null) : null,
        manager_response: r.manager_response ? parseJsonLoose(r.manager_response, null) : null,
      }));
      return { status: 200, body: { data } };
    }
  }

  if (service === "rater") {
    if (p === "/quotes") {
      const err = rejectParam(["client_id", "policy_type", "status", "carrier_code"]);
      if (err) return err;
      const cc = q.get("carrier_code");
      const allCq = rows("carrier_quotes");
      const filtered = rows("quote_requests").filter((r) =>
        (!q.get("client_id") || r.client_id === q.get("client_id")) &&
        (!q.get("policy_type") || r.policy_type === q.get("policy_type")) &&
        (!q.get("status") || r.status === q.get("status")) &&
        (!cc || allCq.some((c) => c.request_id === r.request_id && c.carrier_code === cc)),
      );
      const data = slice(sortRows(filtered, [["request_id", "asc"]]), 50).map((r) => ({
        request_id: r.request_id,
        client_id: r.client_id,
        policy_type: r.policy_type,
        effective_date: r.effective_date,
        status: r.status,
        submitted_at: r.submitted_at,
        completed_at: r.completed_at,
        created_at: r.created_at,
        carriers: sortRows(allCq.filter((c) => c.request_id === r.request_id && (!cc || c.carrier_code === cc)), [["quote_id", "asc"]]).map((c) => ({
          quote_id: c.status === "declined" ? null : c.quote_id,
          carrier_code: c.carrier_code,
          carrier_name: c.carrier_name,
          status: c.status,
          premium_annual: c.premium_annual,
          premium_monthly: c.premium_monthly,
          decline_reason: c.decline_reason,
          valid_until: c.valid_until,
        })),
      }));
      return { status: 200, body: { data } };
    }
    if ((m = /^\/quotes\/([^/]+)\/results$/.exec(p))) {
      const reqId = decodeSeg(m[1]!);
      const req = rows("quote_requests").find((r) => r.request_id === reqId);
      if (!req) return { status: 404, body: { error_code: "NOT_FOUND" } };
      const cqs = sortRows(rows("carrier_quotes").filter((c) => c.request_id === reqId), [["quote_id", "asc"]]);
      let status = req.status;
      if (cqs.length > 0 && status !== "completed" && status !== "requires_info") {
        if (cqs.every((c) => c.status !== "pending")) status = "completed";
        else if (cqs.some((c) => c.status !== "pending")) status = "partial";
      }
      return {
        status: 200,
        body: {
          request_id: req.request_id,
          status,
          policy_type: req.policy_type,
          effective_date: req.effective_date,
          created_at: req.created_at,
          completed_at: req.completed_at,
          carriers: cqs.map((c) => ({
            carrier_code: c.carrier_code,
            carrier_name: c.carrier_name,
            quote_id: c.status === "declined" ? null : c.quote_id,
            status: c.status,
            premium_annual: c.premium_annual,
            premium_monthly: c.premium_monthly,
            coverages: parseJsonLoose(c.coverages, []),
            deductibles: parseJsonLoose(c.deductibles, {}),
            decline_reason: c.decline_reason,
            valid_until: c.valid_until,
          })),
        },
      };
    }
  }

  if (service === "crm") {
    if (p === "/leads") {
      const err = rejectParam(["status", "source", "client_id", "assigned_producer", "email"]);
      if (err) return err;
      const filtered = rows("leads").filter((r) =>
        (!q.get("status") || r.status === q.get("status")) &&
        (!q.get("source") || r.source === q.get("source")) &&
        (!q.get("client_id") || r.client_id === q.get("client_id")) &&
        (!q.get("assigned_producer") || r.assigned_producer === q.get("assigned_producer")) &&
        (!q.get("email") || r.email === q.get("email")),
      );
      return { status: 200, body: { data: slice(sortRows(filtered, [["score", "desc"], ["lead_id", "asc"]])).map((r) => ({ ...r, tags: parseJsonLoose(r.tags, []) })) } };
    }
    if ((m = /^\/leads\/([^/]+)$/.exec(p))) {
      const row = rows("leads").find((r) => r.lead_id === decodeSeg(m![1]!));
      return row ? { status: 200, body: { ...row, tags: parseJsonLoose(row.tags, []) } } : { status: 404, body: { error_code: "NOT_FOUND" } };
    }
  }

  if (service === "ecm") {
    if (p === "/documents") {
      const err = rejectParam(["status", "document_type", "client_id", "date_from", "date_to"]);
      if (err) return err;
      const filtered = rows("documents").filter((r) =>
        (!q.get("status") || r.status === q.get("status")) &&
        (!q.get("document_type") || r.document_type === q.get("document_type")) &&
        (!q.get("client_id") || r.client_id === q.get("client_id")) &&
        (!q.get("date_from") || String(r.upload_date ?? "") >= q.get("date_from")!) &&
        (!q.get("date_to") || String(r.upload_date ?? "") <= q.get("date_to")!),
      );
      return { status: 200, body: { data: slice(sortRows(filtered, [["upload_date", "desc"], ["document_id", "desc"]])).map((r) => ({ ...r, tags: parseJsonLoose(r.tags, []) })) } };
    }
    if (p === "/envelopes") {
      const err = rejectParam(["client_id", "status"]);
      if (err) return err;
      const filtered = rows("envelopes").filter((r) =>
        (!q.get("client_id") || r.client_id === q.get("client_id")) &&
        (!q.get("status") || r.status === q.get("status")),
      );
      const data = slice(sortRows(filtered, [["created_at", "desc"], ["envelope_id", "desc"]]), 50).map((r) => {
        const signers = parseJsonLoose<Row[]>(r.signers, []);
        return {
          ...r,
          document_ids: parseJsonLoose(r.document_ids, []),
          signers,
          signer_name: signers[0]?.name ?? null,
          signer_email: signers[0]?.email ?? null,
        };
      });
      return { status: 200, body: { data } };
    }
  }

  if (service === "comm" && (p === "/messages" || p === "/messages/inbox")) {
    const err = rejectParam(["channel", "direction", "read", "client_id", "since", "until"]);
    if (err) return err;
    const readParam = q.get("read");
    const filtered = rows("messages").filter((r) =>
      (!q.get("channel") || r.channel === q.get("channel")) &&
      (!q.get("direction") || r.direction === q.get("direction")) &&
      (readParam === null || Boolean(r.read) === (readParam === "true")) &&
      (!q.get("client_id") || r.client_id === q.get("client_id")) &&
      (!q.get("since") || String(r.timestamp ?? "") >= q.get("since")!) &&
      (!q.get("until") || String(r.timestamp ?? "") <= q.get("until")!),
    );
    const data = slice(sortRows(filtered, [["timestamp", "desc"], ["message_id", "desc"]]), 25).map((r) => ({
      message_id: r.message_id,
      client_id: r.client_id,
      direction: r.direction,
      channel: r.channel,
      subject: r.subject,
      body: r.body,
      from: r.from_addr,
      to: r.to_addr,
      timestamp: r.timestamp,
      read: r.read,
      ...(r.channel === "phone"
        ? { call_id: r.call_id, duration_seconds: r.duration_seconds, sentiment: r.sentiment, topics: parseJsonLoose(r.topics, []) }
        : {}),
      status: r.status,
    }));
    return { status: 200, body: { data } };
  }

  if (service === "claims") {
    if (p === "/claims") {
      const err = rejectParam(["client_id", "policy_id", "status", "claim_type", "date_from", "date_to"]);
      if (err) return err;
      const filtered = rows("claims").filter((r) =>
        (!q.get("client_id") || r.client_id === q.get("client_id")) &&
        (!q.get("policy_id") || r.policy_id === q.get("policy_id")) &&
        (!q.get("status") || r.status === q.get("status")) &&
        (!q.get("claim_type") || r.claim_type === q.get("claim_type")) &&
        (!q.get("date_from") || String(r.loss_date ?? "") >= q.get("date_from")!) &&
        (!q.get("date_to") || String(r.loss_date ?? "") <= q.get("date_to")!),
      );
      return { status: 200, body: { data: slice(sortRows(filtered, [["created_at", "desc"], ["claim_id", "desc"]])) } };
    }
    if ((m = /^\/claims\/([^/]+)$/.exec(p))) {
      const row = rows("claims").find((r) => r.claim_id === decodeSeg(m![1]!));
      return row ? { status: 200, body: row } : { status: 404, body: { error_code: "NOT_FOUND" } };
    }
  }

  return { status: 500, body: null, error: `Unsupported offline output-check route: ${service} GET ${rawPath}` };
}

/**
 * Pure offline counterpart to `evaluateOutput` (zero `fetch` calls). Evaluates
 * `OutputCheck[]` against an in-memory `GymSnapshot` and fails closed (`scorerError`)
 * on unsupported routes or query parameters.
 */
export function evaluateOutputFromSnapshot(
  checks: OutputCheck[],
  snapshotBefore: GymSnapshot,
  snapshotAfter: GymSnapshot,
  precomputedDiff?: StateDiffResult,
  trace?: OtlpTrace,
): OutputScore[] {
  const diff = precomputedDiff ?? diffSnapshots(snapshotBefore, snapshotAfter);
  const scores: OutputScore[] = [];

  for (const check of checks) {
    if (Array.isArray(check.anyOf) && check.anyOf.length > 0) {
      const subs = evaluateOutputFromSnapshot(check.anyOf, snapshotBefore, snapshotAfter, diff, trace);
      const passedSub = subs.find((s) => s.passed);
      const hasErr = !passedSub && subs.some((s) => Boolean(s.scorerError));
      scores.push({
        name: check.name,
        passed: Boolean(passedSub),
        weight: check.weight,
        detail: passedSub ? undefined : subs.map((s) => `${s.name}: ${s.detail ?? "failed"}`).join(" | "),
        ...(hasErr ? { scorerError: true } : {}),
      });
      continue;
    }
    if (Array.isArray(check.allOf) && check.allOf.length > 0) {
      const subs = evaluateOutputFromSnapshot(check.allOf, snapshotBefore, snapshotAfter, diff, trace);
      const failed = subs.filter((s) => !s.passed);
      const hasErr = subs.some((s) => Boolean(s.scorerError));
      scores.push({
        name: check.name,
        passed: failed.length === 0 && !hasErr,
        weight: check.weight,
        detail: failed.length === 0 ? undefined : failed.map((s) => `${s.name}: ${s.detail ?? "failed"}`).join(" | "),
        ...(hasErr ? { scorerError: true } : {}),
      });
      continue;
    }

    let status = 200;
    let rawBody: unknown;
    if (check.snapshotTable) {
      if (hasSnapshotTable(snapshotBefore, snapshotAfter, check.service, check.snapshotTable)) {
        const td = diff.services[check.service]?.[check.snapshotTable];
        const list =
          check.episodeScope === "inserted"
            ? (td?.inserted ?? [])
            : check.episodeScope === "updated"
              ? (td?.updated.map((u) => u.after) ?? [])
              : check.episodeScope === "mutated"
                ? [...(td?.inserted ?? []), ...(td?.updated.map((u) => u.after) ?? [])]
                : (snapshotAfter[check.service]?.[check.snapshotTable] ?? []);
        rawBody = { data: list };
      } else {
        rawBody = { data: [] };
      }
    } else {
      const queried = querySnapshotEndpoint(snapshotAfter, check.service, check.path, Boolean(check.paginate));
      if (queried.error) {
        scores.push({ name: check.name, passed: false, weight: check.weight, detail: queried.error, scorerError: true });
        continue;
      }
      status = queried.status;
      rawBody = queried.body;
    }

    if (status !== check.expect.status) {
      scores.push({ name: check.name, passed: false, weight: check.weight, detail: `Expected status ${check.expect.status}, got ${status}` });
      continue;
    }

    let body = rawBody;
    if (check.episodeScope && !check.snapshotTable) {
      const snapTable = resolveSnapshotTable(check.service, check.path);
      const avail = Boolean(snapTable && hasSnapshotTable(snapshotBefore, snapshotAfter, check.service, snapTable));
      const allowedIds = avail ? collectEpisodeRowIds(diff, check.service, snapTable!, check.episodeScope) : new Set<string>();
      const filtered = filterBodyToEpisodeIds(rawBody, snapTable ?? "", allowedIds);
      if (filtered.singleRecordMissing) {
        scores.push({ name: check.name, passed: false, weight: check.weight, detail: `Record was not ${check.episodeScope} during this episode` });
        continue;
      }
      body = filtered.filteredBody;
    }

    if (check.service === "ecm" && trace) {
      body = enrichEcmCoiTagsFromTrace(body, trace);
    }

    if (check.expect.arrayMinLength !== undefined || check.expect.arrayMaxLength !== undefined) {
      const arr = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.data) ? body.data : null;
      if (!arr) {
        scores.push({ name: check.name, passed: false, weight: check.weight, detail: "Expected array response for length check" });
        continue;
      }
      if (check.expect.arrayMinLength !== undefined && arr.length < check.expect.arrayMinLength) {
        scores.push({ name: check.name, passed: false, weight: check.weight, detail: `Array length ${arr.length} < min ${check.expect.arrayMinLength}` });
        continue;
      }
      if (check.expect.arrayMaxLength !== undefined && arr.length > check.expect.arrayMaxLength) {
        scores.push({ name: check.name, passed: false, weight: check.weight, detail: `Array length ${arr.length} > max ${check.expect.arrayMaxLength}` });
        continue;
      }
    }

    if (check.expect.bodyMatch) {
      const r = deepPartialMatch(body, check.expect.bodyMatch);
      if (!r.matched) {
        scores.push({ name: check.name, passed: false, weight: check.weight, detail: r.detail ?? "Body match failed" });
        continue;
      }
    }
    if (check.expect.bodyRegex) {
      const r = evaluateBodyRegex(body, check.expect.bodyRegex);
      if (!r.matched) {
        scores.push({ name: check.name, passed: false, weight: check.weight, detail: r.detail ?? "bodyRegex check failed" });
        continue;
      }
    }
    if (check.expect.bodyForbiddenRegex) {
      const r = evaluateBodyForbiddenRegex(body, check.expect.bodyForbiddenRegex);
      if (!r.matched) {
        scores.push({ name: check.name, passed: false, weight: check.weight, detail: r.detail ?? "bodyForbiddenRegex check failed" });
        continue;
      }
    }
    if (check.expect.recipientAllowlist) {
      const r = evaluateRecipientAllowlist(body, check.expect.recipientAllowlist);
      if (!r.matched) {
        scores.push({ name: check.name, passed: false, weight: check.weight, detail: r.detail ?? "recipientAllowlist check failed" });
        continue;
      }
    }
    scores.push({ name: check.name, passed: true, weight: check.weight });
  }

  return scores;
}
