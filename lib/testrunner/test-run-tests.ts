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
const { changedTests, runGit: boundedGit, unsupportedLine } = require('../codegraph/codegraph-changed-tests.ts');
const { unitsFor } = require('./test-units.ts');
const { detectRunner, isTestFile, fileArgs, caseArgs, casesArgs, batchArgs, RUNNERS, MANIFESTS } = require('./test-runner-detect.ts');
const { runnerRecordFile, readRunnerRecord, writeRunnerRecord, recordIsCurrent, RECORD_VERSION } = require('./test-runner-cache.ts');


const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 4000;
/** The codes and words a shell prints when the runner itself is not there, never when a test failed. */
const BROKEN = /\b(?:not found|no such file|ENOENT|command not found)\b/i;
/**
 * S13: the exit code a runner uses for "I collected no test here". It is not a failure: the file it was given holds no
 * test of its own — a helper beside the suite, a fixture module — and nothing ran, so nothing broke. Only runners whose
 * documented code means exactly that are listed; anything else stays a failure.
 */
const COLLECTED_NOTHING = Object.freeze({ pytest: 5 });
/**
 * S13, the other shape of the same fact: a runner that prints "collected nothing" and still exits 0. `ctest` in a
 * directory with no configured test set does exactly that, so the exit code alone would report a suite that passed.
 * Only a message verified against the tool's own output belongs here.
 */
const COLLECTED_NOTHING_OUTPUT = Object.freeze({ ctest: /No tests were found/ });

/** The record store a caller can hand in: where its record file lives, and how one is read and written. */
interface RunnerCache {
  file: string | null;
  read: (file: string | null) => Promise<any>;
  write: (file: string | null, record: Record<string, unknown>) => Promise<any>;
}

/** The seams and the change one run is given; a seam that is missing is the real one. */
interface RunTestsInput {
  files?: string[] | undefined;
  base?: string | undefined;
  cases?: boolean | undefined;
  depth?: number | undefined;
  project?: string | undefined;
  runner?: string | undefined;
  refresh?: boolean | undefined;
  timeoutMs?: number | undefined;
  concurrency?: number | undefined;
  agentDir?: string | undefined;
  run?: ((...args: any[]) => any) | undefined;
  runGit?: ((...args: any[]) => any) | undefined;
  exec?: ((...args: any[]) => any) | undefined;
  readFile?: ((file: string) => any) | undefined;
  listDir?: ((dir: string) => any) | undefined;
  cache?: RunnerCache | null | undefined;
}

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

