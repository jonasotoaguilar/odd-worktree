'use strict';
// S2: the project's own test runner and how it is told about one file or one case. Both come from one table, so this
// suite covers the table family by family — a tree is two seams, and every case here is a manifest shape.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detectRunner, isTestFile, fileArgs, caseArgs, casesArgs, batchArgs, MANIFESTS } = require('../../lib/testrunner/test-runner-detect.ts');

/** A tree as two seams: the files it has, read by their repository-relative name. */
function tree(files, testFiles = []) {
  const readFile = (name) => (Object.hasOwn(files, name) ? files[name] : null);
  const exists = (name) => Object.hasOwn(files, name);
  return { readFile, exists, testFiles };
}

/** The runner a single manifest answers, or 'unidentified'. */
function runnerOf(files) {
  const found = detectRunner(tree(files));
  return found.status === 'identified' ? found.runner : 'unidentified';
}

test('S2: the manifest order is fixed, so one repository cannot answer two runners on two calls', () => {
  const found = detectRunner(tree({ 'Cargo.toml': '[package]\nname = "x"\n', 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) }));
  assert.equal(found.runner, 'cargo');
  assert.equal(found.detectedFrom, 'Cargo.toml');
  assert.match(found.fingerprint, /^[0-9a-f]{64}$/);
});

test('S2: a tree that declares no runner is marked unidentified, never guessed', () => {
  assert.deepEqual(detectRunner(tree({ 'README.md': '# x\n' })).status, 'unidentified');
});

test('S2: every language manifest this package drives is one row of the same table', () => {
  const families = {
    'Cargo.toml': ['cargo', '[package]\nname = "x"\n'],
    'go.mod': ['go-test', 'module x\n'],
    'pyproject.toml': ['pytest', '[tool.pytest.ini_options]\ntestpaths = ["tests"]\n'],
    'composer.json': ['phpunit', '{"require-dev":{"phpunit/phpunit":"^10"}}'],
    'Gemfile': ['rspec', "gem 'rspec'\n"],
    'mix.exs': ['mix', 'def project do\n  [test: true]\nend\n'],
    'Package.swift': ['swift', 'let package = Package(name: "x", targets: [.testTarget(name: "T")])\n'],
    'pubspec.yaml': ['dart', 'name: x\ndev_dependencies:\n  test: any\n'],
    'pom.xml': ['maven', '<project><artifactId>surefire</artifactId></project>\n'],
    'build.gradle': ['gradle', 'test { useJUnitPlatform() }\n'],
    'build.sbt': ['sbt', 'libraryDependencies += "org.scalatest" %% "scalatest" % "3"\n'],
    'WORKSPACE': ['bazel', 'workspace(name = "x")\n'],
    'CMakeLists.txt': ['ctest', 'enable_testing()\n'],
    'foundry.toml': ['forge-test', '[profile.default]\n'],
    'dune-project': ['dune', '(lang dune 3.0)\n'],
    'cpanfile': ['prove', "requires 'Test::More';\n"],
    'DESCRIPTION': ['testthat', 'Suggests: testthat\n'],
    'deno.json': ['deno', '{"tasks":{"test":"deno test"}}\n'],
  };
  for (const [manifest, [runner, content]] of Object.entries(families)) {
    assert.equal(runnerOf({ [manifest]: content }), runner, manifest);
  }
});

test('S2: a package.json answers by its script first and its dependencies second', () => {
  assert.equal(runnerOf({ 'package.json': JSON.stringify({ scripts: { test: 'node --test tools/*.test.js' } }) }), 'node-test');
  assert.equal(runnerOf({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '^2' } }) }), 'vitest');
  assert.equal(runnerOf({ 'package.json': JSON.stringify({ scripts: { test: 'mocha tests' } }) }), 'mocha');
  assert.equal(runnerOf({ 'package.json': JSON.stringify({ scripts: { test: 'playwright test' } }) }), 'playwright');
  assert.equal(runnerOf({ 'package.json': JSON.stringify({ scripts: { test: 'bun test' } }) }), 'bun');
  assert.equal(runnerOf({ 'package.json': JSON.stringify({ devDependencies: { jest: '^29' } }) }), 'jest');
  assert.equal(runnerOf({ 'package.json': JSON.stringify({ devDependencies: { ava: '^6' } }) }), 'ava');
});

test('S2: a project with its own test script says which script, so the remedy is not a guess', () => {
  const found = detectRunner(tree({ 'package.json': JSON.stringify({ scripts: { test: 'node scripts/run-suite.mjs' } }) }));
  assert.equal(found.status, 'unidentified');
  assert.equal(found.detail, 'node scripts/run-suite.mjs');
  const empty = detectRunner(tree({ 'README.md': '# x\n' }));
  assert.equal(empty.detail, null, 'nothing declared is not the same as a script this table cannot drive');
});

test('S2: with no manifest, a test file that imports node:test still identifies the runner', () => {
  const found = detectRunner(tree({ 'tools/a.test.js': "const { test } = require('node:test');\n" }, ['tools/a.test.js']));
  assert.equal(found.runner, 'node-test');
  assert.equal(found.detectedFrom, 'tools/a.test.js');
});

test('S2: the fingerprint follows the manifests, so a changed one is a different fingerprint', () => {
  const first = detectRunner(tree({ 'Cargo.toml': '[package]\nname = "x"\n' }));
  const same = detectRunner(tree({ 'Cargo.toml': '[package]\nname = "x"\n' }));
  const changed = detectRunner(tree({ 'Cargo.toml': '[package]\nname = "y"\n' }));
  assert.equal(first.fingerprint, same.fingerprint);
  assert.notEqual(first.fingerprint, changed.fingerprint);
});

