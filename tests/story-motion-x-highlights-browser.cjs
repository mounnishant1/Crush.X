'use strict';
/* Story Motion X — Highlights viewer browser verification.
 *
 * Spawns the production highlights demo server, then verifies the shared
 * engine inside the Highlight player: cube swipe transitions, instant
 * button navigation, long-press pause preservation, shared-element
 * opening, Escape close, and full overlay cleanup.
 *
 * Environment mirrors the root suites: PLAYWRIGHT_MODULE,
 * CHROMIUM_EXECUTABLE, LD_LIBRARY_PATH=/tmp/al2023/lib.
 * Writes evidence/story-motion-x/highlights-browser.json.
 */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'evidence', 'story-motion-x');
fs.mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.CRMUSHX_HIGHLIGHTS_PORT || 4199);
const BASE = `http://127.0.0.1:${PORT}`;

function startDemo() {
  const child = spawn(process.execPath, [path.join(ROOT, 'highlights-r2', 'demo', 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('demo server start timeout')), 8000);
    child.stdout.on('data', (buf) => {
      if (String(buf).includes(BASE)) { clearTimeout(timer); resolve(child); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('demo exited ' + code)); });
  });
}

(async () => {
  const server = await startDemo();
  const browser = await chromium.launch({
    ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}),
    headless: true,
    args: ['--no-sandbox']
  });
  const results = [];
  const ok = (m, d) => { results.push({ message: m, detail: d === undefined ? null : d }); console.log('PASS ' + results.length + ' — ' + m + (d !== undefined && d !== null ? ' :: ' + JSON.stringify(d) : '')); };
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      window.__ev = { up: 0, cancel: 0, mouseup: 0, lastUpTarget: null };
      window.addEventListener('pointerup', (e) => { window.__ev.up++; window.__ev.lastUpTarget = (e.target && (e.target.className || e.target.tagName)) + ''; }, true);
      window.addEventListener('pointercancel', () => { window.__ev.cancel++; }, true);
      window.addEventListener('mouseup', () => { window.__ev.mouseup++; }, true);
      window.addEventListener('dragstart', (e) => { window.__ev.drag = (window.__ev.drag || 0) + 1; e.preventDefault(); }, true);
    });

    // 1) Engine loaded on the highlights demo page.
    const engine = await page.evaluate(() => ({
      loaded: !!globalThis.StoryMotionX,
      version: globalThis.StoryMotionX && globalThis.StoryMotionX.version
    }));
    assert.equal(engine.loaded, true, 'Story Motion X available to highlights-ui');
    ok('Shared engine loads on the Highlights page', engine);

    // 2) Create a highlight (demo starts empty) for player verification.
    await page.getByRole('button', { name: '+ Create' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /New highlight/ }).click();
    await page.getByRole('button', { name: 'Select Golden hour' }).click();
    await page.getByRole('button', { name: 'Select Mountain escape' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.locator('#hx-name').fill('Motion X');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'View Motion X' }).waitFor();
    const created = await page.evaluate(() => ({
      items: document.querySelectorAll('.hx-segment').length,
      labels: Array.from(document.querySelectorAll('button')).filter(b => (b.textContent || '').startsWith('Select') || (b.textContent || '').startsWith('Deselect')).map(b => b.textContent)
    }));
    ok('Highlight created for player verification', created);

    // 3) Shared-element opening: clone appears when the player opens.
    const opening = await page.evaluate(() => new Promise((resolve) => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Motion X') || b.getAttribute('aria-label') === 'View Motion X');
      let seen = false;
      const iv = setInterval(() => { if (document.querySelector('.smx-open-clone')) seen = true; }, 16);
      (btn || document.querySelector('.hx-orb')).click();
      setTimeout(() => { clearInterval(iv); resolve(seen); }, 400);
    }));
    assert.equal(opening, true, 'opening clone visible');
    await page.waitForFunction(() => !document.querySelector('.smx-open-clone'));
    await page.getByRole('button', { name: 'Next' }).waitFor();
    const playerState = await page.evaluate(() => ({
      segs: document.querySelectorAll('.hx-segment').length,
      media: (document.querySelector('.hx-player-media') || {}).alt || null
    }));
    ok('Highlight player opens via shared-element transition', playerState);

    // 4) Swipe transition inside the highlight player (cube overlay + advance).
    // Real mouse events give a genuine pointer stream (capture, isPrimary).
    const box = await page.locator('.hx-stage').boundingBox();
    const y = box.y + box.height / 2;
    const startX = box.x + box.width * 0.85;
    const relInfo = await page.evaluate(() => {
      const c = globalThis.__hxPlayerController;
      const stage = document.querySelector('.hx-stage');
      stage.addEventListener('pointerup', (e) => { window.__hxUp = { x: e.clientX, y: e.clientY }; }, true);
      window.__ev = { up: 0, cancel: 0, mouseup: 0, drag: 0, lastUpTarget: null }; // fresh window for this gesture
      if (!c) return { wrapped: false, ctrl: false };
      const orig = c.releaseGesture;
      c.releaseGesture = function (ev) {
        const r = orig.call(c, ev);
        window.__hxRel = { r, dbg: c.sessionDebug, ev: { x: ev && ev.clientX, blocked: ev && ev.blocked } };
        return r;
      };
      return { wrapped: true, ctrl: true };
    });
    await page.mouse.move(startX, y);
    await page.mouse.down();
    await page.mouse.move(startX - 200, y, { steps: 8 }); // fast: stays under the 240 ms long-press
    const swipe = await page.evaluate(() => ({
      mid: {
        stages: document.querySelectorAll('.smx-stage').length,
        toTransform: (() => { const to = document.querySelector('.smx-stage .smx-to'); return to ? getComputedStyle(to).transform : null; })()
      }
    }));
    await page.mouse.up();
    const rel = await page.evaluate(() => ({ rel: window.__hxRel || null, up: window.__hxUp || null, ev: window.__ev }));
    swipe.rel = rel;
    swipe.relInfo = relInfo;
    const after = await page.evaluate(() => ({
      mediaAlt: (document.querySelector('.hx-player-media') || {}).alt || null
    }));
    swipe.after = after;
    assert.ok(swipe.mid.stages === 1, 'overlay during highlight swipe: ' + JSON.stringify(swipe.mid));
    assert.ok(swipe.mid.toTransform && swipe.mid.toTransform !== 'none', 'incoming surface transformed');
    assert.equal(swipe.after.mediaAlt, 'Mountain escape', 'second story visible after commit: ' + JSON.stringify(swipe));
    await page.waitForFunction(() => !document.querySelector('.smx-stage'), null, { timeout: 3000 });
    const cleaned = await page.evaluate(() => document.querySelectorAll('.smx-stage').length);
    assert.equal(cleaned, 0, 'overlay cleaned after settle');
    ok('Highlight swipes use the shared cube engine', swipe);

    // 5) Button navigation stays instant (no overlay).
    const buttons = await page.evaluate(() => {
      document.querySelector('.hx-player-controls button').click(); // Previous
      return { overlay: document.querySelectorAll('.smx-stage').length };
    });
    assert.equal(buttons.overlay, 0, 'button nav creates no overlay');
    ok('Highlight Previous/Next buttons stay instant', buttons);

    // 6) Long-press pause behaviour preserved.
    // Long-press pause: the active progress bar must FREEZE while held and
    // resume after release (objective playback-state check for image stories).
    const barW = () => page.evaluate(() => {
      const active = Array.from(document.querySelectorAll('.hx-segment i')).find(i => parseFloat(i.style.width || '0') < 100);
      const bars = Array.from(document.querySelectorAll('.hx-segment i'));
      const el = active || bars[bars.length - 1];
      return el ? parseFloat(el.style.width || '0') : -1;
    });
    const w1 = await barW();
    const stageBox = await page.locator('.hx-stage').boundingBox();
    await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(320);
    const w2 = await barW();
    await page.waitForTimeout(260);
    const w2b = await barW();
    await page.mouse.up();
    await page.waitForTimeout(300);
    const w3 = await barW();
    assert.ok(w2b <= w2, 'progress frozen during long-press: ' + JSON.stringify({ w1, w2, w2b, w3 }));
    assert.ok(w3 > w2b, 'progress resumes after release: ' + JSON.stringify({ w1, w2, w2b, w3 }));
    ok('Long-press pauses playback and release resumes it', { w1, w2, w2b, w3 });

    // 7) Escape closes the player; profile returns; no leftovers.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.hx-player'));
    const leftovers = await page.evaluate(() => ({
      stages: document.querySelectorAll('.smx-stage').length,
      clones: document.querySelectorAll('.smx-open-clone').length
    }));
    assert.deepEqual(leftovers, { stages: 0, clones: 0 });
    ok('Escape close leaves zero motion artifacts', leftovers);

    // 8) Management menu still reachable (long-press on the orb).
    const orb = await page.locator('[aria-label="View Motion X"]').boundingBox();
    await page.mouse.move(orb.x + orb.width / 2, orb.y + orb.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(650);
    const menuDuringHold = await page.evaluate(() => ({
      edit: !!Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Edit highlight')),
      body: document.body.innerText.slice(0, 240).replace(/\n+/g, ' | ')
    }));
    // Release away from the freshly rendered menu so the click cannot
    // activate a menu entry (pointerup lands on neutral ground).
    await page.mouse.move(6, 6);
    await page.mouse.up();
    assert.equal(menuDuringHold.edit, true, 'management menu opens on long-press: ' + JSON.stringify(menuDuringHold));
    await page.getByRole('button', { name: 'Edit highlight' }).waitFor({ timeout: 3000 });
    ok('Highlight management long-press menu preserved', menuDuringHold);

    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    ok('Zero uncaught page errors on the Highlights flow');

    fs.writeFileSync(path.join(OUT, 'highlights-browser.json'), JSON.stringify({
      assertions: results,
      pageErrors: errors,
      capturedAt: new Date().toISOString(),
      environment: 'headless Chromium (software rendering), sandbox host — not a physical device'
    }, null, 2));
    console.log('HIGHLIGHTS MOTION BROWSER PASS: ' + results.length + ' assertions');
  } finally {
    await browser.close();
    server.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
