// odd-worktree-tools.ts — the odd-worktree Pi extension's core: the SHARED POSITIONS the groups left
// it. It registers no command, panel, rail or tool of its own any more — every one of those belongs to
// a group — and what stays is the ONE handler per host event the groups share, the shell API's own
// factory and slot check, and the card substrate nothing else answers for.
//
// One package, several entries: every group that could stand alone is a flat file beside this one
// (`extensions/<group>.ts`), and what a group needs from another crosses on a process slot — its pieces
// on a channel, or a state slot in `lib/extension-support/` — never on a module variable, because Pi
// gives each entry its own module instances.
//
// One place per group: `extensions/cards.ts` registers the three designs, the `Cards`/`Tools`/`Alert`
// pages and the user prompt card; `extensions/codegraph.ts` the CodeGraph wiring and its card;
// `extensions/comments.ts` and `extensions/identity.ts` their prompt blocks; `extensions/files.ts` the
// picker; `extensions/image.ts` and `extensions/video.ts` the image and video surfaces;
// `extensions/issues.ts` `/issues`, `/prs`, the GITHUB rail and the `gh` gate; `extensions/odd.ts`
// `/odd`, the ODD rail and the session's ODD attribution; `extensions/settings.ts` the package's own
// customize panel; `extensions/skills.ts` the skill rules and their reminders; `extensions/tasks.ts` the
// tasks board; `extensions/usage.ts` the usage rows; `extensions/warp.ts` `/warp` with its card and its
// queue; and `extensions/worktree.ts` the two agent worktree tools with their guards.
//
// What this file still draws is the card substrate: the bash heading's design is the shell API's
// `Card tool` line, and the file, jobs and image cards plus the two advisory message cards render
// through it (lib/files/file-card-resolver.ts, lib/bash/bash-design.ts). No preference of this package
// is registered for any of them; the design and the pages are `extensions/cards.ts`'s.
//
// `/warp` is the only way to move the session and the warp panel's ctrl+d the only way to remove a
// checkout, so no agent surface can do either (S3, S4).
//
// Worktree creation and removal use git; no other workspace manager takes part.
//

// S2/S4 (native-shell API T5): the shell API is THIS PACKAGE'S OWN CODE (`lib/shell-api/`), not a
// second plugin. Importing it publishes the frozen API object at
// `Symbol.for("odd-worktree/shell-api/v1")` at MODULE LOAD — before any `session_start`,
// and with no external plugin required — which is why the slot is already published when
// the factory below runs. The test loader stubs this one import (`tests/fixtures/load-extension.ts`).
import shellApiExtension from "../lib/shell-api/extension.ts";
// The seam and the helpers every entry needs: they live OUTSIDE `extensions/`, because a stray
// `.ts` in that directory would load as an extension of its own, and none of them carries
// cross-extension state.
import { libModule, libRequire } from "../lib/extension-support/lib-seam.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
import { resolveCardMetrics, setCardMetricsOverride } from "../lib/extension-support/card-metrics.ts";
import { diffDesignSeam } from "../lib/extension-support/diff-design-seam.ts";
import { setFilesAgentLoader, setFilesTuiLoader } from "../lib/extension-support/files-seams.ts";
import { piecesOf } from "../lib/extension-support/process-slot.ts";
import { skillTriggerSessionSlot } from "../lib/extension-support/skill-trigger-session.ts";
import { advanceStartupEpoch, startStartupTasks } from "../lib/extension-support/startup-tasks.ts";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Package-side helpers live in lib/. Tests point GENTLE_WORKTREE_LIB_DIR
// at the real lib dir before importing the copied module; production
// resolves relative to `lib/extension-support/lib-seam.ts`, which derives `lib/`
// from its own URL and holds the rest of the contract: one load reads lib/ from
// disk once, fresh, and the `GENTLE_WORKTREE_LIB_DIR` override wins as given.

// One piece of a shared host event, as the runners below ask for it, and the host shape this file
// needs: the observations it registers and the renderer hook a card uses. What comes back from `lib/`
// stays `any` here, like every lib module.
type OddPieceRun = (payload: any, ctx: any) => any;

interface OddCoreHost {
	// Required: the shell API factory this file calls first takes the host's own `on`, and Pi always
	// offers it. The registration below still guards it defensively.
	on: (event: string, handler: (event: any, ctx: any) => unknown) => unknown;
}

// The three PI-TUI measurements the cards render with.
interface OddCardMetrics {
	visibleWidth: (text: string) => number;
	truncateToWidth: (text: string, width: number, ellipsis?: string) => string;
	wrapTextWithAnsi: (text: string, width: number) => string[];
}

