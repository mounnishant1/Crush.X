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

  problems.push(...missingUsings(code, file));
  return problems;
}

/**
 * Types this checker knows unambiguously, and the namespace that must be imported
 * to name them. Deliberately small: every entry is a type that appears in this
 * repository and has exactly one well-known home, so a hit is a real missing
 * `using` rather than a guess. `Object`/`String`/`Math` style names that exist in
 * several namespaces are excluded on purpose.
 */
const TYPE_HOMES = [
  // `IEnumerable`/`Queue`/`Stack` exist in both collection namespaces, so they are
  // left out: a type that can resolve two ways would make this check guess.
  { namespace: 'System.Collections.Generic', types: ['List', 'Dictionary', 'IList', 'IReadOnlyList', 'HashSet'] },
  { namespace: 'System.Collections', types: ['IEnumerator'] },
  { namespace: 'System.IO', types: ['Path', 'File', 'Directory', 'Stream', 'FileStream'] },
  { namespace: 'System', types: ['DateTime', 'TimeSpan', 'StringComparer', 'StringComparison', 'InvalidOperationException', 'ArgumentException', 'ArgumentNullException', 'Array', 'Exception', 'Math'] },
  { namespace: 'UnityEngine', types: ['Mathf', 'Vector3', 'Vector2', 'Quaternion', 'MonoBehaviour', 'GameObject', 'Transform', 'Color', 'PrimitiveType', 'Time', 'Application', 'Screen', 'ScreenCapture', 'Debug', 'Shader', 'Material', 'Mesh', 'MeshFilter', 'MeshRenderer', 'Light', 'LightType', 'GUI', 'GUIStyle', 'GUIUtility', 'Input', 'Touch', 'TouchPhase', 'KeyCode', 'Coroutine', 'WaitForEndOfFrame', 'Texture2D', 'Matrix4x4', 'Rect', 'Camera', 'CameraClearFlags', 'SerializeField', 'Range'] },
  { namespace: 'UnityEngine.XR.ARFoundation', types: ['ARFace', 'ARFaceManager', 'ARCameraManager', 'CameraFacingDirection'] },
  { namespace: 'UnityEngine.XR.ARSubsystems', types: ['TrackingState'] },
  { namespace: 'NUnit.Framework', types: ['Assert', 'Test', 'SetUp', 'TearDown', 'TestFixture'] },
];

/** Report a type whose namespace is neither imported nor qualified at the call site. */
export function missingUsings(code, file = '<memory>', knownTypes = TYPE_HOMES) {
  const problems = [];
  const live = code.split('\n');
  const usings = new Set();
  live.forEach((line) => {
    const match = /^\s*using\s+(?:static\s+)?([\w.]+)\s*;/.exec(line);
    if (match) usings.add(match[1]);
  });
  for (const home of knownTypes) {
    if (usings.has(home.namespace)) continue;
    const namespaced = [...usings].some((name) => name.startsWith(home.namespace) || home.namespace.startsWith(name));
    if (namespaced && usings.has(home.namespace)) continue;
    // A `using` of a parent namespace does not exist in C#, so only exact matches count.
    for (const type of home.types) {
      // A use is the type name as a whole word, followed by something a type can be
      // followed by: generic bracket, call, index, member access or a declaration.
      const use = new RegExp(`(?<![\\w.])${type}(?![A-Za-z0-9_])\\s*(?:<|\\(|\\[|\\.|\\{|\\s+[A-Za-z_])`, 'm');
      const qualified = new RegExp(`${home.namespace.replace(/\./g, '\\.')}\\s*\\.\\s*${type}\\b`);
      live.forEach((line, index) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('using ')) return;
        if (trimmed.includes(`${home.namespace}.${type}`)) return; // fully qualified: fine
        if (!use.test(line)) return;
        if (qualified.test(line)) return;
        // Declarations of the type itself (e.g. "public enum LensQualityTier") are not uses.
        if (new RegExp(`(class|struct|enum|interface)\\s+${type}\\b`).test(line)) return;
        problems.push({
          file,
          line: index + 1,
          detail: `uses ${type} without "using ${home.namespace};"`,
        });
      });
    }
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
