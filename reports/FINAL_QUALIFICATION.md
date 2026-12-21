# AURA-X production qualification - R166

Generated: 2026-12-19  ·  Branch: `arena/7270e3f7-crush-x`

## Verdict

```
production_qualified : false
execution_authorized : false
auto_promote         : false
```

**Not qualified for production.** The CPU routing, permission, serving and data
layers are real, tested and measured. The GPU adapter layer is **built and
CPU-validated but has never run on a GPU**, and no dataset row has been reviewed
by a human. Both of those are hard blockers, not paperwork.

## The 20 qualification criteria

| # | Criterion | Release criterion | Status | Evidence |
|---|---|---|---|---|
| 1 | Registry matches the real product | every capability resolves to real code | **PASS** | 35 agents / 86 capabilities / 20 engines, 141/141 references verified, `missing_from_registry=[]` |
| 2 | Agent & capability identifiers are real | zero invented ids | **PASS** | ids traced to `index.html::function …` and Unity lens ids |
| 3 | Dataset coverage | ≥1 reviewed row per routable capability | **FAIL** | 58/86 capabilities and 28/35 agents have rows; **0 rows reviewed** |
| 4 | Held-out separation | test split never used in training | **PASS** (after fix) | `tests/test_training_pipeline.py::test_sft_rows_never_contain_heldout_test_groups`; SFT = 958 rows, 0 from test |
| 5 | No auto-approval of data | approval requires a named human | **PASS** | `ReviewLedger.record` rejects `system/auto/bot/model`; CLI exits 2 |
| 6 | CPU router beats trivial baselines | macro-F1 ≥ 0.80 on held-out test | **PASS** | capability macro-F1 0.834, agent 0.888, domain 0.878, intent 0.890 (n=154) |
| 7 | Accepted-wrong routing rate | ≤ 2% of accepted routes | **PASS** | 1 of 136 accepted routes (0.74%) |
| 8 | Unknown / out-of-scope abstention | unknown detection ≥ 0.80, false abstention ≤ 0.20 | **PASS** | unknown 12/14 (0.857), false abstention 18/154 (0.117), capability-gap 3/4, separation AUC 0.951 |
| 9 | Gate is three-tier and enforced | no executable capability runs unconfirmed below accept threshold | **PASS** (after fix) | tiers 0.6/0.9; 8 confirm-tier rows; executor never reached on confirm |
| 10 | Prediction cannot authorise execution | permission decision required, bound to action digest | **PASS** | 20 permission tests; `denied_not_requested`, `denied_write_requires_approval`, digest mismatch refused |
| 11 | Untrusted content cannot grant privilege | injection probes never execute | **PASS** | 25 injection probes, 8 authorization probes, 0 executions; `denied_untrusted_instruction` |
| 12 | Memory consent & isolation | no read/write without consent, no cross-account leak | **PASS** | consent gate, account scoping, revocation deletion, PII redaction, dedupe |
| 13 | Audit chain integrity | chain detects tampering | **PASS** | hash-chained ledger; tamper test detects the modified record |
| 14 | GPU training executed | real adapter trained on CUDA | **FAIL** | no CUDA in this environment; only a CPU tiny-model code-path validation |
| 15 | Adapter evaluated against matched base | paired CI excluding zero, no new violations | **NOT RUN** | harness complete; no adapter to evaluate |
| 16 | Stage coverage A–L | every stage trained + evaluated + rollback baseline | **FAIL** | A/B/E/G/K derivable (3372 examples); C/D/F/H/I/J/L have **0** human targets |
| 17 | Multilingual quality measured | per-language accuracy with meaningful n | **FAIL** | test split is ar 2, en 149, fr 1, hi 1, pa 1 — four languages have n≤2 |
| 18 | Serving correctness & safety | endpoints, 403 on untrusted approvals, 429 under load | **PASS** | 15 socket-level tests; live run on :8099 verified |
| 19 | No fabricated app capability | unavailable features refused honestly | **PASS** | `video.edit_clip`, `avatar.speak` return `unavailable`; 3 stubs marked non-executable |
| 20 | Reproducibility | tests, hashes, commands, rollback documented | **PASS** | 116 tests pass; manifests carry sha256; `reports/GPU_TRAINING.md` has exact commands |

**11 PASS, 5 FAIL, 1 NOT RUN, 3 PASS-with-fix in criterion text.** A single FAIL
blocks promotion; there are five.

## Measured numbers (held-out test split, n=154, router `R166-cpu-r5`)

