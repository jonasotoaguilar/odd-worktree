'use strict';
// S1/S2/S3: `changed_tests` — the tests a change reaches, from the diff itself. Every seam is injected: no case here
// spawns git or the index CLI, or reads a real file.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { changedTests, renderChangedTests } = require('../lib/codegraph-changed-tests.js');

const SYMBOLS = '**lib/money.js** — 3 symbols\n\n**Symbols**\n- `rate` (function) (value) — :2\n- `price` (function) (base) — :6\n- `unrelated` (function) (x) — :9\n';
const IMPACT = JSON.stringify({ symbol: 'rate', definitions: [{ affected: [{ name: 'rate', kind: 'function' }, { name: 'price', kind: 'function' }, { name: 'money.js', kind: 'file' }] }] });

/** The three seams, answering by what the call asked for. */
function stubs(plan = {}) {
  const git = [];
  const codegraph = [];
  const reads = [];
  const runGit = async (args) => {
    git.push(args);
    const joined = args.join(' ');
    if (joined === 'diff --name-only -z HEAD' || /^diff --name-only -z .+\.\.\.HEAD$/.test(joined)) {
      return { ok: true, stdout: (plan.changed || []).join('\0') };
    }
    if (joined === 'ls-files -z --others --exclude-standard') return { ok: true, stdout: (plan.untracked || []).join('\0') };
    const file = args[args.length - 1];
    if (args.includes('-U0')) return { ok: true, stdout: (plan.hunks || {})[file] || '' };
    return { ok: true, stdout: '' };
  };
  const run = async (args, project, timeoutMs, options) => {
    codegraph.push({ args, options });
    if (args[0] === 'affected') return { ok: true, stdout: plan.affected || '' };
    if (args[0] === 'node') return { ok: true, stdout: (plan.symbols || {})[args[2]] || SYMBOLS };
    if (args[0] === 'impact') return { ok: true, stdout: (plan.impact || {})[args[1]] || IMPACT };
    return { ok: false };
  };
  const readFile = async (file) => {
    reads.push(file);
    return (plan.sources || {})[file] || '';
  };
  return { runGit, run, readFile, git, codegraph, reads };
}

const TWO_CASES = "const { rate, unrelated } = require('../lib/money.js');\ntest('rate case', () => {\n  rate();\n});\ntest('other case', () => {\n  unrelated();\n});\n";

