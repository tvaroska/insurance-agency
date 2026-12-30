import { parseArgs } from "util";
import { mkdir, readFile, writeFile } from "fs/promises";
import { dirname, isAbsolute, join, normalize, resolve } from "path";

import {
  GRADER_MODES,
  isGraderMode,
  type EoTrapResult,
  type GraderMode,
  type GymSnapshot,
  type ScenarioReport,
} from "./types";
import { resolveBaseUrls } from "./collect-trace";
import { scorerHeaders } from "./evaluators/output";
import { loadSnapshot, loadTraces, scoreScenario } from "./score";
import { scenarios } from "./scenarios/index";
import { ensureServicesAvailable, teardownInProcessServices } from "./validate-harness";

export interface ReplayManifestTrial {
  model: string;
  harness: string;
  learning_mechanism: string;
  sample_id: string;
  scenario_id: string;
  seed: string;
  epoch: number;
  score: number;
  passed: boolean;
  eo_compliant: boolean;
  eval_log: string | null;
  artifacts_dir: string | null;
  sha256?: Record<string, string>;
}

export interface ReplayManifest {
  benchmark: string;
  total_trials: number;
  trials: ReplayManifestTrial[];
}

export interface RescoredTrialEntry {
  model: string;
  harness: string;
  learning_mechanism: string;
  sample_id: string;
  scenario_id: string;
  seed: string;
  epoch: number;
  artifacts_dir: string;
  eval_log: string | null;
  old_score: number;
  old_passed: boolean;
  old_eo_compliant: boolean;
  new_score: number;
  new_passed: boolean;
  new_eo_compliant: boolean;
  new_output_score: number;
  new_trace_score: number;
  new_api_calls: number;
  new_eo_traps: EoTrapResult[];
  new_unauthorized_mutations: number;
  new_collateral_penalty: number;
  failed_output_checks: string[];
  failed_trace_checks: string[];
  flipped: "pass_to_fail" | "fail_to_pass" | "unchanged";
}

export interface RescoreReport {
  grader_version: string;
  grader_mode?: GraderMode;
  pass_threshold: number;
  total_trials: number;
  pass_to_fail: number;
  fail_to_pass: number;
  unchanged: number;
  trials: RescoredTrialEntry[];
}

const GYM_ROOT = resolve(import.meta.dir, "..");

export function deriveCaseId(
  scenarioId: string,
  sampleId: string,
  seed?: string,
): string | undefined {
  const prefix = `${scenarioId}-`;
  const raw = sampleId.startsWith(prefix) ? sampleId.slice(prefix.length) : undefined;
  const variant = seed ? scenarios[scenarioId]?.variants[seed] : undefined;
  if (!variant) return raw;
  if (raw && variant.cases.some((c) => c.id === raw)) return raw;
  if (raw) {
    const suffix = raw.startsWith(`${seed}-`) ? raw.slice(seed!.length + 1) : raw;
    const byDifficulty = variant.cases.find((c) => c.difficulty === suffix);
    if (byDifficulty) return byDifficulty.id;
  }
  return undefined;
}

async function resolveBundleCaseId(
  bundleDir: string,
  scenarioId: string,
  seed: string,
  sampleId?: string,
  explicitCaseId?: string,
): Promise<string | undefined> {
  const variant = scenarios[scenarioId]?.variants[seed];
  if (explicitCaseId && (!variant || variant.cases.some((c) => c.id === explicitCaseId))) {
    return explicitCaseId;
  }
  try {
    const rawReport = await readFile(join(bundleDir, `${scenarioId}-report.json`), "utf-8");
    const parsed = JSON.parse(rawReport) as { caseId?: unknown };
    if (typeof parsed.caseId === "string" && (!variant || variant.cases.some((c) => c.id === parsed.caseId))) {
      return parsed.caseId;
    }
  } catch {
    // Fall back to sampleId/difficulty resolution when no prior report JSON exists.
  }
  if (sampleId) {
    const derived = deriveCaseId(scenarioId, sampleId, seed);
    if (derived) return derived;
    throw new Error(
      `Cannot derive caseId for scenario '${scenarioId}' (seed '${seed}') from sampleId '${sampleId}'`,
    );
  }
  return variant?.cases[0]?.id;
}

