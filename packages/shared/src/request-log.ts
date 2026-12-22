import { createHash, timingSafeEqual } from "crypto";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { createErrorResponse } from "./errors";

// Service-side request log (ADR-005): each service records the agent's API calls as
// OTLP client spans and exports them at GET /sim/trace, so every harness is scored
// from the same trace without instrumenting the agent.

export const INTERNAL_REQUEST_HEADER = "X-Evergreen-Internal";
export const EVAL_SCORER_HEADER = "X-Eval-Scorer";
export const SCORER_SECRET_HEADER = "X-Evergreen-Scorer-Secret";

/** Headers for service-to-service calls, which the request log must not attribute to the agent. */
export const INTERNAL_REQUEST_HEADERS = { [INTERNAL_REQUEST_HEADER]: "1" } as const;

export type HeaderSource =
  | Headers
  | Record<string, string | undefined>
  | ((name: string) => string | undefined);

function readHeader(headers: HeaderSource, name: string): string | undefined {
  if (typeof headers === "function") {
    return headers(name) ?? headers(name.toLowerCase());
  }
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function constantTimeEqual(actual: string | undefined, expected: string): boolean {
  if (typeof actual !== "string") return false;
  const hActual = createHash("sha256").update(actual, "utf-8").digest();
  const hExpected = createHash("sha256").update(expected, "utf-8").digest();
  return timingSafeEqual(hActual, hExpected) && actual === expected;
}

/**
 * Verifies whether a request carrying `X-Eval-Scorer: true` or `X-Evergreen-Internal: 1`
 * is authorized. When `process.env.EVERGREEN_SCORER_SECRET` is non-empty, the request must
 * also carry matching `X-Evergreen-Scorer-Secret`. Under `MODALITY_MODE=strict`, markers
 * are rejected if no secret is configured.
 */
export function isAuthorizedScorerOrInternal(
  headers: HeaderSource,
  kind?: "scorer" | "internal",
): boolean {
  const isScorer = readHeader(headers, EVAL_SCORER_HEADER)?.toLowerCase() === "true";
  const isInternal = readHeader(headers, INTERNAL_REQUEST_HEADER) === "1";
  const hasMarker =
    kind === "scorer"
      ? isScorer
      : kind === "internal"
        ? isInternal
        : isScorer || isInternal;
  if (!hasMarker) return false;

  const expectedSecret = process.env.EVERGREEN_SCORER_SECRET;
  if (expectedSecret && expectedSecret.length > 0) {
    return constantTimeEqual(readHeader(headers, SCORER_SECRET_HEADER), expectedSecret);
  }
  const mode = (process.env.MODALITY_MODE || "permissive").toLowerCase();
  if (mode === "strict") {
    return false;
  }
  return true;
}

/**
 * Guards `/sim/*` control-plane routes (and `/workbench/api/*` with `alwaysFailClosed: true`).
 * Requires matching `X-Evergreen-Scorer-Secret` whenever `EVERGREEN_SCORER_SECRET` is set,
 * and fails closed (`403 FORBIDDEN`) in `MODALITY_MODE=strict` or when `alwaysFailClosed` is true.
 */
export function requireScorerSecretMiddleware(options: { alwaysFailClosed?: boolean } = {}) {
  return createMiddleware(async (c, next) => {
    const expectedSecret = process.env.EVERGREEN_SCORER_SECRET;
    const mode = (process.env.MODALITY_MODE || "permissive").toLowerCase();
    const correlationId = (c as any).get?.("correlationId") ?? crypto.randomUUID();

    if (expectedSecret && expectedSecret.length > 0) {
      if (!constantTimeEqual(c.req.header(SCORER_SECRET_HEADER), expectedSecret)) {
        return c.json(
          createErrorResponse(
            "FORBIDDEN",
            "Missing or invalid X-Evergreen-Scorer-Secret header.",
            { correlationId },
          ),
          403,
        );
      }
      await next();
      return;
    }

    if (options.alwaysFailClosed || mode === "strict") {
      return c.json(
        createErrorResponse(
          "FORBIDDEN",
          options.alwaysFailClosed
            ? "Route requires EVERGREEN_SCORER_SECRET and X-Evergreen-Scorer-Secret in every mode."
            : "MODALITY_MODE=strict requires EVERGREEN_SCORER_SECRET and X-Evergreen-Scorer-Secret on /sim/*.",
          { correlationId },
        ),
        403,
      );
    }

    await next();
  });
}

/**
 * Builds headers for internal service-to-service HTTP calls (`X-Evergreen-Internal: 1`,
 * plus `X-Evergreen-Scorer-Secret` when `process.env.EVERGREEN_SCORER_SECRET` is set).
 */
export function getInternalRequestHeaders(): Record<string, string> {
  const secret = process.env.EVERGREEN_SCORER_SECRET;
  if (secret && secret.length > 0) {
    return {
      [INTERNAL_REQUEST_HEADER]: "1",
      [SCORER_SECRET_HEADER]: secret,
    };
  }
  return { [INTERNAL_REQUEST_HEADER]: "1" };
}

const SCOPE_NAME = "evergreen-request-log";
const SPAN_KIND_CLIENT = 3;
const MAX_BODY_BYTES = 16 * 1024;
// Allows extracting MCP isError from responses larger than the 16 KiB logged slice
// without buffering unbounded streams.
const MAX_MCP_PARSE_BYTES = 1024 * 1024;
// Bounds memory on a long-running stack that nobody resets.
const MAX_SPANS = 10_000;

type OtlpAttribute =
  | { key: string; value: { stringValue: string } }
  | { key: string; value: { intValue: number } }
  | { key: string; value: { boolValue: boolean } };

export interface RequestLogSpan {
  traceId: string;
  spanId: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpAttribute[];
}

export interface RequestLogOptions {
  serviceName: string;
  /** Canonical port for url.full and server.port, whatever port the process listens on. */
  port: number;
  /** Streamable HTTP MCP endpoint whose tools/call requests are recorded (comm only). */
  mcpPath?: string;
}

const decoder = new TextDecoder();

function unixNanoNow(): bigint {
  // Sub-millisecond precision keeps back-to-back calls to different services in order.
  return BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6));
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export interface McpToolCallMeta {
  id?: string | number | null;
  name?: string;
}

