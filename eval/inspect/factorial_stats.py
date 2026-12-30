"""Reproducible 3x2 SOP factorial and paired-workflow statistics for Evergreen manifests (E-30).

Computes paired task-level (N = 20 workflows) SOP lifts, pooled main effects,
train/holdout splits, and pairwise model comparisons with deterministic
task-clustered bootstrap 95% CIs and exact two-sided sign-flip permutation
p-values directly from committed replay manifests.

Usage:
  python3 -B eval/inspect/factorial_stats.py
  python3 -B eval/inspect/factorial_stats.py --manifest eval/results/v0.9.4/adversarial-replay-manifest.json --json-out /tmp/factorial.json
"""

from __future__ import annotations

import argparse
from fractions import Fraction
import json
import math
import random
from collections import defaultdict
from dataclasses import asdict, dataclass
from itertools import combinations
from pathlib import Path
from typing import Any, Sequence

from release_index import (
    GYM_ROOT,
    default_factorial_manifest,
    validate_manifest_revisions,
)

DEFAULT_MANIFEST = default_factorial_manifest()

TRAIN_SCENARIOS: tuple[str, ...] = ("01", "02", "04", "06", "08", "09", "12", "14", "16", "18")
HOLDOUT_SCENARIOS: tuple[str, ...] = ("03", "05", "07", "10", "11", "13", "15", "17", "19", "20")
SINGLE_TURN_SCENARIOS: tuple[str, ...] = tuple(f"{i:02d}" for i in range(1, 16))
MULTI_TURN_SCENARIOS: tuple[str, ...] = tuple(f"{i:02d}" for i in range(16, 21))

SOP_LABEL = "Domain skill (SOP)"
ZS_LABEL = "None (zero-shot)"


def parse_scenario_filter(spec: str | None) -> tuple[str, ...] | None:
    """Parse `--scenarios` specs like `'01-15'`, `'16-20'`, or `'01,03,16-19'`."""
    if spec is None or not spec.strip():
        return None
    out: list[str] = []
    seen: set[str] = set()
    for token in spec.split(","):
        tok = token.strip()
        if not tok:
            continue
        if "-" in tok:
            parts = tok.split("-", 1)
            lo, hi = int(parts[0].strip()), int(parts[1].strip())
            if lo > hi:
                raise ValueError(f"Invalid scenario range: {tok!r}")
            for i in range(lo, hi + 1):
                sid = f"{i:02d}"
                if sid not in seen:
                    seen.add(sid)
                    out.append(sid)
        else:
            sid = f"{int(tok):02d}"
            if sid not in seen:
                seen.add(sid)
                out.append(sid)
    return tuple(out) if out else None


@dataclass(frozen=True)
class PairedEffect:
    label: str
    n_workflows: int
    arm_a_pass_at_1: float
    arm_b_pass_at_1: float
    diff_pp: float
    ci95_pp: list[float]
    exact_p_value: float
    train_diff_pp: float | None = None
    holdout_diff_pp: float | None = None


def paired_bootstrap_ci95(
    diffs: Sequence[float],
    *,
    n_resamples: int = 10_000,
    seed: int = 20261204,
) -> list[float]:
    """Deterministic task-clustered percentile bootstrap 95% CI on paired differences."""
    n = len(diffs)
    if n == 0:
        return [0.0, 0.0]
    if n == 1:
        v = round(diffs[0], 4)
        return [v, v]
    rng = random.Random(seed)
    vals = list(diffs)
    means = sorted(sum(rng.choices(vals, k=n)) / n for _ in range(n_resamples))
    lo = means[int(0.025 * (n_resamples - 1))]
    hi = means[int(0.975 * (n_resamples - 1))]
    return [round(lo, 4), round(hi, 4)]


def exact_sign_flip_pvalue(diffs: Sequence[float], *, max_denominator: int = 10_000) -> float:
    """Exact two-sided paired sign-flip permutation p-value via exact rational integer DP.

    Converts finite floats to exact Fractions (preserving thirds/fifteenths from
    3-model pooled averages without base-10 rounding drift), lifts them onto their
    common denominator, and runs integer DP over non-zero magnitudes (zeros cancel
    identically from numerator and denominator).
    """
    fracs = [Fraction(d).limit_denominator(max_denominator) for d in diffs]
    common_den = math.lcm(*(f.denominator for f in fracs)) if fracs else 1
    scaled = [int(f * common_den) for f in fracs]
    obs_abs = abs(sum(scaled))
    if obs_abs == 0:
        return 1.0
    weights = [abs(x) for x in scaled if x != 0]
    if not weights:
        return 1.0

    dist: dict[int, int] = {0: 1}
    for w in weights:
        nxt: dict[int, int] = defaultdict(int)
        for total, count in dist.items():
            nxt[total + w] += count
            nxt[total - w] += count
        dist = nxt

    extreme = sum(count for total, count in dist.items() if abs(total) >= obs_abs)
    return round(extreme / (1 << len(weights)), 6)


