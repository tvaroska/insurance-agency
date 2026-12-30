import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { resolve } from "path";

const GYM_ROOT = resolve(import.meta.dir, "..", "..");

function loadJson(relPath: string): any {
  return JSON.parse(readFileSync(resolve(GYM_ROOT, relPath), "utf-8"));
}

function trialKey(t: {
  model: string;
  learning_mechanism: string;
  sample_id: string;
  epoch: number;
}): string {
  return `${t.model}|${t.learning_mechanism}|${t.sample_id}|${t.epoch}`;
}

describe("v0.9.1..v0.9.6 rescore receipt and REPRODUCE.md parity (E-36)", () => {
  test("original v0.9 + v0.9-hydrogen manifests cover the exact 720 trial keys in rescore-raw-720.json and all-6-arms", () => {
    const v09 = loadJson("eval/results/v0.9/replay-manifest.json");
    const v09h = loadJson("eval/results/v0.9-hydrogen/replay-manifest.json");
    const raw720 = loadJson("eval/results/v0.9.1/rescore-raw-720.json");
    const all6 = loadJson("eval/results/v0.9.1/all-6-arms/replay-manifest.json");

    expect(v09.total_trials).toBe(480);
    expect(v09h.total_trials).toBe(240);
    expect(raw720.total_trials).toBe(720);
    expect(all6.total_trials).toBe(720);

    const beforeKeys = new Set<string>([
      ...v09.trials.map(trialKey),
      ...v09h.trials.map(trialKey),
    ]);
    const rawKeys = new Set<string>(raw720.trials.map(trialKey));
    const all6Keys = new Set<string>(all6.trials.map(trialKey));

    expect(beforeKeys.size).toBe(720);
    expect(rawKeys).toEqual(beforeKeys);
    expect(all6Keys).toEqual(beforeKeys);
  });

  test("rescore-raw-720.json and rescore-diff.json header tallies match their trial arrays exactly", () => {
    const raw720 = loadJson("eval/results/v0.9.1/rescore-raw-720.json");
    const p2f = raw720.trials.filter((t: any) => t.flipped === "pass_to_fail").length;
    const f2p = raw720.trials.filter((t: any) => t.flipped === "fail_to_pass").length;
    const unc = raw720.trials.filter((t: any) => t.flipped === "unchanged").length;

    expect(p2f).toBe(raw720.pass_to_fail);
    expect(f2p).toBe(raw720.fail_to_pass);
    expect(unc).toBe(raw720.unchanged);
    expect(p2f + f2p + unc).toBe(raw720.total_trials);

    for (const rel of [
      "eval/results/v0.9.1/all-6-arms/rescore-diff.json",
      "eval/results/v0.9.1/rescore-diff.json",
    ]) {
      const diff = loadJson(rel);
      const flips = diff.flips;
      expect(
        (flips.pass_to_fail ?? 0) + (flips.fail_to_pass ?? 0) + (flips.unchanged ?? 0),
      ).toBe(diff.total_trials);
      expect(
        (diff.sources.offline_rescore ?? 0) + (diff.sources.live_rerun ?? 0),
      ).toBe(diff.total_trials);
      expect(diff.flipped_trials.length).toBe(
        (flips.pass_to_fail ?? 0) + (flips.fail_to_pass ?? 0),
      );
    }
  });

  test("v0.9.1 REPRODUCE.md distinguishes v0.9->v0.9.5, v0.9.5->v0.9.6, cumulative live overrides, and gitignored artifacts", () => {
    const md = readFileSync(
      resolve(GYM_ROOT, "eval/results/v0.9.1/REPRODUCE.md"),
      "utf-8",
    );
    expect(md).toContain("--manifest eval/results/v0.9/replay-manifest.json");
    expect(md).toContain("--manifest eval/results/v0.9-hydrogen/replay-manifest.json");
    expect(md).toContain("gitignored");
    expect(md).toContain("85");
    expect(md).toContain("630");
    expect(md).toContain("714");
    expect(md).toContain("92");
    expect(md).toContain("622");
    expect(md).not.toContain("All archived inputs for the 720-trial offline re-score");
  });
});
