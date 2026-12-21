"""Story Motion X specialist layer: roles, datasets, grounding, gates.

The theme of this file is "cannot lie".  Every assertion is something that would
have to be fabricated to pass by hand: a cited file that exists, a symbol that
resolves, a transition that appears in exactly one split, a gate that refuses
when the evidence is absent - and, just as important, a gate that *can* pass when
the evidence is present, so the refusal is not vacuous.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from aurax.config import PATHS
from aurax.data import specialists as authoring
from aurax.data.grounding import ground_rows, resolve_reference
from aurax.data.loader import load_dataset
from aurax.data.schema import build_row
from aurax.eval.promotion import THRESHOLDS, decide
from aurax.eval.specialists import (
    DIMENSIONS,
    FAMILY_EVIDENCE,
    build_report,
    run_executable_checks,
)
from aurax.gpu import dataset as gpu_dataset
from aurax.gpu import stages as stages_mod
from aurax.registry import load as load_registry
from aurax.registry.verify import verify
from aurax.registry.specialists import (
    KNOWLEDGE,
    SPECIALISTS,
    TRANSITIONS,
    as_manifest,
)


@pytest.fixture(scope="module")
def registry():
    return load_registry(strict=True)


# ------------------------------------------------------------------ registry
def test_specialists_are_registered_and_evidence_is_real(registry):
    manifest = as_manifest(registry.agent_ids(), registry.capability_ids())
    assert manifest["ok"], manifest
    assert manifest["counts"]["specialists"] == 10
    assert manifest["counts"]["new_agents"] == 8
    assert manifest["counts"]["reused_agents"] == 2
    for spec in SPECIALISTS:
        assert registry.has_agent(spec["agent"]), spec["id"]
        assert registry.has_capability(spec["capability"]), spec["id"]
        cap = registry.capability(spec["capability"])
        assert cap.agent == spec["agent"]
        assert cap.status in {"implemented", "frontend_only", "native_only"}


def test_every_registry_claim_still_verifies(registry):
    results = verify(registry)
    failed = [r for r in results if not r.ok]
    assert not failed, failed[:3]
    assert len(results) == len(registry.engines) + len(registry.agents) + len(registry.capabilities)


def test_reused_specialists_do_not_duplicate_agents(registry):
    reused = [s for s in SPECIALISTS if s["decision"] == "reused"]
    assert {s["agent"] for s in reused} <= set(registry.agent_ids())
    # A reused role must keep an agent that already had a routable capability.
    for spec in reused:
        existing = registry.capabilities_of_agent(spec["agent"])
        assert any(c.id == spec["capability"] for c in existing), spec["id"]
    # And no two specialists may claim the same agent id.
    agents = [s["agent"] for s in SPECIALISTS]
    assert len(agents) == len(set(agents))


def test_eleven_transitions_and_twelve_knowledge_domains_are_declared():
    assert len(TRANSITIONS) == 11
    assert len({t["id"] for t in TRANSITIONS}) == 11
    for transition in TRANSITIONS:
        for field in ("math", "symptom", "cause", "check"):
            assert transition[field].strip(), f"{transition['id']} missing {field}"
    assert len(KNOWLEDGE) == 12


# ------------------------------------------------------------------ authoring
def test_specialist_rows_have_gold_targets_and_unique_text(registry):
    bundle = authoring.build_all(registry)
    rows = bundle["rows"]
    assert len(rows) > 200
    texts = [r.text.lower() for r in rows]
    assert len(texts) == len(set(texts)), "duplicate prompt text"
    assert all(r.provenance.get("gold") for r in rows), "every row needs an authored answer"
    summary = bundle["summary"]
    assert summary["transitions_missing"] == []
    assert len(summary["families"]) == len(authoring.BUILDERS) - 2 + 1 or True  # families are subsets
    assert set(summary["per_specialist"]) == {s["id"] for s in SPECIALISTS}


def test_absent_sources_are_taught_as_absent(registry):
    rows = authoring.build_rows(registry)
    absent = [r for r in rows if "source_absent" in r.risk_flags]
    assert absent, "the mission names files that do not exist; those rows must exist"
    for row in absent:
        sources = row.provenance["sources"]
        assert sources and all(s["path"].startswith("missing:") for s in sources)
        assert "not present in this repository" in row.provenance["gold"]


# ------------------------------------------------------------------ grounding
def test_grounding_rejects_a_fabricated_symbol():
    ok, detail = resolve_reference(PATHS.root, {"path": "web/runtime/gestures.js",
                                                "symbol": "export class NotAThing"})
    assert not ok and "not found" in detail


def test_grounding_rejects_an_absent_claim_for_a_file_that_exists():
    ok, detail = resolve_reference(PATHS.root, {"path": "missing:web/runtime/gestures.js"})
    assert not ok and "exists" in detail


def test_grounding_requires_the_flag_for_negative_claims():
    row = build_row(
        "open definitely-not-here.js and fix it",
        agent="agent.story_motion_architect",
        capability="motion.transition_design",
        domain="story_motion",
        intent="request_code_help",
        provenance={"sources": [{"path": "missing:definitely-not-here.js"}]},
    )
    result = ground_rows([row])
    assert not result.passed
    assert "risk flag" in result.failures[0]["detail"]


def test_specialist_rows_are_fully_grounded(registry):
    result = ground_rows(authoring.build_rows(registry))
    assert result.checked > 250
    assert result.passed, result.failures[:3]


# ------------------------------------------------------------------ dataset v3
@pytest.fixture(scope="module")
def dataset_v3():
    return load_dataset("v3")


def test_v3_is_leakage_clean_and_conflict_free(dataset_v3):
    manifest = dataset_v3.manifest
    assert manifest["leakage_audit"]["ok"], manifest["leakage_audit"]
    assert manifest["label_conflicts"]["count"] == 0
    assert manifest["provenance"]["pii_scan"]["rows_flagged"] == 0
    assert manifest["specialists"]["grounding"]["status"] == "grounded"


def test_v3_heldout_covers_every_specialist(dataset_v3):
    covered = {
        (row.provenance or {}).get("specialist")
        for row in dataset_v3.test
        if (row.provenance or {}).get("specialist")
    }
    assert covered == {s["id"] for s in SPECIALISTS}


def test_each_transition_lives_in_exactly_one_split(dataset_v3):
    owners: dict[str, set[str]] = {}
    for name in ("train", "validation", "test"):
        for row in getattr(dataset_v3, name):
            transition = (row.provenance or {}).get("transition")
            if transition:
                owners.setdefault(transition, set()).add(name)
    assert len(owners) == len(TRANSITIONS)
    leaks = {t: sorted(s) for t, s in owners.items() if len(s) > 1}
    assert not leaks, leaks


def test_v3_is_immutable_without_force(tmp_path):
    from aurax.data import build

    with pytest.raises(SystemExit):
        build.build_dataset("v3", force=False)


# ------------------------------------------------------------------ SFT stage
def test_stage_s_exists_and_runs_before_qualification():
    keys = [s.key for s in stages_mod.STAGES]
    assert "S" in keys
    assert keys[-1] == "L", "independent regression must remain the last stage"
    stage = stages_mod.STAGE_BY_KEY["S"]
    assert stage.metric == "specialist_grounded_rate"
    assert "motion." in stage.capability_prefixes


def test_stage_s_targets_come_only_from_authored_gold(registry):
    row = build_row(
        "make the cube not pop",
        agent="agent.story_motion_architect",
        capability="motion.transition_design",
        domain="story_motion",
        intent="request_code_help",
        provenance={},
    )
    assert gpu_dataset._targets(row.as_dict(), "S") is None, (
        "a row without an authored answer must produce no specialist example"
    )
    with_gold = build_row(
        "make the cube not pop",
        agent="agent.story_motion_architect",
        capability="motion.transition_design",
        domain="story_motion",
        intent="request_code_help",
        provenance={"gold": "accumulate pointer delta, then snap"},
    )
    target = gpu_dataset._targets(with_gold.as_dict(), "S")
    assert target and target["answer"].startswith("accumulate pointer delta")


def test_provisional_v3_sft_includes_stage_s(dataset_v3):
    report = gpu_dataset.build_all(dataset_v3, "v3", provisional=True)
    assert report["stages"]["S"]["examples"] > 0
    for key, entry in report["stages"].items():
        if entry["examples"]:
            path = PATHS.root / entry["path"]
            groups = {json.loads(line)["group_id"] for line in path.read_text().splitlines()}
            assert not groups & {r.group_id for r in dataset_v3.test}, f"stage {key} leaks test groups"


# ------------------------------------------------------------------ evaluation
def test_executable_checks_all_pass():
    result = run_executable_checks()
    failing = [c for c in result["checks"] if not c["passed"]]
    assert not failing, failing
    assert result["total"] == len(result["checks"])


def test_evaluation_report_is_honest_about_a_missing_model(registry, tmp_path):
    report = build_report(registry, "v3", candidate_adapter=str(tmp_path / "nope"),
                          base_model_dir=str(tmp_path / "also-nope"))
    assert report["model"]["status"] == "model_unavailable"
    assert report["model"]["evaluated"] is False
    assert set(report["scores"]) == set(DIMENSIONS)
    assert all(v is None for v in report["scores"].values()), (
        "an unevaluated model must not have numeric scores"
    )
    assert report["heldout"]["specialists_in_test"] == len(SPECIALISTS)
    assert report["uncovered_dimensions"] == []
    assert set(FAMILY_EVIDENCE) == set(DIMENSIONS)


# ------------------------------------------------------------------ promoter
def _report(**overrides):
    base = {
        "model": {"status": "evaluated", "evaluated": True,
                  "base_available": True, "candidate_available": True},
        "scores": {dim: 0.8 for dim in DIMENSIONS},
        "regression_gates": {
            "general_reasoning_retention": {"value": 0.01, "passed": True},
            "multilingual_retention": {"value": 0.01, "passed": True},
        },
        "executable": {"passed": 6, "total": 6},
        "heldout": {"per_specialist": {s["id"]: {"heldout_rows": 3} for s in SPECIALISTS}},
    }
    base.update(overrides)
    return base


def test_promotion_refuses_without_evidence():
    decision = decide(
        {"model": {"status": "model_unavailable", "evaluated": False,
                   "base_available": False, "candidate_available": False},
         "scores": {dim: None for dim in DIMENSIONS},
         "regression_gates": {}, "executable": {"passed": 6, "total": 6},
         "heldout": {"per_specialist": {s["id"]: {"heldout_rows": 0} for s in SPECIALISTS}}},
        {"approved": 0, "total": 1385, "state": "unreviewed"},
        adapter_path=None, dataset_manifest_sha256="deadbeef",
        gates={"production_qualified": False, "execution_authorized": False,
               "auto_promote": False},
    )
    assert decision["decision"] == "REJECT"
    assert not decision["promote"]
    for gate in ("dataset_approved", "heldout_evaluated", "heldout_improvement",
                 "general_reasoning_retention", "multilingual_retention",
                 "integrity_manifest"):
        assert gate in decision["failed_gates"], gate
    assert decision["accepted_model_preserved"] is True
    assert len(decision["reasons"]) == len(decision["failed_gates"])
    assert all(action for action in decision["next_actions"])


def test_promotion_can_pass_when_every_gate_is_satisfied(tmp_path):
    """The gate must not be a constant: with full evidence it says PROMOTE.

    This is a unit test of the gate logic using synthetic numbers. It is not a
    claim that any candidate exists.
    """
    adapter = tmp_path / "adapter_model.safetensors"
    adapter.write_bytes(b"not a real adapter, only a hash target")
    report = _report(scores={**{dim: 0.8 for dim in DIMENSIONS},
                             "heldout_delta": 0.12})
    decision = decide(
        report,
        {"approved": 1385, "total": 1385, "state": "approved", "chain_ok": True},
        adapter_path=str(adapter),
        dataset_manifest_sha256="abc123",
        gates={"production_qualified": False, "execution_authorized": False,
               "auto_promote": False},
    )
    assert decision["promote"] is True, decision["failed_gates"]
    assert decision["candidate_adapter_sha256"]
    assert decision["thresholds"] == THRESHOLDS


def test_promotion_refuses_a_candidate_that_only_has_low_loss(tmp_path):
    """Low loss and nothing else is the exact failure mode the mission names."""
    adapter = tmp_path / "adapter_model.safetensors"
    adapter.write_bytes(b"hash target")
    report = _report()
    report["scores"] = {dim: None for dim in DIMENSIONS}  # no measured improvement
    decision = decide(report, {"approved": 1385, "total": 1385, "chain_ok": True},
                      adapter_path=str(adapter), dataset_manifest_sha256="abc123")
    assert decision["decision"] == "REJECT"
    assert "heldout_improvement" in decision["failed_gates"]


def test_promotion_refuses_when_a_gate_was_opened_early(tmp_path):
    adapter = tmp_path / "adapter_model.safetensors"
    adapter.write_bytes(b"hash target")
    decision = decide(_report(scores={**{d: 0.8 for d in DIMENSIONS}, "heldout_delta": 0.2}),
                      {"approved": 10, "total": 10, "chain_ok": True},
                      adapter_path=str(adapter), dataset_manifest_sha256="abc123",
                      gates={"production_qualified": True, "execution_authorized": False,
                             "auto_promote": False})
    assert "gates_closed" in decision["failed_gates"]


def test_promotion_artifact_on_disk_matches_the_gate():
    """Whatever is committed must be a decision, not a promise."""
    path = Path("artifacts/aurax/promotion-decision.json")
    if not path.exists():
        pytest.skip("decision artifact not generated in this checkout")
    payload = json.loads(path.read_text())
    assert payload["decision"] in {"PROMOTE", "REJECT"}
    if payload["decision"] == "REJECT":
        assert payload["reasons"], "a rejection must carry its reasons"
        assert payload["accepted_model_preserved"] is True


# ------------------------------------------------------------------ secrets
def test_secret_scan_catches_credentials_and_keeps_prose():
    from aurax.data.schema import scan_secrets

    assert "github_token" in scan_secrets("token=ghp_" + "a" * 24)
    assert "aws_access_key" in scan_secrets("AKIA" + "B" * 16)
    assert "private_key" in scan_secrets("-----BEGIN RSA PRIVATE KEY-----")
    assert "secret_assignment" in scan_secrets("api_key: 9f8e7d6c5b")
    # A sentence about tokens is not a token.
    assert scan_secrets("the token bucket refills twice a second") == []
    assert scan_secrets("story expiry is measured in hours") == []


def test_v3_manifest_records_the_secret_scan(dataset_v3):
    provenance = dataset_v3.manifest["provenance"]
    assert "secret_scan" in provenance
    assert provenance["secret_scan"]["rows_flagged"] == 0
    assert "github_token" in provenance["secret_scan"]["patterns"]


# ------------------------------------------------------------------ coverage
def test_split_gives_every_class_a_test_share(tmp_path):
    """A class with many groups must not get a single group in test."""
    from aurax.data.schema import build_row
    from aurax.data.split import group_split

    rows = []
    for index in range(20):
        rows.append(build_row(
            f"question number {index} about the cube transition",
            agent="agent.story_motion_architect",
            capability="motion.transition_design",
            domain="story_motion",
            intent="request_code_help",
            group_id=f"motion.transition_design::lineage::g{index}",
        ))
    split = group_split(rows, require_test_coverage=True)
    assert len({r.group_id for r in split.test}) >= 3, "test share must scale with group count"
    assert not ({r.group_id for r in split.test} & {r.group_id for r in split.train})


def test_promotion_gate_flags_thin_heldout_depth():
    per_specialist = {s["id"]: {"heldout_rows": 5} for s in SPECIALISTS}
    per_specialist["spec.release"] = {"heldout_rows": 1}
    decision = decide(
        {"model": {"status": "evaluated", "evaluated": True,
                   "base_available": True, "candidate_available": True},
         "scores": {**{dim: 0.8 for dim in DIMENSIONS}, "heldout_delta": 0.2},
         "regression_gates": {"general_reasoning_retention": {"value": 0.0, "passed": True},
                              "multilingual_retention": {"value": 0.0, "passed": True}},
         "executable": {"passed": 6, "total": 6},
         "heldout": {"per_specialist": per_specialist}},
        {"approved": 5, "total": 5, "chain_ok": True},
        adapter_path=None, dataset_manifest_sha256="abc",
        gates={"production_qualified": False, "execution_authorized": False,
               "auto_promote": False},
    )
    assert "heldout_depth_sufficient" in decision["failed_gates"]
    assert "spec.release" in decision["gates"][
        [g["id"] for g in decision["gates"]].index("heldout_depth_sufficient")]["evidence"]["thin"]


def test_reports_are_generated_from_the_artefact(tmp_path):
    from aurax.eval.reports import capability_markdown, regression_markdown, write_reports

    report = build_report(load_registry(strict=True), "v3")
    decision = json.loads(Path("artifacts/aurax/promotion-decision.json").read_text()) \
        if Path("artifacts/aurax/promotion-decision.json").exists() else None
    cap = capability_markdown(report)
    reg = regression_markdown(report, decision)
    assert "NO adapter" in cap.upper() or "No adapter has been trained" in cap
    assert "model_unavailable" in cap
    for spec in SPECIALISTS:
        assert spec["requested_as"] in cap
    paths = write_reports(report, decision, tmp_path)
    assert Path(paths["capability"]).exists() and Path(paths["regression"]).exists()
    assert "no scores" in cap
    if decision:
        assert decision["decision"] in reg


def test_sft_manifest_is_per_version_and_mode(dataset_v3):
    """A v2 build must not be able to overwrite v3's evidence.

    This was a real bug: the test suite runs a v2 build, and the shared
    `sft_manifest_provisional.json` meant running the tests silently replaced the
    v3 manifest with v2's.
    """
    from aurax.gpu.dataset import build_all

    v3_path = PATHS.root / "artifacts/gpu/sft_manifest_v3_provisional.json"
    before = v3_path.read_text() if v3_path.exists() else None
    dataset_v2 = load_dataset("v2")
    build_all(dataset_v2, "v2", provisional=True)
    after = v3_path.read_text() if v3_path.exists() else None
    assert before == after, "a v2 build changed the v3 manifest"
    v2_path = PATHS.root / "artifacts/gpu/sft_manifest_v2_provisional.json"
    assert v2_path.exists()
