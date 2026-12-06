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
const { runCodegraphCapture } = require('./codegraph-index.ts');
const { parseCaseMap } = require('./codegraph-case-map.ts');
const { isTestFile, looksLikeTest, RUNNERS } = require('../testrunner/test-runner-detect.ts');
const { unitsFor } = require('../testrunner/test-units.ts');
const { reachByUnit } = require('../testrunner/test-unit-graph.ts');
const { languageOf } = require('../testrunner/test-languages.ts');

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
 * The runner a set of files share, asked only when the graph attributed nothing: which table row applies decides whether
 * an empty reach may answer with the runner's own targets. A change that spans two units with two runners shares none, and
 * `null` is then the honest answer: no single command could run what such a change needs.
 */
function runnerOfUnits(units) {
  const named = new Set<string>();
  for (const unit of units.values()) if (unit.status === 'identified') named.add(unit.runner);
  return named.size === 1 ? [...named][0] : null;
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

/** One toolchain read (a `go list`, a `cargo metadata`), bounded and never a shell: `{ ok, stdout }` like the rest. */
function runToolDefault(argv, cwd, timeoutMs) {
  return new Promise((resolve) => {
    execFile(argv[0], argv.slice(1), { cwd, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024 }, (error, stdout) => {
      resolve({ ok: error === null, stdout: String(stdout === null || stdout === undefined ? '' : stdout) });
    });
  });
}

/**
 * S12: the tests each unit's own toolchain says a change reaches, grouped per unit so a Go module and a Cargo workspace
 * in one repository are asked once each, from their own directory. A toolchain that cannot answer is counted — never
 * silently read as "nothing reaches" — and a runner whose file graph is already exact contributes nothing.
 */
async function reachByUnits(units, changed, project, runTool) {
  const groups = new Map();
  for (const file of changed) {
    const unit = units.get(file);
    if (unit === undefined || unit.status !== 'identified') continue;
    const group = groups.get(unit.dir) === undefined ? { runner: unit.runner, files: [] } : groups.get(unit.dir);
    group.files.push(file);
    groups.set(unit.dir, group);
  }
  const tests = [];
  const bases = [];
  const enumerated = new Map();
  let gaps = 0;
  for (const [dir, group] of groups) {
    const answer = await reachByUnit({ runner: group.runner, unitDir: dir, changed: group.files, project, runTool });
    if (answer === undefined) continue;
    if (answer === null) { gaps += 1; continue; }
    if (!bases.includes(answer.basis)) bases.push(answer.basis);
    // The toolchain's answer is the unit's whole test set, so it is also what keeps a helper out: `tests/common/mod.rs` is
    // compiled into the tests that use it and is no target of its own, whatever its name looks like.
    enumerated.set(dir, new Set(answer.tests));
    for (const file of answer.tests) if (!tests.includes(file)) tests.push(file);
  }
  return { tests, bases, gaps, enumerated };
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

/** The seams and the change one changed-test query is given. */
interface ChangedTestsInput {
  files?: string[];
  base?: string;
  cases?: boolean;
  depth?: number;
  project?: string;
  run?: (...args: any[]) => any;
  runGit?: (...args: any[]) => any;
  readFile?: (file: string) => any;
  listDir?: (dir: string) => string[];
  runTool?: (...args: any[]) => any;
}

/** The answer a query returns: a failure carries only `ok` and `reason`; a success carries the rest. */
interface ChangedTestsAnswer {
  ok: boolean;
  reason?: string;
  changed?: string[];
  files?: string[];
  cases?: Record<string, any>;
  partial?: number;
  attribution?: string;
  declared?: number | null;
  unsupported?: Array<{ file: string; language: string }>;
  basis?: string[];
}

/**
 * S1/S2/S3: the test files — and inside them, the cases — a change reaches. `files` is the change; with no files the
 * diff is read (staged, unstaged and untracked), or `base...HEAD` when a base is named. `cases: false` stops at the
 * file, which is the answer that needs no heuristic at all.
 */
async function changedTests(input: ChangedTestsInput = {}): Promise<ChangedTestsAnswer> {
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
  if (changed.length === 0) return { ok: true, changed: [], files: [], cases: {}, partial: 0, unsupported: [] };

  const ranges = new Map();
  for (const file of changed) {
    const diff = await git(base === undefined ? ['diff', '-U0', 'HEAD', '--', file] : ['diff', '-U0', `${base}...HEAD`, '--', file], project, GIT_TIMEOUT_MS);
    ranges.set(file, diff !== null && diff !== undefined && diff.ok === true ? rangesOf(diff.stdout) : []);
  }

  // S1: the table decides what a test is, and it decides per file, never per project. A repository can hold more than
  // one ecosystem — Python beside TypeScript — so a single detected runner would drop every test the other one owns.
  const isTest = looksLikeTest;
  // S10: the unit of each changed file — the nearest directory whose manifests name a runner — decided per file, because
  // one repository can hold a Python backend beside a TypeScript frontend, and each of them runs its tests its own way.
  const memo = new Map();
  const readOnce = async (file) => {
    if (!memo.has(file)) memo.set(file, await Promise.resolve(read(file)));
    return memo.get(file);
  };
  const listDir = typeof input.listDir === 'function' ? input.listDir : (dir) => {
    try {
      return nodeFs.readdirSync(nodePath.resolve(project, dir === '.' ? '' : dir));
    } catch {
      return [];
    }
  };
  const units = await unitsFor(changed, readOnce, listDir);
  // S11: a change in a language this table has no row for is not "a change no test reaches": it is a change this package
  // cannot pick tests for, and the answer says which language, so nobody reads it as an empty suite.
  const unsupported = [];
  for (const file of changed) {
    const language = languageOf(file);
    if (language === null || language.supported) continue;
    unsupported.push({ file, language: language.name });
  }
  // S2: the reach is the union of what the index's own file graph brings (which follows imports a symbol query cannot,
  // and is the answer this tool always gave) and what the changed symbols reach. Its file graph answers with a test
  // filter of its own, so its extra paths are only a widening: the table above still decides what each one is.
  // S9: one depth for both halves — the file graph truncates at its own default otherwise, and a test six calls
  // away is then missing from an answer that claims to list what reaches the change.
  const asked = await run([...AFFECTED_ARGS, '-d', String(depth)], project, INDEX_TIMEOUT_MS, { stdin: `${changed.join('\n')}\n`, projectFlag: true });
  const wide = asked === null || asked === undefined || asked.ok !== true ? null : pathsOf(asked.stdout);
  const reach = await reachedOf(changed, ranges, run, project, depth, isTest);
  // S12: a language whose tests compile together with their unit — a Go package, a Rust crate — is not described by a file
  // graph at all: any change in the unit can reach any test of it, and any unit that links it. Its own toolchain states
  // that graph exactly, so it is asked, and its answer is one more widening of the same reach.
  const unitReach = await reachByUnits(units, changed, project, typeof input.runTool === 'function' ? input.runTool : runToolDefault);
  // Not one listing answered and neither did the file graph: the index answered nothing at all, which is not the same
  // claim as "nothing reaches". A map that lost only some queries is incomplete, and stays an answer with a marker.
  const unseeded = changed.filter((file) => !isTest(file)).length;
  if (wide === null && reach.unanswered > 0 && reach.unanswered >= unseeded && reach.files.length === 0 && unitReach.tests.length === 0) {
    return { ok: false, reason: 'run' };
  }

  const files = changed.filter((file) => isTest(file));
  // The changed file is the index's own fallback for "nothing reaches": it is a target only when it really is a test.
  for (const file of [...(wide === null ? [] : wide), ...reach.files, ...unitReach.tests]) {
    if (isTest(file) && !files.includes(file)) files.push(file);
  }
  // A dependency the index can express is a dependency inside one language: an import does not cross from TypeScript to
  // Python, so a reached file in another language is the symbol graph matching a name, not a test this change touches.
  const families = new Set(changed.map((file) => languageOf(file)?.name).filter((name) => name !== undefined));
  if (families.size > 0) {
    for (let at = files.length - 1; at >= 0; at -= 1) {
      const language = languageOf(files[at]);
      if (language !== null && language.supported && !families.has(language.name) && !changed.includes(files[at])) files.splice(at, 1);
    }
  }
  // S12: where a unit's toolchain enumerated its targets, that enumeration is the unit's complete test set — a widening
  // beside it would be a helper the toolchain never runs. Every other unit keeps the union untouched.
  if (unitReach.enumerated.size > 0) {
    const ofFiles = await unitsFor(files, readOnce, listDir);
    for (let at = files.length - 1; at >= 0; at -= 1) {
      const unit = ofFiles.get(files[at]);
      const known = unit === undefined ? undefined : unitReach.enumerated.get(unit.dir);
      if (known !== undefined && !known.has(files[at])) files.splice(at, 1);
    }
  }
  // S8: an empty reach is no fact about the tests; it may be a fact about the graph. What the repository declares is
  // read from git, and only a `batched` runner — one that cannot be told "run this file" — answers with that set.
  let attribution = files.length > 0 ? 'attributed' : 'unattributed';
  let declared = null;
  let widened = false;
  if (files.length === 0) {
    const runner = runnerOfUnits(units);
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
  const answer: ChangedTestsAnswer = { ok: true, changed, files, cases: {}, partial: reach.partial, attribution, declared, unsupported };
  // A toolchain that answered nothing is a gap in the reach, exactly like an impact query the index did not answer.
  if (unitReach.gaps > 0) answer.partial = (Number.isFinite(answer.partial) ? answer.partial : 0) + unitReach.gaps;
  if (unitReach.bases.length > 0) answer.basis = unitReach.bases;
  if (input.cases === false || files.length === 0 || widened) return answer;

  const cases = {};
  for (const file of files) {
    const source = await read(file);
    cases[file] = caseEntryOf(file, typeof source === 'string' ? source : '', ranges.get(file) || [], changed.includes(file), reach.names);
  }
  return { ...answer, cases };
}

/**
 * S11: what a change in a language with no runner row reads as. The sentence names the language and the file, because
 * "no test reaches this change" and "this package cannot pick tests for this language" are different facts with
 * different remedies, and only one of them is about the repository.
 */
function unsupportedLine(unsupported) {
  const languages = [...new Set(unsupported.map((entry) => entry.language))];
  const files = unsupported.map((entry) => entry.file);
  const named = files.length <= 3 ? files.join(', ') : `${files.slice(0, 3).join(', ')} and ${files.length - 3} more`;
  return `No test runner is implemented for ${languages.join(', ')} in this package: it cannot pick the tests a change in ${named} reaches.`;
}

/** The answer as the model reads it: one test file per line, its cases under it, and a marker when it is the file. */
function renderChangedTests(answer) {
  if (answer === null || answer === undefined || answer.ok !== true) return 'The changed-test query could not answer; nothing was read.';
  const partial = Number.isFinite(answer.partial) && answer.partial > 0
    ? `partial: ${answer.partial} impact ${answer.partial === 1 ? 'query' : 'queries'} did not answer`
    : null;
  const unimplemented = Array.isArray(answer.unsupported) && answer.unsupported.length > 0 ? unsupportedLine(answer.unsupported) : null;
  // S8: a graph that attributed nothing is not a repository without tests, and the answer never says it is.
  if (answer.attribution === 'unattributed' && answer.files.length === 0) {
    if (unimplemented !== null) return unimplemented;
    const declared = Number.isFinite(answer.declared) ? ` The repository declares ${answer.declared} test file${answer.declared === 1 ? '' : 's'} for this runner.` : '';
    return `No test was attributed to this change: the index's graph does not reach one.${declared}\nName them with \`files\`, or raise \`depth\`.${partial === null ? '' : `\n(${partial})`}`;
  }
  if (answer.files.length === 0) {
    // When every changed file is in a language this package cannot drive, that is the whole answer: nothing about the
    // repository follows from it, and saying "no test reaches" would claim something this tool never checked.
    if (unimplemented !== null && (answer.unsupported || []).length === answer.changed.length) return unimplemented;
    const empty = answer.changed.length === 0 ? 'No file changed: nothing to ask the index about.' : 'No test file reaches those changes.';
    const lines = unimplemented === null ? [empty] : [empty, unimplemented];
    if (partial !== null) lines.push(`(${partial})`);
    return lines.join('\n');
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
  // A run can be partly answered: the files this tool can drive are listed, and what it cannot drive is named.
  if (unimplemented !== null) lines.push(unimplemented);
  if (partial !== null) lines.push(`(${partial})`);
  return lines.join('\n');
}

module.exports = { changedTests, renderChangedTests, unsupportedLine, runGit, runToolDefault, reachByUnits, GIT_TIMEOUT_MS, INDEX_TIMEOUT_MS };
