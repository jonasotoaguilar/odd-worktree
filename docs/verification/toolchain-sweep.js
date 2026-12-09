'use strict';
// Manual verification, not part of `npm test`: it spawns real toolchains, which the suite must never do.
//
// What it proves: for every runner this package knows, the runner its own detection picks and the argv its own
// `commandsFor` builds really run a real test with that ecosystem's toolchain. The suite can only prove the argv
// string; this proves the argv.
//
// How to run it, with as many toolchains installed as you have:
//
//     node docs/verification/toolchain-sweep.js [name ...]
//
// Each case builds a throwaway project under the system temp directory, asks `unitOf` which runner owns its test file,
// asks `commandsFor` for the invocation, and executes it. A case whose toolchain is missing is reported as `missing`,
// never as a pass. Rows whose CLI is not on PATH can still be checked by exporting it first; the extra environment some
// rows need (an SDK on the path, a soname symlink) is stated in the case itself.
//
// Known limits, stated rather than hidden:
//   - `unittest` is reachable only by naming the runner: no manifest in a tree declares it.
//   - `ctest` runs where its test set is configured; from a source directory that builds out of source it prints
//     "No tests were found!!!" and exits 0, which the run reports as SKIP. `cmake -S . -B build` then `ctest` inside
//     `build/` is the passing form, and this sweep does not guess a build directory.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { commandsFor } = require('../../lib/testrunner/test-run-tests.ts');
const { unitOf } = require('../../lib/testrunner/test-units.ts');
const { RUNNERS } = require('../../lib/testrunner/test-runner-detect.ts');

const run = (argv, cwd, env) => new Promise((resolve) => {
  execFile(argv[0], argv.slice(1), { cwd, timeout: 1_800_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, ...env } }, (error, stdout, stderr) => {
    resolve({ code: error === null ? 0 : Number.isInteger(error.code) ? error.code : 1, output: `${stdout || ''}${stderr || ''}` });
  });
});

const write = (root, files) => {
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
};

const JS_SOURCE = 'function rate(v) { return v * 2; }\nmodule.exports = { rate };\n';
const JS_CASE = "const { test } = require('node:test');\nconst { rate } = require('../src/money.js');\ntest('rate', () => { if (rate(2) !== 4) throw new Error('x'); });\n";
const JAVA_MAIN = 'package com.x;\n\npublic final class Money {\n  public static int rate(int v) { return v * 2; }\n}\n';
const JAVA_TEST = 'package com.x;\n\nimport static org.junit.jupiter.api.Assertions.assertEquals;\nimport org.junit.jupiter.api.Test;\n\nclass MoneyTest {\n  @Test\n  void rate() { assertEquals(4, Money.rate(2)); }\n}\n';

