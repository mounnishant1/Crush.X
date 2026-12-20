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

  /* ---------- clip commands (shared by session + direct history use) ---------- */

  register('clip.add', {
    validate: (p, a) => {
      if (!p.tracks.some(t => t.id === a.trackId)) throw new CommandError('track not found', 'NOT_FOUND');
      timelineMod().addClip(p, { trackId: a.trackId, clip: a.clip, position: a.position || undefined });
    },
    apply: (p, a) => timelineMod().addClip(p, { trackId: a.trackId, clip: a.clip, position: a.position || undefined }).project
  });
  register('clip.remove', {
    validate: (p, a) => timelineMod().removeClip(p, { clipId: a.clipId, ripple: !!a.ripple }),
    apply: (p, a) => timelineMod().removeClip(p, { clipId: a.clipId, ripple: !!a.ripple }).project
  });
  register('clip.trim', {
    validate: (p, a) => timelineMod().trimClip(p, { clipId: a.clipId, edge: a.edge, toFrame: a.toFrame }),
    apply: (p, a) => timelineMod().trimClip(p, { clipId: a.clipId, edge: a.edge, toFrame: a.toFrame }).project
  });
  register('clip.split', {
    validate: (p, a) => timelineMod().splitClip(p, { clipId: a.clipId, atFrame: a.atFrame }),
    apply: (p, a) => timelineMod().splitClip(p, { clipId: a.clipId, atFrame: a.atFrame }).project
  });
  register('clip.move', {
    validate: (p, a) => timelineMod().moveClip(p, { clipId: a.clipId, toStartFrame: a.toStartFrame, toTrackId: a.toTrackId, mode: a.mode }),
    apply: (p, a) => timelineMod().moveClip(p, { clipId: a.clipId, toStartFrame: a.toStartFrame, toTrackId: a.toTrackId, mode: a.mode }).project
  });

  /* ---------- creative commands (text, stickers, speed, grouping) ---------- */

  const isNodeEnv = typeof module === 'object' && module.exports;
  function timelineMod() {
    if (isNodeEnv) return require('./timeline.cjs');
    if (typeof window !== 'undefined' && window.CrushXTimeline) return window.CrushXTimeline;
    throw new CommandError('timeline engine not loaded', 'NO_TIMELINE');
  }
  const ENGINE_GLOBALS = Object.freeze({
    text: 'CrushXTextEngine',
    stickers: 'CrushXStickerEngine',
    effects: 'CrushXEffectsEngine',
    audio: 'CrushXAudioEngine',
    captions: 'CrushXCaptionsEngine'
  });
  function engine(name) {
    // lazy resolution so browser script order never matters
    if (isNodeEnv) return require(`./${name}.cjs`);
    if (typeof window !== 'undefined') return window[ENGINE_GLOBALS[name]] || null;
    return null;
  }

  function findClipIn(project, clipId) {
    for (const t of project.tracks) {
      const c = t.clips.find(x => x.id === clipId);
      if (c) return { track: t, clip: c };
    }
    return null;
  }

  register('clip.text', {
    validate: (p, a) => {
      const found = a.clipId ? findClipIn(p, a.clipId) : null;
      if (a.clipId && !found) throw new CommandError('clip not found', 'NOT_FOUND');
      const textEng = engine('text');
      const payload = { content: a.content, style: a.style, animation: a.animation };
      if (textEng) textEng.validateTextPayload(payload);
      else {
        if (typeof a.content !== 'string' || !a.content.length || a.content.length > 4000)
          throw new CommandError('bad content', 'BAD_CONTENT');
      }
    },
    apply: (p, a) => {
      const found = a.clipId ? findClipIn(p, a.clipId) : null;
      const textEng = engine('text');
      const payload = textEng ? textEng.validateTextPayload({ content: a.content, style: a.style, animation: a.animation })
        : { content: a.content, style: a.style || {}, animation: a.animation || 'none' };
      if (found) {
        if (found.track.locked) throw new CommandError('track is locked', 'LOCKED');
        if (found.clip.kind !== 'text') throw new CommandError('clip is not a text clip', 'NOT_TEXT');
        return bump(p, {
          tracks: p.tracks.map(t => t.id === found.track.id
            ? { ...t, clips: t.clips.map(c => c.id === a.clipId ? { ...c, text: payload, label: payload.content.slice(0, 24) } : c) }
            : t)
        });
      }
      // create a new text clip at the playhead (or given frame)
      const track = p.tracks.find(t => t.kind === 'text' && !t.locked) || null;
      if (!track) throw new CommandError('no text track available', 'NO_TRACK');
      if (track.clips.length >= schema.LIMITS.maxClipsPerTrack) throw new CommandError('clip limit reached', 'LIMIT');
      const clip = schema.freshClip({
        kind: 'text',
        startFrame: Number.isInteger(a.startFrame) ? a.startFrame : 0,
        durationFrames: Number.isInteger(a.durationFrames) && a.durationFrames >= 1 ? a.durationFrames : 90,
        idGen: a.idGen
      });
      if (a.id) clip.id = a.id;
      clip.text = payload;
      clip.label = payload.content.slice(0, 24);
      return bump(p, {
        tracks: p.tracks.map(t => t.id === track.id ? { ...t, clips: [...t.clips, clip].sort((x, y) => x.startFrame - y.startFrame) } : t),
        durationFrames: Math.max(p.durationFrames, clip.startFrame + clip.durationFrames)
      });
    }
  });

  register('sticker.add', {
    validate: (p, a) => {
      const stickerEng = engine('stickers');
      const sticker = { ...((stickerEng && stickerEng.defaultSticker()) || {}), ...(a.sticker || {}) };
      if (stickerEng) stickerEng.validateSticker(sticker);
      if (p.tracks.every(t => t.kind !== 'sticker' || t.locked)) throw new CommandError('no sticker track available', 'NO_TRACK');
    },
    apply: (p, a) => {
      const stickerEng = engine('stickers');
      const base = stickerEng ? stickerEng.defaultSticker() : {};
      const sticker = stickerEng ? stickerEng.validateSticker({ ...base, ...(a.sticker || {}) }) : { ...base, ...(a.sticker || {}) };
      const track = p.tracks.find(t => t.kind === 'sticker' && !t.locked);
      if (!track) throw new CommandError('no sticker track available', 'NO_TRACK');
      const clip = schema.freshClip({
        kind: 'sticker',
        startFrame: sticker.timing.startFrame,
        durationFrames: sticker.timing.durationFrames,
        idGen: a.idGen
      });
      if (a.id) clip.id = a.id;
      clip.sticker = sticker;
      clip.label = sticker.emoji || sticker.assetId || 'sticker';
      return bump(p, {
        tracks: p.tracks.map(t => t.id === track.id ? { ...t, clips: [...t.clips, clip].sort((x, y) => x.startFrame - y.startFrame) } : t),
        durationFrames: Math.max(p.durationFrames, clip.startFrame + clip.durationFrames)
      });
    }
  });

  register('sticker.update', {
    validate: (p, a) => {
      const found = findClipIn(p, a.clipId);
      if (!found) throw new CommandError('clip not found', 'NOT_FOUND');
      if (found.clip.kind !== 'sticker') throw new CommandError('not a sticker clip', 'NOT_STICKER');
      const stickerEng = engine('stickers');
      if (stickerEng) stickerEng.validateSticker({ ...found.clip.sticker, ...(a.patch || {}) });
    },
    apply: (p, a) => {
      const found = findClipIn(p, a.clipId);
      const stickerEng = engine('stickers');
      const merged = { ...found.clip.sticker, ...(a.patch || {}) };
      const sticker = stickerEng ? stickerEng.validateSticker(merged) : merged;
      return bump(p, {
        tracks: p.tracks.map(t => t.id === found.track.id
          ? { ...t, clips: t.clips.map(c => c.id === a.clipId ? { ...c, sticker } : c) }
          : t)
      });
    }
  });

  register('sticker.remove', {
    validate: (p, a) => {
      const found = findClipIn(p, a.clipId);
      if (!found) throw new CommandError('clip not found', 'NOT_FOUND');
      if (found.clip.kind !== 'sticker') throw new CommandError('not a sticker clip', 'NOT_STICKER');
    },
    apply: (p, a) => {
      const found = findClipIn(p, a.clipId);
      const tracks = p.tracks.map(t => t.id === found.track.id ? { ...t, clips: t.clips.filter(c => c.id !== a.clipId) } : t);
      const durationFrames = tracks.reduce((end, t) => t.clips.reduce((e, c) => Math.max(e, c.startFrame + c.durationFrames), end), 0);
      return bump(p, { tracks, durationFrames });
    }
  });

  register('clip.speedRamp', {
    validate: (p, a) => {
      const found = a.clipId ? findClipIn(p, a.clipId) : null;
      if (!found) throw new CommandError('clip not found', 'NOT_FOUND');
      if (found.track.locked) throw new CommandError('track is locked', 'LOCKED');
      const frames = Array.isArray(a.keyframes) ? a.keyframes : null;
      if (frames) {
        if (frames.length < 2 || frames.length > 64) throw new CommandError('need 2..64 keyframes', 'BAD_KF');
        for (const kf of frames) {
          if (!Number.isInteger(kf.frame) || kf.frame < 0 || !(kf.speed > 0 && kf.speed <= 16))
            throw new CommandError('bad speed keyframe', 'BAD_KF');
        }
      } else {
        const from = a.from == null ? 1 : a.from;
        const to = a.to == null ? 2 : a.to;
        if (!(from > 0 && from <= 16 && to > 0 && to <= 16)) throw new CommandError('speeds must be (0,16]', 'BAD_SPEED');
      }
    },
    apply: (p, a) => {
      const found = findClipIn(p, a.clipId);
      let keyframes = a.keyframes;
      if (!keyframes) {
        const from = a.from == null ? 1 : a.from;
        const to = a.to == null ? 2 : a.to;
        const dur = found.clip.durationFrames;
        keyframes = [
          { frame: 0, speed: from },
          { frame: Math.max(1, Math.floor(dur / 2)), speed: (from + to) / 2 },
          { frame: Math.max(2, dur - 1), speed: to }
        ];
      }
      return bump(p, {
        tracks: p.tracks.map(t => t.id === found.track.id
          ? { ...t, clips: t.clips.map(c => c.id === a.clipId ? { ...c, speedKeyframes: keyframes.map(k => ({ ...k })) } : c) }
          : t)
      });
    }
  });

  register('clip.reverse', {
    validate: (p, a) => { if (!findClipIn(p, a.clipId)) throw new CommandError('clip not found', 'NOT_FOUND'); },
    apply: (p, a) => {
      const found = findClipIn(p, a.clipId);
      return bump(p, {
        tracks: p.tracks.map(t => t.id === found.track.id
          ? { ...t, clips: t.clips.map(c => c.id === a.clipId ? { ...c, reversed: !c.reversed } : c) }
          : t)
      });
    }
  });

  register('clip.loop', {
    validate: (p, a) => { if (!findClipIn(p, a.clipId)) throw new CommandError('clip not found', 'NOT_FOUND'); },
    apply: (p, a) => {
      const found = findClipIn(p, a.clipId);
      return bump(p, {
        tracks: p.tracks.map(t => t.id === found.track.id
          ? { ...t, clips: t.clips.map(c => c.id === a.clipId ? { ...c, loop: !c.loop } : c) }
          : t)
      });
    }
  });

  register('clip.freeze', {
    validate: (p, a) => {
      const found = findClipIn(p, a.clipId);
      if (!found) throw new CommandError('clip not found', 'NOT_FOUND');
      if (!Number.isInteger(a.atFrame) || a.atFrame < 0) throw new CommandError('bad atFrame', 'BAD_FRAME');
      if (found.track.locked) throw new CommandError('track is locked', 'LOCKED');
    },
    apply: (p, a) => {
      const found = findClipIn(p, a.clipId);
      const dur = Number.isInteger(a.durationFrames) && a.durationFrames >= 1 ? a.durationFrames : 30;
      const at = Math.max(found.clip.startFrame + 1, Math.min(a.atFrame, found.clip.startFrame + found.clip.durationFrames - 1));
      const clip = found.clip;
      const leftDur = at - clip.startFrame;
      const rightStart = at + dur;
      const rightDur = clip.startFrame + clip.durationFrames - at;
      // split original around the freeze: left keeps id, right becomes a tail
      const left = { ...clip, durationFrames: leftDur, transitionOut: null, keyframes: clip.keyframes.filter(k => k.frame < leftDur) };
      const right = {
        ...clip,
        id: `${clip.id}_tail${at}`,
        startFrame: rightStart,
        durationFrames: rightDur,
        sourceIn: clip.sourceIn + leftDur,
        keyframes: clip.keyframes.filter(k => k.frame >= leftDur).map(k => ({ ...k, frame: k.frame - leftDur })),
        transitionIn: null,
        groupId: clip.groupId
      };
      const freezeClip = schema.freshClip({
        kind: clip.kind,
        startFrame: at,
        durationFrames: dur,
        sourceIn: clip.sourceIn + leftDur,
        mediaId: clip.mediaId,
        idGen: a.idGen
      });
      freezeClip.id = a.id || `${clip.id}_frz${at}`;
      freezeClip.frozen = true;
      freezeClip.label = `${clip.label || 'clip'} freeze`;
      freezeClip.groupId = clip.groupId;
      // ripple everything that started at/after the freeze point (except the split original)
      const shifted = found.track.clips
        .filter(c => c.id !== clip.id)
        .map(c => c.startFrame >= at ? { ...c, startFrame: c.startFrame + dur } : c);
      const nextTrack = {
        ...found.track,
        clips: [...shifted, left, freezeClip, right].sort((x, y) => x.startFrame - y.startFrame)
      };
      const durationFrames = p.tracks.reduce((end, t) => (t.id === nextTrack.id ? nextTrack : t)
        .clips.reduce((e, c) => Math.max(e, c.startFrame + c.durationFrames), end), 0);
      return bump(p, {
        tracks: p.tracks.map(t => t.id === found.track.id ? nextTrack : t),
        durationFrames
      });
    }
  });

  register('clip.setEffect', {
    validate: (p, a) => {
      const found = findClipIn(p, a.clipId);
      if (!found) throw new CommandError('clip not found', 'NOT_FOUND');
      const fx = engine('effects');
      if (a.effect && fx) fx.validateEffect({ type: a.effect, timing: a.timing || { startFrame: 0, durationFrames: 60 }, intensity: a.intensity == null ? 1 : a.intensity });
      else if (a.effect && typeof a.effect !== 'string') throw new CommandError('effect must be a type string', 'BAD_EFFECT');
    },
    apply: (p, a) => {
      const found = findClipIn(p, a.clipId);
      return bump(p, {
        tracks: p.tracks.map(t => t.id === found.track.id
          ? { ...t, clips: t.clips.map(c => c.id === a.clipId ? { ...c, effect: a.effect ? { type: a.effect, intensity: a.intensity == null ? 1 : a.intensity, params: a.params || {} } : null } : c) }
          : t)
      });
    }
  });

  register('clip.group', {
    validate: (p, a) => {
      if (!Array.isArray(a.clipIds) || a.clipIds.length < 2) throw new CommandError('need >=2 clip ids', 'FEW_CLIPS');
      for (const id of a.clipIds) if (!findClipIn(p, id)) throw new CommandError(`clip ${id} not found`, 'NOT_FOUND');
    },
    apply: (p, a) => {
      const ids = new Set(a.clipIds);
      const groupId = a.groupId || `grp_${Math.random().toString(36).slice(2, 10)}`;
      return bump(p, {
        tracks: p.tracks.map(t => ({
          ...t,
          clips: t.clips.map(c => ids.has(c.id) ? { ...c, groupId } : c)
        }))
      });
    }
  });

  register('clip.ungroup', {
    validate: (p, a) => { if (a.clipId && !findClipIn(p, a.clipId)) throw new CommandError('clip not found', 'NOT_FOUND'); },
    apply: (p, a) => {
      const found = a.clipId ? findClipIn(p, a.clipId) : null;
      const gid = found ? found.clip.groupId : null;
      return bump(p, {
        tracks: p.tracks.map(t => ({
          ...t,
          clips: t.clips.map(c => {
            const inScope = found ? c.groupId && c.groupId === gid : !!c.groupId;
            if (!inScope) return c;
            const { groupId, ...rest } = c;
            void groupId;
            return rest;
          })
        }))
      });
    }
  });

  register('track.group', {
    validate: (p, a) => {
      if (!Array.isArray(a.trackIds) || a.trackIds.length < 2) throw new CommandError('need >=2 track ids', 'FEW_TRACKS');
      for (const id of a.trackIds) if (!p.tracks.some(t => t.id === id)) throw new CommandError(`track ${id} not found`, 'NOT_FOUND');
    },
    apply: (p, a) => {
      const ids = new Set(a.trackIds);
      const groupId = a.groupId || `tgrp_${Math.random().toString(36).slice(2, 10)}`;
      return bump(p, { tracks: p.tracks.map(t => ids.has(t.id) ? { ...t, groupId } : t) });
    }
  });

  register('timeline.beatSync', {
    validate: (p, a) => {
      const beats = a.beats;
      if (beats !== undefined) {
        if (!Array.isArray(beats) || beats.length < 2) throw new CommandError('beats need >=2 frames', 'FEW_BEATS');
        for (const b of beats) if (!Number.isInteger(b) || b < 0) throw new CommandError('bad beat frame', 'BAD_FRAME');
      }
      const audioEng = engine('audio');
      if (a.pcm && audioEng) audioEng.detectBeats(a.pcm); // throws on bad input
    },
    apply: (p, a) => {
      let beats = a.beats;
      if (!beats && a.pcm) {
        const audioEng = engine('audio');
        beats = audioEng.detectBeats(a.pcm, a.beatOptions || {}).beats;
      }
      if (!beats || beats.length < 2) throw new CommandError('no beats detected', 'NO_BEATS');
      const existing = new Set(p.markers.map(m => m.frame));
      const markers = [...p.markers];
      for (const frame of beats) {
        if (existing.has(frame)) continue;
        if (markers.length >= schema.LIMITS.maxMarkers) break;
        markers.push(schema.freshMarker({ frame, type: 'beat', label: 'beat' }));
        existing.add(frame);
      }
      return bump(p, { markers: markers.sort((x, y) => x.frame - y.frame) });
    }
  });

  register('caption.auto', {
    validate: (p, a) => {
      if (Array.isArray(a.cues)) {
        if (!a.cues.length) throw new CommandError('empty cues', 'NO_CUES');
        for (const cue of a.cues) {
          if (!cue || typeof cue.text !== 'string' || !cue.text.trim()) throw new CommandError('cue text required', 'BAD_CUE');
          if (!Number.isFinite(cue.startMs) || !Number.isFinite(cue.endMs) || cue.endMs <= cue.startMs) throw new CommandError('cue timing invalid', 'BAD_CUE');
        }
      } else if (!a.requiresCapability) {
        throw new CommandError('cues required without provider capability', 'NO_CUES');
      }
    },
    apply: (p, a) => {
      const fps = p.fps || 30;
      const incoming = (a.cues || []).map((cue, i) => ({
        id: cue.id || `cap_${i + 1}_${Math.round(cue.startMs)}`,
        text: cue.text.trim().slice(0, 500),
        startFrame: Math.max(0, Math.round(cue.startMs / 1000 * fps)),
        endFrame: Math.max(1, Math.round(cue.endMs / 1000 * fps)),
        lang: cue.lang || a.language || 'en',
        style: a.style || { preset: a.animated ? 'social' : 'caption', animated: !!a.animated, animation: a.animated ? 'pop' : 'fade' }
      }));
      const merged = [...p.captions];
      for (const cap of incoming) {
        const idx = merged.findIndex(c => c.id === cap.id);
        if (idx >= 0) merged[idx] = cap;
        else merged.push(cap);
      }
      merged.sort((x, y) => x.startFrame - y.startFrame);
      return bump(p, { captions: merged });
    }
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
