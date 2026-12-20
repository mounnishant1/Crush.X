'use strict';
/* Real H.264/AAC MP4 export verification — runs ONLY when system ffmpeg and
 * ffprobe exist (GitHub runners and the Windows workstation both provide
 * them; sandboxes without binaries honest-skip like test_captured_media). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const X = require('../editor/export-exec.cjs');
const P = require('../editor/export-plan.cjs');
const FF = require('../editor/export-ffmpeg.cjs');

const caps = FF.detectFfmpegCapabilities();
const skip = caps.available ? false : 'Requires local ffmpeg and ffprobe';

const W = 1080, H = 1920, FPS = 30, FRAMES = 60;

function makePlan() {
  return P.createPlan({ destination: 'story', durationFrames: FRAMES, fps: FPS });
}

function* rgbaFrames(count) {
  for (let f = 0; f < count; f++) {
    const rgba = new Uint8Array(W * H * 4);
    // Cheap non-black pattern with a per-frame marker in the first pixel.
    for (let y = 0; y < H; y += 16) {
      const row = y * W * 4;
      for (let x = 0; x < W; x += 16) {
        const i = row + x * 4;
        rgba[i] = (x + f) & 255;
        rgba[i + 1] = (y + f * 2) & 255;
        rgba[i + 2] = (f * 3) & 255;
        rgba[i + 3] = 255;
      }
    }
    rgba[0] = f & 255;
    yield { rgba, width: W, height: H, ptsMs: (f * 1000) / FPS };
  }
}

function sinePcm(seconds, sampleRate = 48000) {
  const n = Math.round(seconds * sampleRate);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    pcm[i] = Math.round(Math.sin((i / sampleRate) * 2 * Math.PI * 440) * 12000);
  }
  return new Uint8Array(pcm.buffer);
}

function makeRenderer({ count = FRAMES, width = W, height = H, withAudio = true } = {}) {
  return async ({ onProgress }) => {
    const frames = (function* () {
      for (let f = 0; f < count; f++) {
        const rgba = new Uint8Array(width * height * 4);
        rgba.fill(128);
        rgba[0] = f & 255;
        yield { rgba, width, height, ptsMs: (f * 1000) / FPS };
      }
    })();
    if (onProgress) onProgress(0);
    return {
      frames,
      audio: withAudio ? { pcm: sinePcm(count / FPS), sampleRate: 48000, channels: 1 } : null
    };
  };
}

test('ffmpeg capability detection never claims absent encoders', () => {
  const real = FF.detectFfmpegCapabilities();
  assert.equal(typeof real.available, 'boolean');
  if (!real.available) {
    assert.deepEqual(real.videoCodecs, []);
    assert.deepEqual(real.audioCodecs, []);
    assert.equal(real.videoEncode, false);
    assert.equal(real.detectedBy, 'none');
  } else {
    assert.deepEqual(real.videoCodecs, ['h264']);
    assert.deepEqual(real.audioCodecs, ['aac']);
    assert.equal(real.detectedBy, 'ffmpeg');
  }
  const forced = FF.detectFfmpegCapabilities({ ffmpegPath: '/definitely/not/ffmpeg', ffprobePath: '/definitely/not/ffprobe' });
  assert.equal(forced.available, false, 'bogus paths must not report availability');
  assert.deepEqual(forced.videoCodecs, []);
  assert.throws(() => FF.createFfmpegEncoder({ ffmpegPath: '/definitely/not/ffmpeg', ffprobePath: '/definitely/not/ffprobe' }), /not available/);
  assert.throws(() => FF.createFfmpegVerifier({ ffmpegPath: '/definitely/not/ffmpeg', ffprobePath: '/definitely/not/ffprobe' }), /not available/);
}, { skip });

test('real H.264/AAC MP4: render -> encode -> ffprobe verify -> verified', { skip }, async () => {
  const plan = makePlan();
  assert.equal(plan.width, W);
  assert.equal(plan.height, H);
  assert.equal(plan.codec, 'h264');
  const states = [];
  const job = X.createExportJob({
    plan,
    renderer: makeRenderer(),
    encoder: FF.createFfmpegEncoder(),
    verifier: FF.createFfmpegVerifier(),
    onState: s => states.push(s.state)
  });
  const result = await job.run();
  assert.equal(job.state, 'verified');
  assert.ok(states.includes('encoding') && states.includes('verifying') && states.includes('verified'));
  const v = result.verification;
  assert.equal(v.verified, true, `errors: ${(v.errors || []).join('; ')}`);
  assert.equal(v.decoded, true);
  assert.equal(v.width, W);
  assert.equal(v.height, H);
  assert.equal(v.codec, 'h264');
  assert.equal(v.audioCodec, 'aac');
  assert.equal(v.pixFmt, 'yuv420p', 'BT.601/709 4:2:0 delivery as planned');
  assert.ok(Math.abs(v.fps - FPS) <= FPS * 0.05, `fps ${v.fps}`);
  assert.ok(Math.abs(v.durationMs - 2000) <= 250, `duration ${v.durationMs}ms`);
  assert.ok(v.avSyncDeltaMs != null && v.avSyncDeltaMs <= 100, `A/V sync delta ${v.avSyncDeltaMs}ms`);
  assert.ok(result.bytes > 10000, 'real encoded bytes');
  assert.equal(result.container, 'mp4');
});

test('ffprobe verification rejects corrupted output (decode gate)', { skip }, async () => {
  const plan = makePlan();
  const encoder = FF.createFfmpegEncoder();
  const rendered = await makeRenderer({ count: FRAMES })( {});
  const encoded = await encoder({ plan, frames: rendered.frames, audio: rendered.audio });
  assert.ok(encoded.output.length > 1000);
  const corrupted = Uint8Array.from(encoded.output);
  for (let i = Math.floor(corrupted.length * 0.55); i < corrupted.length; i++) corrupted[i] ^= 0xff;
  const verifier = FF.createFfmpegVerifier();
  const v = await verifier({ output: corrupted, plan, rendered });
  assert.equal(v.verified, false, 'corrupted bytes must never verify');
  assert.ok(v.errors.length > 0);
});

test('verifier rejects geometry that does not match the plan', { skip }, async () => {
  const plan = makePlan(); // story: 1080x1920
  const smallPlan = P.createPlan({ destination: 'chat', durationFrames: FRAMES, fps: FPS }); // 720x1280
  const encoder = FF.createFfmpegEncoder();
  const rendered = await makeRenderer({ count: FRAMES, width: 720, height: 1280 })({});
  const encoded = await encoder({ plan: smallPlan, frames: rendered.frames, audio: rendered.audio });
  const verifier = FF.createFfmpegVerifier();
  const v = await verifier({ output: encoded.output, plan, rendered }); // inspected against the story plan
  assert.equal(v.verified, false);
  assert.ok(v.errors.some(e => /dimensions/.test(e)), `errors: ${v.errors.join('; ')}`);
});

test('encoder refuses frame buffers that do not match the plan', { skip }, async () => {
  const plan = makePlan();
  const encoder = FF.createFfmpegEncoder();
  await assert.rejects(async () => {
    await encoder({
      plan,
      frames: [{ rgba: new Uint8Array(64 * 64 * 4), width: 64, height: 64, ptsMs: 0 }],
      audio: null
    });
  }, /does not match plan/);
});

test('encoder refuses to finish when the frame count misses the plan', { skip }, async () => {
  const plan = makePlan(); // requires FRAMES frames
  const encoder = FF.createFfmpegEncoder();
  await assert.rejects(async () => {
    await encoder({ plan, frames: rgbaFrames(5), audio: null });
  }, /frame count|produces 5 frames|requires/i);
});

test('ffprobe facts are readable directly for evidence export', { skip }, () => {
  // Sanity: the probe binary the verifier uses must answer for any file it writes.
  const probe = spawnSync(caps.ffprobe, ['-version'], { encoding: 'utf8' });
  assert.equal(probe.status, 0);
  assert.match(probe.stdout, /ffprobe/);
});
