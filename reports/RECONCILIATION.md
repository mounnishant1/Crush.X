# AURA-X recovery and reconciliation - release R166

Generated: 2026-12-19

## 1. Recovery verdict (unchanged, and it is not a placeholder)

**R88–R165 do not exist in this repository.** The checkout is `e5c8953`
(`Merge pull request #100 from mounnishant1/arena/6aa2b27f-crush-x`). The search
covered: every commit object, every ref, `git log --all`, `git fsck --lost-found`,
dangling commits/blobs, the working tree, and all untracked directories. There are
no AURA-X branches, tags, notes, reflog entries, packs, bundles, LFS objects or
archives from that period.

Consequences, stated plainly:

| Claimed item | Reality in this repo | What was done |
|---|---|---|
| R163 GPU adapter | not present (no `*.safetensors`, no `adapter_config.json`, no adapter LFS pointer) | GPU package written and CPU-validated; **no adapter exists** |
| R164 CPU router | not present | rebuilt as `artifacts/router/R166-cpu-r1..r5` |
| R155 failure diagnostics | not present | re-derived from current evidence only; never cited as recovered |
| Approved datasets | not present | rebuilt as `datasets/v1` and `datasets/v2`, approvals = **0** |
| Eval reports / hashes | not present | regenerated from the code that exists now |
| Reviewed rows | not present | review ledger created and left **empty** (0/1112 approved) |

Nothing from that period is referenced anywhere in the code as if it had been
recovered. `R163`/`R164`/`R155` appear only in this document, as the claims that
could not be substantiated.

## 2. What the baseline actually is today

| Layer | Path | Evidence |
|---|---|---|
| Registry | `registry/` + `aurax/registry/` | 35 agents, 86 capabilities, 20 engines, 141/141 references verified |
| Pipeline | `aurax/pipeline/` | 9 stages, trace on every request |
| Data | `datasets/v1`, `datasets/v2` | 1112 rows, 794/164/154 split, 58/58 capability coverage |
| Router | `aurax/router/`, `artifacts/router/` | 5 candidate runs, `LATEST.json` → `R166-cpu-r5` (provisional, not promotable) |
| Serving | `aurax/serving/` | `/health`, `/v1/models`, `/v1/route`, `/v1/chat`, `/v1/chat/stream`, `/metrics` |
| Integration | `aurax/integrations/crushx.py` | 9 features / 35 app capabilities, 0 missing from registry |
| App | `index.html`, `UnityProjects/CrushXLensEngine/` | the real product; 10 real lens ids mirrored |
| GPU | `aurax/gpu/` | stages A–L, candidates, preflight, dataset→SFT, QLoRA trainer, runner, evaluator |
| Eval | `aurax/eval/` | per-agent / per-capability / per-language report with CIs |
| Tests | `tests/` | 116 tests, all passing |

## 3. Registry reconciliation against the real product

The registry is derived from `index.html` and the Unity lens project, not invented:

- 86 capabilities, each carrying an `evidence` pointer such as
  `index.html::function signUp`. Verification resolves every pointer in the file.
- Status distribution: 51 implemented, 19 frontend_only, 11 native_only, 3 stub,
  2 unavailable. `video.edit_clip` and `avatar.speak` are the honest negatives:
  the app has no video-editing or avatar runtime, so the pipeline says so instead
  of pretending.
- The app surface check reports `features=9, capabilities=35,
  missing_from_registry=[]` — the app exposes nothing the registry cannot name.
- Verification was **strengthened** during this pass: capabilities are now also
  required to reference an existing engine and an existing agent (previously only
  the evidence string was checked). It still passes 141/141.

## 4. Baselines that were preserved rather than retrained

- Router runs r1–r4 are kept on disk and remain loadable; r5 is the latest, and
  `LATEST.json` names it explicitly. Nothing was deleted or overwritten.
- Rejected variants are preserved *as documented negative results*: OOD-only
  gating scored 0.690 balanced accuracy versus 0.905 for `router_confidence`, and
  is recorded in `MANIFEST.unknown_gate.dev_selection`.
- The gate threshold was not lowered to make numbers look better. The capability
  label threshold stays 0.6; a **separate** accept threshold (0.9, taken from the
  selected gate) was added, which is stricter, not looser.

## 5. Data reconciliation and two real defects found

Building the SFT view surfaced two defects that would have invalidated any
training claim:

1. **Held-out leakage.** `build_examples` drew from `dataset.rows`, so all 154
   test rows appeared in every SFT file. Fixed: SFT is built from train +
   validation only, excluding test rows by `row_id` **and** `group_id`. Example
   count changed from 2799 (contaminated) to 3372 (clean, because stage A became
   derivable — see next point) over 958 non-test rows.
2. **Stage A was silently empty.** Its `capability_prefixes` (`intent.`, `route.`)
   matched no real capability, so "intent and role classification" produced zero
   examples even though every row carries intent + agent labels. Fixed by
   selecting the corpus for stage A.

A third defect was found in the gate itself: `predictor.threshold` and
`abstain_threshold` were both 0.6, so the `confirm` tier was unreachable and a
read-type *execute* capability could run on 0.6 confidence without asking. The
tiers are now 0.6 / 0.9 and the pipeline returns `needs_clarification` with a
proposed action for `confirm`-tier executables instead of executing.

## 6. Dataset state (honest)

| Item | Value |
|---|---|
| Rows | 1112 (train 794 / validation 164 / test 154) |
| Capability coverage | 58 of 86 (the other 28 have no authored rows yet) |
| Agent coverage | 28 of 35 |
| Licences | CC0-1.0 / CC-BY-4.0, recorded per row |
| PII | scrubbed at authoring and re-checked at load |
| Human approvals | **0** — the ledger is empty and nothing may be claimed as reviewed |
| Synthetic share | 0.784 of rows are template-authored; every row records `synthetic: true` |

Training on unreviewed rows requires `--provisional`, which permanently marks the
result non-promotable. That flag was used only for CPU code-path validation.

## 7. Commands to reproduce everything in this report

```bash
export PYTHONPATH=/path/to/Crush.X
.venv/bin/python -m aurax.registry.reconcile     # registry vs app surface
.venv/bin/python -m aurax.data.build --version v2
.venv/bin/python -m aurax.router.train --run-id R166-cpu-r5
.venv/bin/python -m aurax.eval.report --dataset-version v2 --split test
.venv/bin/python -m aurax.gpu.dataset --version v2 --provisional
.venv/bin/python -m aurax.gpu.preflight --dataset-version v2
.venv/bin/python -m pytest tests/ -q
```
