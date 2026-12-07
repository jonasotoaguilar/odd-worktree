'use strict';
// S12: for a language whose tests compile together with their unit (a Go package, a Rust crate), the file graph is the
// wrong granularity: any change in the unit can reach any test of it, and any unit that imports it. The ecosystem's own
// tool states that graph exactly (`go list -json -test`, `cargo metadata`), so it is asked instead of guessed.
// Every process is a seam: no case here runs go or cargo.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reachByUnit, parseJsonStream } = require('../../lib/testrunner/test-unit-graph.ts');

const M = 'example.com/m';
/** One `go list -e -json -test ./...` answer, as the tool prints it: concatenated JSON objects, not an array. */
function goList(packages) {
  return packages.map((pkg) => JSON.stringify(pkg, null, 2)).join('\n');
}
const GO = goList([
  { ImportPath: `${M}/store`, Dir: '/repo/store', GoFiles: ['store.go', 'runner.go'], TestGoFiles: ['store_test.go'], XTestGoFiles: [] },
  { ImportPath: `${M}/store.test`, Dir: '/repo/store', GoFiles: ['_testmain.go'], Deps: [`${M}/store`, 'testing'] },
  { ImportPath: `${M}/cmd`, Dir: '/repo/cmd', GoFiles: ['main.go'], TestGoFiles: ['main_test.go', 'fake_store_test.go'], XTestGoFiles: [] },
  { ImportPath: `${M}/cmd.test`, Dir: '/repo/cmd', GoFiles: ['_testmain.go'], Deps: [`${M}/store`, `${M}/cmd`, 'testing'] },
  { ImportPath: `${M}/other`, Dir: '/repo/other', GoFiles: ['other.go'], TestGoFiles: ['other_test.go'], XTestGoFiles: [] },
  { ImportPath: `${M}/other.test`, Dir: '/repo/other', GoFiles: ['_testmain.go'], Deps: ['testing'] },
  { ImportPath: `${M}/edge`, Dir: '/repo/edge', GoFiles: ['edge.go'], TestGoFiles: [], XTestGoFiles: ['edge_x_test.go'] },
  { ImportPath: `${M}/edge.test`, Dir: '/repo/edge', GoFiles: ['_testmain.go'], Deps: [`${M}/store`, 'testing'] },
]);

test('S12: go: every test of a package that links the changed package is reached, even one that never names the file', async () => {
  const answer = await reachByUnit({
    runner: 'go-test', unitDir: '.', changed: ['store/runner.go'], project: '/repo',
    runTool: async (argv) => (argv[0] === 'go' ? { ok: true, stdout: GO } : { ok: false }),
  });
  assert.equal(answer.ok, true);
  assert.equal(answer.basis, 'go list');
  assert.deepEqual([...answer.tests].sort(), ['cmd/fake_store_test.go', 'cmd/main_test.go', 'edge/edge_x_test.go', 'store/store_test.go']);
});

test('S12: go: a package that does not link the changed one is not reached', async () => {
  const answer = await reachByUnit({
    runner: 'go-test', unitDir: '.', changed: ['store/runner.go'], project: '/repo',
    runTool: async () => ({ ok: true, stdout: GO }),
  });
  assert.ok(!answer.tests.includes('other/other_test.go'));
});

test('S12: go: the go command runs from the unit directory, never from the project root', async () => {
  const seen = [];
  await reachByUnit({ runner: 'go-test', unitDir: 'tools/gen', changed: ['tools/gen/a.go'], project: '/repo', runTool: async (argv, cwd) => { seen.push({ argv, cwd }); return { ok: true, stdout: '' }; } });
  assert.equal(seen[0].cwd, '/repo/tools/gen');
  assert.deepEqual(seen[0].argv, ['go', 'list', '-e', '-json', '-test', './...']);
});

test('S12: go: a toolchain that cannot answer is null, so the caller falls back instead of claiming nothing reaches', async () => {
  assert.equal(await reachByUnit({ runner: 'go-test', unitDir: '.', changed: ['a.go'], project: '/repo', runTool: async () => ({ ok: false }) }), null);
});

