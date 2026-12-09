// The syntax-highlighting seam the `Card file` design paints through, behind ONE process-wide slot.
//
// The design paints `write` and `edit` as an IDE pane in the active theme's own roles, and its
// highlighting is the SAME seam `/files` opens for the picker: Pi's own `highlightCode` and
// `getLanguageFromPath`, resolved from the host package. That resolution is an ASYNC import while a
// design is registered SYNCHRONOUSLY, so a holder carries whatever has resolved by the frame that
// asks; before that it is an empty object and the pane is drawn plain rather than not at all.
//
// The holder is a seam because its two ends are not in one entry for long: the design registration
// and the warm-up belong to this package's card code, the file card asks for the same facade, and Pi
// loads every entry with its own module instances (jiti `moduleCache: false`), so a module variable
// would be one holder per entry. `processSlot` makes it one per process.
//
// Nothing here reaches `lib/`: this module is loaded OUTSIDE an entry's own import graph by the test
// fixture, so a `libRequire` in here would be a SECOND lib-seam instance whose first read purges the
// require cache the entry already bound. The resolved seam arrives as a value instead.
import { processSlot } from "./process-slot.ts";

/** The one value two entries share: whatever the highlighter import has resolved so far. */
export interface DiffDesignSeam {
  /** The resolved seam — `{ highlight, languageForPath }` at most — or an empty object. */
  current: any;
}

export function diffDesignSeam(): DiffDesignSeam {
  return processSlot<DiffDesignSeam>("odd-worktree/diff-design-seam/v1", () => ({ current: {} }));
}

/** Stores the resolved seam. Anything that is not an object is stored as the empty seam. */
export function setDiffDesignSeam(seam: any): void {
  diffDesignSeam().current = seam && typeof seam === "object" ? seam : {};
}
