# CrushX Editor X — Security & Privacy Report

**Scope:** `editor/` package, its app wiring, and test infrastructure.

## 1. Boundaries enforced in code

| Control | Implementation | Test |
| --- | --- | --- |
| Account isolation | draft vault keys scoped by `accountId`; **save-time and load-time** mismatch → reject (`ACCOUNT_MISMATCH` / `forbidden`) | `editor-drafts.test.cjs` |
| No cross-account listing | vault index filtered to owning account | same |
| Corrupt input handling | JSON/schema failures → **quarantine** with retained bytes, payload evicted from primary slot; never silently replaced | same |
| Resource limits | schema `LIMITS`: tracks ≤64, clips ≤8000, markers ≤500, keyframes ≤4000/clip, text ≤4000 chars, duration ≤6h, history ≤500 ops; sticker keyframes ≤400; speed keyframes ≤64 | `editor-schema.test.cjs` + creative tests |
| Typed validation on every mutation | `executeRaw` → registry validate → apply → `validateProject` (throws otherwise) | `editor-commands.test.cjs` |
| Command injection surface | NL (AURA-X) commands are **registry-whitelisted**; unknown types rejected; payloads schema-validated; dry-run before apply | `editor-aura.test.cjs` |
| Sensitive action authorization | `SENSITIVE` set + `requiresAuthorization` → `applyProposal` throws without explicit `authorized` | same |
| No silent AI/destructive side effects | capability gates refuse instead of guessing; translation refuses incomplete responses; ASR requires `qualified` provider | aura/captions tests |
| Export integrity | verifier required; empty output fails; PNG decode + CRC verification; corrupt inputs rejected | `editor-export-exec.test.cjs`, `editor-png.test.cjs` |
| License enforcement on media | library music attribution **requires** `license` field | `editor-audio.test.cjs` |
| XSS surface | UI escapes all interpolated text (`escapeHtml`) in `ui.cjs`; text content drawn via `fillText`/escaped HTML | source contracts in `editor-ui.test.cjs` |
| No native alerts/unsanitized dialogs | shell uses in-DOM dialog + confirm sheet (no `alert/confirm`) | source contract |
| Gesture safety | `setPointerCapture` + `pointercancel` handling; `touch-action` rules prevent accidental page scroll/zoom | source contracts |
| Storage safety | draft size cap (`maxBytes`) → typed `QUOTA` error before write | drafts tests |

## 2. Data handling

- **Local-only by default:** drafts persist to `localStorage` (or injected adapter) on-device;
  no network calls exist anywhere in `editor/`.
- **Media:** imported files use `URL.createObjectURL` — blob URLs, never uploaded.
- **No telemetry/crash collection** exists in the editor package (nothing to misconfigure).
- **Interactive sticker metadata** is kept in a sidecar separate from pixels — publishing
  flows decide separately from rendering (privacy-relevant metadata never silently burned in).

## 3. Dependency posture

- Editor package has **zero third-party runtime dependencies** (Node built-ins only: `zlib` for PNG).
- No new npm packages introduced; no supply-chain surface added.
- SBOM: `docs/EDITOR-SBOM.csv`.

## 4. Known gaps (honest)

- No encrypted draft storage (device-level OS encryption assumed; app-level vault encryption pending).
- No permission-gating for camera/mic yet (native phases blocked).
- Browser `localStorage` is not secure storage for secrets — drafts are content, not credentials.
- Pen-test/fuzzing beyond corrupt-JSON/corrupt-PNG fixtures not performed in sandbox.
