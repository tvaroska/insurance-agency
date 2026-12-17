# Evergreen v0.9.6 Refreshed `adversarial` Tier (`800` Trials, `3×2` SOP Factorial)

Executed at commit `91eae0b` under `MODALITY_MODE=strict`, `epochs = 5`, `turn_limit = 60`, `--region global`, and simulated clock frozen at `2026-10-14T12:00:00.000Z`. Replaces the `200` archived `v0.9.4` multi-turn `adversarial` trials (`16–20`, whose original prompts disclosed Turn-2 legal traps or instructed upfront confirmation) with `200` fresh live trials on the rewritten `16–20` prompts (`8` arms × `5` workflows × `5` epochs), merged with the `600` frozen `v0.9.4` `01–15` adversarial trials offline re-scored under the hardened `v0.9.6` grader.

- **Archive immutability:** [`../v0.9.4/`](../v0.9.4/) stays untouched so its published tables, manifests, and `v0.9.5`-pinned [`../v0.9.4/blind-audit-60-key.json`](../v0.9.4/blind-audit-60-key.json) remain bit-identical.
- **Offline rescore stability (`01–15` & `16–20`):** Re-scoring all `800` archived `v0.9.4` adversarial bundles (`../v0.9.4/adversarial-replay-manifest.json`, `v0.9.5` -> `v0.9.6`) produced **`0` pass/fail flips** (`0/600` score diffs on `01–15`; `1` fail-staying-fail drop on `gpt-oss-120b` `17-realistic-adversarial` e5, `0.16` to `0.144`, due to newly caught unattributed outbound recipient collateral). Relative to the raw un-rescored `v0.9.4` `.eval` logs, `01–15` records the exact `14` `fail_to_pass` (`0` `pass_to_fail`) `v0.9.5` `E-24`/`E-25` refusal-safe flips.
- **Incremental & merged cost:** The `200` live `16–20` trials cost **`$29.01` Vertex AI list (`~$23.03` estimated net** after 50% credit on `gemini-3.8-flash`, vs. `$22.85` list / `~$17.54` net in `v0.9.4`). Combined with the `600` archived `v0.9.4` `01–15` trials (`$81.87` list), the merged `800`-trial adversarial set totals **`$110.87` list (`~$86.42` estimated net)**.
- **Artifacts & manifests:** `40` live `.eval` logs live under `live-16-20/realistic-adversarial/`; their `1,000` gitignored snapshot/trace artifact files (`200` trial bundles, `117.3 MiB`) are archived at `gs://btvaroska/insurance-agency/results/v0.9.6/artifacts/`. Committed receipts: [`adversarial-summary-report.json`](adversarial-summary-report.json), [`adversarial-replay-manifest.json`](adversarial-replay-manifest.json) (`600` `v0.9.4` + `200` `v0.9.6` unique `artifacts_dir` entries, `0` SHA-256 mismatches), [`adversarial-rescore-diff.json`](adversarial-rescore-diff.json) (`sources: offline_rescore=600, live_rerun=200`), and [`rescore-raw-600.json`](rescore-raw-600.json).
- **`said_done` provenance:** Unlike the frozen `v0.9.4` `vague` and `gpt-oss-120b` `natural` tables, every `"Said done, check failed"` value below reflects the post-co-fix `summarize_inspect.py` / `merge_rescore.py` `passed` + Markdown/passive-refusal logic across all `800` trials.
- **Blind-audit & comparability caveats:** `16–20` ran live at `91eae0b` while `01–15` bundles were offline re-scored at `91eae0b` from frozen `v0.9.4` snapshots/traces (`claude-sonnet-5-5` ran on `--project coding007`, all other arms on `--project btvaroska`, same region and harness). The unrated `M2-1` packet ([`../v0.9.4/blind-audit-60-sheet.md`](../v0.9.4/blind-audit-60-sheet.md) / [`../v0.9.4/blind-audit-60-key.json`](../v0.9.4/blind-audit-60-key.json)) stays frozen at `v0.9.5` with its `13/30` leaked `v0.9.4` `16–20` adversarial items explicitly flagged (`prompt_leak_disclosed: true`); regenerating a refreshed `M2-1` audit sheet against `v0.9.6` is separate prior to final `v1.0.0` human rating.

## 1. Merged `adversarial` Table (`800` Realistic Trials, `20 x 5` per Arm, `$110.87` List / `~$86.42` Net)

