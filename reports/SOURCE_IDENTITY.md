# Crush.X source identity verification

Generated: 2026-12-19 · Branch `arena/7270e3f7-crush-x` · verified against live GitHub refs

## Summary

The repository has **two different things** in it, and they are not the same app:

1. **`main` at `e5c8953`** (this branch's base): a 46 KB single-file `index.html`
   plus a Unity lens asset project. This is what PR #100 left on `main`.
2. **An unmerged production lineage** on PR branches — 673–923 files, ~250–290k
   lines: a vanilla-JS SPA with ~45 root-level modules (`avatar-core.js`,
   `aura-x-*.js`, `story-editor.js`, `unified-player.js`, …), a Node backend
   (`operating-system/*.cjs`), an editor/timeline engine (`editor/*.cjs`), and two
   Unity projects (`CrushXLensEngine`, `CrushXSnapAR`).

Neither contains a React/Vite/Capacitor/Android-Gradle project. The checklist in
the directive assumes a stack this repository has never had.

## Verification method

Every claim below was checked with a command against the live repository, not from
memory:

```bash
gh pr view 102 --json number,state,headRefOid,changedFiles,additions,mergeable
gh api "repos/mounnishant1/Crush.X/git/trees/<sha>?recursive=1" --jq '.tree[].path'
git fetch origin arena/2ae4757b-crush-x:refs/remotes/origin/pr102
git archive refs/remotes/origin/pr102 | tar -x -C /tmp/prod   # 824 files, 16 MB
gh api "search/code?q=repo:mounnishant1/Crush.X+filename:build.gradle"
```

## The directive's checklist, item by item

| Item | Present? | Evidence |
|---|---|---|
| React frontend | **No** | no `package.json` at root, no `src/`, no JSX/TSX files; only incidental mentions inside a docs JSON and one module |
| Vite configuration | **No** | `filename:vite.config.ts/js` → 0 results; no `vite` dependency anywhere |
| Capacitor configuration | **No** | `filename:capacitor.config.ts` → 0; no `@capacitor` import in any module |
| Android Gradle project | **No** | 0 `*.gradle`/`*.gradle.kts`/`gradlew` files in any inspected tree; the only Android artefacts are a Unity `androidlib` plugin manifest and CSS named `auth-inputs-android.css` |
| Existing production Camera | **Yes** (Unity + web UI) | `UnityProjects/CrushXSnapAR`, capture modules, `docs/ADVANCED-AR-CAPTURE.md` |
| Lens runtime | **Yes** | `UnityProjects/CrushXLensEngine` (458 Unity files in PR #102) |
| Avatar Studio | **Yes** | `avatar-core.js` (67,515 B), `avatar-studio.js` (32,121 B), `avatar-studio.css`, `docs/AVATAR-SYSTEM.md` |
| Timeline Studio | **Yes** | `editor/{schema,clock,commands,timeline,adjustments,export-plan,index}.cjs`, `docs/TIMELINE-STUDIO*` |
| Stories and Reels | **Yes** | `story-editor.js` (62,296 B), `story-reference-enhancement.js`, `highlights-r2/` (own `package.json`, node-only, no deps) |
| Messaging | **Yes** | `message-presence-indicators.js`, chat modules under `operating-system/` |
| AURA-X | **Yes** | `aura-x-core.js`, `aura-x-policy.js`, `aura-x-assistant.js`, `aura-remote-client.js`, `aura-remote-ui.js`, backend `operating-system/core/aura-gateway.cjs` |
| Motion and SYNC | **partial** | per-feature animation code exists (e.g. `horizontal-swipe-navigation.js`); there is **no shared motion/SYNC runtime** — that is what this branch contributes |
| Native Unity integrations | **Yes** | `UnityProjects/*` incl. `Plugins/Android/…/AndroidManifest.xml` |

## Candidate comparison

| Ref | Files | Head | Build stack | Notes |
|---|---|---|---|---|
| `main` `e5c8953` | 110 | merge of PR #100 | none | 46 KB `index.html` + lens assets; what this branch started from |
| **PR #102** `f654fba` | **739 changed / 923 in tree** | `arena/2ae4757b-crush-x` | none (vanilla JS + `.cjs`) | largest and newest; `MERGEABLE`; 49 classic `<script>` tags; `index.html` 88,628 B |
| PR #75 `df0247f` | 515 changed / 673 in tree | `integration/all-chats-step251-20261104` | none | older, smaller, superseded by #102 |
| `b64a018` | 8 changed / 809 in tree | interior commit, **not a branch head** | `highlights-r2/package.json` only (node-only, zero deps) | a *docs* commit ("Phase 4/5 deliverables") from another agent session; not part of PR #102 |

**PR #102 is the best available production candidate.** `b64a018` was inspected as
instructed: it is a documentation/QA commit layered on a merge lineage, it carries
no build system, and it is not a branch tip — treating it as "the master" would
point at a commit that no branch owns.

## What this means for the directive

- Phases 1 and 2 are answerable, and are answered in
  `reports/PRODUCTION_BASELINE.md`: the production source is **reachable** (PR #102,
  unmerged, mergeable) — so this is not the "genuinely unavailable" case.
- Phases 3–6 (Vite build, Capacitor sync, Gradle build, APK, emulator, device)
  **cannot be executed by anyone** against this repository as it stands, because
  the toolchain those phases name does not exist in it. Building a React/Vite/
  Capacitor/Android project from scratch would be *creating a replacement
  application*, which the directive explicitly forbids.
- What is genuinely blocked vs. genuinely missing is separated in
  `reports/PRODUCTION_BASELINE.md` §5, so nobody repeats this investigation.
