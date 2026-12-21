const { test } = require('node:test');
const assert = require('node:assert/strict');
const E = require('../editor/export-plan.cjs');

test('story destination plan is 1080x1920 h264 with audio', () => {
  const plan = E.createPlan({ destination: 'story', durationFrames: 300, fps: 30 });
  assert.equal(plan.width, 1080);
  assert.equal(plan.height, 1920);
  assert.equal(plan.codec, 'h264');
  assert.equal(plan.fps, 30);
  assert.equal(plan.hasAudio, true);
  assert.ok(plan.estimatedBytes > 0);
  E.validatePlan(plan);
});

test('all destinations produce valid plans within their limits', () => {
  for (const name of Object.keys(E.DESTINATIONS)) {
    const dest = E.DESTINATIONS[name];
    const plan = E.createPlan({ destination: name, durationFrames: 30, fps: 30 });
    assert.ok(plan.width > 0 && plan.height > 0, name);
    assert.ok(plan.estimatedBytes > 0, name);
    assert.equal(plan.deterministic, true, name);
    E.validatePlan(plan);
    // aspect constraint honored when declared
    if (dest.aspect) {
      const [aw, ah] = dest.aspect;
      const ratio = plan.width / plan.height;
      assert.ok(Math.abs(ratio - aw / ah) < 0.02, `${name} aspect ${ratio}`);
    }
  }
});

test('duration over destination limit is rejected honestly', () => {
  assert.throws(() => E.createPlan({ destination: 'chat', durationFrames: 30 * 60 }), /at most 30s/);
});

test('unsupported codec for runtime fails instead of silently downgrading', () => {
  const caps = { ...E.DEFAULT_CAPABILITIES, videoCodecs: ['vp9'] };
  // story allows only h264 -> vp9-only runtime cannot serve it
  assert.throws(() => E.createPlan({ destination: 'story', durationFrames: 30, fps: 30, codec: 'vp9', capabilities: caps }), /not supported/);
  // gallery allows vp9 -> works
  const plan = E.createPlan({ destination: 'gallery', durationFrames: 30, fps: 30, codec: 'vp9', capabilities: caps });
  assert.equal(plan.codec, 'vp9');
});

test('requested fps above capability is rejected, not silently capped', () => {
  const caps = { ...E.DEFAULT_CAPABILITIES, maxFps: 30 };
  assert.throws(() => E.createPlan({ destination: 'reel', durationFrames: 60, fps: 60, capabilities: caps }), /not supported/);
  const plan = E.createPlan({ destination: 'reel', durationFrames: 60, fps: 30, capabilities: caps });
  assert.equal(plan.fps, 30);
});

test('resolution above capability scales down with even dimensions', () => {
  const caps = { ...E.DEFAULT_CAPABILITIES, maxResolution: { width: 1280, height: 1280 } };
  const plan = E.createPlan({ destination: 'archival', durationFrames: 30, fps: 30, capabilities: caps });
  assert.ok(plan.width <= 1280 && plan.height <= 1280);
  assert.equal(plan.width % 2, 0);
  assert.equal(plan.height % 2, 0);
});

test('HDR request without HDR capability fails closed', () => {
  assert.throws(() => E.createPlan({ destination: 'gallery', durationFrames: 30, fps: 30, hdr: true }), /HDR/);
  const caps = { ...E.DEFAULT_CAPABILITIES, hdr: true };
  const plan = E.createPlan({ destination: 'gallery', durationFrames: 30, fps: 30, hdr: true, capabilities: caps });
  assert.equal(plan.hdr, true);
});

test('bitrate estimation scales with pixels, fps and quality', () => {
  const low = E.estimateBitrate(1280, 720, 30, 'h264', 'low');
  const std = E.estimateBitrate(1920, 1080, 30, 'h264', 'standard');
  const high = E.estimateBitrate(1920, 1080, 60, 'h264', 'high');
  const hevc = E.estimateBitrate(1920, 1080, 30, 'h265', 'standard');
  assert.ok(low < std);
  assert.ok(std < high);
  assert.ok(hevc < std, 'h265 estimates below h264 at same settings');
});

test('size estimate grows with duration and includes audio budget', () => {
  const a = E.estimateBytes({ width: 1080, height: 1920, fps: 30, codec: 'h264', durationSeconds: 15, hasAudio: true });
  const b = E.estimateBytes({ width: 1080, height: 1920, fps: 30, codec: 'h264', durationSeconds: 30, hasAudio: true });
  assert.ok(b > a);
  const noAudio = E.estimateBytes({ width: 1080, height: 1920, fps: 30, codec: 'h264', durationSeconds: 15, hasAudio: false });
  assert.ok(noAudio < a);
});

test('image plan reports format from supported set', () => {
  const plan = E.createPlan({ destination: 'profile', durationFrames: 0, fps: 30, kind: 'image' });
  assert.equal(plan.kind, 'image');
  assert.ok(['jpeg', 'png'].includes(plan.imageFormat));
  assert.ok(plan.estimatedBytes > 0);
  const caps = { ...E.DEFAULT_CAPABILITIES, imageFormats: ['webp'] };
  assert.throws(() => E.createPlan({ destination: 'profile', durationFrames: 0, kind: 'image', capabilities: caps }), /NO_IMAGE_FORMAT|image/);
});

test('unknown destination and bad durations are rejected', () => {
  assert.throws(() => E.createPlan({ destination: 'tiktok', durationFrames: 30 }), /unknown destination/);
  assert.throws(() => E.createPlan({ destination: 'story', durationFrames: -5 }), /non-negative/);
});
