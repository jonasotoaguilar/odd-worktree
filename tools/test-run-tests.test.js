'use strict';
// S1/S3: `run_tests` — the tests a change reaches, executed with the project's own runner. Every seam is injected: no
// case here spawns a process, reads a real manifest or writes a real record.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTests, renderRun } = require('../lib/test-run-tests.js');

const PACKAGE = JSON.stringify({ scripts: { test: 'node --test tools/*.test.js' } });
const TWO_FILES = 'tools/a.test.js\ntools/b.test.js\n';
const SOURCE = "const { test } = require('node:test');\nconst { rate } = require('../lib/money.js');\ntest('rate case', () => { rate(); });\n";

/** The seams: git, the index CLI, the tree, the processes and the record. */
function stubs(plan = {}) {
  const execs = [];
  const manifestReads = [];
  const records = new Map();
  const runGit = async (args) => {
    const joined = args.join(' ');
    if (joined === 'rev-parse --git-common-dir') return { ok: true, stdout: '/clone/.git\n' };
    if (joined.startsWith('diff --name-only')) return { ok: true, stdout: (plan.changed || ['lib/money.js']).join('\0') };
    if (joined === 'ls-files -z --others --exclude-standard') return { ok: true, stdout: '' };
    if (joined === 'ls-files -z') return { ok: true, stdout: (plan.repo === undefined ? [] : plan.repo).join('\0') };
    if (args.includes('-U0')) return { ok: true, stdout: (plan.hunks || {})[args[args.length - 1]] || '@@ -2 +2 @@' };
    return { ok: true, stdout: '' };
  };
  const run = async (args) => {
    if (args[0] === 'node') return { ok: true, stdout: (plan.symbols || {})[args[2]] || '**lib/money.js**\n\n**Symbols**\n- `rate` (function) () — :2\n' };
    if (args[0] === 'impact') {
      // The map reads the reached files off the nodes themselves, so the fixture states them as the index states them.
      const reached = (plan.affected === undefined ? TWO_FILES : plan.affected).split('\n').filter((file) => file.length > 0);
      const nodes = [{ name: 'rate', kind: 'function', filePath: 'lib/money.js' }, ...reached.map((file) => ({ name: 'rateCase', kind: 'function', filePath: file })), { name: 'rateCase', kind: 'function' }];
      return { ok: true, stdout: JSON.stringify({ definitions: [{ affected: nodes }] }) };
    }
    return { ok: false };
  };
  const manifests = new Set(require('../lib/test-runner-detect.js').MANIFESTS);
  const readFile = async (file) => {
    if (file === 'Cargo.toml') return plan.cargo === undefined ? null : plan.cargo;
    if (file === 'go.mod') return plan.go === undefined ? null : plan.go;
    if (file === 'package.json') { manifestReads.push(file); return plan.package === undefined ? PACKAGE : plan.package; }
    if (manifests.has(file)) return null;
    if (file === 'tools/money.test.js') return plan.source === undefined ? SOURCE : plan.source;
    return plan.sources === undefined ? SOURCE : (plan.sources[file] === undefined ? SOURCE : plan.sources[file]);
  };
  const exec = async (argv, project, timeoutMs) => {
    execs.push({ argv, project, timeoutMs });
    const answer = plan.exec === undefined ? { code: 0, stdout: 'ok', stderr: '' } : plan.exec(argv, execs.length);
    return answer;
  };
  const cache = {
    file: '/clone/.git/gentle-ai/test-runner.json',
    read: async () => (plan.record === undefined ? null : plan.record),
    write: async (file, record) => { records.set(file, record); return true; },
  };
  return { runGit, run, readFile, exec, cache, execs, manifestReads, records };
}

