// The one sync the `Alert` page's switches may ask for, behind ONE process-wide slot.
//
// `extensions/usage.ts` owns the peak rows above the editor: the widget binding, the one timer and the
// sync that paints a provider's row. The switch row that shows or hides that row lives in the cards
// entry instead — `registerAlertRows`, the `Alert` page of the package's own settings panel, registered
// with the other pages the entry draws — and its `onChange` re-syncs the rows the moment the human picks
// On or Off. Pi gives each entry its own module instances, so the sync the usage entry holds is
// not reachable from the cards entry's row, and a copy of it there would be a second answer to the same
// question (and a second timer).
//
// The slot is a plain holder and nothing else: one callback, `null` until the entry registers it. A
// core whose sync is still unset — the entry has not loaded yet, or a host failed to load it — costs
// the re-sync and never the write, exactly as a row whose providers are all Off draws nothing.
//
// Nothing here reaches `lib/`: this module is loaded OUTSIDE an entry's own import graph by the test
// fixture, so a `libRequire` in here would be a SECOND lib-seam instance — and its first read purges
// the require cache the entry already bound, handing one load two copies of every lib module.
import { processSlot } from "./process-slot.ts";

/** The one value two entries share: how a switch change re-syncs the rows, `null` until filled. */
export interface UsageAlertSeam {
  sync: ((now?: number) => void) | null;
}

export function usageAlertSeam(): UsageAlertSeam {
  return processSlot<UsageAlertSeam>("odd-worktree/usage-alert/v1", () => ({ sync: null }));
}

/** What the entry installs once, at registration: the sync that owns this session's timer and rows. */
export function setUsageAlertSync(sync: ((now?: number) => void) | null): void {
  usageAlertSeam().sync = sync;
}

/** Re-sync the peak rows, the call the switch's own `onChange` made inline. */
export function syncUsageAlert(now?: number): void {
  const sync = usageAlertSeam().sync;
  if (sync === null) return;
  sync(now);
}
