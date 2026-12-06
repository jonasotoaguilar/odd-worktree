'use strict';
// S1/S2/S3: the tests a change reaches, worked out from the diff itself. The file list is the change, and the reach is
// ONE traversal: the symbols of each changed file whose span holds a changed line, and the nodes `impact -j` answers
// for them — every node carries the file it lives in, so the reached files and the reached names come from the same
// answer and cannot disagree.
//
// S1: what counts as a test is this package's decision, made by the runner table's shapes and per file. The index's
// own idea of a test file is a different, uninformed heuristic (`affected` answers the changed file itself for a module
// whose name resembles a test, and no flag recovers the real answers), so nothing here asks it.
//
// Degradation is the contract: a case the map cannot read, a file the map cannot parse, an impact query the index did
// not answer — each one widens the answer or reports itself as partial, and never narrows it to an empty list.

const nodeFs = require('node:fs');
const nodePath = require('node:path');
const { execFile } = require('node:child_process');
const { runCodegraphCapture } = require('./codegraph-index.js');
const { parseCaseMap } = require('./codegraph-case-map.js');
const { detectRunner, isTestFile, looksLikeTest, MANIFESTS, RUNNERS } = require('./test-runner-detect.js');

const LIST_ARGS = Object.freeze(['diff', '--name-only', '-z', 'HEAD']);
/** The file-level reach the index owns: which files its import graph brings to this change, in its own words. */
const AFFECTED_ARGS = Object.freeze(['affected', '-q', '--stdin']);
const UNTRACKED_ARGS = Object.freeze(['ls-files', '-z', '--others', '--exclude-standard']);
/** A local git read is cheap; the index read walks the graph, so it keeps the module's own ceiling. */
const GIT_TIMEOUT_MS = 15_000;
const INDEX_TIMEOUT_MS = 30_000;
/** How far a symbol's reach is followed by default, for the files and the cases alike. */
const IMPACT_DEPTH = 5;

/** Every path a git answer carries — NUL-separated or one per line — trimmed, without blanks or repeats. */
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

/**
 * The project's runner, asked only when the graph attributed nothing: which table row applies decides whether an
 * empty reach may answer with the runner's own targets. Costs one read of each manifest, and only on that path.
 */
async function runnerOf(read, testFiles) {
  const sources = new Map();
  for (const name of MANIFESTS) sources.set(name, await Promise.resolve(read(name)));
  const detected = detectRunner({ readFile: (name) => (typeof sources.get(name) === 'string' ? sources.get(name) : null), testFiles });
  return detected === null || detected.status !== 'identified' ? null : detected.runner;
}

/** Every test file the repository declares, read from git: listing what exists needs no graph at all. */
async function targetsOf(git, project, isTest) {
  const listed = await git(['ls-files', '-z'], project, GIT_TIMEOUT_MS);
  if (listed === null || listed === undefined || listed.ok !== true) return null;
  return pathsOf(listed.stdout).filter((file) => isTest(file));
}

/**
 * The nodes an `impact -j` answer states: the definition the query was asked about, and everything it reached. The
 * definition is a node like the rest, so a case that calls the changed symbol itself is reached by the same list.
 */
function affectedNodesOf(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdout === null || stdout === undefined ? '' : stdout));
  } catch {
    return [];
  }
  const nodes = [];
  for (const definition of Array.isArray(parsed.definitions) ? parsed.definitions : []) {
    if (definition.definition !== null && typeof definition.definition === 'object') nodes.push(definition.definition);
    for (const node of Array.isArray(definition.affected) ? definition.affected : []) {
      if (node !== null && typeof node === 'object') nodes.push(node);
    }
  }
  return nodes;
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

/**
 * The files and the names one change reaches, from one traversal. A changed test file is never a seed: it is the target
 * itself, and its own diff picks its cases. A file whose listing fails, or whose impact query does not answer, counts as
 * partial so the caller can say the map is incomplete instead of claiming nothing reaches.
 */
