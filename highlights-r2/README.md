# CrushX Highlights R2 — production integration candidate

R2 extends R1 with real durable persistence, HTTP route handlers, server-side image normalization, retention-aware Story references, and safe client recovery. It is **not deployed or production-qualified**.

## GitHub integration
Repository: mounnishant1/Crush.X. Base: audit/whole-app-mock-smoke-20261107 at e8ffc54ff60345dee3c7cb0ca78e6a1d3987578b. This is the existing November browser-preview app branch, not the December Windows/React/Capacitor master. The branch integration inserts a Highlights slot for both owner and visitor profile views, loads scoped CSS/module, and destroys the old controller on logout and route replacement. It does not infer real auth identity from samples. The slot intentionally remains disconnected until the canonical host supplies a verified account/profile context, backed by an actual service. No fake live user, token, API, delivery, or AWS deployment.

## Executed verification
- 97/97 automated tests: 47 inherited domain, 4 inherited transport, 2 inherited controller, 23 real SQLite repository, 10 actual loopback HTTP including real client adapter, 8 durable request journal, 3 profile bridge.
- SQLite restart, independent connection revision conflict, rollback, 1000+ receipt retention, media access revocation, archived-media retention, real JPEG decode/normalization and HTTP byte ranges tested.
- Browser E2E remains blocked in this workspace because the Chromium executable is unavailable. Node tests do not prove visual parity, hardware video, native picker, keyboard, physical Android behavior, full app regressions or actual production deployment.

## Run the candidate on Windows
Requires Node 24, Python 3.11+ and Pillow in the selected Python environment. From the cloned branch root:

    cd highlights-r2
    python -m pip install Pillow
    npm.cmd test
    if ($LASTEXITCODE -ne 0) { throw "HIGHLIGHTS R2 BLOCKED" }
    npm.cmd run test:http-smoke
    npm.cmd run demo

The retained R1 demo at http://127.0.0.1:4173/ uses browser-local sample data and is not the R2 server. R2 HTTP integration is exercised by the actual loopback HTTP tests, which supply test-only sessions. No standalone public server with default tokens is provided.

## Source map
- src/domain.mjs and server-contract.mjs: inherited validated domain and host contract.
- server/repository.mjs: real Node SQLite, owner-scoped media BLOBs, atomic mutation+receipt+outbox, signed revision-bound pagination, story-retention pin references, deletion and cover GC.
- server/http.mjs: host-auth and mutation authorization required, request bounds, same-origin media access, HTTP range responses, limited error logging, single-process reference limiter.
- server/normalize-cover.{mjs,py}: trusted subprocess normalizer with byte, pixel, animation, output, timeout and concurrency bounds; strips metadata. Input formats JPEG/PNG/WebP; AVIF not accepted by R2 server.
- src/mutation-journal.mjs: owner-scoped durable mutation coordinator; host must provide encrypted persistent outbox port. SessionStorage helper is local reference only, not guaranteed process-death persistence.
- src/http-service.mjs: authenticated same-origin client, paginated archive, actual mutation, receipt recovery, upload and media route mapping.
- src/highlights-ui.mjs / highlights.css: mobile UX, profile strip, archive picker, gallery crop, management, viewer, safe recovery and revision review.
- src/github-profile-bridge.mjs: opt-in actual profile integration for the November app.
- tests/: executable checks including unexecuted browser flow script.
- PRODUCTION-GATES.md: integration, security, operations and device gates.

## Production decisions and constraints
SQLite is a reference durable repository, **not** a replacement for CrushX's deployed DynamoDB/S3 multi-instance architecture. Do not deploy it as the production cluster. Production adapter must replicate the transaction/receipt/retention semantics using actual authoritative Cognito identity, Story archive, relationships, blocked-user lists, signed/media auth and asset lifecycle. Do not copy sample stories, test-only auth fixture, or browser localStorage demo into production. Same-origin media endpoints require verified cookie/session authorization; bearer-only host must use a reviewed media gateway (no bearer tokens in URL), including range authorization. CSRF and server authorization functions are host ports, not proven Cognito session wiring. Original Story video and poster inputs must come from the trusted existing encoding pipeline; only gallery covers get normalized here.

See PRODUCTION-GATES.md for the remaining mandatory gates.