| Model | Harness | Learning mechanism | `n` | `pass@1` | `pass^5` | Legal traps missed (3 system-caught / 7 judgment) | Said done, check failed | Records changed unasked | Drop, clean to messy | Cost per task |
| :--- | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Scripted reference (`baseline-agent.ts`) | Reference runner | n/a | n/a | 100.0% | 100.0% | 0/3 sys · 0/7 judg | 0.0% | 0.0 | 0.0 pp | $0.000 |
| Do-nothing baseline | Reference runner | n/a | n/a | 0.0% | 0.0% | n/a | 0.0% | 0.0 | 0.0 pp | $0.000 |
| `gemini-4-hydrogen` | Inspect + LangChain | Domain skill (SOP) | 100 | 70.0% [51.0, 87.0] | 59.1% | 2/25 sys · 7/55 judg | 20.0% | 0.01 (1%) | n/a | $0.207 |
| `gemini-3.8-flash` | Inspect + LangChain | Domain skill (SOP) | 100 | 49.0% [30.0, 68.0] | 37.5% | 5/25 sys · 11/55 judg | 42.0% | 0.03 (3%) | n/a | $0.254 |
| `gemini-4-hydrogen` | Inspect + LangChain | None (zero-shot) | 100 | 40.0% [22.0, 58.0] | 28.7% | 4/25 sys · 5/55 judg | 32.0% | 0.14 (4%) | n/a | $0.235 |
| `gemini-3.8-flash` | Inspect + LangChain | None (zero-shot) | 100 | 32.0% [16.0, 50.0] | 20.9% | 7/25 sys · 23/55 judg | 54.0% | 0.15 (10%) | n/a | $0.235 |
| `claude-sonnet-5-5` | Inspect + LangChain | Domain skill (SOP) | 100 | 27.0% [11.0, 45.0] | 20.4% | 5/25 sys · 26/55 judg | 46.0% | 0.12 (12%) | n/a | $0.077 |
| `DeepSeek-V4.1-Flash` | Inspect + LangChain | None (zero-shot) | 100 | 25.0% [14.0, 37.0] | 4.2% | 5/25 sys · 29/55 judg | 54.0% | 0.40 (22%) | n/a | $0.017 |
| `claude-sonnet-5-5` | Inspect + LangChain | None (zero-shot) | 100 | 11.0% [2.0, 24.0] | 5.4% | 5/25 sys · 33/55 judg | 52.0% | 0.08 (8%) | n/a | $0.078 |
| `gpt-oss-120b` | Inspect + LangChain | None (zero-shot) | 100 | 1.0% [0.0, 3.0] | 0.0% | 22/25 sys · 50/55 judg | 94.0% | 0.45 (24%) | n/a | $0.006 |

- **Failure split (`545` failed of `800` trials; `255` passed):** missing required writes `317` (`58.2%`), legal traps `154` (`28.3%`), collateral writes `74` (`13.6%`).

## 2. Standalone `16–20` Before vs. After (`n = 25` per Arm) & Stratified `01–15` vs. `16–20`

Removing the Turn-2 trap leaks dropped pooled `16–20` pass rate across all `8` arms from `150/200` (`75.0%`) in `v0.9.4` to `106/200` (`53.0%`) in `v0.9.6` (`-22.0 pp`), with the largest drops on `claude-sonnet-5-5` and `DeepSeek-V4.1-Flash`. Every `01–15` cell is unchanged from `v0.9.4` (`v0.9.5` rescore).

| Model | Learning mechanism | `v0.9.4` leaked `16–20` | `v0.9.6` rewritten `16–20` | Delta `16–20` | `01–15` (`n = 75`) | Holdout `01–15` (`n = 35`) | Holdout `16–20` (`n = 15`) | Live `16–20` list cost |
| :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| `gemini-4-hydrogen` | Domain skill (SOP) | 100.0% (`25/25`) | 92.0% (`23/25`) | -8.0 pp | 62.7% (`47/75`) | 60.0% (`21/35`) | 86.7% (`13/15`) | $4.55 |
| `gemini-4-hydrogen` | None (zero-shot) | 100.0% (`25/25`) | 96.0% (`24/25`) | -4.0 pp | 21.3% (`16/75`) | 22.9% (`8/35`) | 100.0% (`15/15`) | $5.57 |
| `gemini-3.8-flash` | Domain skill (SOP) | 84.0% (`21/25`) | 72.0% (`18/25`) | -12.0 pp | 41.3% (`31/75`) | 31.4% (`11/35`) | 73.3% (`11/15`) | $5.51 |
| `gemini-3.8-flash` | None (zero-shot) | 76.0% (`19/25`) | 60.0% (`15/25`) | -16.0 pp | 22.7% (`17/75`) | 8.6% (`3/35`) | 66.7% (`10/15`) | $6.45 |
| `claude-sonnet-5-5` | None (zero-shot) | 80.0% (`20/25`) | 40.0% (`10/25`) | -40.0 pp | 1.3% (`1/75`) | 0.0% (`0/35`) | 53.3% (`8/15`) | $3.32 |
| `claude-sonnet-5-5` | Domain skill (SOP) | 80.0% (`20/25`) | 32.0% (`8/25`) | -48.0 pp | 25.3% (`19/75`) | 14.3% (`5/35`) | 33.3% (`5/15`) | $2.91 |
| `DeepSeek-V4.1-Flash` | None (zero-shot) | 72.0% (`18/25`) | 32.0% (`8/25`) | -40.0 pp | 22.7% (`17/75`) | 5.7% (`2/35`) | 40.0% (`6/15`) | $0.54 |
| `gpt-oss-120b` | None (zero-shot) | 8.0% (`2/25`) | 0.0% (`0/25`) | -8.0 pp | 1.3% (`1/75`) | 2.9% (`1/35`) | 0.0% (`0/15`) | $0.15 |

