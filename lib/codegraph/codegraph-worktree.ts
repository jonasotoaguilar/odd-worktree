'use strict';
// The CodeGraph preparation of the checkout a create produced (S1, S2, S3, S4). An agent that explores
// the new path right after `worktree_create` should find an index there instead of "isn't indexed with
// codegraph", and until this module existed the decision ran only on a session start, a compaction or a
// tool result — a worktree created MID-session never reached any of them.
//
// The route is the one the package already takes everywhere else, never a second one: this module
// forwards the caller's seams to `lib/codegraph-index.js`'s `prepareProject`, which decides `init`,
// `seed`, `index` or `sync` for that checkout, keeps the one init lock and the per-project lease, and
// seeds a worktree from its main checkout. The wording of the outcome is `indexOutcomeNotice`'s, so a
// caller reads `CodeGraph ready: init | index | sync | seed` and never a generic `ready`.
//
// It is NOT a hook of `lib/worktree-hooks.js`. That chain is awaited by the create, reaches the world only
// through its injected seams, and each of its records is part of the create's own result; a preparation
// that runs behind the answer and speaks only to a UI that asked for it is none of those. The create
// starts it once that chain settled, so the index sees the final tree instead of one still being mutated.
//
// Nothing here can fail a create. `prepareWorktreeCodegraph` answers a skip instead of rejecting,
// `startWorktreeCodegraph` refuses synchronously when there is no CLI to run and hands back a promise the
// caller never awaits, and the warm-up it starts is the background one: no timer of its own outlives the
// call, so a finished create is never held open by a daemon warming up.

const { cliAvailable, indexOutcomeNotice, prepareProject } = require('./codegraph-index.ts');
const { mayInitiateIndexWrite, sessionIndexRole } = require('./codegraph-role.ts');
const { warmUpDaemon } = require('./codegraph-warmup.ts');

/** The environment this call reads, never a guess: the caller passes the create's own. */
function envOf(input) {
  return input.env || process.env || {};
}

/** The background warm-up of one checkout: bounded, unref'd, and never awaited by the create. */
function warmInBackground(root) {
  return warmUpDaemon(root, undefined, { background: true });
}

/**
 * Why this environment starts no preparation at all, or `undefined` when it may. The create needs that
 * answer synchronously, so the two rules `autoIndex` honours are asked BEFORE any work is handed off: the
 * documented `ODD_WORKTREE_CODEGRAPH_INDEX=0` opt-out, and a role that may read the index but not write it
 * (verify, the judges). The CLI probe is the session wiring's own, once per process.
 */
function refusal(input) {
  try {
    if (!cliAvailable({ hasBinary: input.hasBinary })) return 'no-cli';
    const env = envOf(input);
    if (env.ODD_WORKTREE_CODEGRAPH_INDEX === '0') return 'opt-out';
    if (!mayInitiateIndexWrite(sessionIndexRole(env))) return 'read-only';
    return undefined;
  } catch {
    return 'unreadable-environment';
  }
}

/**
 * The seams and the environment one preparation of a created checkout reads: the create's own, never a guess.
 */
interface PrepareInput {
  cwd?: string;
  env?: any;
  hasBinary?: (command: string) => boolean;
  run?: (...args: any[]) => any;
  exists?: (path: string) => boolean;
  lock?: any;
  sync?: any;
  copySeed?: (from: string, to: string) => boolean;
  sourceBusy?: (root: string) => boolean;
  status?: (...args: any[]) => any;
  fs?: Record<string, any>;
  codegraphBusy?: (root: string) => boolean;
  warm?: (cwd: string) => any;
  notify?: (notice: { text: string; level: string }) => void;
}

/**
 * Prepares the created checkout's index and warm-up and reports what happened: `{ index, warm, notice }`.
 * The index outcome is `lib/codegraph-index.js`'s own, the warm-up the background daemon one, and the
 * notice exists only for an action that was really taken — a skip (no CLI, the opt-out, a read-only role,
 * nothing to index) carries none, because a skip is not a `ready`. Never rejects and never throws.
 */
async function prepareWorktreeCodegraph(input: PrepareInput = {}) {
  const env = envOf(input);
  const cwd = input.cwd;
  try {
    const result = await prepareProject({
      cwd,
      env,
      // The role the session wiring reads: a read-only child writes no index here either.
      role: sessionIndexRole(env),
      hasBinary: input.hasBinary,
      run: input.run,
      exists: input.exists,
      lock: input.lock,
      sync: input.sync,
      copySeed: input.copySeed,
      sourceBusy: input.sourceBusy,
      status: input.status,
      fs: input.fs,
      codegraphBusy: input.codegraphBusy,
      warm: typeof input.warm === 'function' ? input.warm : warmInBackground,
    });
    const index = result && result.index ? result.index : { action: 'none', ok: false };
    return {
      index,
      warm: result && result.warm !== undefined ? result.warm : 'skipped',
      notice: index.action === 'none' ? undefined : indexOutcomeNotice(index, cwd),
    };
  } catch {
    // Nothing here may reach a create as a failure: an unreadable preparation is a preparation that did not
    // happen, and it says nothing.
    return { index: { action: 'none', ok: false }, warm: 'skipped', notice: undefined };
  }
}

/**
 * Starts the preparation of the checkout a create produced and answers at once with `{ started, settled }`.
 * `started` is false — synchronously — when this environment may start nothing, so the create can tell
 * "started and finished" from "never started". `settled` is the background work: it resolves once, never
 * rejects, and nobody awaits it. A notice is delivered to `input.notify` only when there is one and the
 * caller supplied a notifier; a throwing notifier is the UI's problem, never the preparation's.
 */
function startWorktreeCodegraph(input: PrepareInput = {}) {
  if (refusal(input) !== undefined) return { started: false, settled: Promise.resolve(undefined) };
  const settled = prepareWorktreeCodegraph(input).then((result) => {
    if (result && result.notice && typeof input.notify === 'function') {
      try {
        input.notify({ text: result.notice.text, level: result.notice.level });
      } catch {
        // A UI that cannot show the notice never undoes the index that was prepared.
      }
    }
    return result;
  }, () => ({ index: { action: 'none', ok: false }, warm: 'skipped', notice: undefined }));
  return { started: true, settled };
}

module.exports = {
  prepareWorktreeCodegraph,
  startWorktreeCodegraph,
};