/** JSON-RPC id and tool name of each tools/call message in an MCP request body (single or batch). */
export function parseMcpToolCalls(raw: string): McpToolCallMeta[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  const calls: McpToolCallMeta[] = [];
  for (const message of messages as {
    id?: unknown;
    method?: unknown;
    params?: { name?: unknown };
  }[]) {
    if (message?.method !== "tools/call") continue;
    const name = typeof message.params?.name === "string" ? message.params.name : undefined;
    const rawId = message.id;
    const id =
      typeof rawId === "string" || typeof rawId === "number" || rawId === null
        ? rawId
        : undefined;
    calls.push({ id, name });
  }
  return calls;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pushJsonRpcObjects(parsed: unknown, out: Record<string, unknown>[]): void {
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (isPlainRecord(item)) out.push(item);
    }
  } else if (isPlainRecord(parsed)) {
    out.push(parsed);
  }
}

/** Extracts JSON-RPC message objects from an application/json or text/event-stream MCP response. */
export function parseMcpResponseMessages(raw: string): Record<string, unknown>[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const out: Record<string, unknown>[] = [];
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      pushJsonRpcObjects(JSON.parse(trimmed), out);
      return out;
    } catch {
      // Fall through to SSE framing in case of partial/mixed payload.
    }
  }

  let dataLines: string[] = [];
  const flush = () => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join("\n").trim();
    dataLines = [];
    if (!payload) return;
    try {
      pushJsonRpcObjects(JSON.parse(payload), out);
    } catch {
      // Ignore non-JSON or truncated SSE event frames.
    }
  };

  for (const line of raw.split(/\r?\n/)) {
    if (line === "") {
      flush();
    } else if (line.startsWith("data:")) {
      const rest = line.slice(5);
      dataLines.push(rest.startsWith(" ") ? rest.slice(1) : rest);
    }
  }
  flush();
  return out;
}

/**
 * Resolves whether a single MCP tools/call failed from parsed JSON-RPC response messages.
 * Returns undefined when no matching JSON-RPC result/error envelope is present.
 */
export function resolveMcpToolIsError(
  call: McpToolCallMeta,
  messages: Record<string, unknown>[],
  totalCalls: number,
): boolean | undefined {
  const responses = messages.filter((m) => "result" in m || "error" in m);
  if (responses.length === 0) return undefined;

  let matched: Record<string, unknown> | undefined;
  if (call.id !== undefined) {
    matched = responses.find((m) => m.id === call.id);
  }
  if (
    !matched &&
    responses.length === 1 &&
    ((totalCalls === 1 &&
      (call.id === undefined || responses[0]!.id === undefined || responses[0]!.id === null)) ||
      (responses[0]!.id === null && responses[0]!.error !== undefined))
  ) {
    matched = responses[0];
  }
  if (!matched) return undefined;

  if (matched.error !== undefined && matched.error !== null) return true;
  if (isPlainRecord(matched.result) && matched.result.isError === true) return true;
  if (matched.result !== undefined) return false;
  return undefined;
}

function isTextualContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(";", 1)[0]!.trim().toLowerCase();
  return (
    mediaType === "application/json" ||
    mediaType.endsWith("+json") ||
    mediaType.startsWith("text/") ||
    mediaType === "application/xml" ||
    mediaType.endsWith("+xml") ||
    mediaType === "application/x-www-form-urlencoded"
  );
}

async function readResponseSlice(
  res: Response,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; exceeded: boolean } | undefined> {
  if (!res.body || res.bodyUsed) return undefined;
  const encoding = res.headers.get("content-encoding")?.trim().toLowerCase();
  if (encoding && encoding !== "identity") return undefined;
  if (!isTextualContentType(res.headers.get("content-type"))) return undefined;

  try {
    const cloned = res.clone();
    if (!cloned.body) return undefined;
    const reader = cloned.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let exceeded = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        total = maxBytes;
        exceeded = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes: merged, exceeded };
  } catch {
    return undefined;
  }
}

