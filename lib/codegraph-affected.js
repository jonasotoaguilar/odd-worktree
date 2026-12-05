'use strict';
// S1, S2: the test files a change reaches — the one CodeGraph command this package offers with no daemon and no MCP
// surface behind it. `codegraph affected` takes the files that changed, walks the import graph from them and prints the
// test files that reach them; it never computes a diff of its own (given no files it answers "No files provided").
//
// So the caller supplies the list, `git diff --name-only` being the usual source, and this module owns only three
// things: the bounded run, the one flag form that keeps this command's positionals for its own arguments, and the shape
// of the answer — the paths, one per line, and nothing else. No index is read here, the CLI answers from the index it
// is given, and no failure escapes as a throw.
//
// The seam is `run`, the package's own bounded runner (`lib/codegraph-index.js`): one timeout, one kill policy, never a
// second copy of either.

const { runCodegraphCapture } = require('./codegraph-index.js');

/** What this command is asked for: the quiet form, and the file list on stdin so no line has to fit a command line. */
const AFFECTED_ARGS = Object.freeze(['affected', '-q', '--stdin']);
/** An answer walks the import graph, so it is slower than a read and faster than an index write. */
const AFFECTED_TIMEOUT_MS = 30_000;

/** The changed files a caller passed, trimmed, without blanks; empty when there is nothing to ask about. */
function filesOf(value) {
  if (!Array.isArray(value)) return [];
  const files = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const file = entry.trim();
    if (file.length > 0) files.push(file);
  }
  return files;
}

/** The paths the CLI printed, one per line, with blank lines and repeats dropped. */
function pathsOf(stdout) {
  const paths = [];
  for (const line of String(stdout === null || stdout === undefined ? '' : stdout).split(/\r?\n/)) {
    const path = line.trim();
    if (path.length > 0 && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

/**
 * Asks the CLI which test files reach `files` in `project` and answers `{ ok: true, files }` or `{ ok: false, reason }`
 * where the reason is `no-files` (nothing was run) or `run` (the command did not answer). Never throws; a run that
 * rejects is the caller's to report, because that is a defect in the runner and not an answer about the code.
 */
async function affectedTests(input = {}) {
  const files = filesOf(input.files);
  if (files.length === 0) return { ok: false, reason: 'no-files' };
  const run = typeof input.run === 'function' ? input.run : runCodegraphCapture;
  const project = typeof input.project === 'string' && input.project.length > 0 ? input.project : process.cwd();
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : AFFECTED_TIMEOUT_MS;
  const outcome = await run(AFFECTED_ARGS, project, timeoutMs, { stdin: `${files.join('\n')}\n`, projectFlag: true });
  if (!outcome || outcome.ok !== true) return { ok: false, reason: 'run' };
  return { ok: true, files: pathsOf(outcome.stdout) };
}

module.exports = { AFFECTED_ARGS, AFFECTED_TIMEOUT_MS, affectedTests };
