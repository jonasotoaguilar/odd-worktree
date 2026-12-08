'use strict';
// The checkout removal. Git, and only git.
//
// The whole remover: one fixed argv, `git worktree remove
// <absolute path>`, with `--force` only when the caller asked for it. It never
// deletes the branch and never passes `--trust-repository`, and no other
// process is asked to delete a checkout.
//
// The caller decides WHO removes a checkout: the `/warp` panel is the person's
// surface, and a merged, clean checkout is removed by an agent with the same
// argv. This module is the one implementation both use.
//
// No static package imports (node builtins only), so the extension's
// copy-to-.mjs test loaders keep working.

const path = require('node:path');

// Interactive removals can be slow on a large checkout; same bound the close
// has always used for its remover child.
const REMOVE_TIMEOUT_MS = 120000;

/** One child outcome as the caller's runner reports it. */
interface GitCommandOutcome {
	status?: number | null;
	stdout?: string;
	stderr?: string;
	error?: string;
}

/** `runArgvAsync(bin, argv, options)`, awaited. */
type GitRunner = (
	bin: string,
	argv: string[],
	options: { cwd?: string; timeoutMs?: number },
) => Promise<GitCommandOutcome | null | undefined>;

interface RemoveCheckoutInput {
	runAsync?: GitRunner | null;
	repoRoot?: string;
	resolvedTarget?: string;
	force?: boolean;
}

interface RemoveCheckoutOutcome {
	removed: boolean;
	removedBy?: string;
	error?: string;
}

// The message of a thrown value, without trusting it to be an `Error`.
function messageOf(error: unknown): string {
	return error instanceof Error && error.message ? error.message : String(error);
}

// The removal argv. The target must already be the absolute, verified path —
// the caller derives it from the registry entry and never from a process cwd.
// A relative target is refused here rather than resolved against whatever
// directory the child happens to run in.
function gitRemovalArgv(resolvedTarget: unknown, force: boolean): string[] {
  if (typeof resolvedTarget !== 'string' || !path.isAbsolute(resolvedTarget)) {
    throw new TypeError('gitRemovalArgv requires an absolute checkout path');
  }
  const argv = ['worktree', 'remove'];
  if (force === true) argv.push('--force');
  argv.push(resolvedTarget);
  return argv;
}

// Ask git to remove the checkout. `runAsync(bin, argv, options)` is the
// caller's awaited child runner (lib/worktree-git.js `runArgvAsync`), which
// spawns synchronously and returns `{status, stdout, stderr, error}`. Resolves;
// never rejects: every failure is `{removed: false, error}` and the backend's
// own first-line reason is preserved for the human.
async function removeCheckout({ runAsync, repoRoot, resolvedTarget, force }: RemoveCheckoutInput): Promise<RemoveCheckoutOutcome> {
  if (typeof runAsync !== 'function') {
    return { removed: false, error: 'the git runner is unavailable, so no checkout was removed' };
  }
  let argv: string[];
  try {
    argv = gitRemovalArgv(resolvedTarget, force === true);
  } catch (err) {
    return { removed: false, error: messageOf(err) };
  }
  let out: GitCommandOutcome | null | undefined;
  try {
    out = await runAsync('git', argv, { cwd: repoRoot, timeoutMs: REMOVE_TIMEOUT_MS });
  } catch (err) {
    return { removed: false, error: messageOf(err) };
  }
  if (!out || out.status !== 0) {
    const text = out && typeof out.stderr === 'string' && out.stderr.trim().length > 0
      ? out.stderr
      : (out && typeof out.error === 'string' ? out.error : '');
    return { removed: false, error: text.trim() || 'git worktree removal failed' };
  }
  return { removed: true, removedBy: 'git' };
}

module.exports = {
  REMOVE_TIMEOUT_MS,
  gitRemovalArgv,
  removeCheckout,
};
