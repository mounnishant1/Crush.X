/**
 * Export runner — the missing link between Editor X's export *plan* and a file
 * that a player can actually open.
 *
 * The editor (`editor/export-plan.cjs`) is deliberately honest: it produces a
 * plan that states what *should* be produced and refuses to pretend it encoded
 * anything. `MediaExporter` in `graphics.js` is the opposite half: it encodes and
 * then decodes the result back. Until this module existed, nothing connected
 * them, so "export" in the product was a promise with no byte behind it.
 *
 * This module keeps the same discipline:
 *
 *  - the plan's codec/resolution/fps are matched against a *measured* capability
 *    probe of the browser in front of it, never against a hardcoded list;
 *  - if the recorder delivers a different container than the plan asked for,
 *    the result says `substituted: true` and names both — an MP4 request that
 *    produced WebM is reported as WebM, not silently relabelled;
 *  - audio is only reported as delivered when the produced file contains an
 *    audio codec identifier, and `audioMeasured` distinguishes "the decoder
 *    played it back with signal" from "the encoder input had signal".
 *
 * DOM-free: the canvas, `MediaRecorder`, `Blob` and `video` element all arrive
 * through the injected window, which is what lets the unit tests drive every
 * branch without a browser.
 */

import { MediaExporter, probeExportTargets, sniffContainer } from './graphics.js';

export const EXPORT_RUNNER_VERSION = 1;

/** Codec ids from the editor's plan vocabulary → container mime preferences. */
const MIME_BY_CODEC = Object.freeze({
  h264: ['video/mp4;codecs=avc1.42001f', 'video/mp4;codecs=avc1.4d0028'],
  h265: ['video/mp4;codecs=hvc1.1.6.L93.B0'],
  vp9: ['video/mp4;codecs=vp09.00.10.08', 'video/webm;codecs=vp9'],
  vp8: ['video/webm;codecs=vp8'],
  av1: ['video/mp4;codecs=av01.0.04M.08', 'video/webm;codecs=av01.0.04M.08'],
});

const AUDIO_LABEL = Object.freeze({ aac: 'aac', opus: 'opus' });

export class ExportRunner {
  constructor({ win = typeof globalThis !== 'undefined' ? globalThis : {}, exporter = null, probe = probeExportTargets } = {}) {
    this.win = win;
    this.exporter = exporter || new MediaExporter({ win });
    this.probe = probe;
    this.lastReport = null;
  }

  /**
   * Ask the browser what it can really do, then decide whether the plan can be
   * honoured. Returns `{ok, mime, reasons, capabilities}` — never throws on a
   * capability mismatch, because "this browser cannot do H.264" is a normal
   * answer, not a crash.
   */
  async negotiate(plan) {
    if (!plan || typeof plan !== 'object') {
      return { ok: false, reasons: ['no_plan'], mime: null, capabilities: null };
    }
    let capabilities = null;
    try {
      capabilities = await this.probe(this.win);
    } catch (error) {
      return { ok: false, reasons: ['probe_failed'], detail: String(error?.message || error), mime: null, capabilities: null };
    }

    const reasons = [];
    if (plan.kind === 'image') {
      return { ok: false, reasons: ['image_export_not_implemented'], mime: null, capabilities };
    }

    const candidates = MIME_BY_CODEC[plan.codec] || [];
    if (!candidates.length) reasons.push('unknown_plan_codec');
    const supported = candidates.filter((mime) => {
      try {
        return Boolean(this.win.MediaRecorder?.isTypeSupported?.(mime));
      } catch {
        return false;
      }
    });
    if (!supported.length) reasons.push('codec_unavailable');

    // Resolution and fps have to survive the *encoder* probe too: a browser can
    // advertise H.264 and still refuse 4K or 120 fps.
    const limits = capabilities?.limits || capabilities || {};
    if (Number.isFinite(limits.maxWidth) && plan.width > limits.maxWidth) reasons.push('resolution_unsupported');
    if (Number.isFinite(limits.maxHeight) && plan.height > limits.maxHeight) reasons.push('resolution_unsupported');
    if (Number.isFinite(limits.maxFps) && plan.fps > limits.maxFps) reasons.push('fps_unsupported');
    if (plan.hdr) reasons.push('hdr_blocked');

    return { ok: reasons.length === 0, reasons, mime: supported[0] || null, capabilities };
  }