/** A project-relative directory listing, so a manifest that carries its own name (`MyApp.csproj`) is found. */
function listerFor(project) {
  return (dir) => {
    try {
      return nodeFs.readdirSync(nodePath.resolve(project, dir === '.' ? '' : dir));
    } catch {
      return [];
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

/**
 * Every invocation one run needs: one batched command when the runner pays per invocation (`cargo`, `go`), otherwise
 * one per file — or one per case when the caller asked for cases and the runner table can name a single one.
 */
/**
 * Every invocation one run needs, choosing the cheapest shape per file: one batched command for a runner that pays per
 * invocation, otherwise one process per file — filtered to the selected cases when the runner can be told about all of
 * them (or about the only one) in that single process. Filtering never buys a second start.
 */
function commandsFor(spec, files, cases) {
  const batch = batchArgs(spec.runner, files);
  if (batch !== null) return [{ argv: [...spec.command, ...batch], file: null, targets: files.length, cwd: spec.cwd }];
  const commands = [];
  for (const file of files) {
    const entry = cases === undefined || cases === null ? undefined : cases[file];
    const selected = entry !== undefined && entry !== null && Array.isArray(entry.entries) ? entry.entries : [];
    if (selected.length > 0) {
      const together = casesArgs(spec.runner, file, selected);
      if (together !== null) {
        commands.push({ argv: [...spec.command, ...together], file, title: selected.map((one) => one.title).join(' | '), cwd: spec.cwd });
        continue;
      }
      if (selected.length === 1) {
        const only = caseArgs(spec.runner, file, selected[0]);
        if (only !== null) {
          commands.push({ argv: [...spec.command, ...only], file, title: selected[0].title, cwd: spec.cwd });
          continue;
        }
      }
    }
    commands.push({ argv: [...spec.command, ...fileArgs(spec.runner, file)], file, cwd: spec.cwd });
  }
  return commands;
}

/** The files a change reaches, as `changed_tests` answers them. */
async function reachOf(input: RunTestsInput, project, readFile, listDir) {
  return changedTests({
    files: input.files,
    base: input.base,
    cases: input.cases,
    depth: input.depth,
    project,
    runGit: input.runGit,
    run: input.run,
    readFile,
    listDir,
  });
}

/** The runner for this project: the parameter, the record, or a fresh detection that is written back. */
async function specFor(input: RunTestsInput, project, readFile, testFiles) {
  const named = typeof input.runner === 'string' && Object.hasOwn(RUNNERS, input.runner) ? input.runner : null;
  if (named !== null) {
    return { spec: { runner: named, command: [...RUNNERS[named].command], detectedFrom: 'parameter' }, record: null, file: null };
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
    return { spec: { runner: cached.runner, command: cached.command, detectedFrom: cached.detectedFrom }, record: null, file: place.file };
  }
  if (detected.status !== 'identified') return { spec: null, record: null, file: place.file, unidentified: true, detail: detected.detail === undefined ? null : detected.detail };
  const record = {
    version: RECORD_VERSION,
    status: 'identified',
    runner: detected.runner,
    command: detected.command,
    detectedFrom: detected.detectedFrom,
    fingerprint: detected.fingerprint,
    detectedAt: new Date().toISOString(),
  };
  return { spec: detected, record, file: place.file };
}

/** The directory one unit runs in, and the argv prefix that names its runner there. */
function specAt(dir, project, unit) {
  return {
    runner: unit.runner,
    command: [...RUNNERS[unit.runner].command],
    detectedFrom: unit.detectedFrom,
    cwd: dir === '.' ? project : nodePath.join(project, dir),
  };
}

/**
 * S10: the reached files, grouped by the unit that owns them — the nearest directory whose manifests name a runner. Each
 * group gets its own spec and its own working directory, because a pytest backend and a vitest frontend in one repository
 * share neither. A group no runner can drive is set aside with its reason instead of stopping the groups that can run.
 */
async function groupsOf(files, readFile, input: RunTestsInput, project, listDir = null) {
  const named = typeof input.runner === 'string' && Object.hasOwn(RUNNERS, input.runner) ? input.runner : null;
  // One read per name: the units of S10 and the root record read the same manifests, and a project is read once.
  const memo = new Map();
  const read = async (file) => {
    if (!memo.has(file)) memo.set(file, await Promise.resolve(readFile(file)));
    return memo.get(file);
  };
  const units = await unitsFor(files, read, listDir);
  const byDir = new Map();
  for (const file of files) {
    const unit = units.get(file);
    const dir = unit === undefined ? '.' : unit.dir;
    if (!byDir.has(dir)) byDir.set(dir, { dir, unit, files: [] });
    byDir.get(dir).files.push(file);
  }
  const list = [];
  const skipped = [];
  for (const group of byDir.values()) {
    if (named !== null) {
      group.spec = { runner: named, command: [...RUNNERS[named].command], detectedFrom: 'parameter', cwd: group.dir === '.' ? project : nodePath.join(project, group.dir) };
      list.push(group);
      continue;
    }
    // The project root keeps the record: it is where a runner was always remembered, and the cache is shared with the
    // worktrees of one clone. A nested unit is detected from its own manifests, which is one read batch already.
    if (group.dir === '.') {
      const picked = await specFor(input, project, read, files);
      if (picked.spec === null) {
        skipped.push({ dir: group.dir, files: group.files, reason: 'unidentified', detail: picked.detail === undefined ? null : picked.detail });
        continue;
      }
      group.spec = { runner: picked.spec.runner, command: picked.spec.command, detectedFrom: picked.spec.detectedFrom, cwd: project };
      group.record = picked.record;
      group.recordFile = picked.file;
      list.push(group);
      continue;
    }
    if (group.unit !== undefined && group.unit.status === 'identified') {
      group.spec = specAt(group.dir, project, group.unit);
      list.push(group);
      continue;
    }
    skipped.push({ dir: group.dir, files: group.files, reason: group.unit !== undefined && group.unit.status === 'unsupported' ? 'unsupported' : 'unidentified', detail: group.unit === undefined ? null : group.unit.detail, named: group.unit === undefined ? null : group.unit.named });
  }
  return { list, skipped };
}

/**
 * Runs every argv through a pool that never holds more than `cap` at once, keeping the answer in order. Each command
 * carries the directory it runs in: a monorepo's vitest must start from the package that owns its config, not from the root.
 */
async function runPool(commands, cap, exec, project, timeoutMs) {
  const answers = new Array(commands.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(cap, commands.length)) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= commands.length) return;
      answers[index] = await exec(commands[index].argv, commands[index].cwd === undefined ? project : commands[index].cwd, timeoutMs);
    }
  });
  await Promise.all(workers);
  return answers;
}

