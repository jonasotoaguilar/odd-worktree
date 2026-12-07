// The two `/files` test seams, behind ONE process-wide slot, plus the stateless helpers the picker
// shares with the rest of the package.
//
// `setFilesTuiLoader` / `setFilesAgentLoader` replace the module the picker loads its TUI helpers
// and Pi's highlighter from; 15 test call sites set them, through the monolith's own exports. They
// are the one piece of `/files` two entries touch — the monolith exports the setters, the
// `extensions/files.ts` entry reads them — and Pi gives each entry its own module instances, so a
// module variable would be two variables. `processSlot` makes it one object on `globalThis`.
//
// Everything else here is stateless: the two overlay plumbing helpers, the session's registered
// worktree roots (the ODD rail and `/odd` read the same set), and Pi's highlighter seam.
//
// Nothing here reaches `lib/`: this module is loaded OUTSIDE an entry's own import graph in the test
// fixture, so a `libRequire` in here would be a SECOND lib-seam instance — and its first read purges
// the require cache the entry already bound, handing one load two copies of every lib module. What
// the helpers need from `lib/` is handed in by the caller instead.
import { processSlot } from "./process-slot.ts";

// S12: Pi's OWN highlighter and language mapper, resolved LAZILY at open time and never imported at
// module load — this package ships no node_modules, so a static import would break every load (the
// tests stub only the two existing import lines). An absent package leaves the preview plain.
//
// The specifier is a constant rather than a literal for one reason only: this module is checked
// under the strict config, and a literal `import("@earendil-works/pi-tui")` of a package this
// repository does not install (a peer dependency, with no type declarations) is a compile error. The
// module resolved at runtime is the same one either way.
const TUI_PACKAGE = "@earendil-works/pi-tui";
const AGENT_PACKAGE = "@earendil-works/pi-coding-agent";

/** The two loaders one process shares: what the picker asks for, and what a test may replace. */
export interface FilesSeams {
  tui: () => Promise<any>;
  agent: () => Promise<any>;
}

const filesSeams = (): FilesSeams =>
  processSlot<FilesSeams>("odd-worktree/files-seams/v1", () => ({
    tui: () => import(TUI_PACKAGE),
    agent: () => import(AGENT_PACKAGE),
  }));

export function setFilesTuiLoader(loader: () => Promise<any>): void {
  filesSeams().tui = loader;
}

export function setFilesAgentLoader(loader: () => Promise<any>): void {
  filesSeams().agent = loader;
}

/** The TUI helpers, or nothing when the host package is not there: the views paint less, never fail. */
export async function filesTuiHelpers(): Promise<any> {
  try {
    return (await filesSeams().tui()) || {};
  } catch {
    return {};
  }
}

/** Pi's package as it loads, throws included: the caller reports its own failure. */
export async function filesAgentModule(): Promise<any> {
  return await filesSeams().agent();
}

export function filesTerminalRows(hostTui: any): number {
  try {
    const rows = hostTui && hostTui.terminal ? hostTui.terminal.rows : undefined;
    if (Number.isFinite(rows) && rows > 0) return rows;
  } catch {
    // A hostile host object never breaks the panel.
  }
  return 24;
}

export function filesRepaint(hostTui: any): void {
  try {
    if (hostTui && typeof hostTui.requestRender === 'function') hostTui.requestRender();
  } catch {
    // A repaint failure never breaks the panel.
  }
}

// The overlay settles ONCE, and a host that already closed it never turns that
// into a throw on the way out.
export function filesSettle(done: any, value: any): void {
  try {
    if (typeof done === 'function') done(value);
  } catch {
    // A settled overlay is not a failed command.
  }
}

/**
 * S27: every close path of the picker overlay forces ONE full repaint after the
 * overlay settled — the reference's `withOverlayRepaint`
 * (`lib/overlay-repaint.ts:17-26`), which its `/changes` panel wraps around
 * `done` on every close it has (`extensions/gentle-shell.ts:1800`, and
 * `:1804`/`:1808` — `onOpen` closes the overlay, `onClose` closes it too).
 *
 * The order matters and this package now keeps it: the overlay settles and this
 * repaint lands while the terminal is STILL the session's, and only afterwards
 * does `mountFilesPicker` start the editor (which stops the terminal for the
 * duration, `lib/external-editor.ts:19,27-28`). Pi restores the editor behind a
 * closed overlay with an incremental diff render, and a fullscreen overlay's
 * stale cell state survives that pass — the prompt keeps working while the screen
 * stops updating, reported as a frozen session after `ctrl+e`.
 * `requestRender(true)` resets the written-frame state so the next paint rewrites
 * EVERY cell. `done` runs first, so the overlay is torn down before the forced
 * paint is scheduled, and a dead terminal never breaks the close path.
 */