const CARGO = JSON.stringify({
  workspace_root: '/repo',
  packages: [
    { name: 'engine', manifest_path: '/repo/engine/Cargo.toml', dependencies: [], targets: [
      { kind: ['lib'], name: 'engine', src_path: '/repo/engine/src/lib.rs' },
      { kind: ['test'], name: 'guide', src_path: '/repo/engine/tests/guide.rs' },
      { kind: ['test'], name: 'multi', src_path: '/repo/engine/tests/multi/main.rs' },
      { kind: ['bench'], name: 'speed', src_path: '/repo/engine/benches/speed.rs' },
    ] },
    { name: 'plugin', manifest_path: '/repo/plugin/Cargo.toml', dependencies: [{ name: 'engine', path: '/repo/engine' }], targets: [
      { kind: ['lib'], name: 'plugin', src_path: '/repo/plugin/src/lib.rs' },
      { kind: ['test'], name: 'compression', src_path: '/repo/plugin/tests/compression.rs' },
    ] },
    { name: 'solo', manifest_path: '/repo/solo/Cargo.toml', dependencies: [], targets: [
      { kind: ['lib'], name: 'solo', src_path: '/repo/solo/src/lib.rs' },
      { kind: ['test'], name: 'only', src_path: '/repo/solo/tests/only.rs' },
    ] },
  ],
});

test('S12: cargo: the integration tests are the package\'s own test targets, helpers excluded', async () => {
  const answer = await reachByUnit({
    runner: 'cargo', unitDir: '.', changed: ['engine/src/lib.rs'], project: '/repo',
    runTool: async (argv) => (argv[0] === 'cargo' ? { ok: true, stdout: CARGO } : { ok: false }),
  });
  assert.equal(answer.basis, 'cargo metadata');
  assert.ok(answer.tests.includes('engine/tests/guide.rs'));
  assert.ok(answer.tests.includes('engine/tests/multi/main.rs'), 'a directory target counts through its src_path');
  assert.ok(!answer.tests.some((file) => file.includes('common')), 'tests/common/mod.rs is not a target');
  assert.ok(!answer.tests.includes('engine/benches/speed.rs'), 'a bench is not a test');
});

test('S12: cargo: a package that depends on the changed one is reached through its path dependency', async () => {
  const answer = await reachByUnit({ runner: 'cargo', unitDir: '.', changed: ['engine/src/lib.rs'], project: '/repo', runTool: async () => ({ ok: true, stdout: CARGO }) });
  assert.ok(answer.tests.includes('plugin/tests/compression.rs'));
  assert.ok(!answer.tests.includes('solo/tests/only.rs'), 'an unrelated package is not reached');
});

test('S12: cargo: a change in a package nothing depends on reaches only its own tests', async () => {
  const answer = await reachByUnit({ runner: 'cargo', unitDir: '.', changed: ['plugin/src/lib.rs'], project: '/repo', runTool: async () => ({ ok: true, stdout: CARGO }) });
  assert.deepEqual(answer.tests, ['plugin/tests/compression.rs']);
});

test('S12: cargo: the metadata is read without resolving the network', async () => {
  const seen = [];
  await reachByUnit({ runner: 'cargo', unitDir: 'rust', changed: ['rust/a.rs'], project: '/repo', runTool: async (argv, cwd) => { seen.push({ argv, cwd }); return { ok: true, stdout: CARGO }; } });
  assert.deepEqual(seen[0].argv, ['cargo', 'metadata', '--no-deps', '--format-version', '1']);
  assert.equal(seen[0].cwd, '/repo/rust');
});

test('S12: a runner whose graph is already file-level has no unit provider', async () => {
  assert.equal(await reachByUnit({ runner: 'vitest', unitDir: '.', changed: ['a.ts'], project: '/repo', runTool: async () => ({ ok: true, stdout: '' }) }), undefined);
});

test('S12: the JSON stream of go list is parsed object by object, braces inside strings included', () => {
  const parsed = parseJsonStream('{"a": "x}{y"}\n{"b": [1, {"c": 2}]}\n  {"d": 3}');
  assert.deepEqual(parsed, [{ a: 'x}{y' }, { b: [1, { c: 2 }] }, { d: 3 }]);
});
