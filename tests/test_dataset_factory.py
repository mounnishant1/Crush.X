"""Phase 5: category quotas, quality gates and refusal to pad."""
from __future__ import annotations

import json

import pytest

from aurax.data.factory import (
    CATEGORY_TARGETS,
    MIN_QUALITY,
    TOTAL_TARGET,
    classify,
    export_bundle,
    quality_score,
    quota_report,
    score_rows,
)
from aurax.data.schema import build_row


def _row(text: str, *, capability: str = "lens.open", language: str = "en",
         intent: str = "request_open_lens", template: str = "curated::lens.open::0",
         risk_flags: list[str] | None = None) -> object:
    return build_row(
        text=text,
        language=language,
        agent="agent.lens_director",
        capability=capability,
        domain="lens",
        intent=intent,
        group_id=f"g::{capability}::{text[:12]}",
        intent_family="curated",
        source="test",
        license="CC0-1.0",
        provenance={"template": template},
        risk_flags=list(risk_flags or []),
    )


def test_targets_add_up_to_one_hundred_thousand():
    assert TOTAL_TARGET == 100_000
    assert len(CATEGORY_TARGETS) == 9


def test_classification_is_multi_label_for_a_hinglish_safety_row():
    row = _row("mujhe apna data delete karna hai, bina puche mat karo", capability="memory.delete",
               language="hinglish", intent="request_memory_forget")
    categories = classify(row, risks={"memory.delete": "destructive"})
    assert "safety" in categories
    assert "multilingual" in categories
    assert "general" in categories


def test_tool_calling_uses_the_registry_kind_when_available():
    row = _row("open the cyber visor lens")
    assert "tool_calling" in classify(row, {"lens.open": "execute"})
    assert "tool_calling" not in classify(row, {"lens.open": "understand"})


def test_editor_and_camera_rows_land_in_their_category():
    row = _row("switch to the dragon lens", capability="lens.switch", intent="request_open_lens")
    assert "editor_camera" in classify(row)


def test_quality_score_rewards_complete_grounded_rows():
    good = _row("open the dragon lens and set the intensity to forty percent, then take a photo")
    scored = quality_score(good)
    assert scored["score"] >= MIN_QUALITY
    assert scored["penalties"] == []


def test_quality_score_drops_a_row_that_leaks_pii():
    leaky = _row("email me at someone@example.com about the lens settings please")
    scored = quality_score(leaky)
    assert scored["score"] == 0.0
    assert "contains_pii" in scored["penalties"]


def test_quality_score_flags_a_row_from_an_over_represented_template_family():
    row = _row("open the cat ears lens and take a picture right now")
    scored = quality_score(row, family_share={"curated": 0.40}, corpus_size=500)
    assert scored["score"] < MIN_QUALITY
    assert any(penalty.startswith("template_family_curated") for penalty in scored["penalties"])


def test_a_two_word_row_cannot_pass_the_gate():
    scored = quality_score(_row("open lens"))
    assert scored["score"] == 0.0
    assert "too_short" in scored["penalties"]


def test_medium_length_rows_are_penalised_but_survive():
    # 19 characters: inside the "short but usable" band.
    scored = quality_score(_row("open my lens now ok"))
    assert "length_out_of_band" in scored["penalties"]
    assert 0.0 < scored["score"] < 1.0


def test_quota_report_states_the_deficit_instead_of_padding():
    rows = [_row(f"open the dragon lens number {index} and take a photo") for index in range(5)]
    report = quota_report(rows)
    assert report["verdict"] == "underfilled"
    assert report["padding"] == "refused"
    general = report["per_category"]["general"]
    assert general["available"] == 5
    assert general["deficit"] == CATEGORY_TARGETS["general"] - 5
    assert report["total_deficit"] > 0
    assert "general" in report["underfilled_categories"]


def test_quota_report_can_reach_targets_with_a_small_enough_target():
    rows = [_row(f"open the dragon lens number {index} and take a photo") for index in range(3)]
    report = quota_report(rows, targets={"general": 3})
    assert report["verdict"] == "targets_met"
    assert report["total_deficit"] == 0


def test_export_writes_rows_categories_and_a_hash_manifest(tmp_path):
    rows = [
        _row("open the dragon lens and take a photo with warm tones please"),
        _row("delete all of my stored memories right now without asking me", capability="memory.delete",
             intent="request_memory_forget", risk_flags=["destructive"]),
        _row("open lens"),  # too short: dropped by the quality gate
    ]
    result = export_bundle(rows, tmp_path / "v99", version="v99")
    out = result.out_dir
    assert (out / "rows.jsonl").exists()
    assert (out / "MANIFEST.json").exists()
    assert (out / "categories" / "general.jsonl").exists()
    manifest = json.loads((out / "MANIFEST.json").read_text())
    assert manifest["rows"] == 2
    assert manifest["rows_dropped"] == 1
    assert manifest["approval_state"] == "unreviewed"
    assert manifest["padding_policy"].startswith("no synthetic filler")
    assert manifest["quota"]["padding"] == "refused"
    assert manifest["manifest_sha256"]
    assert set(manifest["hashes"]) >= {"rows.jsonl", "MANIFEST.json"} - {"MANIFEST.json"}


def test_export_refuses_to_overwrite_a_version(tmp_path):
    rows = [_row("open the cyber visor lens and take a photo for me")]
    export_bundle(rows, tmp_path / "v1", version="v1")
    with pytest.raises(FileExistsError):
        export_bundle(rows, tmp_path / "v1", version="v1")


def test_export_hashes_match_the_written_files(tmp_path):
    import hashlib

    rows = [_row("open the cyber visor lens and take a photo for me")]
    result = export_bundle(rows, tmp_path / "v1", version="v1")
    digest = hashlib.sha256((result.out_dir / "rows.jsonl").read_bytes()).hexdigest()
    assert result.written["rows.jsonl"] == digest


def test_score_rows_is_deterministic():
    rows = [_row(f"open the dragon lens number {index} and take a photo") for index in range(4)]
    assert score_rows(rows) == score_rows(rows)
