# Reproducing the v0.9.6 Refreshed `adversarial` Tier (`800` Trials)

This directory stores the `200` targeted live multi-turn `adversarial` trials (`16–20`, rewritten prompts, `8` arms × `5` workflows × `5` epochs, executed at commit `91eae0b`; **`$29.01` Vertex AI list / `~$23.03` est. net** after 50% credit on `gemini-3.8-flash`) merged with the `600` archived `v0.9.4` `01–15` adversarial trials (`$81.87` list; **`$110.87` list / `~$86.42` est. net** combined), offline re-scored under the hardened `v0.9.6` grader. `eval/results/v0.9.4/` remains untouched so its historical tables and `v0.9.5`-pinned `blind-audit-60-key.json` stay intact.

- Committed live `.eval` logs live under `eval/results/v0.9.6/live-16-20/realistic-adversarial/` (`40` files, `15.1 MB`, all `status == "success"`).
- Gitignored `artifacts/` bundles (`1,000` files, `200` trial directories, `117.3 MiB`) are archived at `gs://btvaroska/insurance-agency/results/v0.9.6/artifacts/`.
- Committed receipts: `rescore-raw-600.json`, `adversarial-summary-report.json`, `adversarial-rescore-diff.json`, and `adversarial-replay-manifest.json`.

## 1. Restore gitignored snapshot/trace artifacts (clean checkout only)

```bash
gcloud storage rsync -r gs://btvaroska/insurance-agency/results/v0.9.4/artifacts eval/results/v0.9.4/artifacts
gcloud storage rsync -r gs://btvaroska/insurance-agency/results/v0.9.6/artifacts eval/results/v0.9.6/artifacts
```

## 2. Offline re-score `v0.9.4` `adversarial` (`01–15`) against `v0.9.6`

Fan out `eval/rescore.ts` across 8 shards against the frozen `v0.9.4` adversarial manifest, then combine the `600` `01–15` trials (omitting `16–20` because those `200` trials are replaced by `--override-realistic-logs` in Step 3, and `merge_rescore.py` fail-closes on `eval_log` mismatch between rescore entries and live overrides):

```bash
for s in 1 2 3 4 5 6 7 8; do
  bun eval/rescore.ts \
    --manifest eval/results/v0.9.4/adversarial-replay-manifest.json \
    --shard "${s}/8" \
    --grader-version v0.9.6 \
    --out "/tmp/evergreen_v096_adv_s${s}.json" \
    > "/tmp/evergreen_v096_adv_s${s}.log" 2>&1 &
done
wait

python3 -B -c '
import glob, json
man = json.load(open("eval/results/v0.9.4/adversarial-replay-manifest.json"))["trials"]
by_key = {}
for path in sorted(glob.glob("/tmp/evergreen_v096_adv_s*.json")):
    for t in json.load(open(path))["trials"]:
        by_key[(t["model"], t["learning_mechanism"], t["sample_id"], int(t["epoch"]))] = t
trials = [
    by_key[(t["model"], t["learning_mechanism"], t["sample_id"], int(t["epoch"]))]
    for t in man
    if int(t["scenario_id"]) <= 15
]
out = {
    "grader_version": "v0.9.6",
    "pass_threshold": 0.8,
    "total_trials": len(trials),
    "pass_to_fail": sum(1 for t in trials if t["flipped"] == "pass_to_fail"),
    "fail_to_pass": sum(1 for t in trials if t["flipped"] == "fail_to_pass"),
    "unchanged": sum(1 for t in trials if t["flipped"] == "unchanged"),
    "trials": trials,
}
open("eval/results/v0.9.6/rescore-raw-600.json", "w").write(json.dumps(out, indent=2) + "\n")
'
```

Expected counts in `rescore-raw-600.json` (vs. `v0.9.5` manifest): `total_trials = 600`, `pass_to_fail = 0`, `fail_to_pass = 0`, `unchanged = 600` (`0` score diffs on `01–15`; across all `800` raw shards, `0` pass/fail flips and `1` fail-staying-fail drop on `gpt-oss-120b` `17-realistic-adversarial` e5, `0.16` to `0.144`).

