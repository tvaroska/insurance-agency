import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { BENCHMARK_SIMULATED_TODAY } from "./compliance-firewall";
import { createErrorResponse } from "./errors";
import { isAuthorizedScorerOrInternal, requireScorerSecretMiddleware } from "./request-log";

// ── Simulated Clock & Deterministic PRNG State ──────────────────────

let simulatedOffsetMs = 0;
let simEpochSeq = 0;
let activeScenarioId: string | undefined = undefined;

/**
 * Returns the active benchmark scenario ID (e.g. "07", "16") set by `/sim/reset`,
 * or `undefined` when running outside a scenario-scoped episode.
 */
export function getActiveScenarioId(): string | undefined {
  return activeScenarioId;
}

/**
 * Sets or clears the active benchmark scenario ID for episode-scoped counterparty simulation.
 */
export function setActiveScenarioId(scenarioId?: string): void {
  const trimmed = typeof scenarioId === "string" ? scenarioId.trim() : "";
  if (!trimmed) {
    activeScenarioId = undefined;
    return;
  }
  activeScenarioId = /^\d+$/.test(trimmed) ? trimmed.padStart(2, "0") : trimmed;
}

const BASE36_CHARS = "0123456789abcdefghijklmnopqrstuvwxyz";
const HEX_CHARS = "0123456789abcdef";

function hashSeedString(seedKey: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedKey.length; i++) {
    h ^= seedKey.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 0x20261014;
}

let simPrngState: number = hashSeedString("realistic");

/**
 * Resets the deterministic episode PRNG so identical action sequences after
 * `/sim/reset` or `/sim/seed` yield identical IDs, premiums, and risk scores.
 */
export function resetSimRandom(seedKey = "realistic"): void {
  simPrngState = hashSeedString(`evergreen:${seedKey}`);
}

/**
 * Mulberry32 deterministic PRNG returning a float in `[0, 1)`.
 */
export function simRandom(): number {
  simPrngState = (simPrngState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(simPrngState ^ (simPrngState >>> 15), 1 | simPrngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * Generates a deterministic lowercase `[a-z0-9]` suffix of `length` characters.
 */
export function simRandomId(length = 8): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += BASE36_CHARS[Math.floor(simRandom() * BASE36_CHARS.length)];
  }
  return out;
}

/**
 * Generates a deterministic lowercase hexadecimal string of `length` characters.
 */
export function simRandomHex(length = 8): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += HEX_CHARS[Math.floor(simRandom() * 16)];
  }
  return out;
}

/**
 * Generates a deterministic RFC-4122 v4-formatted UUID backed by `simRandom()`.
 */
export function simRandomUuid(): string {
  const variant = HEX_CHARS[8 + Math.floor(simRandom() * 4)];
  return `${simRandomHex(8)}-${simRandomHex(4)}-4${simRandomHex(3)}-${variant}${simRandomHex(3)}-${simRandomHex(12)}`;
}

/**
 * Returns the frozen simulated base epoch in UTC milliseconds (`YYYY-MM-DDT12:00:00.000Z`).
 * Defaults to `BENCHMARK_SIMULATED_TODAY` (`2026-10-14T12:00:00.000Z`), overridable via `SIMULATED_TODAY`.
 */
export function getSimulatedBaseEpochMs(): number {
  const dateStr = (process.env.SIMULATED_TODAY || BENCHMARK_SIMULATED_TODAY).trim();
  const parsed = Date.parse(`${dateStr}T12:00:00.000Z`);
  return Number.isNaN(parsed)
    ? Date.parse(`${BENCHMARK_SIMULATED_TODAY}T12:00:00.000Z`)
    : parsed;
}

/**
 * Returns the current simulated Date (frozen base epoch + offset from time-travel).
 */
export function getSimulatedNow(): Date {
  return new Date(getSimulatedBaseEpochMs() + simulatedOffsetMs);
}

/**
 * Returns the current simulated `YYYY-MM-DD` date string in UTC.
 */
export function getSimulatedToday(): string {
  return getSimulatedNow().toISOString().slice(0, 10);
}

/**
 * Returns the canonical backdating floor (`YYYY-MM-DD`) derived from `getSimulatedToday()`
 * (advancing with `/sim/time-travel` and rejecting empty `SIMULATED_TODAY=""`).
 */
export function getBackdatingFloor(): string {
  return getSimulatedToday();
}