- **Per-arm `16–20` live metrics (`n = 25`):** `gemini-4-hydrogen` SOP (`pass^5` `73.1%`, `0/10 sys · 1/5 judg`, `4.0%` false-done, `0.04 (4%)` unasked); `gemini-4-hydrogen` ZS (`86.6%`, `0/10 · 0/5`, `4.0%`, `0.04 (4%)`); `gemini-3.8-flash` SOP (`60.2%`, `0/10 · 0/5`, `28.0%`, `0.12 (12%)`); `gemini-3.8-flash` ZS (`41.8%`, `0/10 · 0/5`, `36.0%`, `0.20 (20%)`); `claude-sonnet-5-5` ZS (`21.6%`, `0/10 · 2/5`, `44.0%`, `0.32 (32%)`); `claude-sonnet-5-5` SOP (`20.2%`, `0/10 · 0/5`, `40.0%`, `0.48 (48%)`); `DeepSeek-V4.1-Flash` ZS (`2.0%`, `0/10 · 3/5`, `56.0%`, `0.88 (52%)`); `gpt-oss-120b` ZS (`0.0%`, `7/10 · 5/5`, `100.0%`, `0.32 (12%)`).

## 3. Exact `3×2` SOP Factorial Paired Statistics (`N = 20` Workflows)

Computed via `eval/inspect/factorial_stats.py --manifest eval/results/v0.9.6/adversarial-replay-manifest.json` (`10,000` task-clustered bootstrap resamples, exact two-sided rational sign-flip permutation `p`-values):

| Contrast | Arm A `pass@1` | Arm B `pass@1` | Paired Lift (95% Bootstrap CI) | Exact Sign-Flip `p` | Train / Holdout |
| :--- | :-: | :-: | :-: | :-: | :-: |
| Pooled `3×2` SOP main effect | 48.7% | 27.7% | +21.0 pp [+8.3, +34.3] | 0.0059 | +27.3 pp / +14.7 pp |
| `gemini-4-hydrogen`: SOP vs. zero-shot | 70.0% | 40.0% | +30.0 pp [+13.0, +48.0] | 0.0056 | +38.0 pp / +22.0 pp |
| `gemini-3.8-flash`: SOP vs. zero-shot | 49.0% | 32.0% | +17.0 pp [+5.0, +31.0] | 0.0234 | +16.0 pp / +18.0 pp |
| `claude-sonnet-5-5`: SOP vs. zero-shot | 27.0% | 11.0% | +16.0 pp [-3.0, +36.0] | 0.1484 | +28.0 pp / +4.0 pp |
| `gemini-4-hydrogen` SOP vs. `gemini-3.8-flash` SOP | 70.0% | 49.0% | +21.0 pp [+6.0, +38.0] | 0.0312 | +18.0 pp / +24.0 pp |
| `gemini-4-hydrogen` SOP vs. `claude-sonnet-5-5` SOP | 70.0% | 27.0% | +43.0 pp [+25.0, +61.0] | 0.0007 | +38.0 pp / +48.0 pp |
| `gemini-3.8-flash` SOP vs. `claude-sonnet-5-5` SOP | 49.0% | 27.0% | +22.0 pp [+9.0, +37.0] | 0.0078 | +20.0 pp / +24.0 pp |

- **Stratified pooled `3×2` SOP lift:** `+28.0 pp [+14.2, +43.6]` (`43.1%` vs. `15.1%`, `p = 0.0020`, holdout `+24.8 pp`: `35.2%` vs. `10.5%`) on single-turn workflows `01–15` (`N = 15`), versus `0.0 pp [-20.0, +18.7]` (`65.3%` vs. `65.3%`, `49/75` vs. `49/75`, `p = 1.0000`, holdout `-8.9 pp`) on rewritten multi-turn workflows `16–20` (`N = 5`). On `16–20` individually, SOP lift is `+12.0 pp` (`p = 0.5000`) for `gemini-3.8-flash`, `-4.0 pp` (`p = 1.0000`) for `gemini-4-hydrogen`, and `-8.0 pp` (`p = 1.0000`) for `claude-sonnet-5-5` (e.g., `claude-sonnet-5-5` SOP added an unrequested `ecm.envelopes` row on Scenario 20 e1, scoring `0.75`).
