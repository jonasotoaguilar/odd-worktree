// The shell API gate every entry shares: the published slot, its one reader and the one
// ready-announcement subscription.
//
// Nothing here is cross-extension state on purpose. The slot itself is process-wide
// (`Symbol.for`), so every entry reads the SAME published object; the retry list and its
// subscribed flag belong to the load that registered them, which is why two entries never
// mistake each other's subscription for their own.

// S3 (issues-sidebar): the rail section beside the `/issues` reader. The shell API's
// RUNTIME is this package's own code (`lib/shell-api/`), and the API OBJECT is read from its
// published slot, exactly as a third-party plugin reads it; the section reads ONE in-process
// snapshot per frame and refreshes on its frame TTL and on the session's own activity behind
// the floor below — never at `session_start`, and never while it is hidden (T13).
export const ISSUES_SIDEBAR_SHELL_SLOT: symbol = Symbol.for("odd-worktree/shell-api/v1");
export const ISSUES_SIDEBAR_READY_EVENT = "odd-worktree:shell-ready";

// S2 (issues-sidebar): the published shell API object, read from its Symbol slot
// after its own gate. Absent or malformed is `null` — never an import, never a
// dependency.
export function issuesSidebarShellApi(): any {
  try {
    const api = (globalThis as any)[ISSUES_SIDEBAR_SHELL_SLOT];
    if (!api || api.schema !== "odd-worktree/shell-api" || api.version !== 1) return null;
    if (typeof api.registerRows !== "function") return null;
    if (typeof api.registerSection !== "function") return null;
    if (typeof api.createStore !== "function") return null;
    return api;
  } catch {
    return null;
  }
}

// The shell API announces its publication on ONE event, and this package answers it
// with ONE subscription — a second `events.on` for the same announcement would be
// a second surface listening to one fact. Every surface the shell API contributes
// (the issues rail and the bash design) registers its retry here, and the one
// announcement runs them all.
const shellApiReadyRetries: Array<() => unknown> = [];
let shellApiReadySubscribed = false;

export function subscribeShellReady(pi: any, retry: any): boolean {
  try {
    if (typeof retry !== "function") return false;
    const events = pi && pi.events ? pi.events : null;
    if (!events || typeof events.on !== "function") return false;
    shellApiReadyRetries.push(retry);
    if (shellApiReadySubscribed) return true;
    shellApiReadySubscribed = true;
    try {
      events.on(ISSUES_SIDEBAR_READY_EVENT, () => {
        for (const run of shellApiReadyRetries.slice()) {
          try {
            run();
          } catch {
            // One surface's retry never breaks another's.
          }
        }
      });
    } catch {
      shellApiReadySubscribed = false;
      shellApiReadyRetries.pop();
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
