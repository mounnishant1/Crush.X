/* CrushX Unified Editor — premium touch-first UI shell.
 * One editor surface for all entry points: edge-to-edge stage, transport,
 * virtualized multitrack timeline with pointer-owned gestures, quick tool
 * rail, advanced track controls, adjustment sheet, honest export planning
 * and local draft save. Depends only on the editor core modules.
 */
(function(root, factory) {
  'use strict';
  const api = factory(typeof module === 'object' && module.exports ? require('./index.cjs') : (root && root.CrushXEditor),
    typeof module === 'object' && module.exports ? require('./adjustments.cjs') : (root && root.CrushXColorEngine),
    typeof module === 'object' && module.exports ? require('./export-plan.cjs') : (root && root.CrushXExportPlan),
    typeof module === 'object' && module.exports ? require('./clock.cjs') : (root && root.CrushXEditorClock));
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXEditorUI = api;
})(typeof window !== 'undefined' ? window : null, function(editorMod, colorMod, exportMod, clockMod) {
  'use strict';

  const DRAFT_PREFIX = 'cx-editor-draft:';
  const MIN_PX_PER_FRAME = 0.4;
  const MAX_PX_PER_FRAME = 40;
  const ENTRY_LABELS = Object.freeze({
    camera: 'Camera Edit', selfie: 'Selfie Edit', snap: 'Snap Editor', story: 'Story Editor',
    reel: 'Reel Editor', feed: 'Post Editor', carousel: 'Carousel Editor', gallery: 'Gallery Editor',
    chat: 'Chat Media Editor', profile: 'Profile Photo Editor', profileCover: 'Profile Cover Editor',
    highlightCover: 'Highlight Cover Editor', avatar: 'Avatar Studio Edit', lens: 'Lens Capture Edit',
    liveReplay: 'Live Replay Editor', callRecording: 'Call Recording Editor', aura: 'AURA-X Editor',
    draft: 'Draft Editor', template: 'Template Editor', published: 'Published Content Editor'
  });
  const ENTRY_PRIMARY_KIND = Object.freeze({
    camera: 'video', selfie: 'image', snap: 'image', story: 'image', reel: 'video', feed: 'image',
    carousel: 'image', gallery: 'image', chat: 'image', profile: 'image', profileCover: 'image',
    highlightCover: 'image', avatar: 'image', lens: 'image', liveReplay: 'video',
    callRecording: 'audio', aura: 'video', draft: 'video', template: 'video', published: 'video'
  });

  /* ---------- pure helpers (unit-tested) ---------- */

  function formatTimecode(frames, fps) {
    if (!Number.isInteger(frames) || frames < 0 || !Number.isInteger(fps) || fps < 1) return '0:00.00';
    const totalSeconds = Math.floor(frames / fps);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    const hundredths = Math.floor(((frames % fps) / fps) * 100);
    return `${minutes}:${String(seconds).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
  }

  function layoutClip(clip, pxPerFrame) {
    if (!clip || !Number.isFinite(pxPerFrame) || pxPerFrame <= 0) return { left: 0, width: 0 };
    return {
      left: clip.startFrame * pxPerFrame,
      width: Math.max(6, clip.durationFrames * pxPerFrame)
    };
  }

  function frameFromX(x, pxPerFrame) {
    if (!Number.isFinite(x) || !Number.isFinite(pxPerFrame) || pxPerFrame <= 0) return 0;
    return Math.max(0, Math.round(x / pxPerFrame));
  }

  function clampZoom(pxPerFrame) {
    if (!Number.isFinite(pxPerFrame)) return 4;
    return Math.min(MAX_PX_PER_FRAME, Math.max(MIN_PX_PER_FRAME, pxPerFrame));
  }

  function entryLabel(entryPoint) {
    return ENTRY_LABELS[entryPoint] || 'Editor';
  }

  function planSummaryLines(plan) {
    if (!plan) return [];
    const lines = [];
    lines.push(`Destination: ${plan.destination}`);
    if (plan.kind === 'video') {
      lines.push(`Video: ${plan.width}×${plan.height} · ${plan.fps} fps · ${plan.codec.toUpperCase()}${plan.hdr ? ' · HDR' : ''}`);
      lines.push(`Audio: ${plan.hasAudio ? 'included' : 'none'}`);
    } else {
      lines.push(`Image: ${plan.width}×${plan.height} · ${(plan.imageFormat || '').toUpperCase()}`);
    }
    lines.push(`Duration: ${plan.durationSeconds.toFixed(2)} s (${plan.durationFrames} frames)`);
    lines.push(`Estimated size: ${formatBytes(plan.estimatedBytes)}`);
    lines.push(`Encoder: ${plan.hardwareEncode ? 'hardware (when available)' : 'software'} · deterministic plan`);
    return lines;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function initialTrackKinds(entryPoint) {
    const primary = ENTRY_PRIMARY_KIND[entryPoint] || 'video';
    if (primary === 'audio') return ['audio', 'voiceover'];
    if (primary === 'image') return ['video', 'text'];
    return ['video', 'audio', 'text'];
  }

  function clipColor(clip) {
    const kind = clip.kind || 'media';
    if (kind === 'text') return '#7a55b8';
    if (kind === 'sticker') return '#b8557f';
    if (kind === 'audio' || kind === 'voiceover') return '#227a5f';
    if (kind === 'adjustment' || kind === 'effect' || kind === 'color') return '#8a6a25';
    if (kind === 'nested' || kind === 'overlay') return '#3d6a9a';
    let h = 0;
    const key = String(clip.mediaId || clip.id || 'm');
    for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) >>> 0;
    const hue = h % 360;
    return `hsl(${hue}, 42%, 38%)`;
  }

  function sanitizeName(name) {
    return String(name || '').replace(/[^\w .-]/g, '').slice(0, 60) || 'Untitled';
  }

  /* ---------- active UI instance ---------- */

  let active = null;

  function isOpen() { return !!active; }

  function openEditor(entryPoint, options = {}) {
    if (active) { active.root.focus?.(); return active; }
    if (!editorMod) throw new Error('editor core not loaded');
    if (!Object.keys(ENTRY_LABELS).includes(entryPoint)) throw new Error(`unknown entry point ${entryPoint}`);
    const doc = options.document || (typeof document !== 'undefined' ? document : null);
    if (!doc) throw new Error('no document');

    let accountId = '';
    try { accountId = String((options.getState && options.getState().currentUserId) || ''); } catch { /* defaults */ }

    const session = editorMod.createEditor({
      accountId,
      name: options.name || entryLabel(entryPoint),
      entryPoint,
      fps: options.fps || 30,
      width: options.width || 1080,
      height: options.height || 1920,
      now: options.now
    });

    const ui = {
      entryPoint,
      session,
      doc,
      savedRevision: 0,
      selectedClipId: null,
      advanced: false,
      pxPerFrame: options.pxPerFrame || 4,
      previewAdjustments: null,
      raf: 0,
      toastTimer: 0,
      scrubbing: false,
      drag: null,
      pointers: new Map(),
      pinchStart: null,
      root: null,
      canvas: null,
      draftKey: DRAFT_PREFIX + entryPoint + ':' + session.project.id
    };

    buildDom(ui);
    seedFromOptions(ui, options);
    bindEvents(ui);
    redraw(ui);
    doc.documentElement.style.overflow = 'hidden';
    active = ui;
    return ui;
  }

  function seedFromOptions(ui, options) {
    const project = ui.session.project;
    // ensure tracks
    for (const kind of initialTrackKinds(ui.entryPoint)) {
      if (!project.tracks.some(t => t.kind === kind)) ui.session.addTrack(kind, kind[0].toUpperCase() + kind.slice(1));
    }
    const media = options.media;
    if (media && media.uri) {
      const type = media.type || (/audio\//.test(media.type || '') ? 'audio' : 'image');
      const durationFrames = Number.isInteger(media.durationFrames) && media.durationFrames > 0
        ? media.durationFrames
        : (type === 'image' ? 150 : 150);
      ui.session.execute('media.add', { ref: { id: media.id || `m_${Date.now().toString(36)}`, type: type === 'video' ? 'video' : type === 'audio' ? 'audio' : 'image', uri: media.uri, durationFrames } });
      const trackKind = type === 'audio' ? 'audio' : 'video';
      let track = project.tracks.find(t => t.kind === trackKind);
      if (!track) { ui.session.addTrack(trackKind); track = ui.session.project.tracks.find(t => t.kind === trackKind); }
      const clipId = `clip_${Date.now().toString(36)}`;
      ui.session.addClip(track.id, {
        kind: type === 'image' ? 'media' : type === 'audio' ? 'audio' : 'media',
        startFrame: 0,
        durationFrames,
        mediaId: media.id || `m_${Date.now().toString(36)}`,
        id: clipId,
        label: sanitizeName(media.label || 'Media')
      });
      ui.selectedClipId = clipId;
    }
    if (options.durationFrames) ui.session.clock.setDuration(Math.max(ui.session.project.durationFrames, options.durationFrames));
    ui.savedRevision = ui.session.revision;
    refreshButtons(ui);
  }

  /* ---------- DOM ---------- */

  function buildDom(ui) {
    const doc = ui.doc;
    const root = doc.createElement('div');
    root.className = 'cx-editor';
    root.id = 'cx-editor';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', entryLabel(ui.entryPoint));
    root.dataset.entryPoint = ui.entryPoint;
    root.tabIndex = -1;
    root.innerHTML = `
      <header class="cx-ed-top">
        <button type="button" data-cx-ed-close aria-label="Close editor">${'✕'}</button>
        <span class="cx-ed-title">${escapeHtml(entryLabel(ui.entryPoint))}</span>
        <button type="button" data-cx-ed-undo aria-label="Undo" disabled>↶</button>
        <button type="button" data-cx-ed-redo aria-label="Redo" disabled>↷</button>
        <button type="button" class="cx-ed-pill" data-cx-ed-mode aria-pressed="false" aria-label="Toggle advanced tools">Quick</button>
        <button type="button" class="cx-ed-pill" data-cx-ed-save aria-label="Save draft locally">Save</button>
      </header>
      <div class="cx-ed-stage" data-cx-ed-stage>
        <canvas data-cx-ed-canvas width="${ui.session.project.width}" height="${ui.session.project.height}"
          aria-label="Composition preview"></canvas>
        <p class="cx-ed-hint" data-cx-ed-hint>Add media or text to start editing · everything stays on this device</p>
      </div>
      <div class="cx-ed-transport">
        <button type="button" data-cx-ed-play aria-label="Play">▶</button>
        <span class="cx-ed-time" data-cx-ed-time aria-live="off">0:00.00 / 0:00.00</span>
        <div class="cx-ed-scrub" data-cx-ed-scrub role="slider" tabindex="0"
          aria-label="Playhead scrubber" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0">
          <div class="cx-ed-scrub-rail"></div>
          <div class="cx-ed-scrub-fill" data-cx-ed-scrub-fill style="width:0%"></div>
          <div class="cx-ed-scrub-head" data-cx-ed-scrub-head style="left:0%"></div>
        </div>
        <button type="button" data-cx-ed-marker aria-label="Add marker at playhead" title="Add marker">◆</button>
      </div>
      <div class="cx-ed-timeline" data-cx-ed-timeline>
        <div class="cx-ed-tracks" data-cx-ed-tracks>
          <div class="cx-ed-lanes" data-cx-ed-lanes></div>
        </div>
        <div class="cx-ed-playhead" data-cx-ed-playhead style="left:92px"></div>
        <p class="cx-ed-empty" data-cx-ed-empty hidden>No clips yet — use the tools below</p>
      </div>
      <nav class="cx-ed-rail" aria-label="Editing tools">
        <button type="button" data-cx-ed-tool="media" aria-label="Import media from this device"><span>＋</span><span>Media</span></button>
        <button type="button" data-cx-ed-tool="text" aria-label="Add text layer"><span>T</span><span>Text</span></button>
        <button type="button" data-cx-ed-tool="split" data-requires-clip aria-label="Split selected clip at playhead" disabled><span>✂</span><span>Split</span></button>
        <button type="button" data-cx-ed-tool="delete" data-requires-clip aria-label="Delete selected clip" disabled><span>🗑</span><span>Delete</span></button>
        <button type="button" data-cx-ed-tool="adjust" aria-label="Color and light adjustments"><span>◐</span><span>Adjust</span></button>
        <button type="button" data-cx-ed-tool="marker" aria-label="Add marker"><span>◆</span><span>Marker</span></button>
        <button type="button" data-cx-ed-tool="export" aria-label="Export plan"><span>⬆</span><span>Export</span></button>
      </nav>
      <input type="file" data-cx-ed-file accept="image/*,video/*,audio/*" hidden>
    `;
    ui.doc.body.append(root);
    ui.root = root;
    ui.canvas = root.querySelector('[data-cx-ed-canvas]');
    ui.tracksEl = root.querySelector('[data-cx-ed-tracks]');
    ui.lanesEl = root.querySelector('[data-cx-ed-lanes]');
    ui.playheadEl = root.querySelector('[data-cx-ed-playhead]');
    ui.emptyEl = root.querySelector('[data-cx-ed-empty]');
    ui.timeEl = root.querySelector('[data-cx-ed-time]');
    ui.scrubEl = root.querySelector('[data-cx-ed-scrub]');
    ui.fileInput = root.querySelector('[data-cx-ed-file]');
    root.focus();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ---------- rendering ---------- */

  function totalFrames(ui) {
    return Math.max(ui.session.project.durationFrames, 1);
  }

  function redrawTimeline(ui) {
    const project = ui.session.project;
    const ppf = ui.pxPerFrame;
    const lanes = ui.lanesEl;
    const selected = ui.selectedClipId;
    const showTrackControls = ui.advanced;
    const parts = [];
    project.tracks.forEach((track, index) => {
      const clips = track.clips.map(clip => {
        const { left, width } = layoutClip(clip, ppf);
        const sel = clip.id === selected ? ' cx-ed-sel' : '';
        const label = escapeHtml(clip.label || (clip.text && clip.text.content) || clip.kind);
        return `<div class="cx-ed-clip${sel}" data-clip-id="${escapeHtml(clip.id)}" data-kind="${escapeHtml(clip.kind)}"
          style="left:${left}px;width:${width}px;background:${clipColor(clip)}"
          role="button" tabindex="0" aria-label="Clip ${label}, starts at frame ${clip.startFrame}, ${clip.durationFrames} frames"
          aria-pressed="${clip.id === selected}">
          <span class="cx-ed-handle" data-edge="in" aria-hidden="true"></span>
          ${escapeHtml(label)}
          <span class="cx-ed-handle" data-edge="out" aria-hidden="true"></span>
        </div>`;
      }).join('');
      const controls = showTrackControls ? `
        <button type="button" data-track-act="lock" data-track-id="${escapeHtml(track.id)}"
          aria-pressed="${track.locked}" aria-label="${track.locked ? 'Unlock' : 'Lock'} track ${escapeHTML(track.name)}">${track.locked ? '🔒' : '🔓'}</button>
        <button type="button" data-track-act="mute" data-track-id="${escapeHtml(track.id)}"
          aria-pressed="${track.muted}" aria-label="${track.muted ? 'Unmute' : 'Mute'} track ${escapeHTML(track.name)}">M</button>
        <button type="button" data-track-act="solo" data-track-id="${escapeHtml(track.id)}"
          aria-pressed="${track.solo}" aria-label="Solo track ${escapeHTML(track.name)}">S</button>
        <button type="button" data-track-act="hide" data-track-id="${escapeHtml(track.id)}"
          aria-pressed="${track.hidden}" aria-label="${track.hidden ? 'Show' : 'Hide'} track ${escapeHTML(track.name)}">${track.hidden ? '👁‍🗨' : '👁'}</button>` : '';
      parts.push(`<div class="cx-ed-row" data-track-row="${escapeHtml(track.id)}" data-track-index="${index}">
        <div class="cx-ed-row-head">
          <span class="cx-ed-track-name" title="${escapeHtml(track.name)}">${escapeHtml(track.name || track.kind)}</span>
          ${controls}
        </div>
        <div class="cx-ed-lane" data-lane-track="${escapeHtml(track.id)}">${clips}</div>
      </div>`);
    });
    lanes.style.width = `${Math.max(1, totalFrames(ui) * ppf + 240)}px`;
    lanes.innerHTML = parts.join('');
    ui.emptyEl.hidden = project.tracks.every(t => t.clips.length === 0);
    updatePlayhead(ui);
  }

  function updatePlayhead(ui) {
    const frame = ui.session.clock.playheadFrames;
    const x = 92 + frame * ui.pxPerFrame - ui.tracksEl.scrollLeft;
    ui.playheadEl.style.left = `${x}px`;
    ui.playheadEl.hidden = x < 90; // keep the gutter clean while scrolled
    const ratio = frame / totalFrames(ui);
    ui.root.querySelector('[data-cx-ed-scrub-fill]').style.width = `${Math.min(100, ratio * 100)}%`;
    ui.root.querySelector('[data-cx-ed-scrub-head]').style.left = `${Math.min(100, ratio * 100)}%`;
    ui.scrubEl.setAttribute('aria-valuemax', String(totalFrames(ui)));
    ui.scrubEl.setAttribute('aria-valuenow', String(frame));
    ui.timeEl.textContent = `${formatTimecode(frame, ui.session.project.fps)} / ${formatTimecode(totalFrames(ui), ui.session.project.fps)}`;
  }

  function drawStage(ui) {
    const canvas = ui.canvas;
    if (!canvas) return;
    const project = ui.session.project;
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return;
    if (canvas.width !== project.width) canvas.width = project.width;
    if (canvas.height !== project.height) canvas.height = project.height;
    const params = ui.previewAdjustments || project.adjustments;
    const w = canvas.width;
    const h = canvas.height;

    // Base color through the real adjustment pipeline (preview math == export math).
    const base = colorMod.renderPixel(params, { x: w >> 1, y: h >> 1, width: w, height: h, seed: 7 }, [0.07, 0.07, 0.10]);
    ctx.fillStyle = `rgb(${Math.round(base[0] * 255)},${Math.round(base[1] * 255)},${Math.round(base[2] * 255)})`;
    ctx.fillRect(0, 0, w, h);

    // Vignette using the same factor as export.
    const vig = colorMod.vignetteFactor(params, 0, 0);
    if (vig < 1 || (params.vignette || 0) !== 0) {
      const grad = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
      const corner = colorMod.vignetteFactor(params, 1, 1);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0,0,0,${(1 - corner).toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    const layers = ui.session.scheduleAt(ui.session.clock.playheadFrames);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const layer of layers) {
      const clip = layer.clip;
      const t = clip.transform || { x: 0, y: 0, scale: 1, rotation: 0 };
      ctx.save();
      ctx.translate(w / 2 + (t.x || 0) * w, h / 2 + (t.y || 0) * h);
      ctx.rotate(((t.rotation || 0) * Math.PI) / 180);
      ctx.scale(t.scale || 1, t.scale || 1);
      ctx.globalAlpha = Math.max(0, Math.min(1, clip.opacity == null ? 1 : clip.opacity));
      if (clip.kind === 'text' && clip.text && clip.text.content) {
        const size = Math.round((clip.text.size || 64) * (w / 1080));
        ctx.font = `${clip.text.weight || 700} ${size}px ${clip.text.font || 'system-ui, sans-serif'}`;
        ctx.fillStyle = clip.text.color || '#ffffff';
        if (clip.text.stroke) { ctx.lineWidth = Math.max(2, size / 16); ctx.strokeStyle = clip.text.stroke; ctx.strokeText(String(clip.text.content), 0, 0); }
        ctx.fillText(String(clip.text.content), 0, 0);
      } else if (clip.kind === 'media' || clip.kind === 'video' || clip.kind === 'audio' || clip.kind === 'voiceover') {
        const bw = w * 0.86;
        const bh = clip.kind === 'media' ? h * 0.5 : h * 0.12;
        ctx.fillStyle = clipColor(clip);
        const r = Math.min(24, bh / 4);
        roundRect(ctx, -bw / 2, -bh / 2, bw, bh, r);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.font = `600 ${Math.max(16, Math.round(28 * (w / 1080)))}px system-ui, sans-serif`;
        ctx.fillText(clip.label || (clip.kind === 'audio' || clip.kind === 'voiceover' ? 'Audio' : 'Media'), 0, 0);
      } else if (clip.kind === 'sticker' && clip.sticker && clip.sticker.emoji) {
        ctx.font = `${Math.round(h * 0.18)}px system-ui, sans-serif`;
        ctx.fillText(String(clip.sticker.emoji), 0, 0);
      } else {
        ctx.fillStyle = clipColor(clip);
        roundRect(ctx, -w * 0.3, -h * 0.08, w * 0.6, h * 0.16, 18);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = `600 ${Math.max(14, Math.round(26 * (w / 1080)))}px system-ui, sans-serif`;
        ctx.fillText(clip.label || clip.kind, 0, 0);
      }
      ctx.restore();
    }
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function redraw(ui) {
    redrawTimeline(ui);
    drawStage(ui);
    updatePlayhead(ui);
    refreshButtons(ui);
    const hint = ui.root.querySelector('[data-cx-ed-hint]');
    if (hint) hint.hidden = ui.session.project.tracks.some(t => t.clips.length > 0);
  }

  function refreshButtons(ui) {
    const undo = ui.root.querySelector('[data-cx-ed-undo]');
    const redo = ui.root.querySelector('[data-cx-ed-redo]');
    undo.disabled = !ui.session.canUndo;
    redo.disabled = !ui.session.canRedo;
    const hasClip = !!ui.selectedClipId;
    ui.root.querySelectorAll('[data-requires-clip]').forEach(b => { b.disabled = !hasClip; });
  }

  /* ---------- playback ---------- */

  function tickLoop(ui) {
    if (!active || active !== ui) return;
    if (ui.session.clock.playing) {
      ui.session.clock.tick(performance.now());
      drawStage(ui);
      updatePlayhead(ui);
      keepPlayheadVisible(ui);
      ui.raf = requestAnimationFrame(() => tickLoop(ui));
    } else {
      ui.raf = 0;
      const play = ui.root.querySelector('[data-cx-ed-play]');
      play.textContent = '▶';
      play.setAttribute('aria-label', 'Play');
      drawStage(ui);
      updatePlayhead(ui);
    }
  }

  function togglePlay(ui) {
    const clock = ui.session.clock;
    const play = ui.root.querySelector('[data-cx-ed-play]');
    if (clock.playing) {
      clock.pause();
      play.textContent = '▶';
      play.setAttribute('aria-label', 'Play');
    } else {
      clock.play();
      play.textContent = '❚❚';
      play.setAttribute('aria-label', 'Pause');
      if (!ui.raf) {
        clock.tick(performance.now());
        ui.raf = requestAnimationFrame(() => tickLoop(ui));
      }
    }
  }

  function keepPlayheadVisible(ui) {
    const x = ui.session.clock.playheadFrames * ui.pxPerFrame;
    const view = ui.tracksEl.scrollLeft;
    const width = ui.tracksEl.clientWidth - 92;
    if (x < view + 24 || x > view + width - 48) {
      ui.tracksEl.scrollLeft = Math.max(0, x - width / 2);
    }
  }

  function seek(ui, frame, { snap = true } = {}) {
    const clamped = Math.max(0, Math.min(totalFrames(ui), frame));
    const finalFrame = snap ? ui.session.snapFrame(Math.round(clamped), { thresholdFrames: Math.max(1, Math.round(6 * (4 / ui.pxPerFrame))), includePlayhead: null }) : Math.round(clamped);
    ui.session.clock.seek(Math.max(0, Math.min(totalFrames(ui), finalFrame)));
    drawStage(ui);
    updatePlayhead(ui);
    keepPlayheadVisible(ui);
  }

  /* ---------- events ---------- */

  function bindEvents(ui) {
    const root = ui.root;

    root.addEventListener('click', (event) => {
      const target = event.target.closest('button, [data-clip-id]');
      if (!target || !root.contains(target)) return;
      if (target.matches('[data-cx-ed-close]')) return maybeClose(ui);
      if (target.matches('[data-cx-ed-undo]')) { ui.session.undo(); onProjectChange(ui); return; }
      if (target.matches('[data-cx-ed-redo]')) { ui.session.redo(); onProjectChange(ui); return; }
      if (target.matches('[data-cx-ed-mode]')) return toggleMode(ui);
      if (target.matches('[data-cx-ed-save]')) return saveDraft(ui);
      if (target.matches('[data-cx-ed-play]')) return togglePlay(ui);
      if (target.matches('[data-cx-ed-marker]')) { ui.session.execute('marker.add', { frame: ui.session.clock.playheadFrames, type: 'marker' }); onProjectChange(ui); toast(ui, 'Marker added'); return; }
      if (target.matches('[data-track-act]')) return trackAction(ui, target);
      if (target.matches('[data-cx-ed-tool]')) return toolAction(ui, target.dataset.cxEdTool);
      if (target.matches('[data-clip-id]') && !ui.drag?.moved) {
        selectClip(ui, target.dataset.clipId);
      }
    });

    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); maybeClose(ui); return; }
      if (event.target.matches('input, textarea, select')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) ui.session.redo(); else ui.session.undo();
        onProjectChange(ui);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); ui.session.redo(); onProjectChange(ui); return; }
      if (event.key === ' ') { event.preventDefault(); togglePlay(ui); return; }
      if ((event.key === 'Delete' || event.key === 'Backspace') && ui.selectedClipId) {
        event.preventDefault();
        deleteSelected(ui);
        return;
      }
      if (event.key === 's' && ui.selectedClipId && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        splitSelected(ui);
      }
    });

    /* scrub bar: immediate pointer-owned seeking */
    const scrub = ui.scrubEl;
    scrub.addEventListener('pointerdown', (event) => {
      scrub.setPointerCapture(event.pointerId);
      ui.scrubbing = true;
      seekFromScrub(ui, event);
    });
    scrub.addEventListener('pointermove', (event) => { if (ui.scrubbing) seekFromScrub(ui, event); });
    const endScrub = () => { ui.scrubbing = false; };
    scrub.addEventListener('pointerup', endScrub);
    scrub.addEventListener('pointercancel', endScrub);
    scrub.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? ui.session.project.fps : 1;
      if (event.key === 'ArrowRight') { event.preventDefault(); seek(ui, ui.session.clock.playheadFrames + step, { snap: false }); }
      if (event.key === 'ArrowLeft') { event.preventDefault(); seek(ui, ui.session.clock.playheadFrames - step, { snap: false }); }
      if (event.key === 'Home') { event.preventDefault(); seek(ui, 0, { snap: false }); }
      if (event.key === 'End') { event.preventDefault(); seek(ui, totalFrames(ui), { snap: false }); }
    });

    /* timeline: trim / move / pan / pinch — explicit pointer ownership */
    const timeline = root.querySelector('[data-cx-ed-timeline]');
    timeline.addEventListener('pointerdown', (event) => onTimelinePointerDown(ui, event));
    timeline.addEventListener('pointermove', (event) => onTimelinePointerMove(ui, event));
    timeline.addEventListener('pointerup', (event) => onTimelinePointerUp(ui, event));
    timeline.addEventListener('pointercancel', (event) => onTimelinePointerUp(ui, event));
    timeline.addEventListener('wheel', (event) => {
      if (!event.ctrlKey && Math.abs(event.deltaY) < 2) return;
      event.preventDefault();
      zoomAt(ui, event.clientX, event.deltaY < 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });

    ui.tracksEl.addEventListener('scroll', () => updatePlayhead(ui), { passive: true });

    ui.fileInput.addEventListener('change', () => onFilePicked(ui));

    ui.session.onChange(() => { /* history changes flow through onProjectChange */ });
  }

  function seekFromScrub(ui, event) {
    const rect = ui.scrubEl.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    seek(ui, Math.round(ratio * totalFrames(ui)), { snap: false });
  }

  function onProjectChange(ui) {
    ui.session.clock.setDuration(ui.session.project.durationFrames);
    redraw(ui);
  }

  function selectClip(ui, clipId) {
    ui.selectedClipId = ui.selectedClipId === clipId ? null : clipId;
    redrawTimeline(ui);
    refreshButtons(ui);
  }

  function findClipTrack(project, clipId) {
    for (const track of project.tracks) {
      const clip = track.clips.find(c => c.id === clipId);
      if (clip) return { track, clip };
    }
    return null;
  }

  function splitSelected(ui) {
    if (!ui.selectedClipId) return;
    const found = findClipTrack(ui.session.project, ui.selectedClipId);
    if (!found) return;
    const playhead = ui.session.clock.playheadFrames;
    const { track, clip } = found;
    if (playhead <= clip.startFrame || playhead >= clip.startFrame + clip.durationFrames) {
      toast(ui, 'Move the playhead inside the selected clip to split');
      return;
    }
    try {
      ui.session.splitClip(clip.id, playhead);
      onProjectChange(ui);
      toast(ui, 'Split at playhead');
    } catch (error) {
      toast(ui, error.message || 'Split failed');
    }
  }

  function deleteSelected(ui) {
    if (!ui.selectedClipId) return;
    try {
      ui.session.removeClip(ui.selectedClipId, false);
      ui.selectedClipId = null;
      onProjectChange(ui);
      toast(ui, 'Clip removed · undo available');
    } catch (error) {
      toast(ui, error.message || 'Delete failed');
    }
  }

  function toggleMode(ui) {
    ui.advanced = !ui.advanced;
    const btn = ui.root.querySelector('[data-cx-ed-mode]');
    btn.setAttribute('aria-pressed', String(ui.advanced));
    btn.textContent = ui.advanced ? 'Advanced' : 'Quick';
    ui.root.querySelector('[data-cx-ed-timeline]').classList.toggle('cx-ed-adv', ui.advanced);
    redrawTimeline(ui);
  }

  function trackAction(ui, button) {
    const act = button.dataset.trackAct;
    const trackId = button.dataset.trackId;
    const track = ui.session.project.tracks.find(t => t.id === trackId);
    if (!track) return;
    const patch = act === 'lock' ? { locked: !track.locked }
      : act === 'mute' ? { muted: !track.muted }
      : act === 'solo' ? { solo: !track.solo }
      : { hidden: !track.hidden };
    ui.session.execute('track.update', { trackId, ...patch });
    onProjectChange(ui);
  }

  /* ---------- pointer gestures on the timeline ---------- */

  function onTimelinePointerDown(ui, event) {
    if (event.button != null && event.button !== 0) return;
    ui.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (ui.pointers.size === 2) {
      beginPinch(ui);
      return;
    }
    const handle = event.target.closest('.cx-ed-handle');
    const clipEl = event.target.closest('[data-clip-id]');
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);

    if (handle && clipEl) {
      const found = findClipTrack(ui.session.project, clipEl.dataset.clipId);
      if (!found || found.track.locked) return;
      ui.drag = {
        kind: 'trim',
        edge: handle.dataset.edge,
        clipId: found.clip.id,
        startClientX: event.clientX,
        origStart: found.clip.startFrame,
        origDur: found.clip.durationFrames,
        origSourceIn: found.clip.sourceIn,
        moved: false,
        el: clipEl
      };
      event.preventDefault();
      return;
    }
    if (clipEl) {
      const found = findClipTrack(ui.session.project, clipEl.dataset.clipId);
      ui.drag = {
        kind: 'move',
        clipId: clipEl.dataset.clipId,
        startClientX: event.clientX,
        origStart: found ? found.clip.startFrame : 0,
        moved: false,
        el: clipEl,
        laneTrack: found ? found.track.id : null
      };
      // selection happens on click (after pointerup) unless a drag starts
      return;
    }
    // empty timeline: pan or tap-seek
    ui.drag = {
      kind: 'pan',
      startClientX: event.clientX,
      startScroll: ui.tracksEl.scrollLeft,
      moved: false,
      downX: event.clientX,
      downY: event.clientY
    };
  }

  function onTimelinePointerMove(ui, event) {
    if (ui.pointers.has(event.pointerId)) ui.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (ui.pointers.size === 2 && ui.pinchStart) { updatePinch(ui); return; }
    const drag = ui.drag;
    if (!drag) return;
    const dx = event.clientX - drag.startClientX;
    if (Math.abs(dx) > 4) drag.moved = true;

    if (drag.kind === 'pan') {
      if (drag.moved) ui.tracksEl.scrollLeft = drag.startScroll - dx;
      return;
    }
    if (!drag.moved) return;

    if (drag.kind === 'move') {
      drag.el.classList.add('cx-ed-drag');
      const deltaFrames = Math.round(dx / ui.pxPerFrame);
      const nextStart = Math.max(0, drag.origStart + deltaFrames);
      const snapped = ui.session.snapFrame(nextStart, { thresholdFrames: Math.max(1, Math.round(6 * (4 / ui.pxPerFrame))), includePlayhead: ui.session.clock.playheadFrames });
      drag.pendingStart = snapped;
      drag.el.style.left = `${snapped * ui.pxPerFrame}px`;
      const found = findClipTrack(ui.session.project, drag.clipId);
      drag.el.classList.toggle('cx-ed-bad', wouldOverlap(ui.session.project, found, snapped));
      return;
    }
    if (drag.kind === 'trim') {
      const frame = ui.session.clock; // unused; compute from px
      const base = drag.edge === 'in' ? drag.origStart : drag.origStart + drag.origDur;
      const raw = Math.max(0, Math.round((base * ui.pxPerFrame + dx) / ui.pxPerFrame));
      const snapped = ui.session.snapFrame(raw, { thresholdFrames: Math.max(1, Math.round(5 * (4 / ui.pxPerFrame))), includePlayhead: ui.session.clock.playheadFrames });
      drag.pendingFrame = snapped;
      if (drag.edge === 'in') {
        const maxIn = drag.origStart + drag.origDur - 1;
        const v = Math.min(Math.max(0, snapped), maxIn);
        drag.pendingFrame = v;
        drag.el.style.left = `${v * ui.pxPerFrame}px`;
        drag.el.style.width = `${Math.max(6, (drag.origStart + drag.origDur - v) * ui.pxPerFrame)}px`;
      } else {
        const minOut = drag.origStart + 1;
        const v = Math.max(minOut, snapped);
        drag.pendingFrame = v;
        drag.el.style.width = `${Math.max(6, (v - drag.origStart) * ui.pxPerFrame)}px`;
      }
      void frame;
    }
  }

  function wouldOverlap(project, found, newStart) {
    if (!found) return false;
    const { track, clip } = found;
    return track.clips.some(other =>
      other.id !== clip.id &&
      newStart < other.startFrame + other.durationFrames &&
      other.startFrame < newStart + clip.durationFrames);
  }

  function onTimelinePointerUp(ui, event) {
    ui.pointers.delete(event.pointerId);
    if (ui.pointers.size < 2) ui.pinchStart = null;
    const drag = ui.drag;
    if (!drag) return;
    ui.drag = null;

    if (drag.kind === 'pan') {
      if (!drag.moved) {
        // tap on empty timeline seeks the playhead
        const rect = ui.lanesEl.getBoundingClientRect();
        const frame = frameFromX(event.clientX - rect.left, ui.pxPerFrame);
        seek(ui, frame);
      }
      return;
    }
    if (drag.kind === 'move') {
      drag.el.classList.remove('cx-ed-drag', 'cx-ed-bad');
      if (!drag.moved) { selectClip(ui, drag.clipId); return; }
      try {
        ui.session.moveClip(drag.clipId, drag.pendingStart, undefined, 'reject');
        onProjectChange(ui);
      } catch (error) {
        redrawTimeline(ui);
        toast(ui, error.message || 'Cannot overlap clips');
      }
      return;
    }
    if (drag.kind === 'trim') {
      if (!drag.moved) return;
      try {
        ui.session.trimClip(drag.clipId, drag.edge, drag.pendingFrame);
        onProjectChange(ui);
      } catch (error) {
        redrawTimeline(ui);
        toast(ui, error.message || 'Trim failed');
      }
    }
  }

  function beginPinch(ui) {
    const pts = [...ui.pointers.values()];
    if (pts.length < 2) return;
    ui.pinchStart = {
      dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
      zoom: ui.pxPerFrame
    };
    ui.drag = null;
  }

  function updatePinch(ui) {
    const pts = [...ui.pointers.values()];
    if (pts.length < 2 || !ui.pinchStart) return;
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (ui.pinchStart.dist > 8) {
      const next = clampZoom(ui.pinchStart.zoom * (dist / ui.pinchStart.dist));
      const anchorX = (pts[0].x + pts[1].x) / 2;
      applyZoom(ui, next, anchorX);
    }
  }

  function zoomAt(ui, clientX, factor) {
    applyZoom(ui, clampZoom(ui.pxPerFrame * factor), clientX);
  }

  function applyZoom(ui, nextZoom, anchorClientX) {
    const prev = ui.pxPerFrame;
    if (nextZoom === prev) return;
    const rect = ui.tracksEl.getBoundingClientRect();
    const anchor = anchorClientX == null ? rect.width / 2 : anchorClientX - rect.left;
    const frameAtAnchor = frameFromX(ui.tracksEl.scrollLeft + Math.max(0, anchor - 92), prev);
    ui.pxPerFrame = nextZoom;
    redrawTimeline(ui);
    ui.tracksEl.scrollLeft = Math.max(0, frameAtAnchor * nextZoom - Math.max(0, anchor - 92));
    updatePlayhead(ui);
  }

  /* ---------- tools ---------- */

  function toolAction(ui, tool) {
    switch (tool) {
      case 'media': ui.fileInput.click(); break;
      case 'text': openTextSheet(ui); break;
      case 'split': splitSelected(ui); break;
      case 'delete': deleteSelected(ui); break;
      case 'adjust': openAdjustSheet(ui); break;
      case 'marker':
        ui.session.execute('marker.add', { frame: ui.session.clock.playheadFrames, type: 'marker' });
        onProjectChange(ui);
        toast(ui, 'Marker added');
        break;
      case 'export': openExportSheet(ui); break;
      default: break;
    }
  }

  function onFilePicked(ui) {
    const file = ui.fileInput.files && ui.fileInput.files[0];
    ui.fileInput.value = '';
    if (!file) return;
    let uri;
    try {
      uri = URL.createObjectURL(file);
    } catch {
      toast(ui, 'This file cannot be read in this environment');
      return;
    }
    const isAudio = /^audio\//.test(file.type);
    const isVideo = /^video\//.test(file.type);
    const isImage = /^image\//.test(file.type);
    if (!isAudio && !isVideo && !isImage) {
      toast(ui, `Unsupported file type: ${file.type || 'unknown'}`);
      return;
    }
    const mediaId = `m_${Date.now().toString(36)}`;
    const durationFrames = isImage ? 150 : 300; // real duration detected on metadata load below
    try {
      ui.session.execute('media.add', { ref: { id: mediaId, type: isAudio ? 'audio' : isVideo ? 'video' : 'image', uri, durationFrames, name: file.name } });
      const trackKind = isAudio ? 'audio' : 'video';
      let track = ui.session.project.tracks.find(t => t.kind === trackKind && !t.locked);
      if (!track) { ui.session.addTrack(trackKind, trackKind === 'audio' ? 'Audio' : 'Video'); track = ui.session.project.tracks.find(t => t.kind === trackKind); }
      const clipId = `clip_${Date.now().toString(36)}`;
      ui.session.addClip(track.id, {
        kind: isAudio ? 'audio' : 'media',
        startFrame: 0,
        durationFrames,
        mediaId,
        id: clipId,
        position: 'end',
        label: sanitizeName(file.name)
      });
      ui.selectedClipRef = mediaId;
      ui.selectedClipId = clipId;
      onProjectChange(ui);
      toast(ui, `Added ${file.name}`);
      // Refine duration from real metadata for video/audio.
      if (isVideo || isAudio) {
        const el = document.createElement(isVideo ? 'video' : 'audio');
        el.preload = 'metadata';
        el.onloadedmetadata = () => {
          const secs = Number(el.duration);
          if (Number.isFinite(secs) && secs > 0) {
            const frames = Math.max(1, Math.round(secs * ui.session.project.fps));
            try {
              ui.session.execute('media.add', { ref: { id: mediaId, type: isAudio ? 'audio' : 'video', uri, durationFrames: frames, name: file.name } });
              const found = findClipTrack(ui.session.project, clipId);
              if (found) {
                ui.session.transaction([
                  { type: 'clip.remove', payload: { clipId } },
                  { type: 'clip.add', payload: { trackId: found.track.id, clip: { ...found.clip, durationFrames: frames }, position: 'explicit' } }
                ]);
                onProjectChange(ui);
              }
            } catch { /* keep provisional duration */ }
          }
          el.src = '';
        };
        el.src = uri;
      }
    } catch (error) {
      toast(ui, error.message || 'Import failed');
    }
  }

  function ensureTrack(ui, kind, name) {
    let track = ui.session.project.tracks.find(t => t.kind === kind && !t.locked);
    if (!track) {
      ui.session.addTrack(kind, name);
      track = ui.session.project.tracks.find(t => t.kind === kind);
    }
    return track;
  }

  function openTextSheet(ui) {
    const doc = ui.doc;
    const dialog = doc.createElement('dialog');
    dialog.className = 'cx-ed-sheet';
    dialog.setAttribute('aria-label', 'Add text');
    dialog.innerHTML = `
      <h3>Add text</h3>
      <label>Content
        <input type="text" data-cx-text maxlength="200" placeholder="Your text" value="Hello CrushX">
      </label>
      <div class="cx-ed-rowline" style="margin-top:10px">
        <label>Size</label>
        <input type="range" data-cx-size min="16" max="180" value="64">
        <span class="cx-ed-val" data-cx-size-val>64</span>
      </div>
      <div class="cx-ed-actions">
        <button type="button" data-cx-cancel>Cancel</button>
        <button type="button" class="cx-ed-primary" data-cx-add>Add text clip</button>
      </div>`;
    doc.body.append(dialog);
    dialog.showModal();
    const size = dialog.querySelector('[data-cx-size]');
    size.addEventListener('input', () => { dialog.querySelector('[data-cx-size-val]').textContent = size.value; });
    dialog.querySelector('[data-cx-cancel]').onclick = () => dialog.close();
    dialog.querySelector('[data-cx-add]').onclick = () => {
      const content = dialog.querySelector('[data-cx-text]').value.trim();
      if (!content) { dialog.close(); return; }
      try {
        const track = ensureTrack(ui, 'text', 'Text');
        const clipId = `txt_${Date.now().toString(36)}`;
        const start = ui.session.clock.playheadFrames;
        ui.session.addClip(track.id, {
          kind: 'text',
          startFrame: start,
          durationFrames: Math.max(30, Math.min(150, totalFrames(ui) - start || 90)),
          id: clipId,
          label: content.slice(0, 24),
          text: { content, size: Number(size.value), color: '#ffffff', weight: 700, font: 'system-ui, sans-serif' }
        });
        ui.selectedClipId = clipId;
        onProjectChange(ui);
        toast(ui, 'Text added');
      } catch (error) {
        toast(ui, error.message || 'Could not add text');
      }
      dialog.close();
    };
    dialog.addEventListener('close', () => dialog.remove());
  }

  const ADJUST_SLIDERS = [
    ['exposure', 'Exposure', -1, 1, 0.01],
    ['contrast', 'Contrast', -1, 1, 0.01],
    ['saturation', 'Saturation', -1, 1, 0.01],
    ['temperature', 'Warmth', -1, 1, 0.01],
    ['highlights', 'Highlights', -1, 1, 0.01],
    ['shadows', 'Shadows', -1, 1, 0.01],
    ['vignette', 'Vignette', -1, 1, 0.01],
    ['grain', 'Grain', 0, 1, 0.01],
    ['intensity', 'Intensity', 0, 1, 0.01]
  ];

  function openAdjustSheet(ui) {
    const doc = ui.doc;
    const dialog = doc.createElement('dialog');
    dialog.className = 'cx-ed-sheet';
    dialog.setAttribute('aria-label', 'Adjustments');
    const current = ui.previewAdjustments || ui.session.project.adjustments;
    dialog.innerHTML = `
      <h3>Adjust</h3>
      ${ADJUST_SLIDERS.map(([key, label, min, max, step]) => `
        <div class="cx-ed-rowline">
          <label for="adj-${key}">${label}</label>
          <input id="adj-${key}" type="range" data-adj="${key}" min="${min}" max="${max}" step="${step}" value="${current[key] ?? 0}">
          <span class="cx-ed-val" data-adj-val="${key}">${Number(current[key] ?? 0).toFixed(2)}</span>
        </div>`).join('')}
      <div class="cx-ed-rowline">
        <label>Preset</label>
        <select data-adj-preset>
          <option value="">Custom</option>
          ${Object.keys(colorMod.PRESETS).filter(p => p !== 'none').map(p => `<option value="${p}">${p}</option>`).join('')}
        </select>
      </div>
      <div class="cx-ed-actions">
        <button type="button" data-cx-reset>Reset</button>
        <button type="button" class="cx-ed-primary" data-cx-done>Done</button>
      </div>`;
    doc.body.append(dialog);
    dialog.showModal();

    let pending = { ...(ui.previewAdjustments || ui.session.project.adjustments) };
    dialog.querySelectorAll('[data-adj]').forEach(input => {
      input.addEventListener('input', () => {
        const key = input.dataset.adj;
        pending = { ...pending, [key]: Number(input.value) };
        dialog.querySelector(`[data-adj-val="${key}"]`).textContent = Number(input.value).toFixed(2);
        ui.previewAdjustments = pending;   // live preview through the shared color engine
        drawStage(ui);
      });
      input.addEventListener('change', () => {
        // commit one undoable command per settled gesture
        const { curves, hsl, enabled, ...values } = pending;
        void curves; void hsl; void enabled;
        try {
          const clean = {};
          for (const [k, v] of Object.entries(values)) if (typeof v === 'number') clean[k] = v;
          ui.session.execute('adjustments.set', { values: clean });
          ui.previewAdjustments = null;
          onProjectChange(ui);
        } catch (error) {
          toast(ui, error.message || 'Adjustment rejected');
        }
      });
    });
    dialog.querySelector('[data-adj-preset]').addEventListener('change', (event) => {
      const name = event.target.value;
      if (!name) return;
      try {
        ui.session.applyPreset(name);
        ui.previewAdjustments = null;
        dialog.close();
        onProjectChange(ui);
        toast(ui, `Preset: ${name}`);
      } catch (error) {
        toast(ui, error.message || 'Preset failed');
      }
    });
    dialog.querySelector('[data-cx-reset]').onclick = () => {
      try {
        const neutral = colorMod.presetParams('none');
        const { curves, hsl, ...values } = neutral;
        void curves; void hsl;
        ui.session.execute('adjustments.set', { values });
        ui.previewAdjustments = null;
        onProjectChange(ui);
        dialog.close();
      } catch (error) { toast(ui, error.message || 'Reset failed'); }
    };
    dialog.querySelector('[data-cx-done]').onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
      ui.previewAdjustments = null;
      drawStage(ui);
      dialog.remove();
    });
  }

  function openExportSheet(ui) {
    const doc = ui.doc;
    const dialog = doc.createElement('dialog');
    dialog.className = 'cx-ed-sheet';
    dialog.setAttribute('aria-label', 'Export plan');
    const destinations = Object.keys(exportMod.DESTINATIONS);
    dialog.innerHTML = `
      <h3>Export</h3>
      <div class="cx-ed-rowline">
        <label for="cx-dest">Destination</label>
        <select id="cx-dest" data-cx-dest>
          ${destinations.map(d => `<option value="${d}"${d === 'story' || d === 'reel' || d === 'gallery' ? '' : ''}>${d}</option>`).join('')}
        </select>
      </div>
      <div class="cx-ed-rowline">
        <label for="cx-quality">Quality</label>
        <select id="cx-quality" data-cx-quality>
          <option value="standard">Standard</option>
          <option value="high">High</option>
          <option value="low">Smaller file</option>
        </select>
      </div>
      <div class="cx-ed-plan" data-cx-plan role="status"></div>
      <p class="cx-ed-note">Plan only — no file is written yet. The verified encoder pipeline
      (hardware + decode-checked output) ships with the export engine phase; this preview uses
      the same destination presets and capability checks the exporter will use.</p>
      <div class="cx-ed-actions">
        <button type="button" data-cx-close>Close</button>
      </div>`;
    doc.body.append(dialog);
    dialog.showModal();
    const destSel = dialog.querySelector('[data-cx-dest]');
    const qualitySel = dialog.querySelector('[data-cx-quality]');
    const planEl = dialog.querySelector('[data-cx-plan]');
    const renderPlan = () => {
      try {
        const plan = ui.session.planExport({
          destination: destSel.value,
          quality: qualitySel.value,
          capabilities: exportMod.DEFAULT_CAPABILITIES
        });
        planEl.innerHTML = planSummaryLines(plan).map(escapeHtml).join('<br>');
        planEl.dataset.planValid = 'true';
      } catch (error) {
        planEl.textContent = `Plan unavailable: ${error.message}`;
        planEl.dataset.planValid = 'false';
      }
    };
    destSel.addEventListener('change', renderPlan);
    qualitySel.addEventListener('change', renderPlan);
    renderPlan();
    dialog.querySelector('[data-cx-close]').onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove());
  }

  /* ---------- save / close / drafts ---------- */

  function saveDraft(ui) {
    try {
      const draft = ui.session.saveDraft();
      ui.doc.defaultView.localStorage.setItem(ui.draftKey, JSON.stringify(draft));
      ui.savedRevision = ui.session.revision;
      toast(ui, 'Draft saved on this device');
    } catch (error) {
      toast(ui, `Save failed: ${error.message}`);
    }
  }

  function maybeClose(ui) {
    if (ui.session.revision === ui.savedRevision) { closeEditor(true); return; }
    const doc = ui.doc;
    const overlay = doc.createElement('div');
    overlay.className = 'cx-ed-confirm';
    overlay.innerHTML = `
      <div class="cx-ed-confirm-box" role="alertdialog" aria-modal="true" aria-label="Unsaved changes">
        <h3>Unsaved changes</h3>
        <p>This edit has changes that are not saved as a draft yet.</p>
        <div class="cx-ed-actions">
          <button type="button" data-cx-keep>Keep editing</button>
          <button type="button" data-cx-discard class="cx-ed-danger">Discard</button>
          <button type="button" data-cx-save class="cx-ed-primary">Save</button>
        </div>
      </div>`;
    ui.root.append(overlay);
    overlay.querySelector('[data-cx-keep]').onclick = () => overlay.remove();
    overlay.querySelector('[data-cx-discard]').onclick = () => { overlay.remove(); closeEditor(true); };
    overlay.querySelector('[data-cx-save]').onclick = () => { saveDraft(ui); overlay.remove(); closeEditor(true); };
    overlay.querySelector('[data-cx-keep]').focus();
  }

  function closeEditor(force) {
    if (!active) return;
    if (!force) { maybeClose(active); return; }
    const ui = active;
    active = null;
    if (ui.raf) cancelAnimationFrame(ui.raf);
    if (ui.toastTimer) clearTimeout(ui.toastTimer);
    ui.session.clock.pause();
    ui.root.remove();
    const doc = ui.doc;
    if (!doc.querySelector('#cx-editor')) doc.documentElement.style.overflow = '';
  }

  function toast(ui, message) {
    if (ui.toastTimer) clearTimeout(ui.toastTimer);
    let el = ui.root.querySelector('.cx-ed-toast');
    if (!el) {
      el = ui.doc.createElement('div');
      el.className = 'cx-ed-toast';
      el.setAttribute('role', 'status');
      ui.root.append(el);
    }
    el.textContent = message;
    ui.toastTimer = setTimeout(() => { el.remove(); ui.toastTimer = 0; }, 2400);
  }

  return Object.freeze({
    openEditor,
    closeEditor,
    isOpen,
    DRAFT_PREFIX,
    helpers: Object.freeze({
      formatTimecode,
      layoutClip,
      frameFromX,
      clampZoom,
      entryLabel,
      planSummaryLines,
      formatBytes,
      initialTrackKinds,
      clipColor,
      sanitizeName,
      MIN_PX_PER_FRAME,
      MAX_PX_PER_FRAME
    })
  });
});
