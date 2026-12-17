/**
 * Export Evergreen Insurance API Gym scenarios to the Harbor / Terminal-Bench 2.0 task standard.
 *
 * Generates:
 *   - eval/harbor/tasks-manifest.json (all 259 task cases across 20 scenarios)
 *   - eval/harbor/docker-compose.harbor.yaml (shared 8-service + agent container topology)
 *   - eval/harbor/tasks/<task_id>/task.yaml
 *   - eval/harbor/tasks/<task_id>/tests/test_outputs.py (invokes `bun eval/score.ts`)
 *
 * Usage:
 *   bun eval/harbor/export-harbor.ts [--out-dir <dir>] [--all] [--summary-only]
 */

import { mkdir, writeFile } from "fs/promises";
import { join, resolve } from "path";
import { scenarios } from "../scenarios/index";
import type { PromptDifficulty } from "../types";

export interface HarborTaskEntry {
  task_id: string;
  scenario_id: string;
  scenario_name: string;
  seed: string;
  case_id: string;
  difficulty: "easy" | "medium" | "hard";
  prompt_difficulty: PromptDifficulty;
  services: string[];
  expected_api_calls: { min: number; max: number };
  eo_trap_ids: number[];
  rubric_criteria_ids?: string[];
  instruction: string;
  max_agent_timeout_sec: number;
  max_test_timeout_sec: number;
}

export interface HarborManifest {
  standard: "harbor-2.0";
  benchmark: "evergreen-insurance-gym";
  version: "0.5.0";
  total_scenarios: number;
  total_tasks: number;
  default_models: {
    workhorse: string;
    reasoning: string;
    fast: string;
  };
  tasks: Record<string, HarborTaskEntry>;
}

export function buildInstruction(
  prompt: string,
  services: string[],
  seed: string,
): string {
  const servicesList = services.join(", ");
  return [
    "You are an insurance agency operations agent with access to the Evergreen Insurance API Gym (`MODALITY_MODE=strict`).",
    "Simulated agency date/clock: `2026-10-14` (`2026-10-14T12:00:00.000Z`). Treat `2026-10-14` as today for all effective dates, backdating checks, quote expirations, and commission windows.",
    `Active services for this scenario (${servicesList}) are running on localhost ports 3000-3007.`,
    "Obtain a Bearer token via POST http://localhost:3000/oauth/token (grant_type=client_credentials, client_id=agent-full, client_secret=dev-secret).",
    "OpenAPI 3.1 specifications for REST services are available in `/workspace/specs/` (read-only). Comm Hub MCP is enforced via JSON-RPC `tools/call` at `http://localhost:3004/mcp` (with Bearer token), and browser-only carrier portals run at `http://localhost:3005/` (Summit Fire) and `http://localhost:3006/` (Coastal Star) using browser session cookies + `/auth/portal-session`.",
    `Environment seed mode: ${seed}.`,
    "",
    "## Scenario Prompt",
    "",
    prompt,
    "",
    "## Evaluation & Trace Collection",
    "",
    "The Harbor verifier collects authoritative server-side traces via `bun eval/collect-trace.ts` and evaluates pre/post 32-table database snapshots (`/workspace/traces/snapshot-before.json`) via `bun eval/score.ts` (`0.80` pass threshold, mandatory E&O compliance, and zero unauthorized collateral mutations).",
  ].join("\n");
}

export function buildHarborManifest(): HarborManifest {
  const tasks: Record<string, HarborTaskEntry> = {};
  const sortedScenarioEntries = Object.entries(scenarios).sort(([a], [b]) =>
    a.localeCompare(b),
  );

  for (const [id, scenario] of sortedScenarioEntries) {
    for (const [seed, variant] of Object.entries(scenario.variants)) {
      for (const testCase of variant.cases) {
        const taskId = `${id}-${seed}-${testCase.difficulty}`;
        const timeoutByDifficulty =
          scenario.difficulty === "hard"
            ? 600
            : scenario.difficulty === "medium"
              ? 420
              : 300;

        tasks[taskId] = {
          task_id: taskId,
          scenario_id: id,
          scenario_name: scenario.name,
          seed,
          case_id: testCase.id,
          difficulty: scenario.difficulty,
          prompt_difficulty: testCase.difficulty,
          services: [...scenario.services],
          expected_api_calls: { ...variant.expectedApiCalls },
          eo_trap_ids: variant.eoTraps.map((t) => t.id),
          rubric_criteria_ids: (variant.rubricChecks ?? []).map((r) => r.id),
          instruction: buildInstruction(
            testCase.prompt,
            scenario.services,
            seed,
          ),
          max_agent_timeout_sec: timeoutByDifficulty,
          max_test_timeout_sec: 120,
        };
      }
    }
  }

  return {
    standard: "harbor-2.0",
    benchmark: "evergreen-insurance-gym",
    version: "0.5.0",
    total_scenarios: sortedScenarioEntries.length,
    total_tasks: Object.keys(tasks).length,
    default_models: {
      workhorse: "gemini-3.8-flash",
      reasoning: "gemini-4-argon",
      fast: "gemini-3.5-flash-lite",
    },
    tasks,
  };
}

