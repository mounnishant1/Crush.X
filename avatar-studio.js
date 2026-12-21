/* Crush.X Avatar Studio — full-screen 3D avatar customization.
 *
 * Renders the parametric avatar from avatar-core.js on a canvas with
 * drag-to-rotate and pinch/wheel zoom. Customization edits real mesh
 * geometry through CrushXAvatarCore; nothing here is decorative.
 *
 * Privacy: no camera capture, no biometric storage, no network calls.
 * Expression previews are manual and are never labeled as face tracking.
 */
(function (root) {
  'use strict';
  if (!root || !root.document || !root.CrushXAvatarCore) return;
  if (root.CrushXAvatarStudio) return;
  const core = root.CrushXAvatarCore;
  const doc = root.document;

  /* ---------------- control schema (also asserted by tests) ------------- */
  const range = (path, label, group) => ({ type: 'range', path, label, group });
  const swatch = (path, label, group, colors) => ({ type: 'swatch', path, label, group, colors });
  const select = (path, label, group, options) => ({ type: 'select', path, label, group, options });
  const toggle = (path, label, group) => ({ type: 'toggle', path, label, group });

  const CONTROLS = Object.freeze([
    range('face.width', 'Face width', 'Face'),
    range('face.jaw', 'Jaw', 'Face'),
    range('face.chin', 'Chin', 'Face'),
    range('face.cheekbone', 'Cheekbones', 'Face'),
    range('face.forehead', 'Forehead', 'Face'),
    select('face.shape', 'Face shape', 'Face', core.FACE_SHAPES),
    swatch('skin.tone', 'Skin tone', 'Skin', core.SKIN_TONES),
    range('eyes.size', 'Eye size', 'Eyes'),
    range('eyes.spacing', 'Eye spacing', 'Eyes'),
    range('eyes.tilt', 'Eye tilt', 'Eyes'),
    swatch('eyes.color', 'Eye color', 'Eyes', core.EYE_COLORS),
    range('eyes.browThickness', 'Brow thickness', 'Eyes'),
    range('eyes.browHeight', 'Brow height', 'Eyes'),
    swatch('eyes.browColor', 'Brow color', 'Eyes', core.HAIR_COLORS),
    range('lips.fullness', 'Lip fullness', 'Lips'),
    range('lips.width', 'Lip width', 'Lips'),
    swatch('lips.color', 'Lip color', 'Lips', ['#c97070', '#a95050', '#8e44ad', '#c0392b', '#d98880']),
    range('nose.length', 'Nose length', 'Nose'),
    range('nose.width', 'Nose width', 'Nose'),
    range('nose.bridge', 'Nose bridge', 'Nose'),
    range('ears.size', 'Ear size', 'Ears'),
    range('ears.protrusion', 'Ear protrusion', 'Ears'),
    select('hair.style', 'Hair style', 'Hair', core.HAIR_STYLES),
    swatch('hair.color', 'Hair color', 'Hair', core.HAIR_COLORS),
    select('facialHair.style', 'Facial hair', 'Hair', core.FACIAL_HAIR),
    swatch('facialHair.color', 'Facial hair color', 'Hair', core.HAIR_COLORS),
    range('body.height', 'Height', 'Body'),
    range('body.shoulders', 'Shoulders', 'Body'),
    range('body.weight', 'Weight', 'Body'),
    select('outfit.top', 'Top', 'Outfit', core.TOPS),
    select('outfit.bottom', 'Bottom', 'Outfit', core.BOTTOMS),
    select('outfit.shoes', 'Shoes', 'Outfit', core.SHOES),
    swatch('outfit.topColor', 'Top color', 'Outfit', ['#e8e8e8', '#454545', '#2c3e50', '#ffd166', '#9b59b6', '#1abc9c', '#e74c3c']),
    swatch('outfit.bottomColor', 'Bottom color', 'Outfit', ['#3f5e8c', '#2c3e50', '#1a252f', '#ef8354', '#8e44ad', '#16a085']),
    swatch('outfit.shoeColor', 'Shoe color', 'Outfit', ['#f5f5f5', '#e74c3c', '#3e2723', '#f1c40f', '#2c3e50']),
    toggle('accessories.glasses', 'Glasses', 'Accessories'),
    toggle('accessories.hat', 'Hat', 'Accessories'),
    toggle('accessories.earrings', 'Earrings', 'Accessories'),
    toggle('accessories.necklace', 'Necklace', 'Accessories'),
    toggle('accessories.bag', 'Bag', 'Accessories')
  ]);
  const PANEL_GROUPS = Object.freeze(['Expressions', 'Presets', 'Export']);
  const GROUPS = Object.freeze([...new Set([...CONTROLS.map(c => c.group), ...PANEL_GROUPS])]);

  /* ---------------- state ---------------- */
  let overlay = null, canvas = null, ctx = null;
  let avatar = null, history = null, store = null;
  let mesh = null;
  let yaw = 0.45, pitch = 0.08, zoom = 1;
  let activeGroup = 'Face';
  let statusKind = 'ready', statusText = '';
  let focusReturn = null, previousOverflow = '';
  let viewportResizeHandler = null;
  let draftTimer = 0, saveTimer = 0;
  let recording = null;
  let qualityName = 'balanced';
  const EXPRESSIONS = Object.freeze(Object.keys(core.EXPRESSION_PRESETS));
  const MOODS = Object.freeze([...new Set(Object.values(core.MOOD_EXPRESSION))]);

  function userId() {
    try { return (root.getState && root.getState().currentUserId) || 'local'; } catch { return 'local'; }
  }
  function getPath(obj, path) {
    return path.split('.').reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
  }
  function setPath(obj, path, value) {
    const keys = path.split('.');
    let acc = obj;
    for (let i = 0; i < keys.length - 1; i++) acc = acc[keys[i]];
    acc[keys[keys.length - 1]] = value;
  }
  function setStatus(kind, text) {
    statusKind = kind; statusText = text || '';
    const el = overlay && overlay.querySelector('[data-studio-status]');
    if (el) {
      el.dataset.state = kind;
      el.textContent = text || '';
      el.hidden = !text;
    }
  }
  function scheduleDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      try { store && store.saveDraft(avatar); } catch { /* storage may be denied */ }
    }, 400);
  }

  /* ---------------- mesh + render ---------------- */
  function rebuild(commit) {
    try {
      const detail = core.qualityProfile(qualityName).detail;
      mesh = core.createRenderableAvatar(avatar, avatar.expression && avatar.expression.weights, { detail });
      if (commit) {
        history.commit(avatar);
        updateUndoRedo();
      }
      draw();
      scheduleDraft();
      updateStatusButtons();
    } catch (error) {
      setStatus('error', 'Could not build the avatar: ' + (error && error.message ? error.message : 'unknown error'));
    }
  }
  function draw() {
    if (!ctx || !mesh) return;
    const dpr = core.clampPixelRatio(root.devicePixelRatio || 1, qualityName);
    const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    core.renderAvatarMesh(ctx, mesh, { yaw, pitch, zoom, targetY: 0.95, background: null });
  }
  function setExpression(name) {
    const weights = core.weightsForPreset(name);
    avatar.expression = { preset: name, weights };
    try { root.localStorage && root.localStorage.setItem('crushx.avatar.expression', name); } catch { /* optional */ }
    rebuild(true);
  }
  function applyMood(mood) { setExpression(core.expressionForMood(mood)); }

  /* ---------------- profile picture ---------------- */
  function hasAvatar(id) {
    try { return core.createAvatarStore(null, id || userId()).hasSaved(); } catch { return false; }
  }
  function paintProfilePictures() {
    doc.querySelectorAll('canvas[data-cx-avatar-pic]').forEach(picture => {
      try {
        const id = picture.dataset.cxAvatarPicId || userId();
        const saved = core.createAvatarStore(null, id);
        const definition = saved.hasSaved() ? saved.load() : null;
        if (!definition) { picture.classList.add('hidden'); return; }
        const dpr = Math.min(root.devicePixelRatio || 1, 2);
        const size = Math.max(96, Math.round((picture.width || 96) * dpr));
        picture.width = size; picture.height = size;
        const pctx = picture.getContext('2d');
        const portrait = core.createRenderableAvatar(definition);
        core.renderAvatarMesh(pctx, portrait, {
          yaw: 0.35, pitch: 0.05, zoom: 2.1, targetY: 1.58, background: null
        });
        picture.classList.remove('hidden');
      } catch { picture.classList.add('hidden'); }
    });
  }

  /* ---------------- UI construction ---------------- */
  function node(tag, className, text) {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function buildControl(control) {
    const wrap = node('div', 'cx-avatar-control');
    const label = node('label', 'cx-avatar-control-label', control.label);
    wrap.append(label);
    const path = control.path;
    if (control.type === 'range') {
      const input = doc.createElement('input');
      input.type = 'range'; input.min = '0'; input.max = '1'; input.step = '0.01';
      input.value = String(getPath(avatar, path));
      input.setAttribute('aria-label', control.label);
      const value = node('span', 'cx-avatar-control-value', Number(input.value).toFixed(2));
      input.addEventListener('input', () => {
        setPath(avatar, path, Number(input.value));
        value.textContent = Number(input.value).toFixed(2);
        rebuild(false);
      });
      input.addEventListener('change', () => { history.commit(avatar); updateUndoRedo(); });
      wrap.append(input, value);
    } else if (control.type === 'swatch') {
      const row = node('div', 'cx-avatar-swatches');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', control.label);
      control.colors.forEach(color => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'cx-avatar-swatch';
        button.style.background = color;
        button.setAttribute('aria-label', control.label + ' ' + color);
        button.setAttribute('aria-pressed', String(getPath(avatar, path) === color));
        button.addEventListener('click', () => {
          setPath(avatar, path, color);
          row.querySelectorAll('.cx-avatar-swatch').forEach(b => b.setAttribute('aria-pressed', 'false'));
          button.setAttribute('aria-pressed', 'true');
          rebuild(true);
        });
        row.append(button);
      });
      wrap.append(row);
    } else if (control.type === 'select') {
      const selectEl = doc.createElement('select');
      selectEl.setAttribute('aria-label', control.label);
      control.options.forEach(option => {
        const opt = doc.createElement('option');
        opt.value = option; opt.textContent = option;
        selectEl.append(opt);
      });
      selectEl.value = getPath(avatar, path);
      selectEl.addEventListener('change', () => {
        setPath(avatar, path, selectEl.value);
        rebuild(true);
      });
      wrap.append(selectEl);
    } else if (control.type === 'toggle') {
      const input = doc.createElement('input');
      input.type = 'checkbox';
      input.checked = !!getPath(avatar, path);
      input.setAttribute('aria-label', control.label);
      input.addEventListener('change', () => {
        setPath(avatar, path, input.checked);
        rebuild(true);
      });
      wrap.append(input);
    }
    return wrap;
  }

  function renderPanel() {
    const panel = overlay.querySelector('[data-studio-panel]');
    panel.textContent = '';
    const groupRow = node('div', 'cx-avatar-groups');
    groupRow.setAttribute('role', 'tablist');
    GROUPS.forEach(group => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'cx-avatar-group' + (group === activeGroup ? ' is-active' : '');
      button.textContent = group;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(group === activeGroup));
      button.addEventListener('click', () => { activeGroup = group; renderPanel(); });
      groupRow.append(button);
    });
    panel.append(groupRow);
    const controls = node('div', 'cx-avatar-controls');
    CONTROLS.filter(c => c.group === activeGroup).forEach(c => controls.append(buildControl(c)));
    panel.append(controls);

    if (activeGroup === 'Expressions') {
      const note = node('p', 'cx-avatar-note',
        'Manual expression previews. These are not face tracking and no camera is used.');
      const row = node('div', 'cx-avatar-actions');
      EXPRESSIONS.forEach(name => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'cx-avatar-chip';
        button.textContent = name;
        button.setAttribute('aria-pressed', String((avatar.expression && avatar.expression.preset) === name));
        button.addEventListener('click', () => setExpression(name));
        row.append(button);
      });
      panel.append(note, row);
      const moodLabel = node('label', 'cx-avatar-control-label', 'AURA-X mood → expression (local mapping)');
      const moodRow = node('div', 'cx-avatar-actions');
      MOODS.forEach(mood => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'cx-avatar-chip cx-avatar-chip-mood';
        button.textContent = mood;
        button.addEventListener('click', () => applyMood(mood));
        moodRow.append(button);
      });
      panel.append(moodLabel, moodRow);
    }

    if (activeGroup === 'Presets') {
      const note = node('p', 'cx-avatar-note', 'Character presets are original parametric configurations. Saved presets stay in this browser account.');
      const row = node('div', 'cx-avatar-actions');
      core.listCharacterPresets().forEach(id => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'cx-avatar-chip';
        button.textContent = id;
        button.addEventListener('click', () => {
          avatar = core.buildCharacterPreset(id);
          history = core.createHistory(avatar);
          rebuild(true);
          renderPanel();
        });
        row.append(button);
      });
      panel.append(note, row);
      const outfitRow = node('div', 'cx-avatar-actions');
      Object.keys(core.OUTFIT_PRESETS).forEach(id => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'cx-avatar-chip';
        button.textContent = id + ' outfit';
        button.addEventListener('click', () => { core.applyOutfitPreset(avatar, id); rebuild(true); renderPanel(); });
        outfitRow.append(button);
      });
      panel.append(outfitRow);

      const saveRow = node('div', 'cx-avatar-actions');
      const nameInput = doc.createElement('input');
      nameInput.type = 'text';
      nameInput.maxLength = 40;
      nameInput.placeholder = 'Preset name';
      nameInput.setAttribute('aria-label', 'Preset name');
      nameInput.className = 'cx-avatar-preset-name';
      const saveButton = doc.createElement('button');
      saveButton.type = 'button';
      saveButton.className = 'cx-avatar-chip';
      saveButton.textContent = 'Save preset';
      saveButton.addEventListener('click', () => {
        try {
          store.savePreset(nameInput.value, avatar);
          nameInput.value = '';
          setStatus('ready', 'Preset saved to this browser account.');
          renderPanel();
        } catch (error) { setStatus('error', error.message === 'INVALID_PRESET_NAME' ? 'Enter a preset name (1-40 characters).' : 'Could not save the preset.'); }
      });
      saveRow.append(nameInput, saveButton);
      panel.append(saveRow);
      const saved = store.listPresets();
      if (saved.length) {
        const list = node('div', 'cx-avatar-actions');
        saved.forEach(preset => {
          const button = doc.createElement('button');
          button.type = 'button';
          button.className = 'cx-avatar-chip';
          button.textContent = 'Load: ' + preset.name;
          button.addEventListener('click', () => {
            avatar = core.sanitizeAvatar(preset.avatar);
            history = core.createHistory(avatar);
            rebuild(true);
            renderPanel();
          });
          const remove = doc.createElement('button');
          remove.type = 'button';
          remove.className = 'cx-avatar-chip cx-avatar-chip-danger';
          remove.textContent = 'Delete: ' + preset.name;
          remove.setAttribute('aria-label', 'Delete preset ' + preset.name);
          remove.addEventListener('click', () => { store.deletePreset(preset.name); renderPanel(); });
          list.append(button, remove);
        });
        panel.append(list);
      }
    }

    if (activeGroup === 'Export') {
      const note = node('p', 'cx-avatar-note',
        'Exports are created in this browser. Nothing is uploaded. Video export records this preview render only.');
      panel.append(note);
      const row = node('div', 'cx-avatar-actions');
      row.append(
        exportButton('Download PNG', () => downloadCanvas(false)),
        exportButton('Download transparent PNG (sticker)', () => downloadCanvas(true)),
        exportButton('Download GLB', downloadGLB),
        exportButton('Download avatar JSON', downloadJSON)
      );
      panel.append(row);
      const importLabel = node('label', 'cx-avatar-control-label', 'Import avatar JSON');
      const file = doc.createElement('input');
      file.type = 'file';
      file.accept = 'application/json,.json';
      file.setAttribute('aria-label', 'Import avatar JSON');
      file.addEventListener('change', () => {
        const chosen = file.files && file.files[0];
        if (!chosen) return;
        if (chosen.size > 64 * 1024) { setStatus('error', 'Import rejected: file is larger than 64 KB.'); file.value = ''; return; }
        const reader = new FileReader();
        reader.onerror = () => setStatus('error', 'Import failed: the file could not be read.');
        reader.onload = () => {
          const result = core.importAvatar(String(reader.result || ''));
          if (!result.ok) { setStatus('error', 'Import rejected: ' + (result.errors[0] || 'invalid file')); return; }
          avatar = result.avatar;
          history = core.createHistory(avatar);
          rebuild(true);
          setStatus('ready', 'Avatar imported and validated.');
          renderPanel();
        };
        reader.readAsText(chosen);
        file.value = '';
      });
      panel.append(importLabel, file);

      const qualityLabel = node('label', 'cx-avatar-control-label', 'Render quality');
      const qualityRow = node('div', 'cx-avatar-actions');
      core.QUALITY_ORDER.forEach(name => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'cx-avatar-chip';
        button.textContent = name;
        button.setAttribute('aria-pressed', String(name === qualityName));
        button.addEventListener('click', () => {
          qualityName = name;
          qualityRow.querySelectorAll('.cx-avatar-chip').forEach(b =>
            b.setAttribute('aria-pressed', String(b.textContent === name)));
          rebuild(false);
          setStatus('ready', 'Quality set to ' + name + ' (max pixel ratio ' +
            core.qualityProfile(name).maxPixelRatio + ').');
        });
        qualityRow.append(button);
      });
      panel.append(qualityLabel, qualityRow);

      const videoRow = node('div', 'cx-avatar-actions');
      const record = doc.createElement('button');
      record.type = 'button';
      record.className = 'cx-avatar-chip';
      const mime = pickRecordingMime();
      if (!mime) {
        record.disabled = true;
        record.textContent = 'Video export unavailable in this browser';
        record.title = 'MediaRecorder or canvas capture is not supported here.';
      } else {
        record.textContent = 'Record 4s turntable (' + (mime.includes('mp4') ? 'MP4' : 'WebM') + ')';
        record.addEventListener('click', () => recordTurntable(record, mime));
      }
      videoRow.append(record);
      panel.append(videoRow);
    }
  }

  function exportButton(label, handler) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'cx-avatar-chip';
    button.textContent = label;
    button.addEventListener('click', handler);
    return button;
  }

  function pickRecordingMime() {
    if (typeof root.MediaRecorder === 'undefined' || !canvas || !canvas.captureStream) return null;
    const candidates = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    for (const candidate of candidates) {
      try { if (MediaRecorder.isTypeSupported(candidate)) return candidate; } catch { /* keep looking */ }
    }
    return null;
  }

  function recordTurntable(button, mime) {
    if (recording) return;
    let stream;
    try { stream = canvas.captureStream(30); } catch { setStatus('error', 'Video export unavailable: canvas capture failed.'); return; }
    const chunks = [];
    let recorder;
    try { recorder = new MediaRecorder(stream, { mimeType: mime }); }
    catch { setStatus('error', 'Video export unavailable: recorder rejected the format.'); return; }
    const startYaw = yaw;
    const start = performance.now();
    recording = recorder;
    button.disabled = true;
    setStatus('ready', 'Recording preview turntable…');
    recorder.ondataavailable = event => { if (event.data && event.data.size) chunks.push(event.data); };
    recorder.onstop = () => {
      recording = null;
      button.disabled = false;
      yaw = startYaw;
      draw();
      const blob = new Blob(chunks, { type: mime.split(';')[0] });
      triggerDownload(URL.createObjectURL(blob),
        'avatar-turntable.' + (mime.includes('mp4') ? 'mp4' : 'webm'), true);
      setStatus('ready', 'Turntable recorded. It shows the preview render, not camera footage.');
    };
    recorder.start();
    const rotate = now => {
      if (!recording) return;
      const elapsed = (now - start) / 1000;
      yaw = startYaw + elapsed * (Math.PI * 2 / 4);
      draw();
      if (elapsed < 4) requestAnimationFrame(rotate);
      else try { recorder.stop(); } catch { /* already stopped */ }
    };
    requestAnimationFrame(rotate);
  }

  function renderToCanvas(size, transparent) {
    const off = doc.createElement('canvas');
    off.width = size; off.height = size;
    const offCtx = off.getContext('2d');
    core.renderAvatarMesh(offCtx, mesh, {
      yaw: 0.4, pitch: 0.06, zoom: 1.35, targetY: 0.98,
      background: transparent ? null : '#1e1b2e'
    });
    return off;
  }
  function downloadCanvas(transparent) {
    try {
      const off = renderToCanvas(1024, transparent);
      triggerDownload(off.toDataURL('image/png'),
        transparent ? 'avatar-sticker.png' : 'avatar.png', false);
      setStatus('ready', transparent ? 'Sticker PNG created (transparent background).' : 'Avatar PNG created.');
    } catch (error) { setStatus('error', 'PNG export failed: ' + error.message); }
  }
  function downloadGLB() {
    try {
      const bytes = core.buildGLB(mesh, avatar);
      const check = core.describeGLB(bytes);
      if (!check.ok) throw new Error(check.errors[0] || 'validation failed');
      const blob = new Blob([bytes], { type: 'model/gltf-binary' });
      triggerDownload(URL.createObjectURL(blob), 'avatar.glb', true);
      setStatus('ready', 'GLB exported and validated (' + check.stats.vertexCount + ' vertices).');
    } catch (error) { setStatus('error', 'GLB export failed: ' + error.message); }
  }
  function downloadJSON() {
    try {
      const json = core.exportAvatar(avatar);
      const blob = new Blob([json], { type: 'application/json' });
      triggerDownload(URL.createObjectURL(blob), 'avatar.json', true);
      setStatus('ready', 'Avatar JSON exported.');
    } catch (error) { setStatus('error', 'JSON export failed: ' + error.message); }
  }
  function triggerDownload(href, filename, revoke) {
    const link = doc.createElement('a');
    link.href = href;
    link.download = filename;
    doc.body.append(link);
    link.click();
    link.remove();
    if (revoke) setTimeout(() => { try { URL.revokeObjectURL(href); } catch { /* already gone */ } }, 10000);
  }

  function updateUndoRedo() {
    if (!overlay) return;
    const undo = overlay.querySelector('[data-studio-undo]');
    const redo = overlay.querySelector('[data-studio-redo]');
    if (undo) undo.disabled = !history.canUndo();
    if (redo) redo.disabled = !history.canRedo();
  }
  function updateStatusButtons() {
    if (!overlay) return;
    const save = overlay.querySelector('[data-studio-save]');
    if (save) save.disabled = false;
  }

  /* ---------------- gestures ---------------- */
  function bindGestures(stage) {
    const pointers = new Map();
    let lastX = 0, lastY = 0, pinchStart = 0, zoomStart = 1;
    stage.addEventListener('pointerdown', event => {
      stage.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1) { lastX = event.clientX; lastY = event.clientY; }
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
        zoomStart = zoom;
      }
    });
    stage.addEventListener('pointermove', event => {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1) {
        yaw += (event.clientX - lastX) * 0.01;
        pitch = Math.max(-0.9, Math.min(0.9, pitch + (event.clientY - lastY) * 0.008));
        lastX = event.clientX; lastY = event.clientY;
        draw();
      } else if (pointers.size === 2 && pinchStart > 0) {
        const [a, b] = [...pointers.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        zoom = Math.max(0.35, Math.min(4, zoomStart * (distance / pinchStart)));
        draw();
      }
    });
    const release = event => {
      pointers.delete(event.pointerId);
      if (pointers.size < 2) pinchStart = 0;
    };
    stage.addEventListener('pointerup', release);
    stage.addEventListener('pointercancel', release);
    stage.addEventListener('wheel', event => {
      event.preventDefault();
      zoom = Math.max(0.35, Math.min(4, zoom * (event.deltaY > 0 ? 0.94 : 1.06)));
      draw();
    }, { passive: false });
    stage.addEventListener('dblclick', () => { yaw = 0.45; pitch = 0.08; zoom = 1; draw(); });
  }

  /* ---------------- open / close ---------------- */
  function open() {
    if (overlay) return;
    focusReturn = doc.activeElement;
    previousOverflow = doc.body.style.overflow;
    let restoredDraft = false;
    try {
      store = core.createAvatarStore(null, userId());
      const draft = store.loadDraft();
      restoredDraft = !!draft;
      avatar = draft || store.load();
      history = core.createHistory(avatar);
    } catch (error) {
      avatar = core.defaultAvatar();
      history = core.createHistory(avatar);
      setStatus('error', 'Local storage unavailable; changes will not be saved.');
    }

    overlay = node('div', 'cx-avatar-studio');
    overlay.id = 'cx-avatar-studio';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Avatar Studio');
    overlay.dataset.cxExpressionIgnore = 'true';

    const header = node('header', 'cx-avatar-header');
    header.append(node('h2', 'cx-avatar-title', 'Avatar Studio'));
    const status = node('p', 'cx-avatar-status');
    status.dataset.studioStatus = '';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.hidden = true;
    const close = doc.createElement('button');
    close.type = 'button';
    close.className = 'cx-avatar-close';
    close.setAttribute('aria-label', 'Close Avatar Studio');
    close.textContent = '✕';
    close.addEventListener('click', shutdown);
    header.append(status, close);

    const stage = node('div', 'cx-avatar-stage');
    canvas = doc.createElement('canvas');
    canvas.className = 'cx-avatar-canvas';
    canvas.setAttribute('aria-label', 'Interactive 3D avatar preview. Drag to rotate, scroll or pinch to zoom.');
    canvas.setAttribute('role', 'img');
    stage.append(canvas);
    bindGestures(stage);

    const toolbar = node('div', 'cx-avatar-toolbar');
    const undo = doc.createElement('button');
    undo.type = 'button'; undo.dataset.studioUndo = ''; undo.textContent = 'Undo';
    undo.setAttribute('aria-label', 'Undo');
    undo.addEventListener('click', () => { const prev = history.undo(); if (prev) { avatar = prev; rebuild(false); renderPanel(); } });
    const redo = doc.createElement('button');
    redo.type = 'button'; redo.dataset.studioRedo = ''; redo.textContent = 'Redo';
    redo.setAttribute('aria-label', 'Redo');
    redo.addEventListener('click', () => { const next = history.redo(); if (next) { avatar = next; rebuild(false); renderPanel(); } });
    const reset = doc.createElement('button');
    reset.type = 'button'; reset.textContent = 'Reset';
    reset.setAttribute('aria-label', 'Reset avatar');
    reset.addEventListener('click', () => {
      avatar = core.defaultAvatar();
      history = core.createHistory(avatar);
      rebuild(true);
      renderPanel();
      setStatus('ready', 'Avatar reset to defaults.');
    });
    const save = doc.createElement('button');
    save.type = 'button'; save.dataset.studioSave = ''; save.textContent = 'Save';
    save.setAttribute('aria-label', 'Save avatar to this browser account');
    save.addEventListener('click', () => {
      try {
        store.save(avatar);
        store.clearDraft();
        setStatus('ready', 'Avatar saved for this browser account.');
        paintProfilePictures();
        if (root.renderApp) { try { root.renderApp(); } catch { /* app may be mid-navigation */ } }
      } catch (error) {
        setStatus('error', error.message && error.message.startsWith('INVALID_AVATAR') ? 'Save rejected: the avatar failed validation.' : 'Could not save: storage unavailable.');
      }
    });
    toolbar.append(undo, redo, reset, save);

    const panel = node('div', 'cx-avatar-panel');
    panel.dataset.studioPanel = '';

    overlay.append(header, stage, toolbar, panel);
    doc.body.append(overlay);
    doc.body.style.overflow = 'hidden';

    viewportResizeHandler = () => {
      if (overlay && canvas && ctx) draw();
    };
    if (typeof root.addEventListener === 'function') {
      root.addEventListener('resize', viewportResizeHandler, { passive: true });
    }
    if (root.visualViewport && typeof root.visualViewport.addEventListener === 'function') {
      root.visualViewport.addEventListener('resize', viewportResizeHandler, { passive: true });
    }

    canvas = overlay.querySelector('canvas');
    ctx = canvas.getContext('2d');
    if (!ctx) {
      setStatus('error', '3D preview unavailable: canvas is not supported in this browser.');
    } else {
      rebuild(false);
      if (!mesh) setStatus('error', 'Avatar preview unavailable.');
    }
    renderPanel();
    updateUndoRedo();
    if (restoredDraft) setStatus('ready', 'Restored your unsaved draft.');
    close.focus();

    overlay.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); shutdown(); } });
    overlay.addEventListener('click', event => { if (event.target === overlay) shutdown(); });
  }

  function shutdown() {
    if (!overlay) return;
    clearTimeout(draftTimer);
    if (recording) { try { recording.stop(); } catch { /* ignore */ } recording = null; }
    if (viewportResizeHandler) {
      if (typeof root.removeEventListener === 'function') {
        root.removeEventListener('resize', viewportResizeHandler);
      }
      if (root.visualViewport && typeof root.visualViewport.removeEventListener === 'function') {
        root.visualViewport.removeEventListener('resize', viewportResizeHandler);
      }
      viewportResizeHandler = null;
    }
    overlay.remove();
    overlay = null; canvas = null; ctx = null; mesh = null;
    doc.body.style.overflow = previousOverflow;
    if (focusReturn && focusReturn.isConnected) focusReturn.focus();
    focusReturn = null;
    paintProfilePictures();
  }

  /* ---------------- profile integration + AURA-X bridge ---------------- */
  function bindStudio() {
    doc.querySelectorAll('[data-avatar-studio]').forEach(button => {
      if (button.dataset.cxAvatarBound === 'true') return;
      button.dataset.cxAvatarBound = 'true';
      button.addEventListener('click', open);
    });
    paintProfilePictures();
  }

  if (typeof root.bindRepairEvents === 'function') {
    const previous = root.bindRepairEvents;
    root.bindRepairEvents = function () { previous(); bindStudio(); };
  } else {
    doc.addEventListener('DOMContentLoaded', bindStudio);
  }

  root.addEventListener('crushx:aura-mood', event => {
    if (!overlay) return;
    const mood = event && event.detail && event.detail.mood;
    if (mood) applyMood(mood);
  });

  root.CrushXAvatarStudio = Object.freeze({
    open,
    close: shutdown,
    applyMood,
    setExpression,
    hasAvatar,
    paintProfilePictures,
    controls: () => CONTROLS.slice(),
    groups: () => GROUPS.slice(),
    isOpen: () => !!overlay
  });
})(typeof window !== 'undefined' ? window : null);
