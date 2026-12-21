const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createClock, ClockError } = require('../editor/clock.cjs');

test('frame grid math is exact at every supported rate', () => {
  for (const fps of [24, 25, 30, 50, 60]) {
    const c = createClock({ fps });
    assert.equal(c.timeToFrame(1), fps);
    assert.equal(c.frameToTime(fps), 1);
    assert.equal(c.timeToFrame(0.5), Math.round(fps / 2));
  }
});

test('same wall-clock duration yields the same playhead at 30/60/90/120 Hz', () => {
  const run = (displayHz) => {
    const c = createClock({ fps: 30, displayHz });
    c.setDuration(1000);
    c.play();
    c.tick(0); // establish the shared time base
    const step = 1000 / displayHz;
    let now = 0;
    while (now + step < 4987) { now += step; c.tick(now); }
    c.tick(4987); // every rate ends at the identical timestamp
    return c.playheadFrames;
  };
  const base = run(60);
  assert.ok(base >= 148 && base <= 150, `expected ~149 frames, got ${base}`);
  assert.equal(run(30), base);
  assert.equal(run(90), base);
  assert.equal(run(120), base);
});

test('tick advances by whole composition frames only', () => {
  const c = createClock({ fps: 30 });
  c.setDuration(100);
  c.play();
  c.tick(0);
  c.tick(10); // 10ms < 33.3ms frame
  assert.equal(c.playheadFrames, 0);
  c.tick(40); // crosses one frame boundary
  assert.equal(c.playheadFrames, 1);
});

test('pause freezes playhead; seek resets accumulator', () => {
  const c = createClock({ fps: 30 });
  c.setDuration(100);
  c.play();
  c.tick(0);
  c.tick(100);
  assert.ok(c.playheadFrames >= 2);
  c.pause();
  const held = c.playheadFrames;
  c.tick(1000);
  assert.equal(c.playheadFrames, held);
  c.play();
  c.seek(10);
  assert.equal(c.playheadFrames, 10);
  c.tick(10_000);
  assert.equal(c.playheadFrames, 10); // accumulator cleared by seek
});

test('playback clamps at duration and loops only when enabled', () => {
  const c = createClock({ fps: 30 });
  c.setDuration(3);
  c.play();
  c.tick(0);
  c.tick(10_000);
  assert.equal(c.playheadFrames, 3);
  assert.equal(c.playing, false);

  c.setLoop(true);
  c.play();
  c.tick(0);
  c.tick(10_000);
  assert.equal(c.playing, true);
  assert.ok(c.playheadFrames < 3);
});

test('export frame sampling is exact at same fps and resampled otherwise', () => {
  const c = createClock({ fps: 30 });
  assert.deepEqual(c.exportFrames(3, 30), [0, 1, 2]);
  const at60 = c.exportFrames(30, 60);
  assert.equal(at60.length, 60);
  assert.equal(at60[0], 0);
  assert.ok(at60.every((f, i) => i === 0 || f >= at60[i - 1]));
  assert.ok(at60[at60.length - 1] <= 29);
});

test('invalid clock inputs throw typed errors', () => {
  assert.throws(() => createClock({ fps: 0 }), ClockError);
  assert.throws(() => createClock({ fps: 30.5 }), ClockError);
  const c = createClock({ fps: 30 });
  assert.throws(() => c.seek(-1), ClockError);
  assert.throws(() => c.timeToFrame(Infinity), ClockError);
});
