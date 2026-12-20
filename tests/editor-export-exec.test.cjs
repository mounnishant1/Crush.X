const { test } = require('node:test');
const assert = require('node:assert/strict');
const X = require('../editor/export-exec.cjs');
const P = require('../editor/export-plan.cjs');

const plan = (over = {}) => P.createPlan({ destination: 'story', durationFrames: 60, fps: 30, ...over });

function happyPathAdapters({ verifyPass = true } = {}) {
  const calls = [];
  return {
    calls,
    renderer: async ({ onProgress }) => {
      calls.push('render');
      onProgress(1);
      return { frames: [{ rgba: new Uint8Array(4), width: 1080, height: 1920, ptsMs: 0 }], audio: null };
    },
    encoder: async ({ onProgress }) => {
      calls.push('encode');
      onProgress(1);
      return { output: new Uint8Array([1, 2, 3, 4]), container: 'mp4', codec: 'h264' };
    },
    verifier: async () => {
      calls.push('verify');
      return verifyPass
        ? { verified: true, decoded: true, durationMs: 2000, width: 1080, height: 1920, fps: 30, codec: 'h264', framesSampled: 3, errors: [] }
        : { verified: false, decoded: false, errors: ['frame 17 failed to decode'] };
    }
  };
}

test('capability detection never claims unsupported features', () => {
  const caps = X.detectCapabilities();
  assert.equal(typeof caps.videoEncode, 'boolean');
  assert.equal(typeof caps.imageEncode, 'boolean');
  assert.ok(Array.isArray(caps.videoCodecs));
  // in plain Node there is no WebCodecs/canvas — must not claim them
  if (typeof VideoEncoder === 'undefined') assert.equal(caps.videoEncode, false);
  const forced = X.detectCapabilities({ videoEncode: true, videoCodecs: ['h264'] });
  assert.equal(forced.videoEncode, true, 'host can inject real capabilities');
});

test('job requires a verifier — no verifier means no job', () => {
  const adapters = happyPathAdapters();
  assert.throws(() => X.createExportJob({
    plan: plan(), renderer: adapters.renderer, encoder: adapters.encoder
  }), /verifier/);
  assert.throws(() => X.createExportJob({
    plan: plan(), renderer: adapters.renderer, verifier: adapters.verifier
  }), /encoder/);
  assert.throws(() => X.createExportJob({
    plan: plan(), encoder: adapters.encoder, verifier: adapters.verifier
  }), /renderer/);
});

test('happy path: render → encode → verify → verified with progress', async () => {
  const adapters = happyPathAdapters();
  const states = [];
  const job = X.createExportJob({ plan: plan(), ...adapters, onState: s => states.push(s.state) });
  const result = await job.run();
  assert.equal(job.state, 'verified');
  assert.equal(result.verified, true);
  assert.equal(result.bytes, 4);
  assert.equal(result.attempts, 1);
  assert.ok(result.durationMs >= 0);
  assert.deepEqual(adapters.calls, ['render', 'encode', 'verify'], 'verification actually ran');
  assert.ok(states.includes('rendering') && states.includes('encoding') && states.includes('verifying') && states.includes('verified'));
  // progress monotone to 1
  assert.equal(job.progress, 1);
});

test('verification failure => job failed, never verified', async () => {
  const adapters = happyPathAdapters({ verifyPass: false });
  const job = X.createExportJob({ plan: plan(), ...adapters });
  await assert.rejects(() => job.run(), /verification failed/);
  assert.equal(job.state, 'failed');
  assert.equal(job.result, null);
  assert.match(job.error.message, /failed to decode/);
});

test('encoder returning empty output fails honestly', async () => {
  const adapters = happyPathAdapters();
  const job = X.createExportJob({
    plan: plan(),
    ...adapters,
    encoder: async () => ({ output: new Uint8Array(0) })
  });
  await assert.rejects(() => job.run(), /no output bytes/);
  assert.equal(job.state, 'failed');
});