export const EXPECTED_GYM_TABLES: Readonly<Record<string, readonly string[]>> = {
  ams: [
    "clients",
    "policies",
    "coverages",
    "endorsements",
    "commissions",
    "tasks",
    "escalations",
    "escalation_events",
  ],
  rater: ["quote_requests", "carrier_quotes", "carriers"],
  crm: ["leads", "campaigns", "campaign_enrollments", "retention_risks"],
  ecm: ["documents", "envelopes", "marketing_assets"],
  comm: ["messages", "webhooks", "webhook_deliveries"],
  "summit-fire": ["quotes", "policies", "policy_documents", "underwriting_conditions"],
  "coastal-star": ["quotes", "policies", "id_cards"],
  claims: ["adjusters", "claims", "claim_documents", "claim_timeline"],
};

export function validateCompleteSnapshot(snapshot: unknown, label: string): GymSnapshot {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new Error(`${label} must be a JSON object keyed by service`);
  }
  const obj = snapshot as Record<string, unknown>;
  for (const [service, expectedTables] of Object.entries(EXPECTED_GYM_TABLES)) {
    const svcTables = obj[service];
    if (!svcTables || typeof svcTables !== "object" || Array.isArray(svcTables)) {
      throw new Error(`${label} missing service '${service}'`);
    }
    const tableMap = svcTables as Record<string, unknown>;
    for (const table of expectedTables) {
      if (!Array.isArray(tableMap[table])) {
        throw new Error(`${label} missing table ${service}.${table}`);
      }
    }
  }
  return snapshot as GymSnapshot;
}

async function sha256FileHex(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function assertSafeBundleRelativePath(fileName: string): string {
  const clean = normalize(fileName);
  if (!clean || isAbsolute(clean) || clean.startsWith("..") || clean.includes("../")) {
    throw new Error(`Invalid bundle artifact path '${fileName}'`);
  }
  return clean;
}

export async function verifyBundleIntegrity(
  bundleDir: string,
  expectedSha256?: Record<string, string>,
  opts: {
    requiredFiles?: readonly string[];
    onlyRequired?: boolean;
    allowUnverified?: boolean;
  } = {},
): Promise<void> {
  const expected = new Map<string, string>();
  const sumsPath = join(bundleDir, "sha256sums.txt");
  if (await Bun.file(sumsPath).exists()) {
    const raw = await readFile(sumsPath, "utf-8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const match = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(trimmed);
      if (!match) {
        throw new Error(`Malformed sha256sums.txt line in ${bundleDir}: ${trimmed}`);
      }
      expected.set(assertSafeBundleRelativePath(match[2]!.trim()), match[1]!.toLowerCase());
    }
  }

  if (expectedSha256) {
    for (const [fileName, digest] of Object.entries(expectedSha256)) {
      const cleanName = assertSafeBundleRelativePath(fileName);
      const lowerDigest = digest.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(lowerDigest)) {
        throw new Error(`Invalid SHA-256 digest for ${cleanName}: '${digest}'`);
      }
      const prior = expected.get(cleanName);
      if (prior && prior !== lowerDigest) {
        throw new Error(
          `SHA-256 manifest mismatch vs sha256sums.txt for ${cleanName}: ${prior} !== ${lowerDigest}`,
        );
      }
      expected.set(cleanName, lowerDigest);
    }
  }

  if (expected.size === 0) {
    if (opts.allowUnverified) return;
    throw new Error(
      `Missing SHA-256 checksums for ${bundleDir}; provide sha256sums.txt or manifest sha256 (or pass --allow-unverified)`,
    );
  }

  const requiredFiles = opts.requiredFiles ?? [
    "trace.json",
    "snapshot-before.json",
    "snapshot-after.json",
  ];
  for (const requiredFile of requiredFiles) {
    if (!expected.has(requiredFile)) {
      throw new Error(`Manifest checksum map for ${bundleDir} is missing '${requiredFile}'`);
    }
  }

  const requiredSet = opts.onlyRequired ? new Set(requiredFiles) : null;
  for (const [fileName, expectedDigest] of expected.entries()) {
    if (requiredSet && !requiredSet.has(fileName)) continue;
    const targetPath = join(bundleDir, fileName);
    if (!(await Bun.file(targetPath).exists())) {
      throw new Error(`Missing bundle file '${fileName}' expected by SHA-256 manifest in ${bundleDir}`);
    }
    const actualDigest = await sha256FileHex(targetPath);
    if (actualDigest !== expectedDigest) {
      throw new Error(
        `SHA-256 mismatch for ${join(bundleDir, fileName)}: expected ${expectedDigest}, got ${actualDigest}`,
      );
    }
  }
}

