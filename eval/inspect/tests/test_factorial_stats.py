"""Unit tests for eval/inspect/factorial_stats.py (E-30)."""

from __future__ import annotations

import itertools
import json
from pathlib import Path

import pytest

import summarize_inspect
from factorial_stats import (
    DEFAULT_MANIFEST,
    HOLDOUT_SCENARIOS,
    SOP_LABEL,
    TRAIN_SCENARIOS,
    ZS_LABEL,
    analyze_factorial_manifest,
    analyze_factorial_trials,
    exact_sign_flip_pvalue,
    format_markdown,
    main as factorial_main,
    paired_bootstrap_ci95,
)


def test_train_and_holdout_splits_match_summarize_inspect() -> None:
    assert TRAIN_SCENARIOS == summarize_inspect.TRAIN_SCENARIOS
    assert HOLDOUT_SCENARIOS == summarize_inspect.HOLDOUT_SCENARIOS


def test_exact_sign_flip_pvalue_matches_brute_force_enumeration() -> None:
    diffs = [0.4, 0.2, 0.0, -0.2, 0.6, 0.2, 0.4, 0.0]
    obs = abs(sum(diffs))
    total = 0
    extreme = 0
    for signs in itertools.product((-1, 1), repeat=len(diffs)):
        total += 1
        if abs(sum(s * d for s, d in zip(signs, diffs))) >= obs - 1e-12:
            extreme += 1
    expected = round(extreme / total, 6)
    assert exact_sign_flip_pvalue(diffs) == expected
    assert exact_sign_flip_pvalue([0.0, 0.0, 0.0]) == 1.0
    # Exact rational handling prevents base-10 rounding drift on 3-model thirds (1/3 + 1/3 + 1/3 - 1 == 0)
    assert exact_sign_flip_pvalue([1 / 3, 1 / 3, 1 / 3, -1.0]) == 1.0


def test_paired_bootstrap_ci95_is_deterministic_and_brackets_mean() -> None:
    diffs = [0.2, 0.4, 0.0, 0.6, 0.2, -0.2, 0.4, 0.2]
    ci_a = paired_bootstrap_ci95(diffs, n_resamples=2000, seed=42)
    ci_b = paired_bootstrap_ci95(diffs, n_resamples=2000, seed=42)
    assert ci_a == ci_b
    mean_d = sum(diffs) / len(diffs)
    assert ci_a[0] <= mean_d <= ci_a[1]


def test_analyze_factorial_trials_computes_known_synthetic_lifts() -> None:
    trials = []
    for sc_idx in range(1, 11):
        sid = f"{sc_idx:02d}"
        for model, sop_hits, zs_hits in [
            ("google/model-a", 4, 2),
            ("google/model-b", 3, 2),
        ]:
            for ep in range(1, 6):
                trials.append(
                    {
                        "model": model,
                        "learning_mechanism": SOP_LABEL,
                        "scenario_id": sid,
                        "seed": "moderate" if sid == "09" else "realistic",
                        "epoch": ep,
                        "passed": ep <= sop_hits,
                    }
                )
                trials.append(
                    {
                        "model": model,
                        "learning_mechanism": ZS_LABEL,
                        "scenario_id": sid,
                        "seed": "moderate" if sid == "09" else "realistic",
                        "epoch": ep,
                        "passed": ep <= zs_hits,
                    }
                )
        # Clean controls must be excluded by default without dropping moderate Scenario 09
        for model in ("google/model-a", "google/model-b"):
            for lm in (SOP_LABEL, ZS_LABEL):
                trials.append(
                    {
                        "model": model,
                        "learning_mechanism": lm,
                        "scenario_id": sid,
                        "seed": "clean",
                        "epoch": 1,
                        "passed": False,
                    }
                )

    report = analyze_factorial_trials(trials, n_resamples=1000, seed=7)
    assert report["n_models"] == 2
    assert report["n_workflows"] == 10
    # Model A: 80% vs 40% (+40pp), Model B: 60% vs 40% (+20pp) -> pooled +30pp
    assert report["pooled_sop_lift"]["diff_pp"] == pytest.approx(30.0)
    assert report["pooled_sop_lift"]["exact_p_value"] == pytest.approx(2 / (1 << 10), abs=1e-6)
    by_label = {e["label"]: e for e in report["per_model_sop_lift"]}
    assert by_label["model-a: SOP vs zero-shot"]["diff_pp"] == pytest.approx(40.0)
    assert by_label["model-b: SOP vs zero-shot"]["diff_pp"] == pytest.approx(20.0)


