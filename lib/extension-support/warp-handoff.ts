// The host API the queued `/warp` dispatches through, behind ONE process-wide slot.
//
// `/warp` is the ONE entry point of the warp queue: the queue's own timer re-dispatches the command
// through `pi.sendUserMessage(..., { expandPromptTemplates: true })`, because the platform keeps
// session control on the command context and nothing else can call it. The API is captured when the
// surface registers; the timer fires long after that, from another entry's code once the warp group
// leaves this extension.
//
// Pi gives each entry its own module instances (jiti `moduleCache: false`), so the captured object
// lives on ONE process-wide slot instead of a module variable: what registered the surface and what
// dispatches the move read the same host. A host that never registered leaves `null`, and dispatch
// then refuses with the answer it already had — the move never happens, the queue is never lost.
//
// Nothing here reaches `lib/`: this module is loaded OUTSIDE an entry's own import graph by the test
// fixture, so a `libRequire` in here would be a SECOND lib-seam instance whose first read purges the
// require cache the entry already bound.
import { processSlot } from "./process-slot.ts";

/** The one value two entries share: the host API captured at registration, `null` before that. */
export interface WarpHandoffSeam {
  pi: any;
}

export function warpHandoffSeam(): WarpHandoffSeam {
  return processSlot<WarpHandoffSeam>("odd-worktree/warp-handoff/v1", () => ({ pi: null }));
}

/** What the entry that registers the `/warp` surface installs, once. */
export function setWarpHandoffHost(pi: any): void {
  warpHandoffSeam().pi = pi;
}

/** The host API to dispatch through, `null` when no surface registered one. */
export function warpHandoffHost(): any {
  return warpHandoffSeam().pi;
}
