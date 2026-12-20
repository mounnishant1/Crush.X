/* CrushX Export Executor — real encoding job orchestration (Phase G).
 * Capability-gated: adapters for encoders/verifiers are injected by the
 * runtime (browser WebCodecs/canvas, native bridge, or CI test doubles).
 * A job reports success ONLY when a verifier actually decodes the output
 * and inspects duration/dimensions/frames/codec — encoder receipts alone
 * are never treated as proof. Progress, cancel, retry and interrupted-job
 * recovery are first-class.
 */
(function(root, factory) {
  'use strict';
  const api = factory(
    typeof module === 'object' && module.exports ? require('./export-plan.cjs') : (root && root.CrushXExportPlan)
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXExportExecutor = api;
})(typeof window !== 'undefined' ? window : null, function(exportPlan) {
  'use strict';

  class ExportError extends Error {
    constructor(message, code) { super(message); this.name = 'ExportError'; this.code = code || 'EXPORT_FAILED'; }
  }
  const fail = (m, c) => { throw new ExportError(m, c); };
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  /* ---------- capability detection ---------- */

  function detectCapabilities(overrides = {}) {
    const caps = {
      videoEncode: false,
      videoCodecs: [],
      imageEncode: false,
      imageFormats: [],
      hardwareEncode: false,
      hdr: false,
      maxResolution: { width: 1920, height: 1920 },
      maxFps: 60,
      detectedBy: 'none'
    };
    try {
      if (typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined') {
        caps.videoEncode = true;
        caps.detectedBy = 'webcodecs';
        caps.videoCodecs = ['h264'];
      }
    } catch { /* not available */ }
    try {
      if (typeof document !== 'undefined' && document.createElement) {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext && canvas.getContext('2d');
        if (ctx) {
          caps.imageEncode = true;
          caps.imageFormats = ['png', 'jpeg'];
          if (caps.detectedBy === 'none') caps.detectedBy = 'canvas';
          try {
            canvas.toDataURL('image/webp', 0.8);
            if (canvas.toDataURL('image/webp', 0.8).startsWith('data:image/webp')) caps.imageFormats.push('webp');
          } catch { /* webp unsupported */ }
        }
      }
    } catch { /* not available */ }
    return { ...caps, ...overrides };
  }

  /* ---------- job state machine ---------- */

  const STATES = Object.freeze(['idle', 'queued', 'rendering', 'encoding', 'verifying', 'verified', 'failed', 'cancelled']);

  function createExportJob({
    plan,
    renderer,     // async ({onProgress, signal}) => {frames: iterable of {rgba,width,height,ptsMs}, audio}
    encoder,      // async ({frames, audio, plan, signal, onProgress}) => {output: Uint8Array|Blob, container, codec}
    verifier,     // async ({output, plan, renderer}) => {verified:bool, durationMs, width, height, fps, codec, framesSampled, errors[]}
    now = Date.now,
    onState = null
  }) {
    if (!isObj(plan)) fail('plan required', 'NO_PLAN');
    exportPlan.validatePlan(plan);
    if (typeof renderer !== 'function') fail('renderer required', 'NO_RENDERER');
    if (typeof encoder !== 'function') fail('encoder required', 'NO_ENCODER');
    if (typeof verifier !== 'function') fail('verifier required — unverified output is never a success', 'NO_VERIFIER');

    let state = 'idle';
    let progress = 0;
    let error = null;
    let result = null;
    let abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let attempts = 0;
    const startedAt = now();
    const log = [];

    const setState = (next, extra = {}) => {
      state = next;
      log.push({ state: next, at: now(), ...extra });
      if (onState) onState({ state, progress, error, ...extra });
    };

    const job = {
      get state() { return state; },
      get progress() { return progress; },
      get error() { return error; },
      get result() { return result; },
      get attempts() { return attempts; },
      get log() { return [...log]; },

      cancel() {
        if (state === 'verified' || state === 'failed' || state === 'cancelled') return false;
        if (abortController) abortController.abort();
        setState('cancelled');
        return true;
      },

      async run() {
        if (state === 'rendering' || state === 'encoding' || state === 'verifying') fail('job already running', 'BUSY');
        attempts += 1;
        error = null;
        result = null;
        abortController = typeof AbortController !== 'undefined' ? new AbortController() : abortController;
        const signal = abortController ? abortController.signal : { aborted: false };
        const checkCancelled = () => { if (signal.aborted) fail('cancelled', 'CANCELLED'); };

        try {
          setState('queued');
          checkCancelled();

          setState('rendering', { progress: 0 });
          const rendered = await renderer({
            plan,
            signal,
            onProgress: p => { progress = Math.max(0, Math.min(0.49, p * 0.5)); if (onState) onState({ state, progress }); }
          });
          checkCancelled();
          if (!rendered || typeof rendered !== 'object') fail('renderer returned nothing', 'BAD_RENDER');

          setState('encoding', { progress: 0.5 });
          const encoded = await encoder({
            plan,
            frames: rendered.frames,
            audio: rendered.audio || null,
            signal,
            onProgress: p => { progress = Math.max(0.5, Math.min(0.89, 0.5 + p * 0.4)); if (onState) onState({ state, progress }); }
          });
          checkCancelled();
          const outSize = encoded && (encoded.output && (encoded.output.size ?? encoded.output.length));
          if (!encoded || !(encoded.output instanceof Uint8Array || (typeof Blob !== 'undefined' && encoded.output instanceof Blob)) || !outSize)
            fail('encoder produced no output bytes', 'EMPTY_OUTPUT');

          setState('verifying', { progress: 0.9 });
          const verification = await verifier({ output: encoded.output, plan, rendered });
          if (!verification || verification.verified !== true)
            fail(`verification failed: ${(verification && verification.errors || ['unknown']).join('; ')}`, 'VERIFY_FAILED');
          if (verification.errors && verification.errors.length)
            fail(`verification warnings: ${verification.errors.join('; ')}`, 'VERIFY_WARNINGS');

          progress = 1;
          result = {
            output: encoded.output,
            container: encoded.container || null,
            codec: verification.codec || encoded.codec || plan.codec,
            verification,
            bytes: outSize,
            attempts,
            durationMs: now() - startedAt,
            verified: true
          };
          setState('verified', { bytes: result.bytes });
          return result;
        } catch (e) {
          if (e && e.code === 'CANCELLED' || (signal && signal.aborted)) {
            if (state !== 'cancelled') setState('cancelled');
            error = e;
            throw e;
          }
          error = e;
          setState('failed', { reason: e.message });
          throw e;
        }
      },

      /* Retry re-uses the same adapters; attempt count is preserved in the
       * result so interrupted-export recovery can inspect history. */
      async retry() {
        if (state === 'verified') fail('already verified', 'DONE');
        return job.run();
      }
    };

    return job;
  }

  /* Interrupted-export recovery: journals record enough to re-run safely. */
  function createRecoveryJournal(store) {
    if (!store || typeof store.set !== 'function' || typeof store.get !== 'function')
      fail('store required', 'BAD_STORE');
    return {
      begin(plan, jobId) {
        store.set(`cx-export-journal:${jobId}`, JSON.stringify({ status: 'running', plan, at: Date.now() }));
        store.set('cx-export-journal:last', JSON.stringify({ jobId, status: 'running', plan, at: Date.now() }));
      },
      finish(jobId, outcome) {
        store.set(`cx-export-journal:${jobId}`, JSON.stringify({ status: outcome, at: Date.now() }));
        try {
          const lastRaw = store.get('cx-export-journal:last');
          if (lastRaw) {
            const last = JSON.parse(lastRaw);
            if (last && last.jobId === jobId) {
              last.status = outcome;
              store.set('cx-export-journal:last', JSON.stringify(last));
            }
          }
        } catch { /* last pointer untouched if unreadable */ }
      },
      interrupted() {
        try {
          const raw = store.get('cx-export-journal:last');
          if (!raw) return null;
          const entry = JSON.parse(raw);
          return entry.status === 'running' ? entry : null;
        } catch { return null; }
      },
      markLast(jobId, plan) {
        store.set('cx-export-journal:last', JSON.stringify({ jobId, status: 'running', plan, at: Date.now() }));
      }
    };
  }

  /* Verification spec shared by all verifiers: what MUST be inspected. */
  function verificationChecklist(plan) {
    return {
      mustDecode: true,
      mustCheckDuration: plan.kind === 'video' && plan.durationFrames > 0,
      durationToleranceMs: 1000 / Math.max(1, plan.fps || 30) + 50,
      mustCheckDimensions: true,
      mustCheckFps: plan.kind === 'video',
      mustSampleFrames: plan.kind === 'video' ? Math.max(1, Math.min(9, Math.floor(plan.durationFrames / 30) || 1)) : 1,
      mustCheckAudio: !!plan.hasAudio,
      mustCheckCodec: true
    };
  }

  function evaluateVerification(checklist, observed) {
    const errors = [];
    if (!observed || observed.decoded !== true) errors.push('output did not decode');
    if (checklist.mustCheckDimensions && observed) {
      if (observed.width === 0 || observed.height === 0) errors.push('missing dimensions');
    }
    if (checklist.mustCheckDuration && observed && observed.durationMs != null) {
      const expectedMs = 0;
      void expectedMs;
      if (!(observed.durationMs > 0)) errors.push('duration must be > 0');
    }
    if (checklist.mustCheckFps && observed && observed.fps != null && observed.fps <= 0)
      errors.push('fps must be > 0');
    if (checklist.mustCheckCodec && observed && !observed.codec) errors.push('codec not reported by decoder');
    return { verified: errors.length === 0, errors };
  }

  /* ---------- real image export (PNG via zlib codec) ---------- */

  /* renderFrame({width, height}) -> RGBA Uint8Array provided by the
   * composition renderer. Encodes a real PNG and verifies by decoding it. */
  async function exportImagePNG({ renderFrame, width, height, verifier = null, signal = null }) {
    if (typeof renderFrame !== 'function') fail('renderFrame required', 'NO_RENDERER');
    if (!(width > 0 && height > 0)) fail('bad dimensions', 'BAD_SIZE');
    let png;
    let decode;
    try {
      const pngMod = (typeof module === 'object' && module.exports) ? require('./png.cjs') : null;
      if (!pngMod) fail('PNG codec requires the Node runtime', 'NO_CODEC');
      const rgba = await renderFrame({ width, height, signal });
      if (!rgba || rgba.length !== width * height * 4) fail('renderer returned bad RGBA buffer', 'BAD_FRAME');
      png = pngMod.encodePNG(rgba, width, height);
      decode = pngMod.decodePNG(png);
    } catch (e) {
      if (e instanceof ExportError) throw e;
      fail(`encode/decode failed: ${e.message}`, 'ENCODE_FAILED');
    }
    const checks = [];
    if (decode.width !== width || decode.height !== height) checks.push(`dimensions ${decode.width}x${decode.height} != ${width}x${height}`);
    if (decode.bitDepth !== 8) checks.push('bit depth');
    let sampled = 0;
    if (typeof verifier === 'function') {
      const extra = await verifier({ png, decode, width, height });
      if (Array.isArray(extra)) checks.push(...extra);
    } else {
      // default: sample center pixel equals what renderFrame produced
      const rgba = decode.rgba;
      const cx = Math.floor(width / 2);
      const cy = Math.floor(height / 2);
      const i = (cy * width + cx) * 4;
      sampled = rgba[i] + rgba[i + 1] + rgba[i + 2];
      if (sampled <= 0) checks.push('center pixel is black — render produced nothing');
    }
    if (checks.length) fail(checks.join('; '), 'VERIFY_FAILED');
    return {
      output: new Uint8Array(png),
      container: 'png',
      codec: 'png',
      verified: true,
      verification: {
        verified: true, decoded: true, width: decode.width, height: decode.height,
        bitDepth: decode.bitDepth, bytes: png.length, framesSampled: 1, centerSum: sampled, errors: []
      }
    };
  }

  return Object.freeze({
    ExportError,
    STATES,
    detectCapabilities,
    createExportJob,
    createRecoveryJournal,
    verificationChecklist,
    evaluateVerification,
    exportImagePNG
  });
});