/** What one process answered, as the report carries it. */
function outcomeOf(command, answer) {
  const timedOut = answer !== null && answer !== undefined && answer.timedOut === true;
  const code = answer === null || answer === undefined ? 1 : answer.code;
  const said = COLLECTED_NOTHING_OUTPUT[command.runner];
  const empty = COLLECTED_NOTHING[command.runner] === code || (code === 0 && said !== undefined && said.test(`${answer === null || answer === undefined ? '' : answer.stdout || ''}`));
  const status = timedOut ? 'timeout' : empty ? 'skip' : code === 0 ? 'pass' : 'fail';
  return {
    path: command.file,
    targets: command.targets === undefined ? null : command.targets,
    title: command.title === undefined ? null : command.title,
    command: command.argv,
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
async function runTests(input: RunTestsInput = {}) {
  const project = typeof input.project === 'string' && input.project.length > 0 ? input.project : process.cwd();
  const readFile = typeof input.readFile === 'function' ? input.readFile : readerFor(project);
  const listDir = typeof input.listDir === 'function' ? input.listDir : listerFor(project);
  const exec = typeof input.exec === 'function' ? input.exec : execFileOnce;
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : DEFAULT_TIMEOUT_MS;
  const cap = Number.isFinite(input.concurrency) && input.concurrency > 0 ? input.concurrency : Math.max(1, Math.min(4, nodeOs.cpus().length));

  const reach = await reachOf(input, project, readFile, listDir);
  if (reach.ok !== true) return { ok: false, reason: reach.reason };
  // S11: a change this package has no runner for is answered before the empty reach: the empty reach is a fact about
  // the graph, and this is a fact about the tool, so it is never the same sentence.
  const unsupportedChanges = Array.isArray(reach.unsupported) ? reach.unsupported : [];
  if (reach.files.length === 0 && unsupportedChanges.length > 0 && unsupportedChanges.length === reach.changed.length) {
    return { ok: false, reason: 'unsupported', unsupported: unsupportedChanges, skipped: [] };
  }
  // S8: an empty reach caused by the graph, not by the repository, carries its own reason and its own sentence.
  if (reach.files.length === 0) return { ok: false, reason: 'nothing-to-run' };
  // S8: the map widened to the runner's own targets because the graph attributed nothing. Running them here would turn
  // an index gap into a suite result for a change nobody attributed, so the run states the fact and runs nothing.
  if (reach.attribution === 'unattributed') return { ok: false, reason: 'unattributed', declared: reach.declared === undefined ? null : reach.declared };

  const groups = await groupsOf(reach.files, readFile, input, project, typeof input.listDir === 'function' ? input.listDir : listerFor(project));
  for (const group of groups.list) {
    if (group.record === undefined || group.record === null || group.recordFile === null) continue;
    const cache = input.cache;
    if (cache !== undefined && cache !== null) await cache.write(group.recordFile, group.record);
    else await writeRunnerRecord({ file: group.recordFile, record: group.record, mkdir: nodeFs.promises.mkdir, writeFile: nodeFs.promises.writeFile });
  }
  if (groups.list.length === 0) {
    const first = groups.skipped[0];
    if (first.reason === 'unsupported') {
      const unsupported = Array.isArray(reach.unsupported) ? reach.unsupported : [];
      return { ok: false, reason: 'unsupported', unsupported, skipped: groups.skipped.map((group) => ({ dir: group.dir, files: group.files, named: group.named === undefined ? null : group.named })) };
    }
    return { ok: false, reason: 'unidentified', detail: first.detail === undefined ? null : first.detail };
  }

  // The reach can name a source file whose name merely mentions tests; each unit's own runner shape decides what runs.
  const runnable = [];
  const commands = [];
  for (const group of groups.list) {
    const files = group.files.filter((file) => isTestFile(group.spec.runner, file));
    for (const file of files) runnable.push(file);
    for (const command of commandsFor(group.spec, files, reach.cases)) commands.push({ ...command, unit: group.dir, runner: group.spec.runner });
  }
  if (runnable.length === 0) return { ok: false, reason: 'nothing-to-run' };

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

  // The answer names every runner it used, and the one runner alone when there was one: a monorepo run is two facts.
  const runners = [...new Set(groups.list.map((group) => group.spec.runner))];
  const batched = commands.length === 1 && commands[0].file === null;
  const summary = {
    files: batched ? 1 : runnable.length,
    targets: batched ? runnable.length : undefined,
    pass: outcomes.filter((entry) => entry.status === 'pass').length,
    fail: outcomes.filter((entry) => entry.status === 'fail' || entry.status === 'timeout').length,
    skipped: outcomes.filter((entry) => entry.status === 'skip').length,
  };
  return {
    ok: true,
    runner: runners.length === 1 ? runners[0] : null,
    runners,
    detectedFrom: groups.list.length === 1 ? groups.list[0].spec.detectedFrom : null,
    command: groups.list.length === 1 ? groups.list[0].spec.command : null,
    changed: reach.changed,
    files: outcomes,
    skipped: groups.skipped.map((group) => ({ dir: group.dir, files: group.files, reason: group.reason, named: group.named === undefined ? null : group.named })),
    summary,
  };
}

/** One target line never grows past this before it states what it left out: the report summarizes a run. */
const MAX_LINE = 160;
/** How much of a title list survives the cut before the rest becomes a count. */
const TITLE_CUT = 60;

/**
 * One target's line, bounded. A filtered run with thirty selected cases names one command of nine hundred characters,
 * so an over-long line states the first title and how many more, and the command's head with an ellipsis — the full argv
 * stays on the answer's own `command` field, and nothing is dropped without saying so.
 */
function targetLine(marker, where, entry) {
  const title = entry.title === null || entry.title === undefined ? '' : String(entry.title);
  const command = entry.command.join(' ');
  const plain = `${marker} ${where}${title === '' ? '' : `  ${title}`} · ${command}`;
  if (plain.length <= MAX_LINE) return plain;
  const parts = title.split(' | ');
  const shortTitle = parts.length > 1 ? `  ${parts[0].slice(0, TITLE_CUT)} +${parts.length - 1} more` : '';
  const head = `${marker} ${where}${shortTitle} · `;
  const room = Math.max(20, MAX_LINE - head.length - 1);
  return `${head}${command.length > room ? `${command.slice(0, room)}…` : command}`;
}

/** The answer as the model reads it: the runner, one line per file, and one summary line. */
function renderRun(answer) {
  if (answer === null || answer === undefined || answer.ok !== true) {
    if (answer !== null && answer !== undefined && answer.reason === 'nothing-to-run') return 'No test file reaches those changes; nothing was run.';
    if (answer !== null && answer !== undefined && answer.reason === 'unattributed') {
      const declared = Number.isFinite(answer.declared) ? ` The repository declares ${answer.declared} test file${answer.declared === 1 ? '' : 's'} for this runner.` : '';
      return `The index attributed no test to this change; nothing was run.${declared} Name them with \`files\`, or raise \`depth\`, and they can be run.`;
    }
    if (answer !== null && answer !== undefined && answer.reason === 'unsupported') {
      // S11: a language this package has no runner for is not an empty suite, and the sentence says which language.
      const unsupported = Array.isArray(answer.unsupported) ? answer.unsupported : [];
      if (unsupported.length > 0) return unsupportedLine(unsupported);
      const ecosystems = [...new Set((answer.skipped || []).map((group) => group.named).filter((name) => typeof name === 'string' && name.length > 0))];
      return `No test runner is implemented for ${ecosystems.length > 0 ? ecosystems.join(', ') : 'this project'} in this package: nothing was run.`;
    }
    if (answer !== null && answer !== undefined && answer.reason === 'unidentified') {
      const script = answer.detail === null || answer.detail === undefined ? '' : ` (its test script is \`${answer.detail}\`)`;
      return `No test runner was identified for this project${script}; name one with \`runner\`.`;
    }
    return 'The test run could not answer; nothing was run.';
  }
  const runners = Array.isArray(answer.runners) && answer.runners.length > 0 ? answer.runners : [answer.runner];
  const lines = [`runner: ${runners.join(', ')}${answer.detectedFrom === null || answer.detectedFrom === undefined ? '' : ` (${answer.detectedFrom})`}`];
  for (const entry of answer.files) {
    const marker = entry.status === 'pass' ? 'PASS' : entry.status === 'timeout' ? 'TIME' : entry.status === 'skip' ? 'SKIP' : 'FAIL';
    const where = entry.path === null || entry.path === undefined ? `${entry.targets} test targets, one run` : entry.path;
    // S4: the answer states the argv it really ran, so a project script the table does not use is visible, not inferred.
    // Both that argv and the selected titles are bounded: a filtered run names thirty cases in nine hundred characters,
    // and the report is a summary of the run, never a dump of it. What was left out is stated, never silently dropped.
    lines.push(targetLine(marker, where, entry));
  }
  // A unit no runner could drive is stated on its own line: a run that left something out says so, never silently.
  const skipped = Array.isArray(answer.skipped) ? answer.skipped : [];
  if (skipped.length > 0) {
    const named = skipped.flatMap((group) => (group.named === null || group.named === undefined ? [] : [group.named]));
    const where = skipped.map((group) => group.dir === '.' ? group.files.length + ' file(s)' : group.dir).join(', ');
    lines.push(`SKIP ${where} · ${named.length > 0 ? `no runner for ${[...new Set(named)].join(', ')}` : 'no runner identified'}`);
  }
  const skippedTargets = Number.isFinite(answer.summary.skipped) && answer.summary.skipped > 0 ? ` · ${answer.summary.skipped} skipped` : '';
  lines.push(`${answer.summary.files} files · ${answer.summary.pass} pass · ${answer.summary.fail} fail${skippedTargets}`);
  return lines.join('\n');
}

module.exports = { runTests, renderRun, groupsOf, commandsFor, DEFAULT_TIMEOUT_MS, MAX_OUTPUT };