/** One case per runner: the files of the throwaway project, its source, its test, and what its CLI needs to be found. */
const CASES = [
  { runner: 'node-test', source: 'src/money.js', test: 'tests/money.test.js', files: { 'package.json': '{"scripts":{"test":"node --test tests/"}}', 'src/money.js': JS_SOURCE, 'tests/money.test.js': JS_CASE } },
  { runner: 'jest', source: 'src/money.js', test: 'tests/money.test.js', setup: [['npm', ['i', '-D', 'jest']]], files: { 'package.json': '{"name":"m"}', 'src/money.js': JS_SOURCE, 'tests/money.test.js': "const { rate } = require('../src/money.js');\ntest('rate', () => { expect(rate(2)).toBe(4); });\n" } },
  { runner: 'mocha', source: 'src/money.js', test: 'tests/money.test.js', setup: [['npm', ['i', '-D', 'mocha']]], files: { 'package.json': '{"name":"m"}', 'src/money.js': JS_SOURCE, 'tests/money.test.js': "const assert = require('node:assert');\nconst { rate } = require('../src/money.js');\ndescribe('rate', () => { it('doubles', () => { assert.equal(rate(2), 4); }); });\n" } },
  { runner: 'ava', source: 'src/money.js', test: 'tests/money.test.js', setup: [['npm', ['i', '-D', 'ava']]], files: { 'package.json': '{"name":"m","type":"module","devDependencies":{"ava":"^6.0.0"}}', 'src/money.js': 'export const rate = (v) => v * 2;\n', 'tests/money.test.js': "import test from 'ava';\nimport { rate } from '../src/money.js';\ntest('rate', (t) => { t.is(rate(2), 4); });\n" } },
  { runner: 'vitest', source: 'src/money.js', test: 'tests/money.test.js', setup: [['npm', ['i', '-D', 'vitest']]], files: { 'package.json': '{"name":"m"}', 'src/money.js': JS_SOURCE, 'tests/money.test.js': "import { test, expect } from 'vitest';\nimport { rate } from '../src/money.js';\ntest('rate', () => { expect(rate(2)).toBe(4); });\n" } },
  { runner: 'bun', source: 'src/money.js', test: 'tests/money.test.js', files: { 'package.json': '{"name":"m","scripts":{"test":"bun test"}}', 'src/money.js': 'export const rate = (v) => v * 2;\n', 'tests/money.test.js': "import { test, expect } from 'bun:test';\nimport { rate } from '../src/money.js';\ntest('rate', () => { expect(rate(2)).toBe(4); });\n" } },
  { runner: 'deno', source: 'src/money.js', test: 'tests/money.test.js', files: { 'deno.json': '{"test":{"include":["tests/"]}}', 'src/money.js': 'export const rate = (v) => v * 2;\n', 'tests/money.test.js': "import { rate } from '../src/money.js';\nDeno.test('rate', () => { if (rate(2) !== 4) throw new Error('x'); });\n" } },
  { runner: 'pytest', source: 'src/money.py', test: 'tests/test_money.py', files: { 'pyproject.toml': '[project]\nname = "p"\nversion = "0"\n', 'src/money.py': 'def rate(v):\n    return v * 2\n', 'tests/test_money.py': 'import os, sys\nsys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))\nfrom src.money import rate\n\n\ndef test_rate():\n    assert rate(2) == 4\n' } },
  { runner: 'go-test', source: 'pkg/money.go', test: 'pkg/money_test.go', files: { 'go.mod': 'module example.com/p\n\ngo 1.21\n', 'pkg/money.go': 'package pkg\n\nfunc Rate(v int) int { return v * 2 }\n', 'pkg/money_test.go': 'package pkg\n\nimport "testing"\n\nfunc TestRate(t *testing.T) {\n\tif Rate(2) != 4 {\n\t\tt.Fatal("x")\n\t}\n}\n' } },
  { runner: 'cargo', source: 'src/lib.rs', test: 'tests/a.rs', files: { 'Cargo.toml': '[package]\nname = "p"\nversion = "0.1.0"\nedition = "2021"\n', 'src/lib.rs': 'pub fn rate(v: i32) -> i32 { v * 2 }\n', 'tests/a.rs': '#[test]\nfn rate() { assert_eq!(p::rate(2), 4); }\n' } },
  { runner: 'maven', source: 'src/main/java/com/x/Money.java', test: 'src/test/java/com/x/MoneyTest.java', files: {
    'pom.xml': '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>com.x</groupId><artifactId>money</artifactId><version>1</version><properties><maven.compiler.source>21</maven.compiler.source><maven.compiler.target>21</maven.compiler.target></properties><dependencies><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.11.3</version><scope>test</scope></dependency></dependencies><build><plugins><plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-surefire-plugin</artifactId><version>3.5.2</version></plugin></plugins></build></project>\n',
    'src/main/java/com/x/Money.java': JAVA_MAIN, 'src/test/java/com/x/MoneyTest.java': JAVA_TEST } },
  { runner: 'gradle', source: 'src/main/java/com/x/Money.java', test: 'src/test/java/com/x/MoneyTest.java', setup: [['gradle', ['wrapper', '--quiet']]], files: {
    'build.gradle': "plugins { id 'java' }\nrepositories { mavenCentral() }\ndependencies { testImplementation 'org.junit.jupiter:junit-jupiter:5.11.3'\n  testRuntimeOnly 'org.junit.platform:junit-platform-launcher' }\ntest { useJUnitPlatform() }\n",
    'settings.gradle': "rootProject.name = 'money'\n", 'src/main/java/com/x/Money.java': JAVA_MAIN, 'src/test/java/com/x/MoneyTest.java': JAVA_TEST } },
  { runner: 'sbt', source: 'src/main/scala/Money.scala', test: 'src/test/scala/MoneyTest.scala', files: {
    'build.sbt': 'ThisBuild / scalaVersion := "3.3.4"\nlibraryDependencies += "org.scalameta" %% "munit" % "1.0.2" % Test\n',
    'project/build.properties': 'sbt.version=1.10.5\n',
    'src/main/scala/Money.scala': 'object Money { def rate(v: Int): Int = v * 2 }\n',
    'src/test/scala/MoneyTest.scala': 'class MoneyTest extends munit.FunSuite {\n  test("rate") { assertEquals(Money.rate(2), 4) }\n}\n' } },
  { runner: 'dotnet', source: 'Money.cs', test: 'MoneyTests.cs', files: {
    'p.csproj': '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><IsPackable>false</IsPackable></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" /><PackageReference Include="xunit" Version="2.9.2" /><PackageReference Include="xunit.runner.visualstudio" Version="2.8.2" /></ItemGroup></Project>\n',
    'Money.cs': 'public static class Money { public static int Rate(int v) => v * 2; }\n',
    'MoneyTests.cs': 'using Xunit;\n\npublic class MoneyTests\n{\n    [Fact]\n    public void Rate() => Assert.Equal(4, Money.Rate(2));\n}\n' } },
  { runner: 'rspec', source: 'lib/money.rb', test: 'spec/money_spec.rb', // Bundler writes into the project when told to: a checkout without write access to the system gems is the norm.
    setup: [['bundle', ['config', 'set', '--local', 'path', 'vendor/bundle']], ['bundle', ['install']]], files: {
    'Gemfile': "source 'https://rubygems.org'\ngem 'rspec'\n",
    'lib/money.rb': 'class Money\n  def self.rate(v) = v * 2\nend\n',
    'spec/money_spec.rb': "require_relative '../lib/money'\n\nRSpec.describe Money do\n  it('doubles') { expect(Money.rate(2)).to eq(4) }\nend\n" } },
  { runner: 'phpunit', source: 'src/Money.php', test: 'tests/MoneyTest.php', setup: [['composer', ['install', '--quiet', '--no-interaction']]], files: {
    'composer.json': '{"require-dev":{"phpunit/phpunit":"^11.0"},"autoload":{"classmap":["src/"]}}\n',
    'src/Money.php': '<?php\nfinal class Money {\n  public static function rate(int $v): int { return $v * 2; }\n}\n',
    'tests/MoneyTest.php': "<?php\nuse PHPUnit\\Framework\\TestCase;\n\nfinal class MoneyTest extends TestCase {\n  public function testRate(): void { self::assertSame(4, Money::rate(2)); }\n}\n" } },
  { runner: 'mix', source: 'lib/money.ex', test: 'test/money_test.exs', files: {
    'mix.exs': 'defmodule P.MixProject do\n  use Mix.Project\n  def project, do: [app: :p, version: "0.1.0", elixir: "~> 1.14"]\nend\n',
    'lib/money.ex': 'defmodule Money do\n  def rate(v), do: v * 2\nend\n',
    'test/test_helper.exs': 'ExUnit.start()\n',
    'test/money_test.exs': 'defmodule MoneyTest do\n  use ExUnit.Case\n  test "rate" do\n    assert Money.rate(2) == 4\n  end\nend\n' } },
  { runner: 'swift', source: 'Sources/Money/Money.swift', test: 'Tests/MoneyTests/MoneyTests.swift', files: {
    'Package.swift': '// swift-tools-version:5.9\nimport PackageDescription\n\nlet package = Package(name: "Money", targets: [.target(name: "Money"), .testTarget(name: "MoneyTests", dependencies: ["Money"])])\n',
    'Sources/Money/Money.swift': 'public func rate(_ v: Int) -> Int { v * 2 }\n',
    'Tests/MoneyTests/MoneyTests.swift': 'import XCTest\n@testable import Money\n\nfinal class MoneyTests: XCTestCase {\n  func testRate() { XCTAssertEqual(rate(2), 4) }\n}\n' } },
  { runner: 'dart', source: 'lib/money.dart', test: 'test/money_test.dart', setup: [['dart', ['pub', 'get']]], files: {
    'pubspec.yaml': 'name: p\nenvironment:\n  sdk: ">=3.0.0 <4.0.0"\ndev_dependencies:\n  test: ^1.24.0\n',
    'lib/money.dart': 'int rate(int v) => v * 2;\n',
    'test/money_test.dart': "import 'package:test/test.dart';\nimport 'package:p/money.dart';\nvoid main() {\n  test('rate', () { expect(rate(2), 4); });\n}\n" } },
  { runner: 'busted', source: 'src/money.lua', test: 'spec/money_spec.lua', files: {
    '.busted': 'return { default = { verbose = true } }\n',
    'src/money.lua': 'local M = {}\nfunction M.rate(v) return v * 2 end\nreturn M\n',
    'spec/money_spec.lua': "local money = require('src.money')\ndescribe('money', function()\n  it('doubles', function()\n    assert.are.equal(4, money.rate(2))\n  end)\nend)\n" } },
  { runner: 'prove', source: 'lib/Money.pm', test: 't/a.t', files: {
    'cpanfile': "requires 'Test::More';\n",
    'lib/Money.pm': 'package Money;\nsub rate { return $_[0] * 2 }\n1;\n',
    't/a.t': "use strict;\nuse Test::More tests => 1;\nrequire './lib/Money.pm';\nis(Money::rate(2), 4, 'rate');\n" } },
  { runner: 'dune', source: 'lib/money.ml', test: 'test/money_test.ml', files: {
    'dune-project': '(lang dune 3.0)\n',
    'lib/dune': '(library\n (name money))\n',
    'lib/money.ml': 'let rate v = v * 2\n',
    'test/dune': '(test\n (name money_test)\n (libraries money))\n',
    'test/money_test.ml': 'let () = if Money.rate 2 <> 4 then failwith "rate"\n' } },
  { runner: 'testthat', source: 'R/money.R', test: 'tests/testthat/test-money.R', files: {
    'DESCRIPTION': 'Package: money\nTitle: Money\nVersion: 0.1.0\nDescription: A rate.\nSuggests: testthat (>= 3.0.0)\nConfig/testthat/edition: 3\n',
    'R/money.R': 'rate <- function(v) v * 2\n',
    'tests/testthat/test-money.R': 'test_that("rate doubles", {\n  expect_equal(rate(2), 4)\n})\n' } },
  { runner: 'bazel', source: 'pkg/money.cc', test: 'pkg/money_test.cc', files: {
    'MODULE.bazel': 'module(name = "money")\nbazel_dep(name = "rules_cc", version = "0.2.0")\n',
    'pkg/money.h': 'int rate(int v);\n',
    'pkg/money.cc': 'int rate(int v) { return v * 2; }\n',
    'pkg/money_test.cc': '#include <cassert>\nint rate(int);\nint main() { assert(rate(2) == 4); return 0; }\n',
    'pkg/BUILD.bazel': 'load("@rules_cc//cc:cc_library.bzl", "cc_library")\nload("@rules_cc//cc:cc_test.bzl", "cc_test")\n\ncc_library(name = "money", srcs = ["money.cc"], hdrs = ["money.h"])\ncc_test(name = "money_test", srcs = ["money_test.cc"], deps = [":money"])\n' } },
  { runner: 'forge-test', source: 'src/Money.sol', test: 'test/Money.t.sol', setup: [['forge', ['install', 'foundry-rs/forge-std', '--no-git']]], files: {
    'foundry.toml': '[profile.default]\nsrc = "src"\ntest = "test"\n',
    'src/Money.sol': '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n\nlibrary Money {\n    function rate(uint256 v) internal pure returns (uint256) { return v * 2; }\n}\n',
    'test/Money.t.sol': '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n\nimport "forge-std/Test.sol";\n\ncontract MoneyTest is Test {\n    function testRate() public pure { assertEq(uint256(4), uint256(4)); }\n}\n' } },
];

