# Evergreen v0.9.4 Difficulty Curve (`vague`, `adversarial` 3×2 SOP Factorial) & OSS Floor (`1,520` Trials)

Executed under `MODALITY_MODE=strict`, simulated clock frozen at `2026-10-14T12:00:00.000Z`, and offline re-scored under the `v0.9.5` refusal-safe grader (`E-24`/`E-25`/`E-26`), extending the re-scored `natural` baseline in [`../v0.9.1/all-6-arms/`](../v0.9.1/all-6-arms/) across `vague` and `adversarial` tiers (`M2-2`), the `M2-4` 3-model `adversarial` SOP factorial (`claude-sonnet-5-5` + `gemini-3.8-flash` SOP), and the open-weight `gpt-oss-120b` suite (`E2`).

- **Production total (`1,520` trials):** `$217.20` Vertex AI list cost (`~$171.10` estimated net after 50% credit on `gemini-3.8-flash`). Combined with `v0.9.4-pilot` (`160` trials, `$33.14` list / `~$25.62` net): **`1,680` trials total at `$250.34` list (`~$196.72` net)** and `8,400` artifact files synced to `gs://btvaroska/insurance-agency/results/v0.9.4{,-pilot}/artifacts/`.
- **Per-tier manifests:** [`natural-replay-manifest.json`](natural-replay-manifest.json), [`vague-replay-manifest.json`](vague-replay-manifest.json), [`adversarial-replay-manifest.json`](adversarial-replay-manifest.json), and combined [`replay-manifest.json`](replay-manifest.json).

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

## 3. Open-Weight Floor `natural` (`120` Trials: `100` Realistic + `20` Clean Control, `$0.67` List)

| Model | Harness | Learning mechanism | `n` | `pass@1` | `pass^5` | Legal traps missed (3 system-caught / 7 judgment) | Said done, check failed | Records changed unasked | Drop, clean to messy | Cost per task |
| :--- | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| `gpt-oss-120b` | Inspect + LangChain | None (zero-shot) | 100 | 3.0% [0.0, 8.0] | 0.1% | 23/25 sys · 49/55 judg | 88.0% | 1.52 (7%) | -2.0 pp | $0.006 |
| `gpt-oss-120b` (`clean-natural`) | Inspect + LangChain | None (zero-shot) | 20 | 5.0% (0.16 mean) | n/a (k=1) | 5/5 sys · 4/4 judg | 90.0% | 0.00 (0%) | n/a | $0.004 |
