/**
 * Export runner: the contract between Editor X's plan and a real file.
 *
 * These tests never touch a browser. They exist to pin down the *honesty* rules,
 * because those are the ones that degrade silently: an MP4 request that produced
 * WebM, an audio track that was never muxed, an H.264 plan on a browser that
 * cannot encode H.264, HDR that must stay blocked.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { ExportRunner } from '../../web/runtime/export-runner.js';

const PLAN = Object.freeze({
  destination: 'reel',
  kind: 'video',
  codec: 'h264',
  width: 720,
  height: 1280,
  fps: 30,
  durationFrames: 12,
  audio: true,
});

/** A window that claims whatever `supported` says, and nothing more. */
function fakeWindow({ supported = ['video/mp4;codecs=avc1.42001f'], limits = {} } = {}) {
  return {
    MediaRecorder: {
      isTypeSupported: (mime) => supported.includes(mime),
    },
    limits,
  };
}

const fakeProbe = (capabilities) => async () => capabilities;

function fakeExporter({ record, verify } = {}) {
  return {
    async record(args) {
      if (record) return record(args);
      return {
        ok: true,
        blob: { size: 4096 },
        bytes: 4096,
        frames: args.frames,
        fps: args.fps,
        requestedMime: args.mime,
        recorderMime: args.mime,
        audioRequested: Boolean(args.audio),
        audioMuxed: Boolean(args.audio),
        sourceRms: args.audio ? 0.11 : null,
        header: { container: 'mp4', videoCodecs: ['avc1'], audioCodecs: ['mp4a'], scannedBytes: 4096 },
      };
    },
    async verify() {
      if (verify) return verify();
      return {
        ok: true,
        width: 720,
        height: 1280,
        durationMs: 400,
        decodedFrames: 12,
        audio: { measured: false, rms: 0 },
      };
    },
  };
}

const runner = (opts = {}) => new ExportRunner({
  win: opts.win || fakeWindow(),
  ...opts,
  exporter: fakeExporter(opts),
  probe: fakeProbe({ maxWidth: 1920, maxHeight: 1920, maxFps: 60, ...(opts?.capabilities || {}) }),
});

test('export: a supported plan is negotiated to a real container and encoded', async () => {
  const r = runner();
  const report = await r.run({ plan: PLAN, canvas: { w: 720, h: 1280 }, draw: () => {} });
  assert.equal(report.ok, true);
  assert.equal(report.stage, 'done');
  assert.equal(report.delivered.mime, 'video/mp4;codecs=avc1.42001f');
  assert.equal(report.delivered.containerVideo, 'avc1');
  assert.equal(report.substituted, false);
  assert.equal(report.audio.muxed, true, 'mp4a in the container means audio was muxed');
  assert.equal(report.audio.measured, false, 'a container without an audio device must not claim measured playback');
  assert.equal(ExportRunner.extensionFor(report.delivered.mime), 'mp4');
});

test('export: a browser without H.264 refuses instead of silently writing WebM', async () => {
  const r = new ExportRunner({
    win: fakeWindow({ supported: ['video/webm;codecs=vp9'] }),
    exporter: fakeExporter(),
    probe: fakeProbe({ maxWidth: 1920, maxHeight: 1920, maxFps: 60 }),
  });
  const report = await r.run({ plan: PLAN, canvas: {}, draw: () => {} });
  assert.equal(report.ok, false);
  assert.equal(report.stage, 'negotiate');
  assert.ok(report.reasons.includes('codec_unavailable'), JSON.stringify(report.reasons));
});

test('export: a recorder that downgrades to another codec is reported as substituted', async () => {
  const r = new ExportRunner({
    win: fakeWindow({ supported: ['video/mp4;codecs=avc1.42001f'] }),
    exporter: fakeExporter({
      record: (args) => ({
        ok: true,
        blob: { size: 2048 },
        bytes: 2048,
        frames: args.frames,
        fps: args.fps,
        requestedMime: args.mime,
        recorderMime: 'video/x-matroska;codecs=avc1',
        audioRequested: false,
        sourceRms: null,
        header: { container: 'webm', videoCodecs: ['V_VP9'], audioCodecs: [], scannedBytes: 2048 },
      }),
    }),
    probe: fakeProbe({ maxWidth: 1920, maxHeight: 1920, maxFps: 60 }),
  });
  const report = await r.run({ plan: PLAN, canvas: {}, draw: () => {} });
  assert.equal(report.substituted, true, 'VP9 in a WebM container is not the H.264 MP4 that was requested');
  assert.equal(report.delivered.containerVideo, 'V_VP9');
  assert.equal(ExportRunner.extensionFor(report.delivered.mime), 'bin', 'an unexpected mime must not be labelled mp4');
});

test('export: plan limits from the encoder probe are enforced', async () => {
  const r = runner({ capabilities: { maxWidth: 640, maxHeight: 640, maxFps: 24 } });
  const report = await r.run({ plan: PLAN, canvas: {}, draw: () => {} });
  assert.equal(report.ok, false);
  assert.ok(report.reasons.includes('resolution_unsupported'), JSON.stringify(report.reasons));
  assert.ok(report.reasons.includes('fps_unsupported'), JSON.stringify(report.reasons));
});

test('export: HDR stays blocked even when everything else is supported', async () => {
  const r = runner();
  const report = await r.run({ plan: { ...PLAN, hdr: true }, canvas: {}, draw: () => {} });
  assert.equal(report.ok, false);
  assert.ok(report.reasons.includes('hdr_blocked'));
});

test('export: a decode failure makes the whole run fail', async () => {
  const r = runner({
    verify: () => ({ ok: false, width: 0, height: 0, durationMs: null, decodedFrames: 0, audio: { measured: false } }),
  });
  const report = await r.run({ plan: PLAN, canvas: {}, draw: () => {} });
  assert.equal(report.ok, false);
  assert.equal(report.stage, 'done', 'the encode happened; the verification is what failed');
});

test('export: missing canvas or draw is refused before any encoder starts', async () => {
  const r = runner();
  assert.equal((await r.run({ plan: PLAN, draw: () => {} })).reasons[0], 'no_canvas');
  assert.equal((await r.run({ plan: PLAN, canvas: {} })).reasons[0], 'no_draw');
});

test('export: an image plan is refused rather than sent to a video recorder', async () => {
  const r = runner();
  const report = await r.run({ plan: { ...PLAN, kind: 'image', codec: null }, canvas: {}, draw: () => {} });
  assert.equal(report.ok, false);
  assert.ok(report.reasons.includes('image_export_not_implemented'));
});

test('export: a probe that throws becomes a reported reason, not a crash', async () => {
  const r = new ExportRunner({
    win: fakeWindow(),
    exporter: fakeExporter(),
    probe: async () => { throw new Error('capability probe exploded'); },
  });
  const report = await r.run({ plan: PLAN, canvas: {}, draw: () => {} });
  assert.equal(report.ok, false);
  assert.equal(report.reasons[0], 'probe_failed');
  assert.match(report.detail, /exploded/);
});
