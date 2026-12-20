/* CrushX Export Engine — destination presets, capability-gated format
 * selection, deterministic plans and size estimation. No encoder claims:
 * a plan states what SHOULD be produced; actual encoding happens in the
 * native/browser pipeline and is verified by decoding the output.
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXExportPlan = api;
})(typeof window !== 'undefined' ? window : null, function() {
  'use strict';

  class ExportPlanError extends Error {
    constructor(message, code) { super(message); this.name = 'ExportPlanError'; this.code = code || 'EXPORT_PLAN_FAILED'; }
  }
  const fail = (m, c) => { throw new ExportPlanError(m, c); };

  const DESTINATIONS = Object.freeze({
    story:    { aspect: [9, 16], width: 1080, height: 1920, fps: [30, 60], video: ['h264'], image: ['jpeg', 'png'], maxSeconds: 90,  audio: true },
    reel:     { aspect: [9, 16], width: 1080, height: 1920, fps: [24, 30, 60], video: ['h264', 'h265'], image: ['jpeg'], maxSeconds: 180, audio: true },
    snap:     { aspect: [9, 16], width: 1080, height: 1920, fps: [30], video: ['h264'], image: ['jpeg', 'png'], maxSeconds: 60, audio: true },
    feed:     { aspect: [4, 5], width: 1080, height: 1350, fps: [30], video: ['h264'], image: ['jpeg', 'png'], maxSeconds: 60, audio: true },
    feedSquare:{ aspect: [1, 1], width: 1080, height: 1080, fps: [30], video: ['h264'], image: ['jpeg', 'png'], maxSeconds: 60, audio: true },
    chat:     { aspect: null, width: 720, height: 1280, fps: [30], video: ['h264'], image: ['jpeg'], maxSeconds: 30, audio: true },
    profile:  { aspect: [1, 1], width: 1080, height: 1080, fps: [30], video: ['h264'], image: ['jpeg', 'png'], maxSeconds: 30, audio: false },
    highlight:{ aspect: [9, 16], width: 1080, height: 1920, fps: [30], video: ['h264'], image: ['jpeg', 'png'], maxSeconds: 60, audio: true },
    gallery:  { aspect: null, width: 1920, height: 1920, fps: [24, 30, 60], video: ['h264', 'h265', 'vp9'], image: ['jpeg', 'png', 'webp'], maxSeconds: 600, audio: true },
    archival: { aspect: null, width: 3840, height: 2160, fps: [24, 25, 30, 50, 60], video: ['h264', 'h265'], image: ['jpeg', 'png'], maxSeconds: 3600, audio: true }
  });

  /* Honest capability description supplied by the host runtime.
   * Node tests pass explicit capabilities; browsers fill this from
   * MediaCapabilities/feature detection at runtime — never guessed here. */
  const DEFAULT_CAPABILITIES = Object.freeze({
    videoCodecs: ['h264'],
    imageFormats: ['jpeg', 'png'],
    maxResolution: { width: 1920, height: 1920 },
    maxFps: 60,
    hardwareEncode: false,
    hdr: false
  });

  function resolveDestination(name) {
    const dest = DESTINATIONS[name];
    if (!dest) fail(`unknown destination ${name}`, 'BAD_DESTINATION');
    return dest;
  }

  function chooseCodec(dest, capabilities, requested) {
    if (requested) {
      if (!dest.video.includes(requested))
        fail(`codec ${requested} not supported for destination`, 'UNSUPPORTED_CODEC');
      if (!capabilities.videoCodecs.includes(requested))
        fail(`codec ${requested} not supported here`, 'UNSUPPORTED_CODEC');
      return requested;
    }
    const allowed = dest.video.filter(c => capabilities.videoCodecs.includes(c));
    if (!allowed.length) fail('no supported video codec for destination', 'NO_CODEC');
    // Prefer hardware-friendly h264, then efficiency codecs if available.
    return allowed.includes('h264') ? 'h264' : allowed[0];
  }

  function chooseFps(dest, capabilities, requested) {
    const max = Math.min(dest.fps[dest.fps.length - 1], capabilities.maxFps);
    const allowed = dest.fps.filter(f => f <= max);
    if (!allowed.length) fail('no supported frame rate', 'NO_FPS');
    if (requested) {
      if (!allowed.includes(requested)) fail(`fps ${requested} not supported here`, 'UNSUPPORTED_FPS');
      return requested;
    }
    return allowed.includes(30) ? 30 : allowed[allowed.length - 1];
  }

  function chooseResolution(dest, capabilities, requested) {
    let { width, height } = dest;
    if (requested) {
      if (!Number.isInteger(requested.width) || !Number.isInteger(requested.height) || requested.width < 16 || requested.height < 16)
        fail('bad requested resolution', 'BAD_RESOLUTION');
      width = requested.width; height = requested.height;
    }
    const cap = capabilities.maxResolution;
    if (width > cap.width || height > cap.height) {
      const scale = Math.min(cap.width / width, cap.height / height);
      width = Math.max(2, Math.floor(width * scale / 2) * 2);
      height = Math.max(2, Math.floor(height * scale / 2) * 2);
    }
    return { width, height };
  }

  /* Bitrate ladder (bits/second) derived from pixels * fps * quality factor. */
  function estimateBitrate(width, height, fps, codec, quality = 'standard') {
    const pixels = width * height;
    const qualityFactor = quality === 'high' ? 0.16 : quality === 'low' ? 0.06 : 0.10;
    const codecFactor = codec === 'h265' || codec === 'vp9' ? 0.65 : 1;
    const raw = pixels * fps * qualityFactor * codecFactor;
    return Math.max(300_000, Math.round(raw / 10_000) * 10_000);
  }

  function estimateBytes({ width, height, fps, codec, durationSeconds, quality = 'standard', hasAudio = true, audioBitrate = 128_000 }) {
    if (!(durationSeconds >= 0)) fail('bad duration', 'BAD_DURATION');
    const video = estimateBitrate(width, height, fps, codec, quality) * durationSeconds / 8;
    const audio = hasAudio ? audioBitrate * durationSeconds / 8 : 0;
    return Math.round(video + audio);
  }

  function createPlan({
    destination,
    durationFrames,
    fps = null,
    width = null,
    height = null,
    codec = null,
    quality = 'standard',
    kind = 'video',
    capabilities = DEFAULT_CAPABILITIES,
    hdr = false
  }) {
    const dest = resolveDestination(destination);
    if (!Number.isInteger(durationFrames) || durationFrames < 0) fail('durationFrames must be a non-negative integer', 'BAD_DURATION');
    const projectFps = fps || 30;
    const durationSeconds = durationFrames / projectFps;
    if (durationSeconds > dest.maxSeconds)
      fail(`destination ${destination} allows at most ${dest.maxSeconds}s`, 'TOO_LONG');

    if (kind !== 'video' && kind !== 'image') fail('kind must be video|image', 'BAD_KIND');

    const outFps = kind === 'video' ? chooseFps(dest, capabilities, fps) : null;
    const outCodec = kind === 'video' ? chooseCodec(dest, capabilities, codec) : null;
    const res = chooseResolution(dest, capabilities, width && height ? { width, height } : null);

    if (hdr) {
      if (!capabilities.hdr) fail('HDR requested but not supported by this runtime', 'UNSUPPORTED_HDR');
    }

    let imageFormat = null;
    if (kind === 'image') {
      imageFormat = dest.image.find(f => capabilities.imageFormats.includes(f)) || null;
      if (!imageFormat) fail('no supported image format', 'NO_IMAGE_FORMAT');
    }

    const plan = {
      destination,
      kind,
      width: res.width,
      height: res.height,
      fps: outFps,
      codec: outCodec,
      imageFormat,
      quality,
      hdr: !!hdr,
      hardwareEncode: capabilities.hardwareEncode && kind === 'video',
      durationFrames,
      durationSeconds,
      hasAudio: dest.audio && kind === 'video',
      estimatedBytes: kind === 'video'
        ? estimateBytes({ ...res, fps: outFps, codec: outCodec, durationSeconds, quality, hasAudio: dest.audio })
        : Math.round(res.width * res.height * (imageFormat === 'png' ? 2.2 : 0.28)),
      deterministic: true,
      createdAt: 0
    };
    return plan;
  }

  function validatePlan(plan) {
    if (!plan || typeof plan !== 'object') fail('plan must be an object', 'BAD_PLAN');
    if (!DESTINATIONS[plan.destination]) fail('plan destination unknown', 'BAD_DESTINATION');
    if (!['video', 'image'].includes(plan.kind)) fail('plan kind invalid', 'BAD_KIND');
    if (!(plan.width > 0 && plan.height > 0)) fail('plan resolution invalid', 'BAD_RESOLUTION');
    if (plan.kind === 'video' && !(plan.fps > 0)) fail('plan fps invalid', 'BAD_FPS');
    if (plan.kind === 'video' && !plan.codec) fail('plan codec missing', 'BAD_CODEC');
    if (typeof plan.estimatedBytes !== 'number' || plan.estimatedBytes < 0) fail('plan size invalid', 'BAD_SIZE');
    return true;
  }

  return Object.freeze({
    ExportPlanError,
    DESTINATIONS,
    DEFAULT_CAPABILITIES,
    createPlan,
    validatePlan,
    estimateBitrate,
    estimateBytes,
    resolveDestination
  });
});
