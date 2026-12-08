// The CODEGRAPH group as its own extension: everything `Codegraph+` wires into a session — the MCP
// entry taken out of the global configuration, create-or-sync at session start, the compaction sync,
// the native tools and the one stdio proxy behind them, the edit/write sync and the shutdown that
// clears it — beside the two surfaces that are NOT the switch's: the `## Code exploration` prompt
// section with the `bash` description it brings, and the CodeGraph tool card.
//
// Pi loads each entry as an INDEPENDENT module instance, in `readdirSync` order, so no two
// entries share in-memory module state and none may rely on having loaded first. That is why every
// top-level name here is unique across the entries, `codegraphRequire` and `codegraphLib` included:
// the test loader composes the entries into ONE module, where two `require`s or two helpers would
// collide.
//
// The body of the wiring is `lib/codegraph/`'s, and it stays there: `registerCodegraph` is the one
// place that knows a session start from a compaction, and this entry only decides whether it runs
// and where its two observations sit. The CARD is the exception the module switch does not touch —
// it paints a call, it does not run CodeGraph — so it registers outside the switch, on the shell
// API's own `Card tool` line.
//
// The two shared events keep the CORE's position, exactly like the skills, usage and tasks pieces.
// Pi loads entries in `readdirSync` order with separate module instances, so a `tool_call` or a
// `tool_result` handler of this file's own could not promise the place the monolith ran it: the
// handlers arrive as pieces on `odd-worktree/codegraph/<event>` and the core keeps ONE observation
// per event. `session_start`, `session_shutdown` and `session_compact` are nobody else's, so the
// entry owns them through the host the lib is handed.
import { createRequire } from "node:module";
import { resolveCardMetrics } from "../lib/extension-support/card-metrics.ts";
import { oddChildSession, toolCwd } from "../lib/extension-support/context.ts";
import { libRequire } from "../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../lib/extension-support/process-slot.ts";
import { sessionContext } from "../lib/extension-support/session-context.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). Pi's discovery
// is a directory listing, not a sorted walk, so this entry may be the first one loaded and the core's
// own import has not run yet: without this the gate would answer "absent" and the group would
// silently not register. It publishes the object and does nothing else — the shell surfaces are still
// armed by the core's own factory.
import "../lib/shell-api/api.ts";

const codegraphRequire = createRequire(import.meta.url);

// The three PI-TUI measurements a card renders with, as this entry hands them to the shared seam, and
// the host shape the CodeGraph session is wired through.
interface CodegraphCardMetrics {
	visibleWidth: (text: string) => number;
	truncateToWidth: (text: string, width: number, ellipsis?: string) => string;
	wrapTextWithAnsi: (text: string, width: number) => string[];
}

interface CodegraphHost {
	on: (event: string, handler: (payload: unknown, ctx: unknown) => unknown) => unknown;
}

// The prompt event the `## Code exploration` section mutates, and the context whose checkout its two
// reads resolve against.
interface CodegraphPromptEvent {
	// Dereferenced unguarded: the block reads the session's declared tools off the prompt event.
	systemPromptOptions: { selectedTools?: unknown };
}

interface CodegraphContext {
	cwd?: unknown;
}

// One lib module of the group's, or nothing: a module this load cannot read costs the surface that
// asked for it and never the rest.
function codegraphLib(name: string): any {
  try {
    return libRequire(name);
  } catch {
    return null;
  }
}

// The measurement the CodeGraph card renders with: the one seam every card reads
// (`lib/extension-support/card-metrics.ts`), with this entry's own runtime lookup behind it. The
// lookup is duplicated here rather than shared, because a module of one entry cannot reach another
// entry's scope: `@earendil-works/pi-tui` ships no node_modules, so it is resolved at run time and a
// host without it draws the card's rows as plain text instead of failing the load.
function loadRuntimeCodegraphCardMetrics(): CodegraphCardMetrics | null {
  try {
    const tui = codegraphRequire("@earendil-works/pi-tui");
    if (!tui) return null;
    const { visibleWidth, truncateToWidth, wrapTextWithAnsi } = tui;
    if (
      typeof visibleWidth !== "function"
      || typeof truncateToWidth !== "function"
      || typeof wrapTextWithAnsi !== "function"
    ) return null;
    return {
      visibleWidth: (text: string) => visibleWidth(text),
      truncateToWidth: (text: string, width: number, ellipsis?: string) => truncateToWidth(text, width, ellipsis),
      wrapTextWithAnsi: (text: string, width: number) => wrapTextWithAnsi(text, width),
    };
  } catch {
    return null;
  }
}

function codegraphCardMetrics() {
  return resolveCardMetrics(loadRuntimeCodegraphCardMetrics);
}

