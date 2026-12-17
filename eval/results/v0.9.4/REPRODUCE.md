# Reproducing the v0.9.4 Difficulty Curve & 3x2 SOP Factorial Under v0.9.5

This directory stores the `1,520` live production trials (`vague`: `600`, `adversarial` `3x2` SOP factorial + OSS/DeepSeek: `800`, `gpt-oss-120b` `natural`/`clean`: `120`; `$217.20` Vertex AI list / `~$171.10` est. net) paired with the `160`-trial pre-sweep pilot in `eval/results/v0.9.4-pilot/` (`$33.14` list / `~$25.62` est. net; **`1,680` trials total, `$250.34` list / `~$196.72` est. net**), offline re-scored under the hardened `v0.9.5` grader (`E-24`/`E-25`/`E-26`).

- Committed `.eval` logs live under `eval/results/v0.9.4/{realistic-vague,realistic-adversarial,realistic-natural,clean-natural}/` and `eval/results/v0.9.4-pilot/realistic-natural/`.
- Gitignored `artifacts/` bundles (`8,400` files across `v0.9.4` and `v0.9.4-pilot`) are archived at `gs://btvaroska/insurance-agency/results/v0.9.4/artifacts/` and `gs://btvaroska/insurance-agency/results/v0.9.4-pilot/artifacts/`.
- Committed manifests: `vague-replay-manifest.json`, `adversarial-replay-manifest.json`, `natural-replay-manifest.json`, and combined `replay-manifest.json`.

## 1. Restore gitignored snapshot/trace artifacts (clean checkout only)

```bash
gcloud storage rsync -r gs://btvaroska/insurance-agency/results/v0.9.4/artifacts eval/results/v0.9.4/artifacts
gcloud storage rsync -r gs://btvaroska/insurance-agency/results/v0.9.4-pilot/artifacts eval/results/v0.9.4-pilot/artifacts
```

## 2. Offline re-score `vague` (`600`) and `adversarial` (`800`) against `v0.9.5`

Use 8 shards in parallel against the committed tier manifest:

```bash
for tier in vague adversarial; do
  for s in 1 2 3 4 5 6 7 8; do
    bun eval/rescore.ts \
      --manifest "eval/results/v0.9.4/${tier}-replay-manifest.json" \
      --shard "${s}/8" \
      --grader-version v0.9.5 \
      --out "/tmp/evergreen_${tier}_s${s}.json" \
      > "/tmp/evergreen_${tier}_s${s}.log" 2>&1 &
  done
  wait
done
```

Merge shards per tier using `eval/inspect/merge_rescore.py` (clean controls are optional for `vague` and `adversarial`):

```bash
~/.venvs/evergreen-inspect/bin/python -B eval/inspect/merge_rescore.py \
  --realistic-logs eval/results/v0.9.4/realistic-vague \
  --rescore-json /tmp/evergreen_vague_s*.json \
  --expect-realistic 600 \
  --include-anchors \
  --out-dir /tmp/evergreen_vague_out

~/.venvs/evergreen-inspect/bin/python -B eval/inspect/merge_rescore.py \
  --realistic-logs eval/results/v0.9.4/realistic-adversarial \
  --rescore-json /tmp/evergreen_adversarial_s*.json \
  --expect-realistic 800 \
  --include-anchors \
  --out-dir /tmp/evergreen_adversarial_out
```

## 3. Reproduce exact `3x2` SOP factorial statistics (`N = 20` workflows)

```bash
~/.venvs/evergreen-inspect/bin/python -B eval/inspect/factorial_stats.py \
  --manifest eval/results/v0.9.4/adversarial-replay-manifest.json

~/.venvs/evergreen-inspect/bin/python -B eval/inspect/factorial_stats.py \
  --manifest eval/results/v0.9.4/vague-replay-manifest.json
```

Expected `adversarial` pooled `3x2` SOP main effect (`v0.9.5`): `+21.7 pp [+10.7, +34.3]`, exact two-sided sign-flip `p = 0.0010` (`gemini-4-hydrogen` `+31.0 pp`, `p = 0.0020`; `gemini-3.8-flash` `+16.0 pp`, `p = 0.0156`; `claude-sonnet-5-5` `+18.0 pp`, `p = 0.0625`; `gemini-4-hydrogen` SOP vs. `gemini-3.8-flash` SOP `+20.0 pp`, `p = 0.0312`). **Stratification caveat:** in this archived `v0.9.4` sweep, multi-turn workflows `16–20` disclosed their legal traps or instructed upfront confirmation (pooled `3x2` SOP lift is `+28.0 pp` on un-leaked workflows `01–15` vs. `+2.7 pp` on `16–20`; see `summary.md`). Workflows `16–20` adversarial prompts were rewritten and re-run live (`200` trials, `$29.01` list / `~$23.03` net) in [`../v0.9.6/summary.md`](../v0.9.6/summary.md) (merged with `600` offline-rescored `01–15` trials); this directory stays frozen intact.
