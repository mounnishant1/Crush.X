/* CrushX Editor Core — canonical project schema.
 * Versioned, validated, JSON-serializable project state shared by every
 * editor entry point. Pure data + validation: no I/O, no DOM.
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXEditorSchema = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  const SCHEMA_VERSION = 1;
  const LIMITS = Object.freeze({
    maxTracks: 64,
    maxClipsPerTrack: 2000,
    maxTotalClips: 8000,
    maxMarkers: 500,
    maxTextLength: 4000,
    maxKeyframesPerClip: 4000,
    maxDurationSeconds: 60 * 60 * 6, // six hours of composition
    maxMediaRefs: 2000,
    maxHistoryOps: 500
  });

  const TRACK_KINDS = Object.freeze(['video', 'audio', 'text', 'caption', 'sticker', 'overlay', 'effect', 'adjustment', 'voiceover']);
  const CLIP_KINDS = Object.freeze(['media', 'text', 'sticker', 'effect', 'adjustment', 'audio', 'voiceover', 'nested', 'color', 'solid']);

  class EditorValidationError extends Error {
    constructor(message, path) {
      super(path ? `${message} at ${path}` : message);
      this.name = 'EditorValidationError';
      this.path = path || null;
    }
  }

  const fail = (message, path) => { throw new EditorValidationError(message, path); };
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const isFrame = v => Number.isInteger(v) && v >= 0;
  const check = (cond, message, path) => { if (!cond) fail(message, path); };

  function freshId(prefix, idGen) {
    if (typeof idGen === 'function') return String(idGen());
    return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
  }

  function freshProject({ accountId = '', name = 'Untitled', idGen, now = Date.now } = {}) {
    check(typeof accountId === 'string', 'accountId must be a string', 'accountId');
    return {
      schemaVersion: SCHEMA_VERSION,
      id: freshId('prj', idGen),
      accountId: accountId.slice(0, 128),
      name: String(name).slice(0, 200),
      createdAt: Number.isFinite(now()) ? now() : 0,
      updatedAt: Number.isFinite(now()) ? now() : 0,
      fps: 30,
      width: 1080,
      height: 1920,
      durationFrames: 0,
      tracks: [],
      markers: [],
      media: [],
      adjustments: emptyAdjustments(),
      captions: [],
      audio: { masterVolume: 1, musicId: null, musicVolume: 0.8, ducking: false },
      interactive: [],
      exportSettings: null,
      revision: 0
    };
  }

  function emptyAdjustments() {
    return {
      exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0,
      highlights: 0, shadows: 0, whites: 0, blacks: 0, clarity: 0,
      vignette: 0, grain: 0, sharpness: 0, fade: 0,
      curves: { rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] },
      hsl: { hue: 0, sat: 0, lum: 0, range: 0 },
      intensity: 1,
      enabled: true
    };
  }

  function freshTrack({ kind = 'video', name = '', idGen, order = 0, id = null } = {}) {
    check(TRACK_KINDS.includes(kind), `unknown track kind ${kind}`, 'kind');
    check(id === null || (typeof id === 'string' && id.length > 0), 'id must be a non-empty string', 'id');
    return {
      id: id || freshId('trk', idGen),
      kind,
      name: String(name).slice(0, 80),
      order,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      clips: []
    };
  }

  function freshClip({ kind = 'media', startFrame = 0, durationFrames = 1, sourceIn = 0, mediaId = null, idGen, id = null } = {}) {
    check(CLIP_KINDS.includes(kind), `unknown clip kind ${kind}`, 'kind');
    check(id === null || (typeof id === 'string' && id.length > 0), 'id must be a non-empty string', 'id');
    check(isFrame(startFrame), 'startFrame must be a non-negative integer', 'startFrame');
    check(Number.isInteger(durationFrames) && durationFrames >= 1, 'durationFrames must be >= 1', 'durationFrames');
    check(isFrame(sourceIn), 'sourceIn must be a non-negative integer', 'sourceIn');
    return {
      id: id || freshId('clp', idGen),
      kind,
      mediaId,
      startFrame,
      durationFrames,
      sourceIn,
      speed: 1,
      volume: 1,
      opacity: 1,
      transform: { x: 0, y: 0, scale: 1, rotation: 0 },
      text: null,
      sticker: null,
      effect: null,
      transitionIn: null,
      transitionOut: null,
      keyframes: [],
      label: ''
    };
  }

  function freshMarker({ frame = 0, label = '', type = 'marker', idGen } = {}) {
    check(isFrame(frame), 'marker frame must be a non-negative integer', 'frame');
    return { id: freshId('mrk', idGen), frame, label: String(label).slice(0, 80), type };
  }

  /* ---------- validation ---------- */

  function validateProject(project) {
    check(isObj(project), 'project must be an object', '');
    check(project.schemaVersion === SCHEMA_VERSION,
      `unsupported schemaVersion ${project.schemaVersion} (expected ${SCHEMA_VERSION})`, 'schemaVersion');
    check(typeof project.id === 'string' && project.id.length > 0, 'id required', 'id');
    check(typeof project.accountId === 'string', 'accountId must be a string', 'accountId');
    check(Number.isInteger(project.fps) && project.fps >= 1 && project.fps <= 240, 'fps must be 1..240', 'fps');
    check(Number.isInteger(project.width) && project.width >= 1 && project.width <= 16384, 'width invalid', 'width');
    check(Number.isInteger(project.height) && project.height >= 1 && project.height <= 16384, 'height invalid', 'height');
    check(isFrame(project.durationFrames), 'durationFrames invalid', 'durationFrames');
    check(project.durationFrames / project.fps <= LIMITS.maxDurationSeconds,
      'duration exceeds maximum', 'durationFrames');
    check(Array.isArray(project.tracks), 'tracks must be an array', 'tracks');
    check(project.tracks.length <= LIMITS.maxTracks, `at most ${LIMITS.maxTracks} tracks`, 'tracks');
    check(Array.isArray(project.markers), 'markers must be an array', 'markers');
    check(project.markers.length <= LIMITS.maxMarkers, `at most ${LIMITS.maxMarkers} markers`, 'markers');
    check(Array.isArray(project.media), 'media must be an array', 'media');
    check(project.media.length <= LIMITS.maxMediaRefs, 'too many media refs', 'media');

    let totalClips = 0;
    const seenIds = new Set();
    project.tracks.forEach((track, ti) => {
      const tp = `tracks[${ti}]`;
      check(isObj(track), 'track must be an object', tp);
      check(typeof track.id === 'string' && track.id.length > 0, 'track id required', `${tp}.id`);
      check(!seenIds.has(track.id), `duplicate id ${track.id}`, `${tp}.id`);
      seenIds.add(track.id);
      check(TRACK_KINDS.includes(track.kind), `unknown track kind ${track.kind}`, `${tp}.kind`);
      check(Array.isArray(track.clips), 'clips must be an array', `${tp}.clips`);
    if (track.groupId !== undefined && track.groupId !== null) {
      check(typeof track.groupId === 'string' && track.groupId.length <= 64, 'track groupId must be a short string', `${tp}.groupId`);
    }
      check(track.clips.length <= LIMITS.maxClipsPerTrack, 'too many clips on track', `${tp}.clips`);
      totalClips += track.clips.length;
      track.clips.forEach((clip, ci) => {
        const cp = `${tp}.clips[${ci}]`;
        check(isObj(clip), 'clip must be an object', cp);
        check(typeof clip.id === 'string' && clip.id.length > 0, 'clip id required', `${cp}.id`);
        check(!seenIds.has(clip.id), `duplicate id ${clip.id}`, `${cp}.id`);
        seenIds.add(clip.id);
        check(CLIP_KINDS.includes(clip.kind), `unknown clip kind ${clip.kind}`, `${cp}.kind`);
        check(isFrame(clip.startFrame), 'startFrame invalid', `${cp}.startFrame`);
        check(Number.isInteger(clip.durationFrames) && clip.durationFrames >= 1, 'durationFrames invalid', `${cp}.durationFrames`);
        check(clip.startFrame + clip.durationFrames <= project.fps * LIMITS.maxDurationSeconds,
          'clip exceeds maximum duration', `${cp}.durationFrames`);
        check(isFrame(clip.sourceIn), 'sourceIn invalid', `${cp}.sourceIn`);
        check(typeof clip.speed === 'number' && clip.speed > 0 && clip.speed <= 16, 'speed must be (0,16]', `${cp}.speed`);
        check(Array.isArray(clip.keyframes), 'keyframes must be an array', `${cp}.keyframes`);
        // creative fields (optional)
        if (clip.speedKeyframes !== undefined && clip.speedKeyframes !== null) {
          check(Array.isArray(clip.speedKeyframes) && clip.speedKeyframes.length <= 64, 'speedKeyframes must be an array (<=64)', `${cp}.speedKeyframes`);
          clip.speedKeyframes.forEach((kf, ki) => {
            check(isObj(kf) && isFrame(kf.frame) && typeof kf.speed === 'number' && kf.speed > 0 && kf.speed <= 16,
              'speed keyframe must be {frame, speed:(0,16]}', `${cp}.speedKeyframes[${ki}]`);
          });
        }
        for (const flag of ['reversed', 'loop', 'frozen']) {
          if (clip[flag] !== undefined) check(typeof clip[flag] === 'boolean', `${flag} must be boolean`, `${cp}.${flag}`);
        }
        if (clip.groupId !== undefined && clip.groupId !== null) {
          check(typeof clip.groupId === 'string' && clip.groupId.length <= 64, 'groupId must be a short string', `${cp}.groupId`);
        }
        if (clip.text !== undefined && clip.text !== null) {
          check(isObj(clip.text), 'text must be an object', `${cp}.text`);
          check(typeof clip.text.content === 'string' && clip.text.content.length > 0 && clip.text.content.length <= LIMITS.maxTextLength,
            'text.content must be 1..maxTextLength', `${cp}.text.content`);
          if (clip.text.size !== undefined) check(typeof clip.text.size === 'number' && clip.text.size >= 8 && clip.text.size <= 720, 'text.size 8..720', `${cp}.text.size`);
          if (clip.text.style !== undefined) check(isObj(clip.text.style), 'text.style must be an object', `${cp}.text.style`);
          if (clip.text.animation !== undefined) check(typeof clip.text.animation === 'string', 'text.animation must be a string', `${cp}.text.animation`);
        }
        if (clip.sticker !== undefined && clip.sticker !== null) {
          check(isObj(clip.sticker), 'sticker must be an object', `${cp}.sticker`);
          check(typeof clip.sticker.kind === 'string', 'sticker.kind required', `${cp}.sticker.kind`);
          if (clip.sticker.timing !== undefined) {
            check(isObj(clip.sticker.timing) && isFrame(clip.sticker.timing.startFrame) &&
              Number.isInteger(clip.sticker.timing.durationFrames) && clip.sticker.timing.durationFrames >= 1,
              'sticker.timing invalid', `${cp}.sticker.timing`);
          }
        }
        check(clip.keyframes.length <= LIMITS.maxKeyframesPerClip, 'too many keyframes', `${cp}.keyframes`);
        clip.keyframes.forEach((kf, ki) => {
          const kp = `${cp}.keyframes[${ki}]`;
          check(isObj(kf) && isFrame(kf.frame), 'keyframe frame invalid', `${kp}.frame`);
          check(typeof kf.property === 'string' && kf.property.length > 0, 'keyframe property required', `${kp}.property`);
        });
      });
    });
    check(totalClips <= LIMITS.maxTotalClips, 'too many clips in project', 'tracks');

    project.markers.forEach((m, i) => {
      check(isObj(m) && typeof m.id === 'string' && isFrame(m.frame), 'marker invalid', `markers[${i}]`);
      check(!seenIds.has(m.id), `duplicate id ${m.id}`, `markers[${i}].id`);
      seenIds.add(m.id);
    });

    const adj = project.adjustments;
    check(isObj(adj), 'adjustments must be an object', 'adjustments');
    for (const key of ['exposure', 'contrast', 'saturation', 'temperature', 'tint', 'highlights', 'shadows',
      'whites', 'blacks', 'clarity', 'vignette', 'grain', 'sharpness', 'fade', 'intensity']) {
      check(typeof adj[key] === 'number' && Number.isFinite(adj[key]), `adjustment ${key} must be a finite number`, `adjustments.${key}`);
      check(adj[key] >= -1 && adj[key] <= 2, `adjustment ${key} out of range [-1,2]`, `adjustments.${key}`);
    }
    check(typeof adj.enabled === 'boolean', 'adjustments.enabled must be boolean', 'adjustments.enabled');
    for (const curveKey of ['rgb', 'r', 'g', 'b']) {
      const curve = adj.curves && adj.curves[curveKey];
      check(Array.isArray(curve) && curve.length >= 2 && curve.length <= 32,
        `curve ${curveKey} must have 2..32 points`, `adjustments.curves.${curveKey}`);
      curve.forEach((pt, i) => {
        check(Array.isArray(pt) && pt.length === 2 && pt.every(n => typeof n === 'number' && n >= 0 && n <= 1),
          'curve point must be [0..1, 0..1]', `adjustments.curves.${curveKey}[${i}]`);
      });
    }
    check(isObj(project.audio), 'audio must be an object', 'audio');
    check(typeof project.audio.masterVolume === 'number' && project.audio.masterVolume >= 0 && project.audio.masterVolume <= 4,
      'masterVolume must be 0..4', 'audio.masterVolume');
    check(Array.isArray(project.captions), 'captions must be an array', 'captions');
    check(Array.isArray(project.interactive), 'interactive must be an array', 'interactive');
    check(project.revision === undefined || (Number.isInteger(project.revision) && project.revision >= 0),
      'revision must be a non-negative integer', 'revision');
    return true;
  }

  /* ---------- serialization ---------- */

  function serializeProject(project) {
    validateProject(project);
    return JSON.stringify(project);
  }

  function parseProject(json) {
    let raw;
    try {
      raw = JSON.parse(json);
    } catch (error) {
      throw new EditorValidationError(`project JSON is corrupt: ${error.message}`, '');
    }
    if (raw && typeof raw === 'object' && raw.schemaVersion !== SCHEMA_VERSION) {
      const migrated = migrateProject(raw);
      validateProject(migrated);
      return migrated;
    }
    validateProject(raw);
    return raw;
  }

  function migrateProject(raw) {
    if (!isObj(raw)) fail('project must be an object', '');
    // Version 0 (pre-release drafts) had no schemaVersion and used `clips` at top level.
    if (raw.schemaVersion === undefined && Array.isArray(raw.tracks)) {
      const base = freshProject({ accountId: typeof raw.accountId === 'string' ? raw.accountId : '', name: typeof raw.name === 'string' ? raw.name : 'Untitled' });
      const tracks = raw.tracks.filter(isObj).map((t, i) => ({
        ...freshTrack({ kind: TRACK_KINDS.includes(t.kind) ? t.kind : 'video', name: typeof t.name === 'string' ? t.name : '', order: i }),
        id: typeof t.id === 'string' ? t.id : freshId('trk'),
        locked: !!t.locked, hidden: !!t.hidden, muted: !!t.muted, solo: !!t.solo,
        clips: (Array.isArray(t.clips) ? t.clips : []).filter(isObj).map(c => ({
          ...freshClip({
            kind: CLIP_KINDS.includes(c.kind) ? c.kind : 'media',
            startFrame: isFrame(c.startFrame) ? c.startFrame : 0,
            durationFrames: Number.isInteger(c.durationFrames) && c.durationFrames >= 1 ? c.durationFrames : 1,
            sourceIn: isFrame(c.sourceIn) ? c.sourceIn : 0
          }),
          id: typeof c.id === 'string' ? c.id : freshId('clp'),
          mediaId: typeof c.mediaId === 'string' ? c.mediaId : null,
          speed: typeof c.speed === 'number' && c.speed > 0 ? c.speed : 1,
          label: typeof c.label === 'string' ? c.label.slice(0, 80) : ''
        }))
      }));
      const project = { ...base, tracks, name: base.name };
      if (typeof raw.id === 'string' && raw.id) project.id = raw.id;
      project.durationFrames = tracks.reduce((end, t) =>
        t.clips.reduce((e, c) => Math.max(e, c.startFrame + c.durationFrames), end), 0);
      project.revision = 0;
      return project;
    }
    fail(`cannot migrate schemaVersion ${raw && raw.schemaVersion}`, 'schemaVersion');
    return null;
  }

  /* ---------- media refs ---------- */

  function addMediaRef(project, ref) {
    check(isObj(project), 'project must be an object', '');
    check(isObj(ref), 'media ref must be an object', 'ref');
    check(typeof ref.id === 'string' && ref.id.length > 0, 'media id required', 'ref.id');
    check(['image', 'video', 'audio'].includes(ref.type), 'media type must be image|video|audio', 'ref.type');
    check(typeof ref.uri === 'string' && ref.uri.length > 0, 'media uri required', 'ref.uri');
    check(ref.durationFrames === undefined || isFrame(ref.durationFrames), 'durationFrames invalid', 'ref.durationFrames');
    if (project.media.some(m => m.id === ref.id)) return project;
    const next = { ...project, media: [...project.media, { ...ref }], revision: project.revision + 1, updatedAt: Date.now() };
    validateProject(next);
    return next;
  }

  return Object.freeze({
    SCHEMA_VERSION,
    LIMITS,
    TRACK_KINDS,
    CLIP_KINDS,
    EditorValidationError,
    freshProject,
    freshTrack,
    freshClip,
    freshMarker,
    emptyAdjustments,
    validateProject,
    serializeProject,
    parseProject,
    migrateProject,
    addMediaRef
  });
});