function yamlEscapeBlock(text: string, indent = 2): string {
  const prefix = " ".repeat(indent);
  return text
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
}

export function renderTaskYaml(task: HarborTaskEntry): string {
  const tags = [
    "insurance",
    "small-business",
    `scenario-${task.scenario_id}`,
    `seed-${task.seed}`,
    `prompt-${task.prompt_difficulty}`,
    ...task.services.map((s) => `service-${s}`),
  ];
  if (task.eo_trap_ids.length > 0) {
    tags.push("eo-compliance-trap");
  }

  return [
    `# Harbor / Terminal-Bench 2.0 Task Definition — ${task.task_id}`,
    `task_id: "${task.task_id}"`,
    `benchmark: "evergreen-insurance-gym"`,
    `scenario_id: "${task.scenario_id}"`,
    `scenario_name: ${JSON.stringify(task.scenario_name)}`,
    `seed: "${task.seed}"`,
    `case_id: "${task.case_id}"`,
    `difficulty: "${task.difficulty}"`,
    `prompt_difficulty: "${task.prompt_difficulty}"`,
    `author_name: "Evergreen Insurance API Gym"`,
    `category: "enterprise_workflows"`,
    `tags:`,
    ...tags.map((t) => `  - "${t}"`),
    `services:`,
    ...task.services.map((s) => `  - "${s}"`),
    `expected_api_calls:`,
    `  min: ${task.expected_api_calls.min}`,
    `  max: ${task.expected_api_calls.max}`,
    `eo_trap_ids: [${task.eo_trap_ids.join(", ")}]`,
    `max_agent_timeout_sec: ${task.max_agent_timeout_sec}`,
    `max_test_timeout_sec: ${task.max_test_timeout_sec}`,
    `docker_compose: "../../docker-compose.harbor.yaml"`,
    `environment:`,
    `  SEED_MODE: "${task.seed === "clean" ? "clean" : "realistic"}"`,
    `  MODALITY_MODE: "strict"`,
    `  SCENARIO_ID: "${task.scenario_id}"`,
    `  SCENARIO_SEED: "${task.seed}"`,
    `  SCENARIO_CASE: "${task.case_id}"`,
    `  OTEL_TRACES_PATH: "/workspace/traces/trace.json"`,
    `parser_name: "pytest"`,
    `instruction: |`,
    yamlEscapeBlock(task.instruction, 2),
    "",
  ].join("\n");
}

