'use strict';
// A test marked `todo` still RUNS on Node 26, and an assertion that fails inside it is printed as a
// diff but counted as `todo`: the run reports `fail 0` and exits 0. A deferred check written that way
// hid a merge confirmed blind at 24 columns behind a green suite.
//
// Reading the source for `.todo(` cannot close this: the same hazard is spelled `{ todo: true }`,
// `{ 'todo': x }`, a shared options variable, an alias, and more. The runner knows what it reported,
// so `scripts/no-todo-reporter.mjs` fails the run when any test is reported as todo, however it was
// written. This test runs a real `node --test` over scratch files to prove exactly that.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const REPORTER = path.join(ROOT, 'scripts', 'no-todo-reporter.mjs');

/** One scratch test file, run by a real `node --test` with the reporter, outside this run's context. */
function runWith(source, extension = 'js') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-todo-reporter-'));
  try {
    const file = path.join(dir, `case.test.${extension}`);
    fs.writeFileSync(file, source);
    // Inside `node --test` this variable makes a nested `node --test` act as a child and skip its reporters.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(
      process.execPath,
      ['--test', '--test-reporter=spec', '--test-reporter-destination=stdout',
        `--test-reporter=${REPORTER}`, '--test-reporter-destination=stderr', file],
      { encoding: 'utf8', env },
    );
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, out: `${result.stdout}\n${result.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const HEAD = "const { test } = require('node:test');\n";

test('a test that carries a todo option fails the run, and its failure is not what hides it', () => {
  const { status, out } = runWith(`${HEAD}test('deferred check', { todo: true }, () => { throw new Error('hidden'); });\n`);
  assert.equal(status, 1, out);
  assert.match(out, /deferred check/);
  assert.match(out, /reported as todo/);
});

test('every spelling of a todo fails the run, because the runner is asked, not the source', () => {
  const spellings = [
    "test.todo('dot', () => { throw new Error('hidden'); });",
    "test('quoted key', { 'todo': 'why' }, () => { throw new Error('hidden'); });",
    "const todo = true; test('shorthand', { todo }, () => { throw new Error('hidden'); });",
    "const opts = { todo: true }; test('variable', opts, () => { throw new Error('hidden'); });",
    "const t = test; t.todo('alias', () => { throw new Error('hidden'); });",
    "test.todo('a note with no body');",
  ];
  for (const spelling of spellings) {
    const { status, out } = runWith(HEAD + spelling + '\n');
    assert.equal(status, 1, `${spelling}\n${out}`);
  }
});

test('a suite with no todo, and with a skipped test, still passes', () => {
  const { status, out } = runWith(`${HEAD}test('fine', () => {});\ntest('later', { skip: 'a reason' }, () => {});\n`);
  assert.equal(status, 0, out);
});

test('the verdict goes to stderr for every file type and nested test, and stdout keeps the runner totals', () => {
  for (const [extension, body] of [
    ['mjs', "test.todo.call(test, 'call', () => {});"],
    ['ts', "describe('suite', () => it.todo('nested it'));"],
    ['mts', "test('parent', async (t) => { await t.test('child', { todo: true }, () => {}); });"],
  ]) {
    const result = runWith(`import { test, describe, it } from 'node:test';\n${body}\n`, extension);
    assert.equal(result.status, 1, `${extension}\n${result.out}`);
    assert.match(result.stdout, /\btodo 1\b/);
    assert.doesNotMatch(result.stdout, /reported as todo/);
    assert.match(result.stderr, /1 test\(s\) reported as todo/);
  }
});

test('an ordinary failing test is still printed by the spec reporter and does not read as a todo', () => {
  const result = runWith(`${HEAD}test('ordinary', () => { throw new Error('failure sentinel'); });\n`);
  assert.equal(result.status, 1, result.out);
  assert.match(result.stdout, /failure sentinel/);
  assert.match(result.stdout, /\bfail 1\b/);
  assert.doesNotMatch(result.stderr, /reported as todo/);
});
