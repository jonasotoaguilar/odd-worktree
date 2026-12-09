// The two git memos the worktree guards judge a checkout with, behind ONE process-wide slot.
//
// `repoIdentity` answers "which repository is this path in?" and `defaultBranch` answers "which
// branch does that repository treat as its principal?" — both random-access facts of a checkout, both
// resolved with a git spawn. A `bash` call must never pay those spawns twice, so each is memoized
// per checkout. The guards that read them are registered by one entry, but the answers are facts of
// the process, not of that entry: Pi loads every entry with its own module instances, so a `const
// map` in an entry is a second memo asking git the same questions again. `processSlot` makes it one.
//
// Both memos are bounded and most-recently-used: a session touches a handful of checkouts, and the
// checkout it is judging right now must not be the one an eviction drops.
//
// Nothing here reaches `lib/`: this module is loaded OUTSIDE an entry's own import graph by the test
// fixture, so a `libRequire` in here would be a SECOND lib-seam instance whose first read purges the
// require cache the entry already bound. The value to memoize arrives as a callback instead.
import { processSlot } from "./process-slot.ts";

/** The two memos two entries may share: what a checkout's repository is, and its default branch. */
export interface WorktreeGitCaches {
  /** Keyed by checkout path; the value is whatever the caller's `repoIdentity` answered. */
  repoIdentity: Map<string, unknown>;
  /** Keyed by checkout path and WRAPPED, because "no resolvable default" is itself an answer. */
  defaultBranch: Map<string, { value: unknown }>;
}

/**
 * How many checkouts each memo keeps. A session switches branches in a handful of checkouts, so 32
 * is already past what one process touches, and the bound is what keeps a long session's map small.
 */
export const CHECKOUT_CACHE_LIMIT = 32;

export function worktreeGitCaches(): WorktreeGitCaches {
  return processSlot<WorktreeGitCaches>("odd-worktree/worktree-git-caches/v1", () => ({
    repoIdentity: new Map(),
    defaultBranch: new Map(),
  }));
}

// One bounded memo, most-recently-used: a hit moves its key to the end of the insertion order, so the
// key at the front is always the one an eviction costs the least, and a size of `limit + 1` drops it.
function memoized<K, V>(cache: Map<K, V>, key: K, resolve: () => V): V {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const value = resolve();
  cache.set(key, value);
  if (cache.size > CHECKOUT_CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (oldest.done !== true) cache.delete(oldest.value);
  }
  return value;
}

/**
 * The repository identity of `key`, resolved by `resolve` once and shared with every entry after.
 * A read that throws caches nothing: the caller reports its own failure.
 */
export function memoizedRepoIdentity<T>(key: string, resolve: () => T): T {
  return memoized(worktreeGitCaches().repoIdentity, key, resolve) as T;
}

/**
 * The default branch of `key`, resolved by `resolve` once. `undefined` is a real answer — a checkout
 * with no resolvable principal branch — and is remembered as one, so it is not resolved on every call.
 */
export function memoizedDefaultBranch<T>(key: string, resolve: () => T): T {
  return memoized(worktreeGitCaches().defaultBranch, key, () => ({ value: resolve() })).value as T;
}
