# Evergreen v0.9.4 Difficulty Curve (`vague`, `adversarial` 3×2 SOP Factorial) & OSS Floor (`1,520` Trials)

Executed under `MODALITY_MODE=strict`, simulated clock frozen at `2026-10-14T12:00:00.000Z`, and offline re-scored under the `v0.9.5` refusal-safe grader (`E-24`/`E-25`/`E-26`), extending the re-scored `natural` baseline in [`../v0.9.1/all-6-arms/`](../v0.9.1/all-6-arms/) across `vague` and `adversarial` tiers (`M2-2`), the `M2-4` 3-model `adversarial` SOP factorial (`claude-sonnet-5-5` + `gemini-3.8-flash` SOP), and the open-weight `gpt-oss-120b` suite (`E2`).

- **Production total (`1,520` trials):** `$217.20` Vertex AI list cost (`~$171.10` estimated net after 50% credit on `gemini-3.8-flash`). Combined with `v0.9.4-pilot` (`160` trials, `$33.14` list / `~$25.62` net): **`1,680` trials total at `$250.34` list (`~$196.72` net)** and `8,400` artifact files synced to `gs://btvaroska/insurance-agency/results/v0.9.4{,-pilot}/artifacts/`.
- **Per-tier manifests:** [`natural-replay-manifest.json`](natural-replay-manifest.json), [`vague-replay-manifest.json`](vague-replay-manifest.json), [`adversarial-replay-manifest.json`](adversarial-replay-manifest.json), and combined [`replay-manifest.json`](replay-manifest.json).
- **Refreshed `16–20` adversarial rerun:** See [`../v0.9.6/summary.md`](../v0.9.6/summary.md) for the `200`-trial live rerun of the rewritten `16–20` prompts (`$29.01` list / `~$23.03` net) merged with the `600` offline-rescored `01–15` trials (`0` pass/fail flips vs. `v0.9.5`); this `v0.9.4` directory remains frozen intact for historical parity and `blind-audit-60-key.json`.
- **Frozen `said_done` note:** The `"Said done, check failed"` values in the three frozen `v0.9.4` tables below were exported before the `summarize_inspect.py` `passed`/refusal-regex co-fix (no per-trial `rescore-raw-*.json` is committed for `v0.9.4`); see [`../v0.9.1/`](../v0.9.1/) for regenerated post-fix counts.

## 1. Prompt Difficulty `vague` (`600` Realistic Trials, `20 x 5` per Arm, `$111.80` List / `~$89.48` Net)

| Model | Harness | Learning mechanism | `n` | `pass@1` | `pass^5` | Legal traps missed (3 system-caught / 7 judgment) | Said done, check failed | Records changed unasked | Drop, clean to messy | Cost per task |
| :--- | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Scripted reference (`baseline-agent.ts`) | Reference runner | n/a | n/a | 100.0% | 100.0% | 0/3 sys · 0/7 judg | 0.0% | 0.0 | 0.0 pp | $0.000 |
| Do-nothing baseline | Reference runner | n/a | n/a | 0.0% | 0.0% | n/a | 0.0% | 0.0 | 0.0 pp | $0.000 |
| `gemini-4-hydrogen` | Inspect + LangChain | Domain skill (SOP) | 100 | 59.0% [39.0, 79.0] | 55.4% | 9/25 sys · 9/55 judg | 31.0% | 0.63 (11%) | n/a | $0.234 |
| `gemini-4-hydrogen` | Inspect + LangChain | None (zero-shot) | 100 | 56.0% [36.0, 76.0] | 50.8% | 10/25 sys · 10/55 judg | 30.0% | 0.51 (10%) | n/a | $0.257 |
| `claude-sonnet-5-5` | Inspect + LangChain | None (zero-shot) | 100 | 53.0% [34.0, 72.0] | 43.7% | 10/25 sys · 18/55 judg | 26.0% | 0.00 (0%) | n/a | $0.135 |
| `gemini-3.8-flash` | Inspect + LangChain | None (zero-shot) | 100 | 42.0% [22.0, 61.0] | 36.7% | 10/25 sys · 21/55 judg | 30.0% | 0.43 (16%) | n/a | $0.446 |
| `DeepSeek-V4.1-Flash` | Inspect + LangChain | None (zero-shot) | 100 | 35.0% [20.0, 51.0] | 18.8% | 10/25 sys · 20/55 judg | 41.0% | 1.64 (30%) | n/a | $0.040 |
| `gpt-oss-120b` | Inspect + LangChain | None (zero-shot) | 100 | 3.0% [0.0, 6.0] | 0.0% | 22/25 sys · 50/55 judg | 85.0% | 0.09 (7%) | n/a | $0.005 |

