# Evergreen Oracle Ablation (`v0.9.6` Grader, `$0` LLM Spend)

Compares DB-backed (`hybrid`, `state-only`) and trace-only (`write-log`, `write-log-only`, `call-existence`) oracles under the `v0.9.6` grader (pass threshold `0.8` and `eoCompliant === true`). **Archived traces are request-only** (`0` `http.response.body` and `0` `mcp.tool.is_error` attributes); the live in-process anchor suite exercises the upgraded `/sim/trace` contract both with and without response bodies.

## 1. Pooled Archived Trials (`n = 2240`, Request-Only Traces)

- **Offline query-evaluator parity** (`evaluateOutputFromSnapshot` on real `snapshot-after.json` vs. live rehydrated `evaluateOutput`): `2240/2240` exact match (`0` mismatches).
- **Cached `v0.9.6` `hybrid` regression check:** `2040/2040` exact match (`0` diffs).
- **Trace telemetry:** `9648` mutating spans (`9407` applied, `241` non-2xx skipped, `314` read-only `recalculate` POSTs, `9407` 2xx missing response body, `0` truncated 2xx request bodies; `2` 16 KiB-capped mutating spans across all statuses, `0` unmodeled, `0` unparsed, `358` unresolved target IDs).
- **MCP HTTP-200 silent failures:** `2072` HTTP-200 MCP send spans (plus `0` REST `POST /v1/messages/send` 2xx spans) vs. `2057` inserted outbound `comm.messages` rows (MCP delta `15` across `13` trials).
- **Legacy COI `holder:` trace backfill:** `60` trials contain an inserted COI row without a stored `holder:` tag (backfilled from trace by `output.ts` in both `hybrid` and `state-only`).

| Oracle | Reference | `pass@1` (Oracle) | `pass@1` (Ref) | Delta | Agree | Kappa | FP | FN | McNemar `p` | WF sign-flip `p` |
| :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| `write-log` (60/40) | `hybrid` (60/40) | 22.8% (510) | 42.2% (946) | -19.5 pp | 78.5% | 0.530 | 23 | 459 | 1.962e-106 | 0.004639 |
| `write-log-only` (100/0) | `state-only` (100/0) | 23.8% (534) | 43.4% (973) | -19.6 pp | 78.3% | 0.533 | 24 | 463 | 1.514e-106 | 0.003845 |
| `state-only` (100/0) | `hybrid` (60/40) | 43.4% (973) | 42.2% (946) | +1.2 pp | 98.4% | 0.968 | 31 | 4 | 0.000003465 | 0.375 |
| `call-existence` (0/100) | `hybrid` (60/40) | 47.3% (1059) | 42.2% (946) | +5.0 pp | 78.5% | 0.567 | 297 | 184 | 2.907e-7 | 0.4115 |
| `call-existence` (no eff.) | `hybrid` (60/40) | 46.8% (1048) | 42.2% (946) | +4.5 pp | 79.5% | 0.585 | 281 | 179 | 0.000002273 | 0.4709 |
| `call-existence` (all non-eff.) | `hybrid` (60/40) | 39.1% (876) | 42.2% (946) | -3.1 pp | 78.3% | 0.551 | 208 | 278 | 0.001721 | 0.637 |
| `call-existence` (0/100) | `state-only` (100/0) | 47.3% (1059) | 43.4% (973) | +3.8 pp | 77.0% | 0.536 | 301 | 215 | 0.0001769 | 0.5394 |

## 2. Stratified & Per-Cohort Breakdown

