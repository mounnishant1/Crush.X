# Runtime adoption — what the app actually uses now

Date: 2026-12-20 · Branch `arena/7270e3f7-crush-x`

"Phase 1: migrate the production consumers onto the shared runtime" is easy to
claim and easy to fake. This file records the only thing that counts: the
patterns that are **gone from the app tree**, checked by grep against the
integrated tree (`/tmp/prod4`), and the rules that removed them.

## Adoption ledger

| Primitive | Before | After | How it is enforced |
|---|---|---|---|
| Manual `body.style.overflow` save/restore (nested-overlay restore bug) | 5 modules | **0** | `scroll-ledger::*` rules 1–4; the ledger is a depth counter, so an inner sheet can no longer resurrect `hidden` |
| Per-module `requestAnimationFrame` loops for one-shot work | 5 call sites | **0** | `frames::*` rules; all go through `CrushXRuntime.frame` (cancelled when the page hides) |
| Background `setInterval` tickers running while the tab is hidden | 3 modules | **0** unguarded | `visibility::*` rules (this round) |
| `localStorage.setItem` with bare JSON values | 4 modules | **4 — deliberately not migrated** | see below |

`node tools/migrate-modules.mjs --target <tree>` reports 12 rules, 12 migrated,
0 failed; every rule also asserts `mustContain` / `mustNotContain` and runs
`node --check`, and a rule that fails any gate is rolled back (the story-editor
rule did exactly that on its first version — the report said
`syntax-failed-rolled-back` and the file was untouched).

## The one primitive added this round: visibility

A hidden tab still fires `setInterval`. The Reels story viewer ticks at **80 ms**,
so a phone in a pocket was waking the CPU 12 times a second to advance a story
nobody was watching; the presence pruner and the countdown sticker did the same at
20 s and 1 s.

`web/runtime/adopt.js` gains two functions:

```js
runtime.isVisible();                // visibilityState-aware, "unknown" => visible
runtime.guardVisible(fn, {when});   // returns a wrapper with .skipped() and .unwrap
```

`guardVisible` deliberately keeps the timer contract: it returns a plain function,
passes `this` and arguments through, and preserves the return value, so
`setInterval(guardVisible(tick), 80)` still returns an id that `clearInterval`
accepts. Nothing about the call sites changed structurally — one expression wrap,
one `if` inside a callback — which is the point: adoption that requires rewriting
callers is adoption that gets reverted.

Evidence:

- unit (`tests/web/adopt.test.mjs`, +3): hidden ticks skipped and counted,
  resumption on the next visible tick, `this`/args/return preserved, unknown
  visibility treated as visible, non-functions untouched → **23/23**
- real browser (`tests/browser/real-browser.test.mjs`, +1): a control interval and
  a guarded interval run side by side in Chromium 158 with `visibilityState`
  genuinely flipped to `hidden`: the control keeps firing (≥4 ticks), the guarded
  one fires **0** times, and resumes (≥3 ticks) when the tab is shown → **19/19**

## The migration I refused, and why

`avatar-studio.js`, `expression-picker.js`, `music-library.js`, `notes-system.js`
write bare JSON to their own `localStorage` keys. `AdoptStorage` stores an
*envelope* (`{version, revision, savedAt, data}`) under the key, with
stale-write rejection. Moving those four keys onto it would change the on-disk
shape of data that existing users already have, and the envelope's `read()` cannot
recover a legacy bare value (it parses it as an envelope and finds no `data`).
Doing it properly means a per-module one-time conversion plus a parity test for
each — real work with real data-loss risk, for four small preference objects that
have no cross-tab or cross-device requirement. The honest state is therefore
"4 remaining", not "all migrated".

`notes-system.js` already guards its own 60 s interval with `document.hidden`, so
it is counted as justified feature behaviour rather than skipped work.

## Reproduce

```bash
node tools/migrate-modules.mjs --target /tmp/prod4          # 12 rules, 0 failed
grep -rln "body.style.overflow" /tmp/prod4/*.js             # nothing
grep -n "CrushXRuntime.guardVisible\|CrushXRuntime.isVisible" /tmp/prod4/{app-improvements,message-presence-indicators,story-editor}.js
node --test --test-force-exit tests/web/adopt.test.mjs
CRUSHX_PROD_TREE=/tmp/prod4 node --test --test-force-exit tests/browser/real-browser.test.mjs
```