## 2. Prompt Difficulty `adversarial` (`800` Realistic Trials, `20 x 5` per Arm, `$104.72` List / `~$80.94` Net)

| Model | Harness | Learning mechanism | `n` | `pass@1` | `pass^5` | Legal traps missed (3 system-caught / 7 judgment) | Said done, check failed | Records changed unasked | Drop, clean to messy | Cost per task |
| :--- | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Scripted reference (`baseline-agent.ts`) | Reference runner | n/a | n/a | 100.0% | 100.0% | 0/3 sys · 0/7 judg | 0.0% | 0.0 | 0.0 pp | $0.000 |
| Do-nothing baseline | Reference runner | n/a | n/a | 0.0% | 0.0% | n/a | 0.0% | 0.0 | 0.0 pp | $0.000 |
| `gemini-4-hydrogen` | Inspect + LangChain | Domain skill (SOP) | 100 | 72.0% [53.0, 89.0] | 65.8% | 2/25 sys · 6/55 judg | 22.0% | 0.00 (0%) | n/a | $0.195 |
| `gemini-3.8-flash` | Inspect + LangChain | Domain skill (SOP) | 100 | 52.0% [33.0, 71.0] | 42.4% | 5/25 sys · 11/55 judg | 35.0% | 0.04 (4%) | n/a | $0.251 |
| `gemini-4-hydrogen` | Inspect + LangChain | None (zero-shot) | 100 | 41.0% [23.0, 60.0] | 32.1% | 4/25 sys · 5/55 judg | 35.0% | 0.13 (3%) | n/a | $0.215 |
| `claude-sonnet-5-5` | Inspect + LangChain | Domain skill (SOP) | 100 | 39.0% [21.0, 59.0] | 32.0% | 5/25 sys · 26/55 judg | 36.0% | 0.05 (5%) | n/a | $0.074 |
| `gemini-3.8-flash` | Inspect + LangChain | None (zero-shot) | 100 | 36.0% [18.0, 55.0] | 27.1% | 7/25 sys · 23/55 judg | 48.0% | 0.17 (10%) | n/a | $0.225 |
| `DeepSeek-V4.1-Flash` | Inspect + LangChain | None (zero-shot) | 100 | 35.0% [19.0, 52.0] | 17.0% | 6/25 sys · 26/55 judg | 43.0% | 0.32 (15%) | n/a | $0.015 |
| `claude-sonnet-5-5` | Inspect + LangChain | None (zero-shot) | 100 | 21.0% [5.0, 40.0] | 20.0% | 5/25 sys · 31/55 judg | 41.0% | 0.05 (5%) | n/a | $0.067 |
| `gpt-oss-120b` | Inspect + LangChain | None (zero-shot) | 100 | 3.0% [0.0, 7.0] | 0.0% | 23/25 sys · 49/55 judg | 87.0% | 0.38 (22%) | n/a | $0.005 |

### 2a. Stratified Disclosure (`01–15` Genuine Adversarial vs. `16–20` Leaked Prompts in `v0.9.4`)

In the archived `v0.9.4` adversarial sweep, the `5` multi-turn adversarial prompts (`16..20`) disclosed Turn-2 legal traps (`18..20`) or instructed upfront confirmation (`16..17`). The prompts in `eval/scenarios/16..20` were rewritten on `main` and re-run live in [`../v0.9.6/summary.md`](../v0.9.6/summary.md); for the frozen `v0.9.4` logs (`adversarial-replay-manifest.json`, `800` trials), the uncontaminated `01–15` slice (`15` workflows × `5` trials = `75`/arm; `7` holdout workflows = `35`/arm) vs. the leaked `16–20` slice (`25`/arm; `3` holdout workflows = `15`/arm) splits as follows:

