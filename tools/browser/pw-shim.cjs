'use strict';
/**
 * Playwright shim for environments with no browser download access.
 *
 * The production repository's browser suites do:
 *
 *   const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
 *   const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
 *
 * They never pass `executablePath`, because a normal workstation has Playwright's
 * own download. This sandbox cannot reach the Playwright CDN, but a full Chromium
 * binary is available locally (`@sparticuz/chromium`). This shim re-exports
 * `playwright-core` and injects that binary into every `launch()`, so the suites
 * run unmodified - which is the only way their evidence stays meaningful.
 *
 *   export CRUSHX_CHROMIUM=/tmp/chromium
 *   export PLAYWRIGHT_MODULE=/abs/path/tools/browser/pw-shim.cjs
 */

const path = require('node:path');
const pw = require('playwright-core');

const binary = process.env.CRUSHX_CHROMIUM || '/tmp/chromium';

// Flags required in a container: no user namespaces, small /dev/shm, no GPU.
const BASE_ARGS = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'];

function withDefaults(options = {}) {
  const args = [...BASE_ARGS, ...(options.args || [])];
  // De-duplicate so a suite passing --no-sandbox does not send it twice.
  const uniqueArgs = [...new Set(args)];
  return {
    ...options,
    executablePath: options.executablePath || binary,
    args: uniqueArgs,
  };
}

/** Wrap a browser type so launch/launchPersistentContext inject the binary. */
function wrap(type) {
  return new Proxy(type, {
    get(target, prop, receiver) {
      if (prop === 'launch') {
        return (options = {}) => target.launch(withDefaults(options));
      }
      if (prop === 'launchPersistentContext') {
        return (userDataDir, options = {}) => target.launchPersistentContext(userDataDir, withDefaults(options));
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

module.exports = {
  ...pw,
  chromium: wrap(pw.chromium),
  firefox: wrap(pw.firefox),
  webkit: wrap(pw.webkit),
  _binary: path.resolve(binary),
};
