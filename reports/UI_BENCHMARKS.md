# Crush.X runtime benchmarks

Generated: 2026-12-20T12:42:49.397Z

Environment: node v22.22.3, linux/x64, CPU `unknown`.

> These are V8 microbenchmarks of the runtime algorithms. They are **not** device
> frame timings: no browser, GPU or phone was available in this environment.

| path | iterations | p50 | p95 | max | floor (p95) |
|---|---|---|---|---|---|
| `springStep` | 2000 | 1 µs | 8 µs | 664 µs | 200 µs |
| `overlayCycle` | 2000 | 2 µs | 3 µs | 3119 µs | 200 µs |
| `stateWrite` | 1000 | 54 µs | 159 µs | 30960 µs | 2000 µs |
| `serialise` | 2000 | 2 µs | 3 µs | 142 µs | - |
| `jsonStringify` | 2000 | 0 µs | 1 µs | 230 µs | - |
| `editPlan` | 500 | 6 µs | 11 µs | 280 µs | 4000 µs |
| `outboxEnqueue` | 1000 | 2 µs | 10 µs | 162 µs | - |
| `governorEvaluate` | 2000 | 4 µs | 7 µs | 964 µs | - |
| `schedulerEnqueue` | 1000 | 1 µs | 1 µs | 561 µs | - |

## Frame-rate independence (the one behavioural before/after)

Metric: position divergence between 60 Hz and 120 Hz after 300 ms (px)

| implementation | divergence 60 Hz vs 120 Hz |
|---|---|
| naive single-step integration (before) | 1.785 px |
| fixed sub-stepping (now) | 0 px |

The sub-stepped solver is **exact** at both rates (divergence below 0.001 px), because the integration step is fixed rather than tied to the frame.

Floor violations: none
