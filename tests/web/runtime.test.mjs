/**
 * Runtime tests. These run in Node with `node --test` and no dependencies.
 * They exercise the real modules used by the app, not copies of them.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { FIXED_DT, FrameLoop, MotionValue, SPRINGS, Spring, clamp } from '../../web/runtime/motion.js';
import {
  LAYERS, OverlayCoordinator, ScrollLock, nextFocus,
} from '../../web/runtime/overlays.js';
import {
  BackGesture, DragController, GestureArbiter, VelocityTracker,
} from '../../web/runtime/gestures.js';
import { applyEnvToDocument, budgetFor, chooseQuality, detectEnv } from '../../web/runtime/env.js';
import { BudgetedCache, FrameMonitor, PerformanceGovernor, TaskScheduler } from '../../web/runtime/perf.js';
import { SCHEMA_VERSION, Scope, StateStore, migrate, serialise } from '../../web/runtime/state.js';
import { Outbox, TabChannel, stableHash } from '../../web/runtime/sync.js';
import { EditDocument, checkParity, stableStringify } from '../../web/runtime/media.js';
import { AuraClient, LocalHelp } from '../../web/runtime/aura.js';

// ------------------------------------------------------------------ motion
test('spring settles at the target and stays there', () => {
  const spring = new Spring({ ...SPRINGS.sheet, x: 0 });
  spring.setTarget(1);
  let t = 0;
  while (!spring.atRest && t < 3) {
    spring.step(FIXED_DT);
    t += FIXED_DT;
  }
  assert.ok(t < 1.5, `took too long: ${t}s`);
  assert.equal(spring.x, 1);
  assert.equal(spring.v, 0);
});

test('spring trajectory is frame-rate independent', () => {
  const run = (frameDt) => {
    const spring = new Spring({ ...SPRINGS.screen, x: 0 });
    spring.setTarget(240);
    let t = 0;
    while (t < 0.35) {
      spring.step(frameDt);
      t += frameDt;
    }
    return spring.x;
  };
  const at60 = run(1 / 60);
  const at120 = run(1 / 120);
  const at30 = run(1 / 30);
  assert.ok(Math.abs(at60 - at120) < 0.5, `60Hz ${at60} vs 120Hz ${at120}`);
  assert.ok(Math.abs(at60 - at30) < 2.5, `60Hz ${at60} vs 30Hz ${at30}`);
});

test('retargeting preserves velocity (interruptible animation)', () => {
  const spring = new Spring({ ...SPRINGS.sheet, x: 0 });
  spring.setTarget(300);
  for (let i = 0; i < 8; i += 1) spring.step(FIXED_DT);
  const vBefore = spring.v;
  assert.ok(vBefore > 0);
  spring.setTarget(-50); // user grabbed it the other way
  assert.equal(spring.v, vBefore, 'velocity must carry across a retarget');
  spring.step(FIXED_DT);
  assert.ok(spring.v < vBefore, 'the spring must decelerate toward the new target');
});

test('a long stall cannot explode the integration', () => {
  const spring = new Spring({ ...SPRINGS.snap, x: 0 });
  spring.setTarget(10_000);
  spring.step(5);
  assert.ok(Number.isFinite(spring.x));
  assert.ok(spring.x <= 10_000);
});

test('reduced motion jumps to the target without animating', () => {
  const applied = [];
  const motion = new MotionValue({ reducedMotion: true, apply: (x) => applied.push(x) });
  motion.setTarget(1);
  assert.deepEqual(applied, [1]);
  assert.equal(motion.loop.tasks.size, 0);
});

test('frame loop drops finished tasks and survives a throwing task', () => {
  const loop = new FrameLoop();
  let ticks = 0;
  loop.add(() => {
    ticks += 1;
    return true;
  });
  loop.add(() => {
    throw new Error('boom');
  });
  loop.tick(1 / 60);
  loop.tick(1 / 60);
  assert.equal(ticks, 2);
  assert.equal(loop.tasks.size, 1);
  const once = [];
  loop.add(() => {
    once.push(1);
    return false;
  });
  loop.tick(1 / 60);
  loop.tick(1 / 60);
  assert.equal(once.length, 1);
});

// ----------------------------------------------------------------- overlays
test('overlays stack deterministically by layer then open order', () => {
  const coordinator = new OverlayCoordinator();
  coordinator.open({ id: 'sheet', kind: 'sheet' });
  coordinator.open({ id: 'dialog', kind: 'dialog' });
  coordinator.open({ id: 'toast', kind: 'toast' });
  assert.deepEqual(coordinator.stack.map((s) => s.id), ['sheet', 'dialog', 'toast']);
  assert.equal(coordinator.top.id, 'toast');
  assert.ok(coordinator.zIndexFor(coordinator.stack[2]) > coordinator.zIndexFor(coordinator.stack[0]));
});

test('opening the same overlay twice does not duplicate it', () => {
  const coordinator = new OverlayCoordinator();
  coordinator.open({ id: 'auth', kind: 'screen' });
  coordinator.open({ id: 'auth', kind: 'screen' });
  assert.equal(coordinator.stack.length, 1);
  assert.equal(coordinator.errors.at(-1).reason, 'duplicate_open');
});

test('a stale close cannot dismiss the surface the user just opened', () => {
  let now = 1000;
  const coordinator = new OverlayCoordinator({ now: () => now });
  coordinator.open({ id: 'old-sheet', kind: 'sheet' });
  now += 10;
  coordinator.open({ id: 'new-dialog', kind: 'dialog' });
  const closed = coordinator.close('old-sheet');
  assert.equal(closed, null, 'stale close must be refused');
  assert.equal(coordinator.top.id, 'new-dialog');
  assert.equal(coordinator.errors.at(-1).reason, 'stale_close_refused');
  // An explicit force still works, for logout-style resets.
  assert.ok(coordinator.close('old-sheet', { force: true }));
});

test('back dismisses the top surface, then falls through to the screen', () => {
  const coordinator = new OverlayCoordinator();
  let screenBack = 0;
  coordinator.pushBackHandler(() => {
    screenBack += 1;
    return true;
  });
  coordinator.open({ id: 'sheet', kind: 'sheet' });
  assert.equal(coordinator.back(), true);
  assert.equal(coordinator.stack.length, 0);
  assert.equal(coordinator.back(), true);
  assert.equal(screenBack, 1);
});

test('non-dismissible surfaces ignore back', () => {
  const coordinator = new OverlayCoordinator();
  coordinator.open({ id: 'upload', kind: 'dialog', dismissible: false });
  assert.equal(coordinator.back(), false);
  assert.equal(coordinator.stack.length, 1);
});

test('scroll lock is balanced across nested modals', () => {
  const calls = [];
  const coordinator = new OverlayCoordinator({ onScrollLock: (locked) => calls.push(locked) });
  coordinator.open({ id: 'a', kind: 'sheet' });
  coordinator.open({ id: 'b', kind: 'dialog' });
  coordinator.close('b');
  assert.deepEqual(calls, [true], 'still locked while the sheet is open');
  coordinator.close('a');
  assert.deepEqual(calls, [true, false]);
});

test('scroll lock accounting survives an unbalanced unlock', () => {
  const calls = [];
  const lock = new ScrollLock((locked) => calls.push(locked));
  lock.lock();
  lock.unlock();
  lock.unlock();
  assert.deepEqual(calls, [true, false]);
  assert.equal(lock.count, 0);
});

test('a failing open hook rolls the stack back', () => {
  const coordinator = new OverlayCoordinator();
  assert.throws(() => coordinator.open({
    id: 'broken',
    kind: 'sheet',
    onOpen: () => {
      throw new Error('no such element');
    },
  }));
  assert.equal(coordinator.stack.length, 0);
  assert.equal(coordinator.errors.at(-1).reason, 'open_failed');
});

test('sheet snapping respects velocity and hysteresis', () => {
  const points = [0, 0.5, 1];
  assert.equal(OverlayCoordinator.snapTarget(points, 0.54, 0), 0.5);
  assert.equal(OverlayCoordinator.snapTarget(points, 0.45, 900), 0.5);
  assert.equal(OverlayCoordinator.snapTarget(points, 0.02, -900), 0);
});

test('focus trap wraps in both directions', () => {
  const nodes = ['a', 'b', 'c'];
  assert.equal(nextFocus(nodes, 'c', 1), 'a');
  assert.equal(nextFocus(nodes, 'a', -1), 'c');
  assert.equal(nextFocus(nodes, 'missing', 1), 'a');
  assert.equal(nextFocus([], 'a', 1), null);
});

test('layers are ordered base < screen < sheet < dialog < toast', () => {
  assert.ok(LAYERS.screen < LAYERS.sheet);
  assert.ok(LAYERS.sheet < LAYERS.dialog);
  assert.ok(LAYERS.dialog < LAYERS.toast);
});

// ----------------------------------------------------------------- gestures
test('velocity tracker ignores a held finger', () => {
  const tracker = new VelocityTracker({ windowMs: 100 });
  tracker.add(0, 0).add(50, 40).add(100, 80);
  assert.ok(tracker.velocity(90) > 0);
  assert.equal(tracker.velocity(400), 0, 'a finger held still has no velocity');
});

test('drag locks to one axis and never switches mid-gesture', () => {
  const drag = new DragController({ lockThreshold: 6 });
  drag.start({ x: 100, y: 100, time: 0 });
  assert.equal(drag.move({ x: 130, y: 104, time: 16 }).axis, 'x');
  assert.equal(drag.move({ x: 132, y: 200, time: 32 }).axis, 'x');
});

test('drag reports a tap for tiny movement', () => {
  const drag = new DragController();
  drag.start({ x: 10, y: 10, time: 0 });
  drag.move({ x: 12, y: 11, time: 40 });
  const end = drag.end({ time: 90 });
  assert.equal(end.wasTap, true);
  assert.equal(end.axis, null);
});

test('edge back gesture only starts at the edge and commits on a flick', () => {
  const back = new BackGesture({ edgeWidth: 24, width: 390 });
  assert.equal(back.start({ x: 200, y: 400 }), false);
  assert.equal(back.start({ x: 10, y: 400 }), true);
  back.move({ x: 120, y: 402 });
  const result = back.end({ velocity: 1200, dx: 110 });
  assert.equal(result.committed, true);
});

test('edge back gesture cancels when released early', () => {
  const back = new BackGesture({ edgeWidth: 24, width: 390 });
  back.start({ x: 4, y: 400 });
  back.move({ x: 22, y: 400 });
  const result = back.end({ velocity: 40, dx: 18 });
  assert.equal(result.committed, false);
  assert.equal(result.cancelled, true);
});

test('gesture arbiter gives priority to the higher-ranked gesture', () => {
  const arbiter = new GestureArbiter();
  assert.equal(arbiter.claim('scroll'), true);
  assert.equal(arbiter.claim('tap'), false);
  assert.equal(arbiter.claim('pinch'), true, 'pinch outranks scroll');
  assert.equal(arbiter.release('pinch'), true);
});

// ---------------------------------------------------------------------- env
test('environment detection reports unknown instead of guessing', () => {
  const env = detectEnv({ window: { innerWidth: 390, innerHeight: 844, devicePixelRatio: 2 }, navigator: {} });
  assert.equal(env.sizeClass, 'phone');
  assert.equal(env.orientation, 'portrait');
  assert.equal(env.thermalState, 'unknown');
  assert.equal(env.refreshRate, null);
  assert.equal(env.deviceMemoryGb, null);
});

test('quality steps down under thermal, battery, memory and frame drops', () => {
  const env = { ...detectEnv({ window: { innerWidth: 1400, innerHeight: 900 }, navigator: { deviceMemory: 8, hardwareConcurrency: 12 } }), dpr: 2, sizeClass: 'desktop' };
  assert.equal(chooseQuality(env, { thermal: 'nominal', memoryUsedRatio: 0.4 }).tier, 'ultra');
  assert.equal(chooseQuality(env, { thermal: 'fair' }).tier, 'high');
  assert.equal(chooseQuality(env, { thermal: 'critical' }).tier, 'minimal');
  assert.equal(chooseQuality(env, { batteryLevel: 0.08, charging: false }).tier, 'minimal');
  assert.equal(chooseQuality(env, { thermal: 'serious' }).reasons.includes('thermal:serious'), true);
});

test('reduced motion and save-data are respected', () => {
  const env = { ...detectEnv({ window: {}, navigator: {} }), reducedMotion: true, saveData: true };
  const decision = chooseQuality(env, {});
  assert.equal(decision.tier, 'minimal');
  assert.ok(decision.reasons.includes('reduced-motion'));
  assert.equal(decision.budget.blurPx, 0);
});

test('budgets shrink monotonically with tier', () => {
  const tiers = ['ultra', 'high', 'balanced', 'minimal'];
  for (let i = 1; i < tiers.length; i += 1) {
    assert.ok(budgetFor(tiers[i]).blurPx <= budgetFor(tiers[i - 1]).blurPx);
    assert.ok(budgetFor(tiers[i]).maxLayers <= budgetFor(tiers[i - 1]).maxLayers);
  }
});

test('env is applied to the document as tokens', () => {
  const root = {
    dataset: {}, style: { values: {}, setProperty(k, v) { this.values[k] = v; } },
    classList: { set: new Set(), toggle(c, on) { on ? this.set.add(c) : this.set.delete(c); } },
  };
  const env = { ...detectEnv({ window: {}, navigator: {} }), reducedMotion: true };
  applyEnvToDocument(env, chooseQuality(env, {}), { documentElement: root });
  assert.equal(root.dataset.reducedMotion, 'true');
  assert.ok(root.classList.set.has('crush-reduced-motion'));
  assert.equal(root.style.values['--crush-blur'], '0px');
});

test('clamp keeps values inside the range', () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-1, 0, 3), 0);
});

// --------------------------------------------------------------------- perf
test('frame monitor detects dropped frames against the target cadence', () => {
  const monitor = new FrameMonitor();
  for (let i = 0; i < 10; i += 1) monitor.add(16);
  monitor.add(50);
  const stats = monitor.stats(60);
  assert.ok(Math.abs(stats.droppedRatio - 1 / 11) < 0.0001);
  assert.ok(Math.abs(stats.estimatedFps - 62.5) < 0.1, 'median cadence is the honest estimate');
});

test('scheduler runs interaction work before background work', async () => {
  const scheduler = new TaskScheduler({ concurrency: 1 });
  const order = [];
  const slow = () => new Promise((resolve) => setTimeout(resolve, 5));
  const a = scheduler.enqueue(async () => { await slow(); order.push('background'); }, { priority: 'background' });
  const b = scheduler.enqueue(async () => { await slow(); order.push('visible'); }, { priority: 'visible' });
  const c = scheduler.enqueue(async () => { await slow(); order.push('interaction'); }, { priority: 'interaction' });
  await Promise.all([a, b, c]);
  assert.deepEqual(order, ['interaction', 'visible', 'background']);
});

test('scheduler isolates a failing task from the queue', async () => {
  const scheduler = new TaskScheduler();
  const bad = scheduler.enqueue(async () => { throw new Error('nope'); }, { priority: 'interaction' });
  const good = scheduler.enqueue(async () => 'ok', { priority: 'interaction' });
  await assert.rejects(bad, /nope/);
  assert.equal(await good, 'ok');
  assert.equal(scheduler.failed, 1);
  assert.equal(scheduler.completed, 1);
});

test('governor applies hysteresis before changing tier', () => {
  let now = 0;
  const governor = new PerformanceGovernor({
    env: { reducedMotion: false, saveData: false },
    now: () => now,
    sustainMs: 4000,
    recoveryMs: 15000,
  });
  const choose = () => ({ tier: 'balanced', reasons: [], budget: budgetFor('balanced') });
  assert.equal(governor.evaluate({ chooseQuality: choose }).tier, 'balanced');
  const lower = () => ({ tier: 'minimal', reasons: [], budget: budgetFor('minimal') });
  assert.equal(governor.evaluate({ chooseQuality: lower }).tier, 'balanced', 'must hold the tier');
  now += 4100;
  assert.equal(governor.evaluate({ chooseQuality: lower }).tier, 'minimal');
  // recovery needs the longer window
  now += 5000;
  assert.equal(governor.evaluate({ chooseQuality: choose }).tier, 'minimal');
  now += 11000;
  assert.equal(governor.evaluate({ chooseQuality: choose }).tier, 'balanced');
  const diag = governor.diagnostics();
  assert.equal(diag.decisions.length, 3);
});

test('budgeted cache invalidates on tier change and stays bounded', () => {
  let tier = 'high';
  const cache = new BudgetedCache({ capacity: 3, budgetKey: () => tier });
  cache.set('a', 1);
  assert.equal(cache.get('a'), 1);
  tier = 'minimal';
  assert.equal(cache.get('a'), undefined, 'a cheaper tier must not reuse expensive assets');
  cache.set('b', 2).set('c', 3).set('d', 4).set('e', 5);
  assert.ok(cache.stats().size <= 3);
});

// -------------------------------------------------------------------- state
test('v1 state migrates into the versioned envelope', () => {
  const { envelope, migrated } = migrate({
    currentUserId: 'u1',
    users: [{ id: 'u1', username: 'a' }, { id: 'u2', username: 'b' }],
    posts: [{ id: 'p1', userId: 'u1' }, { id: 'p2', userId: 'u2' }],
    stories: [], reels: [], messages: [],
  });
  assert.equal(migrated, true);
  assert.equal(envelope.version, SCHEMA_VERSION);
  assert.equal(envelope.activeAccountId, 'u1');
  assert.deepEqual(envelope.accounts.u1.posts.map((p) => p.id), ['p1']);
  assert.deepEqual(envelope.accounts.u2.posts.map((p) => p.id), ['p2']);
});

test('unrecognised blobs are quarantined, never silently dropped', () => {
  const { envelope, quarantined } = migrate({ something: 'else' });
  assert.equal(quarantined, true);
  assert.equal(envelope.quarantined.length, 1);
});

test('serialisation is deterministic', () => {
  const a = migrate({ users: [{ id: 'u1' }], currentUserId: 'u1' }).envelope;
  const b = migrate({ currentUserId: 'u1', users: [{ id: 'u1' }] }).envelope;
  assert.equal(serialise(a), serialise(b));
});

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map),
  };
}

test('stale writes are rejected instead of overwriting newer state', () => {
  const store = new StateStore({ storage: memoryStorage() });
  store.switchAccount('u1');
  const base = store.envelope.revision;
  assert.equal(store.update(({ account }) => { account.posts.push({ id: 'p1' }); }, { baseRevision: base, accountId: 'u1' }).ok, true);
  const stale = store.update(({ account }) => { account.posts.push({ id: 'p2' }); }, { baseRevision: base, accountId: 'u1' });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'stale');
  assert.equal(store.account('u1').posts.length, 1);
  assert.equal(store.rejectedWrites, 1);
});

test('accounts are isolated, including drafts', () => {
  const store = new StateStore({ storage: memoryStorage() });
  store.switchAccount('u1');
  store.update(({ account }) => { account.posts.push({ id: 'u1-post' }); }, { accountId: 'u1' });
  store.saveDraft('caption', { text: 'for u1' });
  store.switchAccount('u2');
  store.update(({ account }) => { account.posts.push({ id: 'u2-post' }); }, { accountId: 'u2' });
  assert.equal(store.draft('caption'), null, "u2 must not see u1's draft");
  assert.deepEqual(store.account('u2').posts.map((p) => p.id), ['u2-post']);
  store.switchAccount('u1');
  assert.equal(store.draft('caption').payload.text, 'for u1');
});

test('drafts survive a reload and can be discarded', () => {
  const storage = memoryStorage();
  const first = new StateStore({ storage });
  first.switchAccount('u1');
  first.saveDraft('create', { file: 'a.jpg', caption: 'sunset' });

  const second = new StateStore({ storage });
  assert.equal(second.draft('create').payload.caption, 'sunset');
  assert.equal(second.discardDraft('create'), true);
  assert.equal(second.draft('create'), null);
});

test('forgetting an account removes its drafts and active pointer', () => {
  const store = new StateStore({ storage: memoryStorage() });
  store.switchAccount('u1');
  store.saveDraft('d', { a: 1 });
  store.forgetAccount('u1');
  assert.equal(store.activeAccountId, null);
  assert.equal(store.account('u1'), null);
  assert.equal(store.listDrafts().length, 0);
});

test('a cancelled scope drops late results', async () => {
  const scope = new Scope('camera');
  const pending = scope.run(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return 'photo';
  });
  scope.cancel();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'cancelled_during_work');
});

// --------------------------------------------------------------------- sync
test('duplicate taps collapse into one operation', async () => {
  const outbox = new Outbox({ transport: async () => ({ ok: true }), storage: memoryStorage() });
  const a = outbox.enqueue({ kind: 'post', payload: { caption: 'hi' }, accountId: 'u1' });
  const b = outbox.enqueue({ kind: 'post', payload: { caption: 'hi' }, accountId: 'u1' });
  assert.equal(a.id, b.id);
  const report = await outbox.flush({ accountId: 'u1' });
  assert.equal(report.attempted, 1);
  assert.equal(report.succeeded, 1);
  assert.equal(outbox.stats().byState.done, 1);
});

test('failures retry with jittered backoff and then give up', async () => {
  let now = 0;
  const outbox = new Outbox({
    transport: async () => { throw new Error('network'); },
    storage: memoryStorage(),
    now: () => now,
    maxAttempts: 2,
    random: () => 1,
  });
  const op = outbox.enqueue({ kind: 'message', payload: { text: 'hey' }, accountId: 'u1' });
  await outbox.flush({ accountId: 'u1' });
  assert.equal(op.attempts, 1);
  assert.ok(op.nextAttemptAt > now, 'a retry must be scheduled in the future');
  now = op.nextAttemptAt;
  const second = await outbox.flush({ accountId: 'u1' });
  assert.equal(second.dropped, 1);
  assert.equal(outbox.blockers()[0].kind, 'message');
});

test('permanent failures are not retried', async () => {
  const outbox = new Outbox({
    transport: async () => ({ ok: false, permanent: true, error: 'invalid_media' }),
    storage: memoryStorage(),
  });
  outbox.enqueue({ kind: 'post', payload: {}, accountId: 'u1' });
  const report = await outbox.flush({ accountId: 'u1' });
  assert.equal(report.dropped, 1);
});

test('signing out drops that account queue only', async () => {
  const outbox = new Outbox({ transport: async () => ({ ok: true }), storage: memoryStorage() });
  outbox.enqueue({ kind: 'post', payload: { a: 1 }, accountId: 'u1' });
  outbox.enqueue({ kind: 'post', payload: { b: 2 }, accountId: 'u2' });
  assert.equal(outbox.dropAccount('u1'), 1);
  assert.equal(outbox.pending('u2').length > 0, true);
});

test('the outbox restores across a reload', () => {
  const storage = memoryStorage();
  const first = new Outbox({ transport: async () => ({ ok: true }), storage });
  first.enqueue({ kind: 'like', payload: { post: 'p1' }, accountId: 'u1' });
  const second = new Outbox({ transport: async () => ({ ok: true }), storage });
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].kind, 'like');
});

test('cross-tab channel works without BroadcastChannel and reports it', () => {
  const channel = new TabChannel({ channel: null });
  assert.equal(channel.available, false);
  assert.equal(channel.broadcast('sync'), false);
  channel.close();
});

test('idempotency hashing is stable', () => {
  assert.equal(stableHash('{"a":1}'), stableHash('{"a":1}'));
  assert.notEqual(stableHash('{"a":1}'), stableHash('{"a":2}'));
});

// -------------------------------------------------------------------- media
test('edit document produces a deterministic plan', () => {
  const build = () => {
    const doc = new EditDocument({ id: 'd1' });
    doc.addLayer({ kind: 'image', source: 'a.jpg' });
    doc.addLayer({ kind: 'text', source: 'hello' });
    doc.addTrack({ kind: 'video' });
    doc.addClip('track_1', { duration: 3, start: 0 });
    return doc;
  };
  assert.equal(build().planHash(), build().planHash());
  assert.equal(stableStringify(build().plan()), stableStringify(build().plan()));
});

test('preview and export plans agree, so exports match the preview', () => {
  const doc = new EditDocument();
  doc.addLayer({ kind: 'image', source: 'a.jpg', effects: [{ type: 'blur', amount: 2 }] });
  const parity = checkParity(doc);
  assert.equal(parity.ok, true);
  assert.deepEqual(parity.differences, []);
});

test('split keeps source mapping correct', () => {
  const doc = new EditDocument();
  doc.addTrack({ kind: 'video' });
  doc.addClip('track_1', { duration: 10, start: 0, speed: 1 });
  const { left, right } = doc.splitClip('track_1', 'clip_1', 4);
  assert.equal(left.duration, 4);
  assert.equal(right.start, 4);
  assert.equal(right.duration, 6);
  assert.equal(right.sourceIn, 4);
  assert.equal(doc.duration, 10);
});

test('split is rejected outside the clip bounds', () => {
  const doc = new EditDocument();
  doc.addTrack({ kind: 'video' });
  doc.addClip('track_1', { duration: 5, start: 0 });
  assert.equal(doc.splitClip('track_1', 'clip_1', 0), null);
  assert.equal(doc.splitClip('track_1', 'clip_1', 5), null);
});

test('undo and redo restore layer state', () => {
  const doc = new EditDocument();
  doc.addLayer({ kind: 'image' });
  doc.updateLayer('layer_1', { opacity: 0.5 });
  assert.equal(doc.layers[0].opacity, 0.5);
  assert.equal(doc.undo(), true);
  assert.equal(doc.layers[0].opacity, 1);
  assert.equal(doc.redo(), true);
  assert.equal(doc.layers[0].opacity, 0.5);
});

test('locked layers ignore edits', () => {
  const doc = new EditDocument();
  doc.addLayer({ kind: 'image', locked: true });
  assert.equal(doc.updateLayer('layer_1', { opacity: 0.1 }), null);
  assert.equal(doc.layers[0].opacity, 1);
});

test('hidden layers never reach the render plan', () => {
  const doc = new EditDocument();
  doc.addLayer({ kind: 'image' });
  doc.addLayer({ kind: 'text', visible: false });
  const plan = doc.plan();
  assert.equal(plan.layers.length, 1);
});

// --------------------------------------------------------------------- aura
test('the client refuses to invent approvals', async () => {
  const client = new AuraClient({ baseUrl: 'http://x', fetchImpl: async () => ({ ok: true, text: async () => '{}' }) });
  await assert.rejects(
    () => client.chat({ text: 'post this', approvals: [{ capabilityId: 'post.publish', channel: 'model' }] }),
    /must come from the user/,
  );
});

test('the client reports offline instead of fabricating', async () => {
  const client = new AuraClient({ baseUrl: 'http://x', fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  const health = await client.connect();
  assert.equal(health.ok, false);
  assert.equal(health.status, 'offline');
  assert.equal(client.gates.production_qualified, false);
});

test('a route prediction never authorises execution', async () => {
  const client = new AuraClient({
    baseUrl: 'http://x',
    fetchImpl: async () => ({
      ok: true,
      text: async () => JSON.stringify({
        route: { tier: 'accept', capability: { label: 'post.publish', confidence: 0.99 }, capability_available: true, abstain: false },
      }),
    }),
  });
  const route = await client.route('post my photo');
  assert.equal(route.tier, 'accept');
  assert.equal(route.authorizesExecution, false);
});

test('gates come from the server and are never raised locally', async () => {
  const client = new AuraClient({
    baseUrl: 'http://x',
    fetchImpl: async () => ({
      ok: true,
      text: async () => JSON.stringify({ gates: { production_qualified: false, execution_authorized: false, auto_promote: false } }),
    }),
  });
  const health = await client.connect();
  assert.deepEqual(health.gates, { production_qualified: false, execution_authorized: false, auto_promote: false });
});

test('a 403 is explained without claiming anything ran', async () => {
  const client = new AuraClient({
    baseUrl: 'http://x',
    fetchImpl: async () => ({ ok: false, status: 403, text: async () => JSON.stringify({ error: 'untrusted_approval_channel' }) }),
  });
  await assert.rejects(
    () => client.chat({ text: 'post', approvals: [{ capabilityId: 'post.publish', actionDigest: 'x', channel: 'user_ui_explicit' }] }),
    (error) => {
      assert.match(client.explain(error), /approvals must come from you/);
      return true;
    },
  );
});

test('local help only describes screens it knows and abstains otherwise', () => {
  const help = new LocalHelp({ reels: { label: 'Reels', description: 'short vertical videos', keywords: ['video'] } });
  assert.equal(help.answer('how do i open reels').ok, true);
  const unknown = help.answer('book a flight');
  assert.equal(unknown.ok, false);
  assert.equal(unknown.abstained, true);
});
