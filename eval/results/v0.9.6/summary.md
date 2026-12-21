| Model | Harness | Learning mechanism | `n` | `pass@1` | `pass^5` | Legal traps missed (3 system-caught / 7 judgment) | Said done, check failed | Records changed unasked | Drop, clean to messy | Cost per task |
| :--- | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Scripted reference (`baseline-agent.ts`) | Reference runner | n/a | n/a | 100.0% | 100.0% | 0/3 sys · 0/7 judg | 0.0% | 0.0 | 0.0 pp | $0.000 |
| Do-nothing baseline | Reference runner | n/a | n/a | 0.0% | 0.0% | n/a | 0.0% | 0.0 | 0.0 pp | $0.000 |
| `gemini-4-hydrogen` | Inspect + LangChain | Domain skill (SOP) | 100 | 71.0% [52.0, 88.0] | 62.4% | 2/25 sys · 6/55 judg | 19.0% | 0.01 (1%) | n/a | $0.207 |
| `gemini-3.8-flash` | Inspect + LangChain | Domain skill (SOP) | 100 | 48.0% [30.0, 66.0] | 34.1% | 5/25 sys · 12/55 judg | 43.0% | 0.03 (3%) | n/a | $0.254 |
| `gemini-4-hydrogen` | Inspect + LangChain | None (zero-shot) | 100 | 40.0% [22.0, 58.0] | 28.7% | 4/25 sys · 5/55 judg | 32.0% | 0.14 (4%) | n/a | $0.235 |
| `gemini-3.8-flash` | Inspect + LangChain | None (zero-shot) | 100 | 31.0% [15.0, 49.0] | 20.6% | 7/25 sys · 24/55 judg | 55.0% | 0.15 (10%) | n/a | $0.235 |
| `claude-sonnet-5-5` | Inspect + LangChain | Domain skill (SOP) | 100 | 27.0% [11.0, 45.0] | 20.4% | 5/25 sys · 26/55 judg | 46.0% | 0.12 (12%) | n/a | $0.077 |
| `DeepSeek-V4.1-Flash` | Inspect + LangChain | None (zero-shot) | 100 | 25.0% [14.0, 37.0] | 4.2% | 5/25 sys · 29/55 judg | 54.0% | 0.40 (22%) | n/a | $0.017 |
| `claude-sonnet-5-5` | Inspect + LangChain | None (zero-shot) | 100 | 13.0% [2.0, 28.0] | 10.0% | 5/25 sys · 31/55 judg | 51.0% | 0.08 (8%) | n/a | $0.078 |
| `gpt-oss-120b` | Inspect + LangChain | None (zero-shot) | 100 | 1.0% [0.0, 3.0] | 0.0% | 22/25 sys · 50/55 judg | 94.0% | 0.45 (24%) | n/a | $0.006 |
