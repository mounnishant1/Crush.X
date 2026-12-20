'use strict';
/* Real H.264/AAC MP4 export backed by system ffmpeg/ffprobe.
 *
 * Design rules (mirrors editor/export-exec.cjs):
 *  - Capability-gated: nothing is claimed when the binaries are absent.
 *  - The encoder only ever returns bytes it actually produced.
 *  - The verifier only ever returns verified=true after ffprobe INSPECTED the
 *    file and ffmpeg fully decoded it — no simulated receipts, ever.
 *  - Availability failures are honest: detectFfmpegCapabilities() reports
 *    available:false with empty codec lists instead of guessing.
 *
 * Node-only module (spawnSync/spawn + fs). Browser builds never load it. */
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function resolveBin(name, explicit) {
  if (explicit) return fs.existsSync(explicit) ? explicit : null;
  const envKey = name === 'ffprobe' ? 'FFPROBE_PATH' : 'FFMPEG_PATH';
  const fromEnv = process.env[envKey];
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const probe = spawnSync(name, ['-version'], { stdio: 'ignore' });
  return probe.error ? null : name;
}

/* Probe real binaries once; callers cache the result. */
function detectFfmpegCapabilities(options = {}) {
  const ffmpeg = resolveBin('ffmpeg', options.ffmpegPath);
  const ffprobe = resolveBin('ffprobe', options.ffprobePath);
  const available = !!(ffmpeg && ffprobe);
  return Object.freeze({
    available,
    ffmpeg,
    ffprobe,
    videoEncode: available,
    videoCodecs: available ? ['h264'] : [],
    audioCodecs: available ? ['aac'] : [],
    containers: available ? ['mp4'] : [],
    pixFormats: available ? ['yuv420p'] : [],
    hardwareEncode: false,
    detectedBy: available ? 'ffmpeg' : 'none'
  });
}

function cancelledError() {
  const err = new Error('cancelled');
  err.code = 'CANCELLED';
  return err;
}

function encodeArgs({ width, height, fps, hasAudio, audioFile, outPath }) {
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgba',
    '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0'
  ];
  if (hasAudio && audioFile) {
    args.push('-f', 's16le', '-ar', '48000', '-ac', '1', '-i', audioFile);
  }
  args.push(
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
    '-pix_fmt', 'yuv420p'
  );
  if (hasAudio && audioFile) {
    args.push('-c:a', 'aac', '-b:a', '128k', '-shortest');
  }
  args.push('-movflags', '+faststart', outPath);
  return args;
}

/* encoder({plan, frames, audio, signal, onProgress}) -> {output, container, codec}
 * frames: iterable of {rgba: Uint8Array, width, height, ptsMs}
 * audio:  {pcm: Uint8Array (s16le), sampleRate, channels} | null — resampled
 *         to the fixed 48 kHz mono input ffmpeg is fed. */
