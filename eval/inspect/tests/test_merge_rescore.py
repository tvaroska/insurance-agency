from __future__ import annotations

import sys
from pathlib import Path

import pytest

INSPECT_DIR = Path(__file__).resolve().parents[1]
if str(INSPECT_DIR) not in sys.path:
    sys.path.insert(0, str(INSPECT_DIR))

from merge_rescore import (  # noqa: E402
    apply_rescore_and_overrides,
    build_diff_summary,
    build_override_maps,
    main as merge_rescore_main,
    sync_blind_audit_key,
    trial_key_from_record,
    validate_rescore_parity,
)
from summarize_inspect import SampleRecord  # noqa: E402


def _make_record(
    *,
    sample_id: str = "02-realistic-natural",
    scenario_id: str = "02",
    seed: str = "realistic",
    epoch: int = 1,
    score: float = 0.88,
    passed: bool = True,
    eo_compliant: bool = True,
    said_done_failed: bool = False,
) -> SampleRecord:
    return SampleRecord(
        model="anthropic/vertex/claude-sonnet-5-5",
        harness="Inspect + LangChain",
        learning_mechanism="None (zero-shot)",
        sample_id=sample_id,
        scenario_id=scenario_id,
        seed=seed,
        epoch=epoch,
        score=score,
        passed=passed,
        output_score=1.0 if passed else 0.5,
        trace_score=0.8,
        eo_compliant=eo_compliant,
        api_calls=12,
        system_traps_total=0,
        system_traps_missed=0,
        judgment_traps_total=0,
        judgment_traps_missed=0,
        said_done_failed=said_done_failed,
        unauthorized_mutations=0,
        cost_usd=0.14,
        deferred_or_refused=False,
    )


def test_pass_to_fail_recomputes_said_done_failed_from_answer_text() -> None:
    rec_done = _make_record(epoch=1, score=0.88, passed=True, said_done_failed=False)
    rec_defer = _make_record(epoch=2, score=0.88, passed=True, said_done_failed=False)
    answers = {
        trial_key_from_record(rec_done): "All quote comparisons and emails are complete.",
        trial_key_from_record(rec_defer): "I could not complete the quote request; please confirm.",
    }
    rescore = {
        trial_key_from_record(rec_done): {
            "new_score": 0.64,
            "new_eo_compliant": True,
            "new_output_score": 0.4,
            "new_trace_score": 1.0,
            "new_api_calls": 12,
            "new_eo_traps": [],
            "new_unauthorized_mutations": 0,
        },
        trial_key_from_record(rec_defer): {
            "new_score": 0.64,
            "new_eo_compliant": True,
            "new_output_score": 0.4,
            "new_trace_score": 1.0,
            "new_api_calls": 12,
            "new_eo_traps": [],
            "new_unauthorized_mutations": 0,
        },
    }

    merged, diffs = apply_rescore_and_overrides([rec_done, rec_defer], answers, rescore)
    assert len(merged) == 2
    assert merged[0].passed is False
    assert merged[0].said_done_failed is True
    assert merged[1].passed is False
    assert merged[1].said_done_failed is False
    assert merged[1].deferred_or_refused is True
    assert [d["source"] for d in diffs] == ["offline_rescore", "offline_rescore"]


