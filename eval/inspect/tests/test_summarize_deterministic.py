"""Unit tests for eval/inspect/summarize_deterministic.py (E-35 / ^trvbase)."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

import summarize_deterministic as sd


def _sample(
    sample_id: str,
    *,
    scenario_id: str,
    epoch: int = 1,
    scored: bool = True,
    passed: bool = True,
    error: str | None = None,
) -> SimpleNamespace:
    scores = {}
    if scored:
        scores = {
            "deterministic": SimpleNamespace(
                value=1.0 if passed else 0.0,
                explanation="ok" if passed else "mismatch",
                metadata={"passed": passed, "scenario_id": scenario_id, "base": "empty"},
            )
        }
    return SimpleNamespace(
        id=sample_id,
        epoch=epoch,
        scores=scores,
        metadata={"scenario_id": scenario_id, "start_state": {"base": "empty"}},
        messages=[],
        total_time=1.5,
        model_usage={},
        error=SimpleNamespace(message=error) if error else None,
    )


def _log(
    samples: list[SimpleNamespace],
    *,
    status: str = "success",
    model: str = "google/gemini-4-hydrogen",
    learning_mechanism: str = "None (zero-shot)",
) -> SimpleNamespace:
    return SimpleNamespace(
        status=status,
        location="fake.eval",
        eval=SimpleNamespace(
            model=model,
            metadata={
                "harness": "Inspect + LangChain direct multi-turn",
                "learning_mechanism": learning_mechanism,
            },
        ),
        samples=samples,
    )


def test_unscored_samples_count_as_failures_and_mark_run_incomplete() -> None:
    log = _log(
        [
            _sample("DT-01", scenario_id="DT-01", scored=True, passed=True),
            _sample("DT-02", scenario_id="DT-02", scored=False, error="timeout"),
            _sample("DT-03", scenario_id="DT-03", scored=False),
        ]
    )
    records = sd.extract_deterministic_records(log)
    assert len(records) == 3
    assert [r.scored for r in records] == [True, False, False]
    assert [r.passed for r in records] == [True, False, False]

    summaries = sd.summarize_deterministic_records(records)
    assert len(summaries) == 1
    s = summaries[0]
    assert s.trials_count == 3
    assert s.passed_count == 1
    assert s.unscored_count == 2
    assert s.complete is False
    assert s.pass_rate == pytest.approx(1 / 3, abs=1e-4)

    md = sd.format_deterministic_markdown(summaries, records)
    assert "1/3 (33%)" in md
    assert "INCOMPLETE RUN" in md
    assert "2 attempted sample(s)" in md
    assert "100%" not in md


def test_non_success_log_exits_nonzero(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake_log = tmp_path / "failed.eval"
    fake_log.write_text("placeholder", encoding="utf-8")

    monkeypatch.setattr(
        sd,
        "read_eval_log",
        lambda *_args, **_kwargs: _log([], status="error"),
    )

    rc = sd.main([str(fake_log)])
    assert rc == 1
    err = capsys.readouterr().err
    assert "failed.eval" in err
    assert "status=error" in err


def test_matrix_keys_by_arm_and_epoch_without_overwriting() -> None:
    sop_log = _log(
        [
            _sample("DT-01", scenario_id="DT-01", epoch=1, passed=True),
            _sample("DT-01", scenario_id="DT-01", epoch=2, passed=False),
        ],
        learning_mechanism="Domain skill (SOP)",
    )
    zs_log = _log(
        [
            _sample("DT-01", scenario_id="DT-01", epoch=1, passed=False),
            _sample("DT-01", scenario_id="DT-01", epoch=2, passed=False),
        ],
        learning_mechanism="None (zero-shot)",
    )
    records = sd.extract_deterministic_records(sop_log) + sd.extract_deterministic_records(zs_log)
    summaries = sd.summarize_deterministic_records(records)
    assert len(summaries) == 2

    md = sd.format_deterministic_markdown(summaries, records)
    assert "[Domain skill (SOP)]" in md
    assert "[None (zero-shot)]" in md
    assert "1/2 (e1:PASS, e2:FAIL)" in md
    assert "0/2 (e1:FAIL, e2:FAIL)" in md