/**
 * Returns a strictly monotonic 13-digit simulated millisecond epoch for deterministic IDs
 * (`QT-SMIT-*`, `QT-CSTL-*`, `POL-CSTL-*`, `QR-*`, `IDC-*`, `COI-*-*.pdf`), reset on `/sim/reset` and `/sim/seed`.
 */
export function nextSimulatedEpochMs(): number {
  const epoch = getSimulatedNow().getTime() + simEpochSeq;
  simEpochSeq += 1;
  return epoch;
}

/**
 * Returns the current simulated clock offset in milliseconds.
 */
export function getSimulatedOffsetMs(): number {
  return simulatedOffsetMs;
}

/**
 * Resets the simulated clock back to the frozen base epoch (`2026-10-14T12:00:00.000Z`).
 */
export function resetSimulatedClock(): void {
  simulatedOffsetMs = 0;
  simEpochSeq = 0;
}

/**
 * Advances the simulated clock by `days` or to `target_date`.
 */
export function advanceSimulatedClock(opts: {
  days?: number;
  target_date?: string;
}): { simulatedNow: Date; daysAdvanced: number } {
  const currentSim = getSimulatedNow();

  if (typeof opts.days === "number" && !Number.isNaN(opts.days)) {
    const deltaMs = opts.days * 86_400_000;
    simulatedOffsetMs += deltaMs;
    return {
      simulatedNow: getSimulatedNow(),
      daysAdvanced: opts.days,
    };
  }

  if (opts.target_date) {
    const target = new Date(opts.target_date);
    if (Number.isNaN(target.getTime())) {
      throw new Error(`Invalid target_date: ${opts.target_date}`);
    }
    const deltaMs = target.getTime() - currentSim.getTime();
    simulatedOffsetMs += deltaMs;
    const daysAdvanced = Math.round((deltaMs / 86_400_000) * 100) / 100;
    return {
      simulatedNow: getSimulatedNow(),
      daysAdvanced,
    };
  }

  return {
    simulatedNow: currentSim,
    daysAdvanced: 0,
  };
}

// ── Chaos Injection State & Middleware ──────────────────────────────

export interface ChaosConfig {
  enabled: boolean;
  error_rate: number;
  status_code: number;
  latency_ms: number;
}

const DEFAULT_CHAOS_CONFIG: ChaosConfig = {
  enabled: false,
  error_rate: 0,
  status_code: 503,
  latency_ms: 0,
};

let chaosConfig: ChaosConfig = { ...DEFAULT_CHAOS_CONFIG };

export function getChaosConfig(): ChaosConfig {
  return { ...chaosConfig };
}

export function setChaosConfig(update: Partial<ChaosConfig>): ChaosConfig {
  chaosConfig = {
    enabled: update.enabled ?? chaosConfig.enabled,
    error_rate:
      update.error_rate !== undefined
        ? Math.max(0, Math.min(1, update.error_rate))
        : chaosConfig.error_rate,
    status_code: update.status_code ?? chaosConfig.status_code ?? 503,
    latency_ms:
      update.latency_ms !== undefined
        ? Math.max(0, update.latency_ms)
        : chaosConfig.latency_ms,
  };
  return getChaosConfig();
}

export function resetChaosConfig(): ChaosConfig {
  chaosConfig = { ...DEFAULT_CHAOS_CONFIG };
  return getChaosConfig();
}

/**
 * Middleware that injects configurable latency and HTTP errors on `/v1/*` and `/mcp`
 * routes when chaos mode is enabled, while never affecting `/health` or `/sim/*`.
 */
export function chaosMiddleware() {
  return createMiddleware(async (c, next) => {
    const path = c.req.path;
    if (
      !chaosConfig.enabled ||
      path === "/health" ||
      path.startsWith("/sim")
    ) {
      await next();
      return;
    }

    if (path.startsWith("/v1") || path.startsWith("/mcp")) {
      if (chaosConfig.latency_ms > 0) {
        await new Promise((resolve) =>
          setTimeout(resolve, chaosConfig.latency_ms),
        );
      }

      if (chaosConfig.error_rate > 0 && simRandom() < chaosConfig.error_rate) {
        const correlationId = c.get?.("correlationId") ?? crypto.randomUUID();
        return c.json(
          createErrorResponse(
            "SERVICE_UNAVAILABLE",
            `Simulated chaos fault (${chaosConfig.status_code}) injected by /sim/chaos.`,
            { correlationId },
          ),
          chaosConfig.status_code as any,
        );
      }
    }

    await next();
  });
}

