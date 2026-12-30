"""Tests for the Paper 1 release index and fail-closed audit/stats defaults (M1e-1)."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

import blind_audit_workbench as wb
import factorial_stats as fs
import release_index as ri
import score_blind_audit as sba


def test_paper1_release_index_pins_guide_digest_and_four_active_manifests() -> None:
    idx = ri.load_release_index()
    assert idx["grader_revision"] == "v0.9.6"
    assert ri.verify_guide_digest() == idx["guide_sha256"]

    manifests = idx["active_manifests"]
    assert set(manifests.keys()) == {"natural_6_arms", "natural_oss_floor", "vague", "adversarial"}
    unique_dirs: set[str] = set()
    for meta in manifests.values():
        mpath = ri.GYM_ROOT / meta["path"]
        assert mpath.is_file()
        assert hashlib.sha256(mpath.read_bytes()).hexdigest() == meta["sha256"]
        doc = json.loads(mpath.read_text(encoding="utf-8"))
        assert len(doc["trials"]) == meta["total_trials"]
        unique_dirs.update(t["artifacts_dir"] for t in doc["trials"])
    assert len(unique_dirs) == 2240


def test_three_script_defaults_and_active_v096_packet(tmp_path: Path) -> None:
    # 1. factorial_stats defaults to refreshed v0.9.6 adversarial manifest (+20.67 pp)
    assert fs.DEFAULT_MANIFEST == ri.GYM_ROOT / "eval" / "results" / "v0.9.6" / "adversarial-replay-manifest.json"
    rep = fs.analyze_factorial_manifest(n_resamples=500)
    assert rep["pooled_sop_lift"]["diff_pp"] == pytest.approx(20.67, abs=0.01)

    # 2 & 3. workbench and scorer default to the ready v0.9.6 M2-1a packet
    assert wb.DEFAULT_SHEET == ri.GYM_ROOT / "eval" / "results" / "v0.9.6" / "blind-audit-60-sheet.md"
    assert sba.DEFAULT_SHEET == wb.DEFAULT_SHEET
    store = wb.BlindAuditStore()
    assert store.list_items()["total"] == 60
    summary = sba.score_audit(sba.DEFAULT_SHEET, sba.DEFAULT_KEY)
    assert summary["total_key_items"] == 60
    assert summary["marked_count"] == 0

    # Historical v0.9.4 packet is still refused without explicit --allow-historical
    v094_sheet = ri.GYM_ROOT / "eval" / "results" / "v0.9.4" / "blind-audit-60-sheet.md"
    v094_key = ri.GYM_ROOT / "eval" / "results" / "v0.9.4" / "blind-audit-60-key.json"
    with pytest.raises(ValueError, match="Stale or mismatched"):
        wb.BlindAuditStore(sheet_path=v094_sheet, key_path=v094_key)
    with pytest.raises(SystemExit, match="Stale or mismatched"):
        sba.main([str(v094_sheet), "--key", str(v094_key)])

    # Pending status still disables rating fail-closed when index status != "ready"
    pending_index = tmp_path / "pending-index.json"
    idx = ri.load_release_index()
    idx["blind_audit_packet"]["status"] = "pending_m2_1a_rebuild"
    pending_index.write_text(json.dumps(idx), encoding="utf-8")
    with pytest.raises(ValueError, match="M2-1a"):
        wb.BlindAuditStore(index_path=pending_index)
    with pytest.raises(ValueError, match="M2-1a"):
        sba.score_audit(sba.DEFAULT_SHEET, sba.DEFAULT_KEY, index_path=pending_index)


def test_ready_index_refuses_missing_stale_mismatched_and_mixed_revisions(tmp_path: Path) -> None:
    ready_index = tmp_path / "index.json"
    ready_index.write_text(
        json.dumps(
            {
                "schema_version": "1.0",
                "release_tag": "v0.9.6",
                "grader_revision": "v0.9.6",
                "guide_path": "eval/inspect/evergreen_domain_skill.md",
                "guide_sha256": ri.verify_guide_digest(),
                "default_factorial_manifest": "eval/results/v0.9.6/adversarial-replay-manifest.json",
                "active_manifests": {},
                "blind_audit_packet": {
                    "expected_version": "v0.9.6",
                    "expected_grader_version": "v0.9.6",
                    "status": "ready",
                    "sheet_path": "eval/results/v0.9.6/blind-audit-60-sheet.md",
                    "key_path": "eval/results/v0.9.6/blind-audit-60-key.json",
                },
            }
        ),
        encoding="utf-8",
    )

    sheet = tmp_path / "sheet.md"
    key = tmp_path / "key.json"
    sheet.write_text("## AUD-01 — Workflow 01\n- [x] `PASS`\n- [ ] `FAIL`\n- **Rater Note:** ok\n", encoding="utf-8")

    # Missing key rejected
    with pytest.raises(ValueError, match="not found"):
        ri.validate_audit_packet(sheet, key, index_path=ready_index)

    # Stale grader_version rejected
    key.write_text(
        json.dumps({"grader_version": "v0.9.5", "items": [{"audit_id": "AUD-01", "grader_passed": True, "grader_score": 0.9, "sample_id": "01", "arm": "a", "epoch": 1}]}),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Stale or mismatched"):
        ri.validate_audit_packet(sheet, key, index_path=ready_index)

    # Mixed revisions inside one key rejected even with allow_historical=True
    key.write_text(
        json.dumps(
            {
                "grader_version": "v0.9.6",
                "items": [
                    {"audit_id": "AUD-01", "grader_version": "v0.9.5", "grader_passed": True, "grader_score": 0.9, "sample_id": "01", "arm": "a", "epoch": 1},
                    {"audit_id": "AUD-02", "grader_version": "v0.9.6", "grader_passed": False, "grader_score": 0.2, "sample_id": "02", "arm": "a", "epoch": 1},
                ],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="mixes grader revisions"):
        ri.validate_audit_packet(sheet, key, allow_historical=True, index_path=ready_index)

    # Superseded v0.9.4 16-20 item inside a v0.9.6 packet rejected
    key.write_text(
        json.dumps(
            {
                "grader_version": "v0.9.6",
                "packet_version": "v0.9.6",
                "items": [
                    {
                        "audit_id": "AUD-01",
                        "grader_passed": True,
                        "grader_score": 0.9,
                        "sample_id": "18-realistic-adversarial",
                        "arm": "a",
                        "epoch": 1,
                        "artifacts_dir": "eval/results/v0.9.4/artifacts/gemini-4-hydrogen/realistic-adversarial/18-realistic-adversarial-e1",
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="superseded v0.9.4 16-20"):
        ri.validate_audit_packet(sheet, key, index_path=ready_index)

    # Mixed grader revisions inside factorial manifest rejected
    mixed_manifest = tmp_path / "mixed.json"
    mixed_manifest.write_text(
        json.dumps(
            {
                "trials": [
                    {"model": "m", "learning_mechanism": "Domain skill (SOP)", "scenario_id": "01", "seed": "realistic", "passed": True, "grader_version": "v0.9.5"},
                    {"model": "m", "learning_mechanism": "None (zero-shot)", "scenario_id": "01", "seed": "realistic", "passed": False, "grader_version": "v0.9.6"},
                ]
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="mixed grader revisions"):
        fs.analyze_factorial_manifest(mixed_manifest)
