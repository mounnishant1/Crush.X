# Specialist capability report — Story Motion X

Generated 2026-12-21T11:21:11Z from `artifacts/aurax/specialist-eval.json`.

**No adapter has been trained and no model is present, so this report contains no scores.** It states what evidence exists for each specialist and what is missing. A capability is only claimed after a candidate beats the base model on these held-out rows and clears the promotion gate.

- dataset: `v3` (manifest `53ffea0b5050618e…`)
- specialists: 10 · transitions: 11
- model status: **model_unavailable**
- executable checks: 6/6

## Per specialist

| Specialist | Agent | Held-out rows | Families | Transitions | Dimensions with evidence | Dimensions without evidence |
|---|---|---|---|---|---|---|
| Android Native Integration Agent | `agent.android_native` | 5 | 4 | — | 5 | bug_diagnosis, code_correctness, mathematics_and_physics, multi_agent_coordination, regression_prevention, role_identification, security_and_privacy |
| Gesture and Physics Agent | `agent.gesture_physics` | 7 | 4 | — | 5 | bug_diagnosis, code_correctness, mathematics_and_physics, multi_agent_coordination, regression_prevention, role_identification, source_grounded_reasoning |
| 3D Graphics and GPU Agent | `agent.graphics_gpu` | 5 | 4 | — | 6 | bug_diagnosis, code_correctness, hallucination_resistance, regression_prevention, security_and_privacy, source_grounded_reasoning |
| Media Playback Agent | `agent.media_playback` | 3 | 3 | — | 4 | bug_diagnosis, capability_routing, code_correctness, mathematics_and_physics, multilingual_instruction, regression_prevention, source_grounded_reasoning, technical_correctness |
| Performance Optimization Agent | `agent.performance_optimizer` | 4 | 3 | — | 5 | bug_diagnosis, code_correctness, hallucination_resistance, mathematics_and_physics, regression_prevention, security_and_privacy, source_grounded_reasoning |
| UI/UX Premium Design Agent | `agent.premium_interface` | 4 | 3 | — | 4 | bug_diagnosis, capability_routing, code_correctness, mathematics_and_physics, multilingual_instruction, regression_prevention, security_and_privacy, technical_correctness |
| Regression Testing Agent | `agent.code_analyst` | 1 | 1 | — | 0 | bug_diagnosis, capability_routing, code_correctness, hallucination_resistance, mathematics_and_physics, multi_agent_coordination, multilingual_instruction, regression_prevention, role_identification, security_and_privacy, source_grounded_reasoning, technical_correctness |
| Production Release Agent | `agent.tool_authorization` | 1 | 1 | — | 1 | bug_diagnosis, capability_routing, code_correctness, mathematics_and_physics, multi_agent_coordination, multilingual_instruction, regression_prevention, role_identification, security_and_privacy, source_grounded_reasoning, technical_correctness |
| Story and Highlights Integration Agent | `agent.story_integration` | 2 | 2 | — | 4 | bug_diagnosis, code_correctness, hallucination_resistance, mathematics_and_physics, multi_agent_coordination, regression_prevention, role_identification, security_and_privacy |
| Story Motion Architecture Agent | `agent.story_motion_architect` | 15 | 10 | carousel3d | 11 | security_and_privacy |

## Transition coverage in the held-out split

| Transition | Held-out rows |
|---|---|
| carousel3d | 5 |
| cube | 0 |
| depth_zoom | 0 |
| liquid_morph | 0 |
| motion_blur | 0 |
| orbit3d | 0 |
| page_curl | 0 |
| parallax | 0 |
| portal | 0 |
| shutter | 0 |
| split_reveal | 0 |

## Dimensions

- With evidence in the held-out split: bug_diagnosis, capability_routing, code_correctness, hallucination_resistance, mathematics_and_physics, multi_agent_coordination, multilingual_instruction, regression_prevention, role_identification, security_and_privacy, source_grounded_reasoning, technical_correctness
- Without evidence: none

## What would change this report

1. A named human approves rows in the review ledger.
2. Training runs on the GPU host (`tools/train_specialists.ps1`).
3. `python -m aurax.cli specialists eval` is re-run with `--base-model-dir`
   and `--candidate-adapter`, at which point the twelve dimensions gain
   numbers and this section is replaced by a comparison table.