// The measurement the four cards this file still registers render with (`file-card-resolver`,
// `jobs-card-resolver`, the image card and the message cards), and the seam a suite injects. The two
// worktree tool cards left with their tools (`extensions/worktree.ts`), which reads the SAME slot
// through its own resolver: `lib/extension-support/card-metrics.ts` is process-wide, so one
// injection reaches every card of the package.
/** The measurement seam tests inject; `undefined` restores the runtime lookup. */
function setWorktreeToolCardMetrics(metrics?: unknown): void {
  setCardMetricsOverride(metrics);
}

function loadRuntimeToolCardMetrics(): OddCardMetrics | null {
  try {
    const tui = require("@earendil-works/pi-tui");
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

// The measurement every card renders with, read through the same process-wide slot they read:
// the injected one if a suite set one, otherwise the runtime lookup, which runs once per process.
function resolveWorktreeToolCardMetrics() {
  return resolveCardMetrics(loadRuntimeToolCardMetrics);
}

// WHERE the SKILLS group's observations sit is this file's, and that is the contract: the skill-read
// refusal comes after the two worktree guards, and the `input` observation after every input guard this
// package registers. Pi loads entries in `readdirSync` order with separate module instances, so no
// entry can promise a position; the position stays here, one observation per event, and the handlers
// arrive as pieces on a process-wide channel (`lib/extension-support/process-slot.ts`).
//
// The chain answers what a row of Pi handlers answers: the pieces run in priority order and the FIRST
// answer ends it — a refused `bash` call is not then observed, which is what the trigger refusal
// relies on — while a piece that answers nothing lets the next one run.
function runSkillPieces(event: string, payload: any, ctx?: any) {
  for (const piece of piecesOf<OddPieceRun>(`odd-worktree/skills/${event}`)) {
    const answer = piece.run(payload, ctx);
    if (answer !== undefined) return answer;
  }
  return undefined;
}

// WHERE each prompt block sits is this file's, exactly like the skills observations above. Pi loads
// entries in `readdirSync` order with separate module instances, so no entry can promise a position;
// the position stays here, the ODD worktrees block is appended here, and every other block arrives as
// a piece on its own channel (`lib/extension-support/process-slot.ts`) — CodeGraph, then the comments,
// then the user's name.
//
// A piece MUTATES the event, which is the whole contract of the append-only channel, so nothing here
// asks for an answer: every piece runs, in priority order, and each one decides for itself whether
// the text it owns belongs in this session's prompt.
function runPromptPieces(name: string, event: any, ctx: any): void {
  for (const piece of piecesOf<OddPieceRun>(`odd-worktree/prompt/${name}`)) piece.run(event, ctx);
}

// WHERE each of the usage group's three moments sits is this file's, exactly like the skills
// observations and the prompt blocks above. Pi loads entries in `readdirSync` order with separate
// module instances, so a handler of the group's own could not promise it: the sources and the widget
// binding ride the ONE `session_start` handler, the teardown the ONE `session_shutdown` handler BEFORE
// it clears the skills machine of the session, and the re-sync the small `turn_end` observation that
// sits ahead of the warp boundary's.
//
// Every piece runs and none of them ends the chain: a piece mutates the entry's own timer and the
// host's widget zone, so nothing here asks for an answer.
function runUsagePieces(name: string, event: any, ctx: any): void {
  for (const piece of piecesOf<OddPieceRun>(`odd-worktree/usage/${name}`)) piece.run(event, ctx);
}

function runWorktreePieces(name: string, event: any, ctx: any) {
  for (const piece of piecesOf<OddPieceRun>(`odd-worktree/worktree/${name}`)) {
    const answer = piece.run(event, ctx);
    if (answer !== undefined) return answer;
  }
  return undefined;
}

// WHERE the TASKS group's two moments sit is this file's too, and for the same reason: the captures
// must observe a finished `bash` call after the rail's forced refresh, and the claim guard must judge
// an input BEFORE the skills reminder. The positions stay here; the handlers arrive as pieces on
// `odd-worktree/tasks/<event>` (`lib/extension-support/process-slot.ts`).
//
// The chain answers what a row of Pi handlers answers: the pieces run in priority order and the FIRST
// answer ends it — the claim guard answers `{ action: "handled" }` for text the board may no longer
// deliver, which is what stops the turn — while a piece that answers nothing lets the next one run,
// so both captures always run.
function runTasksPieces(name: string, event: any, ctx: any) {
  for (const piece of piecesOf<OddPieceRun>(`odd-worktree/tasks/${name}`)) {
    const answer = piece.run(event, ctx);
    if (answer !== undefined) return answer;
  }
  return undefined;
}

// WHERE the CodeGraph wiring's two observations sit is this file's, and for the same reason as the
// three groups above: the index work a search may JOIN runs before the call, and the edit/write sync
// observes the result after every other `tool_result` this package registers. The positions stay
// here; the handlers arrive as pieces on `odd-worktree/codegraph/<event>`
// (`lib/extension-support/process-slot.ts`).
//
// The chain answers what a row of Pi handlers answers, because the lib handed this file the very
// handlers it used to register: the pieces run in priority order and the FIRST answer ends it — so a
// `tool_call` that answers a bounded wait is awaited by the host exactly as before, and a
// `tool_result` that answers nothing lets the next piece run.
function runCodegraphPieces(name: string, event: any, ctx: any) {
  for (const piece of piecesOf<OddPieceRun>(`odd-worktree/codegraph/${name}`)) {
    const answer = piece.run(event, ctx);
    if (answer !== undefined) return answer;
  }
  return undefined;
}

// WHERE the warp group's two shared moments sit is this file's too, and for the same reason as the
// four runners above: the turn boundary must land after the issues rail's own re-sync in the SAME
// `turn_end` call — the abort it may fire has to happen inside that synchronous stretch — and the queue's
// teardown has to run in the ONE `session_shutdown` boundary that ends the session's state. The
// positions stay here; the handlers arrive as pieces on `odd-worktree/warp/<event>`
// (`lib/extension-support/process-slot.ts`).
//
// Every piece runs and none of them ends the chain: a boundary mutates the session's queue and the
// host's own run, so nothing here asks for an answer. The pieces are awaited, because the host awaits
// this handler and the boundary's own awaits must be in that same stretch.
async function runWarpPieces(name: string, event: any, ctx: any): Promise<void> {
  for (const piece of piecesOf<OddPieceRun>(`odd-worktree/warp/${name}`)) await piece.run(event, ctx);
}

// WHERE the ODD group's two shared moments sit is this file's too, and for the same reason: the session
// boundary also rebinds the GITHUB section and cuts the previous checkout's cache, and the teardown has
// to run in the ONE `session_shutdown` boundary that ends the session's state. The positions stay here;
// the boundary and the teardown arrive as pieces on `odd-worktree/odd/<event>`
// (`lib/extension-support/process-slot.ts`).
//
// Every piece runs and none of them ends the chain: a boundary restores or tears down state, so nothing
// here asks for an answer.
function runOddPieces(name: string, event: any, ctx: any): void {
  for (const piece of piecesOf<OddPieceRun>(`odd-worktree/odd/${name}`)) piece.run(event, ctx);
}

// WHERE the ISSUES group's five moments sit is this file's too, and for the same reason as the five
// runners above: its session boundary remembers the context every entry's read belongs to and rebinds
// the GITHUB section, its teardown releases the rail and the session context, its `turn_end` and
// prompt refreshes keep the rail current, and its forced refresh after a `bash` write has to land
// BEFORE the tasks captures read the same result. Pi loads entries in `readdirSync` order with separate
// module instances, so a handler of that entry's own could not promise any of those places. The
// positions stay here; the handlers arrive as pieces on `odd-worktree/issues/<event>`
// (`lib/extension-support/process-slot.ts`).
//
// Every piece runs and none of them ends the chain: a boundary records or tears down state, so nothing
// here asks for an answer.
function runIssuesPieces(name: string, event: any, ctx: any): void {
  for (const piece of piecesOf<OddPieceRun>(`odd-worktree/issues/${name}`)) piece.run(event, ctx);
}

// ---------------------------------------------------------------------------
// The two files loaders this file re-exports — the picker's TUI helpers and the agent's facade — come
// from `lib/extension-support/files-seams.ts`. The picker is a separate module instance, so a module
// variable here would not be the one it sets: the seams live on one process slot, and both sides read
// that ONE object.
// ---------------------------------------------------------------------------

// T2 (S1/S2): the `Card file` design paints `write` and `edit` as an IDE pane in the
// active theme's own roles. Its syntax highlighting is the SAME seam `/files` opens
// (`filesAgentSeam`, Pi's own `highlightCode` and `getLanguageFromPath`), resolved
// behind a stable facade because the seam is an async import while a design is
// registered synchronously: the facade hands whatever has resolved by the frame that
// asks, and answers `undefined` before it does, so the pane is drawn plain rather
// than not at all. Nothing here imports the host theme or names a colour.
//
// The holder is the process-wide one in `lib/extension-support/diff-design-seam.ts`: the `Card file`
// design's registration and its warm-up are `extensions/cards.ts`'s now, and that entry asks for the
// same facade through its own copy of this reader, so the resolution is warmed once for both.
function diffDesignSeamFacade() {
  const read = (name: string) => {
    const seam = diffDesignSeam().current;
    const member = seam && typeof seam === "object" ? seam[name] : undefined;
    return typeof member === "function" ? member : undefined;
  };
  return {
    highlight: (code: string, language: string) => {
      const highlight = read("highlight");
      if (highlight === undefined) return undefined;
      try {
        return highlight(code, language);
      } catch {
        return undefined;
      }
    },
    languageForPath: (path: string) => {
      const languageForPath = read("languageForPath");
      if (languageForPath === undefined) return undefined;
      try {
        return languageForPath(path);
      } catch {
        return undefined;
      }
    },
  };
}

// modular-tools: the module switches. `Codegraph+`, `Worktrees+`, `Skills+` and `Comments+` live on
// the shell API's own `Tools` page as plain Off/On rows (`lib/shared/modules.ts`), persisted in this
// package's store. They are read ONCE per registration episode, below: a change lands on
// the next load, and the row says so through the session's own notifier. All four are OFF
// until someone turns them on, and `Codegraph+` needs the CLI before it can be. The PAGE, with
// every other shell API page and design this package contributes, is `extensions/cards.ts`'s.
let oddModules = { codegraph: false, worktrees: false, skills: false, comments: false };

// ---------------------------------------------------------------------------
// S18 (T14, L13; native-shell API T5): the shell API is this package's OWN code.
// `lib/shell-api/` holds it as ordinary modules, never a nested package, and importing it —
// the static import at the top of this file — publishes the compatible API object at the
// process-global slot BEFORE any `session_start`, so the rail, the bash design, the `Cards`
// rows and the card designs all exist with no external plugin installed. There is no gate to
// wait on, no ready-event hold and no install hint: the API is not something a host could be
// missing any more.
//
// What SURVIVES is the slot check, because the slot is process-global and another
// plugin may have published an INCOMPATIBLE object first ("first wins"). A slot holding such
// an object leaves every surface of this package silently UNREGISTERED: no command, no tool,
// no message or entry renderer, no card, no rail, no prompt append — the shell API records
// the foreign object as a notice instead. Nothing retries it either: the slot is read once
// per factory call and the observer that used to wait for a later publication is gone.
//
// A rail that lost its section rebinds on the host's ready announcement from its OWN entry
// (`extensions/issues.ts` and `extensions/odd.ts` subscribe to it), so nothing here waits for a later
// publication, and nothing may register twice, whichever moment arrives first.
let oddSurfaceRegistered = false;

// ONE registration per factory call. The flag is set FIRST, so a path that fails
// half way can never re-register the parts that did land.
function registerOddWorktreeSurface(pi: OddCoreHost): boolean {
  if (oddSurfaceRegistered) return false;
  // The slot is the precondition: an absent or incompatible published object is
  // not a shell API this package may load on.
  if (issuesSidebarShellApi() === null) return false;
  oddSurfaceRegistered = true;
  try {
    registerOddWorktreeSurfaceEntries(pi);
  } catch {
    // A host that refuses a registration keeps the rest of the surface.
  }
  return true;
}

export default function (pi: OddCoreHost) {
  // A factory call is one registration episode. Pi builds a fresh registry for a
  // `/reload` and expects the same surfaces again, which is why the episode starts
  // HERE, so nothing can register the surface twice.
  oddSurfaceRegistered = false;
  // The deferred startup work is an episode too: what a previous load left in flight is not this
  // one's to wait for (the tasks are on a process-wide slot), and the epoch it belonged to stays
  // where it is, because it only ever moves forward.
  startStartupTasks();
  // S2/S3 (native-shell API T5): this package's own shell API factory FIRST. It republishes the
  // slot object and announces it on `pi.events`, and on `session_start` it arms the rows, the
  // rail and the card designs, so those surfaces exist before any part of this package looks for
  // the object. A shell API that throws on the way out is never fatal: every other surface of
  // this package still loads.
  try {
    shellApiExtension(pi);
  } catch {
    // The shell API is this package's own code, but its failure still leaves the rest alone.
  }
  // S18 (T14): the slot check. The object is read after its own schema and version
  // gate; an absent or INCOMPATIBLE slot (another plugin published first) leaves this
  // package's surface unregistered. Nothing is said here: the shell API records the foreign
  // object itself as a notice.
  if (issuesSidebarShellApi() !== null) {
    // S7: the user prompt card's session boundary is `extensions/cards.ts`'s: that entry owns the card,
    // the shutdown that unwraps it and the repaint `/identity` asks for through the seam in
    // `lib/extension-support/prompt-repaint.ts`.
    registerOddWorktreeSurface(pi);
  }
}

function registerOddWorktreeSurfaceEntries(pi: OddCoreHost) {
  // modular-tools: the four module switches are read ONCE, here. `Worktrees+` off leaves
  // out everything worktree below — the tools, `/warp` with its card and bookkeeping, the
  // worktree guards (the active-session guard included) and the prompt text; `Codegraph+`
  // off leaves out the CodeGraph wiring and text that `extensions/codegraph.ts` contributes;
  // `Skills+` off, its own default, leaves out
  // the two skill-read rules and the skill-trigger reminders; `Comments+` off leaves out the
  // `## Code comments` prompt text. The fallback is the same shape, with `Skills+` and
  // `Comments+` off like an unset switch: a store that cannot be read keeps the package
  // whole and those two halves out.
  try {
    oddModules = libRequire("modules.js").readModules(issuesSidebarShellApi());
  } catch {
    oddModules = { codegraph: false, worktrees: false, skills: false, comments: false };
  }
  // opencode-usage-alert and claude-usage: the OpenCode Go source and the Anthropic ids belong to the
  // usage group, which emits both at its own load and re-targets them at every session start through the
  // `session_start` pieces this file asks for below; a session switch still re-targets the same
  // providers, and either load order works. The `Alert` page's switches are `extensions/cards.ts`'s, and
  // they re-sync the group's rows through the slot in `lib/extension-support/usage-alert.ts`.
  // The ODD attribution (the record of the documents this session wrote or edited, its association and
  // the rail's refresh) is `extensions/odd.ts`'s, with `/odd` and the section itself: none of it is part
  // of the `Worktrees+` half, and nothing of it stays here.
  // `/warp` with its card, its queued line's renderer and the queue behind it is
  // `extensions/warp.ts`'s: that entry reads its own `Worktrees+` and registers where the host
  // takes it from there, and the two moments it shares with a surface here arrive as pieces.
  // Nothing of the group that left last is registered from here: `/issues` with `/prs`, the GITHUB
  // rail, the `gh` gate and its key are `extensions/issues.ts`'s, and this file keeps only the positions
  // that work runs in. What the host takes from THIS entry is the shell API factory above and the card
  // substrate below.
  if (typeof pi?.on !== "function") return;
  // S5: the cards follow the style chosen in Gentle Shell with no hook of their
  // own. The shell publishes the live value on a process-wide slot and the card
  // substrate reads it on every render; when no host is present the substrate reads
  // `<home>/card-style.json` on every render too. So there is nothing to re-read at
  // `session_start` and nothing cached to invalidate.
  //
  // WHERE the ISSUES group's session boundary sits is this file's, and for the same reason as the
  // runners above: it remembers the session context every entry's read belongs to, rebinds the GITHUB
  // section on the published object, and dispatches the `gh` gate as tracked startup work. Pi loads
  // entries in `readdirSync` order with separate module instances, so a handler of that entry's own
  // could not promise any of it. The position stays here — FIRST, ahead of the ODD group's resume and
  // the usage group's sources — and the boundary arrives as ONE piece on
  // `odd-worktree/issues/session_start` (`lib/extension-support/process-slot.ts`). Not one line of it
  // awaits: the host awaits every handler it is handed, one at a time, so the gate is dispatched and the
  // rail's preload tracked instead, and this handler is not `async`.
  // S36 (files-picker T15): the picker's key is no longer a shell API contribution
  // that a later moment retries — it is bound ONCE at load through the host's own
  // `registerShortcut`, so this boundary has nothing of the picker's to do.
  pi.on("session_start", (event, ctx) => {
    runIssuesPieces("session_start", event, ctx);
    // T4 (odd-rail-section): the ODD group's session boundary, in ONE piece on
    // `odd-worktree/odd/session_start` (`extensions/odd.ts`): the resume restore of the documents this
    // session wrote or edited and of its association, then the section's supersede and rebind. It sits in
    // the ONE `session_start` hook rather than a second one for the same event, because Pi loads entries
    // in `readdirSync` order and a handler of that entry's own could not promise its place here. It is not
    // gated by `Worktrees+`: the attribution of this session's ODDs exists with that module off. The
    // position is after the issues boundary's line: a republished shell API is bound in the order the
    // monolith bound it, GITHUB first and the ODD section after it.
    runOddPieces("session_start", event, ctx);
    // opencode-usage-alert and claude-usage: the sources are re-targeted at every session boundary,
    // and the rows above the editor belong to the session that draws them. The widget binding, both
    // sources and the sync are the usage group's pieces, asked HERE so they keep their position in this
    // boundary whichever order Pi loaded the entries in.
    runUsagePieces("session_start", event, ctx);
  });
  // The warp segment of this boundary is `extensions/warp.ts`'s, and it sits FIRST: a queued warp is
  // session state, so shutdown clears its record and its timer before anything else runs, and nothing
  // outlives the session that asked for the move. It is asked unconditionally — not behind
  // `Worktrees+` — because a record a previous load left in the queue is this process's, not this
  // load's.
  //
  // The ISSUES group's teardown follows it, in ONE piece on
  // `odd-worktree/issues/session_shutdown`: the GITHUB section with its floor timer, the gate's own
  // generation and the session context every entry's read belongs to go with the session. The READ CACHE
  // is not session state — its entries stay, and only its generation moves on.
  pi.on("session_shutdown", (event, ctx) => {
    runWarpPieces("session_shutdown", event, ctx);
    runIssuesPieces("session_shutdown", event, ctx);
    // T4 (odd-rail-section): the ODD group's teardown, in ONE piece on
    // `odd-worktree/odd/session_shutdown` (`extensions/odd.ts`): the section goes with the session it read
    // for, its open guard goes with it so a click left over never blocks the next session, and the
    // association is cleared because it is this session's alone. The position is this file's — the
    // teardown sits in the ONE boundary that ends the session's state, ahead of the usage group's.
    runOddPieces("session_shutdown", event, ctx);
    // opencode-usage-alert: the schedule timer and the rows belong to the session that armed
    // them, so the ended session leaves neither behind. The teardown is the usage group's pieces,
    // asked HERE, before the skills machine below is cleared.
    runUsagePieces("session_shutdown", event, ctx);
    // S7: the prompt card's teardown belongs to the lifecycle pair the factory registers —
    // the same owner as its install, so a session whose install never landed still closes.
    // The reminder states are this session's alone, so the ended session leaves none of its
    // `pending`/`read`/`notified` skills behind for the next one. The machine is the skills group's,
    // and clearing it here is the one boundary it cannot own itself: the value both sides touch is a
    // process slot, and this event is what ends the session that filled it.
    skillTriggerSessionSlot().session = null;
  });
  // Nothing deferred survives its session: shutdown advances the startup epoch,
  // so startup work still in flight drops instead of writing into the session
  // that replaced it.
  pi.on("session_shutdown", () => {
    advanceStartupEpoch();
  });
  // opencode-usage-alert: a turn can cross a peak boundary, and the next one re-reads
  // the clock. It also settles the row right after the switch's own action. The re-sync is the usage
  // group's pieces, and the observation stays here — in its own registration, ahead of the warp
  // boundary's — so the row settles before the boundary decides anything.
  pi.on("turn_end", (event, ctx) => runUsagePieces("turn_end", event, ctx));
  // The WORKTREE group's two refusals arrive as PIECES on `odd-worktree/worktree/tool_call`, in the
  // order the monolith registered them: the `bash` command refusal first, the write refusal second, so a
  // call that would break both shows the command sentence. The POSITION is this file's, and it is the
  // whole of what the split keeps: it is registered BEFORE every other entry's `tool_call` pieces —
  // the skills rules and the CodeGraph join below — because Pi loads entries in `readdirSync` order
  // with separate module instances and a handler of the group's own could not promise to refuse first.
  // Nothing about either guard is callable by the agent (S7), and `Worktrees+` is read here before the
  // channel is asked, so a piece a previous load left behind can never speak.
  if (oddModules.worktrees) pi.on("tool_call", (event, ctx) => runWorktreePieces("tool_call", event, ctx));
  // The SKILLS group's three `tool_call` handlers arrive as PIECES on
  // `odd-worktree/skills/tool_call`, in priority order: the skill-read guard — a `bash` reader pointed
  // at a skill file is refused, sharing the same `ODD_WORKTREE_GUARD=0` switch — then the whole-read
  // rewrite, then the trigger refusal. The POSITION is this file's and it is the contract: the guard
  // registers LAST of the worktree and skill refusals, so a call that would break both shows the
  // worktree refusal, and the piece that answers first ends the chain. It reads command text and paths
  // only, and adds no command, tool, option or setting of its own.
  // The two read rules follow the `Skills+` module, so
  // `Worktrees+` off leaves them alone and `Skills+` off — its default — leaves them out without
  // touching any worktree surface.
  if (oddModules.skills) pi.on("tool_call", (event, ctx) => runSkillPieces("tool_call", event, ctx));
  // S4/S5/S6 (skill-triggers): the reminder half of the same group, on the same channels. The skill
  // list comes from the host's own `before_agent_start` options, a successful `read` of a skill's
  // `SKILL.md` and an input starting with `/skill:<name>` are its read signals, and a finished `bash`
  // result and a user prompt are what the skill's own manifest is matched against. One reminder per
  // skill per session at most, sent as user-facing text. With `Skills+` off — its default — none of
  // these observations exists, so no manifest is read and no message is ever sent.
  // S13: the half is the PRIMARY session's alone. A delegated child is handed what to read by the
  // orchestrator that launched it — the feature document, the task, the specs — so every piece
  // returns at its `oddChildSession()` gate before it reads a manifest, refuses a call or sends a
  // reminder.
  //
  // `before_agent_start` sits before the prompt-block handler at the end of this factory, so the
  // run's reminder is answered first, and the `input` observation is registered LAST, after every
  // input guard this package registers, so a reminder is never sent for an input a later guard goes
  // on to veto.
  if (oddModules.skills) pi.on("before_agent_start", (event) => runSkillPieces("before_agent_start", event));
  if (oddModules.skills) pi.on("tool_result", (event, ctx) => runSkillPieces("tool_result", event, ctx));
  // The ODD documents THIS session wrote or edited (`lib/odd/odd-session.ts`) are `extensions/odd.ts`'s:
  // that entry registers the ONE `tool_result` observation that records a touch, and the `message_end`
  // that re-reads the association once a subagent's report is persisted. Neither moment is another
  // group's, and neither is gated by `Worktrees+`.
  // S10 (T9): ONE `tool_result` observation for the rail's forced refresh, and the POSITION is this
  // file's: it answers the `bash` tool only, and it sits after the skill result and ahead of the tasks
  // captures, so a finished `gh` write is read before the board looks at the same event. The decision
  // and the read are `extensions/issues.ts`'s piece on `odd-worktree/issues/tool_result`.
  pi.on("tool_result", (event, ctx) => runIssuesPieces("tool_result", event, ctx));
  // The TASKS group's two captures arrive as PIECES on `odd-worktree/tasks/tool_result`, in priority
  // order: the pull request's, then the issue's. The POSITION is this file's — after the rail's forced
  // refresh — because Pi loads entries in `readdirSync` order and a handler of their own could not
  // promise it. Both are fire-and-forget observers of a finished `bash` call, so neither answers and
  // neither ends the chain.
  pi.on("tool_result", (event, ctx) => runTasksPieces("tool_result", event, ctx));
  // The board's claim guard is a piece on `odd-worktree/tasks/input`, asked HERE so it keeps its
  // place ahead of the skills reminder: every prompt the idle board dispatches carries its claim tag,
  // and the claim is verified when the text is about to be consumed. The piece is the one decider —
  // it acts only on a text that STARTS with a tag, decides that text WHOLE and returns
  // `{ action: "handled" }` when the claim is gone — and the first answer ends the chain.
  pi.on("input", (event, ctx) => runTasksPieces("input", event, ctx));
  // S7 (skill-triggers): the reminder half's last observation, registered after every input guard
  // above so a reminder never rides an input one of them refuses.
  if (oddModules.skills) pi.on("input", (event) => runSkillPieces("input", event));
  // S1/S13/S17 (warp-queue-boundary): the turn boundary arrives as ONE piece on
  // `odd-worktree/warp/turn_end`, asked HERE — after this boundary's own rail re-sync and before
  // anything else decides — because the abort it may fire has to land inside this same synchronous
  // stretch. The piece, its sync-first rule and its abort are `extensions/warp.ts`'s; the POSITION is
  // this file's, and `Worktrees+` is read before the channel is asked so a piece a previous load left
  // behind can never speak. The settle tick and the in-flight tool counter belong to nobody else, so
  // that entry registers those two observations itself.
  pi.on("turn_end", async (event, ctx) => {
    // S3 (issues-sidebar): the session's own activity is what keeps the GITHUB rail current, because the
    // host produces no frame on an idle session, and the read happens only while the section is drawn.
    // It is the issues group's piece — the same channel the session boundary uses — asked HERE so the
    // re-sync and the boundary below land in this same synchronous stretch, in that order.
    runIssuesPieces("turn_end", event, ctx);
    if (oddModules.worktrees) await runWarpPieces("turn_end", event, ctx);
  });
  // S7: the ODD worktree rules ride the prompt options, appended after the
  // harness's own text. Sync mutation, so the host reads the final string.
  pi.on("before_agent_start", (event, ctx) => {
    // S3 (issues-sidebar): the same activity trigger as the turn boundary, with the same ordering and
    // for the same reason. This is the `/reload` recovery: a reload fires no `session_start`, so the
    // next activity is what adopts the context the session runs in.
    runIssuesPieces("before_agent_start", event, ctx);
    if (oddModules.worktrees) {
      try {
        libRequire("odd-worktrees-prompt.js").appendOddWorktreesSection(event);
      } catch {
        // The prompt block is best effort.
      }
    }
    // The role's CodeGraph text and the `bash` line beside it arrive as the `codegraph` piece on the
    // same append-only channel, asked at this exact point so they stay after the ODD worktrees block and
    // before the comments and the name whatever order Pi loaded the entries in. The section only advises
    // a session that already holds a CodeGraph tool. `Codegraph+` off means the channel is never asked,
    // so a piece a previous load left behind can never speak.
    if (oddModules.codegraph) runPromptPieces("codegraph", event, ctx);
    // The inline-comment rules ride the same append-only channel, for the primary session and for a
    // `gentle-ai-worker` child only (`assets/prompts/comments/code-comments.md`). `Comments+` is their
    // only switch, so nothing here reads `ODD_WORKTREE_PROMPT`. They arrive as ONE piece on
    // `odd-worktree/prompt/comments`, asked at this exact point so they stay after the two blocks above
    // and before the name below whatever order Pi loaded the entries in. The switch is read here, before
    // the channel is asked — with `Comments+` off the channel is never asked, so a piece a previous load
    // left behind can never speak.
    if (oddModules.comments) runPromptPieces("comments", event, ctx);
    // The user's own name, one line, last of the four blocks. TRANSVERSAL on purpose: no module switch
    // gates it, and the stored name itself is the switch — a child session and a named-agent event get
    // nothing, because the line is the orchestrator's. It is a piece on `odd-worktree/prompt/identity`
    // asked here, so it keeps its position, and it carries its own try/catch at the other end.
    runPromptPieces("identity", event, ctx);
  });
  // The CodeGraph wiring's two shared observations, at the position the monolith registered them: the
  // bounded join of the index work a search arrives while in flight, and the edit/write sync a finished
  // call feeds. The handlers are `extensions/codegraph.ts`'s pieces; the POSITIONS are this file's and
  // that is the contract, because Pi loads entries in `readdirSync` order with separate module
  // instances and a handler of the group's own could not promise them. `Codegraph+` is read here before
  // the channel is asked, so a piece a previous load left behind can never speak. Both run in the
  // background and neither can fail the host.
  if (oddModules.codegraph) {
    pi.on("tool_call", (event, ctx) => runCodegraphPieces("tool_call", event, ctx));
    pi.on("tool_result", (event, ctx) => runCodegraphPieces("tool_result", event, ctx));
  }
  // S1 (T2): the file cards, through the same host hook. A `read`/`edit`/`write` call whose
  // path names a skill or an ODD artifact heads as that file while the shell API's `Card tool`
  // line answers with this package's activity design. A `read` of any OTHER path is this card's too,
  // while the shell API's `Card file` line answers with the `color` design — that line does not claim
  // `read`, it supplies that read's selection, so one read is still drawn once. Every other call
  // keeps the host's own boxed row, which the card reproduces because the hook decides per tool name
  // and never sees the arguments. No preference of ours is registered: the gates are the shell API's
  // own published reader, asked on every paint. `agent` is the same Pi highlighter and language
  // mapper facade `/files` and the `Card file` pane read, so a read is syntax-highlighted by the very
  // seam the write pane uses; without it that body is drawn plain, never not at all. A host without
  // `pi.registerToolRenderer` registers nothing and keeps drawing them itself.
  try {
    libRequire("file-card-resolver.js").registerFileCard(pi, { metrics: () => resolveWorktreeToolCardMetrics(), agent: diffDesignSeamFacade() });
  } catch {
    // The card is cosmetic.
  }
  // The jobs card, through the same host hook: `bash_background`, `monitor`, `job_stop` and
  // `job_list` have no renderer of their own, so Pi draws a plain box and the conversation's
  // card style never reaches them. While the shell API's `Card tool` line answers with this
  // package's activity design for the tool, they are drawn on the card substrate in the
  // shell's own style; any other answer leaves Pi's drawing exactly as it was.
  try {
    libRequire("jobs-card-resolver.js").registerJobsCard(pi, { metrics: () => resolveWorktreeToolCardMetrics() });
  } catch {
    // The card is cosmetic.
  }
  // The CodeGraph card is `extensions/codegraph.ts`'s now, registered there beside the two surfaces that
  // are not the switch's: it paints a call, it does not run CodeGraph.
  // The image card, through the same host hook and OUTSIDE every module switch: `image_generate` is
  // the ONE image tool (`lib/image-generation/tool.ts`) and ships no renderer of its own, so Pi draws
  // its plain box and the shell's card style never reaches it. While the shell API's `Card tool` line
  // answers `activity` for it, the call and its answer are drawn on the card substrate — the tool's
  // name and the model it sent, the prompt, and the saved path with the image size (S3). Any other
  // answer leaves Pi's own rows exactly as it drew them.
  try {
    libRequire("image-generation/card-resolver.js").registerImageCard(pi, { metrics: () => resolveWorktreeToolCardMetrics() });
  } catch {
    // The card is cosmetic.
  }
  // The two ODD advisory MESSAGES, on the shell API's message-design surface: `gentle-pi.exploration-budget`
  // and `gentle-pi.verifier-settle-reminder` are custom messages no extension renders, so Pi draws its
  // default box. Each design FOLLOWS the `Card tool` line above, so the `activity` value that already
  // paints the jobs card paints both alerts too: no second switch, no row added to `Cards`, and the
  // follow is resolved on every pass, so a flip repaints — and turns off — what is already on screen.
  // A shell API that cannot express a follow registers nothing at all: an older one would create a
  // `Message <type>` switch of its own, which is the parallel switch this package refuses to add.
  try {
    libRequire("message-card.js").registerMessageCards({ metrics: () => resolveWorktreeToolCardMetrics() });
  } catch {
    // The card is cosmetic.
  }
}

// The surface the suites read off the composed package: the two files loaders this file re-exports, the
// card measurement seam and the lib seam itself. Every group TUI seam and panel opening moved with its
// own entry — `setIssuesTuiLoader`, `dispatchIssuesPanel`, `issuesSidebarGeneration`,
// `issuesOpenInBrowser` and the startup barrier are `extensions/issues.ts`'s — and the composed package
// still answers to them.
export { setFilesTuiLoader, setFilesAgentLoader, setWorktreeToolCardMetrics, libModule };
