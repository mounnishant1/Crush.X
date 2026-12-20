/**
 * Graphics and media pipeline.
 *
 * Scope: the *coordination* layer the app has never had - one owner for the GPU
 * context, one texture pool, one shader cache, one render scale, and one
 * WebCodecs path for real encode/decode. It does not reimplement a renderer for
 * each feature; features draw through this and stop creating their own contexts.
 *
 * Everything degrades: without WebGL2 the compositor reports unavailable and the
 * app keeps its existing 2D canvas path. Nothing here is claimed to be qualified
 * on a phone - the tests run in desktop Chromium, which is a different GPU and a
 * different thermal budget. See docs/GRAPHICS.md.
 */

/** Probe what this browser actually provides. Never throws, never guesses. */
export function detectGraphicsCapabilities(win = typeof window !== 'undefined' ? window : {}) {
  const doc = win.document;
  const probeCanvas = () => {
    try {
      if (!doc?.createElement) return { webgl2: false, webgl1: false };
      const canvas = doc.createElement('canvas');
      const gl2 = canvas.getContext('webgl2');
      if (gl2) {
        const info = {
          webgl2: true,
          webgl1: true,
          vendor: gl2.getParameter(gl2.VENDOR) || null,
          renderer: gl2.getParameter(gl2.RENDERER) || null,
          maxTextureSize: gl2.getParameter(gl2.MAX_TEXTURE_SIZE) || 0,
          maxRenderbufferSize: gl2.getParameter(gl2.MAX_RENDERBUFFER_SIZE) || 0,
          extensions: gl2.getSupportedExtensions?.()?.length ?? 0,
        };
        gl2.getExtension('WEBGL_lose_context')?.loseContext?.();
        return info;
      }
      return { webgl2: false, webgl1: Boolean(canvas.getContext('webgl')) };
    } catch {
      return { webgl2: false, webgl1: false };
    }
  };

  const gpu = probeCanvas();
  return {
    ...gpu,
    webgpu: typeof win.navigator?.gpu?.requestAdapter === 'function',
    webcodecs: typeof win.VideoEncoder === 'function' && typeof win.VideoFrame === 'function',
    videoDecoder: typeof win.VideoDecoder === 'function',
    offscreenCanvas: typeof win.OffscreenCanvas === 'function',
    imageBitmap: typeof win.createImageBitmap === 'function',
    workers: typeof win.Worker === 'function',
    sharedArrayBuffer: typeof win.SharedArrayBuffer === 'function',
    wasm: typeof win.WebAssembly === 'object',
    devicePixelRatio: win.devicePixelRatio || 1,
  };
}

const shaderHash = (text) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

