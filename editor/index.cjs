/* CrushX Editor Core — composition root.
 * createEditor() wires schema + history + timeline + clock + adjustments +
 * export planning into one typed, versioned editing session shared by every
 * editor entry point (camera, story, reel, feed, gallery, chat, profile…).
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXEditor = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  const isNode = typeof module === 'object' && module.exports;
  const schema = isNode ? require('./schema.cjs') : (typeof window !== 'undefined' ? window.CrushXEditorSchema : null);
  const commands = isNode ? require('./commands.cjs') : (typeof window !== 'undefined' ? window.CrushXEditorCommands : null);
  const timeline = isNode ? require('./timeline.cjs') : (typeof window !== 'undefined' ? window.CrushXTimeline : null);
  const clockMod = isNode ? require('./clock.cjs') : (typeof window !== 'undefined' ? window.CrushXEditorClock : null);
  const color = isNode ? require('./adjustments.cjs') : (typeof window !== 'undefined' ? window.CrushXColorEngine : null);
  const exportPlan = isNode ? require('./export-plan.cjs') : (typeof window !== 'undefined' ? window.CrushXExportPlan : null);

  class EditorSessionError extends Error {
    constructor(message, code) { super(message); this.name = 'EditorSessionError'; this.code = code || 'SESSION_FAILED'; }
  }

  function createEditor(options = {}) {
    const {
      accountId = '',
      name = 'Untitled',
      fps = 30,
      width = 1080,
      height = 1920,
      idGen,
      now = Date.now,
      displayHz = 60,
      entryPoint = 'draft',
      historyLimit = schema.LIMITS.maxHistoryOps
    } = options;

    if (!['camera', 'selfie', 'snap', 'story', 'reel', 'feed', 'carousel', 'gallery', 'chat',
      'profile', 'profileCover', 'highlightCover', 'avatar', 'lens', 'liveReplay',
      'callRecording', 'aura', 'draft', 'template', 'published'].includes(entryPoint))
      throw new EditorSessionError(`unknown entry point ${entryPoint}`, 'BAD_ENTRY_POINT');

    let project = schema.freshProject({ accountId, name, idGen, now });
    project.fps = fps;
    project.width = width;
    project.height = height;
    schema.validateProject(project);

    const history = commands.createHistory(project, { limit: historyLimit });
    const clock = clockMod.createClock({ fps, displayHz });
    clock.setDuration(project.durationFrames);

    const listeners = new Set();
    const notify = (info) => {
      for (const fn of listeners) fn(info);
    };

    const syncClock = () => { clock.setDuration(history.project.durationFrames); };

    const session = {
      entryPoint,
      get project() { return history.project; },
      get revision() { return history.revision; },
      clock,
      color,
      exportPlan,

      onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

      execute(type, payload = {}) {
        const next = history.execute(type, { ...payload, __now: now() });
        syncClock();
        notify({ kind: 'execute', type, revision: next.revision });
        return next;
      },

      transaction(entries) {
        const next = history.transaction(entries.map(e => ({ ...e, payload: { ...(e.payload || {}), __now: now() } })));
        syncClock();
        notify({ kind: 'transaction', revision: next.revision });
        return next;
      },

      undo() { const next = history.undo(); syncClock(); notify({ kind: 'undo', revision: next.revision }); return next; },
      redo() { const next = history.redo(); syncClock(); notify({ kind: 'redo', revision: next.revision }); return next; },
      get canUndo() { return history.canUndo; },
      get canRedo() { return history.canRedo; },

      /* Timeline shortcuts operate through the command history. */
      addTrack(kind, trackName = '') { return session.execute('track.add', { kind, name: trackName }); },
      removeTrack(trackId) { return session.execute('track.remove', { trackId }); },

      addClip(trackId, clipFields) {
        const track = history.project.tracks.find(t => t.id === trackId);
        if (!track) throw new EditorSessionError('track not found', 'NOT_FOUND');
        const clip = schema.freshClip({ ...clipFields, idGen });
        if (clipFields && clipFields.id) clip.id = clipFields.id;
        const position = clipFields && clipFields.position === 'start' ? 'start'
          : clipFields && clipFields.position === 'end' ? 'end'
          : Number.isInteger(clipFields && clipFields.startFrame) ? 'explicit'
          : 'end';
        // validate placement through timeline first (overlap rules), then commit
        timeline.addClip(history.project, { trackId, clip, position });
        return session.execute('clip.add', { trackId, clip, position });
      },

      /* Direct timeline mutations are wrapped as commands so undo works. */
      trimClip(clipId, edge, toFrame) {
        timeline.trimClip(history.project, { clipId, edge, toFrame });
        return session.execute('clip.trim', { clipId, edge, toFrame });
      },
      splitClip(clipId, atFrame) {
        timeline.splitClip(history.project, { clipId, atFrame });
        return session.execute('clip.split', { clipId, atFrame });
      },
      removeClip(clipId, ripple = false) {
        return session.execute('clip.remove', { clipId, ripple });
      },
      moveClip(clipId, toStartFrame, toTrackId, mode) {
        timeline.moveClip(history.project, { clipId, toStartFrame, toTrackId, mode });
        return session.execute('clip.move', { clipId, toStartFrame, toTrackId, mode });
      },

      scheduleAt(frame) { return timeline.scheduleAt(history.project, frame); },
      snapFrame(frame, opts) { return timeline.snapFrame(history.project, frame, opts); },
      visibleWindow(opts) { return timeline.visibleWindow(history.project, opts); },

      setAdjustments(values) { return session.execute('adjustments.set', { values }); },
      setCurve(channel, points) { return session.execute('adjustments.setCurve', { channel, points }); },
      applyPreset(presetName) {
        const values = color.presetParams(presetName);
        delete values.curves; delete values.hsl;
        return session.execute('adjustments.set', { values });
      },

      /* Wholesale state load (draft reopen / SYNC apply): validated,
       * exact, and never silently alters the stored draft. */
      loadProject(next, { keepHistory = false } = {}) {
        schema.validateProject(next);
        const loaded = history.replace(next, { keepHistory });
        syncClock();
        notify({ kind: 'load', revision: loaded.revision });
        return loaded;
      },

      serialize() { return schema.serializeProject(history.project); },
      saveDraft() { return { savedAt: now(), entryPoint, project: session.serialize() }; },

      planExport(opts) {
        return exportPlan.createPlan({
          durationFrames: history.project.durationFrames,
          fps: opts && opts.fps ? opts.fps : history.project.fps,
          capabilities: (opts && opts.capabilities) || exportPlan.DEFAULT_CAPABILITIES,
          ...opts
        });
      }
    };

    /* clip.* command types are registered by commands.cjs at module load;
     * this guard only exists for hosts that ship a pre-registered registry. */
    if (!commands.has('clip.add')) {
      commands.register('clip.add', {
        validate: (p, a) => {
          if (!p.tracks.some(t => t.id === a.trackId)) throw new commands.CommandError('track not found', 'NOT_FOUND');
          timeline.addClip(p, { trackId: a.trackId, clip: a.clip, position: a.position || undefined });
        },
        apply: (p, a) => timeline.addClip(p, { trackId: a.trackId, clip: a.clip, position: a.position || undefined }).project
      });
      commands.register('clip.remove', {
        validate: (p, a) => timeline.removeClip(p, { clipId: a.clipId, ripple: !!a.ripple }),
        apply: (p, a) => timeline.removeClip(p, { clipId: a.clipId, ripple: !!a.ripple }).project
      });
      commands.register('clip.trim', {
        validate: (p, a) => timeline.trimClip(p, { clipId: a.clipId, edge: a.edge, toFrame: a.toFrame }),
        apply: (p, a) => timeline.trimClip(p, { clipId: a.clipId, edge: a.edge, toFrame: a.toFrame }).project
      });
      commands.register('clip.split', {
        validate: (p, a) => timeline.splitClip(p, { clipId: a.clipId, atFrame: a.atFrame }),
        apply: (p, a) => timeline.splitClip(p, { clipId: a.clipId, atFrame: a.atFrame }).project
      });
      commands.register('clip.move', {
        validate: (p, a) => timeline.moveClip(p, { clipId: a.clipId, toStartFrame: a.toStartFrame, toTrackId: a.toTrackId, mode: a.mode }),
        apply: (p, a) => timeline.moveClip(p, { clipId: a.clipId, toStartFrame: a.toStartFrame, toTrackId: a.toTrackId, mode: a.mode }).project
      });
    }

    return Object.freeze(session);
  }

  function openProject(json, options = {}) {
    const project = schema.parseProject(json);
    const session = createEditor({
      accountId: project.accountId,
      name: project.name,
      fps: project.fps,
      width: project.width,
      height: project.height,
      entryPoint: options.entryPoint || 'draft',
      displayHz: options.displayHz || 60,
      now: options.now,
      idGen: options.idGen
    });
    // Exact restore: the parsed project is loaded wholesale (validated by
    // parseProject/validateProject) so drafts reopen byte-faithfully —
    // tracks, clips, keyframes, markers, adjustments, captions, audio,
    // interactive metadata and export settings included.
    session.loadProject(project);
    return session;
  }

  return Object.freeze({ createEditor, openProject, EditorSessionError });
});
