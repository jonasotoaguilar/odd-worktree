'use strict';
// S1/S2/S3: the tests a change reaches, worked out from the diff itself. The file list is the change; the index says
// which test files reach it; the case map says which cases inside them reach it. Nothing here computes a graph: the
// only things this module owns are a bounded git seam, the reading of each candidate test file, and the answer's
// shape.
//
// Degradation is the contract: a case the map cannot read, a file the map cannot parse, a range that falls outside
// every case — each one widens the answer to the whole file with a marker, and never narrows it to an empty list.

const nodeFs = require('node:fs');
const nodePath = require('node:path');
const { execFile } = require('node:child_process');
const { runCodegraphCapture } = require('./codegraph-index.js');
const { parseCaseMap } = require('./codegraph-case-map.js');

const LIST_ARGS = Object.freeze(['diff', '--name-only', '-z', 'HEAD']);
const UNTRACKED_ARGS = Object.freeze(['ls-files', '-z', '--others', '--exclude-standard']);
const AFFECTED_ARGS = Object.freeze(['affected', '-q', '--stdin']);
/** A local git read is cheap; the index read walks the graph, so it keeps the module's own ceiling. */
const GIT_TIMEOUT_MS = 15_000;
const INDEX_TIMEOUT_MS = 30_000;
/** How far a symbol's reach is followed by default: the depth the case refinement promises. */
const IMPACT_DEPTH = 5;
/** A test file, by the naming every runner in this repository uses. */
const TEST_PATH = /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** Every path a git or CLI answer carries — NUL-separated or one per line — trimmed, without blanks or repeats. */
function pathsOf(stdout) {
  const paths = [];
  for (const entry of String(stdout === null || stdout === undefined ? '' : stdout).split(/[\0\r\n]/)) {
    const path = entry.trim();
    if (path.length > 0 && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

/** The lines a unified diff touched, as 1-based inclusive ranges on the new file. */
function rangesOf(diffText) {
  const ranges = [];
  for (const line of String(diffText === null || diffText === undefined ? '' : diffText).split(/\r?\n/)) {
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (match === null) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    // A pure deletion carries no line of its own: it belongs to the line the hunk now sits at.
    ranges.push(count === 0 ? [start, start] : [start, start + count - 1]);
  }
  return ranges;
}

/** The symbols a `--symbols-only` answer lists, in file order, with the line each one starts at. */
function symbolsOf(stdout) {
  const symbols = [];
  for (const line of String(stdout === null || stdout === undefined ? '' : stdout).split(/\r?\n/)) {
    const match = /^- `([^`]+)` \(([a-z]+)\)[^—]*— :(\d+)$/.exec(line.trim());
    if (match !== null) symbols.push({ name: match[1], kind: match[2], line: Number(match[3]) });
  }
  return symbols.sort((left, right) => left.line - right.line);
}

/** The symbols whose span holds at least one changed line; no ranges at all means the whole file changed. */
function symbolsTouched(symbols, ranges) {
  if (ranges.length === 0) return symbols;
  return symbols.filter((symbol, at) => {
    const end = at + 1 < symbols.length ? symbols[at + 1].line - 1 : Number.MAX_SAFE_INTEGER;
    return ranges.some(([start, finish]) => symbol.line <= finish && start <= end);
  });
}

/** The names an `impact -j` answer reaches, and the symbol it was asked about. */
function impactedOf(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdout === null || stdout === undefined ? '' : stdout));
  } catch {
    return [];
  }
  const names = [];
  for (const definition of Array.isArray(parsed.definitions) ? parsed.definitions : []) {
    const target = definition.definition;
    if (target !== undefined && typeof target.name === 'string' && !names.includes(target.name)) names.push(target.name);
    for (const node of Array.isArray(definition.affected) ? definition.affected : []) {
      if (node.kind === 'function' || node.kind === 'method') if (!names.includes(node.name)) names.push(node.name);
    }
  }
  return names;
}

/** A git read, bounded and never a shell: it answers `{ ok, stdout }` like every other seam in the package. */
function runGit(args, project, timeoutMs) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: project, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      resolve({ ok: error === null, stdout: String(stdout === null || stdout === undefined ? '' : stdout) });
    });
  });
}

/** One candidate file's source, or an empty string when it cannot be read: a missing file is no case at all. */
function readSource(path) {
  try {
    return nodeFs.readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

/** The names the changed symbols reach, across every changed file that is not itself a test file. */
async function impactedNames(changed, ranges, run, project, depth = IMPACT_DEPTH) {
  const names = [];
  for (const file of changed) {
    if (TEST_PATH.test(file)) continue;
    const listed = await run(['node', '-f', file, '--symbols-only'], project, INDEX_TIMEOUT_MS, { projectFlag: true });
    if (listed === null || listed === undefined || listed.ok !== true) continue;
    for (const symbol of symbolsTouched(symbolsOf(listed.stdout), ranges.get(file) || [])) {
      const answer = await run(['impact', symbol.name, '-f', file, '-d', String(depth), '-j'], project, INDEX_TIMEOUT_MS, { projectFlag: true });
      if (answer === null || answer === undefined || answer.ok !== true) continue;
      for (const name of impactedOf(answer.stdout)) if (!names.includes(name)) names.push(name);
    }
  }
  return names;
}

/** The case entry of one test file: its selected cases, or the whole file with the reason. */
function caseEntryOf(file, source, ranges, inDiff, impacted) {
  const map = parseCaseMap(source);
  const touched = inDiff ? map.cases.filter((entry) => ranges.some(([start, finish]) => entry.line <= finish && start <= entry.endLine)) : [];
  const reached = map.cases.filter((entry) => entry.calls.some((name) => impacted.includes(name)));
  const selected = map.cases.filter((entry) => touched.includes(entry) || reached.includes(entry));
  const entry = { mode: 'all', entries: [], unreadable: map.unresolved };
  if (map.cases.length === 0) return { ...entry, mode: map.unresolved > 0 ? 'partial' : 'all' };
  if (selected.length === 0 || selected.length >= map.cases.length) return entry;
  return {
    mode: map.unresolved > 0 ? 'partial' : 'cases',
    entries: selected.map((one) => ({ line: one.line, title: one.title, suites: one.suites })),
    unreadable: map.unresolved,
  };
}

/**
 * S1/S2/S3: the test files — and inside them, the cases — a change reaches. `files` is the change; with no files the
 * diff is read (staged, unstaged and untracked), or `base...HEAD` when a base is named. `cases: false` stops at the
 * file, which is the answer that needs no heuristic at all.
 */
async function changedTests(input = {}) {
  const run = typeof input.run === 'function' ? input.run : runCodegraphCapture;
  const git = typeof input.runGit === 'function' ? input.runGit : runGit;
  const read = typeof input.readFile === 'function' ? input.readFile : (file) => readSource(nodePath.resolve(String(input.project || process.cwd()), file));
  const project = typeof input.project === 'string' && input.project.length > 0 ? input.project : process.cwd();
  const base = typeof input.base === 'string' && input.base.length > 0 ? input.base : undefined;
  const wanted = Array.isArray(input.files) ? input.files.filter((file) => typeof file === 'string' && file.trim().length > 0).map((file) => file.trim()) : [];

  let changed = [...new Set(wanted)];
  if (changed.length === 0) {
    const listed = await git(base === undefined ? [...LIST_ARGS] : ['diff', '--name-only', '-z', `${base}...HEAD`], project, GIT_TIMEOUT_MS);
    // A base that does not resolve is no missing checkout: the two failures carry different remedies.
    if (listed === null || listed === undefined || listed.ok !== true) return { ok: false, reason: base === undefined ? 'no-git' : 'bad-base' };
    changed = pathsOf(listed.stdout);
    if (base === undefined && changed.length > 0) {
      const untracked = await git([...UNTRACKED_ARGS], project, GIT_TIMEOUT_MS);
      if (untracked !== null && untracked !== undefined && untracked.ok === true) {
        for (const path of pathsOf(untracked.stdout)) if (!changed.includes(path)) changed.push(path);
      }
    }
  }
  if (changed.length === 0) return { ok: true, changed: [], files: [], cases: {} };

  const ranges = new Map();
  for (const file of changed) {
    const diff = await git(base === undefined ? ['diff', '-U0', 'HEAD', '--', file] : ['diff', '-U0', `${base}...HEAD`, '--', file], project, GIT_TIMEOUT_MS);
    ranges.set(file, diff !== null && diff !== undefined && diff.ok === true ? rangesOf(diff.stdout) : []);
  }

  const asked = await run([...AFFECTED_ARGS], project, INDEX_TIMEOUT_MS, { stdin: `${changed.join('\n')}\n`, projectFlag: true });
  if (asked === null || asked === undefined || asked.ok !== true) return { ok: false, reason: 'run' };
  const files = pathsOf(asked.stdout);
  if (input.cases === false || files.length === 0) return { ok: true, changed, files, cases: {} };

  const depth = Number.isFinite(input.depth) && input.depth > 0 ? input.depth : IMPACT_DEPTH;
  const impacted = await impactedNames(changed, ranges, run, project, depth);
  const cases = {};
  for (const file of files) {
    const source = await read(file);
    cases[file] = caseEntryOf(file, typeof source === 'string' ? source : '', ranges.get(file) || [], changed.includes(file), impacted);
  }
  return { ok: true, changed, files, cases };
}

/** The answer as the model reads it: one test file per line, its cases under it, and a marker when it is the file. */
function renderChangedTests(answer) {
  if (answer === null || answer === undefined || answer.ok !== true) return 'The changed-test query could not answer; nothing was read.';
  if (answer.files.length === 0) {
    return answer.changed.length === 0 ? 'No file changed: nothing to ask the index about.' : 'No test file reaches those changes.';
  }
  const lines = [];
  for (const file of answer.files) {
    const entry = answer.cases[file];
    if (entry === undefined || entry.mode === 'all') {
      lines.push(entry !== undefined && entry.unreadable > 0 ? `${file}  (partial: ${entry.unreadable} unresolved)` : `${file}  (all)`);
      continue;
    }
    lines.push(entry.mode === 'partial' ? `${file}  (partial: ${entry.unreadable} unresolved)` : file);
    for (const one of entry.entries) lines.push(`  ${one.title}  :${one.line}`);
  }
  return lines.join('\n');
}

module.exports = { changedTests, renderChangedTests, runGit, AFFECTED_ARGS, GIT_TIMEOUT_MS, INDEX_TIMEOUT_MS };
