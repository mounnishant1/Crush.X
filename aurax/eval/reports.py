"""Human-readable specialist reports generated from the evaluation artefact.

Two reports, both derived from `artifacts/aurax/specialist-eval.json` so they
cannot drift from the machine-readable evidence:

* ``reports/SPECIALIST_CAPABILITY.md`` - per specialist: role, agent, held-out
  coverage, transitions covered, which evaluation dimensions have evidence, and
  what is missing.
* ``reports/SPECIALIST_REGRESSION.md`` - the gate table plus the regression gates
  that could not be measured, with the reason.

Neither report contains a score.  Until a candidate adapter exists there is
nothing to score, and a generated document that fills the gap with plausible
numbers is the exact failure this pipeline is built to prevent.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from ..config import PATHS
from ..utils import now_iso, read_json, write_json

CAPABILITY_REPORT = "SPECIALIST_CAPABILITY.md"
REGRESSION_REPORT = "SPECIALIST_REGRESSION.md"


def _table(headers: list[str], rows: list[list[Any]]) -> str:
    out = ["| " + " | ".join(headers) + " |",
           "|" + "|".join("---" for _ in headers) + "|"]
    for row in rows:
        out.append("| " + " | ".join(str(cell) for cell in row) + " |")
    return "\n".join(out)


def capability_markdown(report: dict[str, Any]) -> str:
    heldout = report.get("heldout", {}) or {}
    per_specialist = heldout.get("per_specialist", {}) or {}
    lines = [
        "# Specialist capability report — Story Motion X",
        "",
        f"Generated {now_iso()} from `artifacts/aurax/specialist-eval.json`.",
        "",
        "**No adapter has been trained and no model is present, so this report "
        "contains no scores.** It states what evidence exists for each specialist "
        "and what is missing. A capability is only claimed after a candidate "
        "beats the base model on these held-out rows and clears the promotion gate.",
        "",
        f"- dataset: `{report.get('dataset_version')}` "
        f"(manifest `{str(report.get('dataset_manifest_sha256'))[:16]}…`)",
        f"- specialists: {report.get('specialists')} · transitions: {report.get('transitions')}",
        f"- model status: **{report.get('model', {}).get('status')}**",
        f"- executable checks: {report.get('executable', {}).get('passed')}"
        f"/{report.get('executable', {}).get('total')}",
        "",
        "## Per specialist",
        "",
    ]
    rows = []
    for spec_id, info in sorted(per_specialist.items()):
        rows.append([
            info.get("requested_as", spec_id),
            f"`{info.get('agent')}`",
            info.get("heldout_rows", 0),
            len(info.get("families", [])),
            ", ".join(info.get("transitions", [])) or "—",
            len(info.get("has_evidence_for", [])),
            ", ".join(info.get("missing_evidence_for", [])) or "none",
        ])
    lines.append(_table(
        ["Specialist", "Agent", "Held-out rows", "Families", "Transitions",
         "Dimensions with evidence", "Dimensions without evidence"], rows))
    lines += [
        "",
        "## Transition coverage in the held-out split",
        "",
    ]
    coverage = heldout.get("transition_coverage", {}) or {}
    lines.append(_table(
        ["Transition", "Held-out rows"],
        [[t, n] for t, n in sorted(coverage.items())]))
    lines += [
        "",
        "## Dimensions",
        "",
        f"- With evidence in the held-out split: {', '.join(report.get('covered_dimensions', []))}",
        f"- Without evidence: {', '.join(report.get('uncovered_dimensions', [])) or 'none'}",
        "",
        "## What would change this report",
        "",
        "1. A named human approves rows in the review ledger.",
        "2. Training runs on the GPU host (`tools/train_specialists.ps1`).",
        "3. `python -m aurax.cli specialists eval` is re-run with `--base-model-dir`",
        "   and `--candidate-adapter`, at which point the twelve dimensions gain",
        "   numbers and this section is replaced by a comparison table.",
        "",
    ]
    return "\n".join(lines)


def regression_markdown(report: dict[str, Any], decision: dict[str, Any] | None = None) -> str:
    lines = [
        "# Specialist regression report — Story Motion X",
        "",
        f"Generated {now_iso()} from `artifacts/aurax/specialist-eval.json`.",
        "",
        "## Dataset-side gates (measurable without a model)",
        "",
    ]
    rows = []
    for gate in report.get("gates", []):
        rows.append([f"`{gate['id']}`", "pass" if gate["passed"] else "**fail**",
                     ", ".join(f"{k}={v}" for k, v in (gate.get("evidence") or {}).items()
                               if v is not None)[:120]])
    lines.append(_table(["Gate", "Result", "Evidence"], rows))
    lines += ["", "## Executable checks", ""]
    checks = (report.get("executable", {}) or {}).get("checks", [])
    lines.append(_table(["Check", "Dimension", "Result", "Observed"],
                        [[f"`{c['id']}`", c["dimension"], "pass" if c["passed"] else "**fail**",
                          str(c.get("observed"))[:90]] for c in checks]))
    lines += [
        "",
        "## Capability-retention gates (need a model)",
        "",
    ]
    regression = report.get("regression_gates", {}) or {}
    lines.append(_table(
        ["Gate", "Value", "Result", "Reason"],
        [[f"`{name}`", entry.get("value"), entry.get("passed"),
          entry.get("reason", "")] for name, entry in regression.items()]))
    lines += [
        "",
        "These two gates exist so that specialist training cannot quietly cost the",
        "model its general reasoning or its multilingual ability. They read `null`",
        "because no model was loaded: an unmeasured gate is not a passed gate.",
        "",
    ]
    if decision:
        lines += [
            "## Promotion decision",
            "",
            f"**{decision.get('decision')}** — {len(decision.get('failed_gates', []))} failed gate(s).",
            "",
        ]
        lines += [f"- `{gate}`" for gate in decision.get("failed_gates", [])]
        lines += [
            "",
            "Reasons:",
            "",
        ]
        lines += [f"- {reason}" for reason in decision.get("reasons", [])]
        lines += [
            "",
            f"The accepted model is preserved: {decision.get('accepted_model_preserved')}.",
            "",
        ]
    return "\n".join(lines)


def write_reports(report: dict[str, Any], decision: dict[str, Any] | None = None,
                  out_dir: Path | None = None) -> dict[str, str]:
    out_dir = out_dir or PATHS.reports
    out_dir.mkdir(parents=True, exist_ok=True)
    cap = out_dir / CAPABILITY_REPORT
    reg = out_dir / REGRESSION_REPORT
    cap.write_text(capability_markdown(report), encoding="utf-8")
    reg.write_text(regression_markdown(report, decision), encoding="utf-8")
    return {"capability": str(cap), "regression": str(reg)}


def main(argv: list[str] | None = None) -> int:
    import argparse
    import json

    ap = argparse.ArgumentParser(prog="aurax specialists report")
    ap.add_argument("--eval", default=None)
    ap.add_argument("--decision", default=None)
    ap.add_argument("--out-dir", default=None)
    args = ap.parse_args(argv)
    eval_path = Path(args.eval) if args.eval else PATHS.artifacts / "aurax" / "specialist-eval.json"
    decision_path = (Path(args.decision) if args.decision
                     else PATHS.artifacts / "aurax" / "promotion-decision.json")
    report = read_json(eval_path, default=None)
    if not report:
        print(f"no evaluation report at {eval_path}; run `specialists eval` first")
        return 2
    decision = read_json(decision_path, default=None)
    paths = write_reports(report, decision, Path(args.out_dir) if args.out_dir else None)
    print(json.dumps(paths, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