def test_default_v096_and_historical_v094_adversarial_3x2_factorial_manifests(tmp_path: Path) -> None:
    assert DEFAULT_MANIFEST.is_file()
    report = analyze_factorial_manifest(DEFAULT_MANIFEST, n_resamples=5000, seed=20261204)
    assert report["manifest"] == "eval/results/v0.9.6/adversarial-replay-manifest.json"
    assert report["n_models"] == 3
    assert report["n_workflows"] == 20

    # Refreshed v0.9.6 adversarial 3x2 arms:
    # Hydrogen 71% vs 40% (+31pp), Flash 48% vs 31% (+17pp), Claude 27% vs 13% (+14pp)
    # Pooled main effect = (31 + 17 + 14) / 3 = +20.67 pp
    pooled = report["pooled_sop_lift"]
    assert pooled["diff_pp"] == pytest.approx(20.67, abs=0.01)
    assert pooled["exact_p_value"] == pytest.approx(0.00647, abs=0.001)

    by_label = {e["label"]: e for e in report["per_model_sop_lift"]}
    assert by_label["gemini-4-hydrogen: SOP vs zero-shot"]["diff_pp"] == pytest.approx(31.0)
    assert by_label["gemini-3.8-flash: SOP vs zero-shot"]["diff_pp"] == pytest.approx(17.0)
    assert by_label["claude-sonnet-5-5: SOP vs zero-shot"]["diff_pp"] == pytest.approx(14.0)

    # Historical v0.9.4 manifest remains accessible via explicit --manifest selection (+21.67 pp)
    hist_manifest = DEFAULT_MANIFEST.parents[1] / "v0.9.4" / "adversarial-replay-manifest.json"
    hist_report = analyze_factorial_manifest(hist_manifest, n_resamples=1000, seed=20261204)
    assert hist_report["pooled_sop_lift"]["diff_pp"] == pytest.approx(21.67, abs=0.01)

    json_out = tmp_path / "factorial.json"
    md_out = tmp_path / "factorial.md"
    assert factorial_main(["--resamples", "500", "--json-out", str(json_out), "--md-out", str(md_out)]) == 0
    assert json.loads(json_out.read_text())["manifest"] == "eval/results/v0.9.6/adversarial-replay-manifest.json"
    md = format_markdown(report)
    assert "3x2 SOP Factorial Paired Statistics" in md
    assert "`01-15`" in md and "`16-20`" in md
    assert md_out.is_file()

    # M2-5 / E-47: stratified 01-15 (+28.0 pp), 16-20 (-1.3 pp), LOO sensitivity, and WF 20 exploratory split
    assert report["pooled_counts"] == {"sop_passed": 146, "sop_total": 300, "zs_passed": 84, "zs_total": 300}
    assert report["strata"]["01-15"]["sop_passed"] == 97
    assert report["strata"]["01-15"]["zs_passed"] == 34
    assert report["strata"]["01-15"]["diff_pp"] == pytest.approx(28.0, abs=0.05)
    assert report["strata"]["16-20"]["sop_passed"] == 49
    assert report["strata"]["16-20"]["zs_passed"] == 50
    assert report["strata"]["16-20"]["diff_pp"] == pytest.approx(-1.33, abs=0.05)
    assert report["leave_one_workflow_out"]["min"]["pooled_diff_pp"] == pytest.approx(16.49, abs=0.1)
    assert report["leave_one_workflow_out"]["max"]["pooled_diff_pp"] == pytest.approx(23.86, abs=0.1)
    assert report["multiturn_exploratory"]["20"]["delta_passes"] == -6
    assert report["multiturn_exploratory"]["16-19"]["delta_passes"] == 5

    # Explicit --scenarios CLI slice works
    slice_json = tmp_path / "slice-01-15.json"
    assert factorial_main(["--scenarios", "01-15", "--resamples", "500", "--json-out", str(slice_json)]) == 0
    slice_rep = json.loads(slice_json.read_text())
    assert slice_rep["n_workflows"] == 15
    assert slice_rep["pooled_sop_lift"]["diff_pp"] == pytest.approx(28.0, abs=0.05)
