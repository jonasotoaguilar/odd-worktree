'use strict';
// S1/S2/S3: `changed_tests` — the tests a change reaches, from the diff itself. The reach is ONE traversal: the touched
// symbols of every changed file, and the nodes `impact -j` answers for them, which carry the file each node lives in.
// What counts as a test is the runner table's decision, never the index's. Every seam is injected: no case here spawns
// git or the index CLI, or reads a real file.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const nodePath = require('node:path');
const { changedTests, renderChangedTests } = require('../../lib/codegraph/codegraph-changed-tests.ts');
const { MANIFESTS } = require('../../lib/testrunner/test-runner-detect.ts');

const SYMBOLS = '**lib/money.js** — 3 symbols\n\n**Symbols**\n- `rate` (function) (value) — :2\n- `price` (function) (base) — :6\n- `unrelated` (function) (x) — :9\n';
const PACKAGE = JSON.stringify({ scripts: { test: 'node --test tools/*.test.js' } });
/** One `impact -j` answer: the nodes the change reaches, each with the file it lives in. */
const impact = (nodes) => JSON.stringify({ definitions: [{ affected: nodes }] });
const MONEY = impact([
  { name: 'rate', kind: 'function', filePath: 'lib/money.js' },
  { name: 'rateCase', kind: 'function', filePath: 'tools/money.test.js' },
]);
const TWO_CASES = "const { rate, unrelated } = require('../../lib/money.js');\ntest('rate case', () => {\n  rate();\n});\ntest('other case', () => {\n  unrelated();\n});\n";

/** The three seams, answering by what the call asked for. */
function stubs(plan: any = {}) {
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
    if (joined === 'ls-files -z') return { ok: true, stdout: (plan.repo === undefined ? [] : plan.repo).join('\0') };
    if (args.includes('-U0')) return { ok: true, stdout: (plan.hunks || {})[args[args.length - 1]] || '' };
    return { ok: true, stdout: '' };
  };
  const run = async (args) => {
    codegraph.push({ args });
    if (args[0] === 'node') {
      if (Array.isArray(plan.failing) && plan.failing.includes(args[2])) return { ok: false };
      return { ok: true, stdout: (plan.symbols || {})[args[2]] || SYMBOLS };
    }
    if (args[0] === 'impact') {
      if (Array.isArray(plan.failingImpact) && plan.failingImpact.includes(args[1])) return { ok: false };
      return { ok: true, stdout: (plan.impact || {})[args[1]] || MONEY };
    }
    return { ok: false };
  };
  const readFile = async (file) => {
    reads.push(file);
    if (MANIFESTS.includes(file)) return (plan.manifests || {})[file] || null;
    return (plan.sources || {})[file] || '';
  };
  return { runGit, run, readFile, git, codegraph, reads };
}

const seeded = (seam) => seam.codegraph.filter((call) => call.args[0] === 'impact');

