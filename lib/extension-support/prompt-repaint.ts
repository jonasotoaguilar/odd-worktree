// The one repaint `/identity` may ask for, behind ONE process-wide slot.
//
// `extensions/identity.ts` registers the command, so the call site is its own; what a repaint MEANS is
// not: only the session that is still live may ask the shell API for one, and that is the prompt
// card's lifecycle in `extensions/cards.ts` (`requestPromptCardRepaintNow`, which `/identity` shares
// with the card's own install). Pi gives each entry its own module instances, so a function in one
// entry is not reachable from another and a copy of it would be a second answer to the same question.
//
// The slot is a plain holder and nothing else: one callback, created as a no-op so a load that never
// assigned one — a host whose cards entry failed to load — costs the repaint and never the write, and
// the cards entry fills it at module load with the function that decides what a repaint is. Nothing here reads
// anything: this module is loaded OUTSIDE an entry's own import graph by the test fixture, so it must
// never call `libRequire` (a second lib-seam instance would purge the require cache the entry bound).
import { processSlot } from "./process-slot.ts";

/** The one value two entries share: what a repaint is, and no-op until the core says. */
export interface PromptRepaintSeam {
  request: () => void;
}

export function promptRepaintSeam(): PromptRepaintSeam {
  return processSlot<PromptRepaintSeam>("odd-worktree/prompt-repaint/v1", () => ({ request: () => {} }));
}

/** What the core installs once, at module load: the repaint that knows whether it may happen. */
export function setPromptRepaint(request: () => void): void {
  promptRepaintSeam().request = request;
}

/** Ask for the one repaint. Never throws, whatever the owner does. */
export function askForPromptRepaint(): void {
  try {
    promptRepaintSeam().request();
  } catch {
    // A repaint that fails is still not a failed write.
  }
}
