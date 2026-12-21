const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../editor/stickers.cjs');

test('registry covers static/animated/interactive kinds with categories', () => {
  assert.ok(S.REGISTRY.length >= 16);
  const kinds = new Set(S.REGISTRY.map(s => s.kind));
  assert.ok(kinds.has('static') || kinds.has('animated'));
  assert.ok(kinds.has('interactive'));
  for (const s of S.REGISTRY) assert.ok(S.CATEGORIES.includes(s.category), s.id);
});

test('search filters by query/category/kind deterministically', () => {
  const all = S.searchStickers({});
  const again = S.searchStickers({});
  assert.deepEqual(all, again);
  assert.ok(S.searchStickers({ query: 'heart' }).some(s => s.id === 'st-heart'));
  assert.ok(S.searchStickers({ category: 'food' }).every(s => s.category === 'food'));
  assert.ok(S.searchStickers({ kind: 'interactive' }).every(s => s.kind === 'interactive'));
  assert.ok(S.searchStickers({ limit: 3 }).length <= 3);
});

test('prefs store keeps favorites and recents with eviction', () => {
  const mem = new Map();
  const store = { get: k => (mem.has(k) ? mem.get(k) : null), set: (k, v) => mem.set(k, v) };
  const prefs = S.createStickerPrefs(store);
  prefs.toggleFavorite('st-heart');
  prefs.toggleFavorite('st-fire');
  assert.deepEqual(prefs.favorites(), ['st-heart', 'st-fire']);
  prefs.toggleFavorite('st-heart');
  assert.deepEqual(prefs.favorites(), ['st-fire']);
  for (let i = 0; i < 30; i += 1) prefs.pushRecent(`r${i}`);
  assert.equal(prefs.recents().length, 24);
  assert.equal(prefs.recents()[0], 'r29');
  assert.throws(() => S.createStickerPrefs(null));
});

test('validation rejects malformed stickers', () => {
  assert.throws(() => S.validateSticker({ kind: 'nope' }), /kind/);
  assert.throws(() => S.validateSticker({ kind: 'static' }), /assetId, uri or emoji/);
  assert.throws(() => S.validateSticker({ kind: 'static', emoji: '😀', category: 'bad' }), /category/);
  assert.throws(() => S.validateSticker({ kind: 'static', emoji: '😀', timing: { startFrame: -1, durationFrames: 5 } }), /startFrame/);
  assert.throws(() => S.validateSticker({ kind: 'interactive', assetId: 'x', interactive: { type: 'weather' } }), /interactive type|known type/);
  const ok = S.validateSticker({ kind: 'interactive', assetId: 'x', interactive: { type: 'poll' } });
  assert.equal(ok.kind, 'interactive');
});

test('stickerAt resolves visibility window and entrance animations', () => {
  const sticker = S.validateSticker({
    kind: 'static', emoji: '🔥', timing: { startFrame: 10, durationFrames: 20 }, animation: 'fade'
  });
  assert.equal(S.stickerAt(sticker, 5), null);
  assert.ok(S.stickerAt(sticker, 15));
  assert.equal(S.stickerAt(sticker, 30), null);
  const early = S.stickerAt(sticker, 11);
  const later = S.stickerAt(sticker, 20);
  assert.ok(early.opacity < later.opacity, 'fade-in grows');
  assert.ok(later.opacity <= 1);
});

test('keyframes interpolate transform values', () => {
  const sticker = S.validateSticker({
    kind: 'static', emoji: '✨',
    timing: { startFrame: 0, durationFrames: 60 },
    keyframes: [
      { frame: 0, property: 'x', value: 0 },
      { frame: 40, property: 'x', value: 100 }
    ]
  });
  const mid = S.stickerAt(sticker, 20);
  assert.ok(Math.abs(mid.transform.x - 50) < 1, `mid=${mid.transform.x}`);
  assert.equal(S.stickerAt(sticker, 60), null);
});

test('motion track samples position across frames', () => {
  const sticker = S.validateSticker({
    kind: 'static', emoji: '🚀',
    timing: { startFrame: 0, durationFrames: 50 },
    motionTrack: {
      mode: 'position',
      points: [
        { frame: 0, x: 0, y: 0 },
        { frame: 40, x: 200, y: 100 }
      ]
    }
  });
  const p = S.stickerAt(sticker, 20);
  assert.ok(Math.abs(p.transform.x - 100) < 1);
  assert.ok(Math.abs(p.transform.y - 50) < 1);
});

test('interactive sidecar is separate from pixels', () => {
  const stickers = [
    S.validateSticker({ kind: 'static', emoji: '❤️', timing: { startFrame: 0, durationFrames: 10 } }),
    S.validateSticker({ kind: 'interactive', assetId: 'st-poll', interactive: { type: 'poll', payload: { question: 'Q?' } }, timing: { startFrame: 0, durationFrames: 10 } })
  ];
  const sidecar = S.interactiveSidecar(stickers);
  assert.equal(sidecar.length, 1);
  assert.equal(sidecar[0].type, 'poll');
  assert.equal(sidecar[0].payload.question, 'Q?');
  const resolved = S.resolveStickers(stickers, 5);
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0].zIndex <= resolved[1].zIndex, true, 'sorted by z');
});
