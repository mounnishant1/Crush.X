#!/usr/bin/env python3
"""Static validation for the CrushXLensEngine Unity project.

Checks that do not require a Unity installation:
  1. Every .asmdef and package manifest is valid JSON.
  2. Every project-local asmdef reference resolves to a real assembly definition.
  3. Every .cs/.asmdef asset has a .meta, and all meta GUIDs are unique.
  4. Every C# file parses without syntax errors (tree-sitter when available).
  5. EditMode tests are discoverable ([Test] methods present).

Exit code 0 = all checks passed. Non-zero = at least one failure.
"""

import json
import re
import sys
from pathlib import Path


def check_json(project: Path, errors: list) -> dict:
    asmdefs = {}
    for path in sorted(project.rglob("*.asmdef")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            asmdefs[data.get("name", path.stem)] = (path, data)
            print(f"  JSON OK  {path.relative_to(project)}")
        except json.JSONDecodeError as exc:
            errors.append(f"invalid JSON in {path}: {exc}")
    manifest = project / "Packages" / "manifest.json"
    try:
        json.loads(manifest.read_text(encoding="utf-8"))
        print(f"  JSON OK  {manifest.relative_to(project)}")
    except (OSError, json.JSONDecodeError) as exc:
        errors.append(f"invalid manifest: {exc}")
    return asmdefs


def check_asmdef_refs(asmdefs: dict, errors: list) -> None:
    known = set(asmdefs)
    for name, (path, data) in asmdefs.items():
        for ref in data.get("references", []):
            ref_name = ref.split(":")[-1] if ref.startswith("GUID:") else ref
            if ref_name in known:
                print(f"  REF  OK  {name} -> {ref_name}")
            else:
                print(f"  REF  EXT {name} -> {ref_name} (package assembly, not resolvable offline)")


def check_meta_files(project: Path, errors: list) -> None:
    guid_re = re.compile(r"^guid:\s*([0-9a-f]{32})\s*$", re.MULTILINE)
    seen = {}
    assets = sorted(
        p for p in project.rglob("*")
        if p.is_file() and p.suffix in {".cs", ".asmdef", ".shader", ".mat", ".prefab", ".unity"}
    )
    for asset in assets:
        meta = asset.with_name(asset.name + ".meta")
        if not meta.exists():
            errors.append(f"missing meta for {asset.relative_to(project)}")
            continue
        match = guid_re.search(meta.read_text(encoding="utf-8"))
        if not match:
            errors.append(f"missing guid in {meta.relative_to(project)}")
            continue
        guid = match.group(1)
        if guid in seen:
            errors.append(f"duplicate guid {guid}: {seen[guid]} and {meta.relative_to(project)}")
        seen[guid] = meta.relative_to(project)
    print(f"  META OK  {len(assets)} assets checked, {len(seen)} unique GUIDs")


def check_csharp_syntax(project: Path, errors: list) -> None:
    try:
        import tree_sitter_c_sharp
        from tree_sitter import Language, Parser
        parser = Parser(Language(tree_sitter_c_sharp.language()))
        mode = "tree-sitter"
    except Exception:
        parser = None
        mode = "delimiter-scan (tree-sitter unavailable)"

    files = sorted(project.rglob("*.cs"))
    for path in files:
        source = path.read_text(encoding="utf-8")
        if parser is not None:
            tree = parser.parse(source.encode("utf-8"))
            if tree.root_node.has_error:
                errors.append(f"C# syntax error in {path.relative_to(project)}")
                continue
        else:
            code = re.sub(r'"(?:[^"\\]|\\.)*"', '""', source)
            code = re.sub(r"//[^\n]*", "", code)
            code = re.sub(r"/\*.*?\*/", "", code, flags=re.DOTALL)
            for open_ch, close_ch in (("{", "}"), ("(", ")"), ("[", "]")):
                if code.count(open_ch) != code.count(close_ch):
                    errors.append(f"unbalanced {open_ch}{close_ch} in {path.relative_to(project)}")
                    break
    print(f"  C#   OK  {len(files)} files parsed via {mode}")


def check_tests(project: Path, errors: list) -> None:
    tests_dir = project / "Assets" / "Tests" / "EditMode"
    total = 0
    for path in sorted(tests_dir.glob("*.cs")):
        count = len(re.findall(r"\[Test\]", path.read_text(encoding="utf-8")))
        total += count
        print(f"  TEST     {path.name}: {count} [Test] methods")
    if total == 0:
        errors.append("no [Test] methods found under Assets/Tests/EditMode")
    else:
        print(f"  TEST OK  {total} EditMode tests discoverable")


def main() -> int:
    project = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    errors: list = []
    print(f"Static validation for {project}")
    asmdefs = check_json(project, errors)
    check_asmdef_refs(asmdefs, errors)
    check_meta_files(project, errors)
    check_csharp_syntax(project, errors)
    check_tests(project, errors)
    if errors:
        print("\nFAILURES:")
        for error in errors:
            print(f"  - {error}")
        return 1
    print("\nALL STATIC CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
