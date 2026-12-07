// The one measurement every card renders with, behind ONE process-wide slot.
//
// Pi's text measurement (`visibleWidth`, `truncateToWidth`, `wrapTextWithAnsi`) belongs to
// `@earendil-works/pi-tui`, resolved at run time and never imported at load: this package ships no
// node_modules, and a host without the package gets PLAIN TEXT cards, never a failed load. Suites
// replace the measurement with `setWorktreeToolCardMetrics`, which the core extension exports.
//
// The readers are spread over several entries — the worktree tool cards, the file card, the message
// cards, the jobs card, the CodeGraph card, the image card and the CodeGraph session — and Pi loads
// every entry with its own module instances (jiti `moduleCache: false`), so the module variables that
// held it were one measurement per ENTRY. `processSlot` makes it one per process.
//
// Nothing here reaches `lib/`: this module is loaded OUTSIDE an entry's own import graph by the test
// fixture, so a `libRequire` in here would be a SECOND lib-seam instance whose first read purges the
// require cache the entry already bound. The runtime lookup arrives as a callback instead, which is
// also why this module carries no `require` of the host package.
import { processSlot } from "./process-slot.ts";

/** The one value every card reads: the injected measurement, and the runtime lookup behind it. */
export interface CardMetricsSeam {
  /** What a suite injected; `undefined` means "no injection, ask the runtime lookup". */
  override: unknown;
  /** What the runtime lookup answered, `null` when the host package is absent or unusable. */
  auto: any;
  /** Whether the runtime lookup has run: it runs once, so a missing package is asked for once. */
  probed: boolean;
}

export function cardMetricsSeam(): CardMetricsSeam {
  return processSlot<CardMetricsSeam>("odd-worktree/card-metrics/v1", () => ({
    override: undefined,
    auto: undefined,
    probed: false,
  }));
}

/**
 * The measurement a card renders with, or `null` for plain text. An injected measurement wins and the
 * runtime lookup is not asked at all; otherwise the lookup runs once per process and its answer — a
 * missing package included — is kept.
 */
export function resolveCardMetrics(loadRuntime: () => any): any {
  const seam = cardMetricsSeam();
  if (seam.override !== undefined) return seam.override || null;
  if (!seam.probed) {
    seam.probed = true;
    seam.auto = loadRuntime();
  }
  return seam.auto || null;
}

/** Replaces the runtime lookup; `undefined` hands the answer back to it. */
export function setCardMetricsOverride(metrics: unknown): void {
  cardMetricsSeam().override = metrics;
}