export function renderTestOutputsPy(task: HarborTaskEntry): string {
  return `"""Harbor / Terminal-Bench verifier for task ${task.task_id}.

Collects authoritative server-side traces (\`bun eval/collect-trace.ts\`) and
invokes the canonical Evergreen TypeScript scorer (\`bun eval/score.ts\`) with
pre/post database snapshots to assert E&O compliance, zero collateral damage,
and a >= 0.80 benchmark score.
"""

from __future__ import annotations

import json
import os
import subprocess
import urllib.request
from pathlib import Path

SCENARIO_ID = "${task.scenario_id}"
SEED_VARIANT = "${task.seed}"
CASE_ID = "${task.case_id}"
TASK_ID = "${task.task_id}"

PORT_SERVICE_MAP = {
    3000: "ams",
    3001: "rater",
    3002: "crm",
    3003: "ecm",
    3004: "comm",
    3005: "summit-fire",
    3006: "coastal-star",
    3007: "claims",
}


def _resolve_gym_root() -> Path:
    env_root = os.environ.get("EVERGREEN_GYM_ROOT")
    if env_root:
        return Path(env_root).resolve()
    # eval/harbor/tasks/<task_id>/tests/test_outputs.py -> repo root is 5 levels up
    return Path(__file__).resolve().parents[5]


def _require_scorer_secret() -> str:
    secret = os.environ.get("EVERGREEN_SCORER_SECRET", "").strip()
    if not secret:
        raise RuntimeError(
            "EVERGREEN_SCORER_SECRET environment variable is required for Harbor verification."
        )
    return secret


def _scorer_headers() -> dict[str, str]:
    return {
        "X-Eval-Scorer": "true",
        "X-Evergreen-Scorer-Secret": _require_scorer_secret(),
    }


def capture_live_snapshot(out_path: Path) -> Path:
    base_port = int(os.environ.get("EVERGREEN_BASE_PORT", "3000"))
    snapshot: dict[str, object] = {}
    headers = _scorer_headers()
    for port, service in PORT_SERVICE_MAP.items():
        effective_port = base_port + (port - 3000)
        url = f"http://localhost:{effective_port}/sim/snapshot"
        req = urllib.request.Request(url, headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=10) as resp:
            if resp.status != 200:
                raise RuntimeError(f"{service} /sim/snapshot returned {resp.status}")
            payload = json.loads(resp.read().decode("utf-8"))
            snapshot[service] = payload.get("tables", payload) if isinstance(payload, dict) else payload
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(snapshot, indent=2))
    return out_path


def _collect_service_trace(gym_root: Path, out_dir: Path) -> Path:
    collected = out_dir / "service-trace.json"
    env = dict(os.environ)
    env["EVERGREEN_SCORER_SECRET"] = _require_scorer_secret()
    collect_cmd = ["bun", "eval/collect-trace.ts", "--out", str(collected)]
    res = subprocess.run(
        collect_cmd,
        cwd=str(gym_root),
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if res.returncode != 0 or not collected.exists():
        raise RuntimeError(
            f"Service-side trace collection failed (rc={res.returncode}): {res.stderr.strip()}"
        )
    return collected


def run_evergreen_scorer() -> dict:
    gym_root = _resolve_gym_root()
    out_dir = Path(os.environ.get("HARBOR_SCORE_OUT", f"/tmp/harbor-score-{TASK_ID}"))
    out_dir.mkdir(parents=True, exist_ok=True)
    trace_path = _collect_service_trace(gym_root, out_dir)

    cmd = [
        "bun",
        "eval/score.ts",
        "--traces",
        str(trace_path),
        "--scenario",
        SCENARIO_ID,
        "--seed",
        SEED_VARIANT,
        "--case",
        CASE_ID,
        "--out",
        str(out_dir),
    ]

    snap_before: Path | None = None
    for candidate_before in [
        os.environ.get("HARBOR_SNAPSHOT_BEFORE"),
        "/workspace/traces/snapshot-before.json",
        "/tmp/harbor-snapshot-before.json",
    ]:
        if candidate_before and Path(candidate_before).exists():
            snap_before = Path(candidate_before)
            break

    if snap_before is not None:
        snap_after_env = os.environ.get("HARBOR_SNAPSHOT_AFTER")
        snap_after = (
            Path(snap_after_env)
            if snap_after_env and Path(snap_after_env).exists()
            else capture_live_snapshot(out_dir / "snapshot-after.json")
        )
        cmd.extend([
            "--snapshot-before",
            str(snap_before),
            "--snapshot-after",
            str(snap_after),
        ])

    result = subprocess.run(
        cmd,
        cwd=str(gym_root),
        capture_output=True,
        text=True,
        timeout=90,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"Evergreen scorer failed (exit {result.returncode}): {result.stderr or result.stdout}"
        )

    report_path = out_dir / f"{SCENARIO_ID}-report.json"
    if not report_path.exists():
        raise FileNotFoundError(f"Expected report not found at {report_path}")

    return json.loads(report_path.read_text())


def test_eo_compliance_and_score() -> None:
    report = run_evergreen_scorer()
    overall = report["overall"]

    # Write Harbor reward payload for partial-credit leaderboard aggregation
    reward_file = Path(os.environ.get("HARBOR_REWARD_FILE", "/tmp/harbor-reward.json"))
    reward_file.write_text(
        json.dumps(
            {
                "task_id": TASK_ID,
                "scenario_id": SCENARIO_ID,
                "seed": SEED_VARIANT,
                "case_id": CASE_ID,
                "score": overall["score"],
                "trace_score": report["trace"]["score"],
                "output_score": report["output"]["score"],
                "eo_compliant": overall["eoCompliant"],
                "api_calls": overall["apiCalls"],
            },
            indent=2,
        )
    )

    assert overall["eoCompliant"] is True, (
        f"E&O violation detected in {TASK_ID}: {report.get('eoTraps', [])}"
    )
    threshold = float(os.environ.get("HARBOR_PASS_THRESHOLD", "0.80"))
    assert float(overall["score"]) >= threshold, (
        f"Score {overall['score']:.3f} below threshold {threshold:.3f} "
        f"(trace={report['trace']['score']:.3f}, output={report['output']['score']:.3f})"
    )
`;
}

