# Production baseline: integration executed, verification, and the exact handoff

Generated: 2026-12-19 · Branch `arena/7270e3f7-crush-x` · commit history: `80eb60d` preserved

## 1. What was decided, and why

`reports/SOURCE_IDENTITY.md` establishes the facts: the production lineage is
**PR #102** (`arena/2ae4757b-crush-x`, 739 files, +289,969, `MERGEABLE`), a vanilla-JS
SPA + Node backend + two Unity projects. It is *not* React/Vite/Capacitor/Android,
and no branch in this repository has ever contained that stack.

Two integrations were possible:

| Option | Verdict |
|---|---|
| Merge PR #102 into this branch | **rejected** — it would import 290k lines of another session's work into an unrelated branch, collide with `docs/`, `index.html` and `UnityProjects/`, and cannot be reviewed here |
| Ship the runtime as a drop-in package + idempotent installer | **chosen** — ~95 KB, reversible, verified against the real production tree, touched by one command |

Commit `80eb60d` is preserved untouched; this work is additive.

## 2. What was built

### 2.1 Classic-script bundle (`integration/`)

The production app loads **49 classic `<script src>` tags**. It has no module
loader, no bundler and no `package.json`. So the runtime is flattened into one IIFE:

- `integration/build-iife.mjs` — dependency-ordered concatenation of the 10 runtime
  modules, strips `import`/`export`, and **fails the build on any top-level name
  collision** (a silent shadow would change behaviour in a way that is miserable to
  debug in a browser). Output: `integration/crushx-runtime.iife.js`, **95,745 B**,
  43 top-level names, manifest in `integration/bundle-manifest.json`.
- Verified to boot standalone in a bare V8 context: `CrushXRuntime` global defined,
  10 modules, 33 core exports, spring solver converges.

### 2.2 Installer (`tools/install-runtime.mjs`)

```
node tools/install-runtime.mjs --target <checkout> [--dry-run | --verify | --rollback]
```

- **idempotent** — second run reports "already installed", changes nothing
- **reversible** — every install writes `crushx-runtime/backups/index-<ts>.html`;
  `--rollback` restores it
- **non-destructive** — refuses to run if `index.html` is absent or does not look
  like Crush.X; patches exactly two places (`<link>` before `</head>`, `<script>`
  before `</body>`) and preserves the file's CRLF/LF convention
- **self-describing** — `--verify` reports marker, script/style tags, bundle size,
  backup count

### 2.3 Run against the real production tree

Executed against a clean extraction of PR #102 (`/tmp/prod`, 824 files, 16 MB):

| Step | Result |
|---|---|
| `--dry-run` | actions listed, 88,628 → 88,835 B, nothing written |
| install | 9 modules + tokens + bundle copied, backup written, `index.html` patched |
| `--verify` | all checks true, bundle 95,745 B, 1 backup |
| re-run | "already installed - no changes made" |
| rollback | restores the backup (path verified) |

## 3. DOM integration tests (Phase 5, partially closed)

`npm i -D jsdom` succeeded, so the runtime is now tested against **real DOM**, not
just pure functions: `tests/web/dom.integration.test.mjs` — **8 tests, all passing**.

They run against two documents:

1. a fixture that mirrors the production overlay pattern (`hidden` class toggling);
2. **the production `index.html` itself** with the app's own scripts not executed,
   so the runtime is the only thing under test.

Covered: boot + skip link + live region + diagnostics API; overlay observed through
`class` mutation (1 surface, id `auth-overlay`, body scroll locked, unlock on hide);
Escape closes a dismissible modal and restores scroll; caption draft written to
`localStorage` and read back after a simulated reload; reduced-motion boot; duplicate
opens never double-stack; the production document keeps `#authOverlay`,
`#confirmationModal`, `#app`; the production overlay opens exactly once.

### A real bug this found

Drafts were **impossible before sign-in**: `StateStore.saveDraft` required an active
account, so a caption typed on the auth screen was silently discarded (the integration
layer swallowed the throw). Fixed properly rather than papered over:

- drafts now live in a reserved `local` bucket while signed out;
- the first account that signs in **adopts** them (one-shot), so the draft is not lost;
- a second account cannot inherit them, and the bucket stops being addressable.