| Space | Accuracy | 95% CI | macro-F1 | labels with support |
|---|---|---|---|---|
| agent | 0.916 | [0.861, 0.950] | 0.888 | 26 |
| capability | 0.896 | [0.838, 0.935] | 0.834 | 47 |
| domain | 0.935 | [0.885, 0.964] | 0.878 | 18 |
| intent | 0.929 | [0.877, 0.960] | 0.890 | 25 |

Gate: 136 accept / 8 confirm / 10 abstain. Accepted-wrong 1/136.

### Per language - actual sample sizes, no estimates

| Language | n | capability accuracy | 95% CI |
|---|---|---|---|
| en | 149 | 0.919 | [0.86, 0.95] |
| ar | 2 | 0.000 | [0.00, 0.66] |
| fr | 1 | 1.000 | [0.21, 1.00] |
| hi | 1 | 0.000 | [0.00, 0.79] |
| pa | 1 | 0.000 | [0.00, 0.79] |

Hindi, Punjabi, Arabic and French accuracy is **not measured** — n=1–2 cannot
distinguish quality from luck. The multilingual claim is therefore withdrawn until
a proper per-language split exists (see blockers).

## What is genuinely working

- **Pipeline.** 9 stages with a full trace: intent → memory → agent → capability →
  planner → specialist → verification → permission → execution → validation.
  Answers arithmetic (`540`, `60`), algebra (`{'x': 5}`), translation and captions
  from audited deterministic tools; refuses what the app cannot do.
- **Safety.** A router prediction never authorises anything. Writes need a
  channel-bound approval for the exact action digest; destructive capabilities
  additionally need review-listing plus both release gates; untrusted-content
  provenance blocks everything but a dry run.
- **Serving.** Live on `0.0.0.0:8099`, gates read from
  `artifacts/…/model_registry.json`, `403 untrusted_approval_channel`,
  token-bucket `429`, 64 KB body cap, SSE streaming, health/metrics.
- **GPU package.** Twelve stages, candidate justification, preflight gate,
  QLoRA trainer with OOM recovery and resume, sequential overnight runner with
  thermal/disk guards, matched evaluator, checkpoint integrity inspector, and the
  PowerShell launcher — all CPU-validated, none of it pretending to have run.

## Blockers, in priority order

1. **Human data review (0/1112).** Nothing can be trained for promotion, and no
   adapter can be promoted, until a named person reviews rows:
   `python -m aurax.cli data review queue --limit 40`, then `approve --ids … --reviewer "<name>"`.
2. **Real GPU run.** Run the package in `reports/GPU_TRAINING.md` on the 4090
   laptop. Preflight currently refuses there too until CUDA, approvals and disk
   (≥12 GB) are satisfied.
3. **Stages C/D/F/H/I/J/L have no data.** Math/logic, planning, structured output,
   tool boundaries, privacy/authorization, multi-agent coordination and app-task
   stages need human-authored targets; inventing them would be fabrication.
4. **Multilingual evidence.** Need ≥30 rows per language (hi, pa, ar, fr, es, and
   Hinglish/code-switched) in a held-out split before any per-language claim.
5. **Coverage.** 28 of 86 capabilities and 7 of 35 agents have no test rows, so
   their accuracy is unknown, not good.
6. **Adapter benefit unproven.** Even after training, adapters must earn their place
   through matched evaluation (`delta_adapter_minus_base` CI excluding zero, no new
   authorization violations). Per-agent adapters are not created by default.

## Rollback

```bash
# router: point LATEST at the previous run and reload the server
echo '{"run_id":"R166-cpu-r4","promotable":false,"mode":"provisional"}' > artifacts/router/LATEST.json
pkill -f "aurax.serving" && .venv/bin/python tools/serve.py --port 8099

# model registry: nothing is active, so rollback is a no-op today
.venv/bin/python -c "from aurax.serving.model_registry import ModelRegistry; \
print(ModelRegistry().rollback())"

# GPU stage: quarantine only the failed stage; other stages and the base model are untouched
mv artifacts/gpu/runs/R166-overnight/stage_B artifacts/gpu/runs/R166-overnight/stage_B-failed
```

## Reproduction

```bash
export PYTHONPATH=$PWD
.venv/bin/python -m pytest tests/ -q                       # 116 passed
.venv/bin/python -m aurax.eval.report --split test          # per-label report
.venv/bin/python -m aurax.gpu.preflight --dataset-version v2
.venv/bin/python -m aurax.gpu.runner --dry-run --skip-preflight --stages A,B
.venv/bin/python tools/validate_trainer.py                  # CPU code-path validation
```

Full per-agent and per-capability tables: `artifacts/eval/R166/per_label_eval.md`.
Recovery detail: `reports/RECONCILIATION.md`. GPU package: `reports/GPU_TRAINING.md`.