def _mean(values: Sequence[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def _short_model_name(model_id: str) -> str:
    return model_id.rsplit("/", 1)[-1]


def _build_paired_effect(
    label: str,
    scenarios: Sequence[str],
    rates_a: dict[str, float],
    rates_b: dict[str, float],
    *,
    n_resamples: int,
    seed: int,
) -> PairedEffect:
    diffs = [rates_a[s] - rates_b[s] for s in scenarios]
    ci = paired_bootstrap_ci95(diffs, n_resamples=n_resamples, seed=seed)
    p_val = exact_sign_flip_pvalue(diffs)

    train_ids = [s for s in scenarios if s in TRAIN_SCENARIOS]
    holdout_ids = [s for s in scenarios if s in HOLDOUT_SCENARIOS]
    train_diff = (
        round(_mean([rates_a[s] - rates_b[s] for s in train_ids]) * 100.0, 2)
        if train_ids
        else None
    )
    holdout_diff = (
        round(_mean([rates_a[s] - rates_b[s] for s in holdout_ids]) * 100.0, 2)
        if holdout_ids
        else None
    )

    return PairedEffect(
        label=label,
        n_workflows=len(scenarios),
        arm_a_pass_at_1=round(_mean([rates_a[s] for s in scenarios]), 4),
        arm_b_pass_at_1=round(_mean([rates_b[s] for s in scenarios]), 4),
        diff_pp=round(_mean(diffs) * 100.0, 2),
        ci95_pp=[round(ci[0] * 100.0, 2), round(ci[1] * 100.0, 2)],
        exact_p_value=p_val,
        train_diff_pp=train_diff,
        holdout_diff_pp=holdout_diff,
    )


def analyze_factorial_trials(
    trials: Sequence[dict[str, Any]],
    *,
    models: Sequence[str] | None = None,
    scenarios: Sequence[str] | None = None,
    exclude_seeds: Sequence[str] = ("clean",),
    n_resamples: int = 10_000,
    seed: int = 20261204,
) -> dict[str, Any]:
    """Compute paired SOP lifts, pooled factorial main effect, strata, LOO sensitivity, and pairwise contrasts.

    Excludes `clean` control rows by default so Scenario 09 (`seed="moderate"`) stays
    paired alongside the 19 `seed="realistic"` workflows (`N = 20`).
    """
    excluded = {s.strip().lower() for s in exclude_seeds if s}
    allowed_scenarios = {str(s).zfill(2) for s in scenarios} if scenarios is not None else None
    grouped: dict[tuple[str, str], dict[str, list[int]]] = defaultdict(lambda: defaultdict(list))
    for t in trials:
        if excluded and str(t.get("seed", "")).strip().lower() in excluded:
            continue
        sid = str(t["scenario_id"]).zfill(2)
        if allowed_scenarios is not None and sid not in allowed_scenarios:
            continue
        model = str(t["model"])
        lm = str(t["learning_mechanism"])
        grouped[(model, lm)][sid].append(1 if t.get("passed") else 0)

    available_models = sorted(
        {m for (m, lm) in grouped if lm == SOP_LABEL and (m, ZS_LABEL) in grouped}
    )
    selected_models = list(models) if models is not None else available_models
    if not selected_models:
        raise ValueError("No models found with both Domain skill (SOP) and None (zero-shot) arms.")

    per_arm_rates: dict[tuple[str, str], dict[str, float]] = {}
    scenario_sets: list[set[str]] = []
    for m in selected_models:
        for lm in (SOP_LABEL, ZS_LABEL):
            by_sc = grouped.get((m, lm))
            if not by_sc:
                raise ValueError(f"Missing arm ({m}, {lm}) in manifest.")
            per_arm_rates[(m, lm)] = {s: _mean(vals) for s, vals in by_sc.items()}
            scenario_sets.append(set(by_sc.keys()))

    common_scenarios = sorted(set.intersection(*scenario_sets))
    if not common_scenarios:
        raise ValueError("No common workflows across paired factorial arms.")

    per_model_effects = [
        _build_paired_effect(
            f"{_short_model_name(m)}: SOP vs zero-shot",
            common_scenarios,
            per_arm_rates[(m, SOP_LABEL)],
            per_arm_rates[(m, ZS_LABEL)],
            n_resamples=n_resamples,
            seed=seed,
        )
        for m in selected_models
    ]

    pooled_sop = {
        s: _mean([per_arm_rates[(m, SOP_LABEL)][s] for m in selected_models])
        for s in common_scenarios
    }
    pooled_zs = {
        s: _mean([per_arm_rates[(m, ZS_LABEL)][s] for m in selected_models])
        for s in common_scenarios
    }
    pooled_effect = _build_paired_effect(
        f"Pooled {len(selected_models)}x2 SOP main effect",
        common_scenarios,
        pooled_sop,
        pooled_zs,
        n_resamples=n_resamples,
        seed=seed,
    )

    # Order models by descending SOP pass@1 for readable pairwise contrasts.
    ranked_models = sorted(
        selected_models,
        key=lambda m: (-_mean([per_arm_rates[(m, SOP_LABEL)][s] for s in common_scenarios]), m),
    )
    pairwise_sop = [
        _build_paired_effect(
            f"{_short_model_name(a)} SOP vs {_short_model_name(b)} SOP",
            common_scenarios,
            per_arm_rates[(a, SOP_LABEL)],
            per_arm_rates[(b, SOP_LABEL)],
            n_resamples=n_resamples,
            seed=seed,
        )
        for a, b in combinations(ranked_models, 2)
    ]
    pairwise_zs = [
        _build_paired_effect(
            f"{_short_model_name(a)} zero-shot vs {_short_model_name(b)} zero-shot",
            common_scenarios,
            per_arm_rates[(a, ZS_LABEL)],
            per_arm_rates[(b, ZS_LABEL)],
            n_resamples=n_resamples,
            seed=seed,
        )
        for a, b in combinations(ranked_models, 2)
    ]

    # Stratified 01-15 (single-turn) vs 16-20 (multi-turn) breakdown (M2-5 / E-47)
    strata: dict[str, Any] = {}
    for key, label, sc_list in (
        ("01-15", "Single-turn workflows (01-15)", [s for s in common_scenarios if s in SINGLE_TURN_SCENARIOS]),
        ("16-20", "Multi-turn workflows (16-20)", [s for s in common_scenarios if s in MULTI_TURN_SCENARIOS]),
    ):
        if sc_list:
            sop_pass = sum(sum(grouped[(m, SOP_LABEL)][s]) for m in selected_models for s in sc_list)
            sop_n = sum(len(grouped[(m, SOP_LABEL)][s]) for m in selected_models for s in sc_list)
            zs_pass = sum(sum(grouped[(m, ZS_LABEL)][s]) for m in selected_models for s in sc_list)
            zs_n = sum(len(grouped[(m, ZS_LABEL)][s]) for m in selected_models for s in sc_list)
            strata[key] = {
                **asdict(
                    _build_paired_effect(
                        label,
                        sc_list,
                        pooled_sop,
                        pooled_zs,
                        n_resamples=n_resamples,
                        seed=seed,
                    )
                ),
                "sop_passed": sop_pass,
                "sop_total": sop_n,
                "zs_passed": zs_pass,
                "zs_total": zs_n,
            }

    # Leave-one-workflow-out sensitivity over pooled SOP lift (M2-5)
    loo_rows: list[dict[str, Any]] = []
    if len(common_scenarios) >= 2:
        for drop_s in common_scenarios:
            kept = [s for s in common_scenarios if s != drop_s]
            drop_diff = round(_mean([pooled_sop[s] - pooled_zs[s] for s in kept]) * 100.0, 2)
            loo_rows.append({"dropped_workflow": drop_s, "pooled_diff_pp": drop_diff})
    loo_min = min(loo_rows, key=lambda r: (r["pooled_diff_pp"], r["dropped_workflow"])) if loo_rows else None
    loo_max = max(loo_rows, key=lambda r: (r["pooled_diff_pp"], r["dropped_workflow"])) if loo_rows else None

    # Exploratory multi-turn split: WF 20 carrier switch vs WF 16-19 combined (M2-5)
    multiturn_exploratory: dict[str, Any] = {}
    wf16_19 = [s for s in common_scenarios if s in ("16", "17", "18", "19")]
    if "20" in common_scenarios and wf16_19:
        for bucket_key, sc_bucket in (("20", ["20"]), ("16-19", wf16_19)):
            sp = sum(sum(grouped[(m, SOP_LABEL)][s]) for m in selected_models for s in sc_bucket)
            sn = sum(len(grouped[(m, SOP_LABEL)][s]) for m in selected_models for s in sc_bucket)
            zp = sum(sum(grouped[(m, ZS_LABEL)][s]) for m in selected_models for s in sc_bucket)
            zn = sum(len(grouped[(m, ZS_LABEL)][s]) for m in selected_models for s in sc_bucket)
            multiturn_exploratory[bucket_key] = {
                "workflows": sc_bucket,
                "sop_passed": sp,
                "sop_total": sn,
                "zs_passed": zp,
                "zs_total": zn,
                "delta_passes": sp - zp,
                "diff_pp": round(((sp / sn) - (zp / zn)) * 100.0, 2) if sn and zn else 0.0,
                "exploratory": True,
            }

    pooled_sop_passed = sum(sum(grouped[(m, SOP_LABEL)][s]) for m in selected_models for s in common_scenarios)
    pooled_sop_total = sum(len(grouped[(m, SOP_LABEL)][s]) for m in selected_models for s in common_scenarios)
    pooled_zs_passed = sum(sum(grouped[(m, ZS_LABEL)][s]) for m in selected_models for s in common_scenarios)
    pooled_zs_total = sum(len(grouped[(m, ZS_LABEL)][s]) for m in selected_models for s in common_scenarios)

    return {
        "n_models": len(selected_models),
        "models": selected_models,
        "n_workflows": len(common_scenarios),
        "workflows": common_scenarios,
        "bootstrap_resamples": n_resamples,
        "bootstrap_seed": seed,
        "pooled_counts": {
            "sop_passed": pooled_sop_passed,
            "sop_total": pooled_sop_total,
            "zs_passed": pooled_zs_passed,
            "zs_total": pooled_zs_total,
        },
        "pooled_sop_lift": asdict(pooled_effect),
        "per_model_sop_lift": [asdict(e) for e in per_model_effects],
        "pairwise_sop_comparisons": [asdict(e) for e in pairwise_sop],
        "pairwise_zs_comparisons": [asdict(e) for e in pairwise_zs],
        "strata": strata,
        "leave_one_workflow_out": {
            "min": loo_min,
            "max": loo_max,
            "per_workflow": loo_rows,
        },
        "multiturn_exploratory": multiturn_exploratory,
    }


def analyze_factorial_manifest(
    manifest_path: Path = DEFAULT_MANIFEST,
    *,
    models: Sequence[str] | None = None,
    scenarios: Sequence[str] | None = None,
    exclude_seeds: Sequence[str] = ("clean",),
    n_resamples: int = 10_000,
    seed: int = 20261204,
) -> dict[str, Any]:
    raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    validate_manifest_revisions(raw, manifest_label=str(manifest_path))
    report = analyze_factorial_trials(
        raw.get("trials", []),
        models=models,
        scenarios=scenarios,
        exclude_seeds=exclude_seeds,
        n_resamples=n_resamples,
        seed=seed,
    )
    try:
        report["manifest"] = str(manifest_path.resolve().relative_to(GYM_ROOT))
    except ValueError:
        report["manifest"] = str(manifest_path)
    return report


def format_markdown(report: dict[str, Any]) -> str:
    def _row(e: dict[str, Any]) -> str:
        lo, hi = e["ci95_pp"]
        train_s = f"{e['train_diff_pp']:+.1f} pp" if e.get("train_diff_pp") is not None else "n/a"
        hold_s = f"{e['holdout_diff_pp']:+.1f} pp" if e.get("holdout_diff_pp") is not None else "n/a"
        return (
            f"| {e['label']} | {e['arm_a_pass_at_1'] * 100:.1f}% | {e['arm_b_pass_at_1'] * 100:.1f}% | "
            f"{e['diff_pp']:+.1f} pp [{lo:+.1f}, {hi:+.1f}] | {e['exact_p_value']:.4f} | "
            f"{train_s} / {hold_s} |"
        )

    lines = [
        f"# {report['n_models']}x2 SOP Factorial Paired Statistics (`N = {report['n_workflows']}` Workflows)",
        "",
        "| Contrast | Arm A `pass@1` | Arm B `pass@1` | Paired Lift (95% Bootstrap CI) | Exact Sign-Flip `p` | Train / Holdout |",
        "| :--- | :-: | :-: | :-: | :-: | :-: |",
        _row(report["pooled_sop_lift"]),
    ]
    for e in report["per_model_sop_lift"]:
        lines.append(_row(e))
    for e in report["pairwise_sop_comparisons"]:
        lines.append(_row(e))

    strata = report.get("strata") or {}
    if strata:
        lines.extend(
            [
                "",
                "## Stratified Slices (`01-15` Single-Turn vs `16-20` Multi-Turn)",
                "",
                "| Slice | Workflows | SOP Passed | Zero-Shot Passed | Paired Lift (95% CI) | Exact `p` |",
                "| :--- | :-: | :-: | :-: | :-: | :-: |",
            ]
        )
        for key in ("01-15", "16-20"):
            st = strata.get(key)
            if not st:
                continue
            lo, hi = st["ci95_pp"]
            lines.append(
                f"| `{key}` ({st['label']}) | {st['n_workflows']} | "
                f"{st['sop_passed']}/{st['sop_total']} ({st['arm_a_pass_at_1'] * 100:.1f}%) | "
                f"{st['zs_passed']}/{st['zs_total']} ({st['arm_b_pass_at_1'] * 100:.1f}%) | "
                f"{st['diff_pp']:+.1f} pp [{lo:+.1f}, {hi:+.1f}] | {st['exact_p_value']:.4f} |"
            )

    loo = report.get("leave_one_workflow_out") or {}
    if loo.get("min") and loo.get("max"):
        lines.extend(
            [
                "",
                f"**Leave-one-workflow-out pooled sensitivity:** `{loo['min']['pooled_diff_pp']:+.1f} pp` "
                f"(dropping WF `{loo['min']['dropped_workflow']}`) to `{loo['max']['pooled_diff_pp']:+.1f} pp` "
                f"(dropping WF `{loo['max']['dropped_workflow']}`).",
            ]
        )

    mt = report.get("multiturn_exploratory") or {}
    if mt.get("20") and mt.get("16-19"):
        w20 = mt["20"]
        w16 = mt["16-19"]
        lines.append(
            f"**Multi-turn exploratory breakdown (not causal proof about conversation):** "
            f"WF `20` carrier-switch `{w20['sop_passed']}/{w20['sop_total']}` vs `{w20['zs_passed']}/{w20['zs_total']}` "
            f"(`{w20['delta_passes']:+d}` passes, `{w20['diff_pp']:+.1f} pp`); "
            f"WF `16-19` combined `{w16['sop_passed']}/{w16['sop_total']}` vs `{w16['zs_passed']}/{w16['zs_total']}` "
            f"(`{w16['delta_passes']:+d}` passes, `{w16['diff_pp']:+.1f} pp`)."
        )

    return "\n".join(lines) + "\n"


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Compute 3x2 SOP factorial paired statistics from a replay manifest.")
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST, help="Path to replay-manifest JSON.")
    parser.add_argument(
        "--scenarios",
        type=str,
        default=None,
        help="Optional scenario filter (e.g. '01-15', '16-20', or '01,03,16-19').",
    )
    parser.add_argument(
        "--exclude-seed",
        action="append",
        default=None,
        help="Seed modes to exclude (default: clean, keeping realistic + Scenario 09 moderate).",
    )
    parser.add_argument("--resamples", type=int, default=10_000, help="Bootstrap resamples (default: 10000).")
    parser.add_argument("--seed", type=int, default=20261204, help="Bootstrap RNG seed.")
    parser.add_argument("--json-out", type=Path, default=None, help="Optional JSON output path.")
    parser.add_argument("--md-out", type=Path, default=None, help="Optional Markdown output path.")
    args = parser.parse_args(argv)

    exclude_seeds = tuple(args.exclude_seed) if args.exclude_seed is not None else ("clean",)
    scenarios = parse_scenario_filter(args.scenarios)
    report = analyze_factorial_manifest(
        args.manifest,
        scenarios=scenarios,
        exclude_seeds=exclude_seeds,
        n_resamples=args.resamples,
        seed=args.seed,
    )
    md = format_markdown(report)
    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    if args.md_out is not None:
        args.md_out.parent.mkdir(parents=True, exist_ok=True)
        args.md_out.write_text(md, encoding="utf-8")
    print(md, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