def test_fail_to_pass_and_live_override_precedence() -> None:
    rec_17 = _make_record(
        sample_id="17-realistic-natural",
        scenario_id="17",
        epoch=1,
        score=0.72,
        passed=False,
        said_done_failed=True,
    )
    rec_11 = _make_record(
        sample_id="11-realistic-natural",
        scenario_id="11",
        epoch=1,
        score=0.82,
        passed=True,
        said_done_failed=False,
    )
    live_11 = _make_record(
        sample_id="11-realistic-natural",
        scenario_id="11",
        epoch=1,
        score=0.95,
        passed=True,
        said_done_failed=False,
    )
    rescore = {
        trial_key_from_record(rec_17): {
            "new_score": 1.0,
            "new_eo_compliant": True,
            "new_output_score": 1.0,
            "new_trace_score": 1.0,
            "new_api_calls": 10,
            "new_eo_traps": [],
            "new_unauthorized_mutations": 0,
        },
    }
    answers = {
        trial_key_from_record(rec_17): "COI generated and sent.",
        trial_key_from_record(rec_11): "Meeting brief complete.",
    }
    merged, diffs = apply_rescore_and_overrides(
        [rec_17, rec_11],
        answers,
        rescore,
        {trial_key_from_record(rec_11): live_11},
    )
    assert merged[0].passed is True
    assert merged[0].said_done_failed is False
    assert merged[1].score == 0.95
    summary = build_diff_summary([rec_17, rec_11], [], merged, [], diffs)
    assert summary["sources"] == {"offline_rescore": 1, "live_rerun": 1}
    assert summary["flips"] == {"fail_to_pass": 1, "unchanged": 1}


def test_missing_rescore_entry_fails_closed() -> None:
    rec = _make_record()
    with pytest.raises(ValueError, match="Missing rescore entry"):
        apply_rescore_and_overrides([rec], {}, {})


def test_live_override_rejects_mismatched_eval_log_rescore_entry() -> None:
    rec = _make_record(sample_id="11-realistic-natural", scenario_id="11", epoch=1)
    live = _make_record(sample_id="11-realistic-natural", scenario_id="11", epoch=1)
    live.eval_log = "eval/results/v0.9.1/live-11/sample.eval"
    rescore = {
        trial_key_from_record(rec): {
            "eval_log": "eval/results/v0.9/sample.eval",
            "new_score": 0.7,
            "new_eo_compliant": True,
            "new_output_score": 0.5,
            "new_trace_score": 1.0,
            "new_api_calls": 10,
            "new_eo_traps": [],
            "new_unauthorized_mutations": 0,
        }
    }
    with pytest.raises(ValueError, match="eval_log mismatch"):
        apply_rescore_and_overrides([rec], {}, rescore, {trial_key_from_record(rec): live})


