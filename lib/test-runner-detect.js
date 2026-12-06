'use strict';
// S2: which runner this project uses, read from what the repository already declares. One table owns the argv each
// runner needs, so the model never supplies a command and the tool never becomes a second `bash`.
//
// Pure: the tree arrives as `readFile` and `exists`. The order is fixed, so the same checkout answers the same runner
// on every call, and a manifest the repository does not have costs one `exists`. The fingerprint covers every manifest
// consulted, which is what lets a cached record notice that the project changed.

const nodeCrypto = require('node:crypto');

/** The manifests whose content decides a runner, in the order they are tried. */
const MANIFESTS = Object.freeze(['Cargo.toml', 'go.mod', 'pyproject.toml', 'pytest.ini', 'tox.ini', 'setup.cfg', 'package.json']);

/** The argv each runner needs, and how it is told about one exact case — `null` where it has no title to filter by. */
const RUNNERS = Object.freeze({
  'node-test': Object.freeze({ command: Object.freeze(['node', '--test']), caseFilter: '--test-name-pattern' }),
  vitest: Object.freeze({ command: Object.freeze(['npx', 'vitest', 'run']), caseFilter: '-t' }),
  jest: Object.freeze({ command: Object.freeze(['npx', 'jest', '--runTestsByPath']), caseFilter: '-t' }),
  pytest: Object.freeze({ command: Object.freeze(['pytest']), caseFilter: '::' }),
  cargo: Object.freeze({ command: Object.freeze(['cargo', 'test']), caseFilter: null, targetFlag: '--test' }),
  'go-test': Object.freeze({ command: Object.freeze(['go', 'test']), caseFilter: null }),
});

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
  const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
  const merged = {};
  for (const section of sections) {
    const value = manifest[section];
    if (value !== null && typeof value === 'object') Object.assign(merged, value);
  }
  return merged;
}

/** Every manifest the tree carries, as `['name', 'content']` pairs, so the fingerprint covers all of them. */
function readManifests(readFile) {
  const read = [];
  for (const name of MANIFESTS) {
    const source = readFile(name);
    if (typeof source === 'string') read.push([name, source]);
  }
  return read;
}

/** The record a runner name and the place it was read answer together. */
function identified(runner, detectedFrom, read) {
  const spec = RUNNERS[runner];
  return {
    status: 'identified',
    runner,
    command: [...spec.command],
    caseFilter: spec.caseFilter,
    targetFlag: spec.targetFlag === undefined ? null : spec.targetFlag,
    detectedFrom,
    fingerprint: fingerprintOf(read),
  };
}

/** A stable digest of the manifests read, so a changed project is a changed record. */
function fingerprintOf(read) {
  const hash = nodeCrypto.createHash('sha256');
  for (const [name, source] of read) hash.update(name).update('\0').update(source).update('\0');
  return hash.digest('hex');
}

/**
 * S2: the runner this project declares, or `{ status: 'unidentified' }` when it declares none. The order is the
 * contract: a Rust crate, a Go module, a pytest project, a package.json, and finally the test files themselves.
 */
function detectRunner(input = {}) {
  const readFile = typeof input.readFile === 'function' ? input.readFile : () => null;
  const testFiles = Array.isArray(input.testFiles) ? input.testFiles : [];
  const read = readManifests(readFile);
  const found = (name) => {
    const entry = read.find(([candidate]) => candidate === name);
    return entry === undefined ? null : entry[1];
  };

  if (found('Cargo.toml') !== null) return identified('cargo', 'Cargo.toml', read);
  if (found('go.mod') !== null) return identified('go-test', 'go.mod', read);
  for (const name of ['pyproject.toml', 'pytest.ini', 'tox.ini', 'setup.cfg']) {
    const source = found(name);
    if (source !== null && /pytest/i.test(source)) return identified('pytest', name, read);
  }

  const manifest = found('package.json') === null ? null : jsonOf(found('package.json'));
  if (manifest !== null) {
    const script = testScriptOf(manifest);
    if (script.includes('node --test')) return identified('node-test', 'package.json#scripts.test', read);
    const dependencies = dependenciesOf(manifest);
    if (Object.hasOwn(dependencies, 'vitest') || script.includes('vitest')) return identified('vitest', 'package.json', read);
    if (Object.hasOwn(dependencies, 'jest') || script.includes('jest')) return identified('jest', 'package.json', read);
    if (script.includes('node')) return identified('node-test', 'package.json#scripts.test', read);
  }

  for (const file of testFiles) {
    const source = readFile(file);
    if (typeof source === 'string' && /(?:require\('node:test'\)|from 'node:test')/.test(source)) return identified('node-test', file, read);
  }

  return { status: 'unidentified', fingerprint: fingerprintOf(read) };
}

module.exports = { detectRunner, MANIFESTS, RUNNERS };