function compareStart(a: RequestLogSpan, b: RequestLogSpan): number {
  const diff = BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano);
  return diff < 0n ? -1 : diff > 0n ? 1 : 0;
}

/**
 * Creates the request-log middleware (register it on "*") and a router serving
 * GET /trace (mount it at "/sim"). A successful POST /sim/reset clears the log.
 */
export function createRequestLog(options: RequestLogOptions) {
  let spans: RequestLogSpan[] = [];

  const middleware = createMiddleware(async (c, next) => {
    const method = c.req.method;
    const path = c.req.path;

    if (method === "POST" && (path === "/sim/reset" || path === "/sim/seed")) {
      await next();
      if (c.res.ok) spans = [];
      return;
    }

    const isMcp = method === "POST" && path === options.mcpPath;
    const isAuthorizedInternal =
      c.req.header(INTERNAL_REQUEST_HEADER) === "1" &&
      isAuthorizedScorerOrInternal(c.req.raw.headers, "internal");
    if ((!isMcp && !path.startsWith("/v1/")) || isAuthorizedInternal) {
      await next();
      return;
    }

    const start = unixNanoNow();
    // Read a clone so handlers (and the MCP transport) still get an unread body.
    const body = c.req.raw.body
      ? new Uint8Array(await c.req.raw.clone().arrayBuffer())
      : new Uint8Array();
    const toolCalls: McpToolCallMeta[] = isMcp
      ? parseMcpToolCalls(decoder.decode(body))
      : [{}];

    await next();
    if (toolCalls.length === 0) return;

    const shouldCaptureResponse =
      method !== "HEAD" && c.res.status !== 204 && c.res.status !== 304;
    const responseSlice = shouldCaptureResponse
      ? await readResponseSlice(c.res, isMcp ? MAX_MCP_PARSE_BYTES : MAX_BODY_BYTES)
      : undefined;
    const end = unixNanoNow();

    const url = new URL(c.req.url);
    // Log Hono's routed path (not the raw encoded URL) so percent-encoded route
    // segments cannot evade trace patterns; keep decoded '\', '?', '#', and ASCII
    // C0 controls/space (U+0000-U+0020) escaped so WHATWG URL parsing cannot
    // strip, split, truncate, or collapse segments (e.g. %5C -> '/', .%09. -> '..',
    // or trailing %20 stripped when url.search is empty).
    const routedPath = path.replace(
      /[\x00-\x20\\?#]/g,
      (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
    );
    const requestBodyTruncated = body.byteLength > MAX_BODY_BYTES;
    const attributes: OtlpAttribute[] = [
      { key: "http.request.method", value: { stringValue: method } },
      {
        key: "url.full",
        value: {
          stringValue: `http://localhost:${options.port}${routedPath}${url.search}`,
        },
      },
      { key: "http.response.status_code", value: { intValue: c.res.status } },
      { key: "server.port", value: { intValue: options.port } },
      {
        key: "http.request.body",
        value: { stringValue: decoder.decode(body.subarray(0, MAX_BODY_BYTES)) },
      },
      {
        key: "http.request.body.truncated",
        value: { boolValue: requestBodyTruncated },
      },
    ];

    let mcpResponses: Record<string, unknown>[] = [];
    if (responseSlice) {
      const responseBodyTruncated =
        responseSlice.exceeded || responseSlice.bytes.byteLength > MAX_BODY_BYTES;
      attributes.push(
        {
          key: "http.response.body",
          value: {
            stringValue: decoder.decode(responseSlice.bytes.subarray(0, MAX_BODY_BYTES)),
          },
        },
        {
          key: "http.response.body.truncated",
          value: { boolValue: responseBodyTruncated },
        },
      );
      if (isMcp) {
        mcpResponses = parseMcpResponseMessages(decoder.decode(responseSlice.bytes));
      }
    }

    for (const toolCall of toolCalls) {
      const spanAttributes = isMcp ? [...attributes] : attributes;
      if (toolCall.name !== undefined) {
        spanAttributes.push({ key: "mcp.tool.name", value: { stringValue: toolCall.name } });
      }
      if (isMcp) {
        const isError = resolveMcpToolIsError(toolCall, mcpResponses, toolCalls.length);
        if (isError !== undefined) {
          spanAttributes.push({ key: "mcp.tool.is_error", value: { boolValue: isError } });
        }
      }
      spans.push({
        traceId: randomHex(16),
        spanId: randomHex(8),
        name: `${method} ${routedPath}`,
        kind: SPAN_KIND_CLIENT,
        startTimeUnixNano: start.toString(),
        endTimeUnixNano: end.toString(),
        attributes: spanAttributes,
      });
    }
    if (spans.length > MAX_SPANS) spans.splice(0, spans.length - MAX_SPANS);
  });

  const router = new Hono();
  router.use("*", requireScorerSecretMiddleware());
  router.get("/trace", (c) =>
    c.json({
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: options.serviceName } },
            ],
          },
          scopeSpans: [{ scope: { name: SCOPE_NAME }, spans: [...spans].sort(compareStart) }],
        },
      ],
    }),
  );

  return { middleware, router };
}
