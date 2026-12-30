"""Shared Paper 1 release index loader and packet validation (M1e-1)."""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

GYM_ROOT = Path(__file__).resolve().parents[2]
RELEASE_INDEX_PATH = GYM_ROOT / "eval" / "results" / "paper1-release-index.json"

_SUPERSEDED_ADV_16_20_RE = re.compile(
    r"eval/results/v0\.9\.4/(?:realistic-adversarial|artifacts/[^/]+/realistic-adversarial)/(?:.*/)?(?:1[6-9]|20)-"
)


def load_release_index(index_path: Path = RELEASE_INDEX_PATH) -> dict[str, Any]:
    if not index_path.is_file():
        raise ValueError(f"Paper 1 release index not found: {index_path}")
    return json.loads(index_path.read_text(encoding="utf-8"))


def default_factorial_manifest(index_path: Path = RELEASE_INDEX_PATH) -> Path:
    idx = load_release_index(index_path)
    return GYM_ROOT / idx["default_factorial_manifest"]


def default_blind_audit_paths(index_path: Path = RELEASE_INDEX_PATH) -> tuple[Path, Path]:
    idx = load_release_index(index_path)
    pkt = idx["blind_audit_packet"]
    return GYM_ROOT / pkt["sheet_path"], GYM_ROOT / pkt["key_path"]


def verify_guide_digest(index_path: Path = RELEASE_INDEX_PATH, *, gym_root: Path = GYM_ROOT) -> str:
    idx = load_release_index(index_path)
    guide_path = gym_root / idx["guide_path"]
    if not guide_path.is_file():
        raise ValueError(f"Procedure guide missing: {guide_path}")
    actual = hashlib.sha256(guide_path.read_bytes()).hexdigest()
    expected = str(idx["guide_sha256"])
    if actual != expected:
        raise ValueError(
            f"Procedure guide digest mismatch for {idx['guide_path']}: expected {expected}, got {actual}"
        )
    return actual


def validate_manifest_revisions(raw_manifest: dict[str, Any], manifest_label: str = "manifest") -> None:
    """Reject manifests whose trial entries declare conflicting grader revisions."""
    trials = raw_manifest.get("trials")
    if not isinstance(trials, list):
        return
    revisions: set[str] = set()
    top_rev = raw_manifest.get("grader_version") or raw_manifest.get("grader_revision")
    if isinstance(top_rev, str) and top_rev.strip():
        revisions.add(top_rev.strip())
    for t in trials:
        if not isinstance(t, dict):
            continue
        rev = t.get("grader_version") or t.get("grader_revision")
        if isinstance(rev, str) and rev.strip():
            revisions.add(rev.strip())
    if len(revisions) > 1:
        raise ValueError(
            f"Refusing mixed grader revisions in {manifest_label}: {sorted(revisions)}"
        )


def validate_audit_packet(
    sheet_path: Path,
    key_path: Path,
    *,
    allow_historical: bool = False,
    index_path: Path = RELEASE_INDEX_PATH,
) -> dict[str, Any]:
    """Validate that a blind audit sheet/key pair exists and matches the Paper 1 release index.

    Refuses missing, stale, mixed-revision, or pending-M2-1a packets unless `allow_historical=True`
    is explicitly passed for historical inspection.
    """
    idx = load_release_index(index_path)
    pkt = idx["blind_audit_packet"]
    expected_version = str(pkt["expected_version"])
    expected_grader = str(pkt["expected_grader_version"])
    packet_status = str(pkt.get("status") or "")

    if not allow_historical and packet_status != "ready":
        raise ValueError(
            f"Blind audit rating is disabled (status={packet_status!r}) until M2-1a issues "
            f"the {expected_version} packet ({pkt['sheet_path']}). "
            "Pass --allow-historical with explicit historical --sheet/--key paths to inspect archived packets."
        )

    if not sheet_path.is_file():
        raise ValueError(f"Blind audit sheet not found: {sheet_path}")
    if not key_path.is_file():
        raise ValueError(f"Blind audit key not found: {key_path}")

    key_doc = json.loads(key_path.read_text(encoding="utf-8"))
    items = key_doc.get("items")
    if not isinstance(items, list) or len(items) == 0:
        raise ValueError(f"Blind audit key has no items: {key_path}")

    # Always reject mixed grader revisions inside a single key file.
    item_revs = {
        str(it.get("grader_version")).strip()
        for it in items
        if isinstance(it, dict) and it.get("grader_version")
    }
    if len(item_revs) > 1:
        raise ValueError(f"Blind audit key {key_path} mixes grader revisions: {sorted(item_revs)}")

    key_grader = str(key_doc.get("grader_version") or "").strip()
    if item_revs and key_grader and key_grader not in item_revs:
        raise ValueError(
            f"Blind audit key {key_path} header grader_version={key_grader!r} conflicts with item revisions {sorted(item_revs)}"
        )

    if not allow_historical:
        if key_grader != expected_grader:
            raise ValueError(
                f"Stale or mismatched blind audit packet {key_path}: "
                f"grader_version={key_grader!r} != expected {expected_grader!r}"
            )
        pkt_version = str(key_doc.get("packet_version") or "").strip()
        if pkt_version and pkt_version != expected_version:
            raise ValueError(
                f"Mismatched blind audit packet_version={pkt_version!r} != expected {expected_version!r}"
            )
        for it in items:
            for field in ("eval_file", "artifacts_dir"):
                val = str(it.get(field) or "")
                if _SUPERSEDED_ADV_16_20_RE.search(val):
                    raise ValueError(
                        f"Blind audit key {key_path} includes superseded v0.9.4 16-20 adversarial item: {val}"
                    )

    return key_doc
