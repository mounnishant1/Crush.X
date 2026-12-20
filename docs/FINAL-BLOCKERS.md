# CrushX Final Master — Remaining Blockers

Honest inventory of everything not verifiable or not authorized from this
sandbox. Every item below was either executed where possible or recorded with
the exact reason it could not be. Nothing here is claimed as passing.

## External hardware / environment (cannot be resolved here)

| Blocker | Impact | Where it gets resolved |
| --- | --- | --- |
| No Windows workstation, Android SDK/JDK, Unity Editor, ADB, or device in this sandbox | Gradle/Unity/APK/PlayMode/device gates cannot run here | `CrushX-WINDOWS-MASTER-VERIFY.ps1` gates 7–13 on the workstation |
| No NVIDIA GPU (`nvidia-smi` absent, `torch.cuda.is_available()==False`) | GPU performance evidence + real CUDA validation of AURA-X GPU layer | Master runner gate 9 / AURA runner on the RTX 4090 |
| No physical OnePlus 9 Pro LE2121 attached | On-device behavior, thermal/FPS/capture→edit→export parity | Runner gate 12 (opt-in `-AllowDeviceInstall`) + gate 13; full 25-step plan in `docs/EDITOR-DEVICE-QA-REPORT.md` is human-executed |
| Unity Editor 6000.0.30f1 license/install absent | Unity compile/EditMode/PlayMode/Android build | Workstation Unity Hub (version is pinned; silent migration forbidden) |
| Serverless Chromium in this sandbox exposes **no WebCodecs API** | WebCodecs (browser) encode path cannot be re-executed here | CI + workstation; capability detection preserved in `editor/export-exec.cjs`, unit-tested |
| A distinct `vp8` codec path does not exist in this tree | The "WebCodecs VP8" claim could not be located in source — recorded as not located rather than asserted | If it exists on another device/branch, produce the source; do not claim it |

## Authorization gates (deliberately closed — not defects)

| Gate | State |
| --- | --- |
| Publishing / client-side upload (`uploadToS3`) | Blocked by design: no verified upload contract. Registry: `media.request_upload_url`, `post.publish`, `reel.create` = `unavailable` with refusal evidence. Needs an approved backend contract + authorization. |
| ADB install to physical device | Requires explicit `-AllowDeviceInstall` (human opt-in per run). |
| AURA-X model promotion / release use | `production_qualified:false`, `execution_authorized:false`, `auto_promote:false`. Human approval required; provisional runs can never be promoted. |
| Production AWS deploy / release signing | Never authorized; not performed by any runner. |
| Private media publishing / live services | Never performed; AI must not publish/upload/record silently. |

## Completed-but-pending-human items

- **Full 25-step physical QA** — runner gate 13 does device identification
  (LE2121) + automated launch smoke (FATAL-EXCEPTION scan) and then records
  "full QA pending human execution"; results are written back into
  `docs/EDITOR-DEVICE-QA-REPORT.md` by the operator.
- **R166 qualification** — remains honestly `false` (GPU never on CUDA in
  evidence, 0 human-reviewed rows). Recovering it to `true` requires the GPU
  workstation run + human review, not documentation edits.
- **R168-E evaluation evidence** — searched across all integrated branches;
  not present. Recorded as not located (never claimed).
- **ffmpeg/ffprobe on Windows** — gates 2/6 fail closed with install
  instructions if missing (`winget install Gyan.FFmpeg`); they are present and
  green in this sandbox (npm static builds).

## CI hardening notes (fixed during final integration, not blockers)

- `frontend.yml` browser loop now uses `set -o pipefail` (previously `tee`
  masked suite failures).
- `frontend.yml` python step installs `requirements.txt` + CPU torch +
  `peft/transformers/accelerate` and runs **both** `unittest discover` and
  `pytest` (new pytest suites would otherwise never execute in CI).
- `whole-app-mock.yml` source-unit runs `tests/editor-export-ffmpeg.test.cjs`.