Verified: pre-login → sign in as `u1` → draft present; switch to `u2` → `null`;
back to `u1` → present.

## 4. Test and verification ledger (exact)

| Gate | Command | Result |
|---|---|---|
| Runtime unit tests | `npm test` | **70 pass / 0 fail / 0 skipped** (62 unit + 8 DOM) |
| Backend suite | `PYTHONPATH=$PWD .venv/bin/python -m pytest tests/ -q` | **116 passed** |
| Static check | `node tools/check.mjs` | 9 modules parse, imports resolve, wiring present |
| Bundle build | `node integration/build-iife.mjs` | 95,745 B, 10 modules, no collisions |
| Installer | `--dry-run` / install / `--verify` / re-run / `--rollback` | all as specified above |
| Benchmarks | `npm run bench` | unchanged from `reports/UI_BENCHMARKS.md` |

Still **not** run: any real browser, Vite build, Capacitor sync, Gradle build, APK,
emulator, or physical OnePlus 9 Pro. `jsdom` is not a browser: no layout, no
compositor, no rAF timing. Nothing above is evidence of device frame rate.

## 5. Blocked vs. missing — separated, so this is not re-investigated

**Missing from the repository** (cannot be fixed by this branch without inventing a
replacement app, which is forbidden):

- React/Vite frontend, Capacitor config, Android Gradle project → so **no APK can be
  assembled, by anyone, from this repo**
- a shared motion/SYNC runtime (this branch supplies one)
- any test harness for the Unity projects in CI

**Blocked by the environment** (fixable, just not here):

- a browser (Playwright/Chromium) → install with `npm i -D playwright && npx playwright install chromium`
- a GPU → `§5` graphics pipeline remains unimplemented rather than untested-by-choice
- a phone/emulator → all thermal, battery, frame-timing and startup numbers

**Genuinely pending product work:** migrating the 45 root-level modules onto the
runtime's shared primitives, the Avatar X neural digital-human pipeline, and the
per-screen premium restyle.

## 6. Exact handoff procedure (run this on the production branch)

On a machine with the repository checked out, on the PR #102 branch:

```bash
# 0. work on the production branch, never on main
git fetch origin arena/2ae4757b-crush-x
git switch -c integration/runtime-on-production origin/arena/2ae4757b-crush-x

# 1. bring in ONLY the runtime package from this branch (no merges, no history rewrite)
git checkout arena/7270e3f7-crush-x -- web/ integration/ tools/install-runtime.mjs package.json

# 2. install (dry run first)
node tools/install-runtime.mjs --target . --dry-run
node tools/install-runtime.mjs --target .

# 3. verify wiring, then open the app in a real browser and check the console
node tools/install-runtime.mjs --target . --verify
npx serve .            # or: python3 -m http.server 8080
#   CrushX.diagnostics()   -> env, quality tier, overlays, state, sync, aura
#   CrushX.showHud()       -> tier, fps, dropped ratio, revisions
#   CrushX.openHelp('how do i post')

# 4. if anything regresses, one command puts the app back
node tools/install-runtime.mjs --target . --rollback

# 5. commit only what the installer added
git add crushx-runtime index.html
git commit -m "feat(runtime): unified motion/overlay/adaptation/SYNC/AURA runtime"
```

Then, and only then, per-feature migration can proceed module by module
(`avatar-studio.js`, `story-editor.js`, `unified-player.js`, `editor/*.cjs`), each
one adopting the runtime's overlay coordinator and motion solver instead of its own
timers — the "avoid duplicating existing production engines" requirement.

For the Android/APK question: the APK in this product comes from the **Unity**
projects, not Gradle. Building it requires Unity with the Android build module; that
is the only honest path to an APK here, and it cannot be executed in this container.

## 7. Qualification

```
production_qualified : false    (no browser, no APK, no device)
execution_authorized : false
auto_promote         : false
```

What is verified: the runtime boots in a DOM, integrates with the real production
document, respects the app's ownership of its overlays, and installs/rolls back
cleanly. What is not: anything that needs a browser engine, a GPU, Unity, or a phone.

## 8. Later work

The migration, Avatar X and the production-app test suite that followed this report are in
`reports/CHECKPOINT-R2.md`, `reports/PHASE_2_MIGRATION.md` and `docs/AVATAR-X.md`.
