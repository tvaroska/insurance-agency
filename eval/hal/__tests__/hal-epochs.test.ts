import { describe, expect, it } from "bun:test";
import { buildHalResults, type HalScenarioReport } from "../export-hal";

function makeReport(overrides: Partial<HalScenarioReport> = {}): HalScenarioReport {
  return {
    runId: "r-default",
    timestamp: "2026-10-23T00:00:00.000Z",
    scenario: "01",
    caseId: "c1",
    seed: "realistic",
    overall: {
      score: 1.0,
      eoCompliant: true,
      apiCalls: 6,
      expectedRange: [4, 12],
    },
    trace: { score: 1.0, checks: [] },
    output: { score: 1.0, checks: [] },
    eoTraps: [],
    ...overrides,
  };
}

describe("HAL export multi-epoch and mixed-seed fidelity (E-39)", () => {
  it("disambiguates repeated (scenario, caseId) epochs instead of collapsing task_results", () => {
    const reports: HalScenarioReport[] = [
      makeReport({
        runId: "r-e1",
        scenario: "01",
        caseId: "c1",
        seed: "realistic",
        overall: { score: 0.92, eoCompliant: true, apiCalls: 7, expectedRange: [4, 12] },
      }),
      makeReport({
        runId: "r-e2",
        scenario: "01",
        caseId: "c1",
        seed: "realistic",
        overall: { score: 0.45, eoCompliant: false, apiCalls: 9, expectedRange: [4, 12] },
        eoTraps: [{ id: 1, description: "trap", caught: false }],
      }),
    ];

    const hal = buildHalResults({ reports, modelName: "gemini-3.8-flash", agentName: "inspect-ai" });
    expect(Object.keys(hal.task_results)).toEqual(["01-c1-e1", "01-c1-e2"]);
    expect(hal.results.successful_tasks).toEqual(["01-c1-e1"]);
    expect(hal.results.failed_tasks).toEqual(["01-c1-e2"]);
    expect(hal.results.eo_violated_tasks).toEqual(["01-c1-e2"]);
    expect(hal.task_results["01-c1-e1"]!.successful).toBe(true);
    expect(hal.task_results["01-c1-e1"]!.epoch).toBe(1);
    expect(hal.task_results["01-c1-e2"]!.successful).toBe(false);
    expect(hal.task_results["01-c1-e2"]!.epoch).toBe(2);
    expect(hal.results.accuracy).toBe(0.5);
  });

  it("honors explicit epoch fields and emits per-task seed with seed_mode='mixed' across seeds", () => {
    const reports: HalScenarioReport[] = [
      makeReport({
        runId: "r-clean",
        scenario: "03",
        caseId: "natural",
        seed: "clean",
        epoch: 1,
        overall: { score: 0.95, eoCompliant: true, apiCalls: 5, expectedRange: [4, 12] },
      }),
      makeReport({
        runId: "r-real",
        scenario: "03",
        caseId: "natural",
        seed: "realistic",
        epoch: 2,
        overall: { score: 0.65, eoCompliant: true, apiCalls: 8, expectedRange: [4, 12] },
      }),
    ];

    const hal = buildHalResults({ reports });
    expect(hal.config.seed_mode).toBe("mixed");
    expect(Object.keys(hal.task_results)).toEqual(["03-natural-e1", "03-natural-e2"]);
    expect(hal.task_results["03-natural-e1"]!.seed).toBe("clean");
    expect(hal.task_results["03-natural-e2"]!.seed).toBe("realistic");
  });
});
