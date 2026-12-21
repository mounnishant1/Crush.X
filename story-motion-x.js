/**
 * CrushX Story Motion X — unified production motion engine.
 *
 * One reusable engine drives Story and Highlight navigation:
 *  - frame-rate-independent spring physics + velocity tracking
 *  - single-owner pointer gestures (preview, reversal, cancellation,
 *    boundary resistance, multi-touch takeover, pinch dismissal)
 *  - eleven selectable transition styles (+ Classic and Minimal Motion)
 *  - shared-element opening / swipe-down dismissal with spring cancellation
 *  - account-scoped settings with system + application reduced-motion override
 *
 * Browser: window.StoryMotionX   Node: require('./story-motion-x.js')
 * DOM is optional: every DOM method accepts an injected document/window so the
 * physics, gesture and settings layers run headless in node:test.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StoryMotionX = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSION = '1.0.0';
  const STYLE_IDS = [
    'classic', 'cube', 'carousel', 'depth-zoom', 'page-curl', 'parallax',
    'motion-blur', 'portal', 'shutter', 'liquid-morph', 'split-reveal', 'orbit',
    'minimal'
  ];
  const TRANSITION_STYLES = STYLE_IDS.filter(id => id !== 'classic' && id !== 'minimal');
  const DEFAULT_SETTINGS = Object.freeze({
    style: 'cube',
    reducedMotion: 'system', // 'system' | 'on' | 'off'
    haptics: true
  });
  const STORAGE_PREFIX = 'crushx:story-motion-x:';

  /* ------------------------------------------------------------------ *
   * Math helpers
   * ------------------------------------------------------------------ */
  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function wave(progress) {
    // sin(πp) with exact 0 at the endpoints (floating point sin(π) ≠ 0).
    const v = Math.sin(progress * Math.PI);
    return Math.abs(v) < 1e-9 ? 0 : v;
  }

  function rubberband(value, limit, resistance) {
    // Symmetric exponential resistance past the [0..limit] range: the result
    // always stays on the overshoot side but never exceeds 8% past the edge.
    const k = resistance || 0.55;
    if (value >= 0 && value <= limit) return value;
    const sign = value < 0 ? -1 : 1;
    const over = Math.abs(value < 0 ? value : value - limit);
    const extra = limit * 0.08 * (1 - Math.exp(-over / (limit * k + 1e-6)));
    return (value < 0 ? 0 : limit) + sign * extra;
  }

  function progressFromDelta(dx, width) {
    if (!Number.isFinite(width) || width <= 0) return 0;
    return clamp(-dx / width, -1, 2);
  }

  /**
   * Velocity tracker: exponential moving average over pointer samples.
   * Synthetic test events that never move produce no samples, so velocity
   * stays 0 and only explicit distance thresholds can commit.
   */
  function createVelocityTracker() {
    let lastX = null, lastY = null, lastTime = 0, vx = 0, vy = 0, samples = 0;
    return {
      push(x, y, time) {
        if (lastX !== null) {
          const dt = time - lastTime;
          // Only intervals a human finger can produce count as velocity:
          // same-millisecond event stacks (synthetic tests, coalesced events)
          // would otherwise read as infinite speed and commit short drags.
          if (dt >= 8) {
            const rawX = Math.max(-6, Math.min(6, (x - lastX) / dt));
            const rawY = Math.max(-6, Math.min(6, (y - lastY) / dt));
            vx = vx * 0.65 + rawX * 0.35;
            vy = vy * 0.65 + rawY * 0.35;
            samples += 1;
          }
        }
        lastX = x; lastY = y; lastTime = time;
      },
      reset() { lastX = null; lastY = null; lastTime = 0; vx = 0; vy = 0; samples = 0; },
      get vx() { return vx; },
      get vy() { return vy; },
      get samples() { return samples; }
    };
  }

  /**
   * Semi-implicit Euler spring, integrated with real dt so behaviour is
   * frame-rate independent (60 Hz, 90 Hz, 120 Hz converge to the same path).
   */
  function createSpring(target, options) {
    const opts = options || {};
    const stiffness = opts.stiffness || 210;
    const damping = opts.damping || 26;
    const mass = opts.mass || 1;
    let position = Number.isFinite(opts.from) ? opts.from : 0;
    let velocity = Number.isFinite(opts.velocity) ? opts.velocity : 0;
    let destination = target;
    let settled = false;
    return {
      get position() { return position; },
      get velocity() { return velocity; },
      get target() { return destination; },
      get settled() { return settled; },
      retarget(next, nextVelocity) {
        destination = next;
        if (Number.isFinite(nextVelocity)) velocity = nextVelocity;
        settled = false;
      },
      step(dtSeconds) {
        if (settled) return position;
        const dt = clamp(dtSeconds, 0.0005, 0.032);
        // Sub-step at ≤4 ms so 60/90/120 Hz integration error stays tiny and
        // wall-clock convergence is frame-rate independent.
        const steps = Math.max(1, Math.ceil(dt / 0.004));
        const h = dt / steps;
        for (let i = 0; i < steps; i++) {
          const force = -stiffness * (position - destination) - damping * velocity;
          velocity += (force / mass) * h;
          position += velocity * h;
        }
        if (Math.abs(position - destination) < 0.0008 && Math.abs(velocity) < 0.02) {
          position = destination;
          velocity = 0;
          settled = true;
        }
        return position;
      }
    };
  }

  /* ------------------------------------------------------------------ *
   * Transition styles
   * ------------------------------------------------------------------ */
  function styleTransform(style, progress, direction) {
    const p = clamp(progress, 0, 1);
    const dir = direction < 0 ? -1 : 1;
    const none = 'none';
    switch (style) {
      case 'cube': {
        // Two simultaneous surfaces on a shared perspective cube: the outgoing
        // face rotates away (0 → ∓90°) while the incoming face rotates in
        // (±90° → 0), edge shading peaks at the midpoint — both faces stay
        // visible across the whole transition, so no blank frame can occur.
        return {
          from: `rotateY(${-dir * p * 90}deg) translateZ(0)`,
          to: `rotateY(${dir * (1 - p) * 90}deg) translateZ(0)`,
          shade: wave(p),
          origin: 'center center'
        };
      }
      case 'carousel': {
        const shift = (1 - p) * 100 * dir;
        return {
          from: `translateX(${-dir * p * 62}%) rotateY(${-dir * p * 34}deg) scale(${1 - p * 0.18})`,
          to: `translateX(${shift}%) rotateY(${dir * (1 - p) * 34}deg) scale(${0.84 + p * 0.16})`,
          shade: wave(p) * 0.7,
          origin: dir > 0 ? 'left center' : 'right center'
        };
      }
      case 'depth-zoom': {
        return {
          from: `translateZ(0) scale(${1 - p * 0.32}) translateX(${-dir * p * 18}%)`,
          to: `translateZ(0) scale(${1.24 - p * 0.24}) translateX(${dir * (1 - p) * 10}%)`,
          shade: p * 0.55,
          origin: 'center center',
          fromOpacity: 1 - p * 0.5,
          toOpacity: Math.min(1, p * 1.6)
        };
      }
      case 'page-curl': {
        return {
          from: `rotateY(${-dir * p * 62}deg) translateX(${-dir * p * 8}%)`,
          to: `rotateY(${dir * (1 - p) * 40}deg) translateX(${dir * (1 - p) * 12}%)`,
          shade: wave(p) * 0.85,
          origin: dir > 0 ? 'left center' : 'right center',
          curl: p
        };
      }
      case 'parallax': {
        return {
          from: `translateX(${-dir * p * 45}%) scale(${1 - p * 0.06})`,
          to: `translateX(${dir * (1 - p) * 45}%) scale(${1.04 - p * 0.04})`,
          shade: wave(p) * 0.5,
          origin: 'center center',
          fromOpacity: 1 - p * 0.35,
          toOpacity: 0.55 + p * 0.45
        };
      }
      case 'motion-blur': {
        const blur = (wave(p) * 7).toFixed(2);
        return {
          from: `translateX(${-dir * p * 100}%)`,
          to: `translateX(${dir * (1 - p) * 100}%)`,
          shade: 0,
          origin: 'center center',
          fromFilter: `blur(${blur}px)`,
          toFilter: `blur(${blur}px)`,
          fromOpacity: 1 - p * 0.25,
          toOpacity: 0.6 + p * 0.4
        };
      }
      case 'portal': {
        return {
          from: `scale(${1 + p * 0.45}) rotate(${-dir * p * 3}deg)`,
          to: `scale(${0.55 + p * 0.45}) rotate(${dir * (1 - p) * 3}deg)`,
          shade: p * 0.7,
          origin: 'center center',
          fromOpacity: 1 - p * 0.85,
          toOpacity: Math.min(1, p * 1.7)
        };
      }
      case 'shutter': {
        const half = (p * 50).toFixed(2);
        return {
          from: `translateX(0)`,
          to: `translateX(0)`,
          fromClip: `inset(${half}% 0 ${half}% 0)`,
          toClip: `inset(${(50 - p * 50).toFixed(2)}% 0 ${(50 - p * 50).toFixed(2)}% 0)`,
          shade: wave(p) * 0.4,
          origin: 'center center',
          fromOpacity: 1,
          toOpacity: 1
        };
      }
      case 'liquid-morph': {
        const radius = (p * 42).toFixed(1);
        const radiusIn = ((1 - p) * 55).toFixed(1);
        return {
          from: `scale(${1 - p * 0.12}) rotate(${-dir * p * 5}deg)`,
          to: `scale(${1.14 - p * 0.14}) rotate(${dir * (1 - p) * 5}deg)`,
          fromRadius: `${radius}% / ${radius}%`,
          toRadius: `${radiusIn}% / ${radiusIn}%`,
          shade: wave(p) * 0.35,
          origin: 'center center',
          fromOpacity: 1 - p * 0.4,
          toOpacity: Math.min(1, p * 1.6)
        };
      }
      case 'split-reveal': {
        const open = (p * 50).toFixed(2);
        return {
          from: `scale(${1 - p * 0.08})`,
          to: `scale(${1.06 - p * 0.06})`,
          fromClip: `inset(0 0 0 0)`,
          toClip: `inset(${open}% 0 ${open}% 0)`,
          shade: wave(p) * 0.55,
          origin: 'center center',
          fromOpacity: 1 - p * 0.3,
          toOpacity: 1
        };
      }
      case 'orbit': {
        return {
          from: `rotateY(${-dir * p * 34}deg) translateZ(${-p * 160}px) translateX(${-dir * p * 12}%)`,
          to: `rotateY(${dir * (1 - p) * 74}deg) translateZ(${-(1 - p) * 220}px) translateX(${dir * (1 - p) * 16}%)`,
          shade: wave(p) * 0.75,
          origin: 'center center',
          fromOpacity: 1 - p * 0.45,
          toOpacity: Math.min(1, p * 1.5)
        };
      }
      case 'minimal':
        return {
          from: none, to: none, shade: 0, origin: 'center center',
          fromOpacity: 1 - p, toOpacity: p
        };
      case 'classic':
      default:
        return { from: none, to: none, shade: 0, origin: 'center center' };
    }
  }

  function applySurfaceTransform(layer, spec, role) {
    if (!layer || !layer.style) return;
    const transform = role === 'from' ? spec.from : spec.to;
    const opacity = role === 'from'
      ? (spec.fromOpacity === undefined ? 1 : spec.fromOpacity)
      : (spec.toOpacity === undefined ? 1 : spec.toOpacity);
    const filter = role === 'from' ? spec.fromFilter : spec.toFilter;
    const clip = role === 'from' ? spec.fromClip : spec.toClip;
    const radius = role === 'from' ? spec.fromRadius : spec.toRadius;
    layer.style.transform = transform || 'none';
    layer.style.opacity = String(opacity === undefined ? 1 : opacity);
    layer.style.filter = filter || '';
    if (clip) layer.style.clipPath = clip; else layer.style.clipPath = '';
    if (radius) layer.style.borderRadius = radius; else layer.style.borderRadius = '';
    if (spec.origin) layer.style.transformOrigin = spec.origin;
  }

  /* ------------------------------------------------------------------ *
   * Settings — account scoped, validated, reduced-motion aware
   * ------------------------------------------------------------------ */
  function validateSettings(candidate) {
    const out = Object.assign({}, DEFAULT_SETTINGS);
    if (candidate && typeof candidate === 'object') {
      if (STYLE_IDS.includes(candidate.style)) out.style = candidate.style;
      if (candidate.reducedMotion === 'system' || candidate.reducedMotion === 'on' || candidate.reducedMotion === 'off') {
        out.reducedMotion = candidate.reducedMotion;
      }
      if (typeof candidate.haptics === 'boolean') out.haptics = candidate.haptics;
    }
    return out;
  }

  function storageKey(userId) {
    return STORAGE_PREFIX + String(userId || 'anonymous');
  }

  function getSettings(userId, storage) {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return Object.assign({}, DEFAULT_SETTINGS);
    try {
      const raw = store.getItem(storageKey(userId));
      return raw ? validateSettings(JSON.parse(raw)) : Object.assign({}, DEFAULT_SETTINGS);
    } catch (_) {
      return Object.assign({}, DEFAULT_SETTINGS);
    }
  }

  function saveSettings(userId, settings, storage) {
    const next = validateSettings(settings);
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (store) {
      try { store.setItem(storageKey(userId), JSON.stringify(next)); } catch (_) { /* quota/private mode */ }
    }
    return next;
  }

  function resetSettings(userId, storage) {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (store) {
      try { store.removeItem(storageKey(userId)); } catch (_) { /* ignore */ }
    }
    return Object.assign({}, DEFAULT_SETTINGS);
  }

  function systemReducedMotion(win) {
    try {
      const media = (win || (typeof window !== 'undefined' ? window : null))?.matchMedia;
      return !!(media && media.call(win || window, '(prefers-reduced-motion: reduce)').matches);
    } catch (_) {
      return false;
    }
  }

  /**
   * Effective motion: application override beats system preference.
   * 'on'  → reduced (decorative animation suppressed even if system is off)
   * 'off' → motion allowed even if system requests reduce
   * 'system' → follow the OS.
   */
  function resolveReduced(settings, win) {
    const s = validateSettings(settings);
    if (s.reducedMotion === 'on') return true;
    if (s.reducedMotion === 'off') return false;
    return systemReducedMotion(win);
  }

  function effectiveStyle(settings, win) {
    return resolveReduced(settings, win) ? 'classic' : validateSettings(settings).style;
  }

  /* ------------------------------------------------------------------ *
   * Self-injected styles (works on the main app and the highlights demo
   * without wiring extra stylesheets).
   * ------------------------------------------------------------------ */
  const STYLE_CSS = `
.smx-stage{position:fixed;inset:0;z-index:1200;pointer-events:none;perspective:1200px;perspective-origin:50% 50%;}
.smx-layer{position:absolute;inset:0;overflow:hidden;backface-visibility:hidden;transform-style:preserve-3d;background:#08080a;will-change:transform,opacity;}
.smx-layer img,.smx-layer video{width:100%;height:100%;object-fit:cover;display:block;pointer-events:none;}
.smx-shade{position:absolute;inset:0;pointer-events:none;background:linear-gradient(90deg,rgba(0,0,0,.42),rgba(0,0,0,0) 34%,rgba(0,0,0,0) 66%,rgba(0,0,0,.42));opacity:0;}
.smx-open-clone{position:fixed;z-index:1300;pointer-events:none;overflow:hidden;background:#111 center/cover no-repeat;box-shadow:0 18px 48px rgba(0,0,0,.4);}
.smx-open-dim{position:fixed;inset:0;z-index:1250;background:#000;opacity:0;pointer-events:none;}
.smx-dismiss{transition:none;}
.smx-sheet{position:fixed;inset:0;z-index:1400;display:flex;align-items:flex-end;justify-content:center;background:rgba(4,6,12,.55);backdrop-filter:blur(6px);}
.smx-sheet-panel{width:min(440px,100%);max-height:86vh;overflow:auto;background:#10131d;color:#e8edf8;border:1px solid rgba(148,163,184,.22);border-radius:18px 18px 0 0;padding:18px 18px calc(18px + env(safe-area-inset-bottom));box-shadow:0 -16px 48px rgba(0,0,0,.5);transform:translateY(0);}
.smx-sheet h2{margin:0 0 4px;font-size:17px;letter-spacing:.2px;}
.smx-sheet .smx-sub{margin:0 0 14px;font-size:12px;color:#9fb0cc;}
.smx-sheet fieldset{border:0;margin:0 0 14px;padding:0;}
.smx-sheet legend{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#8fa3c2;margin-bottom:8px;padding:0;}
.smx-opt{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:10px;cursor:pointer;font-size:14px;border:1px solid transparent;}
.smx-opt:hover{background:rgba(148,163,184,.12);}
.smx-opt.is-on{border-color:rgba(124,92,255,.65);background:rgba(124,92,255,.16);}
.smx-opt input{accent-color:#7c5cff;width:16px;height:16px;}
.smx-preview{margin-left:auto;width:64px;height:40px;border-radius:8px;overflow:hidden;position:relative;background:#000;perspective:300px;flex:0 0 auto;}
.smx-preview i{position:absolute;inset:0;display:block;background:linear-gradient(135deg,#3b82f6,#a855f7);}
.smx-preview i+i{background:linear-gradient(135deg,#f97316,#ec4899);}
.smx-row{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:8px 2px;font-size:14px;}
.smx-actions{display:flex;gap:10px;margin-top:6px;}
.smx-actions button{flex:1;min-height:44px;border-radius:10px;border:1px solid rgba(148,163,184,.3);background:rgba(148,163,184,.12);color:inherit;font-size:14px;cursor:pointer;}
.smx-actions button.smx-primary{background:#7c5cff;border-color:#7c5cff;color:#fff;}
.smx-hint{font-size:11px;color:#8fa3c2;margin-top:10px;line-height:1.45;}
@media (prefers-reduced-motion: reduce){
  .smx-stage,.smx-open-clone{transition:none!important;animation:none!important;}
}
`;

  function injectStyles(doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || !d.getElementById) return false;
    if (d.getElementById('smx-style')) return true;
    try {
      const style = d.createElement('style');
      style.id = 'smx-style';
      style.textContent = STYLE_CSS;
      (d.head || d.documentElement).appendChild(style);
      return true;
    } catch (_) {
      return false;
    }
  }

  /* ------------------------------------------------------------------ *
   * Overlay stage — two simultaneous surfaces + edge shading
   * ------------------------------------------------------------------ */
  function snapshotSurface(doc, source) {
    if (!source) return null;
    try {
      const clone = source.cloneNode ? source.cloneNode(true) : null;
      if (!clone) return null;
      // Never let a cloned <video> load or play inside the preview layer.
      const videos = clone.querySelectorAll ? clone.querySelectorAll('video') : [];
      for (let i = 0; i < videos.length; i++) {
        const v = videos[i];
        const poster = v.getAttribute && v.getAttribute('poster');
        const replacement = doc.createElement('img');
        if (poster) replacement.setAttribute('src', poster);
        replacement.setAttribute('alt', '');
        if (v.parentNode) v.parentNode.replaceChild(replacement, v);
      }
      return clone;
    } catch (_) {
      return null;
    }
  }

  function createOverlay(options) {
    const doc = options.document;
    const win = options.window;
    const rect = options.rect;
    const style = options.style;
    const host = doc.createElement('div');
    host.className = 'smx-stage';
    host.setAttribute('aria-hidden', 'true');
    host.style.left = (rect.left || 0) + 'px';
    host.style.top = (rect.top || 0) + 'px';
    host.style.width = (rect.width || win.innerWidth || 0) + 'px';
    host.style.height = (rect.height || win.innerHeight || 0) + 'px';
    host.style.right = 'auto';
    host.style.bottom = 'auto';
    host.style.inset = 'auto';

    const fromLayer = doc.createElement('div');
    fromLayer.className = 'smx-layer smx-from';
    const toLayer = doc.createElement('div');
    toLayer.className = 'smx-layer smx-to';
    const shade = doc.createElement('div');
    shade.className = 'smx-shade';
    host.appendChild(fromLayer);
    host.appendChild(toLayer);
    host.appendChild(shade);

    let destroyed = false;
    let progress = 0;

    const api = {
      element: host,
      fromLayer,
      toLayer,
      shade,
      get progress() { return progress; },
      get destroyed() { return destroyed; },
      setSurface(role, node) {
        const layer = role === 'from' ? fromLayer : toLayer;
        layer.replaceChildren();
        if (node) layer.appendChild(node);
      },
      setProgress(value) {
        if (destroyed) return;
        progress = clamp(value, 0, 1);
        const spec = styleTransform(style, progress, options.direction || 1);
        applySurfaceTransform(fromLayer, spec, 'from');
        applySurfaceTransform(toLayer, spec, 'to');
        shade.style.opacity = String(spec.shade || 0);
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        try { host.remove(); } catch (_) { /* already detached */ }
      }
    };
    return api;
  }

  /* ------------------------------------------------------------------ *
   * Frame driver — rAF with injectable clock for headless tests
   * ------------------------------------------------------------------ */
  function createFrameDriver(win) {
    const w = win || (typeof window !== 'undefined' ? window : null);
    let alive = false;
    let handle = null;
    let frameFn = null;
    const now = () => (w && w.performance && w.performance.now) ? w.performance.now() : Date.now();
    const schedule = (fn) => {
      if (w && typeof w.requestAnimationFrame === 'function') return w.requestAnimationFrame(fn);
      return setTimeout(fn, 16);
    };
    const cancel = (id) => {
      if (w && typeof w.cancelAnimationFrame === 'function') w.cancelAnimationFrame(id);
      else clearTimeout(id);
    };
    return {
      now,
      get alive() { return alive; },
      run(fn) {
        frameFn = fn;
        if (alive) return;
        alive = true;
        let previous = now();
        const loop = (stamp) => {
          if (!alive) return;
          const current = Number.isFinite(stamp) ? stamp : now();
          const dt = (current - previous) / 1000;
          previous = current;
          frameFn(dt, current);
          if (alive) handle = schedule(loop);
        };
        handle = schedule(loop);
      },
      stop() {
        alive = false;
        if (handle !== null) cancel(handle);
        handle = null;
        frameFn = null;
      }
    };
  }

  /* ------------------------------------------------------------------ *
   * Controller — one per viewer, owns gesture + overlay lifecycle
   * ------------------------------------------------------------------ */
  function createController(options) {
    const opts = options || {};
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    if (!doc || !win) throw new Error('StoryMotionX controller requires document and window');
    injectStyles(doc);

    const driver = createFrameDriver(win);
    let overlay = null;
    let spring = null;
    let session = null;         // active pointer gesture
    let settling = null;        // {direction, commit, phase:'settle'|'await-ready'}
    let transitionToken = 0;    // identity guard: one committed swipe = one transition
    let destroyed = false;
    let pendingReadinessTimer = null;
    const pointers = new Map(); // pointerId -> {x, y} for pinch tracking

    const getStyle = typeof opts.getStyle === 'function' ? opts.getStyle : () => DEFAULT_SETTINGS.style;
    const reduced = () => {
      if (typeof opts.getReduced === 'function') return !!opts.getReduced();
      return false;
    };

    function hostRect() {
      const host = opts.host;
      if (host && typeof host.getBoundingClientRect === 'function') {
        const r = host.getBoundingClientRect();
        if (r.width && r.height) return { left: r.left, top: r.top, width: r.width, height: r.height };
      }
      return { left: 0, top: 0, width: win.innerWidth || 0, height: win.innerHeight || 0 };
    }

    function haptic() {
      if (reduced()) return;
      if (opts.getHaptics && opts.getHaptics() === false) return;
      try {
        const nav = win.navigator;
        if (nav && typeof nav.vibrate === 'function') nav.vibrate(8);
      } catch (_) { /* unsupported */ }
    }

    function stopSettleSnap(finish) {
      if (pendingReadinessTimer) {
        clearTimeout(pendingReadinessTimer);
        pendingReadinessTimer = null;
      }
      if (spring) spring = null;
      if (driver.alive) driver.stop();
      if (overlay && !overlay.destroyed) {
        if (finish && overlay.setProgress) overlay.setProgress(finish);
      }
      settling = null;
    }

    function teardownOverlay() {
      stopSettleSnap(null);
      if (overlay && !overlay.destroyed) overlay.destroy();
      overlay = null;
    }

    /** Force-finish any running transition (new gesture takes over). */
    function hardStop() {
      if (settling && settling.commit && opts.onSettleEnd) {
        try { opts.onSettleEnd(settling.direction); } catch (_) { /* viewer closed */ }
      }
      teardownOverlay();
      session = null;
      pointers.clear();
    }

    function ensureOverlay(direction) {
      if (overlay && !overlay.destroyed) return overlay;
      const styleId = reduced() ? 'classic' : getStyle();
      if (styleId === 'classic') return null;
      overlay = createOverlay({
        document: doc,
        window: win,
        rect: hostRect(),
        style: styleId,
        direction
      });
      const fromSource = typeof opts.renderFrom === 'function' ? opts.renderFrom() : null;
      if (fromSource) overlay.setSurface('from', fromSource);
      try { (opts.overlayParent || doc.body).appendChild(overlay.element); } catch (_) { return null; }
      return overlay;
    }

    function renderPreview(direction) {
      const ov = ensureOverlay(direction);
      if (!ov) return;
      if (typeof opts.renderTo === 'function') {
        const target = opts.renderTo(direction);
        if (target) ov.setSurface('to', target);
      }
    }

    function beginGesture(event) {
      if (destroyed) return null;
      // A newer interaction supersedes any running settle without flicker.
      if (settling || overlay) hardStop();
      if (reduced()) {
        session = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          startTime: event.time || Date.now(),
          axis: null,
          direction: 0,
          blocked: false,
          velocity: createVelocityTracker(),
          previewing: false,
          dismissed: false
        };
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        return session;
      }
      session = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startTime: event.time || Date.now(),
        axis: null,           // 'x' | 'y' | null until intent is clear
        direction: 0,         // candidate commit direction (+1 next / -1 previous)
        blocked: false,
        velocity: createVelocityTracker(),
        previewing: false,
        dismissed: false,
        pinchStart: 0
      };
      session.velocity.push(event.clientX, event.clientY, session.startTime);
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      return session;
    }

    function cancelGesture(reason) {
      if (!session) return;
      pointers.delete(session.pointerId);
      if (session.swipeCanceled) {
        if (overlay && !overlay.destroyed) teardownOverlay();
        session = null;
        return;
      }
      if (session.previewing && overlay && !overlay.destroyed) {
        // Spring the preview back; keeps the identity token untouched.
        startSettle({ direction: session.direction || 1, commit: false, fromProgress: overlay.progress });
      } else if (overlay && !overlay.destroyed) {
        teardownOverlay();
      }
      if (reason === 'multi-touch') session.blocked = true;
      session = null;
    }

    function moveGesture(event) {
      if (!session || destroyed) return;
      if (event.pointerId !== session.pointerId && pointers.size >= 1 && pointers.has(event.pointerId)) {
        // secondary pointer moving: pinch tracking only
      } else if (event.pointerId !== session.pointerId) {
        return;
      }
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

      if (session.blocked) return;

      // Second finger while a swipe is owned → cancel the swipe (single gesture
      // owner) but keep the session alive so a real pinch can still dismiss.
      if (pointers.size > 1) {
        if (!session.swipeCanceled) {
          session.swipeCanceled = true;
          if (session.previewing && overlay && !overlay.destroyed) {
            startSettle({ direction: session.direction || 1, commit: false, fromProgress: overlay.progress });
          } else if (overlay && !overlay.destroyed) {
            teardownOverlay();
          }
          if (typeof opts.onMultiTouch === 'function') opts.onMultiTouch();
        }
        updatePinch();
        return;
      }
      if (session.swipeCanceled) return;

      const dx = event.clientX - session.startX;
      const dy = event.clientY - session.startY;
      session.velocity.push(event.clientX, event.clientY, event.time || Date.now());

      if (!session.axis) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        session.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
        if (session.axis === 'x' && opts.onHorizontalIntent && opts.onHorizontalIntent() === false) {
          session.axis = null;
          return;
        }
      }

      if (session.axis === 'y') {
        // Vertical intent: dismissal preview (downward only) or suppression.
        if (typeof opts.onVerticalMove === 'function') opts.onVerticalMove(dx, dy);
        else verticalMove(dx, dy);
        if (session.swipeCanceled) return;
        return;
      }

      const width = hostRect().width || win.innerWidth || 1;
      const raw = progressFromDelta(dx, width);
      const direction = dx < 0 ? 1 : -1;
      const can = typeof opts.canCommit === 'function' ? opts.canCommit(direction) : true;
      if (!can && direction < 0) {
        // Boundary resistance: rubber-band against the edge, never commit.
        const resisted = rubberband(Math.max(0, raw), 1, 0.4);
        if (!session.previewing && Math.abs(dx) > 8) {
          session.previewing = true;
          session.direction = direction;
          renderPreview(direction);
        }
        if (overlay && !overlay.destroyed) overlay.setProgress(Math.min(0.42, Math.max(0, resisted)));
        return;
      }

      if (!session.previewing && Math.abs(dx) > 8) {
        session.previewing = true;
        session.direction = direction;
        renderPreview(direction);
      } else if (session.previewing && direction !== session.direction) {
        // Mid-gesture direction reversal: retarget the incoming surface.
        session.direction = direction;
        renderPreview(direction);
      }
      if (overlay && !overlay.destroyed) {
        const p = clamp(raw, 0, 1);
        overlay.setProgress(p);
        if (typeof opts.onPreviewProgress === 'function') opts.onPreviewProgress(p, direction);
      }
    }

    function velocityCommit(local, dx, dy) {
      const v = local.velocity;
      if (!v || v.samples < 2) return false; // synthetic one-shot events: threshold only
      return Math.abs(dx) > 30 && Math.abs(dx) > Math.abs(dy) * 1.2 && Math.abs(v.vx) > 1.1;
    }

    function releaseGesture(event) {
      if (!session || destroyed) return { committed: false };
      if (event && event.pointerId !== session.pointerId) return { committed: false };
      const dx = (event ? event.clientX : session.startX) - session.startX;
      const dy = (event ? event.clientY : session.startY) - session.startY;
      const local = session;
      session = null;
      pointers.delete(local.pointerId);
      if (event && event.blocked) local.blocked = true;

      if (local.blocked) {
        if (overlay && !overlay.destroyed) teardownOverlay();
        return { committed: false, blocked: true };
      }

      // Vertical dismissal release.
      if (local.axis === 'y') {
        if (typeof opts.onVerticalRelease === 'function') {
          return opts.onVerticalRelease(dx, dy) || { committed: false };
        }
        return verticalRelease(dx, dy);
      }

      const passesThreshold = Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.2;
      const direction = dx < 0 ? 1 : -1;
      if (local.swipeCanceled) {
        // Second finger already took ownership: never commit from this gesture.
        if (overlay && !overlay.destroyed) teardownOverlay();
        return { committed: false, blocked: true };
      }
      const wantsCommit = (passesThreshold || velocityCommit(local, dx, dy)) &&
        (typeof opts.canCommit !== 'function' || opts.canCommit(direction));

      if (wantsCommit) {
        startCommit(direction, overlay ? overlay.progress : 0, local.velocity.vx);
        return { committed: true, direction };
      }
      if (overlay && !overlay.destroyed) {
        startSettle({ direction: local.direction || direction, commit: false, fromProgress: overlay.progress, velocity: local.velocity.vx });
      }
      return { committed: false };
    }

    function startSettle(config) {
      const direction = config.direction;
      const target = config.commit ? 1 : 0;
      const from = Number.isFinite(config.fromProgress) ? config.fromProgress : (overlay ? overlay.progress : 0);
      const velocityScale = Math.abs(config.velocity || 0);
      const stiffness = velocityScale > 1.4 ? 300 : 210;
      spring = createSpring(target, { from, stiffness, damping: velocityScale > 1.4 ? 30 : 26, velocity: (config.velocity || 0) * 0.35 });
      settling = { direction, commit: !!config.commit, phase: 'settle' };
      driver.run((dt) => {
        if (!spring || !overlay || overlay.destroyed) { driver.stop(); spring = null; settling = null; return; }
        const value = spring.step(dt);
        overlay.setProgress(value);
        if (typeof opts.onPreviewProgress === 'function') opts.onPreviewProgress(value, direction);
        if (spring.settled) {
          driver.stop();
          spring = null;
          const commit = settling.commit;
          const dir = settling.direction;
          settling = null;
          if (overlay && !overlay.destroyed) overlay.destroy();
          overlay = null;
          if (commit) {
            haptic();
            if (typeof opts.onSettleEnd === 'function') opts.onSettleEnd(dir);
          }
        }
      });
    }

    /**
     * Commit flow:
     *  1. freeze preview, wait for incoming media readiness (bounded),
     *  2. run the viewer's SYNC state commit (index/timers/paint),
     *  3. settle the visual transition, then clean up.
     */
    function startCommit(direction, progress, velocity) {
      transitionToken += 1;
      const token = transitionToken;
      if (!overlay || overlay.destroyed) ensureOverlay(direction);
      if (overlay) {
        renderPreview(direction);
        overlay.setProgress(clamp(progress, 0.05, 1));
      }
      settling = { direction, commit: true, phase: 'settle', token };

      // State commit is synchronous — the production gesture contract keeps
      // pointerup → index change atomic (no stale reads, no double commits).
      try {
        if (typeof opts.onCommit === 'function') opts.onCommit(direction);
      } catch (_) { /* viewer may have closed mid-gesture */ }

      if (destroyed || token !== transitionToken) return;
      if (!overlay || overlay.destroyed) {
        settling = null;
        haptic();
        if (typeof opts.onSettleEnd === 'function') opts.onSettleEnd(direction);
        return;
      }

      // Media readiness gates only the visual settle: the incoming surface
      // must not finish on top of the shell before its media can render.
      const kick = () => {
        if (destroyed || token !== transitionToken) return;
        if (!overlay || overlay.destroyed) { settling = null; return; }
        if (settling) settling.phase = 'settle';
        startSettle({ direction, commit: true, fromProgress: overlay.progress, velocity });
      };

      let ready = true;
      try {
        if (typeof opts.readiness === 'function') ready = opts.readiness(direction);
      } catch (_) { ready = true; }
      if (ready === true || ready === undefined || ready === null) {
        kick();
        return;
      }
      if (ready && typeof ready.then === 'function') {
        const timeout = new Promise((resolve) => {
          pendingReadinessTimer = setTimeout(() => resolve('timeout'), 1500);
        });
        Promise.race([ready.then(() => 'ready', () => 'ready'), timeout]).then((outcome) => {
          if (pendingReadinessTimer) { clearTimeout(pendingReadinessTimer); pendingReadinessTimer = null; }
          if (outcome) kick();
        });
        return;
      }
      kick();
    }

    /* ---------------- shared-element opening ---------------- */
    function openShared(config) {
      const cfg = config || {};
      const source = cfg.source || null;
      const target = cfg.target || opts.host;
      const reducedNow = reduced();
      const duration = reducedNow ? 140 : (cfg.duration || 460);
      if (!target) return Promise.resolve();

      const finish = () => {
        try { target.style.opacity = ''; target.style.transform = ''; } catch (_) { /* noop */ }
        if (cfg.onDone) cfg.onDone();
      };

      if (reducedNow) {
        try {
          target.style.opacity = '0';
          const started = driver.now();
          driver.run((dt) => {
            const elapsed = driver.now() - started;
            const p = clamp(elapsed / duration, 0, 1);
            target.style.opacity = String(p);
            if (p >= 1) { driver.stop(); finish(); }
            else void dt;
          });
        } catch (_) { finish(); }
        return Promise.resolve();
      }

      let rect = null;
      try {
        const pre = cfg.sourceRect;
        if (pre && pre.width >= 8 && pre.height >= 8) {
          rect = { left: pre.left, top: pre.top, width: pre.width, height: pre.height };
        }
      } catch (_) { rect = null; }
      if (!rect) {
        try {
          if (source && source.isConnected !== false && typeof source.getBoundingClientRect === 'function') {
            const r = source.getBoundingClientRect();
            if (r.width >= 8 && r.height >= 8 && r.bottom > 0 && r.top < (win.innerHeight || 0)) {
              rect = { left: r.left, top: r.top, width: r.width, height: r.height };
            }
          }
        } catch (_) { rect = null; }
      }

      if (!rect) {
        // Fallback when the opener avatar is no longer on screen.
        try {
          target.style.opacity = '0';
          target.style.transform = 'scale(0.94)';
          const started = driver.now();
          driver.run(() => {
            const p = clamp((driver.now() - started) / duration, 0, 1);
            target.style.opacity = String(p);
            target.style.transform = `scale(${0.94 + 0.06 * p})`;
            if (p >= 1) { driver.stop(); finish(); }
          });
        } catch (_) { finish(); }
        return Promise.resolve();
      }

      const clone = doc.createElement('div');
      clone.className = 'smx-open-clone';
      clone.style.left = rect.left + 'px';
      clone.style.top = rect.top + 'px';
      clone.style.width = rect.width + 'px';
      clone.style.height = rect.height + 'px';
      clone.style.borderRadius = '50%';
      const img = source && source.querySelector ? source.querySelector('img') : null;
      if (cfg.sourceBackground) clone.style.backgroundImage = `url("${cfg.sourceBackground}")`;
      else if (img && img.currentSrc) clone.style.backgroundImage = `url("${img.currentSrc}")`;
      else if (img && img.src) clone.style.backgroundImage = `url("${img.src}")`;
      else if (source && source.textContent) clone.textContent = source.textContent.slice(0, 2);

      const dim = doc.createElement('div');
      dim.className = 'smx-open-dim';
      try {
        (opts.overlayParent || doc.body).appendChild(dim);
        (opts.overlayParent || doc.body).appendChild(clone);
        target.style.opacity = '0';
      } catch (_) { finish(); return Promise.resolve(); }

      const fullW = win.innerWidth || rect.width;
      const fullH = win.innerHeight || rect.height;
      const started = driver.now();
      return new Promise((resolve) => {
        driver.run(() => {
          const p = clamp((driver.now() - started) / duration, 0, 1);
          // Spring-ish ease: fast start, soft landing.
          const eased = 1 - Math.pow(1 - p, 3);
          const w = rect.width + (fullW - rect.width) * eased;
          const h = rect.height + (fullH - rect.height) * eased;
          clone.style.left = (rect.left + (0 - rect.left) * eased) + 'px';
          clone.style.top = (rect.top + (0 - rect.top) * eased) + 'px';
          clone.style.width = w + 'px';
          clone.style.height = h + 'px';
          clone.style.borderRadius = (50 * (1 - eased)) + '%';
          dim.style.opacity = String(Math.min(0.4, eased * 0.4));
          target.style.opacity = String(clamp((p - 0.45) / 0.55, 0, 1));
          if (p >= 1) {
            driver.stop();
            try { clone.remove(); dim.remove(); } catch (_) { /* noop */ }
            finish();
            resolve();
          }
        });
      });
    }

    /* ---------------- swipe-down dismissal ---------------- */
    let dismissSession = null;
    function verticalMove(dx, dy) {
      if (dy <= 0 || !opts.host) return;
      const height = hostRect().height || win.innerHeight || 1;
      const p = clamp(dy / (height * 0.5), 0, 1);
      dismissSession = { p, dy };
      try {
        opts.host.style.transform = `translateY(${(p * 38).toFixed(2)}px) scale(${(1 - p * 0.12).toFixed(4)})`;
        opts.host.style.borderRadius = (p * 18).toFixed(1) + 'px';
        if (typeof opts.onDismissProgress === 'function') opts.onDismissProgress(p);
      } catch (_) { /* noop */ }
    }
    function verticalRelease(dx, dy) {
      const height = hostRect().height || win.innerHeight || 1;
      const p = clamp((dismissSession ? dismissSession.p : dy / (height * 0.5)), 0, 1);
      const commit = dy > 70 && Math.abs(dy) > Math.abs(dx);
      dismissSession = null;
      const host = opts.host;
      const resetHost = () => {
        try { if (host) { host.style.transform = ''; host.style.borderRadius = ''; } } catch (_) { /* noop */ }
      };
      if (!commit) {
        // Incomplete dismissal springs back; the story keeps playing.
        const from = p;
        const springBack = createSpring(0, { from, stiffness: 240, damping: 24 });
        driver.run((dt) => {
          const v = springBack.step(dt);
          try {
            if (host) {
              host.style.transform = `translateY(${(v * 38).toFixed(2)}px) scale(${(1 - v * 0.12).toFixed(4)})`;
              host.style.borderRadius = (v * 18).toFixed(1) + 'px';
            }
          } catch (_) { /* noop */ }
          if (springBack.settled) { driver.stop(); resetHost(); }
        });
        return { committed: false, dismissed: false };
      }
      // Complete dismissal: settle down, then hand off to the viewer.
      const from = p;
      const springDown = createSpring(1, { from, stiffness: 260, damping: 26 });
      driver.run((dt) => {
        const v = springDown.step(dt);
        try {
          if (host) {
            host.style.transform = `translateY(${(v * 38).toFixed(2)}px) scale(${(1 - v * 0.12).toFixed(4)})`;
            host.style.borderRadius = (v * 18).toFixed(1) + 'px';
          }
        } catch (_) { /* noop */ }
        if (springDown.settled) {
          driver.stop();
          resetHost();
          haptic();
          if (typeof opts.onDismiss === 'function') opts.onDismiss();
        }
      });
      return { committed: false, dismissed: true };
    }

    /* ---------------- pinch-to-close ---------------- */
    function pinchState() {
      if (pointers.size !== 2) return null;
      const [a, b] = Array.from(pointers.values());
      return Math.hypot(a.x - b.x, a.y - b.y);
    }
    function updatePinch() {
      if (pointers.size !== 2 || !session) return false;
      if (!session.pinchDist) {
        const d = pinchState();
        if (!d || d < 40) return false; // ignore degenerate two-finger taps
        session.pinchDist = d;
        return false;
      }
      const d = pinchState();
      if (!d) return false;
      const ratio = clamp(d / session.pinchDist, 0.5, 1.25);
      try {
        if (opts.host) opts.host.style.transform = `scale(${ratio.toFixed(4)})`;
      } catch (_) { /* noop */ }
      session.pinchRatio = ratio;
      return true;
    }
    function releasePinch() {
      if (!session || !session.pinchDist) return false;
      const ratio = session.pinchRatio || 1;
      const host = opts.host;
      const springBack = createSpring(1, { from: clamp(ratio, 0.5, 1.25), stiffness: 250, damping: 25 });
      const shouldClose = ratio < 0.85;
      driver.run((dt) => {
        const v = springBack.step(dt);
        try { if (host) host.style.transform = `scale(${v.toFixed(4)})`; } catch (_) { /* noop */ }
        if (springBack.settled) {
          driver.stop();
          try { if (host) host.style.transform = ''; } catch (_) { /* noop */ }
          if (shouldClose && typeof opts.onDismiss === 'function') { haptic(); opts.onDismiss(); }
        }
      });
      session.pinchDist = 0;
      return true;
    }

    function destroy() {
      destroyed = true;
      try { driver.stop(); } catch (_) { /* noop */ }
      if (pendingReadinessTimer) { clearTimeout(pendingReadinessTimer); pendingReadinessTimer = null; }
      teardownOverlay();
      session = null;
      settling = null;
      pointers.clear();
      dismissSession = null;
      try { if (opts.host) { opts.host.style.transform = ''; opts.host.style.borderRadius = ''; } } catch (_) { /* noop */ }
    }

    return {
      get transitionToken() { return transitionToken; },
      get previewing() { return !!(overlay && !overlay.destroyed); },
      get settling() { return !!settling; },
      get sessionAxis() { return session ? session.axis : null; },
      get sessionDebug() {
        return session ? { id: session.pointerId, startX: session.startX, startY: session.startY, axis: session.axis, blocked: !!session.blocked, swipeCanceled: !!session.swipeCanceled } : null;
      },
      beginGesture,
      moveGesture,
      releaseGesture,
      cancelGesture,
      openShared,
      verticalMove,
      verticalRelease,
      updatePinch,
      releasePinch,
      addPointer(id, x, y) { pointers.set(id, { x, y }); },
      removePointer(id) {
        pointers.delete(id);
        if (session && session.pinchDist && pointers.size < 2) {
          return releasePinch();
        }
        return false;
      },
      hardStop,
      destroy
    };
  }

  /* ------------------------------------------------------------------ *
   * Settings sheet (live previews, reset, account-scoped persistence)
   * ------------------------------------------------------------------ */
  const STYLE_LABELS = {
    'classic': 'Classic',
    'cube': 'Interactive 3D Cube',
    'carousel': '3D Carousel',
    'depth-zoom': 'Depth Zoom',
    'page-curl': 'Page Curl',
    'parallax': 'Cinematic Parallax',
    'motion-blur': 'Motion Blur',
    'portal': 'Portal',
    'shutter': '3D Shutter',
    'liquid-morph': 'Liquid Morph',
    'split-reveal': 'Split Reveal',
    'orbit': '3D Orbit',
    'minimal': 'Minimal Motion'
  };

  function openSettings(config) {
    const cfg = config || {};
    const doc = cfg.document || (typeof document !== 'undefined' ? document : null);
    const win = cfg.window || (typeof window !== 'undefined' ? window : null);
    if (!doc || !doc.body) return null;
    injectStyles(doc);
    closeSettings(cfg);
    const userId = cfg.userId || 'anonymous';
    let settings = getSettings(userId, cfg.storage);
    let reducedChoice = settings.reducedMotion;

    const sheet = doc.createElement('div');
    sheet.className = 'smx-sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', 'Story motion settings');
    const panel = doc.createElement('div');
    panel.className = 'smx-sheet-panel';
    sheet.appendChild(panel);

    const render = () => {
      panel.replaceChildren();
      const title = doc.createElement('h2');
      title.textContent = 'Story motion';
      const sub = doc.createElement('p');
      sub.className = 'smx-sub';
      sub.textContent = 'Applies to Story and Highlight navigation on this account.';
      panel.appendChild(title);
      panel.appendChild(sub);

      const fieldset = doc.createElement('fieldset');
      const legend = doc.createElement('legend');
      legend.textContent = 'Transition style';
      fieldset.appendChild(legend);
      STYLE_IDS.forEach((id) => {
        const label = doc.createElement('label');
        label.className = 'smx-opt' + (settings.style === id ? ' is-on' : '');
        const input = doc.createElement('input');
        input.type = 'radio';
        input.name = 'smx-style';
        input.value = id;
        input.checked = settings.style === id;
        input.addEventListener('change', () => {
          settings = saveSettings(userId, Object.assign({}, settings, { style: id }), cfg.storage);
          render();
          if (cfg.onchange) cfg.onchange(settings);
        });
        const text = doc.createElement('span');
        text.textContent = STYLE_LABELS[id] || id;
        label.appendChild(input);
        label.appendChild(text);
        if (id !== 'classic' && id !== 'minimal') {
          const preview = doc.createElement('span');
          preview.className = 'smx-preview';
          preview.setAttribute('aria-hidden', 'true');
          const a = doc.createElement('i');
          const b = doc.createElement('i');
          preview.appendChild(a);
          preview.appendChild(b);
          label.appendChild(preview);
          if (settings.style === id && !resolveReduced({ reducedMotion: reducedChoice }, win)) startPreview(preview, a, b, id);
        }
        fieldset.appendChild(label);
      });
      panel.appendChild(fieldset);

      const motionRow = doc.createElement('div');
      motionRow.className = 'smx-row';
      const motionLabel = doc.createElement('span');
      motionLabel.textContent = 'Reduced motion';
      const select = doc.createElement('select');
      select.setAttribute('aria-label', 'Reduced motion');
      [['system', 'System'], ['on', 'Always reduce'], ['off', 'Never reduce']].forEach(([value, text]) => {
        const option = doc.createElement('option');
        option.value = value;
        option.textContent = text;
        if (reducedChoice === value) option.selected = true;
        select.appendChild(option);
      });
      select.addEventListener('change', () => {
        reducedChoice = select.value;
        settings = saveSettings(userId, Object.assign({}, settings, { reducedMotion: reducedChoice }), cfg.storage);
        if (cfg.onchange) cfg.onchange(settings);
      });
      motionRow.appendChild(motionLabel);
      motionRow.appendChild(select);
      panel.appendChild(motionRow);

      const hapticRow = doc.createElement('div');
      hapticRow.className = 'smx-row';
      const hapticLabel = doc.createElement('span');
      hapticLabel.textContent = 'Haptics on commit';
      const hapticToggle = doc.createElement('input');
      hapticToggle.type = 'checkbox';
      hapticToggle.setAttribute('aria-label', 'Haptics on commit');
      hapticToggle.checked = settings.haptics;
      hapticToggle.addEventListener('change', () => {
        settings = saveSettings(userId, Object.assign({}, settings, { haptics: hapticToggle.checked }), cfg.storage);
        if (cfg.onchange) cfg.onchange(settings);
      });
      hapticRow.appendChild(hapticLabel);
      hapticRow.appendChild(hapticToggle);
      panel.appendChild(hapticRow);

      const actions = doc.createElement('div');
      actions.className = 'smx-actions';
      const reset = doc.createElement('button');
      reset.type = 'button';
      reset.textContent = 'Reset to default';
      reset.addEventListener('click', () => {
        settings = resetSettings(userId, cfg.storage);
        reducedChoice = settings.reducedMotion;
        render();
        if (cfg.onchange) cfg.onchange(settings);
      });
      const close = doc.createElement('button');
      close.type = 'button';
      close.className = 'smx-primary';
      close.textContent = 'Done';
      close.setAttribute('data-smx-close', 'true');
      close.addEventListener('click', () => closeSettings(cfg));
      actions.appendChild(reset);
      actions.appendChild(close);
      panel.appendChild(actions);

      const hint = doc.createElement('p');
      hint.className = 'smx-hint';
      hint.textContent = 'Live preview plays on selection. Reduced motion overrides decorative animation system-wide.';
      panel.appendChild(hint);

      // Keep focus on the active choice across re-renders so keyboard users
      // (and Escape) always operate inside the sheet.
      const active = panel.querySelector('input:checked');
      if (active && active.focus) { try { active.focus({ preventScroll: true }); } catch (_) { try { active.focus(); } catch (_) { /* noop */ } } }
    };

    let previewTimer = 0;
    function stopPreview() {
      if (previewTimer) {
        if (win && typeof win.cancelAnimationFrame === 'function') win.cancelAnimationFrame(previewTimer);
        else clearInterval(previewTimer);
        previewTimer = 0;
      }
    }
    function startPreview(box, a, b, style) {
      stopPreview();
      if (reducedChoice === 'on' || resolveReduced({ reducedMotion: reducedChoice }, win)) return;
      let start = null;
      const step = (stamp) => {
        if (!box.isConnected) { previewTimer = 0; return; }
        if (start === null) start = stamp;
        const cycle = ((stamp - start) % 2200) / 2200;
        const p = cycle < 0.5 ? cycle * 2 : (1 - cycle) * 2;
        const spec = styleTransform(style, p, 1);
        applySurfaceTransform(a, spec, 'from');
        applySurfaceTransform(b, spec, 'to');
        if (win && typeof win.requestAnimationFrame === 'function') previewTimer = win.requestAnimationFrame(step);
        else previewTimer = setTimeout(() => step(Date.now()), 32);
      };
      if (win && typeof win.requestAnimationFrame === 'function') previewTimer = win.requestAnimationFrame(step);
      else previewTimer = setTimeout(() => step(Date.now()), 32);
    }

    render();
    sheet.addEventListener('click', (event) => {
      if (event.target === sheet) closeSettings(cfg);
      if (event.target && event.target.closest && event.target.closest('[data-smx-close]')) closeSettings(cfg);
    });
    // Mount inside the hosting viewer dialog when provided: modal dialogs make
    // outside content inert, so the sheet must live in the modal subtree for
    // focus and Escape to behave.
    sheet.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        event.preventDefault();
        closeSettings(cfg);
      }
    });
    (cfg.host && cfg.host.appendChild ? cfg.host : doc.body).appendChild(sheet);
    const active = sheet.querySelector('input:checked');
    if (active && active.focus) try { active.focus(); } catch (_) { /* noop */ }
    sheet.__smxStopPreview = stopPreview;
    return sheet;
  }

  function closeSettings(config) {
    const cfg = config || {};
    const doc = cfg.document || (typeof document !== 'undefined' ? document : null);
    if (!doc) return;
    const existing = doc.querySelector ? doc.querySelectorAll('.smx-sheet') : [];
    for (let i = 0; i < existing.length; i++) {
      try {
        if (existing[i].__smxStopPreview) existing[i].__smxStopPreview();
        existing[i].remove();
      } catch (_) { /* noop */ }
    }
  }

  function ambientColor(img) {
    // Best-effort dominant colour: returns null when the canvas cannot read
    // the pixel (cross-origin, decode failure) — callers keep their fallback.
    try {
      if (!img || !img.complete || !img.naturalWidth) return null;
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return `rgb(${data[0]}, ${data[1]}, ${data[2]})`;
    } catch (_) {
      return null;
    }
  }

  return {
    version: VERSION,
    STYLE_IDS,
    TRANSITION_STYLES,
    STYLE_LABELS,
    DEFAULT_SETTINGS,
    createController,
    styleTransform,
    createSpring,
    createVelocityTracker,
    rubberband,
    progressFromDelta,
    clamp,
    getSettings,
    saveSettings,
    resetSettings,
    storageKey,
    validateSettings,
    resolveReduced,
    effectiveStyle,
    systemReducedMotion,
    injectStyles,
    openSettings,
    closeSettings,
    ambientColor,
    snapshotSurface
  };
});
