/* CrushX AURA-X — natural language → validated editor commands.
 * Every parse produces typed command proposals that are validated against
 * the live project schema, state and capability gates before execution.
 * Nothing executes without preview/confirm; sensitive operations require
 * explicit authorization. No AI results are fabricated — this is a
 * deterministic grammar with confidence scoring, not a model response.
 */
(function(root, factory) {
  'use strict';
  const api = factory(
    typeof module === 'object' && module.exports ? require('./commands.cjs') : (root && root.CrushXEditorCommands),
    typeof module === 'object' && module.exports ? require('./schema.cjs') : (root && root.CrushXEditorSchema)
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CrushXAuraEditor = api;
})(typeof window !== 'undefined' ? window : null, function(commands, schema) {
  'use strict';

  class AuraError extends Error {
    constructor(message, code) { super(message); this.name = 'AuraError'; this.code = code || 'AURA_FAILED'; }
  }
  const fail = (m, c) => { throw new AuraError(m, c); };
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  const NUMBER_WORDS = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, twenty: 20, thirty: 30, sixty: 60
  };

  function parseCount(text) {
    const m = /(\d+)|\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|sixty)\b/i.exec(text);
    if (!m) return null;
    if (m[1]) return parseInt(m[1], 10);
    return NUMBER_WORDS[m[2].toLowerCase()];
  }

  /* Capability gates: what the current environment can actually do. */
  const DEFAULT_CAPABILITIES = Object.freeze({
    segmentation: false,       // background removal needs a qualified model
    objectTracking: false,
    beatDetection: true,       // pure DSP on provided audio
    captions: false,           // needs a qualified ASR provider
    speedRamp: true,           // timeline speed keyframes are core
    reformat: true,            // destination presets exist
    generativeFill: false,
    opticalFlow: false
  });

  const SENSITIVE = new Set([
    'media.removeBackground', 'ai.generateBackground', 'ai.objectRemoval',
    'publish.send', 'media.record', 'media.upload'
  ]);

  /* ---------- grammar ---------- */

  const RULES = [
    {
      id: 'trim-first',
      match: text => /trim (?:the )?(?:first|opening) (\w+) seconds/i.test(text) || /cut (?:the )?first (\w+) seconds/i.test(text),
      build: (text) => {
        const m = /(?:first|opening) (\w+) seconds/i.exec(text) || /first (\w+) seconds/i.exec(text);
        const count = /^\d+$/.test(m[1]) ? parseInt(m[1], 10) : NUMBER_WORDS[m[1].toLowerCase()];
        if (!count || count < 1) return null;
        return {
          intent: 'trimFirstSeconds',
          commands: [],           // filled with target clip at apply time
          params: { seconds: count },
          confidence: 0.92
        };
      }
    },
    {
      id: 'cinematic-grade',
      match: text => /cinematic (?:color )?(?:grade|grading|look)/i.test(text),
      build: () => ({
        intent: 'applyColorPreset',
        commands: [{ type: 'adjustments.set', payload: { values: { contrast: 0.18, saturation: -0.1, temperature: 0.1, blacks: -0.12, vignette: 0.25, grain: 0.25 } } }],
        params: { presetLook: 'film' },
        confidence: 0.9
      })
    },
    {
      id: 'remove-background',
      match: text => /remove (?:the )?background/i.test(text),
      build: () => ({
        intent: 'removeBackground',
        commands: [{ type: 'clip.setEffect', payload: { effect: 'segmentation.background', requiresCapability: 'segmentation' } }],
        params: {},
        confidence: 0.88,
        capability: 'segmentation'
      })
    },
    {
      id: 'animated-captions',
      match: text => /animated captions?|auto captions?|captions? with animation/i.test(text),
      build: () => ({
        intent: 'addAnimatedCaptions',
        commands: [{ type: 'caption.auto', payload: { animated: true, requiresCapability: 'captions' } }],
        params: { style: 'social', animation: 'pop' },
        confidence: 0.85,
        capability: 'captions'
      })
    },
    {
      id: 'sync-cuts-to-music',
      match: text => /(sync|synchroni[sz]e) (?:the )?cuts? (?:to|with) (?:the )?music|beat sync/i.test(text),
      build: () => ({
        intent: 'syncCutsToMusic',
        commands: [{ type: 'timeline.beatSync', payload: { requiresCapability: 'beatDetection' } }],
        params: { toleranceFrames: 2 },
        confidence: 0.84,
        capability: 'beatDetection'
      })
    },
    {
      id: 'speed-ramp',
      match: text => /smooth speed ramp|speed ramp/i.test(text),
      build: () => ({
        intent: 'createSpeedRamp',
        commands: [{ type: 'clip.speedRamp', payload: { curve: 'smooth', from: 1, to: 2 } }],
        params: { curve: 'smooth' },
        confidence: 0.87
      })
    },
    {
      id: 'to-reel',
      match: text => /convert (?:this video|this|it|the video) into a reel|make (?:this|it) a reel/i.test(text),
      build: () => ({
        intent: 'reformatDestination',
        commands: [{ type: 'export.setSettings', payload: { settings: { destination: 'reel' } } }],
        params: { destination: 'reel' },
        confidence: 0.93
      })
    },
    {
      id: 'story-from-photos',
      match: text => /make a story from (?:these|the) photos|story from photos/i.test(text),
      build: (text, project) => {
        const images = (project.media || []).filter(m => m.type === 'image').length;
        return {
          intent: 'storyFromPhotos',
          commands: images > 0 ? [{ type: 'export.setSettings', payload: { settings: { destination: 'story' } } }] : [],
          params: { destination: 'story', imageCount: images },
          confidence: images > 0 ? 0.9 : 0.55,
          note: images > 0 ? null : 'no image media found in project'
        };
      }
    },
    {
      id: 'add-marker-beat',
      match: text => /add (?:a )?marker/i.test(text),
      build: () => ({
        intent: 'addMarker',
        commands: [{ type: 'marker.add', payload: {} }], // frame filled at apply time
        params: {},
        confidence: 0.8
      })
    },
    {
      id: 'add-text',
      match: text => /add (?:the )?text\b/i.test(text),
      build: (text) => {
        const m = /add (?:the )?text\s*["']?(.+?)["']?\s*$/i.exec(text);
        return {
          intent: 'addText',
          commands: [{ type: 'clip.text', payload: { content: m && m[1] ? m[1] : 'Text' } }],
          params: { content: m && m[1] ? m[1] : 'Text' },
          confidence: m && m[1] ? 0.86 : 0.6
        };
      }
    }
  ];

  /* Parse free text into ranked proposals. Never throws on unknown input —
   * returns empty list so the UI can say "I didn't understand". */
  function parse(request, project, capabilities = DEFAULT_CAPABILITIES) {
    if (typeof request !== 'string' || !request.trim()) return [];
    const text = request.trim();
    const proposals = [];
    for (const rule of RULES) {
      if (!rule.match(text)) continue;
      const built = rule.build(text, project);
      if (!built) continue;
      built.ruleId = rule.id;
      built.request = text;
      if (built.capability && !capabilities[built.capability]) {
        built.blocked = built.capability; // refusal is explicit; confidence unchanged
      }
      proposals.push(built);
    }
    proposals.sort((a, b) => b.confidence - a.confidence);
    return proposals;
  }

  /* Validate a proposal against the actual project + command registry.
   * Returns {ok, commands, errors, warnings} — commands are payload-ready
   * but NOT executed. fillDynamic injects playhead/target context. */
  function validateProposal(proposal, project, { fillDynamic = null, capabilities = DEFAULT_CAPABILITIES } = {}) {
    if (!isObj(proposal)) fail('proposal must be object', 'BAD_PROPOSAL');
    const errors = [];
    const warnings = [];
    const commandsOut = [];

    if (proposal.blocked && !capabilities[proposal.blocked]) {
      return {
        ok: false,
        commands: [],
        errors: [`capability unavailable: ${proposal.blocked}`],
        warnings: ['result would be fabricated without this capability — refused']
      };
    }

    const source = Array.isArray(proposal.commands) ? proposal.commands : [];
    for (const entry of source) {
      if (!isObj(entry) || typeof entry.type !== 'string') {
        errors.push('malformed command entry');
        continue;
      }
      if (entry.payload && entry.payload.requiresCapability && !capabilities[entry.payload.requiresCapability]) {
        errors.push(`capability unavailable: ${entry.payload.requiresCapability}`);
        continue;
      }
      let payload = { ...(entry.payload || {}) };
      if (typeof fillDynamic === 'function') {
        try { payload = { ...payload, ...fillDynamic(entry, payload, project) }; }
        catch (e) { errors.push(`context failed: ${e.message}`); continue; }
      }
      delete payload.requiresCapability;
      try {
        if (!commands.has(entry.type)) {
          // unknown-but-honest: propose only registry-backed types
          errors.push(`unknown command type: ${entry.type}`);
          continue;
        }
        commands.executeRaw(project, entry.type, payload); // dry-run validation
        commandsOut.push({ type: entry.type, payload });
      } catch (e) {
        errors.push(`${entry.type}: ${e.message}`);
      }
    }

    if (errors.length) warnings.push('preview not available until errors clear');
    if (!errors.length && !commandsOut.length)
      errors.push('no executable commands — additional context required');
    return {
      ok: errors.length === 0 && commandsOut.length > 0,
      commands: commandsOut,
      errors,
      warnings,
      requiresAuthorization: source.some(e => SENSITIVE.has(e.type) || (e.payload && e.payload.requiresCapability)),
      confidence: proposal.confidence
    };
  }

  /* Execute a validated proposal through a history-backed session handle.
   * All commands go in as ONE transaction so a single undo reverts the
   * whole AI edit. Returns {applied, session} or throws. */
  function applyProposal(session, validated) {
    if (!validated || !validated.ok) fail('proposal not validated', 'NOT_VALIDATED');
    if (validated.requiresAuthorization && !validated.authorized)
      fail('explicit authorization required', 'NEEDS_AUTH');
    session.transaction(validated.commands.map(c => ({ type: c.type, payload: c.payload })));
    return { applied: validated.commands.length, session };
  }

  /* Cancellation support for long multi-step proposals. */
  function createCancellationToken() {
    let cancelled = false;
    return {
      cancel() { cancelled = true; },
      get cancelled() { return cancelled; },
      throwIfCancelled() { if (cancelled) fail('cancelled', 'CANCELLED'); }
    };
  }

  return Object.freeze({
    AuraError,
    DEFAULT_CAPABILITIES,
    SENSITIVE,
    parse,
    validateProposal,
    applyProposal,
    createCancellationToken
  });
});
