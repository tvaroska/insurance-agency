# Reproducing the v0.9.1 through v0.9.5 Rescored Benchmark Tables

All archived inputs for the 720-trial offline re-score (`600` realistic and `120` clean trials across 6 arms, plus the 20 live Scenario 11 reruns) are committed under `eval/results/` in this repository:

- Original archived logs and 32-table pre/post snapshots: `eval/results/v0.9/` and `eval/results/v0.9-hydrogen/`
- Live Scenario 11 reruns and updated artifacts: `eval/results/v0.9.1/live-11/` and `eval/results/v0.9.1/artifacts/`
- Canonical 720-trial manifest (with SHA-256 checksums for every `report.json`, `snapshot-before.json`, `snapshot-after.json`, and `trace.json`): `eval/results/v0.9.1/all-6-arms/replay-manifest.json`
- Committed 720-trial per-trial rescore output (`v0.9.5`): `eval/results/v0.9.1/rescore-raw-720.json` (`85` `pass_to_fail`, `5` `fail_to_pass`, `630` `unchanged`; combined with the 20 live Scenario 11 reruns in `all-6-arms/rescore-diff.json`: `86` / `6` / `628`)

## 1. Re-score all 720 bundles against current grader code

`eval/rescore.ts` rehydrates all 8 services (32 SQLite tables) in-process via `POST /sim/seed`, verifies all 4 SHA-256 hashes per trial plus 32-table completeness (8 services, 32 tables), and scores every trial with the current `scoreScenario()` implementation. Use 8 shards in parallel (`~5 min` vs `>35 min` serial):

```bash
for s in 1 2 3 4 5 6 7 8; do
  bun eval/rescore.ts \
    --manifest eval/results/v0.9.1/all-6-arms/replay-manifest.json \
    --shard "${s}/8" \
    --grader-version v0.9.5 \
    --out "/tmp/evergreen_rescore_s${s}.json" \
    > "/tmp/evergreen_rescore_s${s}.log" 2>&1 &
done
wait

python3 -B -c '
import glob, json
man = json.load(open("eval/results/v0.9.1/all-6-arms/replay-manifest.json"))["trials"]
by_key = {}
for path in sorted(glob.glob("/tmp/evergreen_rescore_s*.json")):
    for t in json.load(open(path))["trials"]:
        by_key[(t["model"], t["learning_mechanism"], t["sample_id"], t["epoch"])] = t
trials = [by_key[(t["model"], t["learning_mechanism"], t["sample_id"], t["epoch"])] for t in man]
out = {
    "grader_version": "v0.9.5",
    "pass_threshold": 0.8,
    "total_trials": len(trials),
    "pass_to_fail": sum(1 for t in trials if t["flipped"] == "pass_to_fail"),
    "fail_to_pass": sum(1 for t in trials if t["flipped"] == "fail_to_pass"),
    "unchanged": sum(1 for t in trials if t["flipped"] == "unchanged"),
    "trials": trials,
}
open("eval/results/v0.9.1/rescore-raw-720.json", "w").write(json.dumps(out, indent=2) + "\n")
'
```

## 2. Reproduce the 480-trial 4-arm table and failure split

Activate your Inspect Python environment (e.g. `eval/inspect/requirements.txt`) and pass `-B` (`PYTHONDONTWRITEBYTECODE=1`) so `__pycache__/` directories are not created inside the repo:

```bash
python3 -B eval/inspect/merge_rescore.py \
  --realistic-logs eval/results/v0.9/realistic-natural eval/results/v0.9-hydrogen/realistic-natural \
  --clean-logs eval/results/v0.9/clean-natural eval/results/v0.9-hydrogen/clean-natural \
  --rescore-json eval/results/v0.9.1/rescore-raw-720.json \
  --override-realistic-logs eval/results/v0.9.1/live-11/realistic-natural \
  --exclude-models google/gemini-3.8-flash \
  --expect-realistic 400 \
  --expect-clean 80 \
  --include-anchors \
  --sync-blind-audit-key eval/results/v0.9.1/blind-audit-60-key.json \
  --out-dir eval/results/v0.9.1
```

## 3. Reproduce the 720-trial 6-arm table (`all-6-arms/`)

```bash
python3 -B eval/inspect/merge_rescore.py \
  --realistic-logs eval/results/v0.9/realistic-natural eval/results/v0.9-hydrogen/realistic-natural \
  --clean-logs eval/results/v0.9/clean-natural eval/results/v0.9-hydrogen/clean-natural \
  --rescore-json eval/results/v0.9.1/rescore-raw-720.json \
  --override-realistic-logs eval/results/v0.9.1/live-11/realistic-natural \
  --expect-realistic 600 \
  --expect-clean 120 \
  --include-anchors \
  --out-dir eval/results/v0.9.1/all-6-arms
```
