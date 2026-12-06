'use strict';
// S2: the project's own test runner, read from what the repository already declares. Pure: the tree arrives as two
// seams (`readFile` and `exists`), so every manifest shape is a fixture and no case here touches a real checkout.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detectRunner } = require('../lib/test-runner-detect.js');

/** A tree as two seams: the files it has, read by their repository-relative name. */
function tree(files, testFiles = []) {
  const readFile = (name) => (Object.hasOwn(files, name) ? files[name] : null);
  const exists = (name) => Object.hasOwn(files, name);
  return { readFile, exists, testFiles };
}

test('S2: a Cargo manifest answers cargo, and says where it read that', () => {
  const found = detectRunner(tree({ 'Cargo.toml': '[package]\nname = "x"\n' }));
  assert.equal(found.status, 'identified');
  assert.equal(found.runner, 'cargo');
  assert.deepEqual(found.command, ['cargo', 'test']);
  assert.equal(found.caseFilter, null, 'Rust has no title to filter by');
  assert.equal(found.detectedFrom, 'Cargo.toml');
});

test('S2: a go module answers go test', () => {
  const found = detectRunner(tree({ 'go.mod': 'module x\n' }));
  assert.equal(found.runner, 'go-test');
  assert.deepEqual(found.command, ['go', 'test']);
  assert.equal(found.caseFilter, null);
});

test('S2: a pytest manifest answers pytest, whose case filter is the :: path', () => {
  const found = detectRunner(tree({ 'pyproject.toml': '[tool.pytest.ini_options]\ntestpaths = ["tests"]\n' }));
  assert.equal(found.runner, 'pytest');
  assert.equal(found.caseFilter, '::');
});

test('S2: a package.json whose test script runs node --test answers node-test', () => {
  const found = detectRunner(tree({ 'package.json': JSON.stringify({ scripts: { test: 'node --test tools/*.test.js' } }) }));
  assert.equal(found.runner, 'node-test');
  assert.deepEqual(found.command, ['node', '--test']);
  assert.equal(found.caseFilter, '--test-name-pattern');
  assert.equal(found.detectedFrom, 'package.json#scripts.test');
});

test('S2: vitest and jest are read from the dependencies when the script says neither', () => {
  const vitest = detectRunner(tree({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '^2' } }) }));
  assert.equal(vitest.runner, 'vitest');
  assert.deepEqual(vitest.command, ['npx', 'vitest', 'run']);
  const jest = detectRunner(tree({ 'package.json': JSON.stringify({ devDependencies: { jest: '^29' } }) }));
  assert.equal(jest.runner, 'jest');
  assert.deepEqual(jest.command, ['npx', 'jest', '--runTestsByPath']);
});

test('S2: with no manifest, a test file that imports node:test still identifies the runner', () => {
  const found = detectRunner(tree({ 'tools/a.test.js': "const { test } = require('node:test');\n" }, ['tools/a.test.js']));
  assert.equal(found.runner, 'node-test');
  assert.equal(found.detectedFrom, 'tools/a.test.js');
});

test('S2: a tree that declares no runner is marked unidentified, never guessed', () => {
  const found = detectRunner(tree({ 'README.md': '# x\n' }));
  assert.equal(found.status, 'unidentified');
  assert.equal(found.runner, undefined);
});

test('S2: the fingerprint follows the manifests, so a changed one is a different fingerprint', () => {
  const first = detectRunner(tree({ 'Cargo.toml': '[package]\nname = "x"\n' }));
  const same = detectRunner(tree({ 'Cargo.toml': '[package]\nname = "x"\n' }));
  const changed = detectRunner(tree({ 'Cargo.toml': '[package]\nname = "y"\n' }));
  assert.equal(first.fingerprint, same.fingerprint);
  assert.notEqual(first.fingerprint, changed.fingerprint);
});

test('S2: the manifest order is fixed, so one repository cannot answer two runners on two calls', () => {
  const both = detectRunner(tree({ 'Cargo.toml': '[package]\n', 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) }));
  assert.equal(both.runner, 'cargo');
});