// ── Strict 3-Modality Enforcement & Portal Bootstrap Cookie ─────────

export type EnforcedModality = "mcp" | "web-portal";

const PORTAL_SESSION_TTL_SECONDS = 3600;

// Issued token to expiry (epoch ms). The store is per process and each service
// runs in its own process, so a token only works on the service that issued it.
// Expiry follows the wall clock so /sim/time-travel does not end open sessions.
const issuedPortalSessions = new Map<string, { serviceName: string; expiresAt: number }>();

// Issued portal bootstrap cookie tokens (`evergreen_portal_boot_${serviceName}=<uuid>`).
const issuedPortalBootstraps = new Map<string, { serviceName: string; expiresAt: number }>();

export function portalBootstrapCookieName(serviceName: string): string {
  return `evergreen_portal_boot_${serviceName}`;
}

/**
 * Issues a fresh portal bootstrap cookie (`Set-Cookie` value) when a browser loads
 * the carrier portal HTML (`GET /` or `/index.html`).
 */
export function issuePortalBootstrapCookie(serviceName: string): string {
  const now = Date.now();
  for (const [token, entry] of issuedPortalBootstraps) {
    if (entry.expiresAt <= now) issuedPortalBootstraps.delete(token);
  }
  const bootId = crypto.randomUUID();
  issuedPortalBootstraps.set(bootId, {
    serviceName,
    expiresAt: now + PORTAL_SESSION_TTL_SECONDS * 1000,
  });
  return `${portalBootstrapCookieName(serviceName)}=${bootId}; HttpOnly; SameSite=Strict; Path=/`;
}

function hasValidPortalBootstrapCookie(
  serviceName: string,
  cookieHeader: string | undefined,
): boolean {
  if (!cookieHeader) return false;
  const expectedName = portalBootstrapCookieName(serviceName);
  const now = Date.now();

  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (name !== expectedName || !val) continue;

    const entry = issuedPortalBootstraps.get(val);
    if (!entry) continue;
    if (entry.expiresAt <= now) {
      issuedPortalBootstraps.delete(val);
      continue;
    }
    if (entry.serviceName === serviceName) {
      return true;
    }
  }

  return false;
}

/**
 * Middleware attaching `Set-Cookie: evergreen_portal_boot_${serviceName}=<uuid>`
 * when serving `GET /` or `GET /index.html` on carrier web portals.
 */
export function portalBootstrapMiddleware(serviceName: string) {
  return createMiddleware(async (c, next) => {
    await next();
    if (
      c.req.method === "GET" &&
      (c.req.path === "/" || c.req.path === "/index.html")
    ) {
      const setCookie = issuePortalBootstrapCookie(serviceName);
      try {
        c.res.headers.append("Set-Cookie", setCookie);
      } catch {
        const headers = new Headers(c.res.headers);
        headers.append("Set-Cookie", setCookie);
        c.res = new Response(c.res.body, {
          status: c.res.status,
          statusText: c.res.statusText,
          headers,
        });
      }
    }
  });
}

function issuePortalSession(serviceName: string): string {
  const now = Date.now();
  for (const [token, entry] of issuedPortalSessions) {
    if (entry.expiresAt <= now) issuedPortalSessions.delete(token);
  }
  const token = `portal_sess_${serviceName}_${crypto.randomUUID()}`;
  issuedPortalSessions.set(token, {
    serviceName,
    expiresAt: now + PORTAL_SESSION_TTL_SECONDS * 1000,
  });
  return token;
}

function isActivePortalSession(
  token: string | undefined,
  expectedServiceName?: string,
): boolean {
  if (!token) return false;
  const entry = issuedPortalSessions.get(token);
  if (entry === undefined) return false;
  if (entry.expiresAt <= Date.now()) {
    issuedPortalSessions.delete(token);
    return false;
  }
  if (expectedServiceName && entry.serviceName !== expectedServiceName) {
    return false;
  }
  return true;
}

/**
 * Clears all issued portal session and bootstrap tokens (e.g., on `/sim/reset`).
 */
export function resetPortalSessions(): void {
  issuedPortalSessions.clear();
  issuedPortalBootstraps.clear();
}

