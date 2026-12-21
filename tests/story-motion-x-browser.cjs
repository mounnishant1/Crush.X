'use strict';
/* Story Motion X — production browser verification.
 *
 * Drives the real Story viewer in Chromium: interactive cube preview,
 * commit/cancel/reversal/multi-touch/boundary/rapid swipes, instant taps,
 * shared-element opening, swipe-down dismissal, settings persistence,
 * reduced-motion override, cleanup, and measured frame times.
 *
 * Requires the static server on 127.0.0.1:8000 (tools/run-browser-suites.cjs
 * or `python3 -m http.server 8000`) and the shared Chromium recipe:
 *   PLAYWRIGHT_MODULE, CHROMIUM_EXECUTABLE, LD_LIBRARY_PATH=/tmp/al2023/lib
 * Writes evidence/story-motion-x/{browser-assertions.json,frame-times.json,
 * screenshots}.
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'evidence', 'story-motion-x');
fs.mkdirSync(path.join(OUT, 'screenshots'), { recursive: true });

const results = [];
function ok(message, detail) {
  results.push({ message, detail: detail === undefined ? null : detail });
  console.log('PASS ' + (results.length) + ' — ' + message +
    (detail !== undefined && detail !== null ? ' :: ' + JSON.stringify(detail) : ''));
}

(async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}),
    headless: true,
    args: ['--no-sandbox']
  });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.__smxVibrate = 0;
      try {
        Object.defineProperty(navigator, 'vibrate', { value: () => { window.__smxVibrate += 1; return true; }, configurable: true });
      } catch (_) { /* noop */ }
    });
    await page.goto('http://127.0.0.1:8000', { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      document.getElementById('authOverlay').style.display = 'none';
      saveState(clone(defaultState));
      navigate('home');
    });

    // 1) Engine loaded and connected to the production viewer.
    const engineInfo = await page.evaluate(() => ({
      version: window.StoryMotionX && window.StoryMotionX.version,
      styles: window.StoryMotionX ? window.StoryMotionX.STYLE_IDS.length : 0,
      defaultStyle: window.StoryMotionX && window.StoryMotionX.DEFAULT_SETTINGS.style
    }));
    assert.equal(engineInfo.styles, 13);
    assert.equal(engineInfo.defaultStyle, 'cube');
    assert.equal(typeof engineInfo.version, 'string');
    ok('Story Motion X engine loaded in the production page', engineInfo);

    // 2) Shared-element opening from the avatar button.
    await page.locator('[data-open-story]').first().focus();
    const openingSeen = await page.evaluate(() => new Promise((resolve) => {
      openSampleStory('story_1');
      // The clone exists for the duration of the opening transition.
      let seen = false;
      const probe = setInterval(() => {
        if (document.querySelector('.smx-open-clone')) seen = true;
      }, 16);
      setTimeout(() => { clearInterval(probe); resolve(seen); }, 120);
    }));
    assert.equal(openingSeen, true, 'shared-element clone visible during open');
    await page.waitForFunction(() => !document.querySelector('.smx-open-clone'));
    ok('Opening animates avatar → fullscreen via shared-element clone');
    await page.screenshot({ path: path.join(OUT, 'screenshots', '01-story-open.png') });

    // 3) Interactive cube: mid-gesture both surfaces visible with live rotation.
    const midGesture = await page.evaluate(() => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, id, x, y, extra) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: id, pointerType: 'touch', clientX: x, clientY: y, ...extra
      }));
      const rect = stage.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const startX = rect.left + rect.width * 0.8;
      send('pointerdown', 91, startX, y);
      const samples = [];
      for (let i = 1; i <= 5; i++) {
        const x = startX - i * 30;
        send('pointermove', 91, x, y);
        const to = document.querySelector('.smx-stage .smx-to');
        const from = document.querySelector('.smx-stage .smx-from');
        samples.push({
          x,
          hasStage: !!document.querySelector('.smx-stage'),
          toTransform: to ? getComputedStyle(to).transform : null,
          fromTransform: from ? getComputedStyle(from).transform : null
        });
      }
      // Release below threshold so the preview springs back (no commit) and
      // the gesture session ends before the next step.
      send('pointerup', 91, startX - 40, y);
      return { samples, indexBefore: storyViewerIndex };
    });
    assert.equal(midGesture.indexBefore, 0);
    await page.waitForFunction(() => !document.querySelector('.smx-stage'), null, { timeout: 3000 });
    for (const s of midGesture.samples) {
      assert.equal(s.hasStage, true, 'overlay lives during the whole drag');
      assert.ok(s.toTransform && s.toTransform !== 'none', `incoming surface rotating: ${s.toTransform}`);
      assert.ok(s.fromTransform && s.fromTransform !== 'none', `outgoing surface rotating: ${s.fromTransform}`);
    }
    ok('Finger-following cube keeps outgoing + incoming surfaces live', {
      finalTo: midGesture.samples[4].toTransform,
      finalFrom: midGesture.samples[4].fromTransform
    });

    // screenshot mid-drag (re-run a held drag for the capture)
    await page.evaluate(() => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, id, x, y) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: id, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      send('pointerdown', 92, rect.left + rect.width * 0.85, rect.top + rect.height / 2);
      const axisAfterDown = storyMotionController && storyMotionController.sessionAxis;
      send('pointermove', 92, rect.left + rect.width * 0.85 - 12, rect.top + rect.height / 2);
      const axisAfterFirst = storyMotionController && storyMotionController.sessionAxis;
      for (let i = 2; i <= 4; i++) send('pointermove', 92, rect.left + rect.width * 0.85 - i * 12, rect.top + rect.height / 2);
      window.__smxAxis = { axisAfterDown, axisAfterFirst };
      window.__smxHeld = { pointerId: 92, x: rect.left + rect.width * 0.85 - 48, y: rect.top + rect.height / 2 };
      window.__smxHeld.hadPreview = !!document.querySelector('.smx-stage');
      window.__smxHeld.diag = {
        owner: storyViewerPointerId, multi: storyViewerMultiPointer,
        ctrl: !!storyMotionController,
        axis: storyMotionController && storyMotionController.sessionAxis,
        preview: storyMotionController && storyMotionController.previewing,
        settling: storyMotionController && storyMotionController.settling,
        reduced: storyMotionController ? StoryMotionX.resolveReduced(StoryMotionX.getSettings(getState().currentUserId || 'me'), window) : null,
        style: StoryMotionX.getSettings(getState().currentUserId || 'me').style,
        stageConnected: (() => { const s = document.querySelector('[data-sv-stage]'); return s ? s.isConnected : null; })(),
        axes: window.__smxAxis
      };
    });
    await page.screenshot({ path: path.join(OUT, 'screenshots', '02-cube-mid-drag.png') });
    const partial = await page.evaluate(() => {
      const stage = document.querySelector('[data-sv-stage]');
      stage.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: 92, pointerType: 'touch', clientX: window.__smxHeld.x, clientY: window.__smxHeld.y
      }));
      return { index: storyViewerIndex, hadStage: !!document.querySelector('.smx-stage'), hadPreview: window.__smxHeld.hadPreview, diag: window.__smxHeld.diag };
    });
    assert.equal(partial.hadPreview, true, 'preview layer exists mid-drag before release: ' + JSON.stringify(partial));
    ok('Partial drag keeps state unchanged until release', partial);

    // 4) Partial swipe below threshold springs back — no commit.
    await page.waitForFunction(() => !document.querySelector('.smx-stage'), null, { timeout: 3000 });
    const afterPartial = await page.evaluate(() => ({ index: storyViewerIndex, stage: !!document.querySelector('.smx-stage') }));
    assert.deepEqual(afterPartial, { index: 0, stage: false });
    ok('Partial swipe cancels with spring-back and zero state change', afterPartial);

    // 5) Committed swipe: sync index change, settle, cleanup. Measure frame times.
    const commit = await page.evaluate(() => new Promise((resolve) => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, x, y) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: 93, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const start = rect.left + rect.width * 0.85;
      const frames = [];
      let sampling = true;
      const sample = (t) => { frames.push(t); if (sampling) requestAnimationFrame(sample); };
      requestAnimationFrame(sample);
      send('pointerdown', start, y);
      for (let i = 1; i <= 6; i++) send('pointermove', start - i * 36, y);
      send('pointerup', start - 216, y);
      const indexSync = storyViewerIndex; // must be committed atomically with pointerup
      const hadStage = !!document.querySelector('.smx-stage');
      setTimeout(() => {
        sampling = false;
        const intervals = [];
        for (let i = 1; i < frames.length; i++) intervals.push(frames[i] - frames[i - 1]);
        intervals.sort((a, b) => a - b);
        const pct = (p) => intervals.length ? intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * p))] : null;
        resolve({
          indexSync, hadStage,
          stageGone: !document.querySelector('.smx-stage'),
          frames: intervals.length,
          p50: pct(0.5), p95: pct(0.95), max: pct(1)
        });
      }, 900);
    }));
    assert.equal(commit.indexSync, 1, 'index commits synchronously with pointerup');
    assert.equal(commit.hadStage, true, 'transition overlay active after commit');
    assert.equal(commit.stageGone, true, 'overlay cleaned after settle');
    assert.ok(commit.frames > 10, `frame sampler captured samples: ${commit.frames}`);
    ok('Committed swipe = one transition, sync state, full cleanup', commit);

    // 6) Frame-time evidence (headless Chromium, software rendering).
    fs.writeFileSync(path.join(OUT, 'frame-times.json'), JSON.stringify({
      note: 'Measured in headless Chromium (software rendering) on the sandbox host — not a device measurement. CPU-only environment; no GPU claim implied.',
      committedSwipeSettle: { frames: commit.frames, p50Ms: commit.p50, p95Ms: commit.p95, maxMs: commit.max },
      capturedAt: new Date().toISOString()
    }, null, 2));
    ok('Frame times measured and recorded (evidence/story-motion-x/frame-times.json)',
      { p50: commit.p50, p95: commit.p95, max: commit.max });

    // 7) Rapid consecutive swipes: two commits, one overlay at a time, clean end.
    // Fresh viewer on the first story so both forward commits stay in range
    // (a forward swipe past the last story closes the viewer by design).
    await page.evaluate(() => { closeStoryViewer(); openSampleStory('story_1'); });
    await page.waitForFunction(() => !document.querySelector('.smx-open-clone'), null, { timeout: 3000 });
    const rapid = await page.evaluate(async () => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, id, x, y) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: id, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const start = rect.left + rect.width * 0.85;
      const before = storyViewerIndex;
      send('pointerdown', 101, start, y);
      for (let i = 1; i <= 5; i++) send('pointermove', 101, start - i * 40, y);
      send('pointerup', 101, start - 200, y);
      const mid = storyViewerIndex;
      const releaseCalls = [];
      const origRelease = window.storyMotionRelease;
      window.storyMotionRelease = function () { releaseCalls.push(Array.from(arguments)); return origRelease.apply(this, arguments); };
      // Second swipe while the first transition is still settling. The commit
      // repainted the shell, so target the LIVE stage (as a real pointer would).
      const stage2 = document.querySelector('[data-sv-stage]');
      const send2 = (kind, x, y2) => stage2.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: 102, pointerType: 'touch', clientX: x, clientY: y2
      }));
      send2('pointerdown', start, y);
      const stagesDuringSecond = document.querySelectorAll('.smx-stage').length;
      for (let i = 1; i <= 5; i++) send2('pointermove', start - i * 40, y);
      send2('pointerup', start - 200, y);
      const after = storyViewerIndex;
      window.storyMotionRelease = origRelease;
      await new Promise((r) => setTimeout(r, 900));
      return { before, mid, after, stagesDuringSecond, leftover: document.querySelectorAll('.smx-stage').length,
        releaseCalls: releaseCalls.map(c => ({ id: c[0], blocked: c[3], dx: c[4] })),
        ownerAfter: storyViewerPointerId, axis: storyMotionController && storyMotionController.sessionAxis,
        preview: storyMotionController && storyMotionController.previewing };
    });
    assert.equal(rapid.before, 0, JSON.stringify(rapid));
    assert.equal(rapid.mid, 1, 'first swipe commits once: ' + JSON.stringify(rapid));
    assert.equal(rapid.after, 2, 'second swipe commits once more: ' + JSON.stringify(rapid));
    assert.ok(rapid.stagesDuringSecond <= 1, `never two engines: ${rapid.stagesDuringSecond}`);
    assert.equal(rapid.leftover, 0, 'no leftover overlays');
    ok('Rapid consecutive swipes: one transition each, single overlay', rapid);

    // 8) Mid-gesture direction reversal retargets without duplicates.
    const reversal = await page.evaluate(() => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, x, y) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: 103, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const cx = rect.left + rect.width / 2;
      const before = storyViewerIndex;
      send('pointerdown', cx + 10, y);
      send('pointermove', cx - 120, y); // forward intent
      send('pointermove', cx + 140, y); // reversed past origin
      const stages = document.querySelectorAll('.smx-stage').length;
      send('pointerup', cx + 140, y);
      return { before, stages, after: storyViewerIndex };
    });
    assert.equal(reversal.stages, 1, 'single overlay across reversal');
    assert.equal(reversal.after, reversal.before - 1,
      'release commits the REVERSED direction (previous story): ' + JSON.stringify(reversal));
    await page.waitForFunction(() => !document.querySelector('.smx-stage'), null, { timeout: 3000 });
    ok('Mid-gesture reversal retargets the incoming surface', reversal);

    // 9) Left/right tap navigation stays instant (no overlay at all).
    const tap = await page.evaluate(() => {
      const stage = document.querySelector('[data-sv-stage]');
      const rect = stage.getBoundingClientRect();
      const before = storyViewerIndex;
      stage.dispatchEvent(new MouseEvent('click', {
        bubbles: true, clientX: rect.left + rect.width * 0.9, clientY: rect.top + rect.height / 2
      }));
      const afterRight = storyViewerIndex;
      const overlayAfterRight = document.querySelectorAll('.smx-stage').length;
      // The commit repainted the shell — target the live stage for the left tap.
      const stage2 = document.querySelector('[data-sv-stage]');
      stage2.dispatchEvent(new MouseEvent('click', {
        bubbles: true, clientX: rect.left + rect.width * 0.1, clientY: rect.top + rect.height / 2
      }));
      return { before, afterRight, overlayAfterRight, afterLeft: storyViewerIndex };
    });
    assert.equal(tap.afterRight, tap.before + 1, 'right tap advances');
    assert.equal(tap.overlayAfterRight, 0, 'tap creates no transition overlay');
    assert.equal(tap.afterLeft, tap.before, 'left tap returns instantly');
    ok('Tap navigation remains instant with zero overlay churn', tap);

    // 10) Multi-touch: second finger cancels, no commit.
    const multitouch = await page.evaluate(() => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, id, x, y, isPrimary = true) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary,
        pointerId: id, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const start = rect.left + rect.width * 0.85;
      const before = storyViewerIndex;
      send('pointerdown', 111, start, y);
      for (let i = 1; i <= 4; i++) send('pointermove', 111, start - i * 40, y);
      send('pointerdown', 112, start - 10, y + 6, false);
      send('pointermove', 112, start - 60, y + 8, false);
      send('pointerup', 112, start - 60, y + 8, false);
      send('pointerup', 111, start - 160, y);
      return { before, after: storyViewerIndex, multi: storyViewerMultiPointer };
    });
    assert.equal(multitouch.after, multitouch.before, 'second finger prevents the commit');
    await page.waitForFunction(() => !document.querySelector('.smx-stage'), null, { timeout: 3000 });
    ok('Multi-touch cancels the owned gesture without navigation', multitouch);

    // 11) Boundary resistance at the first story (rightward drag never commits).
    await page.evaluate(() => { closeStoryViewer(); openSampleStory('story_1'); });
    await page.waitForFunction(() => !document.querySelector('.smx-open-clone'), null, { timeout: 3000 });
    const boundary = await page.evaluate(() => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, x, y) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: 121, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const start = rect.left + rect.width * 0.15;
      send('pointerdown', start, y);
      for (let i = 1; i <= 5; i++) send('pointermove', start + i * 40, y);
      send('pointerup', start + 200, y);
      return { index: storyViewerIndex, hadOverlay: !!document.querySelector('.smx-stage') };
    });
    assert.equal(boundary.index, 0, 'boundary refuses previous-story commit');
    await page.waitForFunction(() => !document.querySelector('.smx-stage'), null, { timeout: 3000 });
    ok('Boundary resistance blocks out-of-range navigation', boundary);

    // 12) Vertical drag does not close (upward) — existing semantics preserved.
    const verticalUp = await page.evaluate(() => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, x, y) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: 131, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      send('pointerdown', x, rect.top + rect.height * 0.7);
      send('pointermove', x, rect.top + rect.height * 0.3);
      send('pointerup', x, rect.top + rect.height * 0.3);
      return { open: !!document.querySelector('dialog.story-viewer'), index: storyViewerIndex };
    });
    assert.equal(verticalUp.open, true, 'upward drag keeps the viewer open');
    ok('Vertical gestures preserve existing suppression semantics', verticalUp);

    // 13) Swipe-down dismissal commits and closes with spring settle.
    const dismissed = await page.evaluate(async () => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, x, y) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: 141, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      send('pointerdown', x, rect.top + rect.height * 0.3);
      for (let i = 1; i <= 5; i++) send('pointermove', x, rect.top + rect.height * 0.3 + i * 34);
      send('pointerup', x, rect.top + rect.height * 0.3 + 180);
      await new Promise((r) => setTimeout(r, 700));
      return { open: !!document.querySelector('dialog.story-viewer') };
    });
    assert.equal(dismissed.open, false, 'completed swipe-down closes the viewer');
    const cleanup = await page.evaluate(() => ({
      stages: document.querySelectorAll('.smx-stage').length,
      clones: document.querySelectorAll('.smx-open-clone').length,
      dims: document.querySelectorAll('.smx-open-dim').length,
      sheets: document.querySelectorAll('.smx-sheet').length
    }));
    assert.deepEqual(cleanup, { stages: 0, clones: 0, dims: 0, sheets: 0 });
    ok('Swipe-down dismissal closes and every overlay node is cleaned up', cleanup);

    // 14) Settings sheet: style list, persistence, live preview, Escape close.
    await page.evaluate(() => openSampleStory('story_1'));
    await page.locator('dialog.story-viewer [data-sv="motion"]').click();
    await page.locator('.smx-sheet').waitFor();
    const optionCount = await page.locator('.smx-sheet .smx-opt').count();
    assert.equal(optionCount, 13, 'thirteen style options');
    await page.screenshot({ path: path.join(OUT, 'screenshots', '03-settings-sheet.png') });
    await page.locator('.smx-sheet .smx-opt', { hasText: '3D Orbit' }).locator('input').check();
    const saved = await page.evaluate(() => {
      const key = 'crushx:story-motion-x:' + (getState().currentUserId || 'me');
      return JSON.parse(localStorage.getItem(key) || 'null');
    });
    assert.equal(saved && saved.style, 'orbit', 'account-scoped settings persisted');
    // live preview animates
    const previewMoved = await page.evaluate(() => new Promise((resolve) => {
      const pick = () => document.querySelector('.smx-sheet .smx-opt.is-on .smx-preview i') ||
        document.querySelector('.smx-sheet .smx-preview i');
      const layer = pick();
      if (!layer) return resolve(false);
      const a = getComputedStyle(layer).transform;
      setTimeout(() => {
        const again = pick();
        const b = again ? getComputedStyle(again).transform : null;
        resolve(!!b && a !== b);
      }, 260);
    }));
    assert.equal(previewMoved, true, 'live preview animates for the selected style');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.smx-sheet'));
    ok('Settings sheet: 13 styles, persistence, live preview, Escape close', { optionCount, saved });

    // 15) Selected style drives the next swipe (orbit transform).
    const orbitSwipe = await page.evaluate(() => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, x, y) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: 151, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const start = rect.left + rect.width * 0.85;
      send('pointerdown', start, y);
      for (let i = 1; i <= 5; i++) send('pointermove', start - i * 40, y);
      const to = document.querySelector('.smx-stage .smx-to');
      const transform = to ? getComputedStyle(to).transform : null;
      send('pointerup', start - 200, y);
      return { transform, indexSync: storyViewerIndex };
    });
    assert.equal(orbitSwipe.indexSync, 1, 'commit still synchronous under a custom style');
    assert.ok(orbitSwipe.transform && orbitSwipe.transform !== 'none', 'orbit transform applied');
    await page.waitForFunction(() => !document.querySelector('.smx-stage'), null, { timeout: 3000 });
    ok('Selected transition style is applied to production swipes', orbitSwipe);

    // 16) Haptics fire on commit (stubbed navigator.vibrate).
    const vib = await page.evaluate(() => window.__smxVibrate);
    assert.ok(vib >= 1, `vibrate invoked on commit: ${vib}`);
    ok('Subtle haptic pulse fires on committed transitions', { vibrateCount: vib });

    // 17) Reduced motion (application override): classic, no overlay, still navigates.
    await page.evaluate(() => {
      closeStoryViewer();
      const key = 'crushx:story-motion-x:' + (getState().currentUserId || 'me');
      const s = JSON.parse(localStorage.getItem(key) || '{}');
      s.reducedMotion = 'on';
      s.style = 'cube';
      localStorage.setItem(key, JSON.stringify(s));
      openSampleStory('story_1');
    });
    const reduced = await page.evaluate(() => {
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, x, y) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: 161, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const start = rect.left + rect.width * 0.85;
      send('pointerdown', start, y);
      for (let i = 1; i <= 5; i++) send('pointermove', start - i * 40, y);
      const overlayDuringDrag = document.querySelectorAll('.smx-stage').length;
      send('pointerup', start - 200, y);
      return { overlayDuringDrag, indexSync: storyViewerIndex };
    });
    assert.equal(reduced.overlayDuringDrag, 0, 'no decorative overlay under reduced motion');
    assert.equal(reduced.indexSync, 1, 'navigation still works');
    ok('Reduced-motion override suppresses decorative animation only', reduced);

    // 18) Android Back / Escape closes; engine gone with it.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog.story-viewer'));
    const afterClose = await page.evaluate(() => ({
      controller: storyMotionController === null,
      stages: document.querySelectorAll('.smx-stage').length
    }));
    assert.equal(afterClose.controller, true, 'controller destroyed with the viewer');
    assert.equal(afterClose.stages, 0);
    ok('Escape/Back close destroys the controller with the viewer', afterClose);

    // 19) rAF leak check: no continuous animation once everything is closed.
    const leak = await page.evaluate(() => new Promise((resolve) => {
      let count = 0;
      const orig = window.requestAnimationFrame;
      window.requestAnimationFrame = (fn) => { count += 1; return orig(fn); };
      setTimeout(() => {
        window.requestAnimationFrame = orig;
        resolve(count);
      }, 600);
    }));
    assert.ok(leak <= 4, `rAF traffic near zero after cleanup: ${leak}`);
    ok('No background animation loops survive cleanup', { rafCallsIn600ms: leak });

    // 20) Failed media never strands the viewer (broken image story).
    const failedMedia = await page.evaluate(async () => {
      const s = getState();
      const originals = {};
      for (const st of s.stories) {
        if (st.id === 'story_1') continue;
        originals[st.id] = st.image;
        // https keeps the story in the viewer's media filter while the closed
        // port guarantees an instant connection error (readiness failure path).
        st.image = 'https://127.0.0.1:9/__missing__.jpg';
      }
      saveState(s);
      openSampleStory('story_1');
      const opened = {
        dialog: !!document.querySelector('dialog.story-viewer'),
        index: storyViewerIndex,
        ctrl: !!storyMotionController,
        reduced: storyMotionController ? StoryMotionX.resolveReduced(StoryMotionX.getSettings(getState().currentUserId || 'me'), window) : null
      };
      const relLog = [];
      const ctrl = storyMotionController;
      const origG = ctrl.releaseGesture;
      ctrl.releaseGesture = function (ev) {
        const r = origG.call(ctrl, ev);
        relLog.push({ ev: { id: ev && ev.pointerId, x: ev && ev.clientX, blocked: !!(ev && ev.blocked) }, r, dbg: ctrl.sessionDebug });
        return r;
      };
      const dlg = document.querySelector('dialog.story-viewer');
      window.__closeStack = null;
      dlg.addEventListener('close', () => { window.__closeStack = new Error('dialog close').stack; });
      const stage = document.querySelector('[data-sv-stage]');
      const send = (kind, x, y) => stage.dispatchEvent(new PointerEvent(kind, {
        bubbles: true, cancelable: true, button: 0, isPrimary: true,
        pointerId: 171, pointerType: 'touch', clientX: x, clientY: y
      }));
      const rect = stage.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const start = rect.left + rect.width * 0.85;
      send('pointerdown', start, y);
      for (let i = 1; i <= 5; i++) send('pointermove', start - i * 40, y);
      send('pointerup', start - 200, y);
      const committedSync = storyViewerIndex;
      // Broken media takes the async readiness path (error → resolve) — the
      // viewer must still commit within the bounded readiness window.
      const t0 = Date.now();
      while (storyViewerIndex !== 1 && Date.now() - t0 < 1800) {
        await new Promise((r) => setTimeout(r, 50));
      }
      const committedAt = storyViewerIndex;
      await new Promise((r) => setTimeout(r, 400));
      const stillOpen = !!document.querySelector('dialog.story-viewer');
      const settled = await new Promise((resolve) => {
        const t0 = Date.now();
        const probe = setInterval(() => {
          if (!document.querySelector('.smx-stage') || Date.now() - t0 > 3000) {
            clearInterval(probe);
            resolve(!document.querySelector('.smx-stage'));
          }
        }, 50);
      });
      // restore
      closeStoryViewer();
      const s2 = getState();
      for (const st of s2.stories) if (Object.hasOwn(originals, st.id)) st.image = originals[st.id];
      saveState(s2);
      ctrl.releaseGesture = origG;
      return { opened, relLog, closeStack: window.__closeStack, committedSync, committedAt, stillOpen, settled };
    });
    assert.equal(failedMedia.committedAt, 1, 'commit proceeds despite broken media: ' + JSON.stringify(failedMedia));
    assert.equal(failedMedia.stillOpen, true, 'viewer stays usable');
    assert.equal(failedMedia.settled, true, 'transition settles, no frozen overlay');
    ok('Loading failure + retry semantics: no strand, no frozen overlay', failedMedia);

    assert.deepEqual(errors, [], `no page errors: ${errors.join(' | ')}`);
    ok('Zero uncaught browser errors across the whole run');

    fs.writeFileSync(path.join(OUT, 'browser-assertions.json'), JSON.stringify({
      engine: engineInfo,
      frameTimes: { p50: commit.p50, p95: commit.p95, max: commit.max, frames: commit.frames },
      assertions: results,
      pageErrors: errors,
      capturedAt: new Date().toISOString(),
      environment: 'headless Chromium (software rendering), sandbox host — not a physical device'
    }, null, 2));
    console.log('STORY MOTION X BROWSER PASS: ' + results.length + ' assertions');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
