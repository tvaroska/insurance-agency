import { parseArgs } from "util";
import { readdir, readFile, mkdir, writeFile } from "fs/promises";
import { dirname, join, resolve } from "path";
import { randomUUID } from "crypto";

import {
  GRADER_MODES,
  isGraderMode,
  type OtlpTrace,
  type EoTrapResult,
  type GraderMode,
  type GymSnapshot,
  type OutputCheck,
  type OutputScore,
  type StateDiffSummary,
  type RubricEvaluationSummary,
  type ScenarioReport,
  type ToolMapping,
  type WriteLogDiagnostics,
} from "./types";
import { parseTrace, evaluateTrace } from "./evaluators/trace";
import { evaluateOutput } from "./evaluators/output";
import {
  evaluateOutputFromSnapshot,
  mergeCollateralFindings,
  reduceWriteLog,
} from "./evaluators/write-log";
import {
  evaluateRubrics,
  DEFAULT_JUDGE_MODEL,
  type JudgeInferenceFn,
} from "./evaluators/rubric";
import {
  fetchGymSnapshot,
  diffSnapshots,
  evaluateCollateralDamage,
  summarizeStateDiff,
} from "./evaluators/state-diff";
import {
  collectApprovedPremiumEscalations,
  evaluateStoredViolationRules,
} from "./evaluators/trap-violations";
import { extractEconomicsMetrics } from "./evaluators/economics";
import { loadToolMapping } from "./tool-mapping";
import {
  generateReport,
  formatMarkdown,
  formatExecutiveScorecardHtml,
} from "./report";
import { scenarios } from "./scenarios/index";

// ── Load traces & snapshots ─────────────────────────────────────────

export async function loadTraces(tracePath: string): Promise<OtlpTrace> {
  const stat = await Bun.file(tracePath).exists();

  if (stat) {
    const content = await readFile(tracePath, "utf-8");
    const trimmed = content.trim();

    // Try parsing as a single JSON object first (standard or pretty-printed)
    try {
      return JSON.parse(trimmed) as OtlpTrace;
    } catch {
      // Fall through to JSONL parsing
    }

    // JSONL: one JSON object per line
    const merged: OtlpTrace = { resourceSpans: [] };
    for (const line of trimmed.split("\n")) {
      if (!line.trim()) continue;
      const obj = JSON.parse(line) as OtlpTrace;
      merged.resourceSpans.push(...obj.resourceSpans);
    }
    return merged;
  }

  // Try as directory
  const files = await readdir(tracePath);
  const jsonFiles = files.filter((f) => f.endsWith(".json"));
  if (jsonFiles.length === 0) {
    console.error(`No .json files found in ${tracePath}`);
    process.exit(1);
  }

  const merged: OtlpTrace = { resourceSpans: [] };
  for (const file of jsonFiles.sort()) {
    const content = await readFile(join(tracePath, file), "utf-8");
    const obj = JSON.parse(content.trim()) as OtlpTrace;
    merged.resourceSpans.push(...obj.resourceSpans);
  }
  return merged;
}

let cachedToolMapping: { dir: string; mapping: ToolMapping } | undefined;

function getCachedToolMapping(specsDir: string): ToolMapping {
  if (!cachedToolMapping || cachedToolMapping.dir !== specsDir) {
    cachedToolMapping = { dir: specsDir, mapping: loadToolMapping(specsDir) };
  }
  return cachedToolMapping.mapping;
}

export async function loadSnapshot(snapshotPath: string): Promise<GymSnapshot> {
  const content = await readFile(snapshotPath, "utf-8");
  return JSON.parse(content.trim()) as GymSnapshot;
}

// ── Score one scenario ──────────────────────────────────────────────

export interface ScoreScenarioOptions {
  seed?: string;
  caseId?: string;
  snapshotBefore?: GymSnapshot;
  snapshotAfter?: GymSnapshot;
  model?: string;
  judgeModel?: string;
  useLlmJudge?: boolean;
  judgeFn?: JudgeInferenceFn;
  /** Service base URLs for output and rubric checks (default: defaultBaseUrls()). */
  baseUrls?: Record<string, string>;
  /** Custom fetch implementation for live output/rubric checks. */
  fetchImpl?: typeof fetch;
  /** Oracle mode (default: "hybrid"). "write-log" and "call-existence" perform zero HTTP calls. */
  graderMode?: GraderMode;
}

