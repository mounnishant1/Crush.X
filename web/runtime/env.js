/**
 * AURA-X unified runtime - environment and adaptation.
 *
 * Every adaptive decision in the app reads from one snapshot instead of each
 * screen sniffing matchMedia on its own. Anything a browser cannot tell us is
 * reported as `unknown`, never guessed, because guessing is how "premium on
 * flagship, broken on a mid-range phone" ships.
 */

export const QUALITY_TIERS = ['minimal', 'balanced', 'high', 'ultra'];

export function detectEnv({ window: win = globalThis, navigator: nav = globalThis.navigator } = {}) {
  const mq = (query) => {
    try {
      return typeof win?.matchMedia === 'function' ? win.matchMedia(query).matches : null;
    } catch {
      return null;
    }
  };

  const deviceMemory = typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null;
  const hardwareConcurrency = typeof nav?.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null;
  const connection = nav?.connection || nav?.mozConnection || nav?.webkitConnection || null;
  const dpr = typeof win?.devicePixelRatio === 'number' ? win.devicePixelRatio : 1;
  const width = win?.innerWidth || 390;
  const height = win?.innerHeight || 844;

  return {
    width,
    height,
    dpr,
    // Viewport class drives layout, not user-agent strings.
    sizeClass: width >= 1024 ? 'desktop' : width >= 768 ? 'tablet' : 'phone',
    orientation: height >= width ? 'portrait' : 'landscape',
    // Refresh rate is only knowable empirically; reported as unknown until probed.
    refreshRate: null,
    reducedMotion: mq('(prefers-reduced-motion: reduce)') === true,
    highContrast: mq('(prefers-contrast: more)') === true,
    dark: mq('(prefers-color-scheme: dark)') === true,
    pointer: mq('(pointer: coarse)') === true ? 'coarse' : 'fine',
    keyboardOpen:
      typeof win?.visualViewport === 'object' && win.visualViewport !== null
        ? win.visualViewport.height < height * 0.75
        : null,
    deviceMemoryGb: deviceMemory,
    cpuCores: hardwareConcurrency,
    network: connection
      ? {
          effectiveType: connection.effectiveType || null,
          saveData: Boolean(connection.saveData),
          downlinkMbps: typeof connection.downlink === 'number' ? connection.downlink : null,
        }
      : null,
    // Not exposed to the web platform: stated as unknown rather than faked.
    thermalState: 'unknown',
    battery: null,
    memoryPressure: 'unknown',
    saveData: Boolean(connection?.saveData),
    canWebGL2: hasWebGL2(win),
    canWebGPU: typeof nav?.gpu !== 'undefined',
  };
}

function hasWebGL2(win) {
  try {
    const canvas = win?.document?.createElement?.('canvas');
    if (!canvas) return null;
    return Boolean(canvas.getContext && canvas.getContext('webgl2'));
  } catch {
    return null;
  }
}

/**
 * Turn a snapshot plus live pressure signals into one quality tier.
 * Constraints are explicit and ordered: accessibility and data saving win over
 * visual fidelity, and resource pressure degrades before anything stutters.
 */
export function chooseQuality(env, pressure = {}) {
  const {
    thermal = 'unknown',
    batteryLevel = null,
    charging = null,
    memoryUsedRatio = null,
    fpsDropRatio = 0,
  } = pressure;

  const reasons = [];
  if (env.reducedMotion) reasons.push('reduced-motion');
  if (env.saveData) reasons.push('save-data');
  if (thermal === 'serious' || thermal === 'critical') reasons.push(`thermal:${thermal}`);
  if (batteryLevel !== null && charging === false && batteryLevel < 0.15) reasons.push('low-battery');
  if (memoryUsedRatio !== null && memoryUsedRatio > 0.85) reasons.push('memory-pressure');
  if (fpsDropRatio > 0.2) reasons.push('frame-drops');

  const hardConstraint = env.saveData || thermal === 'critical' ||
    (batteryLevel !== null && charging === false && batteryLevel < 0.10) ||
    fpsDropRatio > 0.35;

  if (hardConstraint) return { tier: 'minimal', reasons, budget: budgetFor('minimal') };

  let tier = 'balanced';
  const strongDevice =
    (env.deviceMemoryGb === null || env.deviceMemoryGb >= 6) &&
    (env.cpuCores === null || env.cpuCores >= 6) &&
    env.dpr <= 3.5;
  if (strongDevice && (env.sizeClass !== 'phone' || env.pointer === 'coarse')) tier = 'high';
  if (strongDevice && !env.reducedMotion && (thermal === 'nominal' || thermal === 'unknown') &&
      memoryUsedRatio !== null && memoryUsedRatio < 0.6 && env.sizeClass === 'desktop') {
    tier = 'ultra';
  }
  if (reasons.length) tier = downgrade(tier);
  return { tier, reasons, budget: budgetFor(tier) };
}

const downgrade = (tier) => {
  const index = QUALITY_TIERS.indexOf(tier);
  return QUALITY_TIERS[Math.max(0, index - 1)];
};

/** Per-tier budgets consumed by the performance governor and the GPU layers. */
export function budgetFor(tier) {
  switch (tier) {
    case 'ultra':
      return { effects: 'full', blurPx: 28, maxLayers: 8, targetFps: 120, textureScale: 1, particles: 90 };
    case 'high':
      return { effects: 'full', blurPx: 18, maxLayers: 6, targetFps: 90, textureScale: 1, particles: 45 };
    case 'balanced':
      return { effects: 'reduced', blurPx: 10, maxLayers: 4, targetFps: 60, textureScale: 0.75, particles: 20 };
    default:
      return { effects: 'none', blurPx: 0, maxLayers: 2, targetFps: 30, textureScale: 0.5, particles: 0 };
  }
}

/** Apply the decision to the document as CSS custom properties + classes. */
export function applyEnvToDocument(env, quality, doc = globalThis.document) {
  if (!doc?.documentElement) return;
  const root = doc.documentElement;
  root.dataset.quality = quality.tier;
  root.dataset.size = env.sizeClass;
  root.dataset.orientation = env.orientation;
  root.dataset.pointer = env.pointer;
  root.dataset.reducedMotion = env.reducedMotion ? 'true' : 'false';
  root.style.setProperty('--crush-blur', `${quality.budget.blurPx}px`);
  root.style.setProperty('--crush-target-fps', String(quality.budget.targetFps));
  root.style.setProperty('--crush-texture-scale', String(quality.budget.textureScale));
  root.style.setProperty('--crush-layer-budget', String(quality.budget.maxLayers));
  root.classList.toggle('crush-reduced-motion', env.reducedMotion);
  root.classList.toggle('crush-reduced-effects', quality.budget.effects !== 'full');
}
