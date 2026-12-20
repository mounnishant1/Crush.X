const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { encodePNG, decodePNG, crc32 } = require('../editor/png.cjs');
const X = require('../editor/export-exec.cjs');
const C = require('../editor/adjustments.cjs');

test('PNG encode/decode round-trips pixels exactly', () => {
  const w = 17, h = 9; // odd sizes to stress stride handling
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    rgba[i * 4] = i % 256;
    rgba[i * 4 + 1] = (i * 7) % 256;
    rgba[i * 4 + 2] = (i * 13) % 256;
    rgba[i * 4 + 3] = 255;
  }
  const png = encodePNG(rgba, w, h);
  assert.ok(png.length > 8);
  assert.equal(png[0], 0x89);
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  const decoded = decodePNG(png);
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.equal(decoded.bitDepth, 8);
  assert.equal(decoded.colorType, 6);
  assert.deepEqual(Buffer.from(decoded.rgba), Buffer.from(rgba), 'pixels identical after round-trip');
});

test('PNG codec rejects corrupt input honestly', () => {
  assert.throws(() => decodePNG(Buffer.from('not a png at all')), /not a PNG/);
  const good = encodePNG(new Uint8Array(4).fill(128), 1, 1);
  const corrupt = Buffer.from(good);
  corrupt[corrupt.length - 5] ^= 0xff; // flip a byte inside IEND CRC
  assert.throws(() => decodePNG(corrupt), /CRC mismatch/);
  assert.throws(() => encodePNG(new Uint8Array(3), 1, 1), /size mismatch/);
  assert.throws(() => encodePNG(new Uint8Array(4), 0, 1), /bad dimensions/);
});

test('crc32 matches known vector', () => {
  // CRC32("123456789") = 0xCBF43926
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('exportImagePNG renders through the color engine and verifies by decoding', async () => {
  const params = C.presetParams('vivid');
  const result = await X.exportImagePNG({
    width: 32,
    height: 48,
    renderFrame: async ({ width, height }) => {
      const buf = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const px = C.renderPixel(params, { x, y, width, height, seed: 5 }, [0.9, 0.3, 0.1]);
          const i = (y * width + x) * 4;
          buf[i] = Math.round(px[0] * 255);
          buf[i + 1] = Math.round(px[1] * 255);
          buf[i + 2] = Math.round(px[2] * 255);
          buf[i + 3] = 255;
        }
      }
      return buf;
    }
  });
  assert.equal(result.verified, true);
  assert.equal(result.codec, 'png');
  assert.equal(result.verification.width, 32);
  assert.equal(result.verification.height, 48);
  // decode independently and confirm warm content (R > B)
  const decoded = decodePNG(Buffer.from(result.output));
  const i = (24 * 32 + 16) * 4;
  assert.ok(decoded.rgba[i] > decoded.rgba[i + 2], 'warm pixel preserved');
  assert.equal(decoded.rgba[i + 3], 255);
});

test('exportImagePNG fails when the renderer produces a black frame', async () => {
  await assert.rejects(
    () => X.exportImagePNG({ width: 8, height: 8, renderFrame: async () => new Uint8Array(8 * 8 * 4) }),
    /black|nothing/
  );
});

test('exportImagePNG surfaces renderer failures as typed errors', async () => {
  await assert.rejects(
    () => X.exportImagePNG({ width: 8, height: 8, renderFrame: async () => { throw new Error('gpu lost'); } }),
    /gpu lost/
  );
  await assert.rejects(
    () => X.exportImagePNG({ width: 8, height: 8, renderFrame: async () => new Uint8Array(10) }),
    /bad RGBA/
  );
});

test('pipeline writes a real verified sample into docs/samples', async () => {
  const outDir = path.join(__dirname, '..', 'docs', 'samples');
  fs.mkdirSync(outDir, { recursive: true });
  const params = C.presetParams('film');
  const result = await X.exportImagePNG({
    width: 96,
    height: 96,
    renderFrame: async ({ width, height }) => {
      const buf = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const u = x / width, v = y / height;
          const px = C.renderPixel(params, { x, y, width, height, seed: 11 }, [u, v, 0.55]);
          const i = (y * width + x) * 4;
          buf[i] = Math.round(px[0] * 255);
          buf[i + 1] = Math.round(px[1] * 255);
          buf[i + 2] = Math.round(px[2] * 255);
          buf[i + 3] = 255;
        }
      }
      return buf;
    }
  });
  const file = path.join(outDir, 'editor-x-sample-export.png');
  fs.writeFileSync(file, Buffer.from(result.output));
  const stat = fs.statSync(file);
  assert.ok(stat.size > 100, 'sample file written');
  // verify the file on disk decodes
  const decoded = decodePNG(fs.readFileSync(file));
  assert.equal(decoded.width, 96);
  assert.equal(decoded.height, 96);
  const { createHash } = require('node:crypto');
  const sha = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.writeFileSync(path.join(outDir, 'editor-x-sample-export.png.sha256'),
    `${sha}  editor-x-sample-export.png\n`);
  assert.equal(sha.length, 64);
});
