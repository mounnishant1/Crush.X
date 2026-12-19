#!/usr/bin/env node
'use strict';
// Repeatable avatar engine benchmark: mesh build per quality profile, GLB
// export and software-canvas render. Pure CPU timings on this host — not a
// device FPS claim. Run: node tools/bench_avatar_engine.js
const path = require('node:path');
const core = require(path.join(__dirname, '..', 'avatar-core.js'));

function bench(label, iterations, fn) {
  fn(); fn(); // warmup (JIT)
  const start = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) fn(i);
  const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
  const per = elapsedMs / iterations;
  console.log(`${label.padEnd(38)} ${per.toFixed(2).padStart(8)} ms/op  (${iterations} ops, ${elapsedMs.toFixed(1)} ms total)`);
  return per;
}

const avatar = core.defaultAvatar();
const mesh = core.createRenderableAvatar(avatar);
const results = {};

console.log('Crush.X avatar engine benchmark (host CPU, software rasterizer)');
console.log('mesh:', mesh.vertexCount, 'vertices,', mesh.triangleCount, 'triangles (balanced)');
console.log('');

for (const quality of core.QUALITY_ORDER) {
  const detail = core.qualityProfile(quality).detail;
  results['build_' + quality] = bench(`build mesh [${quality}, detail ${detail}]`, 60,
    () => core.createRenderableAvatar(avatar, {}, { detail }));
}

results.export_glb = bench('export GLB + validate structure', 60, () => {
  const bytes = core.buildGLB(mesh, avatar);
  const check = core.describeGLB(bytes);
  if (!check.ok) throw new Error('GLB validation failed: ' + check.errors.join(', '));
});

results.export_json = bench('export avatar JSON', 60, () => core.exportAvatar(avatar));

// Software rasterizer at 512² with rotation (what the studio preview costs).
const fills = [];
const ctx = {
  canvas: { width: 512, height: 512 },
  save() {}, restore() {}, clearRect() {}, fillRect() {},
  beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {},
  set fillStyle(v) { fills.push(v); }, get fillStyle() { return ''; }
};
results.render_512 = bench('render 512x512 (software canvas)', 60,
  i => core.renderAvatarMesh(ctx, mesh, { yaw: i * 0.1, pitch: 0.1 }));

results.expression = bench('apply expression weights', 60,
  () => core.applyExpression(mesh, { smile: 1, jawOpen: .6, blink: .4 }));

// Sanity: nothing degraded quality.
const info = core.describeGLB(core.buildGLB(mesh, avatar));
if (!info.ok) throw new Error('GLB invalid after benchmark');
if (mesh.triangleCount < 500) throw new Error('mesh unexpectedly small');

console.log('');
console.log('NOTE: host CPU timings for regression tracking. Device FPS requires');
console.log('on-device measurement (Unity Profiler / Chrome DevTools) and is not');
console.log('claimed here.');