async function reachedOf(changed, ranges, run, project, depth, isTest) {
  const files = [];
  const names = [];
  let partial = 0;
  let unanswered = 0;
  for (const file of changed) {
    if (isTest(file)) continue;
    const listed = await run(['node', '-f', file, '--symbols-only'], project, INDEX_TIMEOUT_MS, { projectFlag: true });
    // A listing the index did not answer is the one failure that leaves the map unknown rather than incomplete.
    if (listed === null || listed === undefined || listed.ok !== true) { partial += 1; unanswered += 1; continue; }
    // A change with no symbol of its own — a new file, top-level code — widens to the whole file instead of vanishing.
    for (const symbol of symbolsTouched(symbolsOf(listed.stdout), ranges.get(file) || [])) {
      const answer = await run(['impact', symbol.name, '-f', file, '-d', String(depth), '-j'], project, INDEX_TIMEOUT_MS, { projectFlag: true });
      if (answer === null || answer === undefined || answer.ok !== true) { partial += 1; continue; }
      for (const node of affectedNodesOf(answer.stdout)) {
        if (typeof node.filePath === 'string' && isTest(node.filePath) && !files.includes(node.filePath)) files.push(node.filePath);
        if ((node.kind === 'function' || node.kind === 'method') && typeof node.name === 'string' && !names.includes(node.name)) names.push(node.name);
      }
    }
  }
  return { files, names, partial, unanswered };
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
  const depth = Number.isFinite(input.depth) && input.depth > 0 ? input.depth : IMPACT_DEPTH;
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
  if (changed.length === 0) return { ok: true, changed: [], files: [], cases: {}, partial: 0 };

  const ranges = new Map();
  for (const file of changed) {
    const diff = await git(base === undefined ? ['diff', '-U0', 'HEAD', '--', file] : ['diff', '-U0', `${base}...HEAD`, '--', file], project, GIT_TIMEOUT_MS);
    ranges.set(file, diff !== null && diff !== undefined && diff.ok === true ? rangesOf(diff.stdout) : []);
  }

  // S1: the table decides what a test is, and it decides per file, never per project. A repository can hold more than
  // one ecosystem — Python beside TypeScript — so a single detected runner would drop every test the other one owns.
  const isTest = looksLikeTest;
  // S2: the reach is the union of what the index's own file graph brings (which follows imports a symbol query cannot,
  // and is the answer this tool always gave) and what the changed symbols reach. Its file graph answers with a test
  // filter of its own, so its extra paths are only a widening: the table above still decides what each one is.
  // S9: one depth for both halves — the file graph truncates at its own default otherwise, and a test six calls
  // away is then missing from an answer that claims to list what reaches the change.
  const asked = await run([...AFFECTED_ARGS, '-d', String(depth)], project, INDEX_TIMEOUT_MS, { stdin: `${changed.join('\n')}\n`, projectFlag: true });
  const wide = asked === null || asked === undefined || asked.ok !== true ? null : pathsOf(asked.stdout);
  const reach = await reachedOf(changed, ranges, run, project, depth, isTest);
  // Not one listing answered and neither did the file graph: the index answered nothing at all, which is not the same
  // claim as "nothing reaches". A map that lost only some queries is incomplete, and stays an answer with a marker.
  const unseeded = changed.filter((file) => !isTest(file)).length;
  if (wide === null && reach.unanswered > 0 && reach.unanswered >= unseeded && reach.files.length === 0) {
    return { ok: false, reason: 'run' };
  }

  const files = changed.filter((file) => isTest(file));
  // The changed file is the index's own fallback for "nothing reaches": it is a target only when it really is a test.
  for (const file of [...(wide === null ? [] : wide), ...reach.files]) {
    if (isTest(file) && !files.includes(file)) files.push(file);
  }
  // S8: an empty reach is no fact about the tests; it may be a fact about the graph. What the repository declares is
  // read from git, and only a `batched` runner — one that cannot be told "run this file" — answers with that set.
  let attribution = files.length > 0 ? 'attributed' : 'unattributed';
  let declared = null;
  let widened = false;
  if (files.length === 0) {
    const runner = await runnerOf(read, changed);
    // The runner decides what its own target is, never the whole table: a project directory named `tests/` holds
    // fixtures and JSON snapshots beside the suite, and a batched runner names its targets by file.
    const targets = await targetsOf(git, project, (file) => (runner === null ? isTest(file) : isTestFile(runner, file)));
    declared = targets === null ? null : targets.length;
    if (targets === null || targets.length === 0) {
      attribution = 'no-targets';
    } else if (runner !== null && RUNNERS[runner] !== undefined && RUNNERS[runner].batched !== undefined) {
      for (const file of targets) files.push(file);
      widened = true;
    }
  }
  const answer = { ok: true, changed, files, cases: {}, partial: reach.partial, attribution, declared };
  if (input.cases === false || files.length === 0 || widened) return answer;

  const cases = {};
  for (const file of files) {
    const source = await read(file);
    cases[file] = caseEntryOf(file, typeof source === 'string' ? source : '', ranges.get(file) || [], changed.includes(file), reach.names);
  }
  return { ...answer, cases };
}

/** The answer as the model reads it: one test file per line, its cases under it, and a marker when it is the file. */
function renderChangedTests(answer) {
  if (answer === null || answer === undefined || answer.ok !== true) return 'The changed-test query could not answer; nothing was read.';
  const partial = Number.isFinite(answer.partial) && answer.partial > 0
    ? `partial: ${answer.partial} impact ${answer.partial === 1 ? 'query' : 'queries'} did not answer`
    : null;
  // S8: a graph that attributed nothing is not a repository without tests, and the answer never says it is.
  if (answer.attribution === 'unattributed' && answer.files.length === 0) {
    const declared = Number.isFinite(answer.declared) ? ` The repository declares ${answer.declared} test file${answer.declared === 1 ? '' : 's'} for this runner.` : '';
    const hint = ' The index attributed no test to this change: its graph does not reach one.' + declared;
    return `No test was attributed to this change.${hint}\nName them with \`files\`, or raise \`depth\`.${partial === null ? '' : `\n(${partial})`}`;
  }
  if (answer.files.length === 0) {
    const empty = answer.changed.length === 0 ? 'No file changed: nothing to ask the index about.' : 'No test file reaches those changes.';
    return partial === null ? empty : `${empty}\n(${partial})`;
  }
  const lines = [];
  // S8: a `batched` runner cannot be told which file to run, so its whole target set is the answer to an unattributed
  // change — and the answer states that it is a widening, not the graph's finding.
  if (answer.attribution === 'unattributed') lines.push(`(the index attributed no test: these are the runner's own ${answer.files.length} targets)`);
  for (const file of answer.files) {
    const entry = answer.cases[file];
    if (entry === undefined || entry.mode === 'all') {
      lines.push(entry !== undefined && entry.unreadable > 0 ? `${file}  (partial: ${entry.unreadable} unresolved)` : `${file}  (all)`);
      continue;
    }
    lines.push(entry.mode === 'partial' ? `${file}  (partial: ${entry.unreadable} unresolved)` : file);
    for (const one of entry.entries) lines.push(`  ${one.title}  :${one.line}`);
  }
  if (partial !== null) lines.push(`(${partial})`);
  return lines.join('\n');
}

module.exports = { changedTests, renderChangedTests, runGit, GIT_TIMEOUT_MS, INDEX_TIMEOUT_MS };