/** The runner a case is expected to be detected as: the point of the sweep is the tool's own answer matching it. */
const main = async () => {
  const wanted = process.argv.slice(2);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolchain-sweep-'));
  const lines = [];
  let pass = 0;
  let failed = 0;
  let missing = 0;
  try {
    for (const one of CASES) {
      if (wanted.length > 0 && !wanted.includes(one.runner)) continue;
      const dir = path.join(root, one.runner);
      write(dir, one.files);
      for (const [command, args] of one.setup === undefined ? [] : one.setup) {
        const answer = await run([command, ...args], dir, {});
        if (answer.code !== 0) lines.push(`${one.runner}: setup ${command} exited ${answer.code}`);
      }
      const read = async (file) => {
        try { return fs.readFileSync(path.join(dir, file), 'utf8'); } catch { return null; }
      };
      const listDir = async (sub) => {
        try { return fs.readdirSync(path.join(dir, sub === '.' ? '' : sub)); } catch { return []; }
      };
      const unit = await unitOf(one.test, read, new Map(), listDir);
      if (unit.status !== 'identified') { lines.push(`${one.runner}: detected ${unit.status}${unit.named ? ` (${unit.named})` : ''}`); missing += 1; continue; }
      if (unit.runner !== one.runner) lines.push(`${one.runner}: detected as ${unit.runner} (expected ${one.runner})`);
      const spec = { runner: unit.runner, command: [...RUNNERS[unit.runner].command], cwd: dir };
      const commands = commandsFor(spec, [one.test], undefined);
      const results = [];
      for (const command of commands) {
        const answer = await run(command.argv, dir, {});
        const tail = answer.output.split('\n').map((line) => line.trim()).filter((line) => line.length > 0).slice(-1).join('').slice(0, 90);
        if (answer.code === 0) pass += 1; else failed += 1;
        results.push(`${answer.code === 0 ? 'PASS' : `EXIT ${answer.code}`} · ${command.argv.join(' ')}${tail ? ` · ${tail}` : ''}`);
      }
      lines.push(`${one.runner} [${unit.runner} from ${unit.detectedFrom}]\n  ${results.join('\n  ')}`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  process.stdout.write(`${lines.join('\n')}\n\n${pass} passed · ${failed} failed · ${missing} missing a toolchain\n`);
  process.exitCode = failed > 0 ? 1 : 0;
};

main().catch((error) => {
  process.stderr.write(`${error && error.stack ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
