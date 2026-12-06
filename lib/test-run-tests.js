'use strict';
// S1/S3: the tests a change reaches, executed. It reads nothing about changes itself — it asks `changed_tests`, which
// owns that contract, and then does the three things this module owns: pick the runner, build the argv, and run the
// files with a bounded pool. The model never supplies a command: the argv comes from the runner table.
//
// Degradation is the same contract as the map: a runner that cannot be identified runs nothing and says so, and a
// broken runner is detected again once before it is reported as broken.

const nodeOs = require('node:os');
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const { execFile } = require('node:child_process');
const { changedTests, runGit: boundedGit } = require('./codegraph-changed-tests.js');
const { detectRunner, RUNNERS, MANIFESTS } = require('./test-runner-detect.js');
const { runnerRecordFile, readRunnerRecord, writeRunnerRecord, recordIsCurrent } = require('./test-runner-cache.js');

/** Runners whose own binary pays a global cost per invocation, so every target travels in one command. */
const BATCHED = new Set(['cargo', 'go-test']);

/** The file shapes each runner calls a test, so a source file whose name merely mentions tests is never executed. */
const TEST_SHAPES = Object.freeze({
  'node-test': /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/,
  vitest: /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/,
  jest: /(?:^|\/)(?:__tests__\/|[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$)/,
  pytest: /(?:^|\/)(?:tests?\/|test_[^/]+\.py$|[^/]+_test\.py$)/,
  cargo: /(?:^|\/)tests\/[^/]+\.rs$/,
  'go-test': /_test\.go$/,
});

/** True when this runner would accept the file as a test: the run never touches anything else. */
function isTestFile(runner, file) {
  const shape = TEST_SHAPES[runner];
  return shape === undefined ? true : shape.test(String(file));
}

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 4000;
/** The codes and words a shell prints when the runner itself is not there, never when a test failed. */
const BROKEN = /\b(?:not found|no such file|ENOENT|command not found)\b/i;

/** A project-relative read that answers null instead of throwing, so a missing manifest is a fact and not a failure. */
function readerFor(project) {
  return (file) => {
    try {
      return nodeFs.readFileSync(nodePath.resolve(project, file), 'utf8');
    } catch {
      return null;
    }
  };
}

/** One bounded process, without a shell: the argv is what the runner table built, never a string. */
function execFileOnce(argv, project, timeoutMs) {
  return new Promise((resolve) => {
    execFile(argv[0], argv.slice(1), { cwd: project, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null || error === undefined ? 0 : Number.isInteger(error.code) ? error.code : 1;
      resolve({
        code,
        timedOut: error !== null && error !== undefined && error.killed === true,
        stdout: String(stdout === null || stdout === undefined ? '' : stdout).slice(0, MAX_OUTPUT),
        stderr: String(stderr === null || stderr === undefined ? '' : stderr).slice(0, MAX_OUTPUT),
      });
    });
  });
}

/** The test target a Rust file names: `crates/core/tests/catalog.rs` is `--test catalog`. */
function targetOf(file) {
  return nodePath.basename(String(file)).replace(/\.[^.]+$/, '');
}

/** The package a Go test file belongs to: `pkg/foo/foo_test.go` is `./pkg/foo`. */
function packageOf(file) {
  const dir = nodePath.dirname(String(file));
  return dir === '.' ? '.' : `./${dir}`.replace(/\\/g, '/');
}

/** A title as a regex literal, so a `(` or a `*` in a test name never changes what the runner matches. */
function escaped(title) {
  return String(title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** One argv for one file, or one per case when the runner can filter by title and the caller asked for it. */
function commandsFor(spec, file, entry, mode) {
  const cases = entry !== undefined && entry !== null && Array.isArray(entry.entries) ? entry.entries : [];
  if (spec.runner === 'cargo') return [[...spec.command, '--test', targetOf(file)]];
  if (spec.runner === 'go-test') return [[...spec.command, packageOf(file)]];
  if (mode !== 'cases' || spec.caseFilter === null || cases.length === 0) return [[...spec.command, file]];
  return cases.map((one) => {
    if (spec.caseFilter === '::') return [...spec.command, `${file}::${one.title}`];
    const title = spec.caseFilter === '--test-name-pattern' ? escaped(one.title) : one.title;
    return [...spec.command, spec.caseFilter, title, file];
  });
}

/** One command for every target of a batching runner: `cargo test --test a --test b`, `go test ./pkg ./pkg2`. */
function batchFor(spec, files) {
  if (spec.runner === 'cargo') return [...spec.command, ...files.flatMap((file) => ['--test', targetOf(file)])];
  return [...spec.command, ...files.map(packageOf)];
}

/** The files a change reaches, as `changed_tests` answers them. */
async function reachOf(input, project, readFile) {
  return changedTests({
    files: input.files,
    base: input.base,
    cases: input.cases,
    depth: input.depth,
    project,
    runGit: input.runGit,
    run: input.run,
    readFile,
  });
}

/** The runner for this project: the parameter, the record, or a fresh detection that is written back. */
async function specFor(input, project, readFile, testFiles) {
  const named = typeof input.runner === 'string' && Object.hasOwn(RUNNERS, input.runner) ? input.runner : null;
  if (named !== null) {
    const table = RUNNERS[named];
    return { spec: { runner: named, command: [...table.command], caseFilter: table.caseFilter, detectedFrom: 'parameter' }, record: null, file: null };
  }
  const place = input.cache !== undefined && input.cache !== null
    ? { file: input.cache.file }
    : await runnerRecordFile({ project, runGit: typeof input.runGit === 'function' ? input.runGit : boundedGit, agentDir: input.agentDir });
  const cache = input.cache !== undefined && input.cache !== null ? input.cache : null;
  const cached = input.refresh === true ? null : cache === null ? await readRunnerRecord({ file: place.file }) : await cache.read(place.file);
  // The detection reads synchronously; the seams of this package are async, so every name it may ask for is read
  // once here and answered from the map, whoever wrote the seam.
  const sources = new Map();
  for (const name of [...MANIFESTS, ...testFiles]) sources.set(name, await Promise.resolve(readFile(name)));
  const detected = detectRunner({ readFile: (name) => (typeof sources.get(name) === 'string' ? sources.get(name) : null), testFiles });
  if (recordIsCurrent(cached, detected)) {
    return { spec: { runner: cached.runner, command: cached.command, caseFilter: cached.caseFilter, detectedFrom: cached.detectedFrom }, record: null, file: place.file };
  }
  if (detected.status !== 'identified') return { spec: null, record: null, file: place.file, unidentified: true };
  const record = {
    status: 'identified',
    runner: detected.runner,
    command: detected.command,
    caseFilter: detected.caseFilter,
    detectedFrom: detected.detectedFrom,
    fingerprint: detected.fingerprint,
    detectedAt: new Date().toISOString(),
  };
  return { spec: detected, record, file: place.file };
}

/** Runs every argv through a pool that never holds more than `cap` at once, keeping the answer in order. */
async function runPool(commands, cap, exec, project, timeoutMs) {
  const answers = new Array(commands.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(cap, commands.length)) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= commands.length) return;
      answers[index] = await exec(commands[index].argv, project, timeoutMs);
    }
  });
  await Promise.all(workers);
  return answers;
}