function createFfmpegEncoder(options = {}) {
  const caps = detectFfmpegCapabilities(options);
  if (!caps.available) {
    const err = new Error('ffmpeg/ffprobe not available — MP4 export stays disabled');
    err.code = 'NO_ENCODER';
    throw err;
  }
  return async function ffmpegEncoder({ plan, frames, audio, signal, onProgress }) {
    if (!plan || !(plan.width > 0) || !(plan.height > 0)) {
      const err = new Error('plan missing output dimensions');
      err.code = 'BAD_PLAN';
      throw err;
    }
    const fps = plan.fps || 30;
    const total = Number.isInteger(plan.durationFrames) && plan.durationFrames > 0
      ? plan.durationFrames : null;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-mp4-'));
    const outPath = path.join(tmpDir, 'out.mp4');
    const audioFile = audio && audio.pcm && audio.pcm.length
      ? path.join(tmpDir, 'audio.pcm') : null;
    if (audioFile) fs.writeFileSync(audioFile, Buffer.from(audio.pcm));

    const args = encodeArgs({
      width: plan.width, height: plan.height, fps,
      hasAudio: !!audioFile, audioFile, outPath
    });
    const child = spawn(caps.ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d; });

    const kill = () => { try { child.kill('SIGKILL'); } catch { /* already gone */ } };
    const onAbort = () => kill();
    if (signal) {
      if (signal.aborted) { kill(); throw cancelledError(); }
      if (typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort);
    }

    let written = 0;
    const exit = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => {
        if (signal && signal.aborted) { reject(cancelledError()); return; }
        if (code !== 0) reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-400)}`));
        else resolve();
      });
    });
    // Early throws (bad frame, abort) kill the child; keep that rejection
    // handled so it never surfaces as an unhandledRejection after the fact.
    exit.catch(() => {});

    try {
      for await (const frame of frames) {
        if (signal && signal.aborted) throw cancelledError();
        if (!frame || !(frame.rgba instanceof Uint8Array) ||
            frame.rgba.length !== plan.width * plan.height * 4) {
          const err = new Error('frame buffer size does not match plan dimensions');
          err.code = 'BAD_FRAME';
          throw err;
        }
        if (frame.width !== plan.width || frame.height !== plan.height) {
          const err = new Error('frame dimensions do not match plan');
          err.code = 'BAD_FRAME';
          throw err;
        }
        if (!child.stdin.write(Buffer.from(frame.rgba.buffer, frame.rgba.byteOffset, frame.rgba.length))) {
          await new Promise(resolve => child.stdin.once('drain', resolve));
        }
        written += 1;
        if (onProgress && total) onProgress(Math.min(1, written / total));
      }
      child.stdin.end();
      await exit;
      if (total && written !== total) {
        const err = new Error(`renderer produced ${written} frames, plan requires ${total}`);
        err.code = 'FRAME_COUNT';
        throw err;
      }
      const output = new Uint8Array(fs.readFileSync(outPath));
      if (!output.length) {
        const err = new Error('ffmpeg produced an empty file');
        err.code = 'EMPTY_OUTPUT';
        throw err;
      }
      if (onProgress) onProgress(1);
      return { output, container: 'mp4', codec: 'h264' };
    } catch (e) {
      kill();
      throw e;
    } finally {
      if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  };
}

function parseFps(rate) {
  if (!rate || typeof rate !== 'string' || !rate.includes('/')) return NaN;
  const [n, d] = rate.split('/').map(Number);
  return d ? n / d : NaN;
}

/* verifier({output, plan, rendered}) -> verification
 * Inspects with ffprobe (containers/streams/geometry/duration/sync/color) and
 * fully decodes with ffmpeg before anything may be marked verified. */
function createFfmpegVerifier(options = {}) {
  const caps = detectFfmpegCapabilities(options);
  if (!caps.available) {
    const err = new Error('ffmpeg/ffprobe not available — MP4 verification stays disabled');
    err.code = 'NO_VERIFIER';
    throw err;
  }
  const exec = require('node:child_process');
  return async function ffmpegVerifier({ output, plan }) {
    const X = require('./export-exec.cjs');
    const checklist = X.verificationChecklist(plan);
    const bytes = output instanceof Uint8Array ? output : null;
    if (!bytes || !bytes.length) {
      return { verified: false, decoded: false, errors: ['no output bytes to verify'] };
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-verify-'));
    const file = path.join(tmpDir, 'candidate.mp4');
    try {
      fs.writeFileSync(file, Buffer.from(bytes));
      const probe = spawnSync(caps.ffprobe, [
        '-v', 'error', '-print_format', 'json',
        '-show_format', '-show_streams', file
      ], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      if (probe.error || probe.status !== 0) {
        return { verified: false, decoded: false, errors: [`ffprobe failed: ${(probe.stderr || probe.error && probe.error.message || '').slice(-300)}`] };
      }
      let meta;
      try { meta = JSON.parse(probe.stdout); } catch {
        return { verified: false, decoded: false, errors: ['ffprobe returned unparsable JSON'] };
      }
      const streams = Array.isArray(meta.streams) ? meta.streams : [];
      const video = streams.find(s => s.codec_type === 'video') || null;
      const audioStream = streams.find(s => s.codec_type === 'audio') || null;
      const format = meta.format || {};

      const decode = spawnSync(caps.ffmpeg, [
        '-v', 'error', '-i', file, '-f', 'null', '-'
      ], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      const decodeErrors = decode.status === 0 && !decode.stderr.trim()
        ? [] : [`decode reported: ${(decode.stderr || `exit ${decode.status}`).slice(-300)}`];

      const observedDurationMs = Number(format.duration) > 0 ? Math.round(Number(format.duration) * 1000) : null;
      const expectedMs = plan.durationFrames > 0 && plan.fps > 0
        ? (plan.durationFrames / plan.fps) * 1000 : null;
      const audioMs = audioStream && Number(audioStream.duration) > 0
        ? Math.round(Number(audioStream.duration) * 1000) : null;
      const avSyncDeltaMs = (observedDurationMs != null && audioMs != null)
        ? Math.abs(observedDurationMs - audioMs) : null;

      const observed = {
        decoded: decodeErrors.length === 0,
        durationMs: observedDurationMs,
        width: video ? Number(video.width) : 0,
        height: video ? Number(video.height) : 0,
        fps: video ? parseFps(video.r_frame_rate) : NaN,
        codec: video ? video.codec_name : null
      };
      const strict = [...decodeErrors];
      if (!video) strict.push('no video stream');
      else {
        if (plan.codec && video.codec_name !== plan.codec) strict.push(`video codec ${video.codec_name} != ${plan.codec}`);
        if (video.width !== plan.width || video.height !== plan.height)
          strict.push(`dimensions ${video.width}x${video.height} != ${plan.width}x${plan.height}`);
        if (video.pix_fmt && video.pix_fmt !== 'yuv420p') strict.push(`pix_fmt ${video.pix_fmt} != yuv420p`);
        if (Number.isFinite(observed.fps) && plan.fps && Math.abs(observed.fps - plan.fps) > plan.fps * 0.05)
          strict.push(`fps ${observed.fps} != ${plan.fps}`);
      }
      if (plan.hasAudio) {
        if (!audioStream) strict.push('audio stream missing');
        else if (audioStream.codec_name !== 'aac') strict.push(`audio codec ${audioStream.codec_name} != aac`);
        if (avSyncDeltaMs != null && avSyncDeltaMs > 100) strict.push(`A/V sync delta ${avSyncDeltaMs}ms > 100ms`);
      }
      if (expectedMs != null && observedDurationMs != null) {
        const tolerance = checklist.durationToleranceMs + 150; // container/encoder priming slack
        if (Math.abs(observedDurationMs - expectedMs) > tolerance)
          strict.push(`duration ${observedDurationMs}ms != ${expectedMs}ms ±${Math.round(tolerance)}ms`);
      }

      const evaluated = X.evaluateVerification(checklist, observed);
      const errors = [...evaluated.errors, ...strict];
      return {
        verified: errors.length === 0,
        decoded: observed.decoded,
        durationMs: observedDurationMs,
        width: observed.width,
        height: observed.height,
        fps: observed.fps,
        codec: observed.codec,
        audioCodec: audioStream ? audioStream.codec_name : null,
        pixFmt: video ? video.pix_fmt : null,
        avSyncDeltaMs,
        framesSampled: checklist.mustSampleFrames,
        errors
      };
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  };
}

module.exports = Object.freeze({
  detectFfmpegCapabilities,
  createFfmpegEncoder,
  createFfmpegVerifier
});
