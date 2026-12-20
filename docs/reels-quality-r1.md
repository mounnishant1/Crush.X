# Crush.X Reels R1 — playback and presentation candidate

Base: feature/highlights-r2-production-candidate (browser-local preview); no production API, Android WebView, encoder or native package was changed. The feature branch preserves the Highlights work. The supplied private recording is not included in the repository.

## Observed quality gaps and design decisions

The inspected comparison recording showed an inset rounded video surrounded by large empty space, a giant play-like graphic on a gray surface, loading/reconnection UI, and more than one visible progress line on the Crush.X side. The reference had a substantially more immersive media stage and more compact metadata/actions, but also briefly showed black while loading. The recording is not a network trace: the graphic could be a browser poster, an image mistakenly routed as video, a server-generated placeholder, or pixels embedded in the source. The exact cause on the current Android build remains unverified.

The available GitHub preview directly had native controls plus a custom seek input, eager source attributes on every video, independent intersection playback callbacks and a separate touch-end navigation handler. R1 replaces these with one controller, scoped to Reels. It is not an exact reproduction of another app's UI.

## Scope

- Media stage fills available mobile space above the measured bottom navigation; near-aspect vertical media covers it, while square/landscape/mismatched portrait media preserves its aspect ratio. No rounded inset playback card.
- One bottom seek control, disabled until valid duration; no native video controls or video element before a decoded frame; loading status and a user-operated retry if decoding/timeout fails.
- Explicit active media identity; no sibling video playback; cancel and guard stale play promises and document-level play events. Pause on hidden/background/dialog and release sources on route teardown.
- Current and next video preload, previous metadata only. Save-data and 2G connections preload current only. No uncontrolled list-wide video fetch.
- One vertical gesture advances by at most one index; finger follows vertical drag, horizontal axis cannot navigate, canceled pointer settles back. Wheel momentum gates by burst. Keyboard arrows operate only on the deck.
- Tap play/pause; double-tap like; hold upper half for 2x, lower half for temporary pause. Scrubbing, action controls, and dialogs are isolated from swipe navigation.
- Stable selected ID and time through same-tab rerender; navigation back to the same ID starts at zero. Like/save update locally without a destructive player rerender. Friends filter and profile return keep stable ID.
- Compact creator/caption/audio region and grouped secondary controls. Comments open a modal with an independent scrolling list, retained per-account draft, and keyboard viewport adjustment; no deck rebuild when posting. Existing share and friend flows remain local preview behavior.

## Reproduce source checks

From the browser-preview branch root with Node 24:

```powershell
node --test tests/reels-quality-r1.test.cjs tests/navigation-touch-step254.test.cjs tests/repost-local-step252.test.cjs tests/reels-friend-activity.test.cjs tests/unified-player.test.cjs tests/monochrome-player-icons.test.cjs tests/social-interactions.cjs
```

55 passing scoped tests: 31 new controller/DOM-double tests and 24 existing checks (including updated static navigation wiring tests). DOM doubles are not actual WebView media or hardware. No full repository regression, Android APK, live stream or UI screenshot comparison was run.

## Required canonical Android integration and release gates

Do not copy the browser-preview index.html or app-improvements.js over the React/Capacitor project. Port the independent controller/policies and styles to the actual active Reels component (or adapt its existing playback owner), preserving existing API, audio focus, Android back, Friends mode, and account/store authorization. Remove the competing observer and native control source; ensure there is only one playback owner across Home, Reels, Stories and native surfaces.

Inspect actual bad Reel payloads and HTTP responses first: verify `mediaType`, video MIME type, signed URL freshness, portrait width/height, poster generated from real frames, MP4 fast start/byte range support, H.264/AAC compatibility, and whether the large play graphic is contained in encoded pixels. Do not pass an icon or generic video placeholder as the playable URL or full-size poster. If the graphic is baked into the media, repair transcoding/upload metadata rather than attempting a CSS workaround. Do not invent CDN/cache/reconnection performance metrics.

Release gates (not run):
1. Actual canonical source integration and full Node + Vitest regressions; dependency and source drift checks.
2. Vite production build; Capacitor Android sync and Gradle debug APK; verify APK integrity and install on target LE2121.
3. Physical 60/120 Hz gesture test: one swipe/one reel, rapid reverse, horizontal/diagonal drag, scrubbing, tap/double-tap/hold, no ghost audio, no visible adjacent reel at settled index.
4. 9:16/4:5/square/landscape fixtures; rotation, short viewport, display cutouts, system bars, dark/light nav; no inset card, huge placeholder or duplicate seek.
5. Cold/warm startup, Wi-Fi/mobile, throttled/offline, expired URL, invalid codec, server errors, retry, foreground/background, low memory. Measure first decoded frame, transition latency, decoder count, memory and network bytes; compare repeatable baseline.
6. Comments keyboard, close/back restores exact ID/time; like/save/follow/share/friend workflows; no cross-account media or drafts.
7. Production API comment/share idempotency, pagination, authorization, rate limiting, moderation, playback telemetry, CDN/transcode and device QA. Do not claim release-ready until all pass.
