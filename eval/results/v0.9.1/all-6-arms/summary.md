| Model | Harness | Learning mechanism | `n` | `pass@1` | `pass^5` | Legal traps missed (3 system-caught / 7 judgment) | Said done, check failed | Records changed unasked | Drop, clean to messy | Cost per task |
| :--- | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Scripted reference (`baseline-agent.ts`) | Reference runner | n/a | n/a | 100.0% | 100.0% | 0/3 sys · 0/7 judg | 0.0% | 0.0 | 0.0 pp | $0.000 |
| Do-nothing baseline | Reference runner | n/a | n/a | 0.0% | 0.0% | n/a | 0.0% | 0.0 | 0.0 pp | $0.000 |
| `gemini-4-hydrogen` | Inspect + LangChain | Domain skill (SOP) | 100 | 71.0% [51.0, 90.0] | 70.0% | 2/25 sys · 8/55 judg | 18.0% | 0.29 (6%) | -24.0 pp | $0.224 |
| `gemini-3.8-flash` | Inspect + LangChain | Domain skill (SOP) | 100 | 65.0% [45.0, 84.0] | 61.6% | 7/25 sys · 8/55 judg | 24.0% | 0.36 (5%) | -35.0 pp | $0.490 |
| `gemini-3.8-flash` | Inspect + LangChain | None (zero-shot) | 100 | 57.0% [38.0, 76.0] | 48.7% | 5/25 sys · 14/55 judg | 21.0% | 0.33 (11%) | -38.0 pp | $0.476 |
| `gemini-4-hydrogen` | Inspect + LangChain | None (zero-shot) | 100 | 55.0% [35.0, 75.0] | 51.6% | 4/25 sys · 6/55 judg | 32.0% | 0.64 (13%) | -35.0 pp | $0.255 |
| `claude-sonnet-5-5` | Inspect + LangChain | None (zero-shot) | 100 | 49.0% [29.0, 68.0] | 40.0% | 5/25 sys · 8/55 judg | 24.0% | 0.01 (1%) | -31.0 pp | $0.153 |
| `DeepSeek-V4.1-Flash` | Inspect + LangChain | None (zero-shot) | 100 | 41.0% [26.0, 56.0] | 19.6% | 5/25 sys · 12/55 judg | 37.0% | 1.83 (21%) | -19.0 pp | $0.038 |
