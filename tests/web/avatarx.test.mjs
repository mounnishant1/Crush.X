/**
 * Avatar X tests - every subsystem, DOM-free.
 *
 * These verify real algebra and real invariants (bone lengths preserved, IK
 * reach, solver stability at 60 and 120 Hz, glTF structural validity), not that
 * a function returns "something truthy".
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ARKIT_BLENDSHAPES,
  AVATARX_SCHEMA,
  BlendshapeSet,
  EMOTIONS,
  LipSync,
  MotionMatcher,
  SecondaryChain,
  SKELETON,
  VISEME_WEIGHTS,
  envelopeToVisemes,
  exportAvatarX,
  facingQuaternion,
  fabrik,
  fingerCurl,
  groundShadow,
  hexToLinear,
  placementMatrix,
  skeletonRestPose,
  smoothPose,
  transformPoint,
  twoBoneIK,
  upgradeAvatar,
  validateExport,
  visemeFor,
} from '../../web/runtime/avatarx.js';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('schema: v1 profile upgrades to v2 without losing a single field', () => {
  const v1 = {
    version: 1,
    name: 'Nishant',
    face: { shape: 'oval', width: 0.42, jaw: 0.6 },
    skin: { tone: '#eab98f' },
    outfit: { top: 'hoodie', topColor: '#111111' },
    hair: { style: 'short', color: '#2b1b12' },
  };
  const v2 = upgradeAvatar(v1);
  assert.equal(v2.version, AVATARX_SCHEMA);
  assert.equal(v2.name, 'Nishant');
  assert.deepEqual(v2.skin, v1.skin);
  assert.deepEqual(v2.outfit, v1.outfit);
  assert.deepEqual(v2.hair, v1.hair);
  assert.equal(v2.face.shape, 'oval');
  assert.equal(v2.face.width, 0.42);
  assert.ok(v2.rig.height > 0.9 && v2.rig.height < 1.3);
  assert.equal(v2.speech.visemeSet, 'oculus');
});

test('schema: newer schemas are refused rather than silently downgraded', () => {
  assert.throws(() => upgradeAvatar({ version: 99 }), /newer than this runtime/);
});

test('schema: unknown blendshape names are dropped, known ones clamped', () => {
  const v2 = upgradeAvatar({ version: 1, face: { blendshapes: { jawOpen: 4, notAThing: 0.5, eyeBlinkLeft: -2 } } });
  assert.equal(v2.face.blendshapes.jawOpen, 1);
  assert.equal(v2.face.blendshapes.eyeBlinkLeft, 0);
  assert.equal('notAThing' in v2.face.blendshapes, false);
});

test('blendshapes: every ARKit name exists, values clamp, unknown names throw', () => {
  assert.equal(ARKIT_BLENDSHAPES.length, 52);
  assert.equal(new Set(ARKIT_BLENDSHAPES).size, 52);
  const set = new BlendshapeSet();
  assert.equal(set.weights.size, 52);
  set.set('jawOpen', 1.7);
  assert.equal(set.weights.get('jawOpen'), 1);
  set.add('jawOpen', 0.5);
  assert.equal(set.weights.get('jawOpen'), 1, 'add must clamp at 1');
  set.set('jawOpen', 0.2);
  set.add('jawOpen', -0.5);
  assert.equal(set.weights.get('jawOpen'), 0, 'add must clamp at 0');
  assert.throws(() => set.set('nope', 1), /unknown blendshape/);
});

test('blendshapes: emotion presets scale and compose, sparse export stays sparse', () => {
  const set = new BlendshapeSet();
  set.emotion('joy', 0.5);
  const joyful = set.active();
  assert.ok(Math.abs(joyful.mouthSmileLeft - EMOTIONS.joy.mouthSmileLeft * 0.5) < 1e-9);
  assert.equal(Object.keys(joyful).length, Object.keys(EMOTIONS.joy).length);
  assert.equal(Object.keys(set.toObject()).length, 52);
  assert.throws(() => set.emotion('elated'), /unknown emotion/);
});

test('speech: phonemes map to the expected visemes', () => {
  assert.equal(visemeFor('AA'), 'aa');
  assert.equal(visemeFor('M'), 'PP');
  assert.equal(visemeFor('F'), 'FF');
  assert.equal(visemeFor('SH'), 'CH');
  assert.equal(visemeFor('SIL'), 'sil');
  assert.equal(visemeFor('???'), 'sil');
  assert.equal(visemeFor('IY1'), 'I', 'stress digits must not change the viseme');
  for (const [viseme, weights] of Object.entries(VISEME_WEIGHTS)) {
    for (const name of Object.keys(weights)) {
      assert.ok(ARKIT_BLENDSHAPES.includes(name), `${viseme} drives unknown blendshape ${name}`);
    }
  }
});

test('speech: lip sync opens the jaw during a vowel and closes after the last cue', () => {
  const sync = new LipSync({
    cues: [
      { start: 0, end: 0.2, phoneme: 'M' },
      { start: 0.2, end: 0.45, phoneme: 'AA' },
      { start: 0.45, end: 0.6, phoneme: 'P' },
    ],
  });
  assert.equal(sync.duration, 0.6);
  const atVowel = sync.sample(0.3).active();
  assert.ok(atVowel.jawOpen > 0.6, `jaw should open on AA, got ${atVowel.jawOpen}`);
  const atClose = sync.sample(0.5).active();
  assert.ok(atClose.mouthClose > 0.8, 'M/P should close the mouth');
  const after = sync.sample(0.62);
  assert.ok(after.weights.get('jawOpen') < 0.02, 'mouth must not stay open after the clip');
});

test('speech: sampling is a pure function of time and frame rate independent', () => {
  const cues = [
    { start: 0, end: 0.15, phoneme: 'B' },
    { start: 0.15, end: 0.4, phoneme: 'OW' },
    { start: 0.4, end: 0.7, phoneme: 'SS' },
  ];
  const a = new LipSync({ cues });
  const b = new LipSync({ cues });
  assert.deepEqual(a.sample(0.25).toObject(), b.sample(0.25).toObject());
  const baked60 = a.bake(60);
  const baked120 = b.bake(120);
  // Frame 30 at 60 fps and frame 60 at 120 fps are the same instant.
  assert.deepEqual(baked60[30], baked120[60]);
  assert.equal(baked60.length, Math.round(0.7 * 60));
});

test('speech: empty cue lists and malformed cues are handled, envelope fallback works', () => {
  const empty = new LipSync({ cues: [] });
  assert.deepEqual(empty.sample(1).active(), {});
  const malformed = new LipSync({ cues: [{ start: 2, end: 1 }, { start: 'x', end: 1 }] });
  assert.equal(malformed.cues.length, 0);

  const silence = new Array(30).fill(0).concat(new Array(20).fill(0.5), new Array(30).fill(0));
  const cues = envelopeToVisemes(silence, { fps: 50, threshold: 0.12 });
  assert.equal(cues.length, 1);
  assert.ok(cues[0].synthetic, 'fallback cues must be marked synthetic');
  assert.ok(Math.abs(cues[0].start - 0.6) < 1e-9);
});

test('IK: two-bone solver reaches reachable targets and preserves bone lengths', () => {
  const root = [0, 1, 0];
  const target = [0.25, 0.62, 0.08]; // inside the 0.54 m reach
  const solved = twoBoneIK(root, target, { upper: 0.28, lower: 0.26, pole: [0, 0, 1] });
  assert.ok(solved.reachable);
  assert.ok(dist(solved.end, target) < 1e-9, `end ${solved.end} missed target ${target}`);
  assert.ok(Math.abs(dist(root, solved.joint) - 0.28) < 1e-6, 'upper bone length drifted');
  assert.ok(Math.abs(dist(solved.joint, solved.end) - 0.26) < 1e-6, 'lower bone length drifted');
});

test('IK: unreachable targets extend the chain instead of snapping or producing NaN', () => {
  const root = [0, 0, 0];
  const solved = twoBoneIK(root, [5, 0, 0], { upper: 0.28, lower: 0.26 });
  assert.equal(solved.reachable, false);
  assert.ok(Math.abs(dist(root, solved.end) - 0.54) < 1e-6, 'chain should fully extend');
  for (const value of [...solved.joint, ...solved.end]) assert.ok(Number.isFinite(value));
});

test('IK: the pole vector decides which side the joint bends towards', () => {
  const forward = twoBoneIK([0, 1, 0], [0, 0.7, 0.2], { pole: [0, 0, 1] });
  const backward = twoBoneIK([0, 1, 0], [0, 0.7, 0.2], { pole: [0, 0, -1] });
  assert.ok(forward.joint[2] * backward.joint[2] < 0, 'pole did not flip the bend plane');
  assert.ok(forward.joint[2] > 0);
});

test('IK: degenerate target equal to the root does not divide by zero', () => {
  const solved = twoBoneIK([1, 1, 1], [1, 1, 1]);
  assert.ok(solved.joint.every(Number.isFinite));
  assert.equal(solved.reachable, false);
});

test('FABRIK: finger chains converge on the target and keep their bone lengths', () => {
  const points = [[0, 0, 0], [0.035, 0, 0], [0.07, 0, 0], [0.105, 0, 0]];
  const target = [0.06, 0.05, 0.02];
  const result = fabrik(points, target, { iterations: 20, tolerance: 1e-4 });
  assert.ok(result.reachable);
  assert.ok(result.error < 1e-3, `did not converge: ${result.error}`);
  for (let i = 0; i < result.points.length - 1; i += 1) {
    const length = dist(result.points[i], result.points[i + 1]);
    assert.ok(Math.abs(length - 0.035) < 1e-3, `bone ${i} length drifted to ${length}`);
  }
  assert.deepEqual(result.points[0], [0, 0, 0], 'root must stay pinned');
});

test('FABRIK: an unreachable target straightens the chain along the direction', () => {
  const points = [[0, 0, 0], [0.1, 0, 0], [0.2, 0, 0]];
  const result = fabrik(points, [10, 0, 0]);
  assert.equal(result.reachable, false);
  assert.ok(Math.abs(result.points[2][0] - 0.2) < 1e-9);
  assert.ok(Math.abs(result.points[1][1]) < 1e-9);
});

test('fingers: curl bends the chain monotonically without self-intersection', () => {
  const straight = fingerCurl([0, 0, 0], { curl: 0 });
  const curled = fingerCurl([0, 0, 0], { curl: 1 });
  assert.equal(straight.length, 4);
  assert.ok(straight[3][1] < straight[2][1], 'a straight finger points down');
  assert.ok(Math.abs(straight[3][2]) < 1e-12, 'a straight finger has no forward bend');
  assert.ok(curled[3][2] > straight[3][2], 'a curled finger swings forward');
  // A curling finger rises (tip Y increases), and the tip moves closer to the
  // knuckle as the chain wraps into a fist. Past ~90 degrees the tip swings back
  // towards the palm, which is why the forward coordinate is not monotonic.
  const mid = fingerCurl([0, 0, 0], { curl: 0.5 });
  assert.ok(curled[3][1] > mid[3][1] && mid[3][1] > straight[3][1], 'tip must rise with curl');
  const reach = (points) => Math.hypot(points[3][0], points[3][1], points[3][2]);
  assert.ok(reach(curled) < reach(mid) && reach(mid) < reach(straight), 'fist must shorten the finger');
  assert.ok(mid[3][2] > straight[3][2], 'partial curl swings the tip forward');
});

test('motion matching: an exact query returns its own frame with zero cost', () => {
  const matcher = new MotionMatcher();
  matcher.addClip('walk', [
    { positions: [0, 0, 0], velocities: [1, 0, 0], trajectory: [0.1, 0.2] },
    { positions: [0.1, 0, 0], velocities: [1, 0, 0], trajectory: [0.2, 0.3] },
  ]);
  matcher.addClip('idle', [
    { positions: [0, 0, 0], velocities: [0, 0, 0], trajectory: [0, 0] },
  ]);
  const result = matcher.query({ positions: [0.1, 0, 0], velocities: [1, 0, 0], trajectory: [0.2, 0.3] }, { topK: 2 });
  assert.equal(result.clip, 'walk');
  assert.equal(result.index, 1);
  assert.ok(result.cost < 1e-12);
  assert.equal(result.candidates.length, 2);
});

test('motion matching: a near tie produces a blend from the second clip', () => {
  const matcher = new MotionMatcher();
  matcher.addClip('a', [{ positions: [0], velocities: [0], trajectory: [0] }]);
  matcher.addClip('b', [{ positions: [0.05], velocities: [0], trajectory: [0] }]);
  const result = matcher.query({ positions: [0.02], velocities: [0], trajectory: [0] });
  assert.equal(result.clip, 'a');
  assert.ok(result.blend, 'expected a blend candidate');
  assert.equal(result.blend.clip, 'b');
  assert.ok(result.blend.weight > 0 && result.blend.weight < 1);
});

test('motion matching: empty databases and malformed clips fail loudly', () => {
  assert.throws(() => new MotionMatcher().query({ positions: [0], velocities: [0] }), /no clips/);
  assert.throws(() => new MotionMatcher().addClip('broken', [{ positions: [0] }]), /malformed/);
});

test('secondary motion: hair chains settle and stay stable at 60 and 120 Hz', () => {
  const build = () => new SecondaryChain({
    points: [[0, 1.7, 0], [0, 1.6, 0], [0, 1.5, 0], [0, 1.4, 0]],
    stiffness: 0.9,
    damping: 0.9,
  });
  const at60 = build();
  const at120 = build();
  // Same simulated time, different step sizes: both must settle, neither may NaN.
  for (let i = 0; i < 60; i += 1) at60.step(1 / 60);
  for (let i = 0; i < 120; i += 1) at120.step(1 / 120);
  for (const chain of [at60, at120]) {
    for (const point of chain.current) for (const value of point) assert.ok(Number.isFinite(value));
    assert.ok(chain.error() < 0.01, `constraint drift ${chain.error()}`);
  }
  assert.ok(Math.abs(at60.current[3][1] - at120.current[3][1]) < 0.05, 'frame-rate dependent settling');
});

test('secondary motion: pinning the root moves the chain and keeps segment lengths', () => {
  const chain = new SecondaryChain({ points: [[0, 1.7, 0], [0, 1.6, 0], [0, 1.5, 0]] });
  chain.pin([0.2, 1.7, 0]);
  chain.step(1 / 60);
  assert.deepEqual(chain.current[0], [0.2, 1.7, 0]);
  for (let i = 0; i < chain.current.length - 1; i += 1) {
    assert.ok(Math.abs(dist(chain.current[i], chain.current[i + 1]) - 0.1) < 0.02);
  }
  assert.throws(() => new SecondaryChain({ points: [[0, 0, 0]] }), /at least 2 points/);
});

test('AR: placement matrices are orthonormal and place the origin at the pose', () => {
  const matrix = placementMatrix({ position: [1, 2, 3], rotation: facingQuaternion(Math.PI / 3), scale: 1.5 });
  const column = (i) => [matrix[i * 4], matrix[i * 4 + 1], matrix[i * 4 + 2]];
  const [x, y, z] = [column(0), column(1), column(2)];
  for (const axis of [x, y, z]) assert.ok(Math.abs(Math.hypot(...axis) - 1.5) < 1e-9, 'axis is not scaled orthogonally');
  assert.ok(Math.abs(x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) < 1e-9, 'axes are not orthogonal');
  assert.deepEqual(transformPoint(matrix, [0, 0, 0]), [1, 2, 3]);
});

test('AR: facing yaw rotates the avatar and smoothPose is frame-rate independent', () => {
  const quarter = facingQuaternion(Math.PI / 2);
  const matrix = placementMatrix({ position: [0, 0, 0], rotation: quarter });
  const forward = transformPoint(matrix, [0, 0, 1]);
  assert.ok(Math.abs(forward[0] - 1) < 1e-9, `expected +X facing, got ${forward}`);

  const from = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1 };
  const to = { position: [1, 0, 0], rotation: [0, 0, 0, 1], scale: 1 };
  const oneStep = smoothPose(from, to, { dt: 0.1, halfLife: 0.1 });
  const half = smoothPose(from, to, { dt: 0.05, halfLife: 0.1 });
  const twoSteps = smoothPose(half, to, { dt: 0.05, halfLife: 0.1 });
  assert.ok(Math.abs(oneStep.position[0] - twoSteps.position[0]) < 1e-9);
});

test('AR: ground shadows scale with height and never go fully transparent', () => {
  const low = groundShadow({ position: [0, 0, 0], scale: 1 });
  const high = groundShadow({ position: [0, 1, 0], scale: 1 });
  assert.ok(high.radius > low.radius);
  assert.ok(high.opacity < low.opacity);
  assert.ok(high.opacity >= 0.08);
});

test('export: the glTF document is structurally valid and self-contained', () => {
  const gltf = exportAvatarX({ version: 1, skin: { tone: '#eab98f' } });
  const check = validateExport(gltf);
  assert.deepEqual(check.errors, []);
  assert.equal(gltf.asset.version, '2.0');
  assert.ok(gltf.asset.generator.includes('Avatar X'));
  assert.equal(gltf.skins[0].joints.length, SKELETON.length);
  assert.equal(gltf.accessors[gltf.skins[0].inverseBindMatrices].type, 'MAT4');

  const base64 = gltf.buffers[0].uri.split(',')[1];
  const bytes = Buffer.from(base64, 'base64');
  assert.equal(bytes.length, gltf.buffers[0].byteLength, 'base64 payload does not match byteLength');
  for (const view of gltf.bufferViews) {
    assert.ok(view.byteOffset + view.byteLength <= bytes.length);
  }
});

test('export: skin attributes, morph targets and rest pose are complete', () => {
  const gltf = exportAvatarX({ version: 1 });
  const primitive = gltf.meshes[0].primitives[0];
  for (const attribute of ['POSITION', 'NORMAL', 'JOINTS_0', 'WEIGHTS_0']) {
    assert.ok(attribute in primitive.attributes, `${attribute} missing`);
  }
  const jointsAccessor = gltf.accessors[primitive.attributes.JOINTS_0];
  assert.equal(jointsAccessor.componentType, 5121);
  assert.equal(jointsAccessor.type, 'VEC4');
  assert.equal(primitive.targets.length, gltf.meshes[0].extras.targetNames.length);
  assert.equal(gltf.meshes[0].weights.length, primitive.targets.length);
  for (const name of gltf.meshes[0].extras.targetNames) {
    assert.ok(ARKIT_BLENDSHAPES.includes(name));
  }
  const rest = skeletonRestPose();
  assert.equal(rest.length, 19);
  assert.equal(rest[0].name, 'hips');
  // Feet end below the hips in the rest pose - a sanity check on the hierarchy.
  assert.ok(rest.find((j) => j.name === 'foot_l').world[1] < rest[0].world[1]);
});

test('export: colour conversion is sRGB-correct', () => {
  const white = hexToLinear('#ffffff');
  const black = hexToLinear('#000000');
  assert.deepEqual(white, [1, 1, 1, 1]);
  assert.deepEqual(black, [0, 0, 0, 1]);
  const mid = hexToLinear('#808080');
  assert.ok(mid[0] > 0.2 && mid[0] < 0.24, `expected ~0.216 linear, got ${mid[0]}`);
  assert.deepEqual(hexToLinear('#fff'), hexToLinear('#ffffff'), 'short hex must expand');
});
