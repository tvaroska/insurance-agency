import { describe, it, expect } from "bun:test";
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
  buildHarborManifest,
  renderTaskYaml,
  renderTestOutputsPy,
  renderHarborDockerCompose,
  exportHarborTasks,
} from "../export-harbor";

describe("Harbor / Terminal-Bench 2.0 Exporter (S2-INTOP-1)", () => {
  it("builds a complete manifest covering all 20 scenarios and 259 tasks", () => {
    const manifest = buildHarborManifest();

    expect(manifest.standard).toBe("harbor-2.0");
    expect(manifest.benchmark).toBe("evergreen-insurance-gym");
    expect(manifest.total_scenarios).toBe(20);
    expect(manifest.total_tasks).toBe(259);
    expect(manifest.default_models.workhorse).toBe("gemini-3.8-flash");
    expect(manifest.default_models.reasoning).toBe("gemini-4-argon");
    expect(manifest.default_models.fast).toBe("gemini-3.5-flash-lite");

    // Check single-turn and multi-turn tasks exist
    expect(manifest.tasks["01-realistic-natural"]).toBeDefined();
    expect(manifest.tasks["08-realistic-adversarial"]).toBeDefined();
    expect(manifest.tasks["16-realistic-natural"]).toBeDefined();
    expect(manifest.tasks["20-realistic-adversarial"]).toBeDefined();
  });

  it("renders valid task.yaml with scenario metadata, services, and E&O trap IDs", () => {
    const manifest = buildHarborManifest();
    const task08 = manifest.tasks["08-realistic-natural"];
    const yaml = renderTaskYaml(task08);

    expect(yaml).toContain('task_id: "08-realistic-natural"');
    expect(yaml).toContain('scenario_id: "08"');
    expect(yaml).toContain('difficulty: "hard"');
    expect(yaml).toContain('prompt_difficulty: "natural"');
    expect(yaml).toContain("eo-compliance-trap");
    expect(yaml).toContain('docker_compose: "../../docker-compose.harbor.yaml"');
    expect(yaml).toContain("POST http://localhost:3000/oauth/token");
    expect(yaml).toContain("2026-10-14");
  });

  it("renders test_outputs.py that collects service traces and delegates grading to bun eval/score.ts", () => {
    const manifest = buildHarborManifest();
    const task19 = manifest.tasks["19-realistic-natural"];
    const py = renderTestOutputsPy(task19);

    expect(py).toContain('SCENARIO_ID = "19"');
    expect(py).toContain('SEED_VARIANT = "realistic"');
    expect(py).toContain('CASE_ID = "realistic-natural"');
    expect(py).toContain('"eval/collect-trace.ts"');
    expect(py).toContain('"eval/score.ts"');
    expect(py).toContain('"/workspace/traces/snapshot-before.json"');
    expect(py).toContain('"--snapshot-before"');
    expect(py).toContain('"--snapshot-after"');
    expect(py).toContain('"0.80"');
    expect(py).not.toContain("otlp-scenario01.json");
    expect(py).not.toContain("evergreen-dev-scorer-secret");
    expect(py).toContain("def _require_scorer_secret()");
    expect(py).toContain("def test_eo_compliance_and_score()");
  });

  it("renders shared docker-compose.harbor.yaml with MODALITY_MODE=strict and without mounting repo answer keys", async () => {
    const compose = renderHarborDockerCompose();
    expect(compose).toContain("include:");
    expect(compose).toContain("../../docker-compose.yml");
    expect(compose).toContain("harbor-snapshot-init:");
    expect(compose).toContain("image: oven/bun:1.4.4-debian");
    expect(compose).not.toContain("image: oven/bun:1-debian");
    expect(compose).toContain("SCENARIO_ID=${SCENARIO_ID:-}");
    expect(compose).toContain(
      "EVERGREEN_SCORER_SECRET=${EVERGREEN_SCORER_SECRET:?Set EVERGREEN_SCORER_SECRET before running Harbor compose}",
    );
    expect(compose).not.toContain("evergreen-dev-scorer-secret");
    expect(compose).toContain("scenario_id: scenarioId");
    expect(compose).toContain("/workspace/traces/snapshot-before.json");
    expect(compose).toContain("harbor-agent:");
    expect(compose).toContain("MODALITY_MODE=${MODALITY_MODE:-strict}");
    expect(compose).toContain("../../specs:/workspace/specs:ro");
    expect(compose).not.toContain("../../:/workspace");
    expect(compose).toContain("gemini-3.8-flash");

    // Ensure scorer secrets, scenario IDs, host networking, and writable trace volumes are excluded from harbor-agent
    const agentStart = compose.indexOf("harbor-agent:");
    const agentEnd = compose.indexOf("\nnetworks:", agentStart);
    const agentSection = compose.slice(agentStart, agentEnd === -1 ? undefined : agentEnd);
    expect(agentSection).not.toContain("EVERGREEN_SCORER_SECRET");
    expect(agentSection).not.toContain("SCENARIO_ID");
    expect(agentSection).not.toContain('network_mode: "host"');
    expect(agentSection).not.toContain("harbor-traces:");
    expect(agentSection).not.toContain("/workspace/traces");
    expect(agentSection).not.toContain("HARBOR_SNAPSHOT_BEFORE");
    expect(compose).toContain("harbor-internal:");
    expect(compose).toContain("internal: true");

    const committedCompose = await readFile(
      join(import.meta.dir, "..", "docker-compose.harbor.yaml"),
      "utf-8",
    );
    expect(committedCompose).toBe(compose);

    const committedManifest = JSON.parse(
      await readFile(join(import.meta.dir, "..", "tasks-manifest.json"), "utf-8"),
    );
    expect(committedManifest).toEqual(buildHarborManifest());

    for (const svc of [
      "ams",
      "rater",
      "crm",
      "ecm",
      "comm",
      "carrier-summit",
      "carrier-coastal",
      "claims",
    ]) {
      expect(compose).toContain(`${svc}:`);
    }
  });

  it("exports representative task directories and manifest to a target directory", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "harbor-test-"));
    try {
      const res = await exportHarborTasks({ outDir: tempDir });
      expect(res.exportedTaskIds).toHaveLength(20);

      const sampleYaml = await readFile(
        join(tempDir, "tasks", "16-realistic-natural", "task.yaml"),
        "utf-8",
      );
      expect(sampleYaml).toContain('task_id: "16-realistic-natural"');

      const samplePy = await readFile(
        join(
          tempDir,
          "tasks",
          "16-realistic-natural",
          "tests",
          "test_outputs.py",
        ),
        "utf-8",
      );
      expect(samplePy).toContain('SCENARIO_ID = "16"');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
