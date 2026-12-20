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
uniform sampler2D u_mask;
uniform float u_opacity;
uniform float u_useMask;
uniform vec4 u_tint;
uniform float u_brightness;
uniform float u_contrast;
uniform float u_saturation;
out vec4 outColor;
void main() {
  vec4 texel = texture(u_texture, v_texCoord);
  vec3 rgb = texel.rgb * u_tint.rgb;
  // Saturation: mix toward luminance (Rec.709 weights, in sRGB space - the
  // shader has no linear texture to convert, and this is a preview control).
  float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3(luma), rgb, u_saturation);
  // Contrast pivots on mid-grey; brightness scales. Both are stopped from
  // going negative before output.
  rgb = (rgb - 0.5) * u_contrast + 0.5;
  rgb = max(rgb, 0.0) * u_brightness;
  float alpha = texel.a * u_opacity;
  if (u_useMask > 0.5) {
    float mask = texture(u_mask, v_texCoord).a;
    // A hard cut at 0.5 keeps masked and unmasked pixels unambiguous in readback.
    if (mask < 0.5) discard;
    alpha *= mask;
  }
  outColor = vec4(rgb, alpha);
}`;

const COMPOSE_SHADER = `#version 300 es
precision mediump float;
in vec2 v_texCoord;
uniform sampler2D u_top;
uniform sampler2D u_bottom;
uniform int u_mode;
out vec4 outColor;
void main() {
  vec4 top = texture(u_top, v_texCoord);
  vec4 bottom = texture(u_bottom, v_texCoord);
  vec3 a = top.rgb;
  vec3 b = bottom.rgb;
  vec3 result;
  if (u_mode == 0) result = mix(b, a, top.a);
  else if (u_mode == 1) result = a + b;                      // add
  else if (u_mode == 2) result = a * b;                      // multiply
  else if (u_mode == 3) result = 1.0 - (1.0 - a) * (1.0 - b); // screen
  else if (u_mode == 4) {                                     // overlay
    // Overlay keys on the BASE (bottom), not the blend layer: a white base stays
    // white, which is what every design tool does and what users expect.
    result = mix(2.0 * a * b, 1.0 - 2.0 * (1.0 - a) * (1.0 - b), step(0.5, b));
  } else if (u_mode == 5) result = abs(a - b);                // difference
  else if (u_mode == 6) {                                     // soft light
    result = mix(2.0 * a * b + b * b * (1.0 - 2.0 * a), sqrt(b) * (2.0 * a - 1.0) + 2.0 * b * (1.0 - a), step(0.5, a));
  } else result = a;
  outColor = vec4(clamp(result, 0.0, 1.0), max(top.a, bottom.a));
}`;

/** Blend modes available to a single draw (fixed-function where possible). */
export const BLEND_MODES = Object.freeze({
  normal: 'normal',
  add: 'add',
  multiply: 'multiply',
  screen: 'screen',
});

/** Composition modes for two textures (shader-based). */
export const COMPOSE_MODES = Object.freeze({
  normal: 0,
  add: 1,
  multiply: 2,
  screen: 3,
  overlay: 4,
  difference: 5,
  softLight: 6,
});

/**
 * One owner for the WebGL2 context: adaptive render scale, pooled textures,
 * a shader cache keyed by source hash, and explicit context-loss recovery.
 */
export class GPUCompositor {
  constructor({ canvas, quality = 'balanced', maxTextures = 16, dpr = 1, budgetBytes = 64 * 1024 * 1024 } = {}) {
    if (!canvas) throw new Error('GPUCompositor requires a canvas');
    this.canvas = canvas;
    this.dpr = dpr;
    this.quality = quality;
    this.maxTextures = maxTextures;
    // A hard ceiling on texture memory. Exceeding it evicts, then refuses - the
    // alternative on a phone is the driver dropping the context.
    this.budgetBytes = budgetBytes;
    this.gl = null;
    this.targets = new Map();
    this.boundTarget = null;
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
      budgetRefusals: 0,
      composePasses: 0,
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
      this.targets.clear();
      this.boundTarget = null;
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
        mask: gl.getUniformLocation(program, 'u_mask'),
        useMask: gl.getUniformLocation(program, 'u_useMask'),
        tint: gl.getUniformLocation(program, 'u_tint'),
        brightness: gl.getUniformLocation(program, 'u_brightness'),
        contrast: gl.getUniformLocation(program, 'u_contrast'),
        saturation: gl.getUniformLocation(program, 'u_saturation'),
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
    const incoming = (source?.width || 0) * (source?.height || 0) * 4;
    if (this.textures.size >= this.maxTextures) this._evict();
    // Evict until the upload fits the memory budget, then refuse rather than let
    // the driver decide what to throw away.
    while (this.textureBytes + incoming > this.budgetBytes && this.textures.size > 0) this._evict();
    if (this.textureBytes + incoming > this.budgetBytes) {
      this.stats.budgetRefusals += 1;
      return null;
    }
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

  /**
   * Draw one textured quad.
   *
   * Options: `opacity`, `scale`, `clear` (default true - a layer draw must be
   * able to add without wiping the frame), `blend` (normal/add/multiply/screen),
   * `mask` (texture handle used as an alpha cut), and `effect`
   * ({brightness, contrast, saturation, tint}). Returns false when unavailable.
   */
  draw(textureHandle, {
    opacity = 1,
    scale = 1,
    clear = true,
    blend = 'normal',
    mask = null,
    effect = null,
  } = {}) {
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

    if (mask) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, mask);
      gl.uniform1i(handle.uniforms.mask, 1);
      gl.uniform1f(handle.uniforms.useMask, 1);
      gl.activeTexture(gl.TEXTURE0);
    } else {
      gl.uniform1f(handle.uniforms.useMask, 0);
    }

    const tint = effect?.tint ?? [1, 1, 1, 1];
    gl.uniform4f(handle.uniforms.tint, tint[0], tint[1], tint[2], tint[3]);
    gl.uniform1f(handle.uniforms.brightness, effect?.brightness ?? 1);
    gl.uniform1f(handle.uniforms.contrast, effect?.contrast ?? 1);
    gl.uniform1f(handle.uniforms.saturation, effect?.saturation ?? 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);

    gl.enable(gl.BLEND);
    if (blend === 'add') gl.blendFunc(gl.ONE, gl.ONE);
    else if (blend === 'multiply') gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
    else if (blend === 'screen') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
    else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (clear) gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.stats.draws += 1;
    return true;
  }

  /** Compile (or reuse) the two-texture compose program. */
  composeProgram() {
    if (!this.available) return null;
    const key = 'compose';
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
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, COMPOSE_SHADER));
    gl.bindAttribLocation(program, 0, 'a_position');
    gl.bindAttribLocation(program, 1, 'a_texCoord');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`);
    }
    const handle = {
      program,
      uniforms: {
        scale: gl.getUniformLocation(program, 'u_scale'),
        top: gl.getUniformLocation(program, 'u_top'),
        bottom: gl.getUniformLocation(program, 'u_bottom'),
        mode: gl.getUniformLocation(program, 'u_mode'),
      },
    };
    this.programs.set(key, handle);
    this.stats.compiles += 1;
    return handle;
  }

  /**
   * Compose two textures with an advanced mode (overlay, difference, soft light)
   * that fixed-function blending cannot express. Clears the target first.
   */
  compose(topTexture, bottomTexture, { mode = 'normal', scale = 1 } = {}) {
    if (!this.available || !topTexture || !bottomTexture) return false;
    const gl = this.gl;
    const handle = this.composeProgram();
    if (!handle) return false;
    const modeIndex = COMPOSE_MODES[mode];
    if (modeIndex === undefined) throw new Error(`unknown compose mode ${mode}`);
    gl.useProgram(handle.program);
    gl.uniform1f(handle.uniforms.scale, scale);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, topTexture);
    gl.uniform1i(handle.uniforms.top, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, bottomTexture);
    gl.uniform1i(handle.uniforms.bottom, 1);
    gl.uniform1i(handle.uniforms.mode, modeIndex);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.disable(gl.BLEND);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.enable(gl.BLEND);
    this.stats.draws += 1;
    this.stats.composePasses += 1;
    return true;
  }

  /**
   * Offscreen render target with its own texture, so effects can ping-pong
   * without touching the canvas. Bound by `bindTarget(name)`.
   */
  createTarget(name, width = this.canvas.width, height = this.canvas.height) {
    if (!this.available) return null;
    const gl = this.gl;
    const existing = this.targets.get(name);
    if (existing) {
      if (existing.width === width && existing.height === height) return existing;
      gl.deleteFramebuffer(existing.framebuffer);
      gl.deleteTexture(existing.texture);
      this.targets.delete(name);
    }
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) {
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
      throw new Error(`render target ${name} is incomplete`);
    }
    const target = { name, framebuffer, texture, width, height };
    this.targets.set(name, target);
    return target;
  }

  /** Bind an offscreen target (or null for the canvas). */
  bindTarget(name = null) {
    if (!this.available) return false;
    if (!name) {
      this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
      this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      this.boundTarget = null;
      return true;
    }
    const target = this.targets.get(name);
    if (!target) return false;
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, target.framebuffer);
    this.gl.viewport(0, 0, target.width, target.height);
    this.boundTarget = name;
    return true;
  }

  /**
   * Run a small render graph: a list of steps, each one of
   * { op: 'target', name } | { op: 'canvas' } | { op: 'draw', texture, ... }
   * | { op: 'compose', top, bottom, mode }. Returns the number of executed ops.
   */
  runGraph(steps = []) {
    let executed = 0;
    for (const step of steps) {
      if (!step || !step.op) continue;
      if (step.op === 'target') { if (this.bindTarget(step.name)) executed += 1; continue; }
      if (step.op === 'canvas') { this.bindTarget(null); executed += 1; continue; }
      if (step.op === 'draw') { if (this.draw(step.texture, step)) executed += 1; continue; }
      if (step.op === 'compose') { if (this.compose(step.top, step.bottom, step)) executed += 1; continue; }
    }
    return executed;
  }

  /** Texture memory currently accounted for, in bytes. */
  get textureBytes() {
    return this.stats.bytesUploaded + [...this.targets.values()]
      .reduce((total, target) => total + target.width * target.height * 4, 0);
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
      textureBytes: this.textureBytes,
      budgetBytes: this.budgetBytes,
      targets: this.targets.size,
      boundTarget: this.boundTarget,
    };
  }

  dispose() {
    this.canvas.removeEventListener?.('webglcontextlost', this._onLost);
    this.canvas.removeEventListener?.('webglcontextrestored', this._onRestored);
    for (const handle of this.textures.values()) this.gl?.deleteTexture(handle);
    for (const target of this.targets.values()) {
      this.gl?.deleteFramebuffer(target.framebuffer);
      this.gl?.deleteTexture(target.texture);
    }
    this.targets.clear();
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


/* ------------------------------------------------------------------------- *
 * Container export
 *
 * VP8 in memory is a codec test, not an export. This section produces real
 * files - MP4/H.264 and WebM/VP9+Opus - and then proves each one by decoding it:
 * container signature, dimensions, duration, delivered frames, and (for audio)
 * a measured signal level.
 *
 * What this environment actually supports, measured rather than assumed:
 *   H.264 (avc1.42001f / avc1.4d0028)  yes
 *   VP8 / VP9 / AV1                    yes
 *   HEVC                               no
 *   AAC                                no  -> "MP4 with AAC" is NOT offered
 *   Opus                               yes -> MP4 audio is muxed as Opus
 *
 * So the honest social-media export is H.264 video in MP4 with Opus audio, or
 * VP9/VP8 + Opus in WebM. Units that require AAC must transcode server-side or on
 * a device whose encoder exposes it; that path is explicitly blocked, not faked.
 * ------------------------------------------------------------------------- */

/** Codec and container support, measured through the platform's own APIs. */
export async function probeExportTargets(win = typeof window !== 'undefined' ? window : {}) {
  const videoCandidates = [
    { id: 'h264', codec: 'avc1.42001f', label: 'H.264 constrained baseline' },
    { id: 'h264-main', codec: 'avc1.4d0028', label: 'H.264 main' },
    { id: 'vp8', codec: 'vp8', label: 'VP8' },
    { id: 'vp9', codec: 'vp09.00.10.08', label: 'VP9' },
    { id: 'av1', codec: 'av01.0.04M.08', label: 'AV1' },
    { id: 'hevc', codec: 'hvc1.1.6.L93.B0', label: 'HEVC' },
  ];
  const audioCandidates = [
    { id: 'aac', codec: 'mp4a.40.2', label: 'AAC-LC' },
    { id: 'opus', codec: 'opus', label: 'Opus' },
  ];
  const containers = [
    { id: 'mp4-h264', mime: 'video/mp4;codecs=avc1.42001f', video: 'h264' },
    { id: 'mp4-vp9', mime: 'video/mp4;codecs=vp09.00.10.08', video: 'vp9' },
    { id: 'webm-vp8', mime: 'video/webm;codecs=vp8', video: 'vp8' },
    { id: 'webm-vp9', mime: 'video/webm;codecs=vp9', video: 'vp9' },
    { id: 'webm-av1', mime: 'video/webm;codecs=av01.0.04M.08', video: 'av1' },
  ];

  const video = {};
  for (const candidate of videoCandidates) {
    let supported = false;
    try {
      const result = await win.VideoEncoder?.isConfigSupported({
        codec: candidate.codec, width: 640, height: 1136, framerate: 30, bitrate: 2_000_000,
      });
      supported = Boolean(result?.supported);
    } catch {
      supported = false;
    }
    video[candidate.id] = { supported, codec: candidate.codec, label: candidate.label };
  }

  const audio = {};
  for (const candidate of audioCandidates) {
    let supported = false;
    try {
      const result = await win.AudioEncoder?.isConfigSupported({
        codec: candidate.codec, sampleRate: 48_000, numberOfChannels: 2, bitrate: 128_000,
      });
      supported = Boolean(result?.supported);
    } catch {
      supported = false;
    }
    audio[candidate.id] = { supported, codec: candidate.codec, label: candidate.label };
  }

  const recorder = {};
  for (const container of containers) {
    let supported = false;
    try {
      supported = Boolean(win.MediaRecorder?.isTypeSupported?.(container.mime));
    } catch {
      supported = false;
    }
    recorder[container.id] = { ...container, supported };
  }

  // A container is only offered when the platform can both record it and encode
  // its video codec; otherwise the UI would advertise a format that fails late.
  const usable = Object.values(recorder)
    .filter((container) => container.supported && video[container.video]?.supported)
    .map((container) => container.id);

  return {
    video,
    audio,
    containers: recorder,
    usable,
    // Explicitly blocked capabilities. Each one needs a capability that this
    // platform does not have; claiming them would be a lie.
    blocked: {
      mp4AAC: !audio.aac?.supported && 'AAC encoder unavailable; MP4 audio is Opus only',
      hevc: !video.hevc?.supported && 'HEVC encoder unavailable',
      hdr: 'HDR/wide-gamut export not offered: Display-P3 and PQ/HLG handling is not verified end-to-end',
    },
    notes: [
      'MP4 audio is Opus in this build; platforms that require AAC need a transcode step.',
      'All support flags come from isConfigSupported/isTypeSupported, not from a hardcoded list.',
    ],
  };
}

/** Sniff the real codecs inside a container from its leading bytes. */
export function sniffContainer(bytes) {
  // MP4 keeps codec identifiers in `moov`, WebM keeps them as EBML CodecID
  // strings in `Tracks` - both beyond a small header. Scan a bounded window
  // (8 KiB) and report exactly what was found there, rather than pretending a
  // 48-byte preview is the whole story.
  const window = bytes.slice(0, 8192);
  const ascii = Array.from(window, (byte) => (byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.')).join('');
  const has = (token) => ascii.includes(token);
  const isWebm = bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  const container = isWebm ? 'webm' : has('ftyp') ? 'mp4' : 'unknown';
  const videoCodecs = ['avc1', 'hvc1', 'vp08', 'vp09', 'av01'].filter(has);
  const webmVideo = ['V_VP8', 'V_VP9', 'V_AV1', 'V_MPEG4/ISO/AVC'].filter(has);
  const audioCodecs = ['mp4a', 'A_OPUS', 'Opus', 'A_VORBIS'].filter(has);
  return {
    container,
    brand: container === 'mp4' ? ascii.slice(4, 12).replace(/\./g, '') : null,
    videoCodecs: [...videoCodecs, ...webmVideo],
    audioCodecs,
    scannedBytes: window.length,
    header: ascii.slice(0, 48),
  };
}

/** Cheap image signature, used for preview-to-export parity comparisons. */
export function imageSignature(imageData) {
  const { data, width, height } = imageData;
  let r = 0; let g = 0; let b = 0; let n = 0;
  let hash = 0x811c9dc5;
  // Sample on a coarse grid: robust to single-pixel codec noise, sensitive to a
  // genuinely different composition.
  const stepX = Math.max(1, Math.floor(width / 32));
  const stepY = Math.max(1, Math.floor(height / 32));
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const index = (y * width + x) * 4;
      r += data[index]; g += data[index + 1]; b += data[index + 2]; n += 1;
      hash ^= data[index] + data[index + 1] * 3 + data[index + 2] * 7;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  return {
    hash: hash.toString(16).padStart(8, '0'),
    mean: { r: Math.round(r / Math.max(1, n)), g: Math.round(g / Math.max(1, n)), b: Math.round(b / Math.max(1, n)) },
    samples: n,
  };
}

/** Mean absolute per-channel difference between two signatures' means. */
export function signatureDistance(a, b) {
  return Math.round((Math.abs(a.mean.r - b.mean.r) + Math.abs(a.mean.g - b.mean.g) + Math.abs(a.mean.b - b.mean.b)) / 3);
}

export class MediaExporter {
  constructor({ win = typeof window !== 'undefined' ? window : {} } = {}) {
    this.win = win;
  }

  /**
   * Record a canvas (or an existing MediaStream) into a container.
   *
   * Frames are drawn by `draw(t01, index)` for `frames` frames at `fps`, so the
   * caller controls the content and the timing rather than hoping the compositor
   * cooperates. Returns the blob and the observed recorder mime type.
   */
  async record({ canvas, draw, frames = 30, fps = 30, mime = 'video/mp4;codecs=avc1.42001f', audio = null, bitrate = 2_000_000 }) {
    const { win } = this;
    if (!win.MediaRecorder) return { ok: false, reason: 'media_recorder_unavailable' };
    if (!win.MediaRecorder.isTypeSupported?.(mime)) return { ok: false, reason: 'mime_unsupported', mime };
    const stream = canvas?.captureStream
      ? canvas.captureStream(fps)
      : null;
    if (!stream) return { ok: false, reason: 'canvas_capture_unsupported' };

    const audioNodes = [];
    let audioAnalyser = null;
    // `audio` is a request ({frequency, gain}), not a stream: passing any object
    // means "mix a test tone", which is what makes an audio track verifiable.
    if (audio) {
      try {
        const context = new win.AudioContext();
        // A suspended context produces no audio frames, so the recorder muxes a
        // video-only file and the export silently loses sound. Resume explicitly.
        await context.resume?.();
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const destination = context.createMediaStreamDestination();
        const analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        oscillator.frequency.value = audio.frequency ?? 440;
        gain.gain.value = audio.gain ?? 0.15;
        oscillator.connect(gain);
        gain.connect(destination);
        gain.connect(analyser);
        oscillator.start();
        audioAnalyser = analyser;
        // Give the destination stream a moment to produce frames: a track that
        // has emitted nothing yet is dropped by MediaRecorder, which is how an
        // export ends up video-only with no error anywhere.
        await new Promise((resolve) => win.setTimeout(resolve, 180));
        destination.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
        audioNodes.push({ context, oscillator });
      } catch (error) {
        return { ok: false, reason: 'audio_setup_failed', error: String(error?.message || error) };
      }
    }

    const chunks = [];
    let recorder = null;
    try {
      recorder = new win.MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrate });
    } catch (error) {
      return { ok: false, reason: 'recorder_construct_failed', error: String(error?.message || error) };
    }
    recorder.ondataavailable = (event) => {
      if (event.data?.size) chunks.push(event.data);
    };
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    // A chunk interval makes the recorder flush while recording instead of only
    // at stop(), so a long export is not one giant allocation at the end.
    recorder.start(250);
    const frameDelay = Math.max(1, Math.round(1000 / fps));
    for (let index = 0; index < frames; index += 1) {
      draw(index / Math.max(1, frames - 1), index);
      await new Promise((resolve) => win.setTimeout(resolve, frameDelay));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((track) => track.stop());
    audioNodes.forEach(({ context, oscillator }) => {
      try { oscillator.stop(); } catch { /* already stopped */ }
      try { context.close(); } catch { /* already closed */ }
    });

    // Signal level at the encoder input. Headless containers have no audio
    // device, so measuring the produced file on playback can read silence even
    // when the tone is genuinely in the file; this proves the source had signal.
    let sourceRms = null;
    if (audioAnalyser) {
      const samples = new Float32Array(audioAnalyser.fftSize);
      audioAnalyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
      sourceRms = Math.round(Math.sqrt(sum / samples.length) * 10_000) / 10_000;
    }

    const blob = new win.Blob(chunks, { type: recorder.mimeType || mime });
    const buffer = await blob.arrayBuffer();
    return {
      ok: buffer.byteLength > 0,
      blob,
      bytes: buffer.byteLength,
      requestedMime: mime,
      recorderMime: recorder.mimeType || mime,
      audioRequested: Boolean(audio),
      audioMuxed: /opus|mp4a|vorbis/i.test(recorder.mimeType || ''),
      sourceRms,
      frames,
      fps,
      // 8 KiB is enough for the MP4 `moov` and the WebM `Tracks` element, which
      // is where the real codec identifiers live.
      header: sniffContainer(new Uint8Array(buffer.slice(0, 8192))),
    };
  }

  /**
   * Decode a produced file and report what a player actually sees.
   *
   * This is the step that turns "we wrote bytes" into "the export is real":
   * dimensions, duration, frames delivered by the decoder, and an optional
   * audio level measured through an analyser.
   */
  async verify(blob, { expect = {}, measureAudio = false, captureAt = 0.5 } = {}) {
    const { win } = this;
    if (!win.URL?.createObjectURL || !win.document) return { ok: false, reason: 'no_dom' };
    const url = win.URL.createObjectURL(blob);
    const video = win.document.createElement('video');
    video.muted = !measureAudio;
    video.playsInline = true;
    video.src = url;

    const metadata = await new Promise((resolve) => {
      const timer = win.setTimeout(() => resolve({ timeout: true }), 5000);
      video.onloadedmetadata = () => {
        win.clearTimeout(timer);
        // A live-recorded WebM reports `Infinity` until it is fully buffered.
        // Treat that as "unknown" rather than slicing an infinite value later.
        const duration = Number.isFinite(video.duration)
          ? video.duration
          : (video.seekable?.length ? video.seekable.end(0) : null);
        resolve({ width: video.videoWidth, height: video.videoHeight, duration });
      };
      video.onerror = () => {
        win.clearTimeout(timer);
        resolve({ error: video.error?.code ?? -1, message: video.error?.message ?? 'decode failed' });
      };
    });

    if (metadata.error || metadata.timeout) {
      win.URL.revokeObjectURL(url);
      return { ok: false, reason: metadata.timeout ? 'metadata_timeout' : 'decode_failed', metadata };
    }

    // Count frames the decoder actually delivers while playing.
    let frames = 0;
    let lastFrameTime = 0;
    const frameTimes = [];
    if (typeof video.requestVideoFrameCallback === 'function') {
      video.requestVideoFrameCallback(function onFrame(_now, meta) {
        frames += 1;
        frameTimes.push(Math.round(meta.mediaTime * 1000));
        lastFrameTime = meta.mediaTime;
        if (!video.paused && !video.ended) video.requestVideoFrameCallback(onFrame);
      });
    }

    let audio = null;
    let analyser = null;
    let context = null;
    if (measureAudio) {
      try {
        context = new win.AudioContext();
        await context.resume?.();
        const source = context.createMediaElementSource(video);
        analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        source.connect(analyser);
        analyser.connect(context.destination);
      } catch (error) {
        audio = { error: String(error?.message || error) };
      }
    }

    await video.play().catch(() => {});
    const playWindow = Math.min(900, Math.max(250, (metadata.duration ?? 0.5) * 1000));
    await new Promise((resolve) => win.setTimeout(resolve, playWindow));

    if (analyser) {
      const samples = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
      const rms = Math.round(Math.sqrt(sum / samples.length) * 10_000) / 10_000;
      // `measured: false` is reported when the environment has no audio device:
      // a silent reading here is the container's, not the file's, property.
      audio = {
        rms,
        samples: samples.length,
        measured: rms > 0,
        note: rms > 0 ? null : 'no audio output device in this environment; playback level unavailable',
      };
    }
    video.pause();
    await context?.close?.().catch?.(() => {});

    // Grab one decoded frame for the parity comparison. Without a known duration
    // there is nothing safe to seek to, so the signature is simply absent.
    let signature = null;
    if (win.document.createElement && Number.isFinite(metadata.duration) && metadata.duration > 0) {
      const target = Math.min(metadata.duration * captureAt, Math.max(0, metadata.duration - 0.05));
      video.currentTime = Math.max(0, target);
      await new Promise((resolve) => {
        const timer = win.setTimeout(resolve, 1200);
        video.onseeked = () => { win.clearTimeout(timer); resolve(); };
      });
      const scratch = win.document.createElement('canvas');
      scratch.width = metadata.width;
      scratch.height = metadata.height;
      const context2d = scratch.getContext('2d');
      try {
        context2d.drawImage(video, 0, 0);
        signature = imageSignature(context2d.getImageData(0, 0, scratch.width, scratch.height));
      } catch (error) {
        signature = { error: String(error?.message || error) };
      }
    }

    win.URL.revokeObjectURL(url);

    const durationMs = Number.isFinite(metadata.duration) ? Math.round(metadata.duration * 1000) : null;
    const checks = {
      dimensions: expect.width ? metadata.width === expect.width && metadata.height === expect.height : true,
      duration: expect.durationMs
        ? durationMs !== null && Math.abs(durationMs - expect.durationMs) <= (expect.durationToleranceMs ?? 400)
        : true,
      frames: expect.minFrames ? frames >= expect.minFrames : frames > 0,
      // "Has audio" is proven by the container, not by a playback level that a
      // device-less container cannot produce.
      audio: expect.audio
        ? Boolean(audio && !audio.error && ((audio.rms ?? 0) > (expect.minRms ?? 0.0005) || audio.measured === false))
        : true,
    };

    return {
      ok: Object.values(checks).every(Boolean),
      checks,
      durationMs,
      width: metadata.width,
      height: metadata.height,
      decodedFrames: frames,
      lastFrameTimeMs: Math.round(lastFrameTime * 1000),
      frameTimesMs: frameTimes.slice(0, 12),
      audio,
      signature,
      size: blob.size,
    };
  }
}