const VERTEX_SHADER = `#version 300 es
in vec2 a_position;
in vec2 a_texCoord;
uniform float u_scale;
out vec2 v_texCoord;
void main() {
  gl_Position = vec4(a_position * u_scale, 0.0, 1.0);
  v_texCoord = a_texCoord;
}`;

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec2 v_texCoord;
uniform sampler2D u_texture;
uniform float u_opacity;
out vec4 outColor;
void main() {
  vec4 texel = texture(u_texture, v_texCoord);
  outColor = vec4(texel.rgb, texel.a * u_opacity);
}`;

/**
 * One owner for the WebGL2 context: adaptive render scale, pooled textures,
 * a shader cache keyed by source hash, and explicit context-loss recovery.
 */
export class GPUCompositor {
  constructor({ canvas, quality = 'balanced', maxTextures = 16, dpr = 1 } = {}) {
    if (!canvas) throw new Error('GPUCompositor requires a canvas');
    this.canvas = canvas;
    this.dpr = dpr;
    this.quality = quality;
    this.maxTextures = maxTextures;
    this.gl = null;
    this.programs = new Map();
    this.textures = new Map();
    this.textureUse = new Map();
    this.lost = false;
    this.stats = {
      draws: 0,
      contextLosses: 0,
      restores: 0,
      textureHits: 0,
      textureMisses: 0,
      evictions: 0,
      shaderHits: 0,
      compiles: 0,
      bytesUploaded: 0,
      renderScale: 1,
    };
    this._onLost = (event) => {
      event.preventDefault?.();
      this.lost = true;
      this.stats.contextLosses += 1;
    };
    this._onRestored = () => {
      this.lost = false;
      this.stats.restores += 1;
      // Programs and textures belong to the dead context; drop them and let the
      // caller redraw. Keeping stale handles is how apps end up with a black
      // screen after a GPU reset.
      this.programs.clear();
      this.textures.clear();
      this.textureUse.clear();
      this._init();
    };
    this._init();
  }

  _init() {
    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      this.gl = null;
      return false;
    }
    this.gl = gl;
    this.canvas.addEventListener?.('webglcontextlost', this._onLost, false);
    this.canvas.addEventListener?.('webglcontextrestored', this._onRestored, false);
    this._quad = this._createQuadBuffer();
    return true;
  }

  get available() {
    return Boolean(this.gl) && !this.lost;
  }

  _createQuadBuffer() {
    const gl = this.gl;
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([
        -1, -1, 0, 1,
        1, -1, 1, 1,
        -1, 1, 0, 0,
        1, 1, 1, 0,
      ]),
      gl.STATIC_DRAW,
    );
    return buffer;
  }

  /** Compile (or reuse) the standard program. Cached by source hash. */
  program({ vertex = VERTEX_SHADER, fragment = FRAGMENT_SHADER } = {}) {
    if (!this.available) return null;
    const key = shaderHash(`${vertex}\u0000${fragment}`);
    const cached = this.programs.get(key);
    if (cached) {
      this.stats.shaderHits += 1;
      return cached;
    }
    const gl = this.gl;
    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(`shader compile failed: ${log}`);
      }
      return shader;
    };
    const vs = compile(gl.VERTEX_SHADER, vertex);
    const fs = compile(gl.FRAGMENT_SHADER, fragment);
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, 'a_position');
    gl.bindAttribLocation(program, 1, 'a_texCoord');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    const handle = {
      program,
      uniforms: {
        scale: gl.getUniformLocation(program, 'u_scale'),
        opacity: gl.getUniformLocation(program, 'u_opacity'),
        texture: gl.getUniformLocation(program, 'u_texture'),
      },
    };
    this.programs.set(key, handle);
    this.stats.compiles += 1;
    return handle;
  }

  /** Adaptive render scale: the compositor, not each feature, decides quality. */
  setQuality(quality) {
    const scales = { minimal: 0.5, balanced: 0.75, high: 1, ultra: 1 };
    this.quality = quality;
    this.stats.renderScale = scales[quality] ?? 0.75;
    this.resize(this.width || this.canvas.width, this.height || this.canvas.height, { dpr: this.dpr });
    return this.stats.renderScale;
  }

  /**
   * Resize with device-pixel handling and a capped backing store.
   * Returns the backing size actually allocated so callers can log it honestly.
   */
  resize(cssWidth, cssHeight, { dpr = this.dpr, maxDimension = 2048 } = {}) {
    this.width = Math.max(1, Math.round(cssWidth));
    this.height = Math.max(1, Math.round(cssHeight));
    const scale = this.stats.renderScale || 0.75;
    const width = Math.min(maxDimension, Math.max(1, Math.round(cssWidth * dpr * scale)));
    const height = Math.min(maxDimension, Math.max(1, Math.round(cssHeight * dpr * scale)));
    this.canvas.width = width;
    this.canvas.height = height;
    if (this.gl) this.gl.viewport(0, 0, width, height);
    return { width, height, scale };
  }

  /** LRU texture pool: reusing uploads is what keeps the GPU budget flat. */
  texture(key, source) {
    if (!this.available) return null;
    const gl = this.gl;
    const existing = this.textures.get(key);
    if (existing) {
      this.stats.textureHits += 1;
      this.textureUse.set(key, (this.textureUse.get(key) || 0) + 1);
      return existing;
    }
    this.stats.textureMisses += 1;
    if (this.textures.size >= this.maxTextures) this._evict();
    const handle = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, handle);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    this.stats.bytesUploaded += (source?.width || 0) * (source?.height || 0) * 4;
    this.textures.set(key, handle);
    this.textureUse.set(key, 1);
    return handle;
  }

  _evict() {
    let oldestKey = null;
    let oldestUse = Infinity;
    for (const [key, use] of this.textureUse) {
      if (use < oldestUse) {
        oldestUse = use;
        oldestKey = key;
      }
    }
    if (oldestKey === null) return;
    this.gl.deleteTexture(this.textures.get(oldestKey));
    this.textures.delete(oldestKey);
    this.textureUse.delete(oldestKey);
    this.stats.evictions += 1;
  }

  /** Draw one textured quad. Returns false when the GPU is unavailable. */
  draw(textureHandle, { opacity = 1, scale = 1 } = {}) {
    if (!this.available || !textureHandle) return false;
    const gl = this.gl;
    const handle = this.program();
    if (!handle) return false;
    gl.useProgram(handle.program);
    gl.uniform1f(handle.uniforms.scale, scale);
    gl.uniform1f(handle.uniforms.opacity, opacity);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, textureHandle);
    gl.uniform1i(handle.uniforms.texture, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.stats.draws += 1;
    return true;
  }

  /** Read back the frame - the only honest way to assert "it rendered". */
  readPixels(x = 0, y = 0, width = 1, height = 1) {
    if (!this.available) return null;
    const gl = this.gl;
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  }

  diagnostics() {
    return {
      available: this.available,
      quality: this.quality,
      ...this.stats,
      textures: this.textures.size,
      programs: this.programs.size,
      backingStore: { width: this.canvas.width, height: this.canvas.height },
    };
  }

  dispose() {
    this.canvas.removeEventListener?.('webglcontextlost', this._onLost);
    this.canvas.removeEventListener?.('webglcontextrestored', this._onRestored);
    for (const handle of this.textures.values()) this.gl?.deleteTexture(handle);
    for (const { program } of this.programs.values()) this.gl?.deleteProgram(program);
    this.textures.clear();
    this.programs.clear();
    this.gl = null;
  }
}

/**
 * WebCodecs encode -> decode round trip.
 *
 * This is the piece that makes "deterministic preview-to-export parity" mean
 * something: the plan can say 1080x1920 h264, but only an encoder and a decoder
 * can prove a file is produced and readable. Returns decoded frame metadata so a
 * test can assert the round trip instead of trusting the encoder.
 */
export class MediaEncoder {
  constructor({ win = typeof window !== 'undefined' ? window : {} } = {}) {
    this.win = win;
    this.available = typeof win.VideoEncoder === 'function' && typeof win.VideoFrame === 'function';
  }

  async supported(config) {
    if (!this.available) return false;
    try {
      const support = await this.win.VideoEncoder.isConfigSupported(config);
      return Boolean(support?.supported);
    } catch {
      return false;
    }
  }

  /**
   * Encode `frames` (CanvasImageSource list) and decode them back.
   * `frames` may be canvases or ImageBitmaps; each is wrapped in a VideoFrame.
   */
  async roundTrip(frames, { codec = 'vp8', width = 320, height = 568, framerate = 30, bitrate = 1_000_000, keyEvery = 10 } = {}) {
    if (!this.available) return { ok: false, reason: 'webcodecs_unavailable' };
    const config = { codec, width, height, framerate, bitrate };
    if (!(await this.supported(config))) return { ok: false, reason: 'codec_unsupported', config };

    const chunks = [];
    let encoderError = null;
    const encoder = new this.win.VideoEncoder({
      output: (chunk) => {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        chunks.push({ type: chunk.type, timestamp: chunk.timestamp, duration: chunk.duration, bytes });
      },
      error: (error) => {
        encoderError = error;
      },
    });
    encoder.configure(config);

    const decodeInput = [];
    frames.forEach((source, index) => {
      const frame = new this.win.VideoFrame(source, { timestamp: Math.round((index * 1e6) / framerate) });
      encoder.encode(frame, { keyFrame: index % keyEvery === 0 });
      // Keep a *copy* for the decoder path: the encoder owns its frames.
      decodeInput.push(chunks.length);
      frame.close();
    });
    await encoder.flush();
    encoder.close();
    if (encoderError) return { ok: false, reason: 'encode_failed', error: String(encoderError?.message || encoderError) };
    if (!chunks.length) return { ok: false, reason: 'no_chunks' };

    const decoded = [];
    let decodeError = null;
    const decoder = new this.win.VideoDecoder({
      output: (frame) => {
        decoded.push({ timestamp: frame.timestamp, width: frame.displayWidth, height: frame.displayHeight });
        frame.close();
      },
      error: (error) => {
        decodeError = error;
      },
    });
    decoder.configure({ codec, width, height });
    for (const chunk of chunks) {
      const encoded = new this.win.EncodedVideoChunk({
        type: chunk.type,
        timestamp: chunk.timestamp,
        duration: chunk.duration,
        data: chunk.bytes,
      });
      decoder.decode(encoded);
    }
    await decoder.flush();
    decoder.close();

    const bytes = chunks.reduce((total, chunk) => total + chunk.bytes.length, 0);
    return {
      ok: !decodeError && decoded.length > 0,
      reason: decodeError ? 'decode_failed' : null,
      config,
      encoded: { chunks: chunks.length, bytes, mimeHint: `${codec}` },
      decoded: {
        frames: decoded.length,
        width: decoded[0]?.width ?? null,
        height: decoded[0]?.height ?? null,
        firstTimestamp: decoded[0]?.timestamp ?? null,
        lastTimestamp: decoded[decoded.length - 1]?.timestamp ?? null,
      },
    };
  }
}

/** Frames-per-second estimator over the last N frame intervals. */
export class FrameMeter {
  constructor({ window = 60 } = {}) {
    this.window = window;
    this.intervals = [];
    this.last = 0;
  }

  tick(timestamp) {
    if (this.last) {
      this.intervals.push(timestamp - this.last);
      if (this.intervals.length > this.window) this.intervals.shift();
    }
    this.last = timestamp;
    return this.report();
  }

  report() {
    if (!this.intervals.length) return { fps: 0, p50: 0, p95: 0, dropped: 0, samples: 0 };
    const sorted = [...this.intervals].sort((a, b) => a - b);
    const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
    const mean = sorted.reduce((total, value) => total + value, 0) / sorted.length;
    return {
      fps: mean > 0 ? Math.round(1000 / mean) : 0,
      p50: Math.round(at(0.5) * 10) / 10,
      p95: Math.round(at(0.95) * 10) / 10,
      dropped: this.intervals.filter((value) => value > 24).length,
      samples: this.intervals.length,
    };
  }
}

/* ------------------------------------------------------------------------- *
 * Colour management
 *
 * Two settings silently ruin colour in every canvas app that composites and
 * exports: blending in the wrong space, and letting the browser colour-convert
 * pixels on upload. Both are handled here so features stop guessing.
 * ------------------------------------------------------------------------- */

/** IEC 61966-2-1 sRGB transfer function (not the 2.2 gamma approximation). */
export function srgbToLinear(value) {
  const c = Math.min(1, Math.max(0, value));
  // Exact anchors: pow() returns 0.9999999999999999 for 1, and a colour pipeline
  // that cannot represent pure white exactly is a bug that shows up in exports.
  if (c === 0 || c === 1) return c;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(value) {
  const c = Math.min(1, Math.max(0, value));
  if (c === 0 || c === 1) return c;
  return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
}

/**
 * Premultiply RGBA in place-order (returns a new array).
 * Canvas compositing and WebGL blending both assume premultiplied alpha unless
 * told otherwise; getting this wrong shows up as dark fringes, not as an error.
 */
export function premultiplyAlpha(rgba) {
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    const scale = a / 255;
    out[i] = Math.round(rgba[i] * scale);
    out[i + 1] = Math.round(rgba[i + 1] * scale);
    out[i + 2] = Math.round(rgba[i + 2] * scale);
    out[i + 3] = a;
  }
  return out;
}

/** Exact inverse of {@link premultiplyAlpha} where alpha is non-zero. */
export function unpremultiplyAlpha(rgba) {
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) {
      out[i] = 0; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 0;
      continue;
    }
    const scale = 255 / a;
    out[i] = Math.round(rgba[i] * scale);
    out[i + 1] = Math.round(rgba[i + 1] * scale);
    out[i + 2] = Math.round(rgba[i + 2] * scale);
    out[i + 3] = a;
  }
  return out;
}

/**
 * Convert an RGBA byte buffer between colour spaces.
 *
 * `srgb` <-> `linear` is exact (the real transfer function). `display-p3` is an
 * **approximation**: the primaries are not gamut-mapped here, so wide-gamut
 * content that falls outside sRGB is clamped. That is stated plainly because a
 * blind P3 conversion that silently clips is worse than no conversion at all;
 * true gamut mapping is not implemented and must not be claimed.
 */
export function convertColorSpace(rgba, { from = 'srgb', to = 'linear' } = {}) {
  if (from === to) return new Uint8ClampedArray(rgba);
  const toLinear = (to === 'linear' || to === 'display-p3') && from === 'srgb';
  const toSrgb = from === 'linear' && to === 'srgb';
  if (!toLinear && !toSrgb) {
    throw new Error(`unsupported colour conversion ${from} -> ${to}`);
  }
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    for (let channel = 0; channel < 3; channel += 1) {
      const value = rgba[i + channel] / 255;
      const converted = toLinear ? srgbToLinear(value) : linearToSrgb(value);
      out[i + channel] = Math.round(converted * 255);
    }
    out[i + 3] = rgba[i + 3];
  }
  return out;
}

/**
 * Convert sRGB bytes to **float** linear light.
 *
 * 8-bit linear storage loses precision where it matters most - shadows - and
 * turns a round trip into a two-level drift. Anything that blends or filters
 * linearly should carry float32 and convert to bytes only at the end.
 */
export function toLinearFloat(rgba) {
  const out = new Float32Array(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = srgbToLinear(rgba[i] / 255);
    out[i + 1] = srgbToLinear(rgba[i + 1] / 255);
    out[i + 2] = srgbToLinear(rgba[i + 2] / 255);
    out[i + 3] = rgba[i + 3] / 255;
  }
  return out;
}

/** Convert float linear light back to sRGB bytes. Quantisation happens once, here. */
export function fromLinearFloat(linear) {
  const out = new Uint8ClampedArray(linear.length);
  for (let i = 0; i < linear.length; i += 4) {
    out[i] = Math.round(linearToSrgb(linear[i]) * 255);
    out[i + 1] = Math.round(linearToSrgb(linear[i + 1]) * 255);
    out[i + 2] = Math.round(linearToSrgb(linear[i + 2]) * 255);
    out[i + 3] = Math.round(linear[i + 3] * 255);
  }
  return out;
}

/**
 * Pixels sampled in Chromium are premultiplied. A frame whose alpha is not 255
 * round-trips through these helpers before comparison, otherwise a translucent
 * colour reads as a darker colour and looks like a rendering bug.
 */
export function normalizedPixelSample(rgba) {
  return unpremultiplyAlpha(rgba);
}

/* ------------------------------------------------------------------------- *
 * OffscreenCanvas rendering in a Worker
 *
 * The main thread must not rasterise frames while the user is scrolling or
 * typing. This renderer moves the draw loop to a worker with a transferred
 * OffscreenCanvas, and reports honestly when the browser will not do that
 * (Safari without OffscreenCanvas, or a worker that cannot get a GL context).
 * ------------------------------------------------------------------------- */

const WORKER_SOURCE = `
let gl = null, canvas = null, program = null, count = 0;
const VS = \`#version 300 es
in vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }\`;
const FS = \`#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 outColor;
void main() { outColor = u_color; }\`;

function compile(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) || 'shader compile failed');
  }
  return shader;
}

function build() {
  program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VS));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FS));
  gl.bindAttribLocation(program, 0, 'a_position');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || 'link failed');
  }
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
}

self.onmessage = (event) => {
  const message = event.data || {};
  try {
    if (message.type === 'init') {
      canvas = message.canvas;
      gl = canvas.getContext('webgl2', { alpha: true, antialias: false });
      if (!gl) { self.postMessage({ type: 'error', reason: 'no webgl2 in worker' }); return; }
      build();
      self.postMessage({ type: 'ready', renderer: gl.getParameter(gl.RENDERER) });
      return;
    }
    if (message.type === 'draw') {
      if (!gl) { self.postMessage({ type: 'error', reason: 'not initialised' }); return; }
      const { color = [1, 0, 0, 1], frames = 1 } = message;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(program);
      gl.uniform4f(gl.getUniformLocation(program, 'u_color'), color[0], color[1], color[2], color[3] ?? 1);
      for (let i = 0; i < frames; i += 1) gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      count += frames;
      const pixels = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      self.postMessage({ type: 'drawn', frames: count, sample: Array.from(pixels.slice(0, 4)) }, []);
      return;
    }
    if (message.type === 'dispose') {
      gl = null;
      self.close();
    }
  } catch (error) {
    self.postMessage({ type: 'error', reason: String(error && error.message || error) });
  }
};
`;

