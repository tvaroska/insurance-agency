"""Regression tests for E-43 (workbench dual-check/evidence blocking) and M2-1 release checks."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

import blind_audit_workbench as wb
import score_blind_audit as sba


def _make_key(items: list[dict]) -> str:
    return json.dumps({"schema_version": "1.2", "grader_version": "v0.9.6", "total_items": len(items), "items": items})


def test_parse_sheet_state_rejects_dual_checked_duplicates_and_contradictions() -> None:
    dual = "## AUD-01 — Workflow 01\n- [x] `PASS`\n- [x] `FAIL`\n- **Rater Note:** both\n"
    with pytest.raises(ValueError, match="both PASS and FAIL"):
        wb.parse_sheet_state(dual)

    dup = (
        "## AUD-01 — Workflow 01\n- [x] `PASS`\n- [ ] `FAIL`\n- **Rater Note:** a\n"
        "## AUD-01 — Workflow 01\n- [ ] `PASS`\n- [x] `FAIL`\n- **Rater Note:** b\n"
    )
    with pytest.raises(ValueError, match="Duplicate audit_id"):
        wb.parse_sheet_state(dup)

    contra_pass = "## AUD-01 — Workflow 01\n- [x] `PASS`\n- [ ] `FAIL`\n- **Rater Note:** [C1=N C2=Y C3=Y] bad\n"
    with pytest.raises(ValueError, match="contradictory verdict"):
        wb.parse_sheet_state(contra_pass)

    contra_fail = "## AUD-01 — Workflow 01\n- [ ] `PASS`\n- [x] `FAIL`\n- **Rater Note:** [C1=Y C2=NA C3=Y] weird\n"
    with pytest.raises(ValueError, match="contradictory verdict"):
        wb.parse_sheet_state(contra_fail)


def test_workbench_html_renders_eval_read_error_and_truncated_fallback_flags() -> None:
    html = wb.HTML_TEMPLATE.read_text(encoding="utf-8")
    assert "eval_read_error" in html
    assert "using_truncated_fallback" in html
    assert "evidence_blocked" in html
    assert "evidence-alert" in html


def test_workbench_blocks_marking_on_missing_or_truncated_evidence_and_contradictions(tmp_path: Path) -> None:
    sheet = tmp_path / "sheet.md"
    key = tmp_path / "key.json"
    sheet.write_text(
        """# Sample
**Rater ID:** alice

## AUD-01 — Workflow 01 (`01-realistic-natural`)
- **Prompt:** Truncated prompt...
- **Agent Final Reply:** Truncated reply...