// The role's `## Code exploration` text, on the append-only prompt channel, and beside it the `bash`
// line and rule: the declared tools are the session's own, asked through the same `sessionTools` the
// section reads, so the two never disagree about what this session holds. A piece MUTATES the event,
// which is what the channel is for; the section only advises, so a failure costs the text and never
// the run.
function appendCodegraphPrompt(event: CodegraphPromptEvent, ctx: CodegraphContext) {
  try {
    libRequire("codegraph-rules.js").appendCodegraphSection(event, { cwd: ctx.cwd, indexed: (dir: string) => libRequire("codegraph-index.js").isIndexed(dir), exists: (candidate: string) => libRequire("codegraph-index.js").pathExists(candidate) });
    libRequire("bash-description.js").applyBashPrompt(event, libRequire("codegraph-rules.js").sessionTools(event.systemPromptOptions.selectedTools, process.env.GENTLE_PI_AGENTS_REQUESTED_TOOLS, oddChildSession()));
  } catch {
    // The prompt block is best effort.
  }
}

// The moment `Codegraph+` is switched on the `Tools` page: On takes this package's MCP entry back out
// and gives the CodeGraph agents their native names, so the next `/reload` already holds them; Off
// only takes the agents out. Any other switch is not this group's, and the lib's own gate says so.
function switchCodegraphModule(key: string, on: unknown) {
  try {
    return codegraphLib("codegraph-session.js").onCodegraphSwitch(key, on);
  } catch {
    // The switch is already saved; the next load's session-start check corrects the files.
    return undefined;
  }
}

// The events this package shares, and the only ones whose position the core owns. The lib registers
// on the host it is handed, so the host handed over here turns those two into pieces and forwards
// everything else — its own `session_start`, the shutdown, the compaction, `registerTool` for the
// native tools — to Pi untouched.
const CODEGRAPH_SHARED_EVENTS = new Set(["tool_call", "tool_result"]);

function codegraphSessionHost(pi: CodegraphHost) {
  const host = Object.create(pi);
  host.on = (event: string, handler: (payload: unknown, ctx: unknown) => unknown) => {
    if (CODEGRAPH_SHARED_EVENTS.has(event) === false) {
      pi.on(event, handler);
      return host;
    }
    registerPiece(`odd-worktree/codegraph/${event}`, {
      id: `codegraph-${event}`,
      priority: 10,
      // The lib's handler is Pi's own shape: a `tool_call` answers a bounded wait or nothing, and a
      // `tool_result` only feeds the edit sync. Both are handed back as they answer, so the core's
      // observation ends its chain on the same answers Pi would have seen.
      run: (payload: unknown, ctx: unknown) => handler(payload, ctx),
    });
    return host;
  };
  return host;
}

// The group's registration: the load's one lib read, the two surfaces the switch does not gate, and
// the wiring itself. The `libRequire` is HERE, at registration, and not left to an event: it drops
// this load's lib subtree from the require cache on its FIRST call (one load, one fresh read), and a
// first call made from an event purges mid-session — handing the next reader a fresh module and
// forgetting every seam a suite had patched onto the old one. The ids are stable, so a `/reload`
// replaces its own pieces instead of doubling them.
function registerCodegraphEntry(pi: CodegraphHost) {
  const session = codegraphLib("codegraph-session.js");
  const card = codegraphLib("codegraph-card.js");
  // `Codegraph+` is read ONCE, here, like every entry reads its own switch: a change made on the
  // `Tools` page lands on the next load.
  let modules;
  try {
    modules = libRequire("modules.js").readModules(issuesSidebarShellApi());
  } catch {
    modules = { codegraph: false };
  }
  const on = modules.codegraph === true;
  // The page's own wiring: the rows belong to the core's `Tools` page, so what a flip DOES arrives
  // here as a piece and is asked at the row's own moment.
  registerPiece("odd-worktree/modules/switch", {
    id: "codegraph-module-switch",
    priority: 10,
    run: (key: string, to: unknown) => switchCodegraphModule(key, to),
  });
  // `Codegraph+` off leaves the prompt text out; the core does not ask the channel either, so a piece
  // a previous load left behind can never speak.
  if (on) {
    registerPiece("odd-worktree/prompt/codegraph", {
      id: "codegraph-prompt",
      priority: 10,
      run: (event: CodegraphPromptEvent, ctx: CodegraphContext) => appendCodegraphPrompt(event, ctx),
    });
  }
  // The session wiring, with the module Off TOO: then it registers nothing of its own and only keeps
  // the agents' `tools.json` free of the CodeGraph server.
  try {
    if (session && typeof session.registerCodegraph === "function" && pi && typeof pi.on === "function") {
      session.registerCodegraph(codegraphSessionHost(pi), { enabled: on, metrics: codegraphCardMetrics });
    }
  } catch {
    // CodeGraph is best effort.
  }
  // The card is a DESIGN of the `Card tool` line, read on every paint, so it is outside the switch:
  // `Codegraph+` Off leaves the card alone, and a host without the renderer hook registers nothing.
  try {
    if (card && typeof card.registerCodegraphCard === "function") {
      card.registerCodegraphCard(pi, {
        metrics: codegraphCardMetrics,
        cwd: () => toolCwd(sessionContext()),
      });
    }
  } catch {
    // The card is cosmetic.
  }
}

export default function (pi: CodegraphHost) {
  // Nothing of this package registers without a compatible published object; a slot another plugin
  // filled with an incompatible object first ("first wins") is not one this package may load on, so
  // nothing registers and the shell API records the notice.
  if (issuesSidebarShellApi() === null) return;
  registerCodegraphEntry(pi);
}
