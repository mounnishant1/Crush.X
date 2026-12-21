#!/usr/bin/env node
/**
 * C# structural sanity check.
 *
 * This environment has no dotnet, msc, mono or Unity, so a C# edit cannot be
 * compiled here. That does not mean a broken edit has to reach the Windows build
 * gate: the failure mode of hand-edited C# is almost always unbalanced
 * braces/parens, an unterminated string, or a mismatched preprocessor block, and
 * all three are detectable without a compiler.
 *
 * Scope is deliberately narrow. This is *not* a type checker and says nothing
 * about whether the code compiles - it only refuses files that are structurally
 * malformed. Anything it passes still needs the real Unity build.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const OPEN = { '{': '}', '(': ')', '[': ']' };
const CLOSE = { '}': '{', ')': '(', ']': '[' };

/**
 * Strip comments and string/char literals while keeping the input's line
 * structure, so reported line numbers point at the real file.
 */
export function stripNonCode(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  let state = 'code'; // code | line | block | string | verbatim | char
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (c === '/' && next === '/') { state = 'line'; i += 2; continue; }
      if (c === '/' && next === '*') { state = 'block'; i += 2; continue; }
      if (c === '@' && next === '"') { state = 'verbatim'; out += ' '; i += 2; continue; }
      if (c === '$' && next === '"') { state = 'string'; out += ' '; i += 2; continue; }
      if (c === "'") { state = 'char'; out += ' '; i += 1; continue; }
      if (c === '"') { state = 'string'; out += ' '; i += 1; continue; }
      out += c;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c; }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && next === '/') { state = 'code'; i += 2; continue; }
      if (c === '\n') out += c; // preserve line numbers inside block comments
      i += 1;
      continue;
    }
    if (state === 'verbatim') {
      if (c === '"' && next === '"') { i += 2; continue; } // escaped quote
      if (c === '"') { state = 'code'; i += 1; continue; }
      if (c === '\n') out += c;
      i += 1;
      continue;
    }
    // string | char
    if (c === '\\') { i += 2; continue; }
    if ((state === 'string' && c === '"') || (state === 'char' && c === "'")) { state = 'code'; i += 1; continue; }
    if (c === '\n') out += c;
    i += 1;
  }
  if (state === 'block') return { code: out, problem: 'unterminated block comment' };
  if (state === 'string' || state === 'verbatim') return { code: out, problem: 'unterminated string literal' };
  if (state === 'char') return { code: out, problem: 'unterminated char literal' };
  return { code: out, problem: null };
}

/** Check one file. Returns a list of problems (empty means structurally sound). */
export function checkSource(source, file = '<memory>') {
  const problems = [];
  const { code, problem } = stripNonCode(source);
  if (problem) problems.push({ file, line: 1, detail: problem });

  const stack = [];
  let line = 1;
  for (const c of code) {
    if (c === '\n') line += 1;
    if (OPEN[c]) { stack.push({ char: c, line }); continue; }
    if (CLOSE[c]) {
      const top = stack.pop();
      if (!top) problems.push({ file, line, detail: `unmatched closing '${c}'` });
      else if (top.char !== CLOSE[c]) {
        problems.push({ file, line, detail: `'${c}' closes '${top.char}' opened at line ${top.line}` });
      }
    }
  }
  for (const leftover of stack) {
    problems.push({ file, line: leftover.line, detail: `unclosed '${leftover.char}'` });
  }

  // Preprocessor balance: #if/#endif (and #region/#endregion) must pair up.
  const directives = [];
  code.split('\n').forEach((text, index) => {
    const match = /^\s*#\s*(if|endif|region|endregion)\b/.exec(text);
    if (match) directives.push({ kind: match[1], line: index + 1 });
  });
  const pre = [];
  for (const directive of directives) {
    if (directive.kind === 'if' || directive.kind === 'region') pre.push(directive);
    else {
      const top = pre.pop();
      if (!top) problems.push({ file, line: directive.line, detail: `#${directive.kind} without a matching #if/#region` });
    }
  }
  for (const leftover of pre) {
    problems.push({ file, line: leftover.line, detail: `#${leftover.kind} is never closed` });
  }
  return problems;
}

function walk(dir, found = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) walk(path, found);
    else if (entry.endsWith('.cs')) found.push(path);
  }
  return found;
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const unity = join(root, 'UnityProjects');
  if (!existsSync(unity)) {
    console.error('csharp sanity: UnityProjects not found');
    process.exit(2);
  }
  const files = walk(unity);
  const problems = [];
  for (const file of files) {
    problems.push(...checkSource(readFileSync(file, 'utf8'), relative(root, file)));
  }
  console.log(JSON.stringify({ files: files.length, problems, ok: problems.length === 0 }, null, 1));
  if (problems.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