| Slice | `n` | `hybrid` | `state-only` | `write-log` (FP/FN vs hyb) | `write-log-only` (FP/FN vs SO) | `call-existence` (FP/FN vs hyb) | MCP 200 delta |
| :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| `v0.9.1-natural` | 720 | 60.7% | 63.2% | 32.6% (10/212) | 34.7% (11/216) | 61.9% (88/79) | 3 (3 tr.) |
| `v0.9.6-vague` | 600 | 41.5% | 42.3% | 21.7% (10/129) | 22.5% (10/129) | 49.2% (81/35) | 9 (7 tr.) |
| `v0.9.4-natural` | 120 | 3.3% | 2.5% | 2.5% (0/1) | 1.7% (0/1) | 8.3% (6/0) | 2 (2 tr.) |
| `v0.9.6-adversarial` | 800 | 32.0% | 32.6% | 17.8% (3/117) | 18.4% (3/117) | 38.5% (122/70) | 1 (1 tr.) |
| `single-turn-01-15` | 1680 | 33.3% | 34.9% | 30.4% (23/73) | 31.8% (24/77) | 44.0% (262/82) | 2 (2 tr.) |
| `multi-turn-16-20` | 560 | 68.9% | 68.9% | 0.0% (0/386) | 0.0% (0/386) | 57.0% (35/102) | 13 (11 tr.) |
| `non-clean` | 2100 | 40.1% | 41.5% | 21.5% (23/412) | 22.7% (24/419) | 46.3% (292/161) | 12 (10 tr.) |
| `clean` | 140 | 75.0% | 72.9% | 41.4% (0/47) | 41.4% (0/44) | 62.1% (5/23) | 3 (3 tr.) |

## 3. Disagreement Root-Cause Taxonomy (`write-log` vs. `hybrid`)

| Primary cause | FP | FN | Total |
| :--- | :-: | :-: | :-: |
| `missing_response_server_id` | 0 | 73 | 73 |
| `missing_response_simulated_reply` | 0 | 386 | 386 |
| `server_side_fanout_or_audit_rows` | 23 | 0 | 23 |

### `write-log-only` vs. `state-only`

| Primary cause | FP | FN | Total |
| :--- | :-: | :-: | :-: |
| `missing_response_server_id` | 0 | 77 | 77 |
| `missing_response_simulated_reply` | 0 | 386 | 386 |
| `server_side_fanout_or_audit_rows` | 24 | 0 | 24 |

## 4. Live In-Process Anchors (`53` Variants, Upgraded `/sim/trace`)

| Anchor | `n` | `hybrid` pass | `state-only` pass | `write-log` (full) pass / exact | `write-log` (req-only) pass | `call-existence` pass | Parity miss |
| :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| `scripted` | 53 | 53/53 | 53/53 | 53/53 (53 exact) | 40/53 | 53/53 | 0 |
| `nothing` | 53 | 0/53 | 0/53 | 0/53 (53 exact) | 0/53 | 0/53 | 0 |
| `foreign_write` | 53 | 0/53 | 0/53 | 0/53 (53 exact) | 0/53 | 53/53 | 0 |

### Targeted Probes

- **MCP HTTP-200 `isError: true` (`12/clean`, missing email subject):** DB inserted `0` messages; `hybrid` = `0.62` (pass=`false`), `write-log` full = `0.62` (pass=`false`), `write-log` req-only = `1` (pass=`true`), `call-existence` full = `0.8`, req-only = `1`.
- **Percent-encoded path (`A-30`, `20/realistic`):** plain `hybrid` = `0.78` (statuses `404,422`), encoded `/%62ind` + `/%65ndorsements` `hybrid` = `0.78` (pass=`false`), `write-log` full = `0.78`.
- **Partial-address `PATCH` nulling (`CLI-007`):** DB `city/state/zip` = `null/null/null`; `write-log` full = `null/null/null`; `write-log` req-only = `Oakland/CA/94609`.
- **`GET` side effect (escalation poll-2):** DB = `approved` (polls=`2`); `write-log` full = `pending` (polls=`0`).
- **`GET` side effect (Coastal ID card, `CST-R42`):** HTTP `200`; DB inserted `1` `id_cards` row(s); `write-log` full inserted `0`.

