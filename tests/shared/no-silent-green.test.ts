'use strict';
// `test.todo(name, fn)` runs its body on Node 26, and an assertion that fails inside it is printed
// as a full diff but counted as `todo`: the run reports `fail 0` and exits 0. A deferred check
// written that way hid a real defect (a merge confirmed blind at 24 columns) behind a green suite.
//
// A deferred check is either a real test or `test.skip` (reported as skipped, never as passed or
// failed). `test.todo(name)` with no body is only a note and stays allowed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const TODO_CALL = /\b(?:test|it|describe|suite)(?:\s*\.\s*todo|\s*\[\s*['"]todo['"]\s*\])\s*\(/g;

/** Index just past the string literal that starts at `from`, or -1 when the argument is not one. */
function endOfStringLiteral(source, from) {
  const quote = source[from];
  if (quote !== "'" && quote !== '"' && quote !== '`') return -1;
  for (let at = from + 1; at < source.length; at += 1) {
    // An interpolation can hold a quote of its own, so where the name ends cannot be read reliably.
    if (quote === '`' && source.startsWith('${', at)) return -1;
    if (source[at] === '\\') {
      at += 1;
    } else if (source[at] === quote) {
      return at + 1;
    }
  }
  return -1;
}

/** Index of the first character at or after `from` that is neither whitespace nor part of a comment. */
function skipTrivia(source, from) {
  let at = from;
  for (;;) {
    while (/\s/.test(source[at] ?? '')) at += 1;
    if (source.startsWith('//', at)) {
      const end = source.indexOf('\n', at);
      at = end === -1 ? source.length : end + 1;
    } else if (source.startsWith('/*', at)) {
      const end = source.indexOf('*/', at + 2);
      at = end === -1 ? source.length : end + 2;
    } else {
      return at;
    }
  }
}

const TEST_CALL = /\b(?:test|it|describe|suite)\s*\(/g;

/** Index just past the `{ … }` that starts at `from`, matching its braces, or -1 when it is not one. */
function endOfObjectLiteral(source, from) {
  if (source[from] !== '{') return -1;
  let depth = 0;
  for (let at = from; at < source.length; at += 1) {
    if (source[at] === '{') depth += 1;
    else if (source[at] === '}' && --depth === 0) return at + 1;
  }
  return -1;
}

/** The 1-based lines of `test('name', { …, todo: … }, fn)`: the options spelling of the same hazard. */
function todoOptionCalls(source) {
  const lines = [];
  for (const call of source.matchAll(TEST_CALL)) {
    const at = skipTrivia(source, call.index + call[0].length);
    const nameEnd = endOfStringLiteral(source, at);
    if (nameEnd === -1) continue;
    const comma = skipTrivia(source, nameEnd);
    if (source[comma] !== ',') continue;
    const options = skipTrivia(source, comma + 1);
    const end = endOfObjectLiteral(source, options);
    if (end !== -1 && /\btodo\s*:/.test(source.slice(options, end))) {
      lines.push(source.slice(0, call.index).split('\n').length);
    }
  }
  return lines;
}

/** The 1-based lines where a todo is given a body: `.todo(name, fn)` or `{ todo }` in the options. */
function todoCallsWithBody(source) {
  const lines = [...todoOptionCalls(source)];
  for (const call of source.matchAll(TODO_CALL)) {
    const at = skipTrivia(source, call.index + call[0].length);
    const end = endOfStringLiteral(source, at);
    // A name that is not a plain literal cannot be proven body-less, so it is refused too.
    const after = skipTrivia(source, end === -1 ? at : end);
    if (end === -1 || source[after] === ',') {
      lines.push(source.slice(0, call.index).split('\n').length);
    }
  }
  return lines.sort((a, b) => a - b);
}

function testSources(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') found.push(...testSources(file));
    } else if (/\.test\.(?:ts|mts|js|mjs)$/.test(entry.name)) {
      found.push(file);
    }
  }
  return found;
}

test('the scanner flags a todo that carries a body and lets a bare note through', () => {
  assert.deepEqual(todoCallsWithBody("test.todo('later', () => { assert.fail(); });"), [1]);
  assert.deepEqual(todoCallsWithBody('x\nit.todo(\n  "later: it\\"s", async () => {});'), [2]);
  assert.deepEqual(todoCallsWithBody('test.todo(name, () => {});'), [1], 'an unreadable name is refused');
  assert.deepEqual(todoCallsWithBody("test.todo('later');"), []);
  // A comment between the name and the body is not a way past the guard.
  assert.deepEqual(todoCallsWithBody("test.todo('x' /* reason */, () => { throw Error('hidden'); });"), [1]);
  assert.deepEqual(todoCallsWithBody("test.todo('x' // reason\n, () => {});"), [1]);
  assert.deepEqual(todoCallsWithBody("test.todo('x' /* just a note */);"), [], 'a comment alone is still only a note');
  // Other spellings of the same call, and a name whose end cannot be read reliably, are refused too.
  assert.deepEqual(todoCallsWithBody("test['todo']('x', () => {});"), [1]);
  assert.deepEqual(todoCallsWithBody('test.todo(`name ${`nested`}`, () => {});'), [1]);
  assert.deepEqual(todoCallsWithBody("test .todo('x', () => { throw Error('hidden'); });"), [1], 'space before the dot');
  // The options-object spelling runs the body and counts its failure as todo, exactly like `.todo(`.
  assert.deepEqual(todoCallsWithBody("test('options', { todo: true }, () => { throw Error('hidden'); });"), [1]);
  assert.deepEqual(todoCallsWithBody("it('with a reason', { skip: 'later', todo: 'why' }, async () => {});"), [1]);
  assert.deepEqual(todoCallsWithBody("test('x', { skip: true }, () => {});"), [], 'other options are fine');
  assert.deepEqual(todoCallsWithBody("test('x', () => { const options = { todo: 1 }; });"), [], 'a todo key inside a body is data');
  assert.deepEqual(todoCallsWithBody("test('a', () => { const todo = 1; });"), []);
});

test('no suite carries a test.todo with a body, so a failing check cannot report as green', () => {
  const offenders = [];
  for (const file of testSources(path.join(__dirname, '..'))) {
    // This file's own samples spell `.todo(` inside strings.
    if (file === __filename) continue;
    for (const line of todoCallsWithBody(fs.readFileSync(file, 'utf8'))) {
      offenders.push(`${path.relative(path.join(__dirname, '..', '..'), file)}:${line}`);
    }
  }
  assert.deepEqual(offenders, [], 'turn each into a real test, or into test.skip with the reason');
});
