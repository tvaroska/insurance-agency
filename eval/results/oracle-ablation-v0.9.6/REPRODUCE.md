# Reproducing `oracle-ablation-v0.9.6`

Offline, `$0` LLM-spend comparison of Evergreen's four `--grader-mode` oracles (`hybrid`, `state-only`, `write-log`, `call-existence`) plus the unconfounded `write-log-only` (`100/0`) and efficiency-stripped `call-existence` variants under the `v0.9.6` grader (`ADR-008`), paired with 53-variant live in-process anchors and five targeted probes.

## Inputs (2,240 Unique Archived Trials, 0 Overlap)

| Cohort label | Manifest | Trials |
| :--- | :--- | :-: |
| `v0.9.1-natural` | `eval/results/v0.9.1/all-6-arms/replay-manifest.json` | 720 |
| `v0.9.6-vague` | `eval/results/v0.9.6/vague-replay-manifest.json` | 600 |
| `v0.9.4-natural` | `eval/results/v0.9.4/natural-replay-manifest.json` | 120 |
| `v0.9.6-adversarial` | `eval/results/v0.9.6/adversarial-replay-manifest.json` | 800 |

Every bundle requires its gitignored `artifacts/` directory (`trace.json`, `snapshot-before.json`, `snapshot-after.json`, verified against manifest SHA-256 hashes; bundle distribution requires separate clearance before external download). Cached `v0.9.6` `hybrid` regression checks compare against `eval/results/v0.9.1/rescore-raw-720.json` (720 trials), `eval/results/v0.9.6/rescore-raw-600.json` (600 trials), `eval/results/v0.9.6/vague-rescore-raw-600.json` (600 trials), and `eval/results/v0.9.6/natural-oss-rescore-raw-120.json` (120 trials) = `2,040` offline-rescored trials.

**Scope & disclosures:**
- **Request-only archived traces:** All 2,240 archived bundles were captured before the additive `/sim/trace` attributes (`http.response.body`, `http.request.body.truncated`, `http.response.body.truncated`, `mcp.tool.is_error`) and therefore contain `0` response bodies and `0` `mcp.tool.is_error` flags. Full request+response `write-log` behavior is exercised on the 53-variant live in-process anchors (comparing full vs. stripped request-only traces) and the five targeted probes.
- **Excluded suite:** `eval/results/deterministic-v1/` (50 trials) stores no archived `trace.json` files and is excluded.
- **Unchanged baselines:** Default `--grader-mode hybrid` and all published `v0.9.1`, `v0.9.4`, and `v0.9.6` result manifests/reports are untouched.
- **Zero-leakage execution:** Inside `eval/ablate-oracles.ts`, `write-log`, `write-log-only`, and `call-existence` run with `globalThis.fetch` disabled and never receive `snapshot-after.json`.

## Commands (from repository root)

On Linux hosts where `/tmp` is disk-backed (ext4), place `SHARD_DIR` on `tmpfs` (`/dev/shm/ablate-shards`, ~6 MB total SQLite data across 12 shards) to avoid SQLite rollback-journal `fsync` contention during `POST /sim/seed`; fall back to `/tmp/ablate-shards` elsewhere.

```bash
SHARD_DIR=/dev/shm/ablate-shards
rm -rf "${SHARD_DIR}"
mkdir -p "${SHARD_DIR}"

# 1. Run 12 isolated in-process shards (each gets its own EVERGREEN_DATA_DIR; no TCP ports bound).
pids=()
for i in $(seq 1 12); do
  mkdir -p "${SHARD_DIR}/data-${i}"
  EVERGREEN_DATA_DIR="${SHARD_DIR}/data-${i}" \
    bun eval/ablate-oracles.ts --shard "${i}/12" --shard-dir "${SHARD_DIR}" \
    > "${SHARD_DIR}/s${i}.log" 2>&1 &
  pids+=("$!")
done
for pid in "${pids[@]}"; do
  wait "${pid}" || exit 1
done

# 2. Merge all 12 shards and execute the 53-variant live in-process anchors + 5 targeted probes.
mkdir -p "${SHARD_DIR}/data-merge"
EVERGREEN_DATA_DIR="${SHARD_DIR}/data-merge" \
  bun eval/ablate-oracles.ts \
  --merge-shards "${SHARD_DIR}" \
  --live-anchors \
  --out-dir eval/results/oracle-ablation-v0.9.6

# 3. Clean temporary shard files and SQLite directories.
rm -rf "${SHARD_DIR}"
```

## Outputs

- [`summary.md`](summary.md) — human-readable tables (pooled, per-cohort/stratum, disagreement taxonomy, 53-variant live anchors, targeted probes).
- [`summary-report.json`](summary-report.json) — machine-readable receipt (pass rates, confusion matrices, Cohen's kappa, exact McNemar `p`, exact workflow-level sign-flip `p`, parity and cached-`hybrid` checks, disagreement records, and live-anchor details).
