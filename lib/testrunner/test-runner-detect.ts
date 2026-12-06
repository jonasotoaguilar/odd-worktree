'use strict';
// S2: which runner this project uses, read from what the repository already declares, and how that runner is told
// about one file or one case. Both facts live in ONE table, so covering another language is a row and not a branch.
//
// Pure: the tree arrives as `readFile` and `exists`. The order is fixed, so the same checkout answers the same runner
// on every call. The fingerprint covers every manifest consulted, which is what lets a cached record notice a change.

const nodeCrypto = require('node:crypto');
const nodePath = require('node:path');

/** A file's class name: the selector most JVM and .NET runners want. */
const stem = (file) => nodePath.basename(String(file)).replace(/\.[^.]+$/, '');
/** The directory a Go test file's package lives in. */
const goPackage = (file) => {
  const dir = nodePath.dirname(String(file));
  return dir === '.' ? '.' : `./${dir}`.replace(/\\/g, '/');
};
/** The target a path names inside a Bazel workspace: `pkg/foo/bar.cc` is `//pkg/foo:bar`. */
const bazelTarget = (file) => {
  const dir = nodePath.dirname(String(file));
  return `//${dir === '.' ? '' : dir}:${stem(file)}`;
};

/** Every runner this package can drive. `file` builds the argv tail for one test file; `one` for one exact case. */
const RUNNERS = Object.freeze({
  // ---- JavaScript and TypeScript ----
  'node-test': Object.freeze({
    command: Object.freeze(['node', '--test']),
    file: (file) => [file],
    one: (file, entry) => ['--test-name-pattern', escapeRegex(entry.title), file],
    // The flag repeats, so every case of one file travels in ONE process: filtering never costs a second start.
    many: (file, entries) => [...entries.flatMap((entry) => ['--test-name-pattern', escapeRegex(entry.title)]), file],
    shape: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/,
  }),
  vitest: Object.freeze({ command: Object.freeze(['npx', 'vitest', 'run']), file: (file) => [file], one: (file, entry) => ['-t', entry.title, file], shape: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/ }),
  jest: Object.freeze({ command: Object.freeze(['npx', 'jest', '--runTestsByPath']), file: (file) => [file], one: (file, entry) => ['-t', entry.title, file], shape: /(?:^|\/)(?:__tests__\/|[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$)/ }),
  mocha: Object.freeze({ command: Object.freeze(['npx', 'mocha']), file: (file) => [file], one: (file, entry) => ['--grep', entry.title, file], shape: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/ }),
  ava: Object.freeze({ command: Object.freeze(['npx', 'ava']), file: (file) => [file], one: (file, entry) => ['--match', entry.title, file], shape: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/ }),
  playwright: Object.freeze({ command: Object.freeze(['npx', 'playwright', 'test']), file: (file) => [file], one: (file, entry) => ['-g', escapeRegex(entry.title), file], shape: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/ }),
  bun: Object.freeze({ command: Object.freeze(['bun', 'test']), file: (file) => [file], one: (file, entry) => ['-t', entry.title, file], shape: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/ }),
  deno: Object.freeze({ command: Object.freeze(['deno', 'test']), file: (file) => [file], one: (file, entry) => ['--filter', entry.title, file], shape: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/ }),

  // ---- Python ----
  pytest: Object.freeze({ command: Object.freeze(['pytest']), file: (file) => [file], one: (file, entry) => [`${file}::${entry.title}`], many: (file, entries) => entries.map((entry) => `${file}::${entry.title}`), shape: /(?:^|\/)(?:tests?\/|test_[^/]+\.py$|[^/]+_test\.py$)/ }),
  unittest: Object.freeze({ command: Object.freeze(['python', '-m', 'unittest']), file: (file) => [pyModule(file)], one: (file, entry) => [`${pyModule(file)}.${stem(entry.title)}`], shape: /(?:^|\/)(?:tests?\/|test_[^/]+\.py$|[^/]+_test\.py$)/ }),

  // ---- Rust, Go ----
  cargo: Object.freeze({ command: Object.freeze(['cargo', 'test']), batched: (files) => files.flatMap((file) => ['--test', stem(file)]), shape: /(?:^|\/)tests\/[^/]+\.rs$/ }),
  'go-test': Object.freeze({ command: Object.freeze(['go', 'test']), batched: (files) => files.map(goPackage), shape: /_test\.go$/ }),

  // ---- JVM ----
  maven: Object.freeze({ command: Object.freeze(['mvn', '-q', '-DfailIfNoTests=false', 'test']), file: (file) => [`-Dtest=${stem(file)}`], one: (file, entry) => [`-Dtest=${stem(file)}#${methodOf(entry.title)}`], shape: /(?:^|\/)(?:src\/test|test)\/.*\.(?:java|kt|scala)$/ }),
  gradle: Object.freeze({ command: Object.freeze(['./gradlew', 'test']), file: (file) => [`--tests`, stem(file)], one: (file, entry) => ['--tests', `${stem(file)}.${methodOf(entry.title)}`], shape: /(?:^|\/)(?:src\/test|test)\/.*\.(?:java|kt|scala)$/ }),
  sbt: Object.freeze({ command: Object.freeze(['sbt']), file: (file) => [`testOnly ${stem(file)}`], one: (file, entry) => [`testOnly ${stem(file)} -- ${methodOf(entry.title)}`], shape: /(?:^|\/)src\/test\/.*\.scala$/ }),

  // ---- .NET ----
  dotnet: Object.freeze({ command: Object.freeze(['dotnet', 'test']), file: (file) => ['--filter', `FullyQualifiedName~${stem(file)}`], one: (file, entry) => ['--filter', `FullyQualifiedName~${stem(file)}.${methodOf(entry.title)}`], shape: /(?:^|\/)[^/]+Tests?\.cs$/ }),

  // ---- Ruby, PHP, Elixir ----
  rspec: Object.freeze({ command: Object.freeze(['bundle', 'exec', 'rspec']), file: (file) => [file], one: (file, entry) => [`${file}:${entry.line}`], many: (file, entries) => entries.map((entry) => `${file}:${entry.line}`), shape: /(?:^|\/)_?spec(?:s)?\/.*_spec\.rb$|_spec\.rb$/ }),
  phpunit: Object.freeze({ command: Object.freeze(['vendor/bin/phpunit']), file: (file) => [file], one: (file, entry) => ['--filter', methodOf(entry.title)], shape: /(?:^|\/)[^/]+Test\.php$/ }),
  mix: Object.freeze({ command: Object.freeze(['mix', 'test']), file: (file) => [file], one: (file, entry) => [`${file}:${entry.line}`], many: (file, entries) => entries.map((entry) => `${file}:${entry.line}`), shape: /(?:^|\/)test\/.*_test\.exs$/ }),

  // ---- Swift, Dart, Lua, Perl, OCaml, R ----
  swift: Object.freeze({ command: Object.freeze(['swift', 'test']), file: (file) => ['--filter', stem(file)], one: (file, entry) => ['--filter', `${stem(file)}/${methodOf(entry.title)}`], shape: /(?:^|\/)Tests?\/.*\.swift$/ }),
  dart: Object.freeze({ command: Object.freeze(['dart', 'test']), file: (file) => [file], one: (file, entry) => ['--name', entry.title, file], shape: /_test\.dart$/ }),
  busted: Object.freeze({ command: Object.freeze(['busted']), file: (file) => [file], one: (file, entry) => [`${file}:${entry.line}`], many: (file, entries) => entries.map((entry) => `${file}:${entry.line}`), shape: /_spec\.lua$/ }),
  prove: Object.freeze({ command: Object.freeze(['prove']), file: (file) => [file], one: null, shape: /\.t$/ }),
  dune: Object.freeze({ command: Object.freeze(['dune', 'test']), file: (file) => [file], one: null, shape: /(?:^|\/)test\/.*\.ml$/ }),
  testthat: Object.freeze({
    command: Object.freeze(['Rscript', '-e']),
    // S16: `test_file()` alone does not load a package, so a package's own test fails with "could not find function" —
    // a red test that is really a missing environment. A package is loaded first when its DESCRIPTION is there, and a
    // plain script project runs exactly as before.
    file: (file) => [`if (file.exists("DESCRIPTION")) pkgload::load_all(".", quiet = TRUE); testthat::test_file("${file}")`],
    one: null,
    shape: /(?:^|\/)tests\/testthat\/.*\.R$/,
  }),

  // ---- Build systems that name targets, not files ----
  bazel: Object.freeze({ command: Object.freeze(['bazel', 'test']), file: (file) => [bazelTarget(file)], one: null, shape: /(?:^|\/)(?:[^/]+_(?:test|spec)|test_[^/]+)\.[a-z]+$/ }),
  // A build system names tests, not files: `ctest -R <source stem>` matches nothing and still exits 0, which reads as a
  // passing suite. The only honest way to run it is its whole set, so it is batched like cargo and go.
  ctest: Object.freeze({ command: Object.freeze(['ctest', '--output-on-failure']), batched: () => [], one: null, shape: /(?:^|\/)(?:tests?\/|test_[^/]+\.|.*_test\.)/ }),
  'forge-test': Object.freeze({ command: Object.freeze(['forge', 'test']), file: (file) => ['--match-path', file], one: (file, entry) => ['--match-test', methodOf(entry.title)], shape: /(?:^|\/)test\/.*\.t\.sol$/ }),
});

/** A title as a regex literal, so a `(` or a `*` in a test name never changes what the runner matches. */
function escapeRegex(title) {
  return String(title === null || title === undefined ? '' : title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The identifier a title starts with: JVM and .NET filters name a method, not a sentence. */
function methodOf(title) {
  const first = String(title === null || title === undefined ? '' : title).trim().split(/[\s(]/)[0];
  return first.replace(/[^\w$]/g, '') || stem(title);
}

/** A Python file as the module `python -m unittest` imports: `tests/test_x.py` is `tests.test_x`. */
function pyModule(file) {
  return String(file).replace(/\.py$/, '').replace(/\//g, '.');
}

/**
 * One `[label, name pattern, content signal, runner]` manifest row: the label names the shape for a reader, the name
 * pattern finds a manifest whose name is its own, and the content signal is what confirms the ecosystem.
 */
type ManifestPatternRow = readonly [label: string, name: RegExp, signal: RegExp, runner: string];

/** One `[manifest, signal, runner]` row: the manifest that identifies a runner, and the content that confirms it. */
type SignalRow = readonly [manifest: string, signal: RegExp, runner: string];

/** One `[signal, runner]` row of the package.json family: the script or dependency, then the runner it names. */
type PackageSignalRow = readonly [signal: RegExp, runner: string];

/**
 * The manifests whose name is the project's own: a .NET project file is `MyApp.csproj`, never a fixed name, so it is
 * found by pattern in the directory that holds it rather than by looking for a name.
 */
const MANIFEST_PATTERNS: ReadonlyArray<ManifestPatternRow> = Object.freeze([
  ['/\.csproj$/', /.csproj$/, /<Project/, 'dotnet'],
  ['/\.fsproj$/', /\.fsproj$/, /<Project/, 'dotnet'],
  ['/\.vbproj$/', /\.vbproj$/, /<Project/, 'dotnet'],
  ['/\.sln$/', /\.sln$/, /Microsoft Visual Studio Solution/, 'dotnet'],
]);

/** The manifests whose content decides a runner, in the order they are tried. */
const MANIFESTS = Object.freeze([
  'Cargo.toml',
  'go.mod',
  'pyproject.toml',
  'pytest.ini',
  'tox.ini',
  'setup.cfg',
  'composer.json',
  'phpunit.xml',
  'phpunit.xml.dist',
  'Gemfile',
  'mix.exs',
  'Package.swift',
  'pubspec.yaml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'build.sbt',
  'WORKSPACE',
  'WORKSPACE.bazel',
  'MODULE.bazel',
  'CMakeLists.txt',
  'meson.build',
  'foundry.toml',
  'dune-project',
  'cpanfile',
  '.busted',
  'DESCRIPTION',
  'deno.json',
  'bun.lockb',
  'package.json',
]);

const SIGNALS: ReadonlyArray<SignalRow> = Object.freeze([
  ['Cargo.toml', /\[package\]|\[workspace\]/, 'cargo'],
  ['go.mod', /^module\s/m, 'go-test'],
  ['pyproject.toml', /pytest|testpaths|\[project\]/, 'pytest'],
  ['pytest.ini', /./, 'pytest'],
  ['tox.ini', /pytest|commands/, 'pytest'],
  ['setup.cfg', /\[tool:pytest\]|testpaths/, 'pytest'],
  ['composer.json', /phpunit/, 'phpunit'],
  ['phpunit.xml', /phpunit/, 'phpunit'],
  ['phpunit.xml.dist', /phpunit/, 'phpunit'],
  ['Gemfile', /rspec/, 'rspec'],
  ['mix.exs', /defmodule|use Mix\.Project|ex_unit|test/, 'mix'],
  ['Package.swift', /testTarget|swift-tools/, 'swift'],
  ['pubspec.yaml', /flutter|test/, 'dart'],
  ['pom.xml', /surefire|junit|testng/, 'maven'],
  ['build.gradle', /test|junit/, 'gradle'],
  ['build.gradle.kts', /test|junit/, 'gradle'],
  ['build.sbt', /scalatest|munit|specs2|test/, 'sbt'],
  ['WORKSPACE', /./, 'bazel'],
  ['WORKSPACE.bazel', /./, 'bazel'],
  ['MODULE.bazel', /./, 'bazel'],
  ['CMakeLists.txt', /enable_testing|add_test|ctest/, 'ctest'],
  ['meson.build', /test\(/, 'meson'],
  ['foundry.toml', /./, 'forge-test'],
  ['dune-project', /./, 'dune'],
  ['cpanfile', /./, 'prove'],
  ['.busted', /./, 'busted'],
  ['DESCRIPTION', /testthat/, 'testthat'],
  ['deno.json', /test/, 'deno'],
]);

/** The package.json family: the script, then the dependency that names the runner. */
const PACKAGE_FAMILY: ReadonlyArray<PackageSignalRow> = Object.freeze([
  [/node --test/, 'node-test'],
  [/vitest/, 'vitest'],
  [/jest/, 'jest'],
  [/mocha/, 'mocha'],
  [/ava\b/, 'ava'],
  [/playwright/, 'playwright'],
  [/bun test/, 'bun'],
  [/deno test/, 'deno'],
]);

const PACKAGE_DEPENDENCY = Object.freeze([
  ['vitest', 'vitest'],
  ['jest', 'jest'],
  ['@playwright/test', 'playwright'],
  ['mocha', 'mocha'],
  ['ava', 'ava'],
  ['node:test', 'node-test'],
]);

/** The test file shapes the package tests with no manifest at all answer `node-test`, by importing node:test. */
const NODE_TEST_IMPORT = /(?:require\('node:test'\)|from 'node:test')/;

/** The JSON a manifest carries, or null when it is not JSON this call can read. */
function jsonOf(source) {
  try {
    const parsed = JSON.parse(String(source));
    return parsed !== null && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** The script a package.json declares under `scripts.test`, as one lowercased line. */
function testScriptOf(manifest) {
  const scripts = manifest !== null && typeof manifest.scripts === 'object' && manifest.scripts !== null ? manifest.scripts : {};
  return typeof scripts.test === 'string' ? scripts.test.trim().toLowerCase() : '';
}

/** The dependencies a package.json declares, whatever section they sit in. */
function dependenciesOf(manifest) {
  if (manifest === null) return {};
  const merged = {};
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const value = manifest[section];
    if (value !== null && typeof value === 'object') Object.assign(merged, value);
  }
  return merged;
}

/** Every manifest the tree carries, as `[name, content]` pairs, so the fingerprint covers all of them. */
function readManifests(readFile, extra = []) {
  const read = [];
  for (const name of [...MANIFESTS, ...extra]) {
    const source = readFile(name);
    if (typeof source === 'string') read.push([name, source]);
  }
  return read;
}

/** A stable digest of the manifests read, so a changed project is a changed record. */
function fingerprintOf(read) {
  const hash = nodeCrypto.createHash('sha256');
  for (const [name, source] of read) hash.update(name).update('\0').update(source).update('\0');
  return hash.digest('hex');
}

/**
 * The record one runner and the place it was read answer together. A manifest can name an ecosystem this table has no row
 * for (a `meson.build` that declares tests): that is a fact of its own — `unsupported` — and never a runner to drive.
 */
function identified(runner, detectedFrom, read) {
  const spec = RUNNERS[runner];
  if (spec === undefined) return { status: 'unsupported', runner, detectedFrom, fingerprint: fingerprintOf(read) };
  return {
    status: 'identified',
    runner,
    command: [...spec.command],
    batched: typeof spec.batched === 'function',
    detectedFrom,
    fingerprint: fingerprintOf(read),
  };
}

/** What a detection is given: the manifest reader, the test files it may read, and the names its directory holds. */
interface DetectRunnerInput {
  readFile?: ((file: string) => any) | undefined;
  testFiles?: string[] | undefined;
  fileNames?: string[] | undefined;
}

/**
 * S2: the runner this project declares, or `{ status: 'unidentified' }` when it declares none. The order is the
 * contract: a Rust crate, a Go module, then the language manifests in one fixed list, and the package.json family last
 * because it is the most common and the most ambiguous.
 */
function detectRunner(input: DetectRunnerInput = {}) {
  const readFile = typeof input.readFile === 'function' ? input.readFile : () => null;
  const testFiles = Array.isArray(input.testFiles) ? input.testFiles : [];
  // The names the directory really holds, when the caller can say: a manifest such as `MyApp.csproj` has no fixed name.
  const names = Array.isArray(input.fileNames) ? input.fileNames : [];
  const patternNames = [];
  for (const [, pattern] of MANIFEST_PATTERNS) {
    for (const name of names) if (pattern.test(name) && !patternNames.includes(name)) patternNames.push(name);
  }
  const read = readManifests(readFile, patternNames);
  const found = (name) => {
    const entry = read.find(([candidate]) => candidate === name);
    return entry === undefined ? null : entry[1];
  };

  for (const [name, signal, runner] of SIGNALS) {
    const source = found(name);
    if (source !== null && signal.test(source)) return identified(runner, name, read);
  }
  // A project file that carries its own name is read like any other manifest, once the directory named it.
  for (const [, pattern, signal, runner] of MANIFEST_PATTERNS) {
    const name = patternNames.find((candidate) => pattern.test(candidate));
    if (name === undefined) continue;
    const source = found(name);
    if (source !== null && signal.test(source)) return identified(runner, name, read);
  }

  const packaged = found('package.json');
  const manifest = packaged === null ? null : jsonOf(packaged);
  if (manifest !== null) {
    const script = testScriptOf(manifest);
    for (const [signal, runner] of PACKAGE_FAMILY) if (signal.test(script)) return identified(runner, 'package.json#scripts.test', read);
    const dependencies = dependenciesOf(manifest);
    for (const [dependency, runner] of PACKAGE_DEPENDENCY) if (Object.hasOwn(dependencies, dependency)) return identified(runner, 'package.json', read);
  }

  for (const file of testFiles) {
    const source = readFile(file);
    if (typeof source === 'string' && NODE_TEST_IMPORT.test(source)) return identified('node-test', file, read);
  }

  // A project can declare its own script and no runner this table can drive: that is a fact worth carrying, because
  // the remedy is different from "nothing was declared".
  const custom = manifest === null ? '' : testScriptOf(manifest);
  return { status: 'unidentified', detail: custom.length > 0 ? custom : null, fingerprint: fingerprintOf(read) };
}

/** True when this runner would accept the file as a test: the run never touches anything else. */
function isTestFile(runner, file) {
  const spec = RUNNERS[runner];
  return spec === undefined || spec.shape === undefined ? true : spec.shape.test(String(file));
}

/**
 * Whether any row of the table would call this file a test. The map errs wide on purpose: a project may name its suite
 * with a suffix this table does not know (`.devtest.ts`, `.maintest.ts`) inside a directory one row does (`tests/`), and
 * losing such a file is worse than listing a helper beside it. The run is where the project's own runner narrows again.
 */
function looksLikeTest(file) {
  const name = String(file);
  return Object.values(RUNNERS).some((spec) => spec.shape !== undefined && spec.shape.test(name));
}

/** The argv tail that names one file, or the whole command when the runner batches every target into one run. */
function fileArgs(runner, file) {
  const spec = RUNNERS[runner];
  return spec === undefined || typeof spec.file !== 'function' ? [] : spec.file(file);
}

/** The argv tail that names every selected case of one file in one invocation, or null when it cannot. */
function casesArgs(runner, file, entries) {
  const spec = RUNNERS[runner];
  return spec === undefined || typeof spec.many !== 'function' ? null : spec.many(file, entries);
}

/** The argv tail that names one exact case, or null when this runner cannot be told about a single case. */
function caseArgs(runner, file, entry) {
  const spec = RUNNERS[runner];
  return spec === undefined || typeof spec.one !== 'function' ? null : spec.one(file, entry);
}

/** One invocation for every target of a batching runner, or null when it does not batch. */
function batchArgs(runner, files) {
  const spec = RUNNERS[runner];
  return spec === undefined || typeof spec.batched !== 'function' ? null : spec.batched(files);
}

module.exports = { detectRunner, isTestFile, looksLikeTest, fileArgs, caseArgs, casesArgs, batchArgs, RUNNERS, MANIFESTS, MANIFEST_PATTERNS, SIGNALS };