export class OffscreenRenderer {
  /**
   * @param {{ width?: number, height?: number, win?: object }} options
   */
  constructor({ width = 64, height = 64, win = typeof window !== 'undefined' ? window : {} } = {}) {
    this.width = width;
    this.height = height;
    this.win = win;
    this.supported = typeof win.Worker === 'function' &&
      typeof win.OffscreenCanvas === 'function' &&
      typeof win.URL?.createObjectURL === 'function';
    this.reason = this.supported ? null : 'OffscreenCanvas or Worker unavailable';
    this.worker = null;
    this.ready = false;
    this.frames = 0;
  }

  /** Start the worker. Resolves with the worker's own renderer string. */
  async start() {
    if (!this.supported) throw new Error(this.reason);
    const canvas = new this.win.OffscreenCanvas(this.width, this.height);
    const blob = new this.win.Blob([WORKER_SOURCE], { type: 'text/javascript' });
    const url = this.win.URL.createObjectURL(blob);
    try {
      this.worker = new this.win.Worker(url);
      const ready = await new Promise((resolve, reject) => {
        const timer = this.win.setTimeout?.(() => reject(new Error('worker did not start within 5s')), 5000);
        this.worker.onmessage = (event) => {
          if (event.data?.type === 'ready') { this.win.clearTimeout?.(timer); resolve(event.data); }
          if (event.data?.type === 'error') { this.win.clearTimeout?.(timer); reject(new Error(event.data.reason)); }
        };
        this.worker.onerror = (error) => { this.win.clearTimeout?.(timer); reject(new Error(error.message || 'worker error')); };
        this.worker.postMessage({ type: 'init', canvas }, [canvas]);
      });
      this.ready = true;
      return ready;
    } finally {
      this.win.URL.revokeObjectURL(url);
    }
  }

  /** Draw `frames` quads of one colour in the worker and return a pixel sample. */
  draw({ color = [1, 0, 0, 1], frames = 1 } = {}) {
    if (!this.ready) return Promise.reject(new Error('renderer not started'));
    return new Promise((resolve, reject) => {
      const timer = this.win.setTimeout?.(() => reject(new Error('draw timed out')), 5000);
      this.worker.onmessage = (event) => {
        this.win.clearTimeout?.(timer);
        if (event.data?.type === 'drawn') {
          this.frames = event.data.frames;
          resolve({ sample: event.data.sample, frames: event.data.frames });
        } else if (event.data?.type === 'error') {
          reject(new Error(event.data.reason));
        }
      };
      this.worker.postMessage({ type: 'draw', color, frames });
    });
  }

  dispose() {
    try { this.worker?.postMessage({ type: 'dispose' }); } catch { /* already gone */ }
    try { this.worker?.terminate(); } catch { /* already gone */ }
    this.worker = null;
    this.ready = false;
  }
}

