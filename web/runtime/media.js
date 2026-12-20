/**
 * AURA-X unified runtime - creative engine core.
 *
 * One non-destructive document model shared by the camera, the photo editor, the
 * reel/story editor and AURA-X creative tools. The important property is that
 * preview and export are two renderings of *one* plan: if they disagree, the
 * export is wrong even if the preview looks good.
 *
 * There is no GPU here. This module computes the edit plan (deterministic,
 * serialisable, hashable); the renderer executes it. That is what makes
 * preview/export parity checkable in tests instead of by eye.
 */

export const TRACK_KINDS = ['video', 'image', 'audio', 'text', 'overlay'];

export class EditDocument {
  constructor({ id = `doc_${Date.now().toString(36)}`, width = 1080, height = 1920, fps = 30 } = {}) {
    this.id = id;
    this.width = width;
    this.height = height;
    this.fps = fps;
    this.layers = [];
    this.tracks = [];
    this.past = [];
    this.future = [];
    this.revision = 0;
  }

  // -- undo/redo --------------------------------------------------------
  _snapshot() {
    return JSON.stringify({ layers: this.layers, tracks: this.tracks, width: this.width, height: this.height, fps: this.fps });
  }

  _commit() {
    this.past.push(this._snapshot());
    if (this.past.length > 50) this.past.shift();
    this.future = [];
    this.revision += 1;
    return this;
  }

  undo() {
    if (!this.past.length) return false;
    this.future.push(this._snapshot());
    const previous = JSON.parse(this.past.pop());
    Object.assign(this, previous);
    this.revision += 1;
    return true;
  }

  redo() {
    if (!this.future.length) return false;
    this.past.push(this._snapshot());
    const next = JSON.parse(this.future.pop());
    Object.assign(this, next);
    this.revision += 1;
    return true;
  }

  _beginEdit() {
    this._pending = this._snapshot();
    return this;
  }

  _commitFromPending() {
    if (this._pending !== undefined) {
      this.past.push(this._pending);
      if (this.past.length > 50) this.past.shift();
      this._pending = undefined;
      this.future = [];
      this.revision += 1;
    }
    return this;
  }

  // -- layers -----------------------------------------------------------
  addLayer(layer) {
    this._beginEdit();
    const id = layer.id || `layer_${this.layers.length + 1}`;
    this.layers.push({
      id,
      kind: layer.kind || 'image',
      source: layer.source || null,
      transform: { x: 0, y: 0, scale: 1, rotation: 0, ...(layer.transform || {}) },
      opacity: layer.opacity ?? 1,
      blend: layer.blend || 'normal',
      effects: layer.effects || [],
      mask: layer.mask || null,
      visible: layer.visible !== false,
      locked: Boolean(layer.locked),
    });
    return this._commitFromPending();
  }

  updateLayer(id, patch) {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return null;
    if (layer.locked) return null; // locked layers ignore edits instead of silently changing
    this._beginEdit();
    Object.assign(layer, patch, {
      transform: patch.transform ? { ...layer.transform, ...patch.transform } : layer.transform,
    });
    this._commitFromPending();
    return layer;
  }

  removeLayer(id) {
    const before = this.layers.length;
    if (!this.layers.some((l) => l.id === id)) return false;
    this._beginEdit();
    this.layers = this.layers.filter((l) => l.id !== id);
    if (this.layers.length === before) return false;
    this._commitFromPending();
    return true;
  }

  // -- tracks (timeline) ------------------------------------------------
  addTrack(track) {
    if (!TRACK_KINDS.includes(track.kind)) throw new Error(`unknown track kind ${track.kind}`);
    this._beginEdit();
    const id = track.id || `track_${this.tracks.length + 1}`;
    this.tracks.push({ id, kind: track.kind, clips: track.clips || [], muted: Boolean(track.muted) });
    return this._commitFromPending();
  }

  addClip(trackId, clip) {
    const track = this.tracks.find((t) => t.id === trackId);
    if (!track) return null;
    if (!(clip.duration > 0)) throw new Error('clip duration must be positive');
    this._beginEdit();
    const entry = {
      id: clip.id || `clip_${track.clips.length + 1}`,
      start: clip.start ?? 0,
      duration: clip.duration,
      sourceIn: clip.sourceIn ?? 0,
      speed: clip.speed ?? 1,
      keyframes: clip.keyframes || [],
      transitions: clip.transitions || [],
    };
    track.clips.push(entry);
    track.clips.sort((a, b) => a.start - b.start);
    this._commitFromPending();
    return entry;
  }

