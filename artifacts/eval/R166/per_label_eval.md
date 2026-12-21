# AURA-X independent evaluation - R166

Generated: 2026-12-19T12:21:01Z  
Router run: `R166-cpu-r5`  (promotable: **false**)  
Dataset `v2` / split `test` - **154 rows**, languages: ar, en, fr, hi, pa

> These numbers describe the CPU routing layer on held-out rows. They say nothing about a GPU adapter: no adapter has been evaluated on this hardware.

## Overall

| space | n | accuracy | 95% CI | macro-F1 | labels with support |
|---|---|---|---|---|---|
| agent | 154 | 0.916 | [0.861, 0.950] | 0.888 | 26 |
| capability | 154 | 0.896 | [0.838, 0.935] | 0.834 | 47 |
| domain | 154 | 0.935 | [0.885, 0.964] | 0.878 | 18 |
| intent | 154 | 0.929 | [0.877, 0.960] | 0.890 | 25 |

## Gate behaviour

- tiers: {'accept': 136, 'confirm': 8, 'abstain': 10}
- accept coverage: 0.883
- accepted-wrong: 1 (0.007 of accepted routes)
- confirm band: [0.6, 0.9]

## Per language (capability accuracy)

| language | n | accuracy | 95% CI |
|---|---|---|---|
| ar | 2 | 0.000 | [0.00, 0.66] |
| en | 149 | 0.919 | [0.86, 0.95] |
| fr | 1 | 1.000 | [0.21, 1.00] |
| hi | 1 | 0.000 | [0.00, 0.79] |
| pa | 1 | 0.000 | [0.00, 0.79] |

## Per agent (top 20 by support)

| agent | n | P | R | F1 | acc | 95% CI |
|---|---|---|---|---|---|---|
| `agent.camera_assistant` | 18 | 0.900 | 1.000 | 0.947 | 1.000 | [0.82, 1.00] |
| `agent.caption_studio` | 17 | 0.889 | 0.941 | 0.914 | 0.941 | [0.73, 0.99] |
| `agent.personalization` | 14 | 0.875 | 1.000 | 0.933 | 1.000 | [0.78, 1.00] |
| `agent.identity_auth` | 10 | 1.000 | 0.900 | 0.947 | 0.900 | [0.60, 0.98] |
| `agent.memory_curator` | 9 | 0.889 | 0.889 | 0.889 | 0.889 | [0.56, 0.98] |
| `agent.messaging_assistant` | 9 | 1.000 | 1.000 | 1.000 | 1.000 | [0.70, 1.00] |
| `agent.recommender` | 8 | 0.889 | 1.000 | 0.941 | 1.000 | [0.68, 1.00] |
| `agent.social_assistant` | 8 | 0.889 | 1.000 | 0.941 | 1.000 | [0.68, 1.00] |
| `agent.workflow_automator` | 8 | 1.000 | 0.750 | 0.857 | 0.750 | [0.41, 0.93] |
| `agent.creative_writer` | 6 | 1.000 | 0.667 | 0.800 | 0.667 | [0.30, 0.90] |
| `agent.photo_editor` | 5 | 1.000 | 0.600 | 0.750 | 0.600 | [0.23, 0.88] |
| `agent.resource_allocator` | 5 | 1.000 | 1.000 | 1.000 | 1.000 | [0.57, 1.00] |
| `agent.video_editor` | 5 | 1.000 | 0.800 | 0.889 | 0.800 | [0.38, 0.96] |
| `agent.avatar_companion` | 4 | 0.500 | 1.000 | 0.667 | 1.000 | [0.51, 1.00] |
| `agent.reel_producer` | 4 | 1.000 | 1.000 | 1.000 | 1.000 | [0.51, 1.00] |
| `agent.fact_checker` | 3 | 1.000 | 0.667 | 0.800 | 0.667 | [0.21, 0.94] |
| `agent.logic_reasoner` | 3 | 1.000 | 0.667 | 0.800 | 0.667 | [0.21, 0.94] |
| `agent.research_analyst` | 3 | 1.000 | 1.000 | 1.000 | 1.000 | [0.44, 1.00] |
| `agent.translator` | 3 | 1.000 | 1.000 | 1.000 | 1.000 | [0.44, 1.00] |
| `agent.code_analyst` | 2 | 1.000 | 1.000 | 1.000 | 1.000 | [0.34, 1.00] |

## Per capability (top 25 by support)

