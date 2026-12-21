/**
 * Tests for the C# structural checker.
 *
 * The checker exists because C# cannot be compiled in this environment. Its value
 * depends entirely on two properties, and both are tested here: it must catch a
 * genuinely malformed file, and it must not flag valid C# constructs (generics,
 * verbatim and interpolated strings, braces inside comments and char literals) —
 * a linter that cries wolf gets ignored.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkSource, missingUsings, stripNonCode } from '../tools/csharp-sanity.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const details = (problems) => problems.map((p) => p.detail).join(' | ');

test('a well-formed file has no problems', () => {
  const source = `
using System.Collections.Generic;
namespace X
{
    public sealed class A
    {
        private Dictionary<string, List<int>> map = new Dictionary<string, List<int>>();
        public void Run(int[] values) { if (values[0] > 0) { map.Clear(); } }
    }
}`;
  assert.deepEqual(checkSource(source, 'a.cs'), []);
});

test('an unclosed brace is reported at the line that opened it', () => {
  const source = `namespace X
{
    public class A
    {
        public void Run() { }
}`;
  const problems = checkSource(source, 'a.cs');
  assert.equal(problems.length, 1);
  assert.match(problems[0].detail, /unclosed '\{'/);
  assert.equal(problems[0].line, 2, 'reported where the brace was opened');
});

test('a mismatched closer names both sides', () => {
  const problems = checkSource('class A { void F( } ', 'a.cs');
  assert.ok(problems.some((p) => /closes '\(' opened at line 1/.test(p.detail)), details(problems));
});

test('an extra closer is caught', () => {
  const problems = checkSource('class A { } }', 'a.cs');
  assert.ok(problems.some((p) => /unmatched closing '\}'/.test(p.detail)), details(problems));
});

test('an unterminated string literal is caught', () => {
  const problems = checkSource('class A { string s = "abc; }', 'a.cs');
  assert.ok(problems.some((p) => /unterminated string literal/.test(p.detail)), details(problems));
});

test('braces inside comments, strings and char literals are ignored', () => {
  const source = `
class A
{
    // } this brace is a comment
    /* { and this one is a block comment */
    string s = "}{";
    string v = @"a ""quoted"" brace }";
    char c = '}';
    string i = $"value {{{1 + 2}}} end";
}`;
  assert.deepEqual(checkSource(source, 'a.cs'), []);
});

test('a missing using is reported with its namespace', () => {
  const missing = checkSource('class A { string p = Path.Combine("a", "b"); }', 'a.cs');
  assert.ok(missing.some((p) => p.detail.includes('uses Path without "using System.IO;"')), details(missing));

  const present = checkSource('using System.IO;\nclass A { string p = Path.Combine("a", "b"); }', 'a.cs');
  assert.deepEqual(present, []);

  const qualified = checkSource('class A { string p = System.IO.Path.Combine("a", "b"); }', 'a.cs');
  assert.deepEqual(qualified, [], 'a fully qualified name needs no using');
});

test('IEnumerator without System.Collections is caught', () => {
  const bad = checkSource('class A { IEnumerator Run() { yield return null; } }', 'a.cs');
  assert.ok(bad.some((p) => p.detail.includes('uses IEnumerator without "using System.Collections;"')), details(bad));
  assert.deepEqual(checkSource('using System.Collections;\nclass A { IEnumerator Run() { yield return null; } }', 'a.cs'), []);
});

test('generic collections are not mistaken for their non-generic namesakes', () => {
  // IEnumerable<string> resolves through System.Collections.Generic; flagging it
  // would be the false positive that makes a checker get ignored.
  const source = 'using System.Collections.Generic;\nclass A { void F(IEnumerable<string> a) { } }';
  assert.deepEqual(missingUsings(stripNonCode(source).code, 'a.cs'), []);
});

test('a declared type is not confused with a use of the same name', () => {
  const source = 'using NUnit.Framework;\npublic class Test { }';
  assert.deepEqual(missingUsings(stripNonCode(source).code, 'a.cs'), []);
});

test('preprocessor blocks must balance', () => {
  const unclosed = checkSource('#if UNITY_EDITOR\nclass A { }\n', 'a.cs');
  assert.ok(unclosed.some((p) => /#if is never closed/.test(p.detail)), details(unclosed));

  const stray = checkSource('class A { }\n#endif\n', 'a.cs');
  assert.ok(stray.some((p) => /#endif without a matching/.test(p.detail)), details(stray));

  const balanced = checkSource('#if A\nclass A { }\n#else\nclass B { }\n#endif\n', 'a.cs');
  assert.deepEqual(balanced, []);
});

test('stripping preserves line numbers', () => {
  const source = '/* a\nb\nc */\nclass A { }\n';
  const { code } = stripNonCode(source);
  assert.equal(code.split('\n').length, source.split('\n').length);
});

test('every C# file in the Unity project is structurally sound', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.cs')) files.push(path);
    }
  };
  walk(join(root, 'UnityProjects'));
  assert.ok(files.length >= 20, `expected the Unity project's C# sources, found ${files.length}`);
  const problems = files.flatMap((file) => checkSource(readFileSync(file, 'utf8'), file));
  assert.deepEqual(problems, [], details(problems));
});