  /** Split a clip at an absolute timeline position; both halves keep the source mapping. */
  splitClip(trackId, clipId, at) {
    const track = this.tracks.find((t) => t.id === trackId);
    const clip = track?.clips.find((c) => c.id === clipId);
    if (!clip) return null;
    if (at <= clip.start || at >= clip.start + clip.duration) return null;
    this._beginEdit();
    const offset = at - clip.start;
    const right = {
      ...JSON.parse(JSON.stringify(clip)),
      id: `${clip.id}b`,
      start: at,
      duration: clip.duration - offset,
      sourceIn: clip.sourceIn + offset * clip.speed,
    };
    clip.duration = offset;
    track.clips.push(right);
    track.clips.sort((a, b) => a.start - b.start);
    this._commitFromPending();
    return { left: clip, right };
  }

  get duration() {
    let max = 0;
    for (const track of this.tracks) {
      for (const clip of track.clips) max = Math.max(max, clip.start + clip.duration / (clip.speed || 1));
    }
    return Number(max.toFixed(3));
  }

  /**
   * Deterministic render plan. Sorted and quantised so identical documents
   * produce byte-identical plans (needed for export caching and parity checks).
   */
  plan({ preview = false } = {}) {
    const layers = this.layers
      .filter((l) => l.visible)
      .map((l, index) => ({
        id: l.id,
        index,
        kind: l.kind,
        opacity: round(l.opacity),
        blend: l.blend,
        transform: {
          x: round(l.transform.x), y: round(l.transform.y),
          scale: round(l.transform.scale), rotation: round(l.transform.rotation),
        },
        effects: [...l.effects].sort((a, b) => String(a.type).localeCompare(String(b.type)))
          .map((e) => ({ type: e.type, amount: round(e.amount ?? 0) })),
        mask: l.mask ? { type: l.mask.type, feather: round(l.mask.feather ?? 0) } : null,
      }));
    const tracks = this.tracks.map((t) => ({
      id: t.id,
      kind: t.kind,
      muted: t.muted,
      clips: [...t.clips].map((c) => ({
        id: c.id,
        start: round(c.start),
        duration: round(c.duration),
        speed: round(c.speed),
        keyframes: [...c.keyframes].sort((a, b) => a.at - b.at).map((k) => ({ at: round(k.at), value: k.value })),
        transitions: [...c.transitions].sort((a, b) => a.at - b.at),
      })),
    }));
    return {
      documentId: this.id,
      revision: this.revision,
      mode: preview ? 'preview' : 'export',
      width: this.width,
      height: this.height,
      fps: this.fps,
      duration: this.duration,
      layers,
      tracks,
    };
  }

  /** Stable hash of the plan, ignoring preview/export mode. */
  planHash() {
    const strip = (plan) => ({ ...plan, mode: undefined });
    return fnv(stableStringify(strip(this.plan())));
  }

  toJSON() {
    return { id: this.id, width: this.width, height: this.height, fps: this.fps, layers: this.layers, tracks: this.tracks };
  }

  static fromJSON(json) {
    const doc = new EditDocument({ id: json.id, width: json.width, height: json.height, fps: json.fps });
    doc.layers = json.layers || [];
    doc.tracks = json.tracks || [];
    return doc;
  }
}

const round = (value) => Math.round(value * 1000) / 1000;

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function fnv(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Preview/export parity check. A difference here means the user sees one thing
 * and receives another; the export must be regenerated rather than shipped.
 */
export function checkParity(document) {
  const preview = document.plan({ preview: true });
  const exported = document.plan({ preview: false });
  const differences = [];
  if (preview.layers.length !== exported.layers.length) differences.push('layer_count');
  if (preview.width !== exported.width || preview.height !== exported.height) differences.push('dimensions');
  if (preview.duration !== exported.duration) differences.push('duration');
  for (let i = 0; i < Math.min(preview.layers.length, exported.layers.length); i += 1) {
    if (stableStringify(preview.layers[i]) !== stableStringify(exported.layers[i])) {
      differences.push(`layer:${preview.layers[i].id}`);
    }
  }
  if (stableStringify(preview.tracks) !== stableStringify(exported.tracks)) differences.push('tracks');
  return { ok: differences.length === 0, differences, previewMode: preview.mode, exportMode: exported.mode };
}