test('S3: a file is only run when the runner would call it a test', () => {
  assert.equal(isTestFile('node-test', 'tools/a.test.js'), true);
  assert.equal(isTestFile('node-test', 'lib/changed-tests.js'), false, 'a source file whose name mentions tests is no test');
  assert.equal(isTestFile('go-test', 'pkg/a/a_test.go'), true);
  assert.equal(isTestFile('cargo', 'crates/core/tests/catalog.rs'), true);
  assert.equal(isTestFile('cargo', 'crates/core/src/lib.rs'), false, 'a Rust unit test lives inside its source file');
  assert.equal(isTestFile('pytest', 'tests/test_money.py'), true);
  assert.equal(isTestFile('dotnet', 'Tests/MoneyTests.cs'), true);
});

test('S3: each family is told about one file in its own words', () => {
  assert.deepEqual(fileArgs('node-test', 'tools/a.test.js'), ['tools/a.test.js']);
  assert.deepEqual(fileArgs('pytest', 'tests/test_money.py'), ['tests/test_money.py']);
  assert.deepEqual(fileArgs('unittest', 'tests/test_money.py'), ['tests.test_money']);
  assert.deepEqual(fileArgs('maven', 'src/test/java/com/x/MoneyTest.java'), ['-Dtest=MoneyTest']);
  assert.deepEqual(fileArgs('gradle', 'src/test/java/com/x/MoneyTest.java'), ['--tests', 'MoneyTest']);
  assert.deepEqual(fileArgs('dotnet', 'Tests/MoneyTests.cs'), ['--filter', 'FullyQualifiedName~MoneyTests']);
  assert.deepEqual(fileArgs('bazel', 'pkg/money/money_test.cc'), ['//pkg/money:money_test']);
  // S15: ctest names tests, not files. `-R <source stem>` matches nothing and still exits 0 — a false PASS — so the row
  // is batched: the whole test set is the only honest way to run it.
  assert.deepEqual(fileArgs('ctest', 'tests/test_money.cc'), [], 'no file argument exists');
  assert.deepEqual(batchArgs('ctest', ['tests/test_money.cc', 'src/a.c']), [], 'the suite runs as one');
  assert.deepEqual(fileArgs('swift', 'Tests/MoneyTests/MoneyTests.swift'), ['--filter', 'MoneyTests']);
});

test('S3: a case is handed over only where the runner can name one, and never invented', () => {
  const one = { title: 'rate (case)', line: 12 };
  assert.deepEqual(caseArgs('node-test', 'tools/a.test.js', one), ['--test-name-pattern', 'rate \\(case\\)', 'tools/a.test.js']);
  assert.deepEqual(caseArgs('pytest', 'tests/test_money.py', one), ['tests/test_money.py::rate (case)']);
  assert.deepEqual(caseArgs('rspec', 'spec/money_spec.rb', one), ['spec/money_spec.rb:12'], 'Ruby names a line');
  assert.deepEqual(caseArgs('maven', 'src/test/java/MoneyTest.java', one), ['-Dtest=MoneyTest#rate']);
  assert.deepEqual(caseArgs('gradle', 'src/test/java/MoneyTest.java', one), ['--tests', 'MoneyTest.rate']);
  assert.equal(caseArgs('cargo', 'crates/core/tests/catalog.rs', one), null, 'Rust has no title to filter by');
  assert.equal(caseArgs('go-test', 'pkg/a/a_test.go', one), null);
  assert.equal(caseArgs('ctest', 'tests/test_money.cc', one), null);
});

test('S3: a runner that takes many case paths at once gets them in one command', () => {
  const entries = [{ title: 'a', line: 3 }, { title: 'b', line: 9 }];
  assert.deepEqual(casesArgs('pytest', 'tests/test_m.py', entries), ['tests/test_m.py::a', 'tests/test_m.py::b']);
  assert.deepEqual(casesArgs('rspec', 'spec/m_spec.rb', entries), ['spec/m_spec.rb:3', 'spec/m_spec.rb:9']);
  assert.deepEqual(casesArgs('node-test', 'tools/a.test.js', entries), ['--test-name-pattern', 'a', '--test-name-pattern', 'b', 'tools/a.test.js']);
  assert.equal(casesArgs('vitest', 'a.test.ts', entries), null, 'vitest takes one title, so cases cost a process each');
});

test('S3: only a runner that pays per invocation gets every target in one command', () => {
  assert.deepEqual(batchArgs('cargo', ['crates/a/tests/x.rs', 'crates/a/tests/y.rs']), ['--test', 'x', '--test', 'y']);
  assert.deepEqual(batchArgs('go-test', ['pkg/a/a_test.go', 'pkg/b/b_test.go']), ['./pkg/a', './pkg/b']);
  assert.equal(batchArgs('node-test', ['tools/a.test.js']), null, 'node runs one file per process');
  assert.equal(batchArgs('maven', ['src/test/java/MoneyTest.java']), null);
});

test('S2: every manifest the table reads is a name the detector asks for', () => {
  const asked = new Set();
  const readFile = (name) => { asked.add(name); return null; };
  detectRunner({ readFile, testFiles: [] });
  for (const name of MANIFESTS) assert.ok(asked.has(name), `${name} is never asked for`);
});
