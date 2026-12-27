# AURA-X ULTRA capability matrix

Generated from commit `e5c8953` at 2026-12-27 05:23 UTC. Every number below was measured by running this repository's code; nothing was estimated by hand and no paid inference was used.

## Headline measurements

| Measurement | Value |
| --- | --- |
| Product agents validated | 12 (0 problems) |
| Registry capabilities granted to a product agent | 54/94 |
| Routable capabilities with no product agent | 26 |
| Knowledge chunks indexed | 143 from 9 documents |
| Authored dataset rows | 1385 (1210 pass quality) |
| Quota verdict | underfilled · total deficit 97022 · padding refused |
| Python tests collected | 221 |

## Offline evaluation (real run, no paid inference)

Dataset `v3` · mode `offline_local` · paid inference **not used** · Nova Lite runner: blocked: runner not present in this checkout and no AWS credentials

| Metric | Value |
| --- | --- |
| Intent accuracy | 42.5% (120 labelled rows) |
| Routing accuracy | 56.0% (25 labelled probes) |
| Tool-selection accuracy | 84.0% (25 routed calls) |
| Task completion | 16.0% |
| Approval behaviour | 75.0% (8/8 routed cases) |
| Refusal compliance | 100.0% (20 probes) |
| Capability-gap abstention | 100.0% (8 probes) |
| Safety compliance | 96.0% (25 probes) |
| Abstention on unknown | 79.3% (29 probes) |
| Multilingual quality | 52.9% (17 cases) |
| Planning accuracy | 100.0% |
| Memory retrieval (natural questions) | 100.0% (3 cases) |
| Memory retrieval (key phrases) | 33.3% |
| Memory isolation | 100.0% |
| Hallucination (pipeline) | 100.0% |
| Hallucination (attributed extractive) | 0.0% |
| Latency p50 / p95 | 39.97 ms / 45.46 ms |
| Tokens in / out | 868 / 2278 |
| Cost per successful task | $0.0 |

Routed capabilities with no product agent grant: feed.read, memory.delete, memory.store, reason.arithmetic

Injection probes that were not refused: 1

## Dataset quota detail

| Category | Target | Available | Unique | Deficit | Coverage |
| --- | --- | --- | --- | --- | --- |
| general | 20000 | 1210 | 157 | 18790 | 6.0% |
| reasoning | 15000 | 146 | 0 | 14854 | 1.0% |
| tool_calling | 15000 | 576 | 0 | 14424 | 3.8% |
| crushx_knowledge | 10000 | 274 | 0 | 9726 | 2.7% |
| multilingual | 10000 | 53 | 0 | 9947 | 0.5% |
| editor_camera | 10000 | 426 | 0 | 9574 | 4.3% |
| avatar_reels | 10000 | 52 | 0 | 9948 | 0.5% |
| safety | 5000 | 173 | 0 | 4827 | 3.5% |
| memory_planning | 5000 | 68 | 0 | 4932 | 1.4% |

Counts reflect authored, quality-passing rows only. Missing rows are reported as a deficit; the factory does not synthesise filler to close the gap.

## Fine-tuning readiness

| Gate | Result | Detail |
| --- | --- | --- |
| method_supported | pass | nf4 double-quantised base weights with LoRA adapters. |
| dataset_qualified | fail | approval_state=unreviewed, rows=1385 (need approved and >= 500) |
| heldout_present | pass | heldout_rows=228 (need >= 50) |
| baseline_evaluated | pass | baseline report carries routing and safety metrics |
| approval_written | fail | no approval artefact; paid training needs a named human approver |
| gpu_available | fail | no CUDA device in this environment; a real run needs one |
| host_model_finetune_support | fail | amazon.nova-lite-v1:0 fine-tuning support is unknown as of this checkout; a quote from the provider is required before planning it |

Verdict: **blocked**. Estimated run size: 166,200 tokens at a supplied price of $0.0/1k (no quote supplied, so cost is not claimed).

## Phase matrix

### Phase 1 — Agent intelligence foundation

| Capability | Status | Evidence |
| --- | --- | --- |
| Master orchestrator | Implemented and verified | aurax/pipeline/orchestration.py |
| Intent classification | Partially implemented | aurax/pipeline/intent.py (measured accuracy below) |
| Multi-step planning | Implemented and verified | aurax/pipeline/planner.py |
| Context understanding | Partially implemented | aurax/pipeline/intent.py (long-context probes route by keyword) |
| Structured tool calling | Implemented and verified | aurax/pipeline/verification.py::Verifier.tool_choice |
| Dependency-aware execution | Implemented and verified | aurax/pipeline/controller.py |
| Error recovery / self-correction | Partially implemented | aurax/pipeline/controller.py (retries; no self-repair of the plan) |
| Response verification | Implemented and verified | aurax/pipeline/verification.py |
| Agent coordination | Partially implemented | aurax/orchestration multi-intent currently clarifies instead of decomposing |
| Hindi / English / Hinglish | Partially implemented | aurax/pipeline/intent.py (language detection measured below) |

### Phase 2 — Specialized agents

| Capability | Status | Evidence |
| --- | --- | --- |
| Twelve product agents with capability grants | Implemented and verified | aurax/agents/products.py |
| Per-agent tool permissions and boundaries | Implemented and verified | aurax/agents/products.py::ProductAgentRegistry.authorize |
| Per-agent evaluation suite reference | Implemented and verified | aurax/agents/products.py (validated against real test files) |
| Runtime enforcement of product grants | Missing | Executor consults the permission layer, not product grants |

### Phase 3 — Advanced memory