export function filesCloseOverlay(hostTui: any, done: any) {
  return (value: any) => {
    filesSettle(done, value);
    try {
      if (hostTui && typeof hostTui.requestRender === 'function') hostTui.requestRender(true);
    } catch {
      // Best-effort repaint: never break the overlay's close path.
    }
  };
}

/**
 * S35: the worktrees THIS SESSION registered through the host's
 * `worktree_register` tool (`session_worktree_register`, reached here through
 * lib/session-worktree-register.js). The tool's durable store is the session
 * itself: one `custom` entry per registration under the shared
 * `gentle-pi.session-worktree/v1` type, carrying `{ sessionId, root, evidence }`.
 * Only the current session's records count — the same current-session check the
 * registry on the host side makes — so a forked or resumed session reads its own
 * rows. An unreadable session manager, a missing session id and a malformed entry
 * all read as "nothing registered", never as a throw.
 *
 * `customType` is the shared entry type `worktree_register` writes, read by the CALLER through its
 * own lib seam: see the header for why this module cannot require it itself.
 */
export function filesSessionWorktreeRoots(ctx: any, customType: string): string[] {
  const sm = ctx && ctx.sessionManager ? ctx.sessionManager : null;
  if (!sm) return [];
  const safe = (fn: () => any) => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };
  const sessionId = typeof sm.getSessionId === 'function' ? safe(() => sm.getSessionId()) : undefined;
  if (typeof sessionId !== 'string' || sessionId.length === 0) return [];
  // S5 (odd-rail-session-scope): the ACTIVE branch, not the append-only list. A
  // registration that lives only on an abandoned branch is alternative history, and
  // a worktree nobody registered on this path must not keep its documents in scope.
  // A manager without the branch accessor keeps the append-only answer.
  const entries = typeof sm.getBranch === 'function'
    ? (safe(() => sm.getBranch()) ?? (typeof sm.getEntries === 'function' ? safe(() => sm.getEntries()) : undefined))
    : (typeof sm.getEntries === 'function' ? safe(() => sm.getEntries()) : undefined);
  if (!Array.isArray(entries)) return [];
  const roots: string[] = [];
  for (const entry of entries) {
    if (!entry || entry.type !== 'custom' || entry.customType !== customType) continue;
    const data = entry.data;
    if (!data || typeof data !== 'object') continue;
    if (data.sessionId !== sessionId) continue;
    if (typeof data.root !== 'string' || data.root.length === 0) continue;
    roots.push(data.root);
  }
  return roots;
}

/**
 * S12: Pi's highlighter and language mapper, resolved once per open. The
 * `highlight` seam hands back `undefined` for anything that is not real syntax
 * colour: Pi paints a language whose grammar it has not loaded with the same
 * uniform code tone it uses for no language at all, and the two passes are how
 * that is told apart. Every throw degrades to plain text, never to a partial
 * paint.
 */
export async function filesAgentSeam(): Promise<any> {
  let agent;
  try {
    agent = await filesAgentModule();
  } catch {
    return {};
  }
  if (agent === null || typeof agent !== 'object') return {};
  const highlight = typeof agent.highlightCode === 'function'
    ? (code: any, language: any) => {
      try {
        const painted = agent.highlightCode(code, language);
        if (!Array.isArray(painted)) return undefined;
        const plain = agent.highlightCode(code);
        if (Array.isArray(plain) && plain.length === painted.length && plain.every((line, index) => line === painted[index])) {
          return undefined;
        }
        return painted;
      } catch {
        return undefined;
      }
    }
    : undefined;
  const languageForPath = typeof agent.getLanguageFromPath === 'function'
    ? (filePath: any) => {
      try {
        const language = agent.getLanguageFromPath(filePath);
        return typeof language === 'string' && language.length > 0 ? language : undefined;
      } catch {
        return undefined;
      }
    }
    : undefined;
  return { highlight, languageForPath };
}