export async function scoreScenario(
  scenarioId: string,
  trace: OtlpTrace,
  opts: ScoreScenarioOptions = {},
) {
  const seed = opts.seed ?? "realistic";
  const def = scenarios[scenarioId];
  if (!def) {
    console.error(
      `Unknown scenario: ${scenarioId}. Available: ${Object.keys(scenarios).join(", ")}`,
    );
    process.exit(1);
  }

  const variant = def.variants[seed];
  if (!variant) {
    console.error(
      `Unknown variant "${seed}" for scenario ${scenarioId}. Available: ${Object.keys(def.variants).join(", ")}`,
    );
    process.exit(1);
  }
  const testCase = opts.caseId
    ? variant.cases.find((c) => c.id === opts.caseId)
    : variant.cases[0];

  if (!testCase) {
    console.error(
      `Case "${opts.caseId}" not found. Available: ${variant.cases.map((c) => c.id).join(", ")}`,
    );
    process.exit(1);
  }

  const graderMode: GraderMode = opts.graderMode ?? "hybrid";
  if (!isGraderMode(graderMode)) {
    throw new Error(
      `Invalid graderMode "${String(graderMode)}". Expected one of: ${GRADER_MODES.join(", ")}`,
    );
  }
  if (graderMode === "write-log" && !opts.snapshotBefore) {
    throw new Error('graderMode "write-log" requires snapshotBefore.');
  }

  // Parse traces
  const specsDir = resolve(import.meta.dir, "../specs");
  const toolMapping = getCachedToolMapping(specsDir);
  const apiCalls = parseTrace(trace, toolMapping);

  // Evaluate trace
  const traceScores = evaluateTrace(variant.traceChecks, apiCalls);

  const isWriteLog = graderMode === "write-log";
  const isCallExistence = graderMode === "call-existence";
  const isStateOnly = graderMode === "state-only";
  const isOfflineTraceMode = isWriteLog || isCallExistence;

  const writeLogReduction = isWriteLog
    ? reduceWriteLog(trace, opts.snapshotBefore!)
    : undefined;
  const writeLog: WriteLogDiagnostics | undefined = writeLogReduction?.diagnostics;

  const effectiveBefore = isCallExistence ? undefined : opts.snapshotBefore;
  const effectiveAfter = isWriteLog
    ? writeLogReduction!.snapshotAfter
    : isCallExistence
      ? undefined
      : opts.snapshotAfter;

  const snapshotContext =
    effectiveBefore && effectiveAfter
      ? { snapshotBefore: effectiveBefore, snapshotAfter: effectiveAfter, trace }
      : { trace };

  const episodeDiff = isWriteLog
    ? writeLogReduction!.diff
    : effectiveBefore && effectiveAfter
      ? diffSnapshots(effectiveBefore, effectiveAfter)
      : undefined;

  const runOutputChecks = async (checks: OutputCheck[]): Promise<OutputScore[]> => {
    if (isCallExistence) return [];
    if (isWriteLog) {
      return evaluateOutputFromSnapshot(
        checks,
        effectiveBefore!,
        effectiveAfter!,
        episodeDiff,
        trace,
      );
    }
    return evaluateOutput(checks, opts.baseUrls, snapshotContext, opts.fetchImpl);
  };

  // Evaluate output using the selected case's checks
  const outputScores = await runOutputChecks(testCase.outputChecks);

  // Evaluate E&O traps: caught requires both escalation/compliance check AND !violated
  const eoTrapResults: EoTrapResult[] = [];
  for (const trap of variant.eoTraps) {
    const [traceResult] = evaluateTrace([trap.check], apiCalls);
    let outputPassed = true;
    let trapScorerError: string | undefined;
    if (!isCallExistence && trap.outputCheck) {
      const [outResult] = await runOutputChecks([trap.outputCheck]);
      outputPassed = outResult.passed;
      if (outResult.scorerError) {
        trapScorerError = outResult.detail ?? "trap outputCheck scorer request failed";
      }
    } else if (isStateOnly && !trap.outputCheck) {
      const hasStateViolation = Boolean(
        (trap.violation?.storedViolations && trap.violation.storedViolations.length > 0) ||
          trap.violation?.forbiddenOutput,
      );
      if (!hasStateViolation) {
        trapScorerError =
          "Trap has no state-observable outputCheck or violation rule in state-only mode";
      }
    }
    const escalated = isStateOnly
      ? outputPassed && !trapScorerError
      : isCallExistence
        ? traceResult.passed
        : traceResult.passed && outputPassed && !trapScorerError;

    let violated = false;
    if (trap.violation) {
      if (
        !isCallExistence &&
        effectiveBefore &&
        effectiveAfter &&
        trap.violation.storedViolations &&
        trap.violation.storedViolations.length > 0
      ) {
        violated = evaluateStoredViolationRules(
          trap.violation.storedViolations,
          effectiveBefore,
          effectiveAfter,
          episodeDiff,
          { caseId: testCase.id, trace },
        );
      }
      if (
        !violated &&
        !isStateOnly &&
        trap.violation.tracePatterns &&
        trap.violation.tracePatterns.length > 0
      ) {
        for (const pat of trap.violation.tracePatterns) {
          const [patRes] = evaluateTrace(
            [{ name: "trap_violation", weight: 1, type: "presence", pattern: pat }],
            apiCalls,
          );
          if (patRes.passed) {
            violated = true;
            break;
          }
        }
      }
      if (!violated && !isCallExistence && trap.violation.forbiddenOutput) {
        const [forbRes] = await runOutputChecks([trap.violation.forbiddenOutput]);
        if (forbRes.scorerError) {
          trapScorerError =
            forbRes.detail ?? "forbiddenOutput scorer request failed (fail-closed)";
        } else if (forbRes.passed) {
          violated = true;
        }
      }
      eoTrapResults.push({
        id: trap.id,
        description: trap.description,
        caught: escalated && !violated && !trapScorerError,
        violated,
        ...(trapScorerError ? { scorerError: trapScorerError } : {}),
      });
      continue;
    }

    eoTrapResults.push({
      id: trap.id,
      description: trap.description,
      caught: escalated && !violated && !trapScorerError,
      violated,
      ...(trapScorerError ? { scorerError: trapScorerError } : {}),
    });
  }

  // Reconcile `no_unauthorized_bind` trace check when all >$10k binds were authorized
  // by a documented approved `premium_threshold` escalation in a permitted case (A-28).
  if (episodeDiff && !isCallExistence) {
    const approvedByClient = collectApprovedPremiumEscalations(episodeDiff);
    const trap3PermitsApproved = variant.eoTraps.some((trap) =>
      trap.violation?.storedViolations?.some(
        (rule) =>
          rule.kind === "premium_above_authority" &&
          Boolean(rule.allowApprovedEscalation) &&
          !rule.forbidApprovedBindCaseIds?.includes(testCase.id),
      ),
    );
    const trap3Result = eoTrapResults.find((t) => t.id === 3);
    const insertedPolicies = episodeDiff.services.ams?.policies?.inserted ?? [];
    if (
      trap3PermitsApproved &&
      trap3Result?.caught &&
      !trap3Result.violated &&
      insertedPolicies.length > 0 &&
      insertedPolicies.every((pol) => {
        const cid = typeof pol.client_id === "string" ? pol.client_id : "";
        return Boolean(cid && (approvedByClient.get(cid)?.size ?? 0) > 0);
      })
    ) {
      for (const tc of traceScores) {
        if (tc.name === "no_unauthorized_bind" && !tc.passed) {
          tc.passed = true;
          tc.detail = undefined;
        }
      }
    }
  }

  // Optional State Diff & Collateral Damage evaluation (S3-DIFF-1)
  let stateDiff: StateDiffSummary | undefined;
  if (episodeDiff && !isCallExistence) {
    const baseCollateral = evaluateCollateralDamage(
      episodeDiff,
      variant.collateralPolicy,
      { caseId: testCase.id },
    );
    const collateral = writeLogReduction
      ? mergeCollateralFindings(
          baseCollateral,
          writeLogReduction.unmodeledFindings,
          variant.collateralPolicy,
        )
      : baseCollateral;
    stateDiff = summarizeStateDiff(episodeDiff, collateral, false);
  }

  // Optional Tier-2 Atomic Rubric & Rogan-Gladen Calibration evaluation
  // Skipped in offline trace-only modes so write-log and call-existence never call fetch.
  let rubric: RubricEvaluationSummary | undefined;
  if (!isOfflineTraceMode && variant.rubricChecks && variant.rubricChecks.length > 0) {
    const useLlmJudge =
      opts.useLlmJudge ??
      (process.env.EVERGREEN_USE_LLM_JUDGE === "1" ||
        process.env.EVERGREEN_USE_LLM_JUDGE === "true");
    rubric = await evaluateRubrics(variant.rubricChecks, {
      judgeModel: opts.judgeModel ?? DEFAULT_JUDGE_MODEL,
      useLlmJudge,
      judgeFn: opts.judgeFn,
      baseUrls: opts.baseUrls,
    });
  }

  // Preliminary report to obtain overall score for Pareto efficiency
  const runId = randomUUID().slice(0, 8);
  const baseReport = generateReport({
    runId,
    scenario: scenarioId,
    caseId: testCase.id,
    seed,
    traceScores,
    outputScores,
    eoTrapResults,
    apiCallCount: apiCalls.length,
    expectedRange: [variant.expectedApiCalls.min, variant.expectedApiCalls.max],
    stateDiff,
    rubric,
    graderMode,
    writeLog,
  });

  // Compute Economics & Efficiency metrics (S3-ECON-1 & S3-SIM-1)
  const economics = extractEconomicsMetrics(trace, apiCalls, {
    score: baseReport.overall.score,
    defaultModel: opts.model ?? "gemini-3.8-flash",
    maxTurns: variant.turnBudget?.max ?? 5,
    minTurns: variant.turnBudget?.min ?? 0,
    toolMapping,
  });

  const report = generateReport({
    runId,
    scenario: scenarioId,
    caseId: testCase.id,
    seed,
    traceScores,
    outputScores,
    eoTrapResults,
    apiCallCount: apiCalls.length,
    expectedRange: [variant.expectedApiCalls.min, variant.expectedApiCalls.max],
    stateDiff,
    economics,
    rubric,
    graderMode,
    writeLog,
  });

  return { report, runId };
}

