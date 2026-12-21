# Specialist regression report — Story Motion X

Generated 2026-12-21T11:21:11Z from `artifacts/aurax/specialist-eval.json`.

## Dataset-side gates (measurable without a model)

| Gate | Result | Evidence |
|---|---|---|
| `dataset_leakage_clean` | pass | group_leak_count=0, text_leak_count=0 |
| `heldout_covers_every_specialist` | pass | covered=10, expected=10 |
| `heldout_is_grounded` | pass | checked=43, failed=0 |
| `executable_checks_pass` | pass | passed=6, total=6 |
| `base_model_present` | **fail** | reason=Qwen2.5-1.5B-Instruct is not in this repository; download on the GPU host |
| `candidate_adapter_present` | **fail** | reason=no candidate adapter exists; nothing has been trained on a GPU |

## Executable checks

| Check | Dimension | Result | Observed |
|---|---|---|---|
| `spring_settle` | mathematics_and_physics | pass | {'peak': 1.0, 'settled_at': 0.55, 'damping_ratio': 0.969} |
| `perspective_scale` | mathematics_and_physics | pass | {'scales': [1.0, 0.888889, 0.8, 0.666667], 'step_deltas': [0.111111, 0.088889, 0.133333]} |
| `quaternion_identity` | mathematics_and_physics | pass | {'q_times_conjugate': [1.0, 0.0, 0.0, 0.0], 'yaw_then_pitch': [0.951251, 0.167731, 0.25488 |
| `split_reveal_rounding` | code_correctness | pass | {'independent_rounding_worst_gap': 1, 'derived_complement_worst_gap': 0, 'first_independen |
| `velocity_decay` | regression_prevention | pass | {'steps': 177, 'final': 9.34667e-07} |
| `source_grounding` | source_grounded_reasoning | pass | {'real': True, 'fake_symbol': False, 'absent_claim': True} |

## Capability-retention gates (need a model)

| Gate | Value | Result | Reason |
|---|---|---|---|
| `general_reasoning_retention` | None | None | requires a loaded model; none is present in this environment |
| `multilingual_retention` | None | None | requires a loaded model; none is present in this environment |

These two gates exist so that specialist training cannot quietly cost the
model its general reasoning or its multilingual ability. They read `null`
because no model was loaded: an unmeasured gate is not a passed gate.

## Promotion decision

**REJECT** — 7 failed gate(s).

- `dataset_approved`
- `heldout_evaluated`
- `heldout_improvement`
- `heldout_depth_sufficient`
- `general_reasoning_retention`
- `multilingual_retention`
- `integrity_manifest`

Reasons:

- dataset_approved: 0/1385 rows approved
- heldout_evaluated: status=model_unavailable
- heldout_improvement: no measured delta
- heldout_depth_sufficient: thin coverage: {'spec.story_integration': 2, 'spec.regression': 1, 'spec.release': 1}
- general_reasoning_retention: requires a loaded model; none is present in this environment
- multilingual_retention: requires a loaded model; none is present in this environment
- integrity_manifest: missing candidate adapter hash

The accepted model is preserved: True.
