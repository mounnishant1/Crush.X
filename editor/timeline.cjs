/* CrushX Timeline Engine — multitrack composition and scheduling.
 * Pure functions over project state: frame-accurate trim/split, overlap
 * rules, ripple/roll/slip/slide, magnetic snapping, markers, zoom windows
 * and virtualized clip lookup. All times are integer composition frames.
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXTimeline = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  const schema = (typeof module === 'object' && module.exports)
    ? require('./schema.cjs')
    : (typeof window !== 'undefined' ? window.CrushXEditorSchema : null);

  class TimelineError extends Error {
    constructor(message, code) { super(message); this.name = 'TimelineError'; this.code = code || 'TIMELINE_FAILED'; }
  }

  const isFrame = v => Number.isInteger(v) && v >= 0;
  const fail = (m, c) => { throw new TimelineError(m, c); };
  const findTrack = (p, id) => { const t = p.tracks.find(x => x.id === id); if (!t) fail('track not found', 'NOT_FOUND'); return t; };
  const findClip = (p, clipId) => {
    for (const t of p.tracks) {
      const c = t.clips.find(x => x.id === clipId);
      if (c) return { track: t, clip: c };
    }
    fail('clip not found', 'NOT_FOUND');
    return null;
  };
  const withTrack = (p, trackId, map) => ({
    ...p,
    tracks: p.tracks.map(t => t.id === trackId ? map(t) : t)
  });
  const recomputeDuration = project => ({
    ...project,
    durationFrames: project.tracks.reduce((end, t) =>
      t.clips.reduce((e, c) => Math.max(e, c.startFrame + c.durationFrames), end), 0)
  });
  const touch = p => ({ ...p, revision: (p.revision || 0) + 1, updatedAt: Date.now() });

  function overlaps(aStart, aDur, bStart, bDur) {
    return aStart < bStart + bDur && bStart < aStart + aDur;
  }

  function assertNoOverlap(track, clipId, startFrame, durationFrames) {
    for (const other of track.clips) {
      if (other.id === clipId) continue;
      if (overlaps(startFrame, durationFrames, other.startFrame, other.durationFrames))
        fail(`overlap with clip ${other.id}`, 'OVERLAP');
    }
  }

  /* ---------- clip operations ---------- */

  function addClip(project, { trackId, clip, position = 'explicit' }) {
    const track = findTrack(project, trackId);
    if (track.locked) fail('track is locked', 'LOCKED');
    if (!clip || !isFrame(clip.startFrame) || !Number.isInteger(clip.durationFrames) || clip.durationFrames < 1)
      fail('bad clip', 'BAD_CLIP');
    if (track.clips.length >= schema.LIMITS.maxClipsPerTrack) fail('clip limit reached', 'LIMIT');
    let startFrame = clip.startFrame;
    if (position === 'end') {
      startFrame = track.clips.reduce((end, c) => Math.max(end, c.startFrame + c.durationFrames), 0);
    } else if (position !== 'explicit' && position !== 'start') {
      fail(`unknown position ${position}`, 'BAD_POSITION');
    }
    assertNoOverlap(track, null, startFrame, clip.durationFrames);
    const placed = { ...clip, startFrame };
    const next = touch(recomputeDuration({
      ...project,
      tracks: project.tracks.map(t => t.id === trackId ? { ...t, clips: [...t.clips, placed].sort((a, b) => a.startFrame - b.startFrame) } : t)
    }));
    schema.validateProject(next);
    return { project: next, clip: placed };
  }

  function removeClip(project, { clipId, ripple = false }) {
    const { track, clip } = findClip(project, clipId);
    if (track.locked) fail('track is locked', 'LOCKED');
    const gap = clip.durationFrames;
    const next = touch(recomputeDuration(withTrack(project, track.id, t => ({
      ...t,
      clips: t.clips
        .filter(c => c.id !== clipId)
        .map(c => ripple && c.startFrame > clip.startFrame ? { ...c, startFrame: c.startFrame - gap } : c)
    }))));
    schema.validateProject(next);
    return { project: next, removed: clip };
  }

  /* Frame-accurate trim. edge 'in' moves start + duration; edge 'out'
   * moves duration only. sourceIn follows for media clips so the visible
   * source region stays correct (non-destructive). */
  function trimClip(project, { clipId, edge, toFrame }) {
    const { track, clip } = findClip(project, clipId);
    if (track.locked) fail('track is locked', 'LOCKED');
    if (!isFrame(toFrame)) fail('toFrame must be a non-negative integer', 'BAD_FRAME');
    if (edge !== 'in' && edge !== 'out') fail('edge must be in|out', 'BAD_EDGE');

    let startFrame = clip.startFrame;
    let durationFrames = clip.durationFrames;
    let sourceIn = clip.sourceIn;

    if (edge === 'out') {
      const end = clip.startFrame + clip.durationFrames;
      if (toFrame <= clip.startFrame) fail('out trim must stay after start', 'BAD_RANGE');
      durationFrames = toFrame - clip.startFrame;
      if (toFrame > end) {
        // extending right: sourceIn unchanged, duration grows
        durationFrames = toFrame - clip.startFrame;
      } else {
        const cut = end - toFrame; // frames removed from tail
        sourceIn = clip.sourceIn; // tail trim does not move source head
        void cut;
      }
    } else {
      const end = clip.startFrame + clip.durationFrames;
      if (toFrame >= end) fail('in trim must stay before end', 'BAD_RANGE');
      const delta = toFrame - clip.startFrame;
      startFrame = toFrame;
      durationFrames = end - toFrame;
      sourceIn = clip.sourceIn + delta; // non-destructive: source head follows
    }
    if (durationFrames < 1) fail('clip would be empty', 'BAD_RANGE');
    assertNoOverlap(track, clipId, startFrame, durationFrames);
    const next = touch(recomputeDuration(withTrack(project, track.id, t => ({
      ...t,
      clips: t.clips.map(c => c.id === clipId ? { ...c, startFrame, durationFrames, sourceIn } : c)
    }))));
    schema.validateProject(next);
    return { project: next };
  }

  function splitClip(project, { clipId, atFrame }) {
    const { track, clip } = findClip(project, clipId);
    if (track.locked) fail('track is locked', 'LOCKED');
    if (!isFrame(atFrame)) fail('atFrame must be a non-negative integer', 'BAD_FRAME');
    if (atFrame <= clip.startFrame || atFrame >= clip.startFrame + clip.durationFrames)
      fail('split point must be strictly inside the clip', 'BAD_SPLIT');
    const leftDur = atFrame - clip.startFrame;
    const rightDur = clip.durationFrames - leftDur;
    const right = {
      ...schema.freshClip({
        kind: clip.kind,
        startFrame: atFrame,
        durationFrames: rightDur,
        sourceIn: clip.sourceIn + leftDur,
        mediaId: clip.mediaId
      }),
      id: `${clip.id}_b${atFrame}`,
      speed: clip.speed, volume: clip.volume, opacity: clip.opacity,
      transform: { ...clip.transform },
      text: clip.text, sticker: clip.sticker, effect: clip.effect,
      keyframes: clip.keyframes.map(k => ({ ...k, frame: k.frame - leftDur })).filter(k => k.frame >= 0 && k.frame < rightDur),
      label: clip.label
    };
    const left = { ...clip, durationFrames: leftDur, keyframes: clip.keyframes.filter(k => k.frame < leftDur), transitionOut: null };
    const next = touch(recomputeDuration(withTrack(project, track.id, t => ({
      ...t,
      clips: [...t.clips.filter(c => c.id !== clipId), left, right].sort((a, b) => a.startFrame - b.startFrame)
    }))));
    schema.validateProject(next);
    return { project: next, left, right };
  }

  /* Move a clip with an explicit overlap policy:
   *  'reject'   — throws on overlap (default)
   *  'overwrite'— clips fully inside the moved range on the same track are removed
   *  'ripple'   — other clips on the track shift to make room */
  function moveClip(project, { clipId, toTrackId, toStartFrame, mode = 'reject' }) {
    const { track: fromTrack, clip } = findClip(project, clipId);
    if (fromTrack.locked) fail('source track is locked', 'LOCKED');
    if (!isFrame(toStartFrame)) fail('toStartFrame must be a non-negative integer', 'BAD_FRAME');
    const toTrack = findTrack(project, toTrackId || fromTrack.id);
    if (toTrack.locked) fail('target track is locked', 'LOCKED');
    if (toTrack.kind !== fromTrack.kind && mode !== 'reject') {
      // cross-kind moves never overwrite or ripple foreign clips
      fail('cross-kind moves require mode=reject', 'BAD_MODE');
    }

    let target = toTrack;
    if (toTrack.id === fromTrack.id && mode === 'overwrite') {
      target = {
        ...toTrack,
        clips: toTrack.clips.filter(c =>
          c.id === clipId || !overlaps(toStartFrame, clip.durationFrames, c.startFrame, c.durationFrames))
      };
    } else if (toTrack.id === fromTrack.id && mode === 'ripple') {
      const colliding = toTrack.clips.filter(c => c.id !== clipId && overlaps(toStartFrame, clip.durationFrames, c.startFrame, c.durationFrames));
      if (colliding.length) fail('ripple move across occupied ranges is not supported; split first', 'NEED_SPLIT');
    } else {
      assertNoOverlap(target, clipId, toStartFrame, clip.durationFrames);
    }

    // Clip grouping: moving a grouped clip carries its group by the same delta.
    let groupIds = null;
    if (clip.groupId) {
      groupIds = new Set();
      for (const t of project.tracks) for (const c of t.clips) if (c.groupId === clip.groupId) groupIds.add(c.id);
    }
    const moved = { ...clip, startFrame: toStartFrame };
    const next = touch(recomputeDuration({
      ...project,
      tracks: project.tracks.map(t => {
        const delta = toStartFrame - clip.startFrame;
        const shiftGroup = (c) => {
          if (!groupIds || !groupIds.has(c.id) || c.id === clipId) return c;
          const ns = Math.max(0, c.startFrame + delta);
          return { ...c, startFrame: ns };
        };
        if (t.id === target.id && t.id === fromTrack.id) {
          const base = (mode === 'overwrite' ? target.clips.filter(c => c.id === clipId || !overlaps(toStartFrame, clip.durationFrames, c.startFrame, c.durationFrames)) : t.clips.filter(c => c.id !== clipId))
            .filter(c => c.id !== clipId)
            .map(shiftGroup);
          return { ...t, clips: [...base, moved].sort((a, b) => a.startFrame - b.startFrame) };
        }
        if (t.id === target.id) return { ...target, clips: [...target.clips.map(shiftGroup), moved].sort((a, b) => a.startFrame - b.startFrame) };
        if (t.id === fromTrack.id) return { ...t, clips: t.clips.filter(c => c.id !== clipId).map(shiftGroup) };
        return t;
      })
    }));
    schema.validateProject(next);
    return { project: next };
  }

  /* Ripple delete: remove clip and close the gap on its track. */
  function rippleDelete(project, { clipId }) {
    return removeClip(project, { clipId, ripple: true });
  }

  /* Roll edit: move the boundary between two adjacent clips; total stays constant. */
  function rollEdit(project, { leftClipId, toFrame }) {
    const left = findClip(project, leftClipId);
    if (left.track.locked) fail('track is locked', 'LOCKED');
    if (!isFrame(toFrame)) fail('bad frame', 'BAD_FRAME');
    const leftEnd = left.clip.startFrame + left.clip.durationFrames;
    const right = left.track.clips.find(c => c.startFrame === leftEnd);
    if (!right) fail('no adjacent clip to the right', 'NO_NEIGHBOR');
    const delta = toFrame - leftEnd;
    if (delta === 0) return { project };
    const leftDur = left.clip.durationFrames + delta;
    const rightDur = right.durationFrames - delta;
    if (leftDur < 1 || rightDur < 1) fail('roll would empty a clip', 'BAD_RANGE');
    const next = touch(recomputeDuration(withTrack(project, left.track.id, t => ({
      ...t,
      clips: t.clips.map(c => {
        if (c.id === left.clip.id) return { ...c, durationFrames: leftDur };
        if (c.id === right.id) return { ...c, startFrame: c.startFrame + delta, durationFrames: rightDur, sourceIn: Math.max(0, c.sourceIn + delta) };
        return c;
      })
    }))));
    schema.validateProject(next);
    return { project: next };
  }

  /* Slip edit: shift a clip's source window without moving it. */
  function slipClip(project, { clipId, deltaFrames }) {
    const { track, clip } = findClip(project, clipId);
    if (track.locked) fail('track is locked', 'LOCKED');
    if (!Number.isInteger(deltaFrames) || deltaFrames === 0) fail('deltaFrames must be a non-zero integer', 'BAD_DELTA');
    const sourceIn = clip.sourceIn + deltaFrames;
    if (sourceIn < 0) fail('slip would read before source start', 'BAD_SLIP');
    const next = touch(withTrack(project, track.id, t => ({
      ...t,
      clips: t.clips.map(c => c.id === clipId ? { ...c, sourceIn } : c)
    })));
    schema.validateProject(next);
    return { project: next };
  }

  /* Slide edit: move a clip and grow/shrink its neighbors to fill. */
  function slideClip(project, { clipId, toStartFrame }) {
    const { track, clip } = findClip(project, clipId);
    if (track.locked) fail('track is locked', 'LOCKED');
    if (!isFrame(toStartFrame)) fail('bad frame', 'BAD_FRAME');
    const prev = [...track.clips].filter(c => c.startFrame + c.durationFrames <= clip.startFrame)
      .sort((a, b) => (b.startFrame + b.durationFrames) - (a.startFrame + a.durationFrames))[0];
    const nextClip = track.clips.find(c => c.startFrame >= clip.startFrame + clip.durationFrames);
    if (!prev || !nextClip) fail('slide needs neighbors on both sides', 'NO_NEIGHBOR');
    const delta = toStartFrame - clip.startFrame;
    const prevEnd = prev.startFrame + prev.durationFrames;
    const nextStart = nextClip.startFrame;
    if (prevEnd + delta !== toStartFrame) {
      // require the moved clip to butt against previous neighbor after move
      if (toStartFrame !== prevEnd) fail('slide must butt against previous neighbor', 'BAD_POSITION');
    }
    const prevDur = prev.durationFrames + delta;
    const nextDur = nextClip.durationFrames - delta;
    if (prevDur < 1 || nextDur < 1) fail('slide would empty a neighbor', 'BAD_RANGE');
    if (toStartFrame + clip.durationFrames > nextStart + nextClip.durationFrames) fail('slide exceeds available space', 'NO_SPACE');
    const next = touch(recomputeDuration(withTrack(project, track.id, t => ({
      ...t,
      clips: t.clips.map(c => {
        if (c.id === prev.id) return { ...c, durationFrames: prevDur };
        if (c.id === clip.id) return { ...c, startFrame: toStartFrame };
        if (c.id === nextClip.id) return { ...c, startFrame: toStartFrame + clip.durationFrames, durationFrames: nextDur, sourceIn: Math.max(0, c.sourceIn + delta) };
        return c;
      }).sort((a, b) => a.startFrame - b.startFrame)
    }))));
    schema.validateProject(next);
    return { project: next };
  }

  /* ---------- snapping ---------- */

  function snapPoints(project, { includeMarkers = true, includePlayhead = null } = {}) {
    const points = new Set([0, project.durationFrames]);
    for (const t of project.tracks) {
      for (const c of t.clips) { points.add(c.startFrame); points.add(c.startFrame + c.durationFrames); }
    }
    if (includeMarkers) for (const m of project.markers) points.add(m.frame);
    if (Number.isInteger(includePlayhead)) points.add(includePlayhead);
    return [...points].sort((a, b) => a - b);
  }

  function snapFrame(project, frame, { thresholdFrames = 6, includeMarkers = true, includePlayhead = null } = {}) {
    if (!isFrame(frame)) fail('frame must be a non-negative integer', 'BAD_FRAME');
    const points = snapPoints(project, { includeMarkers, includePlayhead });
    let best = frame;
    let bestDist = thresholdFrames + 1;
    for (const p of points) {
      const d = Math.abs(p - frame);
      if (d < bestDist || (d === bestDist && p < best)) { best = p; bestDist = d; }
    }
    return bestDist <= thresholdFrames ? best : frame;
  }

  /* ---------- viewport / virtualization ---------- */

  function visibleWindow(project, { startFrame, endFrame, trackKinds = null }) {
    if (!isFrame(startFrame) || !Number.isInteger(endFrame) || endFrame < startFrame)
      fail('bad window', 'BAD_WINDOW');
    const out = [];
    for (const track of project.tracks) {
      if (trackKinds && !trackKinds.includes(track.kind)) continue;
      const clips = track.clips.filter(c =>
        c.startFrame < endFrame && c.startFrame + c.durationFrames > startFrame);
      if (clips.length) out.push({ trackId: track.id, kind: track.kind, clips });
    }
    return out;
  }

  function pixelsPerFrame(viewportPx, durationFrames, zoom) {
    if (!(viewportPx > 0) || !(durationFrames > 0) || !(zoom > 0)) fail('bad zoom inputs', 'BAD_ZOOM');
    return (viewportPx * zoom) / durationFrames;
  }

  /* ---------- scheduling at a playhead ---------- */

  function scheduleAt(project, frame) {
    if (!isFrame(frame)) fail('frame must be a non-negative integer', 'BAD_FRAME');
    const anySolo = project.tracks.some(t => t.solo);
    const layers = [];
    for (const track of project.tracks) {
      if (track.hidden) continue;
      if (anySolo && !track.solo) continue;
      if (track.muted && (track.kind === 'audio' || track.kind === 'voiceover')) continue;
      for (const clip of track.clips) {
        if (frame >= clip.startFrame && frame < clip.startFrame + clip.durationFrames) {
          layers.push({
            trackId: track.id,
            trackKind: track.kind,
            clipId: clip.id,
            clip,
            offsetFrames: frame - clip.startFrame,
            sourceFrame: clip.sourceIn + Math.floor((frame - clip.startFrame) * clip.speed),
            audible: !track.muted && (track.kind === 'audio' || track.kind === 'voiceover') && clip.volume > 0
          });
        }
      }
    }
    // stable z-order: track order, then clip order within track
    layers.sort((a, b) => {
      const ta = project.tracks.findIndex(t => t.id === a.trackId);
      const tb = project.tracks.findIndex(t => t.id === b.trackId);
      return ta - tb;
    });
    return layers;
  }

  return Object.freeze({
    TimelineError,
    addClip, removeClip, trimClip, splitClip, moveClip,
    rippleDelete, rollEdit, slipClip, slideClip,
    snapPoints, snapFrame, visibleWindow, pixelsPerFrame,
    scheduleAt, recomputeDuration, overlaps
  });
});
