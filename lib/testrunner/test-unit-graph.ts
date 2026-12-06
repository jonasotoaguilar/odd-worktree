'use strict';
// S12: for a language whose tests compile together with their unit — a Go package, a Rust crate — a file graph is the
// wrong granularity. Any change in the unit can reach any test of it, and any unit that links it. The ecosystem's own tool
// states that graph exactly, so it is asked instead of guessed: `go list -json -test` for Go, `cargo metadata` for Rust.
//
// A provider answers `{ ok: true, tests, basis }` with test paths relative to the project, `null` when its toolchain could
// not answer (the caller then falls back and says so), and `undefined` when the runner has no provider because its file
// graph is already the right granularity. Every process goes through the `runTool` seam.

const nodePath = require('node:path');

const TOOL_TIMEOUT_MS = 120_000;

/** The project-relative form of an absolute path, always with forward slashes. */
const relative = (project, absolute) => nodePath.relative(project, absolute).split(nodePath.sep).join('/');

/**
 * The objects of a stream of concatenated JSON values, which is how `go list -json` prints: no array, no commas. A string
 * can hold braces, so the scan tracks quotes and escapes and never splits inside one.
 */
function parseJsonStream(text) {
  const objects = [];
  const source = String(text === null || text === undefined ? '' : text);
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') { inString = true; continue; }
    if (char === '{') { if (depth === 0) start = at; depth += 1; continue; }
    if (char === '}') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try { objects.push(JSON.parse(source.slice(start, at + 1))); } catch { /* a truncated object is no object */ }
        start = -1;
      }
    }
  }
  return objects;
}

/**
 * Go: a test binary `p.test` links every package in its `Deps`, so the tests of `p` are reached when the changed package
 * is `p` itself or anything `p.test` links. That is the package granularity `go test ./pkg` already runs at.
 */
async function goReach({ unitDir, changed, project, runTool }) {
  const cwd = nodePath.join(project, unitDir);
  const answer = await runTool(['go', 'list', '-e', '-json', '-test', './...'], cwd, TOOL_TIMEOUT_MS);
  if (answer === null || answer === undefined || answer.ok !== true) return null;
  const packages = parseJsonStream(answer.stdout).filter((pkg) => typeof pkg.ImportPath === 'string');
  const byDir = new Map();
  for (const pkg of packages) {
    if (/\.test$/.test(pkg.ImportPath) || / \[/.test(pkg.ImportPath) || typeof pkg.Dir !== 'string') continue;
    byDir.set(relative(project, pkg.Dir), pkg);
  }
  const changedImports = new Set();
  for (const file of changed) {
    const pkg = byDir.get(nodePath.posix.dirname(file) === '.' ? '' : nodePath.posix.dirname(file));
    if (pkg !== undefined) changedImports.add(pkg.ImportPath);
  }
  const reached = new Set();
  for (const pkg of packages) {
    if (!/\.test$/.test(pkg.ImportPath) || / \[/.test(pkg.ImportPath)) continue;
    const base = pkg.ImportPath.replace(/\.test$/, '');
    const links = [base, ...(Array.isArray(pkg.Deps) ? pkg.Deps : []), ...(Array.isArray(pkg.Imports) ? pkg.Imports : [])];
    if (links.some((link) => changedImports.has(link))) reached.add(base);
  }
  const tests = [];
  for (const pkg of byDir.values()) {
    if (!reached.has(pkg.ImportPath)) continue;
    const dir = relative(project, pkg.Dir);
    for (const file of [...(pkg.TestGoFiles || []), ...(pkg.XTestGoFiles || [])]) tests.push(dir === '' ? file : `${dir}/${file}`);
  }
  return { ok: true, tests, basis: 'go list' };
}

/**
 * Rust: `cargo metadata --no-deps` states every package of the workspace, its test targets with the file that is each
 * one's root — which is what keeps `tests/common/mod.rs` out and `tests/group/main.rs` in — and its path dependencies.
 * A package is reached when it holds a changed file or depends, through path dependencies, on one that does.
 */
async function cargoReach({ unitDir, changed, project, runTool }) {
  const cwd = nodePath.join(project, unitDir);
  const answer = await runTool(['cargo', 'metadata', '--no-deps', '--format-version', '1'], cwd, TOOL_TIMEOUT_MS);
  if (answer === null || answer === undefined || answer.ok !== true) return null;
  let metadata;
  try {
    metadata = JSON.parse(String(answer.stdout));
  } catch {
    return null;
  }
  const packages = (Array.isArray(metadata.packages) ? metadata.packages : []).map((pkg) => ({
    name: pkg.name,
    dir: relative(project, nodePath.dirname(String(pkg.manifest_path))),
    absolute: nodePath.dirname(String(pkg.manifest_path)),
    paths: (Array.isArray(pkg.dependencies) ? pkg.dependencies : []).map((dependency) => dependency.path).filter((path) => typeof path === 'string'),
    tests: (Array.isArray(pkg.targets) ? pkg.targets : []).filter((target) => Array.isArray(target.kind) && target.kind.includes('test')).map((target) => relative(project, String(target.src_path))),
  }));
  const owner = (file) => {
    let best = null;
    for (const pkg of packages) {
      const inside = pkg.dir === '' || file === pkg.dir || file.startsWith(`${pkg.dir}/`);
      if (inside && (best === null || pkg.dir.length > best.dir.length)) best = pkg;
    }
    return best;
  };
  const reached = new Set();
  for (const file of changed) {
    const pkg = owner(file);
    if (pkg !== null) reached.add(pkg.absolute);
  }
  // A dependent is any package listing a reached one by path: followed to a fixpoint, so a chain of crates is one reach.
  for (let grew = true; grew;) {
    grew = false;
    for (const pkg of packages) {
      if (reached.has(pkg.absolute)) continue;
      if (pkg.paths.some((path) => reached.has(path))) { reached.add(pkg.absolute); grew = true; }
    }
  }
  const tests = [];
  for (const pkg of packages) if (reached.has(pkg.absolute)) for (const file of pkg.tests) if (!tests.includes(file)) tests.push(file);
  return { ok: true, tests, basis: 'cargo metadata' };
}

const PROVIDERS = Object.freeze({ 'go-test': goReach, cargo: cargoReach });

/** The tests the ecosystem's own graph says a change reaches, or `undefined` when this runner has no unit provider. */
async function reachByUnit({ runner, unitDir, changed, project, runTool }) {
  const provider = PROVIDERS[runner];
  if (provider === undefined) return undefined;
  return provider({ unitDir: unitDir === undefined ? '.' : unitDir, changed, project, runTool });
}

module.exports = { reachByUnit, parseJsonStream, PROVIDERS };