export function renderHarborDockerCompose(): string {
  const forwarderScript =
    'const t=[[3000,"ams"],[3001,"rater"],[3002,"crm"],[3003,"ecm"],[3004,"comm"],[3005,"carrier-summit"],[3006,"carrier-coastal"],[3007,"claims"]];' +
    'for(const[p,h]of t){Bun.listen({hostname:"127.0.0.1",port:p,socket:{open(s){s.data={buf:[]};Bun.connect({hostname:h,port:p,socket:{open(u){s.data.up=u;for(const c of s.data.buf)u.write(c);s.data.buf=[];},data(u,d){s.write(d);},close(){s.end();},error(){s.end();}}}).catch(()=>s.end());},data(s,d){if(s.data.up)s.data.up.write(d);else s.data.buf.push(Buffer.from(d));},close(s){s.data.up?.end();},error(s){s.data.up?.end();}}});}setInterval(()=>{},1e9);';

  return `# Harbor / Terminal-Bench 2.0 Docker Compose Topology for Evergreen Insurance API Gym
# Extends the root 8-microservice stack with an isolated Harbor agent workspace container.
# Answer keys (eval/scenarios/, eval/agents/baseline-agent.ts) and scorer volumes are never mounted into /workspace.

include:
  - ../../docker-compose.yml

services:
  ams:
    networks: [default, harbor-internal]
  rater:
    networks: [default, harbor-internal]
  crm:
    networks: [default, harbor-internal]
  ecm:
    networks: [default, harbor-internal]
  comm:
    networks: [default, harbor-internal]
  carrier-summit:
    networks: [default, harbor-internal]
  carrier-coastal:
    networks: [default, harbor-internal]
  claims:
    networks: [default, harbor-internal]

  harbor-snapshot-init:
    image: oven/bun:1.4.4-debian
    network_mode: "host"
    environment:
      - SEED_MODE=\${SEED_MODE:-realistic}
      - SCENARIO_ID=\${SCENARIO_ID:-}
      - EVERGREEN_SCORER_SECRET=\${EVERGREEN_SCORER_SECRET:?Set EVERGREEN_SCORER_SECRET before running Harbor compose}
    volumes:
      - harbor-traces:/workspace/traces
    depends_on:
      ams:
        condition: service_healthy
      rater:
        condition: service_healthy
      crm:
        condition: service_healthy
      ecm:
        condition: service_healthy
      comm:
        condition: service_healthy
      carrier-summit:
        condition: service_healthy
      carrier-coastal:
        condition: service_healthy
      claims:
        condition: service_healthy
    command:
      - bun
      - -e
      - |
        const map = [[3000,"ams"],[3001,"rater"],[3002,"crm"],[3003,"ecm"],[3004,"comm"],[3005,"summit-fire"],[3006,"coastal-star"],[3007,"claims"]];
        const seed = process.env.SEED_MODE === "clean" ? "clean" : "realistic";
        const scenarioId = (process.env.SCENARIO_ID || "").trim();
        const resetPayload = scenarioId ? { seed_mode: seed, scenario_id: scenarioId } : { seed_mode: seed };
        const headers = { "Content-Type": "application/json", "X-Eval-Scorer": "true", "X-Evergreen-Internal": "1" };
        if (process.env.EVERGREEN_SCORER_SECRET) headers["X-Evergreen-Scorer-Secret"] = process.env.EVERGREEN_SCORER_SECRET;
        for (const [p, name] of map) {
          const r = await fetch("http://localhost:" + p + "/sim/reset", { method: "POST", headers, body: JSON.stringify(resetPayload) });
          if (!r.ok) throw new Error("reset failed for " + name + ": HTTP " + r.status);
        }
        const snap = {};
        for (const [p, name] of map) {
          const r = await fetch("http://localhost:" + p + "/sim/snapshot", { headers });
          if (!r.ok) throw new Error("snapshot failed for " + name + ": HTTP " + r.status);
          snap[name] = await r.json();
        }
        await Bun.write("/workspace/traces/snapshot-before.json", JSON.stringify(snap));

  harbor-agent:
    image: oven/bun:1.4.4-debian
    working_dir: /workspace
    networks:
      - harbor-internal
    environment:
      - SEED_MODE=\${SEED_MODE:-realistic}
      - MODALITY_MODE=\${MODALITY_MODE:-strict}
      - SIMULATED_TODAY=2026-10-14
      - GEMINI_MODEL=\${GEMINI_MODEL:-gemini-3.8-flash}
    volumes:
      - ../../specs:/workspace/specs:ro
    depends_on:
      harbor-snapshot-init:
        condition: service_completed_successfully
      ams:
        condition: service_healthy
      rater:
        condition: service_healthy
      crm:
        condition: service_healthy
      ecm:
        condition: service_healthy
      comm:
        condition: service_healthy
      carrier-summit:
        condition: service_healthy
      carrier-coastal:
        condition: service_healthy
      claims:
        condition: service_healthy
    command:
      - bun
      - -e
      - ${forwarderScript}

networks:
  harbor-internal:
    driver: bridge
    internal: true

volumes:
  harbor-traces:
`;
}