test('S1: with no files it reads the diff, then seeds only the symbols the change touched', async () => {
  const seam = stubs({ changed: ['lib/money.js'], hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.changed, ['lib/money.js']);
  assert.deepEqual(answer.files, ['tools/money.test.js']);
  assert.deepEqual(seam.git[0], ['diff', '--name-only', '-z', 'HEAD']);
  assert.deepEqual(seam.git[1], ['ls-files', '-z', '--others', '--exclude-standard']);
  assert.deepEqual(seeded(seam).map((call) => call.args[1]), ['rate'], 'only the symbol whose span holds the changed line');
  assert.deepEqual(seeded(seam)[0].args, ['impact', 'rate', '-f', 'lib/money.js', '-d', '5', '-j']);
});

test('S1: given files are the change, and git is never asked for the list', async () => {
  const seam = stubs({ hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' } });
  const answer = await changedTests({ files: ['lib/money.js'], project: '/repo', ...seam });
  assert.deepEqual(answer.changed, ['lib/money.js']);
  assert.deepEqual(answer.files, ['tools/money.test.js']);
  assert.ok(!seam.git.some((args) => args[0] === 'diff' && args.includes('--name-only')), 'no list call');
  assert.ok(!seam.git.some((args) => args[0] === 'ls-files'), 'and no untracked call');
});

test('S1: base asks base...HEAD and never lists untracked files', async () => {
  const seam = stubs({ changed: ['lib/money.js'], hunks: {} });
  await changedTests({ base: 'main', project: '/repo', ...seam });
  assert.deepEqual(seam.git[0], ['diff', '--name-only', '-z', 'main...HEAD']);
  assert.ok(!seam.git.some((args) => args[0] === 'ls-files'));
});

test('S1: a path repeated in the diff is asked once and answered once', async () => {
  const seam = stubs({ changed: ['lib/money.js', 'lib/money.js'], untracked: ['lib/money.js'], hunks: {} });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.changed, ['lib/money.js']);
  assert.deepEqual(answer.files, ['tools/money.test.js']);
  assert.deepEqual(seeded(seam).map((call) => call.args[1]), ['rate', 'price', 'unrelated'], 'the whole file is seeded once');
});

test('S1: nothing changed answers empty lists and asks the index nothing', async () => {
  const seam = stubs({ changed: [] });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer, { ok: true, changed: [], files: [], cases: {}, partial: 0, unsupported: [] });
  assert.deepEqual(seam.codegraph, []);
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

test('S1: an index that answered nothing at all is one reason, never the claim that nothing reaches', async () => {
  const seam = stubs({ changed: ['lib/money.js'], hunks: {}, failing: ['lib/money.js'] });
  assert.deepEqual(await changedTests({ project: '/repo', ...seam }), { ok: false, reason: 'run' });
});

test('S1: a source module whose name resembles a test reaches its real tests and is never listed as one', async () => {
  const seam = stubs({
    changed: ['lib/changed-tests.js'],
    hunks: { 'lib/changed-tests.js': '@@ -2 +2 @@ function reach() {' },
    symbols: { 'lib/changed-tests.js': '**lib/changed-tests.js**\n\n**Symbols**\n- `reach` (function) () — :2\n' },
    impact: { reach: impact([
      { name: 'reach', kind: 'function', filePath: 'lib/changed-tests.js' },
      { name: 'setup', kind: 'function', filePath: 'tools/changed-tests.test.js' },
    ]) },
    manifests: { 'package.json': PACKAGE },
  });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.files, ['tools/changed-tests.test.js'], 'the real test file, and only it');
  assert.match(renderChangedTests(answer), /tools\/changed-tests\.test\.js/);
  assert.doesNotMatch(renderChangedTests(answer), /lib\/changed-tests\.js/);
});

test('S1: the table decides per file, so a pytest test is reached without any manifest', async () => {
  const seam = stubs({
    changed: ['lib/money.py'],
    hunks: { 'lib/money.py': '@@ -2 +2 @@ def rate():' },
    symbols: { 'lib/money.py': '**lib/money.py**\n\n**Symbols**\n- `rate` (function) () — :2\n' },
    impact: { rate: impact([
      { name: 'rate', kind: 'function', filePath: 'lib/money.py' },
      { name: 'test_rate', kind: 'function', filePath: 'tests/test_money.py' },
    ]) },
  });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.files, ['tests/test_money.py']);
});

test('S2: cases: false answers the files only and reads no test file', async () => {
  const seam = stubs({ changed: ['lib/money.js'], hunks: {}, sources: { 'tools/money.test.js': TWO_CASES } });
  const answer = await changedTests({ cases: false, project: '/repo', ...seam });
  assert.deepEqual(answer.files, ['tools/money.test.js']);
  assert.deepEqual(answer.cases, {});
  // S10 asks each unit's own manifests, so a manifest of a parent directory is read too; a test file still is not.
  assert.deepEqual(seam.reads.filter((file) => !MANIFESTS.includes(nodePath.basename(file))), [], 'no test file is read');
});

test('S2: only the case that calls the changed symbol is reported', async () => {
  const seam = stubs({ changed: ['lib/money.js'], hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' }, sources: { 'tools/money.test.js': TWO_CASES } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.cases['tools/money.test.js'].mode, 'cases');
  assert.deepEqual(answer.cases['tools/money.test.js'].entries.map((entry) => entry.title), ['rate case']);
  assert.match(renderChangedTests(answer), /rate case/);
  assert.doesNotMatch(renderChangedTests(answer), /other case/);
});

test('S2: a change that reaches every case answers the file, not a list', async () => {
  const both = "const { rate } = require('../../lib/money.js');\ntest('rate case', () => { rate(); });\ntest('other case', () => { rate(); });\n";
  const seam = stubs({ changed: ['lib/money.js'], hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' }, sources: { 'tools/money.test.js': both } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.cases['tools/money.test.js'].mode, 'all');
});

test('S2: depth governs the file list too, because files and cases come from one traversal', async () => {
  const build = () => {
    const seam = stubs({ changed: ['lib/money.js'], hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' }, sources: { 'tools/money.test.js': TWO_CASES } });
    seam.run = async (args) => {
      if (args[0] === 'node') return { ok: true, stdout: SYMBOLS };
      const depth = Number(args[args.indexOf('-d') + 1]);
      const nodes = [{ name: 'rate', kind: 'function', filePath: 'lib/money.js' }, { name: 'rateCase', kind: 'function', filePath: 'tools/money.test.js' }];
      if (depth >= 8) nodes.push({ name: 'deep', kind: 'function', filePath: 'tools/deep.test.js' });
      return { ok: true, stdout: impact(nodes) };
    };
    return seam;
  };
  const shallow = await changedTests({ files: ['lib/money.js'], project: '/repo', ...build() });
  const deep = await changedTests({ files: ['lib/money.js'], depth: 8, project: '/repo', ...build() });
  assert.deepEqual(shallow.files, ['tools/money.test.js']);
  assert.deepEqual(deep.files, ['tools/money.test.js', 'tools/deep.test.js'], 'a deeper depth reaches another test file');
});

test('S2: a changed test file reaches itself, with the cases its own diff touched', async () => {
  const seam = stubs({ changed: ['tools/money.test.js'], hunks: { 'tools/money.test.js': "@@ -5,2 +5,2 @@ test('other case'" }, sources: { 'tools/money.test.js': TWO_CASES } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.files, ['tools/money.test.js']);
  assert.deepEqual(seeded(seam), [], 'a changed test file is not seeded into the graph');
  assert.deepEqual(answer.cases['tools/money.test.js'].entries.map((entry) => entry.title), ['other case']);
});

test('S3: a test file whose cases cannot be read is marked partial, never silently whole', async () => {
  const generated = "const { rate } = require('../../lib/money.js');\nfor (const name of ['a', 'b']) {\n  test(name, () => { rate(); });\n}\n";
  const seam = stubs({ changed: ['lib/money.js'], hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' }, sources: { 'tools/money.test.js': generated } });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.cases['tools/money.test.js'].mode, 'partial');
  assert.equal(answer.cases['tools/money.test.js'].unreadable, 1);
  assert.match(renderChangedTests(answer), /partial: 1 unresolved/);
});

test('S3: an impact call the index did not answer is partial, and the answer says so', async () => {
  const seam = stubs({ changed: ['lib/money.js'], hunks: {}, failingImpact: ['rate', 'price', 'unrelated'] });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.files, []);
  assert.equal(answer.partial, 3);
  assert.match(renderChangedTests(answer), /partial: 3 impact queries/);
});

test('S1: a project with more than one ecosystem keeps every test its shapes name', async () => {
  // A Python manifest decides "the" runner for this repository, and a TSX test is still a test: what a file is
  // cannot depend on which manifest was read first.
  const seam = stubs({
    changed: ['apps/web/src/api.ts'],
    hunks: { 'apps/web/src/api.ts': '@@ -2 +2 @@ function call() {' },
    symbols: { 'apps/web/src/api.ts': '**apps/web/src/api.ts**\n\n**Symbols**\n- `call` (function) () — :2\n' },
    impact: { call: impact([
      { name: 'call', kind: 'function', filePath: 'apps/web/src/api.ts' },
      { name: 'case', kind: 'function', filePath: 'apps/web/src/api/client.test.tsx' },
    ]) },
    manifests: { 'pyproject.toml': '[project]\nname = "api"\n', 'package.json': PACKAGE },
  });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.files, ['apps/web/src/api/client.test.tsx'], 'the TSX test is reached although a pytest manifest exists');
});

test('S2: the symbol the query was asked about belongs to the reached names too', async () => {
  // `impact -j` reports the definition beside the nodes it reaches; a case that calls the definition itself is a
  // reached case even when the definition is not repeated in `affected`.
  const seam = stubs({
    changed: ['lib/money.js'],
    hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' },
    sources: { 'tools/money.test.js': TWO_CASES },
  });
  seam.run = async (args) => {
    if (args[0] === 'node') return { ok: true, stdout: SYMBOLS };
    return { ok: true, stdout: JSON.stringify({ definitions: [{ definition: { name: 'rate', kind: 'function' }, affected: [{ name: 'rateCase', kind: 'function', filePath: 'tools/money.test.js' }] }] }) };
  };
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.cases['tools/money.test.js'].entries.map((entry) => entry.title), ['rate case'], 'the case calling rate is reached');
});

test('S2: the file graph widens what the changed symbols alone do not reach', async () => {
  // `impact` follows calls; the index's own file graph also follows imports a symbol query cannot see (a crate-level
  // `use`, a path alias). The answer is their union, so a widening never loses a test the file graph names.
  const seam = stubs({ changed: ['lib/money.js'], hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' }, sources: { 'tools/money.test.js': TWO_CASES } });
  seam.runGit = (() => { const inner = seam.runGit; return inner; })();
  seam.run = async (args) => {
    if (args[0] === 'affected') return { ok: true, stdout: 'tests/other.test.js\n' };
    if (args[0] === 'node') return { ok: true, stdout: SYMBOLS };
    return { ok: true, stdout: MONEY };
  };
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.files, ['tests/other.test.js', 'tools/money.test.js'], 'the file graph first, then what the symbols reach');
});

test('S1: the index echo of the changed source file is dropped and its real tests stay', async () => {
  const seam = stubs({
    changed: ['lib/changed-tests.js'],
    hunks: { 'lib/changed-tests.js': '@@ -2 +2 @@ function reach() {' },
    symbols: { 'lib/changed-tests.js': '**lib/changed-tests.js**\n\n**Symbols**\n- `reach` (function) () — :2\n' },
    impact: { reach: impact([{ name: 'reach', kind: 'function', filePath: 'tools/changed-tests.test.js' }]) },
  });
  // The index answers a module whose name resembles a test with the module itself: exactly the echo this drops.
  seam.run = async (args) => {
    if (args[0] === 'affected') return { ok: true, stdout: 'lib/changed-tests.js\n' };
    if (args[0] === 'node') return { ok: true, stdout: '**lib/changed-tests.js**\n\n**Symbols**\n- `reach` (function) () — :2\n' };
    return { ok: true, stdout: impact([{ name: 'reach', kind: 'function', filePath: 'tools/changed-tests.test.js' }]) };
  };
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.files, ['tools/changed-tests.test.js']);
});

test('S1: a changed test file the index names is a target once, never twice', async () => {
  const seam = stubs({ changed: ['tools/money.test.js'], hunks: { 'tools/money.test.js': '@@ -5,2 +5,2 @@' }, sources: { 'tools/money.test.js': TWO_CASES } });
  seam.run = async (args) => (args[0] === 'affected' ? { ok: true, stdout: 'tools/money.test.js\n' } : { ok: false });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.deepEqual(answer.files, ['tools/money.test.js']);
});

test('S8: an empty reach is reported as unattributed, never as "no test"', async () => {
  // The graph answered nothing. The repository still declares tests, so the honest answer is "I could not attribute
  // this change", never the claim that no test reaches it.
  const seam = stubs({ changed: ['lib/lib.js'], hunks: {}, repo: ['tests/a.test.js', 'tests/b.test.js', 'lib/lib.js'], manifests: { 'package.json': PACKAGE } });
  seam.run = async (args) => (args[0] === 'node' ? { ok: true, stdout: '' } : args[0] === 'affected' ? { ok: true, stdout: '' } : { ok: true, stdout: impact([]) });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.ok, true);
  assert.equal(answer.attribution, 'unattributed');
  assert.deepEqual(answer.files, [], 'an addressable runner is not run whole on a guess');
  assert.match(renderChangedTests(answer), /No test was attributed to this change/);
  assert.match(renderChangedTests(answer), /2/, 'and it states how many the repository declares');
});

test('S8: a runner that cannot address one file answers its own targets', async () => {
  // `cargo` has no "run this file": its only answer is the target set, so an unattributed change runs that set rather
  // than nothing. The rule is the table's `batched`, never a language.
  const seam = stubs({ changed: ['src/lib.rs'], hunks: {}, repo: ['tests/a.rs', 'tests/b.rs', 'src/lib.rs'], manifests: { 'Cargo.toml': '[package]\nname = "x"\n[lib]\nname = "y"\n' } });
  seam.run = async (args) => (args[0] === 'node' ? { ok: true, stdout: '' } : args[0] === 'affected' ? { ok: true, stdout: '' } : { ok: true, stdout: impact([]) });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.attribution, 'unattributed');
  assert.deepEqual(answer.files, ['tests/a.rs', 'tests/b.rs'], 'the runner cannot be addressed per file, so its targets are the answer');
  assert.match(renderChangedTests(answer), /the index attributed no test: these are the runner's own 2 targets/);
});

test('S8: a repository with no test file still says that nothing reaches', async () => {
  const seam = stubs({ changed: ['lib/lib.js'], hunks: {}, repo: ['lib/lib.js'] });
  seam.run = async (args) => (args[0] === 'node' ? { ok: true, stdout: '' } : args[0] === 'affected' ? { ok: true, stdout: '' } : { ok: true, stdout: impact([]) });
  const answer = await changedTests({ project: '/repo', ...seam });
  assert.equal(answer.attribution, 'no-targets');
  assert.match(renderChangedTests(answer), /No test file reaches those changes/);
});

test('S9: the depth reaches the file graph too, not only the symbol queries', async () => {
  const seam = stubs({ changed: ['lib/money.js'], hunks: { 'lib/money.js': '@@ -2 +2 @@ function rate() {' } });
  await changedTests({ files: ['lib/money.js'], depth: 9, project: '/repo', ...seam });
  const asked = seam.codegraph.find((call) => call.args[0] === 'affected');
  assert.deepEqual(asked.args, ['affected', '-q', '--stdin', '-d', '9'], 'one depth for both halves');
});
