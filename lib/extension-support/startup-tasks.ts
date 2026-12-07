// The deferred startup work of the CURRENT session, behind ONE process-wide slot.
//
// What must not sit on the host's awaited `session_start` path is dispatched instead: the `gh` gate's
// probe, the issues rail's preload and the live-checkout scan. All three are dispatched from this file
// today and the shutdown that decides whether their answers may still land is its `session_shutdown`
// handler, but that is not a shape a group move keeps: an issues entry that dispatches its own preload
// would capture an epoch the core's shutdown never advances. So the three values — the epoch, the tasks
// still in flight and the await a suite waits with — cannot be a `let` in one file and reach the
// others: Pi loads every entry with its own module instances (jiti `moduleCache: false`), so a task
// tracked by one entry would be invisible to the shutdown and the barrier of another, and a verdict
// from the session that just ended could notify a dead UI or write into the session that replaced it.
// `processSlot` makes it one per process.
//
// A tracked task never rejects: a throwing phase settles into silence instead of an unhandled
// rejection, and nothing is left unobserved. `startStartupTasks` is what a registration episode
// begins with, for the same reason the record of the session starts empty: work a previous load left
// in flight is not the next one's to wait for, while the epoch only ever moves forward.
//
// Nothing here reaches `lib/`: this module is loaded OUTSIDE an entry's own import graph by the test
// fixture, so a `libRequire` in here would be a SECOND lib-seam instance whose first read purges the
// require cache the entry already bound.
import { processSlot } from "./process-slot.ts";

/** The one value two entries share: the session's epoch and the work it is still waiting on. */
export interface StartupTasksSeam {
  /** The session whose deferred work may still apply; an answer carrying a stale epoch is dropped. */
  epoch: number;
  /** Every deferred task still in flight, so a shutdown or a suite can wait for them. */
  tasks: Set<Promise<void>>;
}

export function startupTasksSeam(): StartupTasksSeam {
  return processSlot<StartupTasksSeam>("odd-worktree/startup-tasks/v1", () => ({
    epoch: 0,
    tasks: new Set<Promise<void>>(),
  }));
}

/**
 * One registration episode: nothing of a previous load is still awaiting this one's barrier. The
 * epoch is NOT reset — it only ever moves forward, so a stale epoch can never read as live again.
 */
export function startStartupTasks(): void {
  startupTasksSeam().tasks.clear();
}

/** The epoch a dispatch captures: work it defers belongs to the session that was running. */
export function beginStartupTask(): number {
  return startupTasksSeam().epoch;
}

/** Whether deferred work may still apply: a shutdown advances the epoch and drops it. */
export function startupTaskLive(epoch: number): boolean {
  return epoch === startupTasksSeam().epoch;
}

/** Tracks a deferred task until it settles, never rejecting and never leaving it unobserved. */
export function trackStartupTask(task: unknown): Promise<void> {
  const { tasks } = startupTasksSeam();
  const tracked = Promise.resolve(task).then(() => undefined, () => undefined);
  tasks.add(tracked);
  const forget = (): void => {
    tasks.delete(tracked);
  };
  tracked.then(forget, forget);
  return tracked;
}

/**
 * Resolves once every deferred task has settled, including any dispatched while this waits, which is
 * what makes it a barrier: no startup work survives the session that asked for it.
 */
export async function awaitPendingStartupTasks(): Promise<void> {
  const { tasks } = startupTasksSeam();
  while (tasks.size > 0) {
    await Promise.all(Array.from(tasks));
  }
}

/** What the shutdown does: the ended session's deferred work lands nowhere. */
export function advanceStartupEpoch(): void {
  startupTasksSeam().epoch += 1;
}