test('S1: with no files it reads the diff, then asks the index once with the whole list', async () => {
  const seam = stubs({ changed: ['lib/money.js'], untracked: [], affected: 'tools/money.test.js\n', hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.changed, ['lib/money.js']);
  assert.deepEqual(answer.files, ['tools/money.test.js']);
  assert.deepEqual(seam.git[0], ['diff', '--name-only', '-z', 'HEAD']);
  assert.deepEqual(seam.git[1], ['ls-files', '-z', '--others', '--exclude-standard']);
  const asked = seam.codegraph.find((call) => call.args[0] === 'affected');
  assert.equal(asked.options.stdin, 'lib/money.js\n');
});

test('S1: given files are the change, and git is never asked for the list', async () => {
  const seam = stubs({ affected: 'tools/money.test.js\n', hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' } });
  const answer = await changedTests({ files: ['lib/money.js'], project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.changed, ['lib/money.js']);
  assert.ok(!seam.git.some((args) => args[0] === 'diff' && args.includes('--name-only')), 'no list call');
  assert.ok(!seam.git.some((args) => args[0] === 'ls-files'), 'and no untracked call');
});

test('S1: base asks base...HEAD and never lists untracked files', async () => {
  const seam = stubs({ changed: ['lib/money.js'], affected: '', hunks: {} });
  await changedTests({ base: 'main', project: '/repo', ...seam });
  assert.deepEqual(seam.git[0], ['diff', '--name-only', '-z', 'main...HEAD']);
  assert.ok(!seam.git.some((args) => args[0] === 'ls-files'));
});

test('S1: a path repeated in the diff is asked once and answered once', async () => {
  const seam = stubs({ changed: ['lib/money.js', 'lib/money.js'], untracked: ['lib/money.js'], affected: 'tools/money.test.js\ntools/money.test.js\n', hunks: {} });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.changed, ['lib/money.js']);
  assert.deepEqual(answer.files, ['tools/money.test.js']);
  const asked = seam.codegraph.find((call) => call.args[0] === 'affected');
  assert.equal(asked.options.stdin, 'lib/money.js\n');
});

test('S1: nothing changed answers empty lists and asks the index nothing', async () => {
  const seam = stubs({ changed: [], untracked: [] });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer, { ok: true, changed: [], files: [], cases: {} });
  assert.ok(!seam.codegraph.some((call) => call.args[0] === 'affected'));
});

test('S1: no files and no git answers one reason instead of throwing', async () => {
  const seam = stubs();
  seam.runGit = async () => ({ ok: false, stdout: '' });
  assert.deepEqual(await changedTests({ project: '/repo', ...seam }), { ok: false, reason: 'no-git' });
});

test('S1: a base that does not resolve is its own reason, not a missing checkout', async () => {
  const seam = stubs();
  seam.runGit = async () => ({ ok: false, stdout: '' });
  assert.deepEqual(await changedTests({ base: 'nope', project: '/repo', ...seam }), { ok: false, reason: 'bad-base' });
});

test('S1: a run the index did not answer is one reason, never a throw', async () => {
  const seam = stubs({ changed: ['lib/money.js'], hunks: {} });
  seam.run = async () => ({ ok: false });
  assert.deepEqual(await changedTests({ project: '/repo', ...seam }), { ok: false, reason: 'run' });
});

test('S2: cases: false answers the files only and reads no test file', async () => {
  const seam = stubs({ changed: ['lib/money.js'], affected: 'tools/money.test.js\n', hunks: {}, sources: { 'tools/money.test.js': TWO_CASES } });
  const answer = await changedTests({ cases: false, project: '/repo', ...seam });
  assert.deepEqual(answer.files, ['tools/money.test.js']);
  assert.deepEqual(answer.cases, {});
  assert.deepEqual(seam.reads, []);
});

test('S2: only the case that calls the changed symbol is reported', async () => {
  const seam = stubs({ changed: ['lib/money.js'], affected: 'tools/money.test.js\n', hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' }, sources: { 'tools/money.test.js': TWO_CASES } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.cases['tools/money.test.js'].mode, 'cases');
  assert.deepEqual(answer.cases['tools/money.test.js'].entries.map((entry) => entry.title), ['rate case']);
  assert.match(renderChangedTests(answer), /rate case/);
  assert.doesNotMatch(renderChangedTests(answer), /other case/);
});

test('S2: a change that reaches every case answers the file, not a list', async () => {
  const both = "const { rate } = require('../lib/money.js');\ntest('one', () => {\n  rate();\n});\ntest('two', () => {\n  rate();\n});\n";
  const seam = stubs({ changed: ['lib/money.js'], affected: 'tools/money.test.js\n', hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' }, sources: { 'tools/money.test.js': both } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.cases['tools/money.test.js'].mode, 'all');
  assert.match(renderChangedTests(answer), /\(all\)/);
});

test('S3: a changed test file is attributed by its own changed lines', async () => {
  const seam = stubs({ changed: ['tools/money.test.js'], affected: 'tools/money.test.js\n', hunks: { 'tools/money.test.js': '@@ -5,2 +5,2 @@ test(\'other case\'' }, sources: { 'tools/money.test.js': TWO_CASES } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.cases['tools/money.test.js'].entries.map((entry) => entry.title), ['other case']);
});

test('S3: a changed line outside every case belongs to the whole file', async () => {
  const seam = stubs({ changed: ['tools/money.test.js'], affected: 'tools/money.test.js\n', hunks: { 'tools/money.test.js': '@@ -1 +1 @@' }, sources: { 'tools/money.test.js': TWO_CASES } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.cases['tools/money.test.js'].mode, 'all');
});

test('S2: depth is the knob for a chain the default cannot reach', async () => {
  const source = "const { deepest, other } = require('../lib/deep.js');\ntest('deep case', () => { deepest(); });\ntest('shallow case', () => { other(); });\n";
  const symbols = '**lib/deep.js** — 1 symbol\n\n**Symbols**\n- `top` (function) () — :2\n';
  const seam = () => {
    const built = stubs({ changed: ['lib/deep.js'], affected: 'tools/deep.test.js\n', hunks: { 'lib/deep.js': '@@ -2 +2 @@ function top() {' }, sources: { 'tools/deep.test.js': source } });
    built.run = async (args) => {
      if (args[0] === 'affected') return { ok: true, stdout: 'tools/deep.test.js\n' };
      if (args[0] === 'node') return { ok: true, stdout: symbols };
      if (args[0] === 'impact') {
        const depth = Number(args[args.indexOf('-d') + 1]);
        const reached = depth >= 8 ? [{ name: 'deepest', kind: 'function' }] : [{ name: 'other', kind: 'function' }];
        return { ok: true, stdout: JSON.stringify({ definitions: [{ affected: reached }] }) };
      }
      return { ok: false };
    };
    return built;
  };
  const shallow = await changedTests({ files: ['lib/deep.js'], project: '/repo', ...seam() });
  assert.deepEqual(shallow.cases['tools/deep.test.js'].entries.map((one) => one.title), ['shallow case'], 'the default depth cannot see the deep case');
  const deep = await changedTests({ files: ['lib/deep.js'], depth: 8, project: '/repo', ...seam() });
  assert.deepEqual(deep.cases['tools/deep.test.js'].entries.map((one) => one.title), ['deep case'], 'a deeper depth reaches it');
});

test('S2: a test file whose cases cannot be read is marked partial, never silently whole', async () => {
  const generated = "const { rate } = require('../lib/money.js');\nfor (const name of ['a', 'b']) {\n  test(name, () => { rate(); });\n}\n";
  const seam = stubs({ changed: ['lib/money.js'], affected: 'tools/money.test.js\n', hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' }, sources: { 'tools/money.test.js': generated } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.cases['tools/money.test.js'].mode, 'partial');
  assert.equal(answer.cases['tools/money.test.js'].unreadable, 1);
  assert.match(renderChangedTests(answer), /partial: 1 unresolved/);
});
