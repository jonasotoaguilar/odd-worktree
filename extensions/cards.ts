// The CARD AND DESIGN group as its own extension: every surface this package contributes to the shell
// API's `Cards` and switch pages — the `Card tool` activity design the bash drawing is, the `Card file`
// colour design `write` and `edit` are painted with, the `Card message` line the user's prompt card
// follows, the `Tools` page's four module switches and the `Alert` page's one — beside the ONE card the
// shell API has no surface for at all: the user's own prompt.
//
// Pi loads each entry as an INDEPENDENT module instance, in `readdirSync` order, so no two
// entries share in-memory module state and none may rely on having loaded first. That is why every
// top-level name here is unique across the entries, and why the one facade this file shares with the
// core's file card is its OWN copy (`cardsDiffDesignSeamFacade`): both ends read the same process-wide
// slot (`lib/extension-support/diff-design-seam.ts`), never a function of another entry, which a module
// of this entry cannot reach. The measurement behind the prompt card is duplicated the same way, on
// `lib/extension-support/card-metrics.ts`.
//
// The bodies stay in `lib/`: `lib/bash/bash-design.ts` registers the activity design,
// `lib/shared/diff-design.ts` the colour one, `lib/cards/card-message.ts` the message line,
// `lib/shared/modules.ts` the `Tools` switches and `lib/shared/alert-rows.ts` the `Alert` one; this
// entry supplies the host seams, the order they are contributed in, and nothing else.
//
// Nothing here is a piece of a shared host event: a page or a design is registered at this package's
// ONE shell-API moment, and the prompt card's lifecycle pair (`session_start`/`session_shutdown`) is
// nobody else's. What a `Tools` switch WIRES beyond its own value belongs to the group that owns it, so
// it arrives as a piece on `odd-worktree/modules/switch` and is asked here, from the row's own moment
// (`lib/extension-support/process-slot.ts`) — never by this entry knowing which group that is.
import { resolveCardMetrics } from "../lib/extension-support/card-metrics.ts";
import { diffDesignSeam, setDiffDesignSeam } from "../lib/extension-support/diff-design-seam.ts";
import { filesAgentModule, filesAgentSeam } from "../lib/extension-support/files-seams.ts";
import { libRequire } from "../lib/extension-support/lib-seam.ts";
import { piecesOf } from "../lib/extension-support/process-slot.ts";
import { setPromptRepaint } from "../lib/extension-support/prompt-repaint.ts";
import { sessionContext } from "../lib/extension-support/session-context.ts";
import { issuesSidebarShellApi, subscribeShellReady } from "../lib/extension-support/shell-api.ts";
import { syncUsageAlert } from "../lib/extension-support/usage-alert.ts";
import { createRequire } from "node:module";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes it
// at module load (first publish wins; every later copy hands back the same object). Pi's discovery is a
// directory listing, not a sorted walk, so this entry may be the first one loaded and the core's own
// import has not run yet: without this the gate would answer "absent" and nothing would register. It
// publishes the object and does nothing else — the shell surfaces are still armed by the core's own
// factory.
import "../lib/shell-api/api.ts";

const cardsRequire = createRequire(import.meta.url);

// The three PI-TUI measurements a card renders with, and the published shell API object these pages
// and designs are registered on, narrowed to the members this entry calls.
interface CardsCardMetrics {
	visibleWidth: (text: string) => number;
	truncateToWidth: (text: string, width: number, ellipsis?: string) => string;
	wrapTextWithAnsi: (text: string, width: number) => string[];
}

interface CardsShellApi {
	registerRows?: (provider: unknown) => unknown;
	registerToolDesign?: (line: string, tool: string, design: unknown) => unknown;
}

// What this group asks of the host: the two session hooks the prompt card's boundary is made of.
interface CardsHost {
	on?: (event: string, handler: () => unknown) => unknown;
}

// One lib module of the group's, or nothing: a module this load cannot read costs the surface that
// asked for it and never the rest.
function cardsLib(name: string): any {
  try {
    return libRequire(name);
  } catch {
    return null;
  }
}