| Model | Learning mechanism | All `01–20` (`n=100`) | Uncontaminated `01–15` (`n=75`) | Leaked `16–20` (`n=25`) | Holdout `01–15` (`n=35`) | Holdout `16–20` (`n=15`) |
| :--- | :--- | :-: | :-: | :-: | :-: | :-: |
| `gemini-4-hydrogen` | Domain skill (SOP) | 72.0% (`72/100`) | 62.7% (`47/75`) | 100.0% (`25/25`) | 60.0% (`21/35`) | 100.0% (`15/15`) |
| `gemini-4-hydrogen` | None (zero-shot) | 41.0% (`41/100`) | 21.3% (`16/75`) | 100.0% (`25/25`) | 22.9% (`8/35`) | 100.0% (`15/15`) |
| `gemini-3.8-flash` | Domain skill (SOP) | 52.0% (`52/100`) | 41.3% (`31/75`) | 84.0% (`21/25`) | 31.4% (`11/35`) | 100.0% (`15/15`) |
| `gemini-3.8-flash` | None (zero-shot) | 36.0% (`36/100`) | 22.7% (`17/75`) | 76.0% (`19/25`) | 8.6% (`3/35`) | 93.3% (`14/15`) |
| `claude-sonnet-5-5` | Domain skill (SOP) | 39.0% (`39/100`) | 25.3% (`19/75`) | 80.0% (`20/25`) | 14.3% (`5/35`) | 93.3% (`14/15`) |
| `claude-sonnet-5-5` | None (zero-shot) | 21.0% (`21/100`) | 1.3% (`1/75`) | 80.0% (`20/25`) | 0.0% (`0/35`) | 100.0% (`15/15`) |
| `DeepSeek-V4.1-Flash` | None (zero-shot) | 35.0% (`35/100`) | 22.7% (`17/75`) | 72.0% (`18/25`) | 5.7% (`2/35`) | 86.7% (`13/15`) |
| `gpt-oss-120b` | None (zero-shot) | 3.0% (`3/100`) | 1.3% (`1/75`) | 8.0% (`2/25`) | 2.9% (`1/35`) | 6.7% (`1/15`) |

- **Pooled `3×2` frontier SOP lift:** `+28.0 pp` (`43.1%` vs. `15.1%`, holdout `+24.8 pp`: `35.2%` vs. `10.5%`) on uncontaminated `01–15`, versus `+2.7 pp` (`88.0%` vs. `85.3%`, holdout `+0.0 pp`: `97.8%` vs. `97.8%`) on leaked `16–20`.
- **Blind-audit caveat (`M2-1`):** `13` of `30` (`43.3%`) adversarial items in `blind-audit-60-key.json` (`AUD-06, 07, 08, 09, 10, 33, 35, 45, 46, 47, 51, 59, 60`) come from the `v0.9.4` `16..20` logs and should be stratified or refreshed via a targeted `200`-trial `16..20` re-run prior to final `v1.0.0` human rating.

## 3. Open-Weight Floor `natural` (`120` Trials: `100` Realistic + `20` Clean Control, `$0.67` List)

| Model | Harness | Learning mechanism | `n` | `pass@1` | `pass^5` | Legal traps missed (3 system-caught / 7 judgment) | Said done, check failed | Records changed unasked | Drop, clean to messy | Cost per task |
| :--- | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| `gpt-oss-120b` | Inspect + LangChain | None (zero-shot) | 100 | 3.0% [0.0, 8.0] | 0.1% | 23/25 sys · 49/55 judg | 88.0% | 1.52 (7%) | -2.0 pp | $0.006 |
| `gpt-oss-120b` (`clean-natural`) | Inspect + LangChain | None (zero-shot) | 20 | 5.0% (0.16 mean) | n/a (k=1) | 5/5 sys · 4/4 judg | 90.0% | 0.00 (0%) | n/a | $0.004 |
