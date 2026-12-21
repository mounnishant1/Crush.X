/* CrushX Editor Core — deterministic composition clock.
 * One clock semantics for preview at 30/60/90/120 Hz and for export frame
 * sampling: time is quantized to the project frame grid, never to the
 * display refresh. Pure and testable without a browser.
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXEditorClock = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  class ClockError extends Error {
    constructor(message) { super(message); this.name = 'ClockError'; }
  }

  function createClock({ fps = 30, displayHz = 60 } = {}) {
    if (!Number.isInteger(fps) || fps < 1 || fps > 240) throw new ClockError('fps must be an integer in 1..240');
    if (!Number.isFinite(displayHz) || displayHz < 1 || displayHz > 1000) throw new ClockError('displayHz must be in 1..1000');

    const frameDurationMs = 1000 / fps;
    let playheadFrames = 0;
    let durationFrames = 0;
    let playing = false;
    let accumulatorMs = 0;
    let lastTickMs = null;
    let loop = false;

    const clampPlayhead = () => {
      if (playheadFrames < 0) playheadFrames = 0;
      if (playheadFrames > durationFrames) playheadFrames = loop && durationFrames > 0 ? 0 : durationFrames;
    };

    const timeToFrame = seconds => {
      if (!Number.isFinite(seconds)) throw new ClockError('seconds must be finite');
      // Round-half-up on the frame grid: deterministic across platforms.
      return Math.max(0, Math.round(seconds * fps));
    };

    const frameToTime = frame => {
      if (!Number.isInteger(frame) || frame < 0) throw new ClockError('frame must be a non-negative integer');
      return frame / fps;
    };

    const quantizeMs = ms => {
      if (!Number.isFinite(ms)) throw new ClockError('ms must be finite');
      return Math.round(ms / frameDurationMs) * frameDurationMs;
    };

    const setDuration = frames => {
      if (!Number.isInteger(frames) || frames < 0) throw new ClockError('duration must be a non-negative integer');
      durationFrames = frames;
      clampPlayhead();
      return playheadFrames;
    };

    const seek = frames => {
      if (!Number.isInteger(frames) || frames < 0) throw new ClockError('seek frame must be a non-negative integer');
      accumulatorMs = 0;
      lastTickMs = null;
      playheadFrames = Math.min(frames, durationFrames);
      return playheadFrames;
    };

    /* Fixed-step tick: callers pass wall-clock ms; the clock advances by
     * whole composition frames only. Identical tick sequences produce
     * identical playhead trajectories regardless of displayHz. */
    const tick = nowMs => {
      if (!Number.isFinite(nowMs)) throw new ClockError('nowMs must be finite');
      if (lastTickMs === null) { lastTickMs = nowMs; return playheadFrames; }
      const delta = Math.max(0, nowMs - lastTickMs);
      lastTickMs = nowMs;
      if (!playing) return playheadFrames;
      accumulatorMs += delta;
      let advanced = 0;
      while (accumulatorMs >= frameDurationMs) {
        accumulatorMs -= frameDurationMs;
        advanced += 1;
      }
      if (advanced > 0) {
        playheadFrames += advanced;
        if (playheadFrames >= durationFrames) {
          if (loop && durationFrames > 0) {
            playheadFrames = playheadFrames % durationFrames;
          } else {
            playheadFrames = durationFrames;
            playing = false;
            accumulatorMs = 0;
          }
        }
      }
      return playheadFrames;
    };

    /* Export sampling: enumerate exact output frames for a target fps.
     * When exportFps === project fps this is 1:1 with the composition grid. */
    const exportFrames = (totalFrames, exportFps = fps) => {
      if (!Number.isInteger(totalFrames) || totalFrames < 0) throw new ClockError('totalFrames must be a non-negative integer');
      if (!Number.isInteger(exportFps) || exportFps < 1 || exportFps > 240) throw new ClockError('exportFps must be 1..240');
      if (exportFps === fps) return Array.from({ length: totalFrames }, (_, i) => i);
      const out = [];
      const count = Math.round(totalFrames * exportFps / fps);
      for (let i = 0; i < count; i += 1) {
        out.push(Math.min(totalFrames - 1, Math.round(i * fps / exportFps)));
      }
      return out;
    };

    const snapshot = () => ({
      fps, displayHz, playheadFrames, durationFrames, playing, loop,
      accumulatorMs
    });

    return Object.freeze({
      get fps() { return fps; },
      get displayHz() { return displayHz; },
      get playheadFrames() { return playheadFrames; },
      get durationFrames() { return durationFrames; },
      get playing() { return playing; },
      setLoop(value) { loop = !!value; return loop; },
      play() { if (durationFrames > 0 && playheadFrames >= durationFrames) playheadFrames = 0; playing = true; lastTickMs = null; accumulatorMs = 0; return playing; },
      pause() { playing = false; accumulatorMs = 0; lastTickMs = null; return playing; },
      timeToFrame,
      frameToTime,
      quantizeMs,
      setDuration,
      seek,
      tick,
      exportFrames,
      snapshot
    });
  }

  return Object.freeze({ createClock, ClockError });
});
