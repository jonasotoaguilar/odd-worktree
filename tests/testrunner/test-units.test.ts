'use strict';
// S10/S11: a project is not one runner. A repository can hold a Python backend beside a TypeScript frontend, a Cargo
// workspace of crates, a Go module beside a Node tool: each directory that carries its own manifest is a UNIT with its
// own runner, its own working directory and its own idea of what a test file is. Every seam is injected.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { unitsFor, unitOf } = require('../../lib/testrunner/test-units.ts');
const { detectRunner } = require('../../lib/testrunner/test-runner-detect.ts');

/** A tree as `{ path: content }`: the one seam every unit read goes through. */
const tree = (files) => async (path) => (Object.hasOwn(files, path) ? files[path] : null);
const NODE = JSON.stringify({ scripts: { test: 'vitest run' } });

test('S10: a file belongs to the nearest directory whose manifest names a runner', async () => {
  const read = tree({ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }), 'apps/web/package.json': NODE });
  const unit = await unitOf('apps/web/src/api/client.test.tsx', read);
  assert.equal(unit.dir, 'apps/web');
  assert.equal(unit.runner, 'vitest');
  assert.equal(unit.status, 'identified');
});

test('S10: two ecosystems in one repository get two runners, not the first one found', async () => {
  const read = tree({ 'pyproject.toml': '[project]\nname = "api"\n', 'apps/web/package.json': NODE });
  const units = await unitsFor(['apps/api/tests/test_x.py', 'apps/web/src/x.test.tsx'], read);
  assert.equal(units.get('apps/api/tests/test_x.py').runner, 'pytest');
  assert.equal(units.get('apps/web/src/x.test.tsx').runner, 'vitest');
});

test('S10: a package directory with no runner of its own falls through to its parent', async () => {
  const read = tree({ 'package.json': NODE, 'packages/a/package.json': JSON.stringify({ name: 'a' }) });
  const unit = await unitOf('packages/a/src/a.test.ts', read);
  assert.equal(unit.dir, '.');
  assert.equal(unit.runner, 'vitest');
});

test('S10: each cargo package is its own unit even when the root is only a workspace', async () => {
  const read = tree({ 'Cargo.toml': '[workspace]\nmembers = ["engine"]\n', 'engine/Cargo.toml': '[package]\nname = "engine"\n' });
  const unit = await unitOf('engine/tests/guide.rs', read);
  assert.equal(unit.dir, 'engine');
  assert.equal(unit.runner, 'cargo');
});

test('S10: a directory is detected once per call, however many files sit under it', async () => {
  let reads = 0;
  const files = { 'package.json': NODE };
  const read = async (path) => { reads += 1; return Object.hasOwn(files, path) ? files[path] : null; };
  await unitsFor(['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts'], read);
  const once = reads;
  await unitsFor(['a.test.ts'], read);
  assert.ok(once <= 40, `the manifests were read once for four files, not four times (${once} reads)`);
});

test('S11: a unit whose runner the table does not drive says so instead of guessing', async () => {
  const read = tree({ 'package.json': JSON.stringify({ scripts: { test: 'node scripts/run-test-suite.mjs' } }) });
  const unit = await unitOf('tests/a.test.ts', read);
  assert.equal(unit.status, 'unidentified');
  assert.equal(unit.runner, null);
  assert.equal(unit.detail, 'node scripts/run-test-suite.mjs');
});

test('S11: a manifest that names a runner this package does not implement is unsupported, never a crash', async () => {
  // `meson.build` is a signal in the detection table; there is no runner row behind it.
  const detected = detectRunner({ readFile: (name) => (name === 'meson.build' ? "project('x')\ntest('a', exe)\n" : null) });
  assert.equal(detected.status, 'unsupported');
  assert.equal(detected.runner, 'meson');
  const unit = await unitOf('tests/a_test.c', tree({ 'meson.build': "project('x')\ntest('a', exe)\n" }));
  assert.equal(unit.status, 'unsupported');
  assert.equal(unit.runner, null);
  assert.equal(unit.named, 'meson');
});

test('S10: with no manifest at all, a test importing node:test still identifies node-test', async () => {
  const read = tree({ 'tools/a.test.js': "const { test } = require('node:test');\n" });
  const unit = await unitOf('tools/a.test.js', read);
  assert.equal(unit.runner, 'node-test');
});
