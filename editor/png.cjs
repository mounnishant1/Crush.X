/* CrushX PNG codec — real PNG encoding and decoding on top of zlib.
 * Used by the image export path: frames render to RGBA, encodePNG writes a
 * standards-compliant PNG, decodePNG reads it back for verification
 * (dimensions, bit depth, pixel sampling). Node zlib only — the browser
 * export path uses canvas.toBlob and verifies via createImageBitmap.
 */
'use strict';
const zlib = require('node:zlib');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })());
  c = -1;
  for (let i = 0; i < buf.length; i += 1) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/* RGBA (Uint8Array, length = w*h*4) -> PNG Buffer. Filter: per-scanline
 * Paeth-free "up" filter is fine for correctness; we use filter 0 (none)
 * for simplicity and deterministic output. */
function encodePNG(rgba, width, height) {
  if (!(width > 0 && height > 0) || width > 16384 || height > 16384) throw new Error('bad dimensions');
  if (!rgba || rgba.length !== width * height * 4) throw new Error('RGBA buffer size mismatch');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type RGBA
  ihdr[10] = 0;  // compression
  ihdr[11] = 0;  // filter
  ihdr[12] = 0;  // interlace
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/* PNG Buffer -> {width, height, rgba, bitDepth, colorType}. Verifies the
 * signature, walks chunks, inflates IDAT and reverses filters (0..4). */
function decodePNG(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE))
    throw new Error('not a PNG file');
  let offset = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idatParts = [];
  let sawEnd = false;
  while (offset + 8 <= buffer.length) {
    const len = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + len);
    const crc = buffer.readUInt32BE(offset + 8 + len);
    if (crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])) !== crc)
      throw new Error(`CRC mismatch in ${type} chunk`);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (bitDepth !== 8 || colorType !== 6) throw new Error('unsupported PNG format (need 8-bit RGBA)');
      if (data[12] !== 0) throw new Error('interlaced PNG unsupported');
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      sawEnd = true;
      break;
    }
    offset += 12 + len;
  }
  if (!width || !sawEnd || !idatParts.length) throw new Error('incomplete PNG');
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const stride = width * 4;
  if (raw.length !== (stride + 1) * height) throw new Error('PNG data length mismatch');
  const rgba = new Uint8Array(stride * height);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const cur = raw[rowStart + x];
      const a = x >= 4 ? rgba[outStart + x - 4] : 0;
      const b = y > 0 ? rgba[outStart - stride + x] : 0;
      const c = (x >= 4 && y > 0) ? rgba[outStart - stride + x - 4] : 0;
      let val;
      switch (filter) {
        case 0: val = cur; break;
        case 1: val = cur + a; break;
        case 2: val = cur + b; break;
        case 3: val = cur + ((a + b) >> 1); break;
        case 4: val = cur + paeth(a, b, c); break;
        default: throw new Error(`unknown PNG filter ${filter}`);
      }
      rgba[outStart + x] = val & 0xff;
    }
  }
  return { width, height, rgba, bitDepth, colorType };
}

module.exports = Object.freeze({ encodePNG, decodePNG, crc32 });