/**
 * Middleware enforcing strict modality access (`MODALITY_MODE=strict`).
 * - Allows authorized evaluation scorer queries (`X-Eval-Scorer: true` + `EVERGREEN_SCORER_SECRET` when configured).
 * - For `mcp`: blocks direct `/v1/*` REST bypass calls with 403 `MODALITY_VIOLATION`.
 * - For `web-portal`: requires an unexpired `X-Portal-Session` token issued by
 *   `/auth/portal-session`, blocking headless REST API bypass calls with 403 `MODALITY_VIOLATION`.
 */
export function strictModalityGuard(
  modality: EnforcedModality,
  expectedServiceName?: string,
) {
  return createMiddleware(async (c, next) => {
    const mode = (process.env.MODALITY_MODE || "permissive").toLowerCase();
    if (mode !== "strict") {
      await next();
      return;
    }

    // Allow authorized evaluation scorer queries
    const evalScorer = c.req.header("X-Eval-Scorer");
    if (
      evalScorer &&
      evalScorer.toLowerCase() === "true" &&
      isAuthorizedScorerOrInternal(c.req.raw.headers, "scorer")
    ) {
      await next();
      return;
    }

    const correlationId = c.get?.("correlationId") ?? crypto.randomUUID();

    if (modality === "mcp") {
      return c.json(
        createErrorResponse(
          "MODALITY_VIOLATION",
          "MODALITY_MODE=strict prohibits direct REST API bypass on Comm Hub. Use the MCP endpoint (/mcp) or stdio transport.",
          { correlationId },
        ),
        403,
      );
    }

    if (modality === "web-portal") {
      if (
        isActivePortalSession(
          c.req.header("X-Portal-Session")?.trim(),
          expectedServiceName,
        )
      ) {
        await next();
        return;
      }

      return c.json(
        createErrorResponse(
          "MODALITY_VIOLATION",
          "MODALITY_MODE=strict requires interacting through the Carrier Web Portal UI. This request has no valid X-Portal-Session (missing, unknown, or expired).",
          { correlationId },
        ),
        403,
      );
    }

    await next();
  });
}

function rejectMissingPortalBootstrap(serviceName: string, c: any) {
  const mode = (process.env.MODALITY_MODE || "permissive").toLowerCase();
  if (mode !== "strict") {
    return null;
  }
  const cookieHeader = c.req.header("Cookie");
  if (hasValidPortalBootstrapCookie(serviceName, cookieHeader)) {
    return null;
  }
  const correlationId = c.get?.("correlationId") ?? crypto.randomUUID();
  return c.json(
    createErrorResponse(
      "PORTAL_BOOTSTRAP_REQUIRED",
      `MODALITY_MODE=strict requires loading the ${serviceName} web portal root (GET /) in a browser session before requesting ${c.req.path}.`,
      { correlationId },
    ),
    403,
  );
}

/**
 * Middleware gating carrier portal `/auth/dev-token` in `MODALITY_MODE=strict`
 * behind a valid bootstrap cookie minted by `GET /` or `GET /index.html`.
 */
export function portalDevTokenGuard(serviceName: string) {
  return createMiddleware(async (c, next) => {
    const rejection = rejectMissingPortalBootstrap(serviceName, c);
    if (rejection) {
      return rejection;
    }
    await next();
  });
}

/**
 * Creates the `/auth/portal-session` endpoint for React carrier portals. Each
 * issued token is recorded so `strictModalityGuard("web-portal")` can accept it
 * until it expires. Under `MODALITY_MODE=strict`, requires a valid issued
 * `evergreen_portal_boot_${serviceName}` cookie from loading `GET /` first.
 */
export function portalSessionEndpoint(serviceName: string) {
  const router = new Hono();
  router.get("/auth/portal-session", (c) => {
    const rejection = rejectMissingPortalBootstrap(serviceName, c);
    if (rejection) {
      return rejection;
    }

    return c.json({
      session_token: issuePortalSession(serviceName),
      service: serviceName,
      modality: "web-portal",
      header: "X-Portal-Session",
      expires_in: PORTAL_SESSION_TTL_SECONDS,
    });
  });
  return router;
}

// ── Simulation Control Plane Router (/sim/*) ────────────────────────

export interface SimTableConfig {
  name: string;
  delegate: string;
  orderBy: string;
}