test('S1: it asks changed_tests once and runs one process per test file', async () => {
  const seam = stubs();
  const answer = await runTests({ project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.equal(answer.runner, 'node-test');
  assert.deepEqual(answer.files.map((entry) => entry.path), ['tools/a.test.js', 'tools/b.test.js']);
  assert.deepEqual(seam.execs.map((entry) => entry.argv), [
    ['node', '--test', 'tools/a.test.js'],
    ['node', '--test', 'tools/b.test.js'],
  ]);
  assert.equal(seam.execs[0].project, '/repo');
});

test('S3: the only selected case is filtered in its one process, escaped for a regex filter', async () => {
  const source = "const { rate } = require('../lib/money.js');\ntest('rate (case)', () => { rate(); });\ntest('other', () => {});\n";
  const seam = stubs({ affected: 'tools/money.test.js\n', source });
  const answer = await runTests({ mode: 'cases', project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.deepEqual(seam.execs[0].argv, ['node', '--test', '--test-name-pattern', 'rate \\(case\\)', 'tools/money.test.js'], 'one process for the one selected case');
});

test('S3: two selected cases of one file still travel in ONE process', async () => {
  const source = "const { rate, other } = require('../lib/money.js');\ntest('first case', () => { rate(); });\ntest('second case', () => { rate(); });\ntest('third case', () => { other(); });\n";
  const seam = stubs({ affected: 'tools/money.test.js\n', source });
  const answer = await runTests({ project: '/repo', ...seam });
  assert.equal(seam.execs.length, 1, 'one start, both filters, and the third case never runs');
  assert.deepEqual(seam.execs[0].argv, ['node', '--test', '--test-name-pattern', 'first case', '--test-name-pattern', 'second case', 'tools/money.test.js']);
  assert.equal(answer.summary.files, 1);
});

test('S3: cargo runs the test target named by the file, because Rust has no title to filter by', async () => {
  const seam = stubs({ package: '[package]\nname = "x"\n', affected: 'crates/core/tests/catalog.rs\n' });
  const known = new Set(require('../lib/test-runner-detect.js').MANIFESTS);
  seam.readFile = async (file) => (file === 'Cargo.toml' ? '[package]\nname = "x"\n' : known.has(file) ? null : SOURCE);
  const answer = await runTests({ project: '/repo', ...seam });
  assert.equal(answer.runner, 'cargo');
  assert.deepEqual(seam.execs[0].argv, ['cargo', 'test', '--test', 'catalog']);
});

test('S3: go runs the package of the test file', async () => {
  const seam = stubs({ affected: 'pkg/foo/foo_test.go\n' });
  seam.readFile = async (file) => (file === 'go.mod' ? 'module x\n' : ['Cargo.toml', 'package.json', 'pyproject.toml'].includes(file) ? null : SOURCE);
  const answer = await runTests({ project: '/repo', ...seam });
  assert.equal(answer.runner, 'go-test');
  assert.deepEqual(seam.execs[0].argv, ['go', 'test', './pkg/foo']);
});

test('S3: a source file whose name mentions tests is never executed', async () => {
  const seam = stubs({ affected: 'lib/changed-tests.js\ntools/a.test.js\n' });
  const answer = await runTests({ project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.files.map((entry) => entry.path), ['tools/a.test.js']);
  assert.equal(seam.execs.length, 1, 'one process, for the one test file');
});

test('S3: a failing test is reported as a failure and never re-detects the runner', async () => {
  const seam = stubs({ exec: () => ({ code: 1, stdout: '✖ rate case', stderr: '' }) });
  const answer = await runTests({ project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.equal(answer.files[0].status, 'fail');
  assert.equal(answer.summary.fail, 2);
  assert.deepEqual(seam.manifestReads, ['package.json'], 'the runner was read once and kept');
});

test('S2: a broken runner is detected again once, and the run retries with the new command', async () => {
  let detections = 0;
  const seam = stubs({ exec: (argv, count) => (count <= 2 ? { code: 127, stdout: '', stderr: 'node: not found' } : { code: 0, stdout: 'ok', stderr: '' }) });
  const readFile = seam.readFile;
  seam.readFile = async (file) => { if (file === 'package.json') detections++; return readFile(file); };
  const answer = await runTests({ project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.equal(detections, 2, 'detected once, then once more after the broken run');
  assert.equal(seam.execs.length, 4, 'two targets, then those two once more');
  assert.equal(answer.files.filter((entry) => entry.status === 'pass').length, 2);
});

test('S2: the record one call writes is reused by the next, which writes nothing', async () => {
  let stored = null;
  let writes = 0;
  const seam = stubs();
  seam.cache = { file: '/clone/.git/gentle-ai/test-runner.json', read: async () => stored, write: async (file, record) => { stored = record; writes++; return true; } };
  await runTests({ project: '/repo', ...seam });
  assert.equal(writes, 1, 'the first detection is written back');
  assert.equal(stored.runner, 'node-test');
  await runTests({ project: '/repo', ...seam });
  assert.equal(writes, 1, 'a record the project still matches is not written again');
});

test('S2: a record an older table wrote is not reused, so a new runner is picked up without a parameter', async () => {
  const stale = { status: 'identified', runner: 'cargo', fingerprint: 'x', command: ['cargo', 'test'] };
  const seam = stubs({ record: stale });
  const answer = await runTests({ project: '/repo', ...seam });
  assert.equal(answer.runner, 'node-test', 'the record had no version, so it is not current');
});

test('S2: a tree that declares no runner answers one reason instead of running anything', async () => {
  const seam = stubs();
  seam.readFile = async () => null;
  assert.deepEqual(await runTests({ project: '/repo', ...seam }), { ok: false, reason: 'unidentified', detail: null });
  assert.deepEqual(seam.execs, []);
});

test('S1: a change no test reaches runs nothing and says so', async () => {
  const seam = stubs({ affected: '' });
  assert.deepEqual(await runTests({ project: '/repo', ...seam }), { ok: false, reason: 'nothing-to-run' });
  assert.deepEqual(seam.execs, []);
});

test('S1: a failure of the test map is passed on as its own reason', async () => {
  const seam = stubs();
  seam.run = async () => ({ ok: false });
  assert.deepEqual(await runTests({ project: '/repo', ...seam }), { ok: false, reason: 'run' });
});

test('S3: cargo batches every target into one run, because each invocation pays the build check again', async () => {
  const seam = stubs({ affected: 'crates/core/tests/a.rs\ncrates/core/tests/b.rs\n' });
  seam.readFile = async (file) => (file === 'Cargo.toml' ? '[package]\n' : ['go.mod', 'package.json', 'pyproject.toml'].includes(file) ? null : SOURCE);
  const answer = await runTests({ project: '/repo', ...seam });
  assert.deepEqual(seam.execs.map((entry) => entry.argv), [['cargo', 'test', '--test', 'a', '--test', 'b']], 'one process, both targets');
  assert.equal(answer.summary.targets, 2);
  assert.match(renderRun(answer), /2 test targets, one run/);
});

test('S3: go batches every package into one run too', async () => {
  const seam = stubs({ affected: 'pkg/a/a_test.go\npkg/b/b_test.go\n' });
  seam.readFile = async (file) => (file === 'go.mod' ? 'module x\n' : ['Cargo.toml', 'package.json', 'pyproject.toml'].includes(file) ? null : SOURCE);
  await runTests({ project: '/repo', ...seam });
  assert.deepEqual(seam.execs.map((entry) => entry.argv), [['go', 'test', './pkg/a', './pkg/b']]);
});

test('S3: the report reads as the runner, the files and one summary line', async () => {
  const seam = stubs({ exec: () => ({ code: 0, stdout: 'ok', stderr: '' }) });
  const answer = await runTests({ project: '/repo', ...seam });
  const text = renderRun(answer);
  assert.match(text, /runner: node-test/);
  assert.match(text, /PASS tools\/a\.test\.js/);
  assert.match(text, /2 archivos|2 files/);
});

test('S3: concurrency never runs more processes at once than it was told', async () => {
  let inFlight = 0;
  let peak = 0;
  const seam = stubs({ affected: ['a.test.js', 'b.test.js', 'c.test.js', 'd.test.js'].map((name) => `tools/${name}`).join('\n') + '\n' });
  seam.exec = async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight--;
    return { code: 0, stdout: 'ok', stderr: '' };
  };
  await runTests({ concurrency: 2, project: '/repo', ...seam });
  assert.ok(peak <= 2, `peak was ${peak}`);
});

test('S5: refresh detects again instead of reading the record', async () => {
  let reads = 0;
  const seam = stubs();
  seam.cache = { file: '/clone/.git/gentle-ai/test-runner.json', read: async () => { reads++; return null; }, write: async () => true };
  const answer = await runTests({ refresh: true, project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.equal(reads, 0, 'the cached record was never read');
});

test('S4: the summary names the command each target really ran', async () => {
  const seam = stubs();
  const text = renderRun(await runTests({ project: '/repo', ...seam }));
  assert.match(text, /PASS tools\/a\.test\.js · node --test tools\/a\.test\.js/);
  assert.match(text, /PASS tools\/b\.test\.js · node --test tools\/b\.test\.js/);
});

test('S4: a long case list and its command stay one readable line', () => {
  const many = Array.from({ length: 31 }, (_, at) => ({ line: at + 1, title: `a fairly long case title number ${at}`, suites: [] }));
  const text = renderRun({
    ok: true,
    runner: 'node-test',
    detectedFrom: 'package.json#scripts.test',
    command: ['node', '--test'],
    changed: ['lib/x.js'],
    files: [{ path: 'tools/x.test.js', targets: null, title: many.map((one) => one.title).join(' | '), command: ['node', '--test'].concat(many.flatMap((one) => ['--test-name-pattern', one.title]), ['tools/x.test.js']), status: 'pass', code: 0, broken: false, output: '' }],
    summary: { files: 1, pass: 1, fail: 0 },
  });
  for (const line of text.split('\n')) assert.ok(line.length <= 160, `bounded: ${line.length} chars`);
  assert.match(text, /tools\/x\.test\.js/);
  assert.match(text, /node --test/);
  assert.match(text, /\+30 more|\u2026/, 'what was elided is stated');
});

test('S8: an unattributed change runs nothing, and says the runner would run its targets', async () => {
  // The map widened to the runner's targets because the graph attributed nothing. Running them would turn an index gap
  // into a suite result for a change nobody attributed, so the run states the fact and stops.
  const seam = stubs({ affected: '', repo: ['crates/x/tests/a.rs', 'crates/x/tests/b.rs'] });
  seam.run = async (args) => (args[0] === 'node' ? { ok: true, stdout: '' } : { ok: true, stdout: '' });
  seam.readFile = async (file) => (file === 'Cargo.toml' ? '[package]\nname = "x"\n' : null);
  const answer = await runTests({ project: '/repo', ...seam });
  assert.equal(answer.ok, false);
  assert.equal(answer.reason, 'unattributed');
  assert.equal(answer.declared, 2);
  assert.equal(seam.execs.length, 0, 'nothing ran');
  assert.match(renderRun(answer), /attributed no test/i);
  assert.match(renderRun(answer), /declares 2 test files/);
});
