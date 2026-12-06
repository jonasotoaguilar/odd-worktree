'use strict';
// The index's own verdict (codegraph-status S3): one read of `codegraph status -j` decides whether the session rebuilds the index, only
// brings it up to date, or leaves it alone. CodeGraph stamps every index with the engine that built it, so the answer
// costs one read-only call and no state of this package's own.
//
// Why a rebuild and not a `sync` (codegraph-status S3): `sync` re-extracts only the files whose content changed. An index built by an
// older engine keeps the files it already had exactly as that engine extracted them, so the symbols and edges a newer
// extraction adds are never backfilled by syncing — `isIndexStale()` is upstream's own name for that condition, and
// `codegraph index` is its documented answer.
//
// Every field below is optional: an older CLI may carry fewer of them, and a report that cannot be read is not a
// verdict. Absent evidence answers `unknown`, and the caller keeps its old behaviour instead of guessing.

/** The one read this module asks for: the JSON form of the status command, which opens the index read-only. */
const STATUS_ARGS = Object.freeze(['status', '-j']);

/** How long that read is given. It opens the index read-only and prints one object: 150 ms on a 350-file index. */
const STATUS_TIMEOUT_MS = 20_000;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The `index` object of a report, when the CLI printed one. */
function indexOf(report) {
  if (!isObject(report)) return undefined;
  return isObject(report.index) ? report.index : undefined;
}

/** The report as an object, or `undefined` for anything that is not the JSON this module asked for. */
function parseStatusReport(stdout) {
  if (typeof stdout !== 'string' || stdout.trim().length === 0) return undefined;
  try {
    const parsed = JSON.parse(stdout);
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Whether this index is missing extraction the running engine can only add by rebuilding. */
function needsRebuild(index) {
  if (!isObject(index)) return false;
  // A run that died mid-index leaves a truncated graph: its stamp may be current and its content is not.
  if (index.state === 'failed' || index.state === 'partial') return true;
  if (index.reindexRecommended === true) return true;
  // A report that carries both stamps answers the same question itself, and one that carries none for the index is the
  // pre-stamping case upstream treats as stale. Both are read only when `reindexRecommended` was not in the report.
  if (index.reindexRecommended !== undefined) return false;
  const built = index.builtWithExtractionVersion;
  const current = index.currentExtractionVersion;
  if (!Number.isInteger(current)) return false;
  if (built === undefined || built === null) return true;
  return Number.isInteger(built) && built < current;
}

/**
 * What this report asks the session to do, and why — the whole decision in one pure function:
 *
 *   - `busy`    — another process is writing or rebuilding this index right now: touch nothing;
 *   - `rebuild` — the index predates the running engine, or a build died mid-way: `codegraph index`;
 *   - `sync`    — the index is current by extraction: the ordinary incremental sync;
 *   - `unknown` — no report, or one without a usable `index`: the caller keeps its old behaviour.
 *
 * `engine` carries what a notice may name (the versions of the two engines) without the caller re-reading the report.
 */
function classifyStatus(report) {
  const index = indexOf(report);
  if (index === undefined) return { action: 'unknown', reason: 'no-index-report', engine: {} };
  const engine = {
    ...(typeof index.builtWithVersion === 'string' ? { builtWithVersion: index.builtWithVersion } : {}),
    ...(typeof report.version === 'string' ? { runningVersion: report.version } : {}),
    ...(Number.isInteger(index.builtWithExtractionVersion) ? { builtExtraction: index.builtWithExtractionVersion } : {}),
    ...(Number.isInteger(index.currentExtractionVersion) ? { currentExtraction: index.currentExtractionVersion } : {}),
  };
  // Someone else owns the write. A rebuild started beside one is the one thing that must never happen.
  if (report.rebuildInProgress === true || index.state === 'indexing') {
    return { action: 'busy', reason: 'rebuild-in-progress', engine };
  }
  if (needsRebuild(index)) {
    const reason = index.reindexRecommended === true
      ? 'older-extraction'
      : (index.state === 'failed' || index.state === 'partial' ? 'index-not-complete' : 'older-extraction');
    return { action: 'rebuild', reason, engine };
  }
  return { action: 'sync', reason: 'current', engine };
}

/** How the two engines are named in a notice: `1.6.0 (extraction 25)` against `1.6.5 (extraction 29)`. */
function describeEngines(engine) {
  if (!isObject(engine)) return '';
  const built = engine.builtWithVersion === undefined ? undefined : engine.builtWithVersion;
  const running = engine.runningVersion === undefined ? undefined : engine.runningVersion;
  if (built === undefined && running === undefined) return '';
  const stamp = (version, extraction) => {
    const name = version === undefined ? 'an earlier engine' : version;
    return extraction === undefined ? name : `${name} (extraction ${extraction})`;
  };
  return `built by ${stamp(built, engine.builtExtraction)}, running ${stamp(running, engine.currentExtraction)}`;
}

/** The seams one status read is given: the command runner, the project and its bound. */
interface StatusInput {
  cwd?: string;
  run?: (...args: any[]) => any;
  timeoutMs?: number;
}

/**
 * Reads the verdict of one checkout. `run` is the injected command seam and answers `{ ok, stdout }`; a run that fails,
 * times out or prints something unreadable is `unknown`, never an empty rebuild and never a claim that the index is
 * current. Never rejects.
 */
async function readStatus(input: StatusInput = {}) {
  const cwd = input.cwd;
  const run = input.run;
  if (typeof run !== 'function' || typeof cwd !== 'string' || cwd.length === 0) {
    return { action: 'unknown', reason: 'no-seam', engine: {} };
  }
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : STATUS_TIMEOUT_MS;
  let answer;
  try {
    answer = await run([...STATUS_ARGS], cwd, timeoutMs);
  } catch {
    return { action: 'unknown', reason: 'status-failed', engine: {} };
  }
  if (!isObject(answer) || answer.ok !== true) return { action: 'unknown', reason: 'status-failed', engine: {} };
  const report = parseStatusReport(answer.stdout);
  if (report === undefined) return { action: 'unknown', reason: 'status-unreadable', engine: {} };
  return classifyStatus(report);
}

module.exports = {
  STATUS_ARGS,
  STATUS_TIMEOUT_MS,
  classifyStatus,
  describeEngines,
  parseStatusReport,
  readStatus,
};
