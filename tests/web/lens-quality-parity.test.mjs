/**
 * Cross-language quality parity.
 *
 * The Unity half and the web half must agree on what a quality tier costs: if
 * `LensQualityPolicy` in C# budgets 90 fps for High and `budgetFor('high')` in JS
 * says 60, the same phone behaves differently depending on which surface drew the
 * lens. That is exactly the kind of drift no single-language test can see, so this
 * one parses the C# table and compares it with the JS budgets.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { budgetFor } from '../../web/runtime/env.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const governorPath = join(root, 'UnityProjects/CrushXLensEngine/Assets/Scripts/Runtime/LensQualityGovernor.cs');
const source = readFileSync(governorPath, 'utf8');

const arrayOf = (name) => {
  const match = new RegExp(`${name}\\s*=\\s*\\{([^}]*)\\}`).exec(source);
  assert.ok(match, `${name} not found in LensQualityGovernor.cs`);
  return match[1].split(',').map((part) => Number(part.trim()));
};

test('the C# tier enum matches the JS tier names', () => {
  const enumMatch = /public enum LensQualityTier\s*\{([^}]*)\}/.exec(source);
  assert.ok(enumMatch, 'LensQualityTier enum not found');
  const names = enumMatch[1].split(',')
    .map((part) => part.split('=')[0].trim())
    .filter(Boolean)
    .map((name) => name.toLowerCase());
  assert.deepEqual(names, ['minimal', 'balanced', 'high', 'ultra']);
  for (const name of names) {
    const budget = budgetFor(name);
    assert.equal(typeof budget.targetFps, 'number', `${name} has no JS budget`);
  }
});

test('fps and layer budgets are identical on both sides', () => {
  const fps = arrayOf('FpsByTier');
  const layers = arrayOf('LayersByTier');
  const tiers = ['minimal', 'balanced', 'high', 'ultra'];
  assert.equal(fps.length, tiers.length);
  assert.equal(layers.length, tiers.length);
  tiers.forEach((tier, index) => {
    const budget = budgetFor(tier);
    assert.equal(fps[index], budget.targetFps, `${tier}: C# fps ${fps[index]} vs JS ${budget.targetFps}`);
    assert.equal(layers[index], budget.maxLayers, `${tier}: C# layers ${layers[index]} vs JS ${budget.maxLayers}`);
  });
});

test('the C# policy reads only measured signals', () => {
  // A governor that invents a temperature would be unverifiable on device; the
  // inputs must all be either pushed by the host or measured by the frame loop.
  const signalsBlock = /public struct LensQualitySignals\s*\{([\s\S]*?)\n    \}/.exec(source);
  assert.ok(signalsBlock, 'LensQualitySignals not found');
  const fields = [...signalsBlock[1].matchAll(/public\s+[\w?<>.]+\s+(\w+);/g)].map((m) => m[1]);
  assert.deepEqual(fields.sort(), ['BatteryLevel', 'Charging', 'FpsDropRatio', 'MemoryUsedRatio', 'Thermal']);
});

test('the thermal vocabulary is the one the Android host can actually report', () => {
  // Android's PowerManager thermal statuses are NONE/LIGHT/MODERATE/SEVERE/CRITICAL;
  // the bridge maps them onto these words, and the web runtime uses the same words.
  const used = new Set([...source.matchAll(/thermal\s*==\s*"(\w+)"/g)].map((m) => m[1]));
  // Words the C# decides on must be a subset of the vocabulary env.js uses.
  assert.ok(used.has('critical') && used.has('serious'), [...used].join(','));
  for (const word of used) {
    assert.ok(['unknown', 'nominal', 'fair', 'serious', 'critical'].includes(word), `unexpected thermal word: ${word}`);
  }
  const envSource = readFileSync(join(root, 'web/runtime/env.js'), 'utf8');
  assert.ok(envSource.includes("thermal === 'critical'"), 'env.js lost the critical thermal rule');
  assert.ok(envSource.includes("thermal === 'serious'"), 'env.js lost the serious thermal rule');
});