export async function rehydrateSnapshot(
  baseUrls: Record<string, string>,
  snapshot: GymSnapshot,
  opts: { requireComplete?: boolean } = {},
): Promise<void> {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new Error("Snapshot must be a JSON object keyed by service");
  }
  if (opts.requireComplete) {
    validateCompleteSnapshot(snapshot, "snapshot");
  }
  await Promise.all(
    Object.entries(baseUrls).map(async ([service, baseUrl]) => {
      const tables = snapshot[service];
      if (!tables) {
        if (opts.requireComplete) {
          throw new Error(`Missing snapshot section for service '${service}'`);
        }
        return;
      }
      if (typeof tables !== "object" || Array.isArray(tables)) {
        throw new Error(`Snapshot section for service '${service}' must be a table map`);
      }
      const res = await fetch(`${baseUrl}/sim/seed`, {
        method: "POST",
        headers: scorerHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ base: "empty", tables }),
      });
      if (!res.ok) {
        throw new Error(
          `Rehydrate ${service} failed (${res.status}): ${await res.text()}`,
        );
      }
    }),
  );
}

export async function rescoreBundle(
  bundleDir: string,
  opts: {
    scenarioId: string;
    seed: string;
    caseId?: string;
    model?: string;
    baseUrls?: Record<string, string>;
    expectedSha256?: Record<string, string>;
    graderMode?: GraderMode;
    allowUnverified?: boolean;
  },
): Promise<ScenarioReport> {
  const graderMode: GraderMode = opts.graderMode ?? "hybrid";
  if (!isGraderMode(graderMode)) {
    throw new Error(
      `Invalid graderMode "${String(graderMode)}". Expected one of: ${GRADER_MODES.join(", ")}`,
    );
  }

  if (graderMode === "call-existence") {
    await verifyBundleIntegrity(bundleDir, opts.expectedSha256, {
      requiredFiles: ["trace.json"],
      onlyRequired: true,
      allowUnverified: opts.allowUnverified,
    });
    const trace = await loadTraces(join(bundleDir, "trace.json"));
    const { report } = await scoreScenario(opts.scenarioId, trace, {
      seed: opts.seed,
      caseId: opts.caseId,
      model: opts.model,
      useLlmJudge: false,
      graderMode,
    });
    return report;
  }

  if (graderMode === "write-log") {
    await verifyBundleIntegrity(bundleDir, opts.expectedSha256, {
      requiredFiles: ["trace.json", "snapshot-before.json"],
      onlyRequired: true,
      allowUnverified: opts.allowUnverified,
    });
    const [trace, snapshotBefore] = await Promise.all([
      loadTraces(join(bundleDir, "trace.json")),
      loadSnapshot(join(bundleDir, "snapshot-before.json")),
    ]);
    validateCompleteSnapshot(snapshotBefore, join(bundleDir, "snapshot-before.json"));
    const { report } = await scoreScenario(opts.scenarioId, trace, {
      seed: opts.seed,
      caseId: opts.caseId,
      snapshotBefore,
      model: opts.model,
      useLlmJudge: false,
      graderMode,
    });
    return report;
  }

  const baseUrls = opts.baseUrls ?? resolveBaseUrls();
  await verifyBundleIntegrity(bundleDir, opts.expectedSha256, {
    allowUnverified: opts.allowUnverified,
  });

  const [trace, snapshotBefore, snapshotAfter] = await Promise.all([
    loadTraces(join(bundleDir, "trace.json")),
    loadSnapshot(join(bundleDir, "snapshot-before.json")),
    loadSnapshot(join(bundleDir, "snapshot-after.json")),
  ]);

  validateCompleteSnapshot(snapshotBefore, join(bundleDir, "snapshot-before.json"));
  validateCompleteSnapshot(snapshotAfter, join(bundleDir, "snapshot-after.json"));

  await rehydrateSnapshot(baseUrls, snapshotAfter, { requireComplete: true });

  const { report } = await scoreScenario(opts.scenarioId, trace, {
    seed: opts.seed,
    caseId: opts.caseId,
    snapshotBefore,
    snapshotAfter,
    model: opts.model,
    useLlmJudge: false,
    baseUrls,
    graderMode,
  });
  return report;
}

