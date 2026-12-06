'use strict';
// S10/S11: the UNIT of a file — the nearest directory, walking up to the project root, whose manifests name a runner.
// A repository is not one runner: a Python backend beside a TypeScript frontend, a Cargo workspace of crates, a Go module
// beside a Node tool. Each unit has its own runner, its own working directory and its own idea of what a test file is,
// so the question "which runner?" is asked of a FILE, never of the project.
//
// Every read goes through one async seam and every directory is detected once per call: a monorepo with a thousand
// files under forty manifests reads forty manifest sets, not a thousand.

const nodePath = require('node:path');
const { detectRunner, looksLikeTest, MANIFESTS, MANIFEST_PATTERNS } = require('./test-runner-detect.js');

/** The test files a detection may read to recognise a runner no manifest names (a lone `node:test` import). */
const NODE_TEST_IMPORT = /(?:require\('node:test'\)|from 'node:test')/;

/** Every directory from a file's own up to the project root, nearest first: `a/b/c.ts` → `a/b`, `a`, `.`. */
function chainOf(file) {
  const chain = [];
  let dir = nodePath.posix.dirname(String(file).replace(/\\/g, '/'));
  for (;;) {
    chain.push(dir === '' ? '.' : dir);
    if (dir === '.' || dir === '' || dir === '/') return chain;
    dir = nodePath.posix.dirname(dir);
  }
}

/** A name inside a unit directory, relative to the project root. */
const inside = (dir, name) => (dir === '.' ? name : `${dir}/${name}`);

/**
 * What one directory's manifests say, read once: the detection record, or `null` when no manifest sits there. When the
 * caller can list a directory, the names it holds are offered too, which is the only way a manifest that carries its own
 * name — \`MyApp.csproj\` — is ever found.
 */
async function detectAt(dir, read, memo, listDir) {
  if (memo.has(dir)) return memo.get(dir);
  const names = typeof listDir === 'function' ? await Promise.resolve(listDir(dir)) : [];
  const carried = [];
  for (const [, pattern] of MANIFEST_PATTERNS) {
    for (const name of Array.isArray(names) ? names : []) if (pattern.test(name) && !carried.includes(name)) carried.push(name);
  }
  const sources = new Map();
  let any = false;
  for (const name of [...MANIFESTS, ...carried]) {
    const source = await Promise.resolve(read(inside(dir, name)));
    if (typeof source === 'string') { sources.set(name, source); any = true; }
  }
  const fileNames = carried.map((name) => name);
  const answer = any ? detectRunner({ readFile: (name) => (sources.has(name) ? sources.get(name) : null), testFiles: [], fileNames }) : null;
  memo.set(dir, answer);
  return answer;
}

/**
 * The unit one file belongs to: `{ dir, runner, status, detectedFrom, detail, named }`. `identified` carries the runner;
 * `unidentified` carries the project's own test script when it declares one the table cannot drive; `unsupported` names
 * the ecosystem a manifest declared that this package has no runner for.
 */
async function unitOf(file, read, memo = new Map(), listDir = null) {
  let fallback = null;
  for (const dir of chainOf(file)) {
    const found = await detectAt(dir, read, memo, listDir);
    if (found === null) continue;
    if (found.status === 'identified') {
      return { dir, runner: found.runner, status: 'identified', detectedFrom: found.detectedFrom, detail: null, named: null };
    }
    if (found.status === 'unsupported' && fallback === null) {
      fallback = { dir, runner: null, status: 'unsupported', detectedFrom: found.detectedFrom, detail: null, named: found.runner };
    } else if (found.status === 'unidentified' && fallback === null && found.detail !== null && found.detail !== undefined) {
      fallback = { dir, runner: null, status: 'unidentified', detectedFrom: null, detail: found.detail, named: null };
    }
  }
  // No manifest names a runner: a test that imports `node:test` is still a node test, the one runner that needs none.
  // Only a file the table already calls a test is read for that: a source file answers nothing about the runner.
  if (looksLikeTest(file)) {
    const source = await Promise.resolve(read(String(file)));
    if (typeof source === 'string' && NODE_TEST_IMPORT.test(source)) {
      return { dir: '.', runner: 'node-test', status: 'identified', detectedFrom: String(file), detail: null, named: null };
    }
  }
  return fallback !== null ? fallback : { dir: '.', runner: null, status: 'unidentified', detectedFrom: null, detail: null, named: null };
}

/** The unit of every file in a list, sharing one memo so each directory is read once. */
async function unitsFor(files, read, listDir = null) {
  const memo = new Map();
  const units = new Map();
  for (const file of files) {
    if (!units.has(file)) units.set(file, await unitOf(file, read, memo, listDir));
  }
  return units;
}

module.exports = { unitOf, unitsFor, chainOf };