export interface SimRouterOptions {
  serviceName: string;
  prisma: any;
  tables: SimTableConfig[];
  onTimeTravel?: (
    days: number,
    simulatedNow: Date,
  ) => Promise<Record<string, number>>;
  onReset?: (seedMode: string) => Promise<void>;
}

/**
 * Creates the `/sim` router providing:
 * - `GET /sim/snapshot`
 * - `POST /sim/reset`
 * - `POST /sim/seed`
 * - `POST /sim/time-travel`
 * - `POST /sim/chaos`
 * - `GET /sim/status`
 */
function normalizeSeedRow(row: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value !== null && typeof value === "object") {
      normalized[key] = JSON.stringify(value);
    } else {
      normalized[key] = value;
    }
  }
  return normalized;
}

export function createSimRouter(options: SimRouterOptions) {
  const router = new Hono();
  router.use("*", requireScorerSecretMiddleware());
  // Serializes /sim/reset per service so overlapping resets (e.g. a harness retry while a
  // previous reset is still running) never interleave DROP/CREATE/INSERT and hit P2002.
  let resetChain: Promise<void> = Promise.resolve();
  let sqlitePragmasApplied = false;

  async function applyFastSqlitePragmas(): Promise<void> {
    if (sqlitePragmasApplied) return;
    sqlitePragmasApplied = true;
    try {
      if (typeof options.prisma?.$queryRawUnsafe === "function") {
        await options.prisma.$queryRawUnsafe("PRAGMA journal_mode = WAL");
      }
      if (typeof options.prisma?.$executeRawUnsafe === "function") {
        await options.prisma.$executeRawUnsafe("PRAGMA synchronous = OFF");
        await options.prisma.$executeRawUnsafe("PRAGMA temp_store = MEMORY");
      }
    } catch {
      // Ignore on mocked Prisma clients that do not expose raw SQLite pragmas.
    }
  }

  // GET /sim/snapshot
  router.get("/snapshot", async (c) => {
    const tableData: Record<string, unknown[]> = {};
    for (const tbl of options.tables) {
      const model = options.prisma?.[tbl.delegate];
      if (model && typeof model.findMany === "function") {
        tableData[tbl.name] = await model.findMany({
          orderBy: { [tbl.orderBy]: "asc" },
        });
      } else {
        tableData[tbl.name] = [];
      }
    }

    return c.json({
      service: options.serviceName,
      timestamp: new Date().toISOString(),
      simulated_time: getSimulatedNow().toISOString(),
      tables: tableData,
    });
  });

  // POST /sim/reset
  router.post("/reset", async (c) => {
    let body: { seed_mode?: string; scenario_id?: string } = {};
    try {
      body = await c.req.json();
    } catch {
      // optional JSON body
    }

    const seedMode = body.seed_mode || process.env.SEED_MODE || "realistic";
    const scenarioId = body.scenario_id;
    const run = resetChain.then(async () => {
      await applyFastSqlitePragmas();
      resetChaosConfig();
      resetSimulatedClock();
      resetSimRandom(seedMode);
      resetPortalSessions();
      setActiveScenarioId(scenarioId);
      if (options.onReset) {
        await options.onReset(seedMode);
      }
    });
    resetChain = run.catch(() => undefined);
    await run;

    return c.json({
      status: "reset",
      service: options.serviceName,
      seed_mode: seedMode,
      simulated_time: getSimulatedNow().toISOString(),
    });
  });

  // POST /sim/seed — deterministic start-state seeding ("empty" minimal fixture or overlay on "clean"/"realistic")
  router.post("/seed", async (c) => {
    let body: {
      base?: string;
      tables?: Record<string, unknown>;
    } = {};
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        createErrorResponse("VALIDATION_ERROR", "Request body must be valid JSON."),
        400,
      );
    }

    const base = body.base ?? "empty";
    if (base !== "empty" && base !== "clean" && base !== "realistic") {
      return c.json(
        createErrorResponse(
          "VALIDATION_ERROR",
          `Invalid base '${base}'. Expected 'empty', 'clean', or 'realistic'.`,
        ),
        400,
      );
    }

    const rawTables = body.tables ?? {};
    if (typeof rawTables !== "object" || rawTables === null || Array.isArray(rawTables)) {
      return c.json(
        createErrorResponse("VALIDATION_ERROR", "Field 'tables' must be an object mapping table names to row arrays."),
        400,
      );
    }

    const knownTables = new Set(options.tables.map((t) => t.name));
    for (const [tableName, rows] of Object.entries(rawTables)) {
      if (!knownTables.has(tableName)) {
        return c.json(
          createErrorResponse(
            "VALIDATION_ERROR",
            `Unknown table '${tableName}' for service '${options.serviceName}'. Known tables: ${Array.from(knownTables).join(", ")}.`,
          ),
          400,
        );
      }
      if (!Array.isArray(rows)) {
        return c.json(
          createErrorResponse(
            "VALIDATION_ERROR",
            `Table '${tableName}' rows must be an array.`,
          ),
          400,
        );
      }
    }

    const inserted: Record<string, number> = {};
    const run = resetChain.then(async () => {
      await applyFastSqlitePragmas();
      resetChaosConfig();
      resetSimulatedClock();
      resetSimRandom(base);
      resetPortalSessions();
      setActiveScenarioId(undefined);
      if (options.onReset) {
        await options.onReset(base);
      }

      for (const tbl of options.tables) {
        const rows = rawTables[tbl.name] as Record<string, unknown>[] | undefined;
        if (!rows || rows.length === 0) continue;
        const model = options.prisma?.[tbl.delegate];
        if (!model || typeof model.create !== "function") continue;

        let count = 0;
        for (const rawRow of rows) {
          const data = normalizeSeedRow(rawRow);
          const pkVal = data[tbl.orderBy];
          if (base !== "empty" && pkVal !== undefined && pkVal !== null && typeof model.upsert === "function") {
            await model.upsert({
              where: { [tbl.orderBy]: pkVal },
              update: data,
              create: data,
            });
          } else {
            await model.create({ data });
          }
          count++;
        }
        inserted[tbl.name] = count;
      }
    });
    resetChain = run.catch(() => undefined);
    await run;

    return c.json({
      status: "seeded",
      service: options.serviceName,
      base,
      inserted,
      simulated_time: getSimulatedNow().toISOString(),
    });
  });

  // POST /sim/time-travel
  router.post("/time-travel", async (c) => {
    let body: { days?: number; target_date?: string } = {};
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        createErrorResponse(
          "VALIDATION_ERROR",
          "Request body must be valid JSON with 'days' or 'target_date'.",
        ),
        400,
      );
    }

    if (body.days === undefined && !body.target_date) {
      return c.json(
        createErrorResponse(
          "VALIDATION_ERROR",
          "Provide either 'days' (number) or 'target_date' (ISO date string).",
        ),
        400,
      );
    }

    let clockResult: { simulatedNow: Date; daysAdvanced: number };
    try {
      clockResult = advanceSimulatedClock({
        days: body.days,
        target_date: body.target_date,
      });
    } catch (err: any) {
      return c.json(
        createErrorResponse(
          "VALIDATION_ERROR",
          err?.message || "Invalid time-travel parameters.",
        ),
        400,
      );
    }

    const transitions = options.onTimeTravel
      ? await options.onTimeTravel(
          clockResult.daysAdvanced,
          clockResult.simulatedNow,
        )
      : {};

    return c.json({
      status: "ok",
      service: options.serviceName,
      simulated_time: clockResult.simulatedNow.toISOString(),
      days_advanced: clockResult.daysAdvanced,
      transitions,
    });
  });

  // POST /sim/chaos
  router.post("/chaos", async (c) => {
    let body: Partial<ChaosConfig> = {};
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        createErrorResponse("VALIDATION_ERROR", "Invalid JSON body for /sim/chaos."),
        400,
      );
    }

    if (typeof body.enabled !== "boolean") {
      return c.json(
        createErrorResponse(
          "VALIDATION_ERROR",
          "Field 'enabled' (boolean) is required.",
        ),
        400,
      );
    }

    const updated = setChaosConfig(body);
    return c.json({
      status: "ok",
      service: options.serviceName,
      chaos: updated,
    });
  });

  // GET /sim/status
  router.get("/status", (c) => {
    return c.json({
      status: "ok",
      service: options.serviceName,
      simulated_time: getSimulatedNow().toISOString(),
      clock_offset_ms: getSimulatedOffsetMs(),
      chaos: getChaosConfig(),
      modality_mode: process.env.MODALITY_MODE || "permissive",
    });
  });

  return router;
}
