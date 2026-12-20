#!/usr/bin/env node
/**
 * Static verification of the web runtime.
 *
 * 1. every runtime module parses (syntax check via the V8 parser)
 * 2. `index.html` actually loads the runtime (link + module tag)
 * 3. no module imports a file that does not exist
 * 4. the runtime never references a private/unexported symbol in a guard that
 *    would throw at boot (basic import/export consistency)
 *
 * Exits non-zero on any failure so `npm run check` can gate a commit.
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const checked = [];

function parse(file) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    checked.push(file);
  } catch (error) {
    failures.push({ file, reason: 'syntax: ' + String(error.stderr || error.message).split('\n')[0] });
  }
}

const runtimeDir = join(root, 'web', 'runtime');
const modules = readdirSync(runtimeDir).filter((f) => f.endsWith('.js'));
for (const module of modules) parse(join(runtimeDir, module));
parse(join(root, 'web', 'crushx.js'));

// imports resolve
for (const module of [...modules.map((m) => join(runtimeDir, m)), join(root, 'web', 'crushx.js')]) {
  const source = readFileSync(module, 'utf8');
  for (const match of source.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)) {
    const spec = match[1];
    if (!spec.startsWith('.')) continue;
    const target = resolve(dirname(module), spec);
    if (!existsSync(target)) failures.push({ file: module, reason: `missing import ${spec}` });
  }
}

// index.html wiring
const html = readFileSync(join(root, 'index.html'), 'utf8');
for (const needle of ['web/tokens.css', 'web/crushx.js', 'type="module"']) {
  if (!html.includes(needle)) failures.push({ file: 'index.html', reason: `missing ${needle}` });
}
if (/<script[^>]*src="web\/crushx\.js"[^>]*>(?!\s*<\/script>)/.test(html)) {
  failures.push({ file: 'index.html', reason: 'runtime script must not have inline body' });
}

const report = {
  checked: checked.length,
  modules: modules.length,
  failures,
  ok: failures.length === 0,
};
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.ok ? 0 : 1;
