# AURA-X offline evaluation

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