/** What one process answered, as the report carries it. */
function outcomeOf(command, answer) {
  const timedOut = answer !== null && answer !== undefined && answer.timedOut === true;
  const code = answer === null || answer === undefined ? 1 : answer.code;
  const status = timedOut ? 'timeout' : code === 0 ? 'pass' : 'fail';
  return {
    path: command.file,
    targets: command.targets === undefined ? null : command.targets,
    title: command.title === undefined ? null : command.title,
    status,
    code,
    broken: !timedOut && code !== 0 && BROKEN.test(`${answer.stdout || ''} ${answer.stderr || ''}`),
    output: `${answer === null || answer === undefined ? '' : answer.stdout || ''}${answer.stderr === undefined || answer.stderr === '' ? '' : answer.stderr}`.trim(),
  };
}

/**
 * S1/S3: asks `changed_tests` what the change reaches and runs exactly that. `mode: 'files'` runs one process per test
 * file in parallel, which every runner supports; `mode: 'cases'` hands the runner one exact title where its filter is a
 * title, and falls back to the file where it is not.
 */
async function runTests(input = {}) {
  const project = typeof input.project === 'string' && input.project.length > 0 ? input.project : process.cwd();
  const readFile = typeof input.readFile === 'function' ? input.readFile : readerFor(project);
  const exec = typeof input.exec === 'function' ? input.exec : execFileOnce;
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_TIMEOUT_MS;
  const cap = Number.isFinite(input.concurrency) && input.concurrency > 0 ? input.concurrency : Math.max(1, Math.min(4, nodeOs.cpus().length));
  const mode = input.mode === 'cases' ? 'cases' : 'files';

  const reach = await reachOf(input, project, readFile);
  if (reach.ok !== true) return { ok: false, reason: reach.reason };
  if (reach.files.length === 0) return { ok: false, reason: 'nothing-to-run' };

  const picked = await specFor(input, project, readFile, reach.files);
  if (picked.spec === null) return { ok: false, reason: 'unidentified' };
  if (picked.record !== null && picked.file !== null) {
    const cache = input.cache;
    if (cache !== undefined && cache !== null) await cache.write(picked.file, picked.record);
    else await writeRunnerRecord({ file: picked.file, record: picked.record, mkdir: nodeFs.promises.mkdir, writeFile: nodeFs.promises.writeFile });
  }

  // The reach can name a source file whose name merely mentions tests; the runner's own shape decides what runs.
  const runnable = reach.files.filter((file) => isTestFile(picked.spec.runner, file));
  if (runnable.length === 0) return { ok: false, reason: 'nothing-to-run' };

  const commands = [];
  if (BATCHED.has(picked.spec.runner)) commands.push({ argv: batchFor(picked.spec, runnable), file: null, targets: runnable.length });
  for (const file of runnable) {
    if (BATCHED.has(picked.spec.runner)) break;
    for (const argv of commandsFor(picked.spec, file, reach.cases[file], mode)) {
      commands.push({ argv, file, title: argv.length > 2 && picked.spec.caseFilter !== null && argv.includes(picked.spec.caseFilter) ? argv[argv.indexOf(picked.spec.caseFilter) + 1] : undefined });
    }
  }
  let answers = await runPool(commands, cap, exec, project, timeoutMs);
  let outcomes = commands.map((command, at) => outcomeOf(command, answers[at]));

  // A runner that is not there is no test failure: detect once more and run the broken ones again.
  if (outcomes.some((entry) => entry.broken)) {
    const again = await specFor({ ...input, refresh: true }, project, readFile, reach.files);
    if (again.spec !== null) {
      const brokenIndexes = outcomes.map((entry, at) => (entry.broken ? at : -1)).filter((at) => at >= 0);
      const retries = brokenIndexes.map((at) => commands[at]);
      const retried = await runPool(retries, cap, exec, project, timeoutMs);
      brokenIndexes.forEach((at, order) => { outcomes[at] = outcomeOf(commands[at], retried[order]); });
    }
  }

  const batched = BATCHED.has(picked.spec.runner);
  const summary = {
    files: batched ? 1 : runnable.length,
    targets: batched ? runnable.length : undefined,
    pass: outcomes.filter((entry) => entry.status === 'pass').length,
    fail: outcomes.filter((entry) => entry.status !== 'pass').length,
  };
  return {
    ok: true,
    runner: picked.spec.runner,
    detectedFrom: picked.spec.detectedFrom,
    command: picked.spec.command,
    changed: reach.changed,
    files: outcomes,
    summary,
  };
}

/** The answer as the model reads it: the runner, one line per file, and one summary line. */
function renderRun(answer) {
  if (answer === null || answer === undefined || answer.ok !== true) {
    if (answer !== null && answer !== undefined && answer.reason === 'nothing-to-run') return 'No test file reaches those changes; nothing was run.';
    if (answer !== null && answer !== undefined && answer.reason === 'unidentified') return 'No test runner was identified for this project; name one with `runner`.';
    return 'The test run could not answer; nothing was run.';
  }
  const lines = [`runner: ${answer.runner} (${answer.detectedFrom})`];
  for (const entry of answer.files) {
    const marker = entry.status === 'pass' ? 'PASS' : entry.status === 'timeout' ? 'TIME' : 'FAIL';
    const title = entry.title === null || entry.title === undefined ? '' : `  ${entry.title}`;
    const where = entry.path === null || entry.path === undefined ? `${entry.targets} test targets, one run` : entry.path;
    lines.push(`${marker} ${where}${title}`);
  }
  lines.push(`${answer.summary.files} files · ${answer.summary.pass} pass · ${answer.summary.fail} fail`);
  return lines.join('\n');
}

module.exports = { runTests, renderRun, DEFAULT_TIMEOUT_MS, MAX_OUTPUT };