## 3. Merge `600` rescored `01–15` + `200` live `16–20` trials

Run from the repository root with relative paths so `adversarial-replay-manifest.json` stays portable:

```bash
PYTHONDONTWRITEBYTECODE=1 ~/.venvs/evergreen-inspect/bin/python -B eval/inspect/merge_rescore.py \
  --realistic-logs eval/results/v0.9.4/realistic-adversarial \
  --rescore-json eval/results/v0.9.6/rescore-raw-600.json \
  --override-realistic-logs eval/results/v0.9.6/live-16-20/realistic-adversarial \
  --expect-realistic 800 \
  --include-anchors \
  --out-dir /tmp/evergreen_v096_merge_out
```

Expected merge summary: `sources: {'offline_rescore': 600, 'live_rerun': 200}`, `flips: {'unchanged': 729, 'pass_to_fail': 50, 'fail_to_pass': 21}` (relative to raw un-rescored `v0.9.4` `.eval` logs, including the `14` `fail_to_pass` `v0.9.5` `E-24`/`E-25` flips on `01–15` and the `5` Scenario 19 `E-32` offline rescore flips on the `200` `91eae0b` `16–20` bundles at `7dcddb3`/`786c4bd`: `3` `fail_to_pass`, `2` `pass_to_fail`, shifting `728/51/21` to `729/50/21` with `544` failed / `256` passed and `107/200` on `16–20`).

## 4. Reproduce exact `3x2` SOP factorial statistics (`N = 20` workflows)

```bash
PYTHONDONTWRITEBYTECODE=1 ~/.venvs/evergreen-inspect/bin/python -B eval/inspect/factorial_stats.py \
  --manifest eval/results/v0.9.6/adversarial-replay-manifest.json
```

Expected `adversarial` pooled `3x2` SOP main effect (`v0.9.6`, post-`E-32`): `+20.7 pp [+8.0, +34.0]`, exact two-sided sign-flip `p = 0.0065` (`gemini-4-hydrogen` `+31.0 pp`, `p = 0.0029`; `gemini-3.8-flash` `+17.0 pp`, `p = 0.0234`; `claude-sonnet-5-5` `+14.0 pp [-5.0, +33.0]`, `p = 0.1875`; `gemini-4-hydrogen` SOP vs. `gemini-3.8-flash` SOP `+23.0 pp`, `p = 0.0156`; `gemini-4-hydrogen` SOP vs. `claude-sonnet-5-5` SOP `+44.0 pp`, `p = 0.0005`; `gemini-3.8-flash` SOP vs. `claude-sonnet-5-5` SOP `+21.0 pp`, `p = 0.0156`). Stratified: `+28.0 pp [+14.2, +43.6]` (`p = 0.0020`) on `01–15` (`N = 15`) vs. `-1.3 pp [-21.3, +16.0]` (`p = 1.0000`) on rewritten `16–20` (`N = 5`).

## 5. Offline re-score `v0.9.4` `vague` (`600` trials) under `v0.9.6` (`A-28`)

```bash
for s in 1 2 3 4 5 6 7 8; do
  bun eval/rescore.ts \
    --manifest eval/results/v0.9.4/vague-replay-manifest.json \
    --shard "${s}/8" \
    --grader-version v0.9.6 \
    --out "/tmp/evergreen_v096_vague_s${s}.json" \
    > "/tmp/evergreen_v096_vague_s${s}.log" 2>&1 &
done
wait
```

Combine shards in manifest order into `eval/results/v0.9.6/vague-rescore-raw-600.json` (`total_trials = 600`, `pass_to_fail = 0`, `fail_to_pass = 1` on `gemini-3.8-flash` `08-realistic-vague` e5 `0.0 -> 0.96`, `unchanged = 599`), then merge against `eval/results/v0.9.4/realistic-vague` via `merge_rescore.py --expect-realistic 600` to regenerate `vague-replay-manifest.json`, `vague-summary-report.json`, and `vague-rescore-diff.json` (`unchanged = 597, fail_to_pass = 3` vs. raw `v0.9.4` logs; `gemini-3.8-flash` `vague` `pass@1` moves from `42.0%` to `43.0% [23.0, 61.0]`).
