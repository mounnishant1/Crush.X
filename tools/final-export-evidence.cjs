'use strict';
/* Produce REAL media-export evidence for the combined production master:
 *   evidence/final-master/export/sample.mp4      — encoded H.264/AAC bytes
 *   evidence/final-master/export/ffprobe.json    — raw ffprobe inspection
 *   evidence/final-master/export/export-summary.json — verifier facts + SHA-256
 * Requires system ffmpeg + ffprobe on PATH (or FFMPEG_PATH/FFPROBE_PATH). */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const X = require('../editor/export-exec.cjs');
const P = require('../editor/export-plan.cjs');
const FF = require('../editor/export-ffmpeg.cjs');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'evidence', 'final-master', 'export');

const caps = FF.detectFfmpegCapabilities();
if (!caps.available) {
  console.error('ffmpeg/ffprobe not available — cannot generate export evidence (nothing is simulated).');
  process.exit(2);
}

const plan = P.createPlan({ destination: 'chat', durationFrames: 30, fps: 30 }); // 720x1280, 1s
const W = plan.width, H = plan.height, FPS = plan.fps, N = plan.durationFrames;

function* frames() {
  for (let f = 0; f < N; f++) {
    const rgba = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y += 8) {
      for (let x = 0; x < W; x += 8) {
        const i = (y * W + x) * 4;
        rgba[i] = (x + f * 4) & 255;
        rgba[i + 1] = (y + f * 2) & 255;
        rgba[i + 2] = (f * 8) & 255;
        rgba[i + 3] = 255;
      }
    }
    yield { rgba, width: W, height: H, ptsMs: (f * 1000) / FPS };
  }
}

function sinePcm(seconds, sampleRate = 48000) {
  const n = Math.round(seconds * sampleRate);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = Math.round(Math.sin((i / sampleRate) * 2 * Math.PI * 440) * 12000);
  return new Uint8Array(pcm.buffer);
}

(async () => {
  const renderer = async () => ({
    frames: frames(),
    audio: { pcm: sinePcm(N / FPS), sampleRate: 48000, channels: 1 }
  });
  const job = X.createExportJob({
    plan,
    renderer,
    encoder: FF.createFfmpegEncoder(),
    verifier: FF.createFfmpegVerifier()
  });
  const result = await job.run(); // throws unless verified === true
  if (!result.verified) { console.error('export did not verify'); process.exit(1); }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const mp4Path = path.join(OUT_DIR, 'sample.mp4');
  fs.writeFileSync(mp4Path, Buffer.from(result.output));

  const probe = spawnSync(caps.ffprobe, [
    '-v', 'error', '-print_format', 'json',
    '-show_format', '-show_streams', mp4Path
  ], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (probe.status !== 0) { console.error('ffprobe failed on written evidence'); process.exit(1); }
  fs.writeFileSync(path.join(OUT_DIR, 'ffprobe.json'), probe.stdout);

  const sha256 = crypto.createHash('sha256').update(result.output).digest('hex');
  const summary = {
    generatedAt: new Date().toISOString(),
    claim: 'REAL encode (libx264) + REAL ffprobe inspection + REAL full decode — no simulated receipt',
    plan: {
      destination: plan.destination, width: plan.width, height: plan.height,
      fps: plan.fps, codec: plan.codec, durationFrames: plan.durationFrames,
      hasAudio: plan.hasAudio, container: 'mp4'
    },
    verification: result.verification,
    bytes: result.bytes,
    sha256,
    ffmpeg: spawnSync(caps.ffmpeg, ['-version'], { encoding: 'utf8' }).stdout.split('\n')[0],
    ffprobe: spawnSync(caps.ffprobe, ['-version'], { encoding: 'utf8' }).stdout.split('\n')[0],
    artifacts: {
      mp4: 'evidence/final-master/export/sample.mp4',
      ffprobe: 'evidence/final-master/export/ffprobe.json'
    }
  };
  fs.writeFileSync(path.join(OUT_DIR, 'export-summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`verified mp4: ${result.bytes} bytes, sha256=${sha256}`);
  console.log(`A/V sync delta: ${result.verification.avSyncDeltaMs}ms, pix_fmt: ${result.verification.pixFmt}`);
  console.log('evidence written to evidence/final-master/export/');
})().catch(e => { console.error(e); process.exit(1); });