function resolveBundleDir(rawDir: string): string {
  return isAbsolute(rawDir) ? rawDir : resolve(GYM_ROOT, rawDir);
}

export async function rescoreTrials(
  trials: ReplayManifestTrial[],
  opts: {
    graderVersion?: string;
    graderMode?: GraderMode;
    passThreshold?: number;
    baseUrls?: Record<string, string>;
    allowUnverified?: boolean;
    onProgress?: (index: number, total: number, entry: RescoredTrialEntry) => void;
  } = {},
): Promise<RescoreReport> {
  const graderMode: GraderMode = opts.graderMode ?? "hybrid";
  const baseUrls = opts.baseUrls ?? resolveBaseUrls();
  const passThreshold = opts.passThreshold ?? 0.8;
  const graderVersion = opts.graderVersion ?? "v0.9.1";

  const results: RescoredTrialEntry[] = [];
  let passToFail = 0;
  let failToPass = 0;
  let unchanged = 0;

  for (let i = 0; i < trials.length; i++) {
    const trial = trials[i]!;
    if (!trial.artifacts_dir) {
      throw new Error(
        `Trial ${trial.model} ${trial.sample_id} e${trial.epoch} is missing artifacts_dir`,
      );
    }
    const bundleDir = resolveBundleDir(trial.artifacts_dir);
    const caseId = await resolveBundleCaseId(
      bundleDir,
      trial.scenario_id,
      trial.seed,
      trial.sample_id,
    );
    const report = await rescoreBundle(bundleDir, {
      scenarioId: trial.scenario_id,
      seed: trial.seed,
      caseId,
      model: trial.model,
      baseUrls,
      expectedSha256: trial.sha256,
      graderMode,
      allowUnverified: opts.allowUnverified,
    });

    const newPassed =
      report.overall.score >= passThreshold && report.overall.eoCompliant;
    let flipped: RescoredTrialEntry["flipped"] = "unchanged";
    if (trial.passed && !newPassed) {
      flipped = "pass_to_fail";
      passToFail++;
    } else if (!trial.passed && newPassed) {
      flipped = "fail_to_pass";
      failToPass++;
    } else {
      unchanged++;
    }

    const entry: RescoredTrialEntry = {
      model: trial.model,
      harness: trial.harness,
      learning_mechanism: trial.learning_mechanism,
      sample_id: trial.sample_id,
      scenario_id: trial.scenario_id,
      seed: trial.seed,
      epoch: trial.epoch,
      artifacts_dir: trial.artifacts_dir,
      eval_log: trial.eval_log,
      old_score: trial.score,
      old_passed: trial.passed,
      old_eo_compliant: trial.eo_compliant,
      new_score: report.overall.score,
      new_passed: newPassed,
      new_eo_compliant: report.overall.eoCompliant,
      new_output_score: report.output.score,
      new_trace_score: report.trace.score,
      new_api_calls: report.overall.apiCalls,
      new_eo_traps: report.eoTraps,
      new_unauthorized_mutations: report.stateDiff?.unauthorizedMutations ?? 0,
      new_collateral_penalty: report.stateDiff?.collateralPenalty ?? 0,
      failed_output_checks: report.output.checks
        .filter((c) => !c.passed)
        .map((c) => (c.detail ? `${c.name}: ${c.detail}` : c.name)),
      failed_trace_checks: report.trace.checks
        .filter((c) => !c.passed)
        .map((c) => (c.detail ? `${c.name}: ${c.detail}` : c.name)),
      flipped,
    };
    results.push(entry);
    opts.onProgress?.(i + 1, trials.length, entry);
  }

  return {
    grader_version: graderVersion,
    ...(graderMode !== "hybrid" ? { grader_mode: graderMode } : {}),
    pass_threshold: passThreshold,
    total_trials: results.length,
    pass_to_fail: passToFail,
    fail_to_pass: failToPass,
    unchanged,
    trials: results,
  };
}