test('cancellation aborts between stages', async () => {
  const adapters = happyPathAdapters();
  let jobRef;
  const job = X.createExportJob({
    plan: plan(),
    ...adapters,
    renderer: async ({ signal }) => {
      if (jobRef) jobRef.cancel();
      if (signal.aborted) { const e = new Error('cancelled'); e.code = 'CANCELLED'; throw e; }
      return { frames: [] };
    }
  });
  jobRef = job;
  await assert.rejects(() => job.run(), /cancelled/);
  assert.equal(job.state, 'cancelled');
});

test('retry after failure re-runs and can succeed', async () => {
  let failFirst = true;
  const adapters = happyPathAdapters();
  const job = X.createExportJob({
    plan: plan(),
    ...adapters,
    verifier: async () => {
      if (failFirst) { failFirst = false; return { verified: false, errors: ['transient decode miss'] }; }
      return { verified: true, decoded: true, durationMs: 100, width: 1080, height: 1920, fps: 30, codec: 'h264', errors: [] };
    }
  });
  await assert.rejects(() => job.run());
  assert.equal(job.state, 'failed');
  const result = await job.retry();
  assert.equal(job.state, 'verified');
  assert.equal(job.attempts, 2, 'attempt count preserved');
  assert.equal(result.verified, true);
});

test('double-run while busy is rejected', async () => {
  const adapters = happyPathAdapters();
  let release;
  const gate = new Promise(r => { release = r; });
  const job = X.createExportJob({
    plan: plan(),
    ...adapters,
    renderer: async () => { await gate; return { frames: [] }; }
  });
  const first = job.run();
  await assert.rejects(() => job.run(), /already running/);
  release();
  await first;
  assert.equal(job.state, 'verified');
});

test('invalid plan or adapters rejected up front', () => {
  const adapters = happyPathAdapters();
  assert.throws(() => X.createExportJob({ plan: {}, ...adapters }), /plan|object/i);
  assert.throws(() => X.createExportJob({ plan: plan({ destination: 'nope' }), ...adapters }), /unknown destination/);
});

test('verification checklist matches plan expectations', () => {
  const c = X.verificationChecklist(plan());
  assert.equal(c.mustDecode, true);
  assert.equal(c.mustCheckDimensions, true);
  assert.equal(c.mustCheckFps, true);
  assert.ok(c.mustSampleFrames >= 1);
  const img = X.verificationChecklist(plan({ kind: 'image' }));
  assert.equal(img.mustCheckDuration, false);
});

test('evaluateVerification reports concrete failures', () => {
  const c = X.verificationChecklist(plan());
  const bad = X.evaluateVerification(c, { decoded: false });
  assert.equal(bad.verified, false);
  assert.ok(bad.errors.some(e => e.includes('decode')));
  const noDims = X.evaluateVerification(c, { decoded: true, width: 0, height: 0, fps: 30, codec: 'h264', durationMs: 2000 });
  assert.equal(noDims.verified, false);
  const noCodec = X.evaluateVerification(c, { decoded: true, width: 1080, height: 1920, fps: 30, durationMs: 2000 });
  assert.equal(noCodec.verified, false);
  assert.ok(noCodec.errors.some(e => e.includes('codec')));
  const good = X.evaluateVerification(c, { decoded: true, width: 1080, height: 1920, fps: 30, codec: 'h264', durationMs: 2000 });
  assert.equal(good.verified, true);
});

test('recovery journal tracks interrupted exports', () => {
  const mem = new Map();
  const store = { get: k => mem.get(k) ?? null, set: (k, v) => mem.set(k, v) };
  const journal = X.createRecoveryJournal(store);
  const p = plan();
  journal.markLast('job1', p);
  const pending = journal.interrupted();
  assert.ok(pending);
  assert.equal(pending.jobId, 'job1');
  journal.finish('job1', 'verified');
  assert.equal(journal.interrupted(), null);
  journal.begin(p, 'job2');
  assert.equal(journal.interrupted().jobId, 'job2');
  assert.throws(() => X.createRecoveryJournal(null));
});