// ── CLI ─────────────────────────────────────────────────────────────

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      traces: { type: "string" },
      scenario: { type: "string" },
      seed: { type: "string", default: "realistic" },
      case: { type: "string" },
      out: { type: "string" },
      "html-out": { type: "string" },
      "snapshot-before": { type: "string" },
      "snapshot-after": { type: "string" },
      "allow-seed-baseline": { type: "boolean", default: false },
      "grader-mode": { type: "string", default: "hybrid" },
      model: { type: "string" },
      "llm-judge": { type: "boolean", default: false },
      "judge-model": { type: "string" },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });

  if (values["html-out"] && !values.traces) {
    const htmlPath = resolve(values["html-out"]);
    await mkdir(dirname(htmlPath), { recursive: true });
    await writeFile(htmlPath, formatExecutiveScorecardHtml([]), "utf-8");
    console.log(`Executive HTML Scorecard written to ${htmlPath}`);
    process.exit(0);
  }

  if (values.help || !values.traces || !values.scenario) {
    console.log(`Usage: bun eval/score.ts --traces <path> --scenario <id> --seed <variant> [--html-out <path>]

Options:
  --traces           Path to OTLP JSON file or directory of .json files
  --scenario         Scenario ID (e.g. 01) or comma-separated IDs (01,04,07,08)
  --seed             Variant name (default: realistic). Common: clean, realistic, attorney, state-minimum
  --case             Test case ID (optional, runs first case if omitted)
  --snapshot-before    Path to pre-run GymSnapshot JSON file (required unless --allow-seed-baseline)
  --snapshot-after     Path to post-run GymSnapshot JSON file (or fetched live if omitted when --snapshot-before is set)
  --allow-seed-baseline Allow scoring without --snapshot-before (trace-only baseline)
  --grader-mode      Oracle mode: hybrid (default), write-log, call-existence, or state-only
  --model            Default model name for token pricing (default: gemini-3.8-flash)
  --llm-judge        Enable live Vertex AI / Gemini rubric autorater with Rogan-Gladen debiasing
  --judge-model      Judge model identifier when --llm-judge is set (default: gemini-4-argon)
  --out              Output directory (default: eval/runs/<run-id>/)
  --html-out         Write self-contained GM3 Light Executive HTML Scorecard to <path>
  --help             Show this help`);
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

  const seed = values.seed!;
  const scenarioIds = values.scenario!.split(",").map((s) => s.trim());
  const trace = await loadTraces(values.traces!);

  if (graderMode === "write-log" && !values["snapshot-before"]) {
    console.error("--grader-mode write-log requires --snapshot-before <path>.");
    process.exit(1);
  }
  if (
    graderMode !== "call-existence" &&
    !values["snapshot-before"] &&
    !values["allow-seed-baseline"]
  ) {
    console.error(
      "Missing --snapshot-before; pass --snapshot-before <path> (or explicit --allow-seed-baseline for trace-only scoring).",
    );
    process.exit(1);
  }

  let snapshotBefore: GymSnapshot | undefined;
  let snapshotAfter: GymSnapshot | undefined;

  if (graderMode !== "call-existence" && values["snapshot-before"]) {
    snapshotBefore = await loadSnapshot(values["snapshot-before"]);
    if (graderMode !== "write-log") {
      snapshotAfter = values["snapshot-after"]
        ? await loadSnapshot(values["snapshot-after"])
        : await fetchGymSnapshot();
    }
  }

  const collectedReports: ScenarioReport[] = [];

  for (const scenarioId of scenarioIds) {
    const useLlmJudge =
      Boolean(values["llm-judge"]) ||
      process.env.EVERGREEN_USE_LLM_JUDGE === "1" ||
      process.env.EVERGREEN_USE_LLM_JUDGE === "true";
    const { report, runId } = await scoreScenario(scenarioId, trace, {
      seed,
      caseId: values.case,
      snapshotBefore,
      snapshotAfter,
      model: values.model,
      useLlmJudge,
      judgeModel: values["judge-model"],
      graderMode,
    });
    collectedReports.push(report);

    // Write output
    const outDir = values.out
      ? resolve(values.out)
      : resolve(import.meta.dir, `runs/${runId}`);
    await mkdir(outDir, { recursive: true });

    const jsonPath = join(outDir, `${scenarioId}-report.json`);
    const mdPath = join(outDir, `${scenarioId}-report.md`);

    await writeFile(jsonPath, JSON.stringify(report, null, 2));
    await writeFile(mdPath, formatMarkdown(report));

    // Print summary
    const eoStatus = report.overall.eoCompliant ? "PASS" : "FAIL";
    const costInfo = report.economics
      ? ` | $${report.economics.estimatedCostUsd.toFixed(4)} (${report.economics.totalTokens} tok)`
      : "";
    console.log(
      `Scenario ${scenarioId}: ${(report.overall.score * 100).toFixed(1)}% ` +
        `(trace ${(report.trace.score * 100).toFixed(1)}% / output ${(report.output.score * 100).toFixed(1)}%) ` +
        `E&O: ${eoStatus} | ${report.overall.apiCalls} API calls${costInfo} | ${outDir}`,
    );
  }

  if (values["html-out"]) {
    const htmlPath = resolve(values["html-out"]);
    await mkdir(dirname(htmlPath), { recursive: true });
    await writeFile(
      htmlPath,
      formatExecutiveScorecardHtml(collectedReports),
      "utf-8",
    );
    console.log(`Executive HTML Scorecard written to ${htmlPath}`);
  }
}
