# AURA-X Story Motion X — multi-agent specialist training

Date: 2026-12-20 · Branch `arena/7270e3f7-crush-x` · Base model `Qwen2.5-1.5B-Instruct` (unchanged)

**Status: dataset, harness and gates complete and verified. No adapter was trained.
The promotion gate returns REJECT. Nothing in this document claims otherwise.**

## 1. The two premises that had to be checked first

The brief opens with two instructions that assume facts. Both were checked
against the repository before any work started, and both assumptions were wrong:

| Brief says | Repository says |
|---|---|
| "Inspect the existing R164 and R168 training checkpoints and evaluation reports before selecting a baseline" | `artifacts/R164`, `artifacts/R168` and `adapters/r16*` **do not exist**. R164 is recorded as a mission-brief claim with `artifact_present: false`; R168 was added to `registry/historical_claims.json` this round and the reconciler confirms it is **NOT FOUND**. The only trainable artefact that exists is `artifacts/gpu/cpu-validation-1/` — a 12-step CPU control run on a tiny random GPT-2 that the harness itself labels `tiny_control: true, promotable: false`. |
| "Use verified production source … Feed.jsx, StoryLibrary.jsx, V318 Story Cube, R5 Story Panel Motion, V302, V304, V322" | **None of these exists in this repository.** `Feed.jsx`, `StoryLibrary.jsx`, `V318`, `V302`, `V304`, `V322` return zero matches across every source, doc and data file. What exists is the shared runtime (`web/runtime/*`), the editor engine (`editor/`), the Unity bridge (`UnityProjects/CrushXLensEngine/Assets/Scripts/Bridge/`) and the tooling in `tools/`. |

So there is no checkpoint to inspect and no story source to read. Rather than
invent either, the pipeline now **enforces** both facts:

- `registry/historical_claims.json` records R168 as absent, with the reconciler
  as the evidence;
- every dataset row that talks about code cites a path and a symbol, and
  `aurax.data.grounding` resolves them against the working tree during the build
  — a fabricated citation **fails the build** (exit 3);
- rows about `Feed.jsx`/`StoryLibrary.jsx`/V318/V322 carry the `source_absent`
  flag and cite `missing:<name>`, which the grounding checker verifies is still
  absent. If someone adds `Feed.jsx` tomorrow, the build fails until the dataset
  is updated, instead of silently teaching a stale negative.

## 2. The ten specialists — eight new, two reused

The brief says to reuse existing agent roles instead of duplicating them. Two of
the ten already exist; inventing a second agent for them would split the label
space for no gain. `registry/specialists.json` is the machine-readable record.

| Requested | Decision | Agent | Capability | Status |
|---|---|---|---|---|
| Story Motion Architecture | new | `agent.story_motion_architect` | `motion.transition_design` | frontend_only |
| 3D Graphics and GPU | new | `agent.graphics_gpu` | `graphics.compositor_authoring` | frontend_only |
| Gesture and Physics | new | `agent.gesture_physics` | `gesture.arbitration` | frontend_only |
| Media Playback | new | `agent.media_playback` | `media.playback_ownership` | frontend_only |
| Story and Highlights Integration | new | `agent.story_integration` | `story.highlight_integration` | frontend_only |
| UI/UX Premium Design | new | `agent.premium_interface` | `interface.premium_surface` | frontend_only |
| Performance Optimization | new | `agent.performance_optimizer` | `performance.frame_budget` | frontend_only |
| Android Native Integration | new | `agent.android_native` | `android.native_bridge` | native_only |
| Regression Testing | **reused** | `agent.code_analyst` | `code.explain` | implemented |
| Production Release | **reused** | `agent.tool_authorization` | `verify.authz_scope` | implemented |

`frontend_only` / `native_only` are load-bearing: they mean "code that serves this
capability exists, but not in the Aurax backend". Marking them `implemented`
would claim an executor that does not exist. Registry: **43 agents, 94
capabilities, 20 engines, 157/157 evidence references verified.**

## 3. Knowledge and transitions are data, not prose

`aurax/registry/specialists.py` holds the twelve technical domains and the eleven
premium transitions as structured records. Each transition carries four fields
that the training rows are generated from:

| Field | Why it exists |
|---|---|
| `math` | the geometry a specialist must be able to derive (e.g. apparent scale is `p/(p+z)`) |
| `symptom` | what the user reports |
| `cause` | the root cause, not the symptom |
| `check` | the test that would have caught it |

Transitions: **Interactive 3D Cube, 3D Carousel, Depth Zoom, Page Curl, Cinematic
Parallax, Motion Blur, Portal, 3D Shutter, Liquid Morph, Cinematic Split Reveal,
3D Orbit** — each taught for select / implement / optimize / diagnose / test.

A worked example of why structure beats prose: the `page_curl` record says the
fold radius must stay `>= 1 px` because the clip polygon self-intersects when the
drag overshoots. That single sentence becomes a diagnosis row, a patch row, a
regression-test row and an architecture row, all consistent, because they are
generated from one verified statement instead of written four times.

