// The session context the panel reads belong to, behind ONE process-wide slot.
//
// The `ctx` of the most recent `session_start` is the checkout a read runs in and the notifier a
// refusal speaks through: the issues rail reads its cwd and its `ui` from it, the ODD rail reads its
// checkout from it, the CodeGraph card resolves its `cwd` through it on every paint, and the modules
// page announces a switch change through it. The `session_start` handler writes it and the shutdown
// clears it.
//
// Pi loads every entry with its own module instances (jiti `moduleCache: false`), so a `let` in the
// core is invisible to a reader another entry registers: it would render one checkout's rows under
// the cwd of a session nobody remembered. `processSlot` makes it one per process.
//
// Nothing here reaches `lib/`: this module is loaded OUTSIDE an entry's own import graph by the test
// fixture, so a `libRequire` in here would be a SECOND lib-seam instance whose first read purges the
// require cache the entry already bound.
import { processSlot } from "./process-slot.ts";

/** The one value two entries share: the latest session context, `null` before one starts. */
export interface SessionContextSeam {
  ctx: any;
}

export function sessionContextSeam(): SessionContextSeam {
  return processSlot<SessionContextSeam>("odd-worktree/session-context/v1", () => ({ ctx: null }));
}

/** The latest session's context, `null` before a session started or after one ended. */
export function sessionContext(): any {
  return sessionContextSeam().ctx;
}

/** What the `session_start` handler remembers, and what the shutdown clears with `null`. */
export function setSessionContext(ctx: any): void {
  sessionContextSeam().ctx = ctx;
}
