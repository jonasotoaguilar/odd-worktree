'use strict';
// S15: three defects a real toolchain sweep found, each with the fact that proves it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detectRunner, RUNNERS, batchArgs, fileArgs } = require('../../lib/testrunner/test-runner-detect.ts');

test('S15: ctest cannot address one file, so it runs the suite instead of a name that matches nothing', () => {
  // `ctest -R <stem>` with a source file's name finds no test and exits 0: a false PASS is worse than a honest run.
  assert.deepEqual(batchArgs('ctest', ['src/main.c', 'tests/a.c']), [], 'no per-file target exists');
  assert.equal(fileArgs('ctest', 'src/main.c').length, 0, 'no file argument is invented');
  assert.deepEqual(RUNNERS.ctest.command, ['ctest', '--output-on-failure'], 'no -R in the command');
  assert.equal(typeof RUNNERS.ctest.batched, 'function', 'a build system that names tests, not files, is batched');
});

test('S15: a mix.exs is an Elixir project whatever its project body says', () => {
  const detected = detectRunner({ readFile: (name) => (name === 'mix.exs' ? 'defmodule P.MixProject do\n  use Mix.Project\n  def project, do: [app: :p, version: "0.1.0"]\nend\n' : null) });
  assert.equal(detected.status, 'identified');
  assert.equal(detected.runner, 'mix');
});

test('S15: a .NET project is named by its own project file, not by a fixed one', async () => {
  // `MyApp.csproj` is the manifest in every real .NET repository; a fixed list of names never finds it.
  const { unitOf } = require('../../lib/testrunner/test-units.ts');
  const files = { 'MyApp.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>', 'MoneyTests.cs': 'public class MoneyTests {}' };
  const unit = await unitOf('MoneyTests.cs', async (file) => (Object.hasOwn(files, file) ? files[file] : null), new Map(), async (dir) => (dir === '.' ? Object.keys(files) : []));
  assert.equal(unit.status, 'identified');
  assert.equal(unit.runner, 'dotnet');
});

test('S16: an R package loads before its single test file runs, and a plain script still runs', () => {
  // `testthat::test_file()` alone does not load a package, so a real test file fails with "could not find function" — a
  // red test that is really a missing environment. Loading first when a DESCRIPTION is there serves both kinds of project.
  const [expression] = RUNNERS.testthat.file('tests/testthat/test-money.R');
  assert.match(expression, /testthat::test_file\("tests\/testthat\/test-money\.R"\)/);
  assert.match(expression, /file\.exists\("DESCRIPTION"\)/, 'loads only when the project is a package');
  assert.match(expression, /pkgload::load_all/, 'the package its tests expect is loaded');
});