// The measurement the prompt card renders with: the one seam every card reads
// (`lib/extension-support/card-metrics.ts`), with this entry's own runtime lookup behind it. The
// lookup is duplicated here rather than shared, because a module of one entry cannot reach another
// entry's scope: `@earendil-works/pi-tui` ships no node_modules, so it is resolved at run time and a
// host without it draws the card's rows as plain text instead of failing the load.
function loadRuntimeCardsCardMetrics(): CardsCardMetrics | null {
  try {
    const tui = cardsRequire("@earendil-works/pi-tui");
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

function cardsCardMetrics() {
  return resolveCardMetrics(loadRuntimeCardsCardMetrics);
}

// modular-tools: the module switches. `Codegraph+`, `Worktrees+`, `Skills+` and `Comments+` live on
// the shell API's own `Tools` page as plain Off/On rows (`lib/shared/modules.ts`), persisted in this
// package's store. The PAGE is contributed here and the value is read ONCE per load by the group that
// owns the wiring, so a change lands on the next load and the row says so through the session's own
// notifier.
function notifyModulesChange(text: string) {
  const sessionCtx = sessionContext();
  const ui = sessionCtx && sessionCtx.ui;
  if (ui && typeof ui.notify === "function") ui.notify(text, "info");
}

// What a switch WIRES beyond its own value belongs to the group that owns it — `Codegraph+` On takes
// this package's MCP entry back out and gives the CodeGraph agents their native names — so that effect
// arrives as a piece on `odd-worktree/modules/switch` and is asked from the row's own moment. Every
// piece runs, because a switch is not a question with one answer, and one piece's failure is never the
// next one's.
function runModuleSwitchPieces(key: string, on: unknown) {
  const answers = piecesOf<(key: string, on: unknown) => unknown>("odd-worktree/modules/switch").map((piece) => {
    try {
      return Promise.resolve(piece.run(key, on)).then(() => undefined, () => undefined);
    } catch {
      return undefined;
    }
  });
  if (answers.length === 0) return undefined;
  return Promise.all(answers);
}

function registerModuleRows(api: CardsShellApi) {
  try {
    if (!api || typeof api.registerRows !== "function") return;
    const modules = libRequire("modules.js");
    // S2/S3: a kept `Codegraph+` switch wires the MCP entry and the agents' tools.json. What the flip
    // DOES is `extensions/codegraph.ts`'s, with `lib/codegraph/codegraph-session.ts` behind it, and it
    // arrives as a piece of `odd-worktree/modules/switch`: the page is the shell API's, the wiring
    // beyond a switch's own value is the group's that owns it.
    api.registerRows(modules.moduleRowsProvider({
      api,
      notify: notifyModulesChange,
      onChange: (key: string, on: unknown) => runModuleSwitchPieces(key, on),
    }));
  } catch {
    // The page is optional: a shell API that refuses it keeps both modules on.
  }
}

// card-message: the `Card message` line (`default` | `chat`) on the shell API's own `Cards` page
// (`lib/cards/card-message.ts`), a tool-design line like `Card file`. Its `chat` value gates the user
// prompt card and the `## User identity` prompt section, read live on every paint; the shell API
// owns the row, the stored choice and the repaint. Registered beside the other designs, on the same
// published object and in the same episode, so a republished shell API gets it again.
function registerCardMessageRows(api: CardsShellApi) {
  try {
    const cardMessage = libRequire("card-message.js");
    if (!cardMessage || typeof cardMessage.registerCardMessageDesign !== "function") return;
    cardMessage.registerCardMessageDesign(api);
  } catch {
    // The line is optional: a shell API that refuses it draws no message card.
  }
}

// S5/S8 (opencode-usage-alert): the `Alert` page's switches, one line per registry entry. Each reads
// its own live value on every build and applies through `onChange`, so the running session shows or
// hides that provider's row the moment the human picks On or Off. The timer and the widget seam are the
// usage entry's, and each row re-syncs its rows through the slot in
// `lib/extension-support/usage-alert.ts`: a second copy of them here would be a second answer to the
// same question.
function registerAlertRows(api: CardsShellApi) {
	try {
		if (!api || typeof api.registerRows !== "function") return;
		const alerts = libRequire("alert-rows.js");
		if (!alerts || typeof alerts.alertRowsProvider !== "function") return;
		api.registerRows(
			alerts.alertRowsProvider({
				api,
				onChange: () => syncUsageAlert(),
			}),
		);
	} catch {
		// The page is optional: a shell API that refuses it leaves every row gated by the
		// documented default alone.
	}
}

// The bash activity design reaches the host ONLY through the shell API's published object
// (`registerToolDesign`), never an import. The shell API owns the renderer resolver, the `bash`
// customize line, its persistence and the repaint of cards already on screen, so nothing here depends
// on extension load order. Without a shell API (or one older than the API) nothing is registered.
function registerBashDesignRows(api: CardsShellApi) {
  try {
    const design = libRequire("bash-design.js");
    if (!design || typeof design.registerBashDesign !== "function") return false;
    const disposer = design.registerBashDesign(api);
    // Only a registration the shell API accepted arms the user prompt card: the card's
    // whole gate is this line answering with this design, so installing it where
    // nothing was registered would wrap a class for a card that can never be drawn.
    if (typeof disposer !== "function") return false;
    bashActivityRegistered = true;
    installUserPromptCard();
    return true;
  } catch {
    // The design is cosmetic; the host keeps drawing its own bash cards.
    return false;
  }
}

// ---------------------------------------------------------------------------
// The user's own prompt, as a card (`lib/cards/user-prompt-card.ts`).
//
// The shell API has no surface for a prompt, so this card is a prototype shim: Pi's
// `UserMessageComponent.prototype.render` is wrapped. The class is resolved through
// the same lazy dynamic `import()` every other host package here uses, never a
// static import, and it is HANDED to the lib module, which imports nothing from Pi
// and stays testable with a stub class. A host without that export installs
// nothing, and the card's own gate is the shell API line the block above registers.
// ---------------------------------------------------------------------------
let bashActivityRegistered = false;
// The epoch a deferred install belongs to, and the epoch whose import is in flight. Both are
// per epoch on purpose: `session_shutdown` moves the epoch and drops the pending claim, so an
// import from a closed session can neither patch the class nor suppress the NEXT session's own
// install. (Pi caches this factory, so this state outlives a session boundary.)
let userPromptCardEpoch = 0;
let userPromptCardPendingEpoch: number | undefined;
// Whether the session that owns this shim is the live one. It starts CLOSED — Pi loads the
// factory before any session exists — and `session_start` opens it. Every path into the host
// package (the design registration, a `odd-worktree:shell-ready` announcement, a load that
// resolved late) checks it before arming and again before patching.
let userPromptCardSessionLive = false;
// Whether THIS factory call already owns the session boundary (the pair below). A load may arm an
// install only once it owns the shutdown that unwraps it, whichever path got there first. It is an
// episode, not a process: Pi caches this factory and calls it again for every session replacement
// (`/resume`, `/new`, `/fork`) with a NEW `pi` object, and a boundary left on the previous
// session's object is a handler the new runner never runs — the resumed transcript would keep
// Pi's own prompt rows forever (`export default` resets it, like the surface registration beside it).
let userPromptCardLifecycleRegistered = false;

// The host package the shim needs (`UserMessageComponent`), resolved lazily through the same
// injectable seam every other host-package loader here uses (`warpTuiLoader`, `oddTuiLoader`):
// a plain-node copy of this file cannot resolve it, and a test drives a resolve that lands
// AFTER the session ended.
//
// The DEFAULT loader is the file card's own host-module reader (`filesAgentModule`,
// `lib/extension-support/files-seams.ts`), not a bare `import()`: a bare specifier does not resolve from
// this package's install — it carries no Pi packages — so the module has to be the one the RUNNING host
// was launched from, which is the only route that finds `UserMessageComponent` on a live session. One
// reader for the package's whole host surface also means one resolution to keep right.
// What the loader answers: the host module, narrowed to the one class the card wraps, or a stub
// standing in for it.
type CardsHostLoader = () => Promise<{ UserMessageComponent?: unknown }>;

let userPromptCardHostLoader: CardsHostLoader = () => filesAgentModule();

export function setUserPromptCardHostLoader(loader: CardsHostLoader) {
  userPromptCardHostLoader = loader;
}

function installUserPromptCard() {
  // S7: owning the teardown is a PRECONDITION of installing. A host that refused the shutdown
  // hook owns no patch, so its prompt stays Pi's own.
  if (!userPromptCardLifecycleRegistered) return;
  // S7: no install is armed for a session that is gone — whatever woke this path (the design
  // registration, a `ready` announcement, a session start).
  if (!bashActivityRegistered || !userPromptCardSessionLive) return;
  // S7: this EPOCH's import is in flight already; a claim left by a closed epoch is not ours.
  if (userPromptCardPendingEpoch === userPromptCardEpoch) return;
  userPromptCardPendingEpoch = userPromptCardEpoch;
  // The session this install belongs to, captured before the await: a shutdown that lands
  // while the import is in flight moves the epoch, and the resolve below then does nothing.
  const epoch = userPromptCardEpoch;
  Promise.resolve()
    .then(() => userPromptCardHostLoader())
    .then((host) => {
      // S7: checked AGAIN, immediately before the patch: the epoch that started this work and
      // the session that owns it must both still be the live ones.
      if (epoch !== userPromptCardEpoch || !userPromptCardSessionLive) return;
      const component = host && typeof host === "object" ? host.UserMessageComponent : undefined;
      if (typeof component !== "function") return;
      const lib = libRequire("user-prompt-card.js");
      if (!lib || typeof lib.installUserPromptCard !== "function") return;
      // The measurement seam is asked on every paint (the TUI package may load late), and
      // the card reads Pi's own live theme from its process-wide slot, like every other
      // surface that paints outside a host render call.
      const outcome = lib.installUserPromptCard({ component, metrics: () => cardsCardMetrics() });
      // S2 (prompt-card-fix): a transcript RESTORED from history was built before this import
      // resolved, so the prompts already on screen keep Pi's rows until something unrelated
      // repaints them. One request per install — never per paint — is what gives them the card.
      requestPromptCardRepaint(outcome);
    })
    .catch(() => {
      // A host without the class keeps Pi's own prompt rows (S6).
    })
    .finally(() => {
      // Only this epoch's own claim is released: a NEW epoch may already hold the slot.
      if (userPromptCardPendingEpoch === epoch) userPromptCardPendingEpoch = undefined;
    });
}

/**
 * S2 (prompt-card-fix): the ONE repaint a successful install asks for.
 *
 * A session restored from history builds its whole transcript before the deferred host import
 * above resolves, so the prompts already on screen keep Pi's rows until something unrelated
 * repaints. The shell API's published `requestRepaint` is the only repaint this package may ask
 * for, and it is OPTIONAL (the shell API publishes it; an older one, or none, does
 * not): absent member, no request. The request is made per INSTALL, never per paint, and only
 * for an install that actually happened in a session that is still live — a refused install, a
 * closed session and a shell API without the member all ask nothing. Its answer is irrelevant to
 * the card, so the result is ignored and a throw is swallowed.
 */
function requestPromptCardRepaint(outcome: unknown) {
  if (outcome === null || typeof outcome !== "object" || (outcome as { installed?: unknown }).installed !== true) return;
  requestPromptCardRepaintNow();
}

/**
 * The one shell API call a repaint IS, extracted so every surface that needs one asks for exactly
 * one the same way: the card's own install (above) and `/identity` after a successful write or
 * clear (identity-command D5, which reaches it through `lib/extension-support/prompt-repaint.ts`).
 *
 * Nothing is asked for by a session that is not the live one — the caller's outcome may not
 * decide that, and a repaint belongs to the transcript still on screen. The shell API's member is
 * OPTIONAL and its answer is irrelevant, so an absent member, an absent shell API and a throw all
 * end the same way: no repaint, no error.
 */
function requestPromptCardRepaintNow() {
  if (!userPromptCardSessionLive) return;
  try {
    const resolver = libRequire("file-card-resolver.js");
    const api = resolver && typeof resolver.shellApi === "function" ? resolver.shellApi() : undefined;
    if (api === undefined || typeof api.requestRepaint !== "function") return;
    api.requestRepaint();
  } catch {
    // A shell API that refuses its own repaint never breaks the surface it belongs to.
  }
}

// The one repaint `/identity` asks for: a repaint belongs to the live session, and the prompt card's
// lifecycle is what knows which session that is. The seam is a plain holder on a process-wide slot, so
// the entry that owns the command fills nothing and this one decides what a repaint is.
setPromptRepaint(requestPromptCardRepaintNow);

/**
 * The prompt card's session boundary — registered ONCE per factory call, by the factory, which owns
 * it beside the shell API gate it sits behind.
 *
 * WHY PER CALL, NOT PER LOAD: Pi caches this extension's factory and calls it again for every
 * session replacement with a fresh `pi` object, while the class the card wraps and the store it
 * reads are the process's. A pair registered only for the first `pi` belongs to a runner no later
 * session emits through, so the class would stay unpatched for the whole resumed session — the
 * prompts would come back as Pi's own rows. The boundary therefore follows the same one-episode
 * rule as the surface registration, and `export default` resets the claim.
 *
 * S7: the boundary may not live behind the surface's own registration (a load whose slot check
 * failed registered no surface and therefore no shutdown hook at all, so a session that woke the
 * surface left the class wrapped), and a shell API announced during a shutdown must find a session
 * that is already closed. Registering the pair is not a SURFACE registration — it contributes no
 * command, tool, section, design or card — so a load that ships nothing still ships no surface.
 *
 * OWNING THE TEARDOWN IS A PRECONDITION OF INSTALLING, so the SHUTDOWN hook is registered FIRST
 * and a host that refuses it (or has no `pi.on`) owns nothing: the start hook is never registered
 * either, the session is never marked live, and `installUserPromptCard` refuses. A host that
 * cannot give this package a shutdown gets no patch, so its prompt stays Pi's own.
 *
 * Answers whether this call OWNS the teardown.
 */
function registerUserPromptCardLifecycle(pi: CardsHost | null | undefined) {
  if (userPromptCardLifecycleRegistered) return true;
  if (typeof pi?.on !== "function") return false;
  try {
    pi.on("session_shutdown", () => {
      userPromptCardSessionLive = false;
      uninstallUserPromptCard();
    });
  } catch {
    // No teardown owner means no install, ever: nothing else of the pair is registered.
    return false;
  }
  try {
    pi.on("session_start", () => {
      // A start hook is only ever registered by a load that already owns a shutdown; the flag is
      // checked anyway, because it is the one answer the install path trusts.
      if (!userPromptCardLifecycleRegistered) return;
      userPromptCardSessionLive = true;
      installUserPromptCard();
    });
  } catch {
    // An accepted shutdown is still ownership: the teardown exists, so a session this load
    // opened is still unwrapped. Nothing installs without one of those paths opening the session.
  }
  userPromptCardLifecycleRegistered = true;
  return true;
}

function uninstallUserPromptCard() {
  // A pending install belongs to the session that is ending: the epoch moves and the claim is
  // dropped first, so its resolve installs nothing AND the next session's install is not
  // suppressed by it; the wrapper is removed now.
  userPromptCardEpoch += 1;
  userPromptCardPendingEpoch = undefined;
  try {
    const lib = libRequire("user-prompt-card.js");
    if (lib && typeof lib.uninstallUserPromptCard === "function") lib.uninstallUserPromptCard();
  } catch {
    // The prompt stays whatever Pi drew; nothing else of the session is touched.
  }
}

// T2 (S1/S2): the `Card file` design paints `write` and `edit` as an IDE pane in the
// active theme's own roles. Its syntax highlighting is the SAME seam `/files` opens
// (`filesAgentSeam`, Pi's own `highlightCode` and `getLanguageFromPath`), resolved
// behind a stable facade because the seam is an async import while a design is
// registered synchronously: the facade hands whatever has resolved by the frame that
// asks, and answers `undefined` before it does, so the pane is drawn plain rather
// than not at all. Nothing here imports the host theme or names a colour.
//
// The holder is the process-wide one in `lib/extension-support/diff-design-seam.ts`. The core's file
// card asks for the SAME facade from its own entry through its own copy of this reader, and the
// resolution is warmed once for both.
function cardsDiffDesignSeamFacade() {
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

// S6: a shell API without `registerToolDesign`, or one older than the release whose
// per-(`line`, `tool`) claim lets a second line name `write` and `edit`, gets NO
// registration and no seam work at all: the seam is warmed only AFTER a registration
// the shell API accepted, so nothing is offered for a row the shell API would refuse, no
// import is started for it, and the host keeps drawing its own card.
function registerDiffDesignRows(api: CardsShellApi) {
  try {
    const design = libRequire("diff-design.js");
    if (!design || typeof design.registerDiffDesign !== "function") return;
    if (api === null || typeof api !== "object" || typeof api.registerToolDesign !== "function") return;
    if (design.shellApiSupportsDiffLine(api) !== true) return;
    const registered = design.registerDiffDesign(api, cardsDiffDesignSeamFacade());
    if (registered === null) return;
    // Warm the seam once, at registration (a session start), so the first card that
    // paints already has it. The design paints whatever has resolved by its frame, so
    // a failed import leaves every frame plain.
    Promise.resolve()
      .then(() => filesAgentSeam())
      .then((seam) => {
        setDiffDesignSeam(seam);
      })
      .catch(() => {});
  } catch {
    // The design is cosmetic; the host keeps drawing its own write and edit cards.
  }
}

// The published shell API object this group's pages and designs were registered on, and whether this
// load is already subscribed to the ready announcement. A DIFFERENT object is a republished shell API:
// its surfaces are registered on it, and the previous binding is not this file's to tear down — every
// registration is the shell API's own and ends with its object.
let cardsShellApi: CardsShellApi | null = null;
let cardsSubscribed = false;

// S2 (issues-sidebar): a page or a design reaches the shell API ONLY through its published object. A
// host without it is subscribed to the ready announcement ONCE and nothing else happens: no notify, no
// throw, no other surface touched. The core keeps the same two paths for its rail, because a second
// surface listening to one announcement is a second answer to one fact — but each entry owns its own
// retry list (`lib/extension-support/shell-api.ts` is per-entry state).
function registerCardsSurfaces(pi: CardsHost) {
  try {
    const api = issuesSidebarShellApi();
    if (api !== null) {
      if (api !== cardsShellApi) {
        // The load's FIRST lib read, and it is HERE at registration rather than in a row's callback:
        // `libRequire` drops this load's lib subtree from the require cache on its first call, so a
        // first call made from a paint would purge mid-session and hand the next reader a fresh module
        // — forgetting every seam a suite had patched onto the old one. `modules.js` is the module the
        // page's own provider comes from, so the read is the one the registration needs anyway.
        cardsLib("modules.js");
        registerModuleRows(api);
        registerCardMessageRows(api);
        registerAlertRows(api);
        registerBashDesignRows(api);
        registerDiffDesignRows(api);
        cardsShellApi = api;
      }
      return;
    }
    if (cardsSubscribed) return;
    const subscribed = subscribeShellReady(pi, () => {
      try {
        registerCardsSurfaces(pi);
      } catch {
        // Every surface here is optional; a broken shell API never breaks this extension.
      }
    });
    if (subscribed) cardsSubscribed = true;
  } catch {
    // The pages are optional: a broken shell API never breaks this extension.
  }
}

export default function (pi: CardsHost) {
  // A factory call is one registration episode. Pi builds a fresh registry for a `/reload` and expects
  // the same surfaces again, which is why the episode starts HERE.
  userPromptCardLifecycleRegistered = false;
  // Nothing of this package registers without a compatible published object; a slot another plugin
  // filled with an incompatible object first ("first wins") is not one this package may load on, so
  // nothing registers and the shell API records the notice. The prompt card's session boundary is
  // owned inside the same gate, so this load always has the shutdown hook that closes the session it
  // belongs to — and a load that ships nothing still ships no surface.
  if (issuesSidebarShellApi() === null) return;
  registerUserPromptCardLifecycle(pi);
  registerCardsSurfaces(pi);
}
