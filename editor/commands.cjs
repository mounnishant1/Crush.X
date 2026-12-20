/* CrushX Editor Core — unified command system.
 * Every mutation of project state flows through typed, validated,
 * reversible commands. Undo/redo restores exact prior state (structural
 * sharing: commands return new project objects; history stores snapshots
 * bounded by LIMITS.maxHistoryOps).
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXEditorCommands = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  const schema = (typeof module === 'object' && module.exports)
    ? require('./schema.cjs')
    : (typeof window !== 'undefined' ? window.CrushXEditorSchema : null);

  class CommandError extends Error {
    constructor(message, code) { super(message); this.name = 'CommandError'; this.code = code || 'COMMAND_FAILED'; }
  }

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  /* Command registry: each command type provides
   *   validate(project, payload) -> void (throws CommandError)
   *   apply(project, payload)    -> next project (pure)
   * Built-in project-level commands are registered below; hosts can
   * register additional typed commands through register(). */

  const registry = new Map();

  function register(type, handlers) {
    if (typeof type !== 'string' || !type) throw new CommandError('command type must be a non-empty string', 'BAD_TYPE');
    if (!isObj(handlers) || typeof handlers.apply !== 'function') throw new CommandError('command handlers must include apply()', 'BAD_HANDLERS');
    if (registry.has(type)) throw new CommandError(`command type ${type} already registered`, 'DUPLICATE_TYPE');
    registry.set(type, {
      validate: typeof handlers.validate === 'function' ? handlers.validate : () => {},
      apply: handlers.apply
    });
    return type;
  }

  function has(type) { return registry.has(type); }

  function executeRaw(project, type, payload) {
    const entry = registry.get(type);
    if (!entry) throw new CommandError(`unknown command type ${type}`, 'UNKNOWN_TYPE');
    const body = payload === undefined ? {} : payload;
    if (!isObj(body)) throw new CommandError('command payload must be an object', 'BAD_PAYLOAD');
    try {
      entry.validate(project, body);
    } catch (error) {
      if (error instanceof CommandError) throw error;
      throw new CommandError(`validation failed: ${error.message}`, 'VALIDATION');
    }
    let next;
    try {
      next = entry.apply(project, body);
    } catch (error) {
      if (error instanceof CommandError) throw error;
      throw new CommandError(`apply failed: ${error.message}`, 'APPLY');
    }
    if (!isObj(next)) throw new CommandError('command apply must return the next project', 'BAD_RESULT');
    next.revision = (project.revision || 0) + 1;
    next.updatedAt = body.__now || Date.now();
    schema.validateProject(next);
    return next;
  }

  /* ---------- built-in commands ---------- */

  const bump = (project, patch) => ({ ...project, ...patch });

  register('project.rename', {
    validate: (p, a) => { if (typeof a.name !== 'string' || !a.name.trim()) throw new CommandError('name required', 'BAD_NAME'); },
    apply: (p, a) => bump(p, { name: a.name.slice(0, 200) })
  });

  register('project.setFormat', {
    validate: (p, a) => {
      for (const k of ['fps', 'width', 'height']) {
        if (a[k] !== undefined && (!Number.isInteger(a[k]) || a[k] < 1 || a[k] > (k === 'fps' ? 240 : 16384)))
          throw new CommandError(`${k} out of range`, 'BAD_FORMAT');
      }
    },
    apply: (p, a) => bump(p, {
      fps: a.fps !== undefined ? a.fps : p.fps,
      width: a.width !== undefined ? a.width : p.width,
      height: a.height !== undefined ? a.height : p.height
    })
  });

  register('track.add', {
    validate: (p, a) => {
      if (!schema.TRACK_KINDS.includes(a.kind)) throw new CommandError('bad track kind', 'BAD_KIND');
      if (p.tracks.length >= schema.LIMITS.maxTracks) throw new CommandError('track limit reached', 'LIMIT');
    },
    apply: (p, a) => {
      const track = schema.freshTrack({ kind: a.kind, name: a.name || '', idGen: a.idGen, order: p.tracks.length });
      if (a.id) track.id = a.id;
      return bump(p, { tracks: [...p.tracks, track] });
    }
  });

  register('track.remove', {
    validate: (p, a) => { if (!p.tracks.some(t => t.id === a.trackId)) throw new CommandError('track not found', 'NOT_FOUND'); },
    apply: (p, a) => bump(p, { tracks: p.tracks.filter(t => t.id !== a.trackId) })
  });

  register('track.update', {
    validate: (p, a) => { if (!p.tracks.some(t => t.id === a.trackId)) throw new CommandError('track not found', 'NOT_FOUND'); },
    apply: (p, a) => bump(p, {
      tracks: p.tracks.map(t => t.id === a.trackId
        ? { ...t, ...pick(a, ['name', 'locked', 'hidden', 'muted', 'solo', 'order']) }
        : t)
    })
  });

  register('track.reorder', {
    validate: (p, a) => {
      if (!p.tracks.some(t => t.id === a.trackId)) throw new CommandError('track not found', 'NOT_FOUND');
      if (!Number.isInteger(a.toOrder) || a.toOrder < 0 || a.toOrder >= p.tracks.length) throw new CommandError('bad order', 'BAD_ORDER');
    },
    apply: (p, a) => {
      const tracks = [...p.tracks];
      const from = tracks.findIndex(t => t.id === a.trackId);
      const [moved] = tracks.splice(from, 1);
      tracks.splice(a.toOrder, 0, moved);
      return bump(p, { tracks: tracks.map((t, i) => ({ ...t, order: i })) });
    }
  });

  register('marker.add', {
    validate: (p, a) => {
      if (!Number.isInteger(a.frame) || a.frame < 0) throw new CommandError('bad frame', 'BAD_FRAME');
      if (p.markers.length >= schema.LIMITS.maxMarkers) throw new CommandError('marker limit reached', 'LIMIT');
    },
    apply: (p, a) => {
      const marker = schema.freshMarker({ frame: a.frame, label: a.label || '', type: a.type || 'marker', idGen: a.idGen });
      if (a.id) marker.id = a.id;
      return bump(p, { markers: [...p.markers, marker].sort((x, y) => x.frame - y.frame) });
    }
  });

  register('marker.remove', {
    validate: (p, a) => { if (!p.markers.some(m => m.id === a.markerId)) throw new CommandError('marker not found', 'NOT_FOUND'); },
    apply: (p, a) => bump(p, { markers: p.markers.filter(m => m.id !== a.markerId) })
  });

  register('media.add', {
    validate: (p, a) => {
      if (!isObj(a.ref)) throw new CommandError('ref required', 'BAD_REF');
      if (p.media.length >= schema.LIMITS.maxMediaRefs) throw new CommandError('media limit reached', 'LIMIT');
    },
    apply: (p, a) => schema.addMediaRef(p, a.ref)
  });

  register('adjustments.set', {
    validate: (p, a) => {
      if (!isObj(a.values)) throw new CommandError('values required', 'BAD_VALUES');
      const allowed = new Set(Object.keys(schema.emptyAdjustments()));
      for (const key of Object.keys(a.values)) {
        if (!allowed.has(key) || key === 'curves' || key === 'hsl') throw new CommandError(`adjustment ${key} is not settable`, 'BAD_KEY');
        const v = a.values[key];
        if (key === 'enabled') { if (typeof v !== 'boolean') throw new CommandError('enabled must be boolean', 'BAD_VALUE'); continue; }
        if (typeof v !== 'number' || !Number.isFinite(v) || v < -1 || v > 2) throw new CommandError(`${v} out of range`, 'BAD_VALUE');
      }
    },
    apply: (p, a) => bump(p, { adjustments: { ...p.adjustments, ...a.values } })
  });

  register('adjustments.setCurve', {
    validate: (p, a) => {
      if (!['rgb', 'r', 'g', 'b'].includes(a.channel)) throw new CommandError('bad channel', 'BAD_CHANNEL');
      if (!Array.isArray(a.points) || a.points.length < 2 || a.points.length > 32) throw new CommandError('curve needs 2..32 points', 'BAD_POINTS');
      for (const pt of a.points) {
        if (!Array.isArray(pt) || pt.length !== 2 || pt.some(n => typeof n !== 'number' || n < 0 || n > 1))
          throw new CommandError('curve point must be [0..1,0..1]', 'BAD_POINT');
      }
    },
    apply: (p, a) => bump(p, { adjustments: { ...p.adjustments, curves: { ...p.adjustments.curves, [a.channel]: a.points.map(pt => [...pt]) } } })
  });

  register('caption.add', {
    validate: (p, a) => {
      if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > schema.LIMITS.maxTextLength) throw new CommandError('bad caption text', 'BAD_TEXT');
      if (!Number.isInteger(a.startFrame) || !Number.isInteger(a.endFrame) || a.startFrame < 0 || a.endFrame <= a.startFrame)
        throw new CommandError('bad caption range', 'BAD_RANGE');
    },
    apply: (p, a) => {
      const caption = {
        id: a.id || `cap_${Math.random().toString(36).slice(2, 10)}`,
        text: a.text.slice(0, schema.LIMITS.maxTextLength),
        startFrame: a.startFrame,
        endFrame: a.endFrame,
        lang: typeof a.lang === 'string' ? a.lang.slice(0, 16) : 'en',
        style: isObj(a.style) ? a.style : {}
      };
      return bump(p, { captions: [...p.captions, caption].sort((x, y) => x.startFrame - y.startFrame) });
    }
  });

  register('caption.update', {
    validate: (p, a) => { if (!p.captions.some(c => c.id === a.captionId)) throw new CommandError('caption not found', 'NOT_FOUND'); },
    apply: (p, a) => bump(p, {
      captions: p.captions.map(c => c.id === a.captionId
        ? { ...c, ...pick(a, ['text', 'startFrame', 'endFrame', 'lang', 'style']) }
        : c)
    })
  });

  register('caption.remove', {
    validate: (p, a) => { if (!p.captions.some(c => c.id === a.captionId)) throw new CommandError('caption not found', 'NOT_FOUND'); },
    apply: (p, a) => bump(p, { captions: p.captions.filter(c => c.id !== a.captionId) })
  });

  register('audio.set', {
    validate: (p, a) => {
      if (a.masterVolume !== undefined && (typeof a.masterVolume !== 'number' || a.masterVolume < 0 || a.masterVolume > 4))
        throw new CommandError('masterVolume 0..4', 'BAD_VOLUME');
      if (a.musicVolume !== undefined && (typeof a.musicVolume !== 'number' || a.musicVolume < 0 || a.musicVolume > 4))
        throw new CommandError('musicVolume 0..4', 'BAD_VOLUME');
      if (a.musicId !== undefined && a.musicId !== null && typeof a.musicId !== 'string') throw new CommandError('musicId bad', 'BAD_ID');
      if (a.ducking !== undefined && typeof a.ducking !== 'boolean') throw new CommandError('ducking bad', 'BAD_DUCK');
    },
    apply: (p, a) => bump(p, { audio: { ...p.audio, ...pick(a, ['masterVolume', 'musicVolume', 'musicId', 'ducking']) } })
  });

  register('export.setSettings', {
    validate: (p, a) => {
      if (a.settings !== null && !isObj(a.settings)) throw new CommandError('settings must be object or null', 'BAD_SETTINGS');
    },
    apply: (p, a) => bump(p, { exportSettings: a.settings === null ? null : { ...a.settings } })
  });

  function pick(source, keys) {
    const out = {};
    for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
    return out;
  }

  /* ---------- history ---------- */

  function createHistory(project, { limit = schema.LIMITS.maxHistoryOps } = {}) {
    schema.validateProject(project);
    let present = project;
    const undoStack = [];
    const redoStack = [];
    const listeners = new Set();

    const emit = (info) => { for (const fn of listeners) fn(info); };

    const apiObj = {
      get project() { return present; },
      get revision() { return present.revision; },
      get canUndo() { return undoStack.length > 0; },
      get canRedo() { return redoStack.length > 0; },
      get undoDepth() { return undoStack.length; },
      get redoDepth() { return redoStack.length; },
      onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

      execute(type, payload = {}) {
        const before = present;
        const after = executeRaw(before, type, payload);
        undoStack.push({ type, payload: { ...payload }, before });
        if (undoStack.length > limit) undoStack.shift();
        redoStack.length = 0;
        present = after;
        emit({ kind: 'execute', type, revision: present.revision });
        return present;
      },

      /* Batch several commands as one undo step. If any fails, state is untouched. */
      transaction(types) {
        if (!Array.isArray(types) || types.length === 0) throw new CommandError('transaction needs commands', 'EMPTY');
        const before = present;
        let cursor = present;
        try {
          for (const entry of types) {
            if (!isObj(entry) || typeof entry.type !== 'string') throw new CommandError('bad transaction entry', 'BAD_ENTRY');
            cursor = executeRaw(cursor, entry.type, entry.payload || {});
          }
        } catch (error) {
          present = before; // untouched
          throw error;
        }
        undoStack.push({ type: `transaction(${types.map(t => t.type).join(',')})`, payload: {}, before });
        if (undoStack.length > limit) undoStack.shift();
        redoStack.length = 0;
        present = cursor;
        emit({ kind: 'transaction', types: types.map(t => t.type), revision: present.revision });
        return present;
      },

      undo() {
        if (undoStack.length === 0) return present;
        const entry = undoStack.pop();
        redoStack.push({ type: entry.type, payload: entry.payload, before: present });
        present = entry.before;
        emit({ kind: 'undo', type: entry.type, revision: present.revision });
        return present;
      },

      redo() {
        if (redoStack.length === 0) return present;
        const entry = redoStack.pop();
        const after = executeRaw(present, entry.type, entry.payload);
        undoStack.push({ type: entry.type, payload: entry.payload, before: present });
        present = after;
        emit({ kind: 'redo', type: entry.type, revision: present.revision });
        return present;
      },

      /* Replace present wholesale (used by SYNC apply and draft reopen). */
      replace(next, { keepHistory = false } = {}) {
        schema.validateProject(next);
        if (!keepHistory) { undoStack.length = 0; redoStack.length = 0; }
        present = next;
        emit({ kind: 'replace', revision: present.revision });
        return present;
      }
    };
    return Object.freeze(apiObj);
  }

  return Object.freeze({ CommandError, register, has, executeRaw, createHistory, registryTypes: () => [...registry.keys()] });
});
