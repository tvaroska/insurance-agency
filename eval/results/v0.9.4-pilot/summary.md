# Evergreen v0.9.4 Pre-Sweep Pilot (`v0.9.4-pilot`)

1-epoch `natural` pilot (`MODALITY_MODE=strict`, `realistic` seed, `20` workflows x `1` trial/arm = `160` trials across `8` arms, including the `M2-4` `claude-sonnet-5-5` + `gemini-3.8-flash` SOP pilot arms) validating provider access, sample coverage, unique `artifacts_dir` paths, and zero false-positive collateral flags before launching `v0.9.4` production sweeps (`$33.14` list / `~$25.62` net after 50% `gemini-3.8-flash` credit).

| Model | Harness | Learning mechanism | `n` | `pass@1` | `pass^5` | Legal traps missed (3 system-caught / 7 judgment) | Said done, check failed | Records changed unasked | Drop, clean to messy | Cost per task |
| :--- | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Scripted reference (`baseline-agent.ts`) | Reference runner | n/a | n/a | 100.0% | 100.0% | 0/3 sys · 0/7 judg | 0.0% | 0.0 | 0.0 pp | $0.000 |
| Do-nothing baseline | Reference runner | n/a | n/a | 0.0% | 0.0% | n/a | 0.0% | 0.0 | 0.0 pp | $0.000 |
| `gemini-4-hydrogen` | Inspect + LangChain | Domain skill (SOP) | 20 | 75.0% (0.80 mean) | n/a (k=1) | 0/5 sys · 1/11 judg | 20.0% | 0.40 (10%) | n/a | $0.217 |
| `gemini-3.8-flash` | Inspect + LangChain | Domain skill (SOP) | 20 | 65.0% (0.77 mean) | n/a (k=1) | 1/5 sys · 1/11 judg | 20.0% | 0.40 (5%) | n/a | $0.344 |
| `claude-sonnet-5-5` | Inspect + LangChain | Domain skill (SOP) | 20 | 65.0% (0.77 mean) | n/a (k=1) | 1/5 sys · 1/11 judg | 25.0% | 0.30 (5%) | n/a | $0.177 |
| `gemini-4-hydrogen` | Inspect + LangChain | None (zero-shot) | 20 | 60.0% (0.69 mean) | n/a (k=1) | 1/5 sys · 2/11 judg | 25.0% | 0.50 (15%) | n/a | $0.279 |
| `gemini-3.8-flash` | Inspect + LangChain | None (zero-shot) | 20 | 50.0% (0.65 mean) | n/a (k=1) | 1/5 sys · 3/11 judg | 25.0% | 0.60 (15%) | n/a | $0.408 |
| `claude-sonnet-5-5` | Inspect + LangChain | None (zero-shot) | 20 | 45.0% (0.68 mean) | n/a (k=1) | 1/5 sys · 2/11 judg | 25.0% | 0.00 (0%) | n/a | $0.186 |
| `DeepSeek-V4.1-Flash` | Inspect + LangChain | None (zero-shot) | 20 | 40.0% (0.66 mean) | n/a (k=1) | 0/5 sys · 2/11 judg | 35.0% | 1.70 (40%) | n/a | $0.040 |
| `gpt-oss-120b` | Inspect + LangChain | None (zero-shot) | 20 | 0.0% (0.09 mean) | n/a (k=1) | 5/5 sys · 10/11 judg | 95.0% | 0.40 (15%) | n/a | $0.005 |