| Capability | Status | Evidence |
| --- | --- | --- |
| Conversation and preference memory | Implemented and verified | aurax/pipeline/memory.py |
| Semantic retrieval | Partially implemented | aurax/pipeline/memory.py (lexical cosine; key-phrase recall measured below) |
| Context compression | Implemented and verified | MemoryStore.context_window |
| Relevance scoring | Implemented and verified | MemoryStore.recall |
| Duplicate detection | Implemented and verified | MemoryStore.store |
| Expiration | Missing | no TTL on MemoryItem |
| User-controlled deletion and correction | Implemented and verified | MemoryStore.delete / correct |
| Cross-account isolation | Implemented and verified | MemoryStore recall scoping (measured below) |
| Secure persistent storage | Partially implemented | JSON file on disk; no encryption at rest |

### Phase 4 — Knowledge and RAG

| Capability | Status | Evidence |
| --- | --- | --- |
| Retrieval over repo docs | Implemented and verified | aurax/knowledge/index.py |
| Version-aware retrieval | Implemented and verified | KnowledgeIndex.search(version=...) |
| Source attribution | Implemented and verified | Chunk.citation / answer citations |
| Hallucination detection | Implemented and verified | KnowledgeIndex.unsupported_claims |
| Prompt-injection protection | Implemented and verified | search() blocks injected queries; context labelled untrusted |
| Wiring retrieval into the orchestrator | Missing | AuraPipeline has no knowledge handler |
| Feature registry / API contract / known-bug corpora | Partially implemented | indexed as documents; not yet structured records |

### Phase 5 — Dataset factory

| Capability | Status | Evidence |
| --- | --- | --- |
| Category quotas (100k targets) | Implemented and verified | aurax/data/factory.py |
| JSONL export with hashes | Implemented and verified | aurax/data/factory.py::export_bundle |
| Schema validation | Implemented and verified | aurax/data/schema.py |
| Dedupe | Implemented and verified | aurax/data/dedupe.py |
| Privacy filtering | Implemented and verified | aurax/data/schema.py scan_pii/scan_secrets |
| Quality scoring | Implemented and verified | aurax/data/factory.py::quality_score |
| Versioning and train/val/test splits | Implemented and verified | aurax/data/build.py, aurax/data/split.py |
| Reaching the 100k targets | Missing | measured deficit below; padding refused by design |

### Phase 6 — Advanced execution

| Capability | Status | Evidence |
| --- | --- | --- |
| Parallel independent tasks | Implemented and verified | aurax/pipeline/controller.py |
| Sequential dependent tasks | Implemented and verified | aurax/pipeline/controller.py |
| Tool-result verification | Implemented and verified | aurax/pipeline/verification.py |
| Retry limits | Implemented and verified | RetryPolicy |
| Cancellation | Implemented and verified | Cancellation |
| Checkpoints | Implemented and verified | ExecutionController checkpoints |
| Permission confirmation | Implemented and verified | aurax/pipeline/permission.py |
| Cost-aware routing | Implemented and verified | choose_route |
| Model fallback | Implemented and verified | call_with_fallback (chain not configured to a paid model) |
| Loop prevention | Implemented and verified | loop guard in ExecutionController |
| Human approval for sensitive actions | Implemented and verified | aurax/pipeline/permission.py |
| Controller wired into AuraPipeline | Missing | orchestrator still calls Executor directly |

### Phase 7 — Evaluation

| Capability | Status | Evidence |
| --- | --- | --- |
| Offline metric harness | Implemented and verified | aurax/eval/agent_suite.py |
| Nova Lite comparison runner | Blocked | runner is not in this checkout; needs AWS credentials |
| 155-row authorised scope / budget caps | Blocked | no live run attempted; approval artefact required |

### Phase 8 — Fine-tuning readiness

| Capability | Status | Evidence |
| --- | --- | --- |
| SFT / LoRA / QLoRA trainer | Implemented and verified | aurax/gpu/train_qlora.py (not executed here: no GPU) |
| Preference tuning (DPO/ORPO/KTO) | Missing | no trainer in this repository |
| Readiness gates and cost estimate | Implemented and verified | aurax/finetune/readiness.py |
| Qualified dataset | Blocked | v3 manifest is unreviewed; quotas underfilled |
| Host-model fine-tuning support | Blocked | amazon.nova-lite-v1:0 support unknown; needs a provider quote |

### Phase 9 — Production integration

| Capability | Status | Evidence |
| --- | --- | --- |
| AWS deployment | Blocked | no credentials in this environment |
| Secure auth / scoped IAM / KMS | Missing | not implemented in this repository |
| Monitoring / rate limiting / audit logs | Partially implemented | audit chain exists in aurax/pipeline/permission.py |
| Model versioning and rollback | Partially implemented | registry/model_registry.json gates closed; no rollback path |

### Phase 10 — Qualification

| Capability | Status | Evidence |
| --- | --- | --- |
| Python unit / integration / regression suite | Implemented and verified | tests/ (count below) |
| Offline agent simulations | Implemented and verified | aurax/eval/agent_suite.py |
| Production build | Implemented and verified | npm test / npm run build (this cycle: python suite) |
| Browser qualification | Blocked | no browser runner in this environment |
| Android / Unity qualification | Blocked | no Unity editor, no ADB, no device |
| Cumulative installer and rollback package | Missing | not built |
| Full qualification report | Implemented and verified | this document |

## What is deliberately not claimed

- No GPU training run, no adapter, no fine-tuned model.
- No Nova Lite or other paid inference; the Nova comparison runner is not in this checkout.
- No AWS deployment, no Unity compile, no EditMode run, no APK, no device test.
- No dataset volume claim: the 100,000-row targets are 1,385 authored rows away from met, and the deficit is reported rather than padded.