  /**
   * Encode and verify. `draw(t01, index)` paints the canvas frame; `frames`
   * defaults to the plan's duration so the file matches the timeline.
   */
  async run({ plan, canvas, draw, frames = null, audio = null, bitrate = null, expect = {}, measureAudio = false } = {}) {
    const negotiation = await this.negotiate(plan);
    if (!negotiation.ok) {
      const report = {
        ok: false,
        stage: 'negotiate',
        plan: summarisePlan(plan),
        reasons: negotiation.reasons,
        detail: negotiation.detail ?? null,
        capabilities: negotiation.capabilities,
      };
      this.lastReport = report;
      return report;
    }
    if (!canvas || typeof draw !== 'function') {
      const report = { ok: false, stage: 'input', reasons: [!canvas ? 'no_canvas' : 'no_draw'], plan: summarisePlan(plan) };
      this.lastReport = report;
      return report;
    }

    const frameCount = Number.isInteger(frames) && frames > 0
      ? frames
      : Math.max(1, Math.round((plan.durationFrames || plan.fps) / 1));

    const recorded = await this.exporter.record({
      canvas,
      draw,
      frames: frameCount,
      fps: plan.fps,
      mime: negotiation.mime,
      audio,
      bitrate: bitrate ?? plan.bitrate ?? 2_000_000,
    });
    if (!recorded.ok) {
      const report = { ok: false, stage: 'encode', reasons: [recorded.reason || 'encode_failed'], detail: recorded.error || null, plan: summarisePlan(plan), recorded: slim(recorded) };
      this.lastReport = report;
      return report;
    }

    const verification = await this.exporter.verify(recorded.blob, {
      expect: { width: plan.width, height: plan.height, ...expect },
      measureAudio,
    });

    const container = recorded.header || sniffContainer(new Uint8Array(0));
    const videoCodec = container.videoCodecs?.[0] || null;
    const audioCodec = container.audioCodecs?.[0] || null;
    const planVideo = plan.codec;
    const substituted =
      Boolean(videoCodec) && !codecMatchesPlan(videoCodec, planVideo, recorded.recorderMime);

    const report = {
      ok: Boolean(verification.ok) && recorded.bytes > 0,
      stage: 'done',
      plan: summarisePlan(plan),
      // What a player will actually see.
      delivered: {
        mime: recorded.recorderMime,
        bytes: recorded.bytes,
        containerVideo: videoCodec,
        containerAudio: audioCodec,
        frames: recorded.frames,
        fps: recorded.fps,
        width: verification.width ?? null,
        height: verification.height ?? null,
        duration: verification.duration ?? null,
        decodedFrames: verification.decodedFrames ?? null,
      },
      substituted,
      requestedMime: recorded.requestedMime,
      audio: {
        requested: Boolean(audio),
        muxed: Boolean(audioCodec),
        codec: audioCodec,
        sourceRms: recorded.sourceRms ?? null,
        // Playback RMS reads zero in a container with no audio device, so this
        // flag is what stops a silent file being called a successful A/V export.
        measured: verification.audio?.measured === true,
        playbackRms: verification.audio?.rms ?? null,
      },
      verification,
    };
    this.lastReport = report;
    return report;
  }

  /** Required file extension for the bytes that were produced. */
  static extensionFor(mime = '') {
    if (/mp4/i.test(mime)) return 'mp4';
    if (/webm/i.test(mime)) return 'webm';
    return 'bin';
  }
}

function codecMatchesPlan(containerVideo, planCodec, recorderMime = '') {
  const v = String(containerVideo).toLowerCase();
  const plan = String(planCodec || '').toLowerCase();
  if (plan === 'h264') return /avc1|h264/.test(v) && /mp4/i.test(recorderMime);
  if (plan === 'h265') return /hvc1|hev1|h265/.test(v);
  if (plan === 'vp9') return /vp09|vp9/.test(v);
  if (plan === 'vp8') return /vp08|vp8/.test(v);
  if (plan === 'av1') return /av01|av1/.test(v);
  return true;
}

function summarisePlan(plan) {
  if (!plan || typeof plan !== 'object') return null;
  return {
    destination: plan.destination ?? null,
    kind: plan.kind ?? null,
    codec: plan.codec ?? null,
    width: plan.width ?? null,
    height: plan.height ?? null,
    fps: plan.fps ?? null,
    durationFrames: plan.durationFrames ?? null,
    audio: plan.audio ?? plan.audioRequired ?? null,
    hdr: plan.hdr ?? false,
  };
}

function slim(recorded) {
  return {
    reason: recorded.reason ?? null,
    requestedMime: recorded.requestedMime ?? null,
    recorderMime: recorded.recorderMime ?? null,
    bytes: recorded.bytes ?? 0,
  };
}

/** Audio label used in the report; AAC is never claimed when Opus was muxed. */
export function audioLabelFor(codec) {
  if (!codec) return null;
  return AUDIO_LABEL[String(codec).toLowerCase()] || String(codec).toLowerCase();
}
