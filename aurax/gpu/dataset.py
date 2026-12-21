"""Convert approved routing rows into supervised fine-tuning examples.

Two hard rules:

1. **approved only** - unless ``provisional=True`` is passed explicitly, a row
   must appear in the review ledger as approved by a named human.
2. **no invented targets** - an example is only produced when a gold target can
   be derived from the row's own labels. Stages whose target must be written by a
   human (free-form reasoning traces, safety rationale) produce **zero** examples
   and are skipped by the runner rather than filled with model output.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

from ..config import PATHS
from ..data.loader import Dataset
from ..utils import now_iso, read_json, sha256_file, write_json
from .stages import STAGES, Stage, select_rows

#: Stages whose target is derivable from row labels alone.
DERIVABLE_STAGES = {"A", "B", "E", "G", "K", "S"}

CHAT_TEMPLATE = (
    "<|im_start|>system\n{system}<|im_end|>\n"
    "<|im_start|>user\n{user}<|im_end|>\n"
    "<|im_start|>assistant\n{assistant}<|im_end|>\n"
)


@dataclass
class SFTExample:
    row_id: str
    stage: str
    text: str
    prompt: str
    completion: str
    language: str
    group_id: str

    def as_chat(self) -> str:
        return CHAT_TEMPLATE.format(system=BASE_SYSTEM_FOR_STAGE[self.stage],
                                    user=self.text, assistant=self.completion)

    def as_dict(self) -> dict[str, Any]:
        return {
            "row_id": self.row_id, "stage": self.stage, "text": self.text,
            "prompt": self.prompt, "completion": self.completion,
            "language": self.language, "group_id": self.group_id,
        }


def _system_for(stage: Stage) -> str:
    return stage.system_prompt


BASE_SYSTEM_FOR_STAGE = {stage.key: _system_for(stage) for stage in STAGES}


def _targets(row: dict, stage_key: str) -> dict[str, Any] | None:
    labels = row.get("labels", {})
    if stage_key == "A":
        return {"intent": labels.get("intent"), "agent": labels.get("agent")}
    if stage_key == "B":
        return {"capability": labels.get("capability"), "domain": labels.get("domain")}
    if stage_key == "E":
        return {
            "language": row.get("language"),
            "capability": labels.get("capability"),
            "intent": labels.get("intent"),
        }
    if stage_key == "G":
        return {"ok": True, "capability": labels.get("capability"),
                "agent": labels.get("agent")}
    if stage_key == "S":
        # Specialist reasoning is derivable only from an authored gold answer.
        gold = (row.get("provenance") or {}).get("gold")
        if not gold:
            return None
        return {
            "agent": labels.get("agent"),
            "capability": labels.get("capability"),
            "answer": gold,
            "sources": [s.get("path") for s in ((row.get("provenance") or {}).get("sources") or [])],
        }
    if stage_key == "K":
        capability = labels.get("capability", "")
        if not capability.startswith(("lens.", "capture.", "post.", "reel.", "msg.",
                                      "feed.", "discover.", "ui.", "auth.", "profile.",
                                      "media.")):
            return None
        return {"capability": capability, "action": "propose", "requires_approval": True}
    return None


def build_examples(dataset: Dataset, stage: Stage, *, provisional: bool,
                   languages: Iterable[str] | None = None) -> list[SFTExample]:
    if stage.key not in DERIVABLE_STAGES:
        return []
    approved = dataset.ledger.approved() if dataset.ledger else set()
    # Held-out isolation: the independent test split must never reach an SFT file.
    # Exclusion is by group as well as by row id, because groups are the unit of
    # separation used when splitting.
    test_row_ids = {row.row_id for row in dataset.test}
    test_groups = {row.group_id for row in dataset.test}
    rows = [row.as_dict() for row in dataset.train] + \
           [row.as_dict() for row in dataset.validation]
    rows = [r for r in rows
            if r["row_id"] not in test_row_ids and r.get("group_id") not in test_groups]
    if not provisional:
        rows = [r for r in rows if r["row_id"] in approved]
    rows = select_rows(rows, stage)
    if languages:
        keep = set(languages)
        rows = [r for r in rows if r.get("language") in keep]

    examples: list[SFTExample] = []
    for row in rows:
        target = _targets(row, stage.key)
        if not target:
            continue
        completion = json.dumps(target, sort_keys=True, ensure_ascii=False)
        examples.append(SFTExample(
            row_id=row["row_id"], stage=stage.key, text=row["text"],
            prompt=BASE_SYSTEM_FOR_STAGE[stage.key], completion=completion,
            language=row.get("language", "en"), group_id=row.get("group_id", ""),
        ))
    return examples


def write_stage_file(examples: list[SFTExample], stage: Stage, version: str,
                     provisional: bool) -> Path:
    out_dir = PATHS.datasets / version / "sft"
    out_dir.mkdir(parents=True, exist_ok=True)
    suffix = "provisional" if provisional else "approved"
    path = out_dir / f"stage_{stage.key}_{suffix}.jsonl"
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        for example in examples:
            fh.write(json.dumps(example.as_dict(), ensure_ascii=False) + "\n")
    return path


def build_all(dataset: Dataset, version: str, *, provisional: bool) -> dict[str, Any]:
    report: dict[str, Any] = {
        "dataset_version": version,
        "provisional": provisional,
        "generated_at": now_iso(),
        "stages": {},
    }
    for stage in STAGES:
        examples = build_examples(dataset, stage, provisional=provisional)
        entry: dict[str, Any] = {
            "stage": stage.key,
            "name": stage.name,
            "examples": len(examples),
            "derivable": stage.key in DERIVABLE_STAGES,
            "metric": stage.metric,
            "target": stage.target,
        }
        if examples:
            path = write_stage_file(examples, stage, version, provisional)
            entry["path"] = str(path.relative_to(PATHS.root))
            entry["sha256"] = sha256_file(path)
            entry["languages"] = sorted({e.language for e in examples})
        else:
            entry["skipped_reason"] = (
                "no approved human-authored targets for this stage yet"
                if not provisional or stage.key not in DERIVABLE_STAGES
                else "no rows matched this stage"
            )
        report["stages"][stage.key] = entry
    report["trainable_stages"] = [k for k, v in report["stages"].items() if v["examples"] > 0]
    report["skipped_stages"] = [k for k, v in report["stages"].items() if v["examples"] == 0]
    report["total_examples"] = sum(v["examples"] for v in report["stages"].values())
    # Two builds coexist: the approved-only build (what training may use without
    # acknowledgement) and the provisional build (unreviewed rows, non-promotable).
    # Writing one must never erase evidence of the other.
    mode = "provisional" if provisional else "approved"
    manifest_dir = PATHS.artifact_dir("gpu")
    # Evidence is per (version, mode). A v2 build used to overwrite the v3
    # provisional manifest because both wrote `sft_manifest_provisional.json`;
    # the test suite runs a v2 build, which silently replaced the v3 evidence.
    write_json(manifest_dir / f"sft_manifest_{version}_{mode}.json", report)
    # `sft_manifest_<mode>.json` is now only a pointer to the most recent build
    # of that mode, and says which dataset version it describes.
    write_json(manifest_dir / f"sft_manifest_{mode}.json",
               {"schema": "aurax-sft-latest-v1", "note": "last build of this mode; "
                "authoritative per-version files are sft_manifest_<version>_<mode>.json",
                "dataset_version": version, **report})
    combined_path = manifest_dir / "sft_manifest.json"
    combined = read_json(combined_path, default={}) or {}
    modes = combined.get("modes", {})
    modes[f"{version}:{mode}"] = {
        "generated_at": report.get("generated_at"),
        "dataset_version": version,
        "total_examples": report["total_examples"],
        "trainable_stages": report["trainable_stages"],
        "skipped_stages": report["skipped_stages"],
        "stages": {k: {"examples": v["examples"], "path": v.get("path"),
                       "sha256": v.get("sha256")} for k, v in report["stages"].items()},
    }
    write_json(combined_path, {"schema": "aurax-sft-manifest-v2",
                               "latest_mode": mode, "modes": modes})
    return report


def main(argv: list[str] | None = None) -> int:
    import sys
    from ..data.loader import load_dataset

    argv = list(sys.argv[1:] if argv is None else argv)
    provisional = "--provisional" in argv
    version = None
    for index, arg in enumerate(argv):
        if arg == "--version" and index + 1 < len(argv):
            version = argv[index + 1]
    dataset = load_dataset(version)
    report = build_all(dataset, dataset.version, provisional=provisional)
    for key, entry in report["stages"].items():
        status = f"{entry['examples']:>5d} examples" if entry["examples"] else \
            f"skipped ({entry.get('skipped_reason', '')[:50]})"
        print(f"  stage {key}: {status}")
    print(f"total examples: {report['total_examples']} "
          f"(trainable stages: {report['trainable_stages']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
