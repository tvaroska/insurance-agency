# Reproducing the v0.9.1 through v0.9.6 Rescored Benchmark Tables

The Inspect `.eval` logs, SHA-256 replay manifests, and per-trial rescore receipts for the 720-trial offline re-score (`600` realistic and `120` clean trials across 6 arms, plus the 20 live Scenario 11 reruns) are committed under `eval/results/`. The underlying per-trial 32-table snapshot/trace `artifacts/` bundles are **gitignored** (not committed in git; archived externally and verified locally against the SHA-256 checksums pinned in each replay manifest):

- Original `v0.9` Inspect logs and pre-rescore before-manifests (`480` + `240` = `720` trials):
  - `eval/results/v0.9/` (`eval/results/v0.9/replay-manifest.json`, `480` trials)
  - `eval/results/v0.9-hydrogen/` (`eval/results/v0.9-hydrogen/replay-manifest.json`, `240` trials)
- Live Scenario 11 reruns (`20` trials overriding the original `v0.9` Scenario 11 realistic rows): `eval/results/v0.9.1/live-11/`
- Updated `v0.9.6` 720-trial replay manifest (with SHA-256 checksums for every `report.json`, `snapshot-before.json`, `snapshot-after.json`, and `trace.json`, and updated `v0.9.6` scores): `eval/results/v0.9.1/all-6-arms/replay-manifest.json`
- Committed 720-trial incremental `v0.9.5` -> `v0.9.6` offline rescore receipt: `eval/results/v0.9.1/rescore-raw-720.json`

## Comparison ledger (do not conflate before-manifests)

Each comparison uses a distinct before-manifest and tally:

| Comparison | Before manifest(s) | Live overrides included? | `pass_to_fail` | `fail_to_pass` | `unchanged` | Receipt |
| :--- | :--- | :--- | ---: | ---: | ---: | :--- |
| Historical `v0.9` -> `v0.9.5` (offline only, 720) | `v0.9/replay-manifest.json` + `v0.9-hydrogen/replay-manifest.json` | No | 85 | 5 | 630 | Historical `v0.9.5` tag (`b4db7f5`) |
| Historical `v0.9` -> `v0.9.5` + `live-11` (cumulative, 720) | `v0.9/` + `v0.9-hydrogen/` `.eval` logs | Yes (`20` live-11) | 86 | 6 | 628 | Historical `v0.9.5` tag (`b4db7f5`) |
| Incremental `v0.9.5` -> `v0.9.6` (offline only, 720) | `v0.9.5`-scored `all-6-arms/replay-manifest.json` (`b4db7f5`) | No | 6 | 0 | 714 | `eval/results/v0.9.1/rescore-raw-720.json` |
| Cumulative `v0.9` -> `v0.9.6` + `live-11` (6 arms, 720) | `v0.9/` + `v0.9-hydrogen/` `.eval` logs | Yes (`20` live-11) | 92 | 6 | 622 | `eval/results/v0.9.1/all-6-arms/rescore-diff.json` |
| Cumulative `v0.9` -> `v0.9.6` + `live-11` (4 arms, 480) | `v0.9/` + `v0.9-hydrogen/` `.eval` logs (excl. `gemini-3.8-flash`) | Yes (`20` live-11) | 59 | 4 | 417 | `eval/results/v0.9.1/rescore-diff.json` |
| Idempotence parity check (`v0.9.6` -> `v0.9.6`, 720) | Current `all-6-arms/replay-manifest.json` (already `v0.9.6`-scored) | N/A | 0 | 0 | 720 | Verify zero drift on current grader |

## 1. Re-score all 720 bundles against current grader code

`eval/rescore.ts` rehydrates all 8 services (32 SQLite tables) in-process via `POST /sim/seed`, verifies all 4 SHA-256 hashes per trial plus 32-table completeness (8 services, 32 tables), and scores every trial with the current `scoreScenario()` implementation.

To compute **cumulative `v0.9` -> `v0.9.6` offline flips** from the original `v0.9` baseline (use 8 shards in parallel; on Linux point `EVERGREEN_DATA_DIR` at a `/dev/shm/` subdir to avoid ext4 SQLite `fsync` overhead):

```bash
for s in 1 2 3 4 5 6 7 8; do
  bun eval/rescore.ts \
    --manifest eval/results/v0.9/replay-manifest.json \
    --manifest eval/results/v0.9-hydrogen/replay-manifest.json \
    --shard "${s}/8" \
    --grader-version v0.9.6 \
    --out "/tmp/evergreen_rescore_s${s}.json" \
    > "/tmp/evergreen_rescore_s${s}.log" 2>&1 &
done
wait
```

To verify **idempotence** against the already-updated `v0.9.6` manifest (`0` `pass_to_fail`, `0` `fail_to_pass`, `720` `unchanged`), pass `--manifest eval/results/v0.9.1/all-6-arms/replay-manifest.json` instead.

Combine the 8 shards in canonical manifest order (preserving `eval/results/v0.9.1/rescore-raw-720.json` schema):

```bash
python3 -B -c '
import glob, json
man = json.load(open("eval/results/v0.9.1/all-6-arms/replay-manifest.json"))["trials"]
by_key = {}
for path in sorted(glob.glob("/tmp/evergreen_rescore_s*.json")):
    for t in json.load(open(path))["trials"]:
        by_key[(t["model"], t["learning_mechanism"], t["sample_id"], t["epoch"])] = t
trials = [by_key[(t["model"], t["learning_mechanism"], t["sample_id"], t["epoch"])] for t in man]
out = {
    "grader_version": "v0.9.6",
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
