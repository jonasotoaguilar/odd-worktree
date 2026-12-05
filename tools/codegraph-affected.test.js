'use strict';
// S1/S2: `affected_tests` — the test files a change reaches — as a value with no daemon and no MCP surface behind it.
// The CLI is a seam: every case here runs the module alone, and the native tool's own wiring is the other suite's.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { affectedTests, AFFECTED_ARGS, AFFECTED_TIMEOUT_MS } = require('../lib/codegraph-affected.js');

/** A run that records its call and answers the bytes the CLI would have printed. */
function recorder(answer = { ok: true, stdout: '' }) {
  const calls = [];
  const run = async (args, project, timeoutMs, options) => {
    calls.push({ args, project, timeoutMs, options });
    return answer;
  };
  return { run, calls };
}

test('S1: the file list travels through stdin, the project as its own flag, and the quiet output is asked for', async () => {
  const { run, calls } = recorder({ ok: true, stdout: 'tools/a.test.js\ntools/b.test.js\n' });
  const result = await affectedTests({ files: ['lib/a.js', 'lib/b.js'], project: '/work/repo', run });
  assert.deepEqual(result, { ok: true, files: ['tools/a.test.js', 'tools/b.test.js'] });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, AFFECTED_ARGS);
  assert.equal(calls[0].project, '/work/repo');
  assert.equal(calls[0].options.projectFlag, true, 'the positionals of this command are the files, so the project rides `-p`');
  assert.equal(calls[0].options.stdin, 'lib/a.js\nlib/b.js\n', 'one path per line, ended by a newline');
  assert.equal(calls[0].timeoutMs, AFFECTED_TIMEOUT_MS);
});

test('S2: an answer with no test file is an empty list, never a failure', async () => {
  const { run } = recorder({ ok: true, stdout: '' });
  assert.deepEqual(await affectedTests({ files: ['docs/reference.md'], run }), { ok: true, files: [] });
  const blank = recorder({ ok: true, stdout: '\n  \n' });
  assert.deepEqual(await affectedTests({ files: ['docs/reference.md'], run: blank.run }), { ok: true, files: [] });
});

test('S1: a run that failed reports it, and never throws', async () => {
  const failed = recorder({ ok: false, stdout: '' });
  assert.deepEqual(await affectedTests({ files: ['lib/a.js'], run: failed.run }), { ok: false, reason: 'run' });
  const rejected = async () => {
    throw new Error('boom');
  };
  await assert.rejects(() => affectedTests({ files: ['lib/a.js'], run: rejected }), /boom/);
});

test('S1: no usable file list runs nothing at all', async () => {
  for (const files of [undefined, [], ['', '  '], 'lib/a.js', [1, 2]]) {
    const { run, calls } = recorder();
    const result = await affectedTests({ files, run });
    assert.deepEqual(result, { ok: false, reason: 'no-files' }, JSON.stringify(files));
    assert.deepEqual(calls, [], `${JSON.stringify(files)}: nothing is spawned`);
  }
});

test('S1: the paths are cleaned of the CLI decoration and of duplicate or empty lines', async () => {
  const { run } = recorder({ ok: true, stdout: 'tools/a.test.js\n\ntools/a.test.js\n  tools/b.test.js  \n' });
  assert.deepEqual(await affectedTests({ files: ['lib/a.js'], run }), { ok: true, files: ['tools/a.test.js', 'tools/b.test.js'] });
});

test('S1: a caller can bound the run smaller than the default', async () => {
  const { run, calls } = recorder();
  await affectedTests({ files: ['lib/a.js'], run, timeoutMs: 2_000 });
  assert.equal(calls[0].timeoutMs, 2_000);
  const fallback = recorder();
  await affectedTests({ files: ['lib/a.js'], run: fallback.run, timeoutMs: -1 });
  assert.equal(fallback.calls[0].timeoutMs, AFFECTED_TIMEOUT_MS, 'a nonsense bound falls back to the default');
});

test('S1: the default project is the process directory, so a session without one still asks something real', async () => {
  const { run, calls } = recorder();
  await affectedTests({ files: ['lib/a.js'], run });
  assert.equal(calls[0].project, process.cwd());
});

test('S1: the module owns no filesystem of its own and needs no index', () => {
  // The CLI answers from the index it is given; nothing here reads a `.codegraph` directory or a project file first.
  const source = require('node:fs').readFileSync(path.join(__dirname, '..', 'lib', 'codegraph-affected.js'), 'utf8');
  assert.doesNotMatch(source, /\.codegraph/);
  assert.doesNotMatch(source, /readdirSync|readFileSync/);
  assert.ok(os.tmpdir().length > 0);
});
