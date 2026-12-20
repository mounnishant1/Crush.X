# Cross-branch reconciliation matrix

Generated 2026-12-20T15:29:58.217Z from cache metadata. **0 merges performed.**

## Named-branch verdicts (measured, see `reports/INTEGRATION_CANDIDATE.md`)

| Task name | Ref | Verdict |
|---|---|---|
| Editor X + Avatar (PR #102) | `arena/2ae4757b` | Our integration base — already the source of every production tree here |
| Camera / Lens X | `arena/1c02b365` | 603 files vs `main`, of which **one** is a web file; the rest is Unity lenses + `operating-system/` backend. Orthogonal subset runs 14/14 (candidate B); the web navigation module conflicts with PR #102's Reels rail |
| Avatar X | `arena/c3f3d5fa` | **No such branch on the remote.** The Avatar ecosystem lives in PR #102 |
| AURA-X R169 | `arena/6aa2b27f` | 0 commits ahead of `main` (already merged as #100) — nothing to integrate |

## Integration candidates actually built and run

| Candidate | Contents | Browser suites | Real-browser + visual |
|---|---|---|---|
| A | PR #102 + all 45 files of PR #99 | 13/14 (`horizontal-nav-browser.cjs` stale assertion) | not run |
| B | PR #102 + 42 orthogonal PR #99 files | **14/14** | **20/20** |

## Where the open work is

| Domain | Open PRs touching it | Changed files |
|---|---|---|
| unity | 21 | 466 |
| other | 60 | 203 |
| tests | 57 | 115 |
| camera | 21 | 83 |
| aura | 16 | 54 |
| docs | 28 | 33 |
| sync | 11 | 31 |
| editor | 8 | 30 |
| android | 4 | 4 |
| avatar | 1 | 1 |

## Risk classification

| Class | Meaning | PRs |
|---|---|---|
| collides-with-runtime | touches index.html, the installed bundle, a shared runtime module or tokens | 27 |
| large-surface | more than 40 changed files | 5 |
| review | normal review before integration | 39 |
| additive | docs/tests only | 11 |

## PRs that share files (integrate one, rebase the other)

| Pair | Shared files | Examples |
|---|---|---|
| #75 + #102 | 85 | `.github/workflows/content-intelligence.yml`, `.github/workflows/frontend.yml`, `.github/workflows/os-core.yml`, `.github/workflows/step251-lens-collections.yml` |
| #1 + #75 | 40 | `UnityProjects/CrushXLensEngine/Assets/CrushX.meta`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses.meta`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask.meta`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/FoxMask_AR.prefab` |
| #1 + #102 | 40 | `UnityProjects/CrushXLensEngine/Assets/CrushX.meta`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses.meta`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask.meta`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/FoxMask_AR.prefab` |
| #3 + #75 | 34 | `.gitignore`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/Scripts/Editor/FoxMaskInstaller.cs`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/Scripts/FoxMaskARLens.cs`, `UnityProjects/CrushXLensEngine/Assets/CrushXSnapAR/Runtime/CrushXFaceEffect.cs` |
| #3 + #102 | 27 | `.gitignore`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/Scripts/Editor/FoxMaskInstaller.cs`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/Scripts/FoxMaskARLens.cs`, `UnityProjects/CrushXLensEngine/Assets/CrushXSnapAR/Runtime/CrushXFaceEffect.cs` |
| #83 + #99 | 19 | `.github/workflows/content-intelligence.yml`, `.github/workflows/os-core.yml`, `docs/AURA-X-TRUSTED-FEED-AND-LOCAL-PC-GATE-20261105.md`, `operating-system/durable/advice-queue.cjs` |
| #1 + #3 | 12 | `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/Scripts/Editor/FoxMaskInstaller.cs`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/Scripts/FoxMaskARLens.cs`, `UnityProjects/CrushXLensEngine/Assets/CrushXSnapAR/Runtime/CrushXFaceEffect.cs`, `UnityProjects/CrushXLensEngine/Assets/Editor/CrushXNativeARSceneTools.cs` |
| #99 + #102 | 9 | `.github/workflows/content-intelligence.yml`, `.github/workflows/os-core.yml`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/Scripts/CrushXImportedLenses.FoxMask.Runtime.asmdef`, `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/Scripts/CrushXImportedLenses.FoxMask.Runtime.asmdef.meta` |
| #53 + #58 | 8 | `.github/workflows/os-core.yml`, `operating-system/auth/cognito-verifier.cjs`, `operating-system/core/permissions.cjs`, `operating-system/index.cjs` |
| #3 + #5 | 7 | `UnityProjects/CrushXLensEngine/Assets/CrushX/ImportedLenses/FoxMask/Scripts/FoxMaskARLens.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensEngineBootstrap.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensRuntimeEntry.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/NativeLensUI.cs` |
| #3 + #86 | 7 | `UnityProjects/CrushXLensEngine/Assets/Editor/CrushXNativeARSceneTools.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Bridge/UnityLensReceiver.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Capture/CaptureManager.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensEngineBootstrap.cs` |
| #51 + #52 | 6 | `.github/workflows/frontend.yml`, `index.html`, `app-os-integration.css`, `app-os-integration.js` |
| #86 + #88 | 6 | `UnityProjects/CrushXLensEngine/Assets/Editor/CrushXNativeARSceneTools.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Bridge/UnityLensReceiver.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensEngineBootstrap.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/NativeLensUI.cs` |
| #3 + #78 | 6 | `UnityProjects/CrushXLensEngine/Assets/Scripts/Bridge/UnityLensReceiver.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensEngineBootstrap.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/NativeLensUI.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensCatalog.cs` |
| #3 + #101 | 6 | `UnityProjects/CrushXLensEngine/Assets/Scripts/Bridge/UnityLensReceiver.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Capture/CaptureManager.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensEngineBootstrap.cs`, `UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensRuntimeEntry.cs` |

## PRs that touch runtime-owned files (manual integration required)

### #98 — Horizontal five-tab swipes, Home-left Camera, and Reel options auto-hide after 2.8s

Head `feature/horizontal-tab-camera-reel-controls-20261107`, 10 files, updated 2026-11-07T05:34:06Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #96 — DP tap opens fullscreen with two-finger pinch/stretch zoom

Head `feature/dp-fullscreen-pinch-zoom-20261107`, 9 files, updated 2026-11-07T04:40:40Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #95 — Fix Android login pink focus box and clean username/password fields

Head `fix/android-login-clean-fields-20261107`, 5 files, updated 2026-11-07T04:25:44Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #94 — Account lifecycle: suspend, appeal, deactivate and safe reactivation

Head `feature/account-suspend-reactivate-appeals-20261107`, 13 files, updated 2026-11-07T04:14:30Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #62 — Story viewer reference: linked Reels/Posts, mention tags, video timing and navigation

Head `feature/story-reference-viewer-20261104`, 6 files, updated 2026-11-04T10:56:32Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #58 — Consolidate AURA-X: verified model opt-in, persistent consent contracts and content intelligence

Head `feature/aura-x-consolidated-ai-integration-20261104`, 23 files, updated 2026-11-04T10:51:07Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #57 — Content Intelligence backend: authenticated HTTP API, PostgreSQL consent and engagement store

Head `feature/content-intelligence-api-store-20261104`, 14 files, updated 2026-11-04T10:55:24Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #55 — Reels: compact Friends DPs, quick-reply bottom sheet and profile navigation

Head `feature/reels-friend-dp-interaction-20261104`, 5 files, updated 2026-11-04T10:25:46Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #54 — Content Intelligence: opt-in feed ranking, source-backed AURA-X Q&A, trusted backend contracts

Head `feature/content-intelligence-foundation-20261104`, 14 files, updated 2026-11-04T10:27:26Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #52 — Step 8: Whole-app AURA-X guidance and consent-gated OS AI workflows

Head `feature/aura-x-whole-app-workflows-20261104`, 14 files, updated 2026-11-04T10:00:04Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #51 — Crush.X OS Step 7: user feature navigation and scoped draft/preflight adapters

Head `feature/crushx-os-user-integration-step7-20261103`, 10 files, updated 2026-11-03T16:29:17Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #39 — Step 20: prevent creator-profile Back/Forward loops and direct-link history traps

Head `fix/profile-back-history-20261027`, 3 files, updated 2026-10-27T14:52:52Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #38 — Step 19: stop Messages Back loops and preserve inbox route history

Head `fix/messages-back-history-20261027`, 2 files, updated 2026-10-27T14:46:25Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #25 — Step 9: Unified AURA-X, expiring consent and private session memory — CI PASS

Head `feature/aura-x-consent-memory-policy-20261027`, 7 files, updated 2026-10-27T09:55:46Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #24 — Step 8: Live demo, Coins double-entry sandbox, INR billing guard — CI PASS

Head `feature/live-wallet-ledger-sandbox-20261027`, 8 files, updated 2026-10-27T09:12:27Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #19 — Step 3: full-screen creator profiles, Explore-to-Reels routing, media fallbacks

Head `feature/home-search-profile-flow-20261027`, 4 files, updated 2026-10-27T06:22:08Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #17 — Fix Playwright Story/Profile selectors and 320px horizontal overflow

Head `fix/story-draft-ci-selector-20261027`, 2 files, updated 2026-10-27T05:51:00Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #16 — Crush.X: licensed testing Music Library for Post, Story and Reels

Head `work/music-library-ccby-20261020`, 9 files, updated 2026-10-20T04:33:18Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #15 — Unify emoji and sticker picker across Crush.X composers

Head `work/unified-expression-picker-20261018`, 5 files, updated 2026-10-18T16:46:27Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #14 — Add smooth Notes composer and audience sheets to Messages

Head `work/notes-composer-20261018`, 6 files, updated 2026-10-18T16:28:02Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #13 — Reels follow toggle + draggable seek dot + Home publishing feedback

Head `work/reel-follow-scrub-story-publish-20261018`, 7 files, updated 2026-10-18T12:33:30Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #12 — Add one-tap Repost action with spin animation to Crush.X Reels

Head `work/reels-one-tap-repost-20261018`, 4 files, updated 2026-10-18T12:28:55Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #11 — Instagram-style heads-up alerts + unread dots + privacy-safe active status

Head `work/heads-up-message-reel-banners-20261018`, 8 files, updated 2026-10-18T12:41:46Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #10 — Crush.X social flows: friend likes, comment notifications, DM drafts and sharing

Head `work/social-friend-reply-share-20261018`, 13 files, updated 2026-10-18T10:50:03Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #6 — Expand Crush.X Story and post creation flows from recovered app references

Head `work/instagram-home-20261018`, 21 files, updated 2026-10-18T08:25:07Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #5 — Integrate frontend repairs and Lens System reliability improvements

Head `review/all-app-improvements-20261015`, 19 files, updated 2026-10-16T10:35:34Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

### #2 — Repair Crush.X frontend auth, session lifecycle, media and navigation

Head `repair/p0-frontend`, 5 files, updated 2026-10-15T01:50:57Z.
- `index.html` — installed index.html (runtime script/stylesheet tags)

## What this matrix does not say

- It does not read branch contents, so it cannot tell you whether a change is good.
- `mergeable` is not consulted: GitHub reports it stale for long-lived drafts.
- Protected merges (camera, lens, avatar, AURA, identity) still need the authorisation the task requires.