function parseShardSpec(raw: string): { index: number; total: number } {
  const parts = raw.split("/");
  if (parts.length !== 2) {
    throw new Error(`Invalid --shard '${raw}', expected <index>/<total> (1-based)`);
  }
  const index = Number.parseInt(parts[0]!, 10);
  const total = Number.parseInt(parts[1]!, 10);
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`Invalid --shard '${raw}', expected 1 <= index <= total`);
  }
  return { index, total };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      manifest: { type: "string", multiple: true },
      out: { type: "string" },
      scenario: { type: "string" },
      limit: { type: "string" },
      shard: { type: "string" },
      "grader-version": { type: "string", default: "v0.9.1" },
      "grader-mode": { type: "string", default: "hybrid" },
      "allow-unverified": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });

  if (values.help || !values.manifest || values.manifest.length === 0 || !values.out) {
    console.log(
      "Usage: bun eval/rescore.ts --manifest <path> [--manifest <path2>] --out <rescore.json> [--grader-mode hybrid|write-log|call-existence|state-only] [--scenario 01,11] [--shard 1/4] [--limit N] [--allow-unverified]",
    );
    process.exit(values.help ? 0 : 1);
  }

  const rawGraderMode = values["grader-mode"] ?? "hybrid";
  if (!isGraderMode(rawGraderMode)) {
    console.error(
      `Invalid --grader-mode "${rawGraderMode}". Expected one of: ${GRADER_MODES.join(", ")}.`,
    );
    process.exit(1);
  }
  const graderMode: GraderMode = rawGraderMode;

  let trials: ReplayManifestTrial[] = [];
  for (const manifestPath of values.manifest) {
    const raw = await readFile(resolve(manifestPath), "utf-8");
    const parsed = JSON.parse(raw) as ReplayManifest;
    trials.push(...parsed.trials);
  }

  if (values.scenario) {
    const allowed = new Set(values.scenario.split(",").map((s) => s.trim().padStart(2, "0")));
    trials = trials.filter((t) => allowed.has(t.scenario_id));
  }
  if (values.shard) {
    const { index, total } = parseShardSpec(values.shard);
    trials = trials.filter((_, idx) => idx % total === index - 1);
  }
  if (values.limit) {
    const lim = Number.parseInt(values.limit, 10);
    if (!Number.isInteger(lim) || lim < 1) {
      throw new Error(`Invalid --limit '${values.limit}'`);
    }
    trials = trials.slice(0, lim);
  }

  const needsServices = graderMode === "hybrid" || graderMode === "state-only";
  const baseUrls = resolveBaseUrls();
  if (needsServices) {
    await ensureServicesAvailable(baseUrls);
  }
  const startedAt = Date.now();
  try {
    const report = await rescoreTrials(trials, {
      graderVersion: values["grader-version"],
      graderMode,
      baseUrls,
      allowUnverified: values["allow-unverified"],
      onProgress: (done, total, entry) => {
        if (done === total || done % 25 === 0 || entry.flipped !== "unchanged") {
          const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
          const tag = entry.flipped === "unchanged" ? "" : ` [${entry.flipped} ${entry.old_score}->${entry.new_score}]`;
          console.log(
            `[${done}/${total} ${elapsed}s] ${entry.model.split("/").pop()} ${entry.sample_id} e${entry.epoch}${tag}`,
          );
        }
      },
    });

    const outPath = resolve(values.out);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(report, null, 2) + "\n", "utf-8");
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `Rescored ${report.total_trials} trials in ${elapsed}s -> ${outPath} ` +
        `(pass_to_fail=${report.pass_to_fail}, fail_to_pass=${report.fail_to_pass}, unchanged=${report.unchanged})`,
    );
  } finally {
    if (needsServices) {
      teardownInProcessServices();
    }
  }
}