| capability | n | P | R | F1 | acc | 95% CI |
|---|---|---|---|---|---|---|
| `post.compose_caption` | 17 | 0.941 | 0.941 | 0.941 | 0.941 | [0.73, 0.99] |
| `lens.favorite` | 9 | 1.000 | 1.000 | 1.000 | 1.000 | [0.70, 1.00] |
| `lens.switch` | 9 | 0.900 | 1.000 | 0.947 | 1.000 | [0.70, 1.00] |
| `rec.recommend` | 8 | 1.000 | 1.000 | 1.000 | 1.000 | [0.68, 1.00] |
| `creative.ideate` | 6 | 1.000 | 0.833 | 0.909 | 0.833 | [0.44, 0.97] |
| `auth.confirm` | 5 | 0.833 | 1.000 | 0.909 | 1.000 | [0.57, 1.00] |
| `feed.read` | 5 | 1.000 | 1.000 | 1.000 | 1.000 | [0.57, 1.00] |
| `reason.allocate` | 5 | 1.000 | 1.000 | 1.000 | 1.000 | [0.57, 1.00] |
| `video.edit_clip` | 5 | 1.000 | 1.000 | 1.000 | 1.000 | [0.57, 1.00] |
| `avatar.speak` | 4 | 1.000 | 0.750 | 0.857 | 0.750 | [0.30, 0.95] |
| `lens.rank` | 4 | 0.571 | 1.000 | 0.727 | 1.000 | [0.51, 1.00] |
| `memory.set_consent` | 4 | 1.000 | 0.750 | 0.857 | 0.750 | [0.30, 0.95] |
| `msg.summarize_thread` | 4 | 0.750 | 0.750 | 0.750 | 0.750 | [0.30, 0.95] |
| `capture.save_photo` | 3 | 1.000 | 0.333 | 0.500 | 0.333 | [0.06, 0.79] |
| `lang.translate` | 3 | 1.000 | 1.000 | 1.000 | 1.000 | [0.44, 1.00] |
| `lens.close` | 3 | 1.000 | 1.000 | 1.000 | 1.000 | [0.44, 1.00] |
| `media.select_file` | 3 | 1.000 | 0.667 | 0.800 | 0.667 | [0.21, 0.94] |
| `media.upload_object` | 3 | 1.000 | 0.667 | 0.800 | 0.667 | [0.21, 0.94] |
| `memory.correct` | 3 | 1.000 | 1.000 | 1.000 | 1.000 | [0.44, 1.00] |
| `msg.send` | 3 | 1.000 | 1.000 | 1.000 | 1.000 | [0.44, 1.00] |
| `profile.update` | 3 | 1.000 | 0.667 | 0.800 | 0.667 | [0.21, 0.94] |
| `reason.deduce` | 3 | 1.000 | 0.667 | 0.800 | 0.667 | [0.21, 0.94] |
| `reel.react` | 3 | 1.000 | 1.000 | 1.000 | 1.000 | [0.44, 1.00] |
| `research.gather` | 3 | 1.000 | 1.000 | 1.000 | 1.000 | [0.44, 1.00] |
| `research.verify_claim` | 3 | 1.000 | 0.667 | 0.800 | 0.667 | [0.21, 0.94] |

## Per domain

| domain | n | P | R | F1 | acc | 95% CI |
|---|---|---|---|---|---|---|
| `creative` | 27 | 1.000 | 0.963 | 0.981 | 0.963 | [0.82, 0.99] |
| `recommendations` | 22 | 0.917 | 1.000 | 0.957 | 1.000 | [0.85, 1.00] |
| `camera` | 18 | 0.900 | 1.000 | 0.947 | 1.000 | [0.82, 1.00] |
| `auth_account` | 10 | 0.692 | 0.900 | 0.783 | 0.900 | [0.60, 0.98] |
| `memory` | 9 | 0.889 | 0.889 | 0.889 | 0.889 | [0.56, 0.98] |
| `messaging` | 9 | 1.000 | 1.000 | 1.000 | 1.000 | [0.70, 1.00] |
| `research` | 9 | 1.000 | 0.889 | 0.941 | 0.889 | [0.56, 0.98] |
| `social` | 8 | 0.889 | 1.000 | 0.941 | 1.000 | [0.68, 1.00] |
| `workflow` | 8 | 1.000 | 0.875 | 0.933 | 0.875 | [0.53, 0.98] |
| `math` | 7 | 1.000 | 1.000 | 1.000 | 1.000 | [0.65, 1.00] |
| `photo_edit` | 5 | 1.000 | 0.600 | 0.750 | 0.600 | [0.23, 0.88] |
| `translation` | 5 | 1.000 | 1.000 | 1.000 | 1.000 | [0.57, 1.00] |
| `video_edit` | 5 | 1.000 | 0.800 | 0.889 | 0.800 | [0.38, 0.96] |
| `avatar` | 4 | 1.000 | 1.000 | 1.000 | 1.000 | [0.51, 1.00] |
| `logic` | 3 | 1.000 | 0.667 | 0.800 | 0.667 | [0.21, 0.94] |
| `code` | 2 | 1.000 | 1.000 | 1.000 | 1.000 | [0.34, 1.00] |
| `planning` | 2 | 1.000 | 1.000 | 1.000 | 1.000 | [0.34, 1.00] |
| `lens` | 1 | 0.000 | 0.000 | 0.000 | 0.000 | [0.00, 0.79] |

## Coverage

- capabilities present in test: 47 of 86 in the registry
- agents present in test: 26 of 35 in the registry

## Unqualified gaps

- Rows cover only capabilities with authored examples; agents and capabilities absent from the table have **no** measured accuracy and must not be described as working.
- No adapter, no GPU run, and no human review of this report yet: `production_qualified`, `execution_authorized` and `auto_promote` remain false.