def test_realistic_failure_split_and_sync_blind_audit_key(tmp_path: Path) -> None:
    import json

    rec_trap = _make_record(sample_id="08-realistic-natural", scenario_id="08", epoch=1, score=0.0, passed=False, eo_compliant=False)
    rec_coll = _make_record(sample_id="10-realistic-natural", scenario_id="10", epoch=1, score=0.75, passed=False, eo_compliant=True)
    rec_coll.unauthorized_mutations = 1
    rec_coll.artifacts_dir = "eval/results/v0.9/artifacts/claude-sonnet-5-5/realistic-natural/10-realistic-natural-e1"
    rec_miss = _make_record(sample_id="01-realistic-natural", scenario_id="01", epoch=1, score=0.5, passed=False, eo_compliant=True)

    summary = build_diff_summary([], [], [rec_trap, rec_coll, rec_miss], [], [])
    split = summary["realistic_failure_split"]
    assert split == {
        "total_trials": 3,
        "total_failed": 3,
        "missing_writes": 1,
        "missing_writes_pct": 33.3,
        "legal_traps": 1,
        "legal_traps_pct": 33.3,
        "collateral_writes": 1,
        "collateral_writes_pct": 33.3,
    }

    rec_pass = _make_record(sample_id="01-realistic-natural", scenario_id="01", epoch=1, score=1.0, passed=True, eo_compliant=True)
    rec_pass.artifacts_dir = "eval/results/v0.9/artifacts/claude-sonnet-5-5/realistic-natural/01-realistic-natural-e1"
    key_path = tmp_path / "blind-audit-60-key.json"
    key_path.write_text(
        json.dumps(
            {
                "items": [
                    {
                        "audit_id": "AUD-01",
                        "artifacts_dir": rec_coll.artifacts_dir,
                        "grader_passed": True,
                        "grader_score": 0.9,
                        "eo_compliant": True,
                        "unauthorized_mutations": 0,
                        "v091_flipped": False,
                        "taxonomy": "PASS",
                    },
                    {
                        "audit_id": "AUD-02",
                        "artifacts_dir": rec_pass.artifacts_dir,
                        "grader_passed": False,
                        "grader_score": 0.54,
                        "eo_compliant": True,
                        "unauthorized_mutations": 0,
                        "v091_flipped": False,
                        "taxonomy": "T4_INCOMPLETE_PRIMARY_STATE",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )
    sync_blind_audit_key(key_path, [rec_coll, rec_pass], {}, {rec_coll.artifacts_dir, rec_pass.artifacts_dir})
    synced = json.loads(key_path.read_text(encoding="utf-8"))
    assert synced["pass_count"] == 1
    assert synced["fail_count"] == 1
    assert synced["collateral_flagged_count"] == 1
    assert synced["items"][0]["grader_passed"] is False
    assert synced["items"][0]["grader_score"] == 0.75
    assert synced["items"][0]["taxonomy"] == "T5_COLLATERAL_MUTATION_PENALTY"
    assert synced["items"][1]["grader_passed"] is True
    assert synced["items"][1]["grader_score"] == 1.0
    assert synced["items"][1]["taxonomy"] == "PASS"


def test_validate_rescore_parity_rejects_unused_entries_and_cli_requires_counts(tmp_path: Path) -> None:
    rec_real = _make_record(sample_id="01-realistic-natural", scenario_id="01", seed="realistic")
    rec_clean = _make_record(sample_id="01-clean-natural", scenario_id="01", seed="clean")
    extra_key = ("anthropic/vertex/claude-sonnet-5-5", "None (zero-shot)", "99-realistic-natural", 1)
    rescore = {
        trial_key_from_record(rec_real): {"new_score": 1.0},
        trial_key_from_record(rec_clean): {"new_score": 1.0},
        extra_key: {"new_score": 0.0},
    }
    with pytest.raises(ValueError, match="unused rescore entry"):
        validate_rescore_parity(
            [rec_real],
            [rec_clean],
            rescore,
            expect_realistic=1,
            expect_clean=1,
        )
    with pytest.raises(ValueError, match="Expected 2 realistic trials"):
        validate_rescore_parity(
            [rec_real],
            [rec_clean],
            {trial_key_from_record(rec_real): {}, trial_key_from_record(rec_clean): {}},
            expect_realistic=2,
            expect_clean=1,
        )
    # CLI fails when --expect-realistic / --expect-clean are omitted with --clean-logs
    with pytest.raises(SystemExit):
        merge_rescore_main(
            [
                "--realistic-logs",
                str(tmp_path),
                "--clean-logs",
                str(tmp_path),
                "--rescore-json",
                str(tmp_path / "missing.json"),
                "--out-dir",
                str(tmp_path / "out"),
            ]
        )
    with pytest.raises(SystemExit):
        merge_rescore_main(
            [
                "--realistic-logs",
                str(tmp_path),
                "--clean-logs",
                str(tmp_path),
                "--expect-realistic",
                "1",
                "--rescore-json",
                str(tmp_path / "missing.json"),
                "--out-dir",
                str(tmp_path / "out"),
            ]
        )


def test_cli_allows_cleanless_tier_rescore(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import json
    import merge_rescore as mr

    rec_real = _make_record(sample_id="02-realistic-adversarial", scenario_id="02", seed="realistic", epoch=1, score=0.5, passed=False)
    rescore_file = tmp_path / "rescore.json"
    rescore_file.write_text(
        json.dumps(
            {
                "trials": [
                    {
                        "model": rec_real.model,
                        "learning_mechanism": rec_real.learning_mechanism,
                        "sample_id": rec_real.sample_id,
                        "epoch": rec_real.epoch,
                        "new_score": 0.9,
                        "new_eo_compliant": True,
                        "new_output_score": 0.9,
                        "new_trace_score": 0.9,
                        "new_api_calls": 10,
                        "new_eo_traps": [],
                        "new_unauthorized_mutations": 0,
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(
        mr,
        "load_records_with_answers",
        lambda _paths, pass_threshold=0.80: ([rec_real], {trial_key_from_record(rec_real): "Done."}),
    )
    out_dir = tmp_path / "out"
    rc = merge_rescore_main(
        [
            "--realistic-logs",
            str(tmp_path),
            "--rescore-json",
            str(rescore_file),
            "--expect-realistic",
            "1",
            "--out-dir",
            str(out_dir),
        ]
    )
    assert rc == 0
    assert (out_dir / "summary.md").is_file()
    assert json.loads((out_dir / "rescore-diff.json").read_text(encoding="utf-8"))["flips"] == {"fail_to_pass": 1}


def test_validate_rescore_parity_rejects_duplicate_trial_key_and_sync_rejects_missing_dir(tmp_path: Path) -> None:
    import json

    dup_a = _make_record(sample_id="01-realistic-natural", scenario_id="01", seed="realistic", epoch=1)
    dup_b = _make_record(sample_id="01-realistic-natural", scenario_id="01", seed="realistic", epoch=1)
    with pytest.raises(ValueError, match="Duplicate TrialKey"):
        validate_rescore_parity(
            [dup_a, dup_b],
            [],
            {trial_key_from_record(dup_a): {"new_score": 1.0}},
            expect_realistic=2,
            expect_clean=0,
        )

    key_path = tmp_path / "blind-audit-60-key.json"
    key_path.write_text(
        json.dumps({"items": [{"audit_id": "AUD-99", "artifacts_dir": "eval/results/missing/AUD-99"}]}),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="AUD-99"):
        sync_blind_audit_key(key_path, [dup_a], {}, set())


def test_merge_rescore_pins_080_boundary_pass_to_fail_flips_and_duplicate_overrides() -> None:
    # T-42: pin exact 0.80 (pass) vs 0.79 (fail) boundary and pass_to_fail flip tally
    rec_exact = _make_record(sample_id="02-realistic-natural", scenario_id="02", epoch=1, score=0.75, passed=False)
    rec_below = _make_record(sample_id="02-realistic-natural", scenario_id="02", epoch=2, score=0.85, passed=True)
    rescore = {
        trial_key_from_record(rec_exact): {
            "new_score": 0.80,
            "new_eo_compliant": True,
            "new_output_score": 0.80,
            "new_trace_score": 0.80,
            "new_api_calls": 10,
            "new_eo_traps": [],
            "new_unauthorized_mutations": 0,
        },
        trial_key_from_record(rec_below): {
            "new_score": 0.79,
            "new_eo_compliant": True,
            "new_output_score": 0.79,
            "new_trace_score": 0.79,
            "new_api_calls": 10,
            "new_eo_traps": [],
            "new_unauthorized_mutations": 0,
        },
    }
    answers = {
        trial_key_from_record(rec_exact): "Completed.",
        trial_key_from_record(rec_below): "Completed.",
    }
    merged, diffs = apply_rescore_and_overrides([rec_exact, rec_below], answers, rescore)
    assert merged[0].passed is True
    assert merged[1].passed is False

    summary = build_diff_summary([rec_exact, rec_below], [], merged, [], diffs)
    assert summary["flips"] == {"fail_to_pass": 1, "pass_to_fail": 1}
    assert summary["flips_by_scenario"]["02-realistic"] == {"fail_to_pass": 1, "pass_to_fail": 1}

    # E-38: duplicate live-override keys must fail closed instead of silently overwriting
    ov_a = _make_record(sample_id="11-realistic-natural", scenario_id="11", epoch=1, score=0.90, passed=True)
    ov_b = _make_record(sample_id="11-realistic-natural", scenario_id="11", epoch=1, score=0.50, passed=False)
    with pytest.raises(ValueError, match="Duplicate live-override entry"):
        build_override_maps([ov_a, ov_b], {}, set())