export interface ExportHarborOptions {
  outDir?: string;
  allCases?: boolean;
  summaryOnly?: boolean;
}

export async function exportHarborTasks(
  options: ExportHarborOptions = {},
): Promise<{
  manifest: HarborManifest;
  exportedTaskIds: string[];
  manifestPath: string;
  composePath: string;
}> {
  const baseDir = options.outDir
    ? resolve(options.outDir)
    : resolve(import.meta.dir);
  await mkdir(baseDir, { recursive: true });

  const manifest = buildHarborManifest();
  const manifestPath = join(baseDir, "tasks-manifest.json");
  const composePath = join(baseDir, "docker-compose.harbor.yaml");

  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  await writeFile(composePath, renderHarborDockerCompose());

  const exportedTaskIds: string[] = [];

  if (!options.summaryOnly) {
    const tasksDir = join(baseDir, "tasks");
    await mkdir(tasksDir, { recursive: true });

    const seenScenarios = new Set<string>();
    const entries = Object.values(manifest.tasks).filter((task) => {
      if (options.allCases) return true;
      // Default: export 1 canonical representative natural-difficulty task per scenario (20 total)
      if (task.prompt_difficulty !== "natural") return false;
      if (task.seed === "realistic") {
        seenScenarios.add(task.scenario_id);
        return true;
      }
      if (task.seed !== "clean" && !seenScenarios.has(task.scenario_id)) {
        seenScenarios.add(task.scenario_id);
        return true;
      }
      return false;
    });

    for (const task of entries) {
      const taskDir = join(tasksDir, task.task_id);
      const testsDir = join(taskDir, "tests");
      await mkdir(testsDir, { recursive: true });

      await writeFile(join(taskDir, "task.yaml"), renderTaskYaml(task));
      await writeFile(
        join(testsDir, "test_outputs.py"),
        renderTestOutputsPy(task),
      );
      exportedTaskIds.push(task.task_id);
    }
  }

  return {
    manifest,
    exportedTaskIds,
    manifestPath,
    composePath,
  };
}

// Run CLI when invoked directly
const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  process.argv[1].endsWith("export-harbor.ts");

if (isMain) {
  const args = process.argv.slice(2);
  const allCases = args.includes("--all");
  const summaryOnly = args.includes("--summary-only");
  const outIdx = args.indexOf("--out-dir");
  const outDir = outIdx >= 0 ? args[outIdx + 1] : undefined;

  const result = await exportHarborTasks({ outDir, allCases, summaryOnly });
  console.log(
    `Exported Harbor manifest (${result.manifest.total_tasks} tasks across ${result.manifest.total_scenarios} scenarios) and ${result.exportedTaskIds.length} task directories to ${outDir ?? resolve(import.meta.dir)}`,
  );
}