## 4. Dataset v3

`datasets/v3/` (immutable; **`datasets/LATEST` still points at v2** — v3 is a
candidate, not the accepted dataset):

| Metric | Value |
|---|---|
| Rows after dedupe | **1,385** (train 980 / validation 177 / test 228) |
| Specialist rows | **314** across all 10 specialists |
| Families | 14: technical_qa, source_reasoning, bug_diagnosis, corrective_patch, architecture_decision, gesture_conflict, animation_math, performance_analysis, regression_test, collaboration, failure_recovery, release_readiness, negative, ambiguous |
| Transitions covered | **11/11** |
| Source citations checked | **299 checked, 299 resolved** (259 to existing code, 40 verified-absent claims) |
| Duplicates removed | 122 (near-duplicate threshold 0.85) |
| Label conflicts | **0** (see below) |
| Semantic overlaps | 0 |
| PII rows | 0 |
| Credential rows (AKIA / gh*_ / sk- / JWT / PEM / `password=`) | **0** — scanned and removed like PII, patterns recorded in the manifest |
| Leakage audit | **ok** — no group and no normalised text crosses splits |
| Human approval | **0/1,385** |

Two things are worth calling out because they were bugs first:

- **Label conflicts were 26, then zero.** Generic prompts ("is this ready to
  ship?") were emitted once per specialist with ten different labels — a
  contradictory answer set. Each prompt now carries its specialist's subject, so
  one sentence has one correct answer.
- **Transitions were split across train and test.** Groups were keyed by
  `capability::family::transition`, so a transition's *diagnosis* could sit in
  train while its *patch* sat in test. Grouping is now by **source lineage**:
  `capability::lineage::<transition>`, and `test_each_transition_lives_in_exactly_one_split`
  enforces it.

Splits are stratified so every specialist has held-out rows (the splitter gained
`require_test_coverage`, which also fixed a real bug: a coverage group added to
test was still in validation, so the set difference dropped it).

## 5. Training stage S

The existing pipeline has stages A–L, and explicitly refuses to invent free-form
reasoning targets. Stage **S** ("Story Motion X specialist reasoning") extends that
contract rather than breaking it: it emits an example **only** when the row has a
human-authored `provenance.gold` answer. A row without one produces nothing, so
the stage cannot be filled with model-generated reasoning. It runs before L, so
the independent regression stage still runs last.

Provisional SFT build: **4,164 examples** across stages A, B, E, G, K, **S (210)**.
Approved-only build: **0** — because the review ledger is empty.

SFT manifests are now written per **(version, mode)** —
`artifacts/gpu/sft_manifest_v3_provisional.json` — after a real bug was found: the
shared `sft_manifest_provisional.json` let the test suite's v2 build silently
replace v3's evidence. The top-level file is now a documented pointer, and
`test_sft_manifest_is_per_version_and_mode` fails if that regresses.

## 6. Evaluation — what can be measured without a model

`artifacts/aurax/specialist-eval.json` (`python -m aurax.cli specialists eval`):

| Gate | Result |
|---|---|
| `dataset_leakage_clean` | **pass** (0 group leaks, 0 text leaks) |
| `heldout_covers_every_specialist` | **pass** (10/10) |
| `heldout_depth_sufficient` | **fail** — `spec.regression` 1, `spec.release` 1, `spec.story_integration` 2 held-out rows (threshold 3) |
| `heldout_is_grounded` | **pass** |
| `executable_checks_pass` | **pass (6/6)** |
| `base_model_present` | **fail** — Qwen2.5-1.5B-Instruct is not in this repository |
| `candidate_adapter_present` | **fail** — nothing has been trained on a GPU |

All twelve mission dimensions are present in the report and **every score is
`null`** with `model.status = "model_unavailable"`. A null is the honest output of
an evaluator with no model; a plausible number would be a fabrication. The
command exits **3** rather than 0, so CI cannot mistake "not evaluated" for "fine".

The six executable checks are real: they integrate a damped spring and prove a
critically damped one does not overshoot; compute `p/(p+z)` and show a linear `z`
is an ease-in; multiply quaternions and show the two orders differ; and — the one
that started as a wrong expectation — show that two independently rounded
split-reveal insets leave a **1 px seam** at 50 % on a 393 px viewport while
`b = width - a` never does. That is the bug the transition table predicts, proven
by arithmetic.

## 7. Promotion gate

`python -m aurax.cli specialists decide` → `artifacts/aurax/promotion-decision.json`:

```
DECISION: REJECT
failed gates:
  dataset_approved            0/1385 rows approved
  heldout_evaluated           status=model_unavailable
  heldout_improvement         no measured delta
  general_reasoning_retention requires a loaded model
  multilingual_retention      requires a loaded model
  integrity_manifest          missing candidate adapter hash
accepted_model_preserved: true
```

Ten mandatory gates; no override flag exists. Three of them are deliberately
hard to satisfy, because they are the ones the mission cares about:

- `heldout_improvement` needs a measured delta ≥ **0.05** over the base model on
  the *same* held-out split — low training loss cannot satisfy it;
- `general_reasoning_retention` / `multilingual_retention` must not drop by more
  than **0.02**;
- `gates_closed` fails if anyone opens `production_qualified`,
  `execution_authorized` or `auto_promote` to make a candidate pass.

And the gate is not a constant: `test_promotion_can_pass_when_every_gate_is_satisfied`
drives it to `PROMOTE` with complete (synthetic) evidence, so the refusals above
mean something.

## 8. Windows commands (RTX 4090 host)

`tools/train_specialists.ps1` wraps the existing launcher; it does not reimplement
training. **It has not been executed — there is no Windows or GPU here, and
PowerShell is not installed in this sandbox, so only its structure was checked.**

```powershell
cd C:\Crush.X
.\.venv\Scripts\python.exe -m pip install -r requirements-gpu.txt

# 1. specialist manifest + registry evidence (157/157 required)
.\.venv\Scripts\python.exe -m aurax.cli specialists manifest
.\.venv\Scripts\python.exe -m aurax.registry.verify

# 2. dataset v3 (immutable; skip if the directory exists)
.\.venv\Scripts\python.exe -m aurax.data.build --version v3
.\.venv\Scripts\python.exe -m aurax.cli gpu dataset --dataset-version v3

# 3. review the rows (a named human, row by row) — nothing trains before this
.\.venv\Scripts\python.exe -m aurax.cli data review queue --limit 40
.\.venv\Scripts\python.exe -m aurax.cli data review approve --ids row_...,row_... --reviewer yourname

# 4. preflight, SFT, sequential QLoRA (stage S first), telemetry, eval, gate
powershell -NoProfile -ExecutionPolicy Bypass -File tools\train_specialists.ps1 `
  -Repo C:\Crush.X `
  -ModelDir C:\models\Qwen2.5-1.5B-Instruct `
  -DatasetVersion v3 `
  -Stages S,B,E,G,K `
  -MaxSteps 600

# 5. evaluation and the promotion decision, standalone
.\.venv\Scripts\python.exe -m aurax.cli specialists eval `
  --base-model-dir C:\models\Qwen2.5-1.5B-Instruct `
  --candidate-adapter artifacts\gpu\runs\R167-story-motion-x\stage_S
.\.venv\Scripts\python.exe -m aurax.cli specialists decide `
  --candidate-adapter artifacts\gpu\runs\R167-story-motion-x\stage_S
```

The script stops with a non-zero exit if preflight fails, if the leakage audit
fails, if grounding fails, if the evidence check fails, or if the promotion gate
rejects. GPU telemetry is sampled every 15 s to
`artifacts/gpu/telemetry/gpu-<stamp>.csv` (timestamp, name, temp, utilisation,
memory, power) — and if no samples are captured, the script says so rather than
attaching an empty file to a claim.

Training parameters are inherited from the existing trainer and are **not**
inflated here: 4-bit nf4 QLoRA, r=16 α=32, gradient accumulation, gradient
checkpointing, length-sorted dynamic batching, eval-based early stopping,
checkpoint resume, last-3 pruning, and the 16 GB VRAM budget that made preflight
refuse on this box. Epochs and steps are chosen by the runner from measured
validation results, not by adding more.

## 9. Integrity

`artifacts/aurax/SHA256SUMS.txt` covers the dataset (rows and every split),
manifests, SFT files, both specialist report artefacts, the specialist manifest,
the registry files and this document.

Two derived reports are generated from the evaluation artefact so they cannot
drift from it: `reports/SPECIALIST_CAPABILITY.md` (per specialist: role, agent,
held-out rows, transitions, which of the twelve dimensions have evidence) and
`reports/SPECIALIST_REGRESSION.md` (gate table, executable checks, the two
retention gates that read `null`, and the promotion decision).

## 10. What is true, and what is not

**True and verified here:** 43 agents / 94 capabilities with 157/157 evidence;
v3 built with 0 label conflicts, 0 PII, 0 credential rows, clean leakage audit and
299/299 grounded citations; all 10 specialists represented in the held-out split and all 11
transitions covered; stage S derives targets only from authored answers; 6/6
executable checks pass including the 1 px seam proof; the promotion gate rejects
with six named reasons; 140 pytest tests pass.

**Not done, and not claimed:** no adapter was trained; the base model is not
present; no GPU telemetry exists; no general-reasoning or multilingual retention
numbers exist (they need a model); no rows are human-approved; no candidate has
been compared to the base model; `datasets/LATEST` is still v2. Gates remain
`production_qualified=false`, `execution_authorized=false`, `auto_promote=false`.