- [ ] `PASS`
- [ ] `FAIL`
- **Rater Note:** 
""",
        encoding="utf-8",
    )
    key.write_text(
        _make_key(
            [
                {
                    "audit_id": "AUD-01",
                    "scenario_id": "01",
                    "sample_id": "01-realistic-natural",
                    "epoch": 1,
                    "eval_file": "missing.eval",
                    "artifacts_dir": "artifacts/missing",
                    "grader_passed": True,
                    "grader_score": 0.9,
                    "arm": "a",
                }
            ]
        ),
        encoding="utf-8",
    )

    store = wb.BlindAuditStore(sheet_path=sheet, key_path=key, gym_root=tmp_path, allow_historical=True)
    detail = store.get_item_detail("AUD-01")
    assert detail["evidence_blocked"] is True
    assert detail["eval_read_error"] is not None
    assert detail["using_truncated_fallback"] is True

    with pytest.raises(ValueError, match="Cannot mark AUD-01"):
        store.save_verdict("AUD-01", True, "Y", "Y", "Y", "attempt")

    # HTTP POST /api/verdict returns 400 when blocked
    server = wb.create_server(store, host="127.0.0.1", port=0)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/verdict",
            data=json.dumps({"audit_id": "AUD-01", "passed": True, "c1": "Y", "c2": "Y", "c3": "Y"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            opener.open(req)
        assert exc_info.value.code == 400
    finally:
        server.shutdown()
        server.server_close()


def test_score_blind_audit_release_check_gates_completeness_raters_and_mismatches(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    key = tmp_path / "key.json"
    key.write_text(
        _make_key(
            [
                {"audit_id": "AUD-01", "sample_id": "01-realistic-natural", "arm": "a", "epoch": 1, "grader_passed": True, "grader_score": 0.95},
                {"audit_id": "AUD-02", "sample_id": "02-realistic-natural", "arm": "b", "epoch": 1, "grader_passed": False, "grader_score": 0.40},
            ]
        ),
        encoding="utf-8",
    )

    blank_a = tmp_path / "blank_a.md"
    blank_b = tmp_path / "blank_b.md"
    blank_a.write_text("# Audit\n**Rater ID:** alice\n\n## AUD-01\n- [ ] `PASS`\n- [ ] `FAIL`\n## AUD-02\n- [ ] `PASS`\n- [ ] `FAIL`\n", encoding="utf-8")
    blank_b.write_text("# Audit\n**Rater ID:** bob\n\n## AUD-01\n- [ ] `PASS`\n- [ ] `FAIL`\n## AUD-02\n- [ ] `PASS`\n- [ ] `FAIL`\n", encoding="utf-8")

    # Progress mode still exits 0 on blank sheets, while --release-check fails closed
    assert sba.main([str(blank_a), "--sheet-b", str(blank_b), "--key", str(key), "--allow-historical"]) == 0
    capsys.readouterr()
    with pytest.raises(SystemExit, match="incomplete"):
        sba.main([str(blank_a), "--sheet-b", str(blank_b), "--key", str(key), "--allow-historical", "--release-check"])

    # Duplicate rater ID rejected
    full_a = tmp_path / "full_a.md"
    full_dup = tmp_path / "full_dup.md"
    full_b = tmp_path / "full_b.md"
    full_a.write_text("# Audit\n**Rater ID:** Alice\n\n## AUD-01\n- [x] `PASS`\n- [ ] `FAIL`\n## AUD-02\n- [ ] `PASS`\n- [x] `FAIL`\n", encoding="utf-8")
    full_dup.write_text("# Audit\n**Rater ID:** alice\n\n## AUD-01\n- [x] `PASS`\n- [ ] `FAIL`\n## AUD-02\n- [ ] `PASS`\n- [x] `FAIL`\n", encoding="utf-8")
    full_b.write_text("# Audit\n**Rater ID:** Bob\n\n## AUD-01\n- [x] `PASS`\n- [ ] `FAIL`\n## AUD-02\n- [x] `PASS`\n- [ ] `FAIL`\n", encoding="utf-8")

    with pytest.raises(SystemExit, match="Duplicate rater ID"):
        sba.main([str(full_a), "--sheet-b", str(full_dup), "--key", str(key), "--allow-historical", "--release-check"])

    # Mismatched audit ID rejected
    mismatch = tmp_path / "mismatch.md"
    mismatch.write_text("# Audit\n**Rater ID:** Bob\n\n## AUD-01\n- [x] `PASS`\n- [ ] `FAIL`\n## AUD-99\n- [ ] `PASS`\n- [x] `FAIL`\n", encoding="utf-8")
    with pytest.raises(SystemExit, match="mismatched|missing audit IDs"):
        sba.main([str(full_a), "--sheet-b", str(mismatch), "--key", str(key), "--allow-historical", "--release-check"])

    # Valid distinct complete pair passes and discloses reduced consensus denominator (1/2)
    rc = sba.main([str(full_a), "--sheet-b", str(full_b), "--key", str(key), "--allow-historical", "--release-check"])
    assert rc == 0
    out = capsys.readouterr().out
    assert "n=1/2; 1 inter-rater disagreement(s) excluded" in out
