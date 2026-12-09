// The ISSUES AND PRS group as its own extension: `/issues` and `/prs` read this checkout's GitHub
// issues and pull requests in a full-screen reader, the GITHUB rail beside the editor draws the
// viewer's own issues with their pull-request count, and the `gh` gate behind both commands decides
// whether a session may open them at all.
//
// The four surfaces belong together: the two readers pin ONE repository identity the same way and
// share ONE gate, and the rail reads the same client, the same read cache and the same forced refresh
// the readers do. The rail's pull-request count is a second read of the ONE GITHUB section, never a
// second section.
//
// Pi loads each entry as an INDEPENDENT module instance, in `readdirSync` order, so no two
// entries share in-memory module state and none may rely on having loaded first. That is why every
// top-level name here is unique across the entries.
//
// Three things cross the entry boundary, and each is a process-wide value rather than a module
// variable. `lib/extension-support/session-context.ts` holds the `ctx` of the last `session_start`:
// it is the checkout a read runs in and the notifier a refusal speaks through, this entry's boundary
// pieces write it, and the ODD rail, the CodeGraph card and the modules page read it.
// `lib/extension-support/startup-tasks.ts` holds the deferred work of the session — the `gh` gate the
// boundary dispatches and the rail's preload — so the core's own shutdown is what drops a verdict that
// outlived the session that asked for it. And the shell API object is the published slot the rail
// registers on.
//
// WHERE the moments this group shares with another surface SIT is the core's, and that is the
// contract: `session_start` also rebinds the ODD section and re-targets the usage sources,
// `session_shutdown` tears the whole session down, `turn_end` is the warp boundary's, the prompt
// blocks are the other entries', and the rail's forced refresh after a `bash` write must stay ahead of
// the tasks captures. Pi loads entries in `readdirSync` order, so a handler of this file's own could
// not promise any of those places: the five moments arrive as pieces on `odd-worktree/issues/<event>`
// (`lib/extension-support/process-slot.ts`), and the core asks them where the monolith ran them. This
// entry registers NO observation of its own.
//
// Neither command, nor the rail, nor the key needs a worktree, and no module switch gates them: `gh`
// is their only switch, and it decides at registration.
//
// The call-shape readers and the checkout and row helpers below moved here with the group: nothing
// left in the core reads them, so they are this file's own and no other entry names them.
import { notGitRepositoryLine } from "../lib/extension-support/checkouts.ts";
import { toolCwd } from "../lib/extension-support/context.ts";
import { libRequire, libRunner } from "../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../lib/extension-support/process-slot.ts";
import { sessionContext, setSessionContext } from "../lib/extension-support/session-context.ts";
import { issuesSidebarShellApi, subscribeShellReady } from "../lib/extension-support/shell-api.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes it
// at module load (first publish wins; every later copy hands back the same object). Pi's discovery is a
// directory listing, not a sorted walk, so this entry may be the first one loaded and the core's own
// import has not run yet: without this the gate would answer "absent" and the two commands, the rail
// and the key would silently not register. It publishes the object and does nothing else — the shell
// surfaces are still armed by the core's own factory.
import "../lib/shell-api/api.ts";
import { awaitPendingStartupTasks, trackStartupTask } from "../lib/extension-support/startup-tasks.ts";
import * as path from "node:path";

// The presence probe near the bottom of this file is the load's FIRST lib read, and it runs when the
// module is evaluated — at registration, never at event time. A first `libRequire` made from an event
// would drop this load's lib subtree from the require cache mid-session and forget every seam a suite
// had patched onto it; `lib/extension-support/lib-seam.ts` holds the rest of that contract.

// A `tool_call` / `tool_result` event (the aliases are the shapes older events used), the host TUI a
// panel is handed, and the context a command or an observation runs in: the UI that draws the panel and
// reports a refusal, the session manager the sidebar reads its session from, and the checkout it runs
// in. What comes back from `lib/` — the `gh` clients, the caches, the views and the section handles — is
// the lib seam's own shape and stays `any` here.
interface IssuesToolEvent {
	toolName?: unknown;
	tool?: unknown;
	name?: unknown;
	args?: unknown;
	input?: unknown;
	params?: unknown;
	arguments?: unknown;
	cwd?: unknown;
}

interface IssuesHostTui {
	terminal?: { rows?: number };
	requestRender?: (force?: boolean) => unknown;
}

interface IssuesContext {
	ui?: {
		notify?: (text: string, level?: string) => void;
		select?: (title: string, options: string[]) => Promise<string | undefined>;
		custom?: (
			factory: (hostTui: any, theme: any, keybindings: unknown, done: (value?: unknown) => void) => unknown,
			overlay: unknown,
		) => Promise<unknown>;
		pasteToEditor?: (text: string) => unknown;
	};
	sessionManager?: {
		getSessionId?: () => unknown;
		getBranch?: () => unknown;
		getEntries?: () => unknown;
	};
	cwd?: string;
}

interface IssuesHost {
	registerCommand?: (name: string, command: {
		description: string;
		handler: (args: string, ctx: IssuesContext) => Promise<void>;
	}) => void;
	registerShortcut?: (key: string, options: { description: string; handler: (...args: unknown[]) => void }) => void;
	sendUserMessage?: (text: string, options?: { expandPromptTemplates?: boolean }) => unknown;
	appendEntry?: (customType: string, data: unknown) => unknown;
	registerEntryRenderer?: (
		customType: string,
		renderer: (entry: any, options: unknown, theme: any) => unknown,
	) => unknown;
}

// The one rail open a click may hold: the session generation it was taken under, and the issue or pull
// request it was taken for when the click named one.
interface IssuesPanelOpenToken {
	generation: number;
	number?: number;
}

// The three call-shape readers the issues observations below read a host event with. `toolName` and
// `input` are the documented spellings and the aliases cover the shapes older events used.
function oddToolNameOf(event: IssuesToolEvent) {
  if (!event || typeof event !== "object") return undefined;
  const name = event.toolName ?? event.tool ?? event.name;
  return typeof name === "string" ? name : undefined;
}

function oddArgsOf(event: IssuesToolEvent): unknown {
  if (!event || typeof event !== "object") return undefined;
  return event.args ?? event.input ?? event.params ?? event.arguments;
}

// The event's own session id, `undefined` when the host gives none or throws: a rail that cannot learn
// which session an activity belongs to is answered by its drawn window instead.
function oddSessionId(ctx: IssuesContext | null | undefined): string | undefined {
  try {
    const id = ctx && ctx.sessionManager && typeof ctx.sessionManager.getSessionId === "function"
      ? ctx.sessionManager.getSessionId()
      : undefined;
    return typeof id === "string" && id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

// The checkout a panel's read runs in: inside a worktree that is the worktree, never the principal, and
// anything that cannot resolve to a Git root fails closed instead of guessing a directory. It is the
// AWAITED read (`repoIdentityAsync`, the same two fixed `git rev-parse` probes), because every caller is
// an interactive panel and `spawnSync` here froze the whole session for the child's lifetime — which is
// exactly the «se traba a veces» report — while a slow mount made that lifetime seconds long.
async function oddCheckoutRootAsync(cwd: string): Promise<string | null> {
  try {
    const git = libRequire("worktree-git.js");
    const repo = await git.repoIdentityAsync(cwd, { runAsync: libRunner(git) });
    if (repo && typeof repo.root === "string" && repo.root.length > 0) return repo.root;
  } catch {
    // Not a Git checkout, or git is unavailable: fail closed below.
  }
  return null;
}

// How many rows a panel may paint: the host's own terminal when it answers one, and a 24-row fallback
// whose frame every terminal can hold.
function oddTerminalRows(hostTui: IssuesHostTui | null | undefined): number {
  try {
    const rows = hostTui && hostTui.terminal ? hostTui.terminal.rows : undefined;
    if (rows !== undefined && Number.isFinite(rows) && rows > 0) return rows;
  } catch {
    // A hostile host object never breaks the panel.
  }
  return 24;
}

// ---------------------------------------------------------------------------
// `/issues` (T3 S1,S3): a full-screen issues reader over the CURRENT checkout's
// repository issues, through this package's own migrated pieces
// (lib/issues/gh-issues.ts for `gh`, lib/issues/issues-view.ts for the pure view).
//
// GATED INVOCATION: the command is registered eagerly at load so it is always
// discoverable; the session-start `gh` check only decides whether it may open.
// Without an authenticated `gh`, one notification per session names what is
// missing and the command that fixes it, and the handler re-emits it instead
// of opening. The three scoped tabs read cursor search pages (author:@me,
// assignee:@me, involves:@me -author:@me) and are the only reads opening costs;
// the `All` view (the `g` shortcut, never a tab) reads the repository's own
// open issue connection, unfiltered — a filtered `All` is a capped search
// instead. The detail asks for authoritative metadata, and the
// `o` key opens `gh issue view <n> --web -R <pinned>` through a fixed argv
// (never a shell, never an invented opener), with the TUI suspended for the
// open. Assignment to a checkout is deliberately absent: this reader is
// read-only about the worktree↔issue association (S1/S4).
// ---------------------------------------------------------------------------

let issuesTuiLoader: () => Promise<any> = () => import("@earendil-works/pi-tui");

function setIssuesTuiLoader(loader: () => Promise<any>) {
  issuesTuiLoader = loader;
}

// The three scoped buckets are disjoint at the source: `involved` excludes the
// viewer's own issues (they already own a row in `mine`). Each query asks gh
// for last-update ordering so no client re-sorts. `All` is NOT a tab: it is the
// interactive reader's shortcut view (S1/S2) — every open issue of the
// repository, with nothing inferred or deduplicated against the three scoped
// ones, marked `lazy` so the mount-time prefetch skips it and it is read the
// first time the reader's shortcut key enters it.
const ISSUES_PAGE_QUERIES = [
  { id: "mine", label: "My issues", query: "author:@me sort:updated-desc" },
  { id: "assigned", label: "Assigned", query: "assignee:@me sort:updated-desc" },
  { id: "involved", label: "Involved", query: "involves:@me -author:@me sort:updated-desc" },
];

const ISSUES_INTERACTIVE_BUCKETS = [
  ...ISSUES_PAGE_QUERIES,
  // `connection: true` marks the ONE bucket read from the repository's issue
  // connection instead of the search API: GitHub refuses to page a search
  // past 1000 matches, while `repository.issues` walks to its end with an
  // exact total. `query` stays the bucket's search scope for a typed reader
  // query; it is never forwarded to the connection, which takes no text — which
  // is why a FILTERED `All` read is a capped search and the view marks that
  // count inexact (S5). `lazy` keeps it out of the tab bar, the tab cycle and
  // the prefetch, so opening `/issues` costs the three scoped reads.
  { id: "all", label: "All", query: "sort:updated-desc", connection: true, lazy: true },
];

const ISSUES_FETCH_PAGE_SIZE = 30;

// A failed gate notifies once per session (module lifetime == session). The
// flag flips only when an alert is handed to notify, so a startup without UI
// never consumes the session's single alert.
let issuesGateNotified = false;
// `null` = not probed yet, `true` = gh was usable this session, `false` = the
// last probe failed. Registration is eager; this state gates ONLY the open.
let issuesGateOpen: boolean | null = null;
// S5 (T8): the probe `session_start` dispatched, and the generation it ran in.
// Nothing in `session_start` awaits it; a surface that needs the verdict (`/issues`)
// awaits this same promise instead of starting a second probe. The generation moves
// on at every session start and shutdown, so a verdict the previous checkout is
// still holding lands nowhere instead of gating the session that replaced it.
// The probe `session_start` dispatched, with the generation it ran in: a verdict from a session that
// has ended lands nowhere.
let issuesGateProbe: { generation: number; run: Promise<unknown> } | null = null;
let issuesGateGeneration = 0;

// S3 (issues-sidebar): the rail section beside the `/issues` reader. The shell API's
// RUNTIME is this package's own code (`lib/shell-api/`), and the API OBJECT is read from its
// published slot, exactly as a third-party plugin reads it; the section reads ONE in-process
// snapshot per frame and refreshes on its frame TTL and on the session's own activity behind
// the floor below — never at `session_start`, and never while it is hidden (T13).
// S3 (activity floor): a frame only exists when the host has a reason to produce
// one, so the TTL never fires on a session that is merely in use. The session's
// own events ask for a read at most once per this floor.
const ISSUES_SIDEBAR_ACTIVITY_FLOOR_MS = 30000;
// S10 (T8, L9): what the user asked for in his own words ("deberia ser algo que
// compruebe cada cierto tiempo nomas, como cada 10seg o 20seg") and what the
// parent decided: while the section is DRAWN, one self-scheduled, unref'd timer
// reads the rail at this floor. It is the reason an idle session is no longer
// stale, and the activity hooks below never add a read on top of it.
const ISSUES_SIDEBAR_TIME_FLOOR_MS = 20000;
// S10 (T9, L9): a `bash` command that mutates an issue or a pull request forces
// ONE read after its result — capped to one per this floor, so a script running
// several `gh` writes cannot storm the API.
const ISSUES_SIDEBAR_FORCED_FLOOR_MS = 5000;
// S3 amended (T13, L11: "estas comprobaciones se hacen solo si la sidebar de
// issues esta mostrada, o sea, no hidden"): the DRAWN WINDOW. The activity hooks
// read only while the section was drawn in the last two minutes, and S10 (T8)
// makes it the floor timer's own stop window — the timer stops by itself once the
// section leaves it — so a section the human hid stops the network for good once
// the window passes (no child process, no timer), and showing it again starts
// from `loading…`.
const ISSUES_SIDEBAR_DRAWN_WINDOW_MS = 120000;
// S4 (issues-startup-performance T3): the ONE bound the read cache and its disk
// half share. `lib/issues/related-issues-cache.ts` measures how long a FULL read stays
// authoritative from the last full apply; the loader holds a stored entry to the
// SAME bound before it hydrates it, so persistence can never turn a stale entry
// into a fresh one.
const ISSUES_CACHE_FULL_TTL_MS = 600000;
// The most recent `session_start` context: the section's `load` and `open`
// belong to the checkout the session runs in, not to whatever cwd this process
// happens to have. It lives on the process-wide slot `lib/extension-support/session-context.ts`,
// read here through `sessionContext()`: the card that resolves its cwd on every paint is not
// this file's code for long, and a `let` here would be a second answer to the same question.
// T18 (S11): the live binding of the rail section. `issuesSidebarHandle` is the
// section module's handle (its `dispose()` is what finally stops the floor timer),
// `issuesSidebarDisposer` is the shell API's own unregister for it, and
// `issuesSidebarApi` is the published shell API object the bash design was registered
// on. A new publication (a republished shell API) is a new object and therefore a
// new binding; the previous one is torn down before the new one is made, exactly
// like the file picker's own shell API contribution.
let issuesSidebarHandle: any = null;
let issuesSidebarDisposer: (() => unknown) | null = null;
let issuesSidebarApi: any = null;
let issuesSidebarSubscribed = false;
// S9 (issues-sidebar T14): the process-local cache of the three scoped issue
// views. It is pure (`lib/issues/related-issues-cache.ts`), keyed by the PROVEN repository
// identity, and it is the layer that decides what a read means. Its DISK half is
// `lib/issues/issues-cache-store.ts` (S4/T3 of issues-startup-performance), reached from
// the async loader alone; a session boundary no longer clears these entries.
let issuesSidebarCache: any = null;
// S4 (T3): the disk half, built lazily like the cache. Missing or broken, the
// read is exactly the in-process one it always was.
let issuesCacheStore: any = null;
// S21 (T17): identities a panel write invalidated because it changed the
// VIEWER's own assignment. Dropping the entry is what makes `plan` answer the
// FULL read, but the disk half would hydrate that same stale entry back before
// `plan` sees the drop (an entry past the window is the only one the store
// refuses), so the identity is marked here until a full read lands: the next
// read of it skips hydration. It is keyed by repository identity like the cache
// itself, survives a session boundary for the same reason the disk half does,
// and costs nothing once the read replaces the document.
const issuesSidebarFullReadIdentities = new Set<string>();
// T15 (S9, defect 4): the cache wiring's generation. Every read captures it when
// it STARTS and may write its answer only while it is still current; a session
// boundary, a shutdown or a rebinding moves it on, so a read that outlived its
// session can never apply its answer to the cache the next session reads. A
// discarded answer still returns its rows to the section, whose own token decides
// whether they paint.
let issuesSidebarCacheGeneration = 0;
// T15 (S9, defect 5): every read is numbered when it STARTS (before any await), so
// the cache can ignore an answer that is older than the last one applied for the
// same identity — a full read that finishes late never overwrites a newer one.
let issuesSidebarReadSequence = 0;
// S1 (issues-sidebar-click T1): ONE rail open at a time. A click on a row (or on
// the overflow row) takes this token SYNCHRONOUSLY before `sendUserMessage`, so
// two clicks in the same tick cannot both pass, and a click while it is held does
// nothing at all: no second command, no overlay, no notice, no paint. The command
// the host runs next RELEASES it — right before the overlay mounts, and on every
// early return or throw before that — and the bounded timer below is the backstop,
// because `sendUserMessage` returns `void` by contract: a command the host never
// runs must not leave the rail dead. The token remembers the session generation
// it was taken under (`issuesSidebarCacheGeneration`, the clock the cache already
// uses), so a click left over by a previous session is inert and can never block
// the next one.
const ISSUES_PANEL_OPEN_GUARD_MS = 10000;
let issuesPanelOpenToken: IssuesPanelOpenToken | null = null;
let issuesPanelOpenTimer: ReturnType<typeof setTimeout> | null = null;
// S2 (issues-sidebar-click T1, second half): the rail row carries the identity the
// section proved when it READ that row, and the click leaves it here as a ONE-SHOT
// hint for the numbered open it dispatches — so that open pins exactly that identity
// with no probe at all. It lives beside the token and is cleared with it, so a hint
// can never outlive the open (`releaseIssuesPanelOpen`).
let issuesPanelOpenHint: { number: number; generation: number; identity: string } | null = null;

function clearIssuesPanelOpenTimer() {
  if (issuesPanelOpenTimer === null) return;
  const timer = issuesPanelOpenTimer;
  issuesPanelOpenTimer = null;
  try {
    clearTimeout(timer);
  } catch {
    // A host timer that cannot be cancelled still fires into a released guard.
  }
}

// Idempotent, and scoped to one token when one is named, so a release can never
// clear a NEWER open's guard.
function releaseIssuesPanelOpen(token?: IssuesPanelOpenToken) {
  if (token !== undefined && issuesPanelOpenToken !== token) return;
  clearIssuesPanelOpenTimer();
  issuesPanelOpenToken = null;
  // The hint belonged to the open that token guarded: released with it, so no
  // click's identity can ever outlive the open it was taken for.
  issuesPanelOpenHint = null;
}

// Only a token from the CURRENT session generation blocks: `session_start`,
// `session_shutdown` and a shell API rebinding each move that generation on.
function issuesPanelOpenBlocked() {
  if (issuesPanelOpenToken === null) return false;
  return issuesPanelOpenToken.generation === issuesSidebarCacheGeneration;
}

// S2: the one-shot hint a rail click left for the numbered open it dispatched. It
// applies to the SAME number only, and only in the generation it was recorded
// under; taking it consumes it, so the next open of that number proves the identity
// again. A hint for another number is left alone (its own open may still come, and
// any release clears it).
function takeIssuesPanelOpenHint(number: unknown) {
  const hint = issuesPanelOpenHint;
  if (hint === null) return null;
  if (!Number.isInteger(number) || hint.number !== number) return null;
  if (hint.generation !== issuesSidebarCacheGeneration) return null;
  issuesPanelOpenHint = null;
  return hint.identity;
}

function armIssuesPanelOpenGuard(token: IssuesPanelOpenToken) {
  clearIssuesPanelOpenTimer();
  let timer = null;
  try {
    timer = setTimeout(() => {
      releaseIssuesPanelOpen(token);
    }, ISSUES_PANEL_OPEN_GUARD_MS);
  } catch {
    timer = null;
  }
  // Unref'd: the interval is a safety net for the rail, never a reason for the
  // process to stay alive.
  if (timer && typeof timer.unref === "function") {
    try {
      timer.unref();
    } catch {
      // A host timer without a working unref still bounds the wait.
    }
  }
  issuesPanelOpenTimer = timer;
}

function issuesPageQuery(spec: any, rawQuery: unknown): string {
  const extra = typeof rawQuery === "string" ? rawQuery.trim() : "";
  return extra === "" ? spec.query : `${spec.query} ${extra}`;
}

function issuesListArgs(query: string, state: unknown) {
  return {
    query,
    state: state === "closed" ? "closed" : "open",
    page: 1,
    pageSize: ISSUES_FETCH_PAGE_SIZE,
  };
}

function issuesScopeLabel(name: unknown): string {
  return typeof name === "string" && name.length > 0 ? name : "gh's default repository";
}

function issuesScopeDriftLine(currentName: unknown, pinnedName: unknown, command: string = "/issues"): string {
  // D10 (S2): the refusal names the panel whose rows moved, so a `/prs` action
  // is never told to reopen `/issues`. Both sentences are built here so the two
  // panels cannot drift apart.
  const what = command === "/prs" ? "pull request list" : "issue list";
  return `the checkout's repository changed since this ${what} loaded (now ${issuesScopeLabel(currentName)} instead of ${issuesScopeLabel(pinnedName)}); reopen ${command}`;
}

// The TUI hands the terminal to another program: a browser open must give it
// up first, exactly like the odd viewer's editor open. `stop()` is the host's
// own suspend; `start()` plus a forced repaint take the terminal back once the
// child has been waited for.
//
// `preserveScreen: true` is part of that contract, not a detail. Pi's TUI runs
// in the alternate screen, and a BARE `stop()` exits it by printing the whole
// last frame into the normal buffer (pi-tui `TuiAltScreen.afterTerminalStop`),
// so every `o` press stamps one copy of the sidebar into scrollback and the
// open reads as a cut. Pi's own suspend passes the same option when it is in
// fullscreen mode. A host that is not on the alternate screen ignores it, and a
// host without `stop()` keeps the previous behaviour untouched.
// The `o`-key browser opener: `gh issue view <n> --web` through the file's own
// fixed-argv runner (never a shell, never xdg-open). `-R <owner/name>` is the
// repository the LIST was loaded from, bound when the list loads and passed at
// press time — an issue number on screen always opens the issue it was read
// from, even if the checkout's remote moved while the reader is open. The identity
// is normalized with the same function every pinned read uses before it reaches
// `-R`, so no raw value can ever move this open: a value that does not normalize
// is not an identity, and the opener keeps its own "nothing loaded yet" refusal.
// The `o` opener, one fixed argv per kind: `gh issue view <n> --web -R <pinned>`
// or `gh pr view <n> --web -R <pinned>`, never a shell and never an invented
// opener, with `-R` the identity the LIST was read from.
function githubItemOpenInBrowser(hostTui: IssuesHostTui | null | undefined, cwd: string, kind: string, number: unknown, pinnedIdentity: unknown): Promise<any> {
  const label = kind === "pr" ? "pr" : "issue";
  try {
    const gh = libRequire("gh-issues.js");
    const git = libRequire("worktree-git.js");
    if (!git || typeof git.runArgvAsync !== "function") {
      return Promise.resolve({ ok: false, error: "cannot open the browser: no fixed-argv runner" });
    }
    const normalized = typeof pinnedIdentity === "string"
      && gh && typeof gh.normalizeScopeIdentity === "function"
      ? gh.normalizeScopeIdentity(pinnedIdentity, process.env)
      : null;
    if (!normalized || normalized.ok !== true || typeof normalized.identity !== "string"
      || normalized.identity.length === 0) {
      return Promise.resolve({ ok: false, error: "the issue list has not loaded a repository yet" });
    }
    const bin = gh && typeof gh.ghBinary === "function" ? gh.ghBinary({}) : "gh";
    const argv = [label, "view", String(number), "--web", "-R", normalized.identity];
    // The child runs on pipes and never touches the terminal, so the host TUI is
    // NOT suspended for it: stopping and restarting Pi's renderer to open a URL
    // left the screen on the plain shell, repainting nothing (the reported bug,
    // and why this is a plain bounded read now). Opening a browser is not an
    // interactive child; `lib/shared/open-external.ts` stays the one opener that
    // suspends, because an editor really does need the terminal.
    return (async () => {
      const res = await git.runArgvAsync(bin, argv, { cwd, timeoutMs: 30000 });
      if (!res) return { ok: false, error: `cannot open ${label} #${number} in the browser` };
      if (res.error) return { ok: false, error: res.error };
      if (typeof res.status === "number" && res.status !== 0) {
        const stderr = (res.stderr || "").trim().split("\n")[0];
        return { ok: false, error: stderr || `cannot open ${label} #${number} in the browser (gh exited with status ${res.status})` };
      }
      return { ok: true };
    })();
  } catch (err) {
    return Promise.resolve({ ok: false, error: (err && (err as { message?: unknown }).message) || `cannot open ${label} #${number} in the browser` });
  }
}

function issuesOpenInBrowser(hostTui: IssuesHostTui | null | undefined, cwd: string, number: unknown, pinnedIdentity: unknown): Promise<any> {
  return githubItemOpenInBrowser(hostTui, cwd, "issue", number, pinnedIdentity);
}

function prsOpenInBrowser(hostTui: IssuesHostTui | null | undefined, cwd: string, number: unknown, pinnedIdentity: unknown): Promise<any> {
  return githubItemOpenInBrowser(hostTui, cwd, "pr", number, pinnedIdentity);
}

function issuesWrapFailure(promise: unknown, what: string): Promise<any> {
  return Promise.resolve(promise).then((res) => {
    if (res && typeof res === "object") return res;
    return { ok: false, error: `${what}: unexpected result` };
  }).catch((err) => ({ ok: false, error: (err && (err as { message?: unknown }).message) || `${what}: failed` }));
}

// The no-UI fallback: the three bucket reads happen together, in order, for
// one state. Partial failure keeps the successful pages and reports the first
// error; when every bucket fails the result is `{ok:false}` so the caller
// never reports fake rows.
async function issuesFetchPages(gh: any, cwd: string, state: unknown, scope: unknown): Promise<any> {
  const outcomes = await Promise.all(ISSUES_PAGE_QUERIES.map(async (spec) => {
    const empty = { id: spec.id, label: spec.label, issues: [], total: 0, truncated: false };
    try {
      const res = await gh.listIssues(issuesListArgs(spec.query, state), { cwd, scope });
      if (res && res.ok === true) {
        return {
          ok: true,
          error: null,
          page: {
            id: spec.id,
            label: spec.label,
            issues: res.issues,
            total: res.total,
            truncated: res.truncated === true,
          },
        };
      }
      return { ok: false, error: (res && res.error) || "gh issue list failed", page: empty };
    } catch (err) {
      return { ok: false, error: (err && (err as { message?: unknown }).message) || "gh issue list failed", page: empty };
    }
  }));
  const pages = outcomes.map((outcome) => outcome.page);
  const firstError = outcomes.find((outcome) => outcome.ok !== true);
  if (!outcomes.some((outcome) => outcome.ok === true)) {
    return { ok: false, error: (firstError && firstError.error) || "gh issue list failed", pages };
  }
  return { ok: true, pages, loadError: firstError ? firstError.error : null };
}

// The ONE identity a browser open is bound to, proven in one order and one
// place: `/issues` pins it when its list loads (S5 of the issues reader) and the
// related-issues section reads and opens with it (issues-sidebar S4/S6), so the
// list and the row click always name the same repository. A non-empty GH_REPO is
// the caller's own scope and is normalized as given; otherwise the checkout's own
// scope decides, and a checkout with ONE remote has no scope identity to pin
// (nothing to disambiguate), so gh's own resolution is normalized instead. Every
// answer is one HOST-QUALIFIED `<host>/<owner>/<repo>` string — the form gh
// accepts for both GH_REPO and `-R` — and the host is part of it, because the
// same owner/name on a fork's server and on an enterprise server are different
// repositories.
async function issuesBrowserRepoIdentity(gh: any, checkoutRoot: string, fresh?: unknown): Promise<any> {
  const envRepo = typeof process.env.GH_REPO === "string" && process.env.GH_REPO.trim() !== ""
    ? process.env.GH_REPO.trim()
    : null;
  if (envRepo !== null) {
    const normalized = gh.normalizeScopeIdentity(envRepo, process.env);
    if (!normalized || normalized.ok !== true) {
      return { ok: false, error: (normalized && normalized.error) || "cannot normalize the GH_REPO identity" };
    }
    return { ok: true, identity: normalized.identity };
  }
  let scope = null;
  try {
    scope = await gh.checkoutRepoScope({ cwd: checkoutRoot, fresh: fresh === true });
  } catch {
    scope = null;
  }
  if (!scope || scope.ok !== true) {
    return { ok: false, error: (scope && scope.error) || "cannot resolve this checkout's own repository" };
  }
  if (typeof scope.identity === "string" && scope.identity.length > 0) {
    return { ok: true, identity: scope.identity };
  }
  // A checkout with one remote has nothing to disambiguate, so gh resolves it;
  // the answer is qualified with the host gh itself would use (GH_HOST, else
  // github.com), never left as a host-less name.
  let reported = null;
  try {
    reported = await gh.reportedRepoName({ cwd: checkoutRoot, scope: null });
  } catch {
    reported = null;
  }
  if (!reported || reported.ok !== true
    || typeof reported.nameWithOwner !== "string" || reported.nameWithOwner.length === 0) {
    return {
      ok: false,
      error: (reported && reported.error) || "cannot resolve this checkout's repository",
      // gh's own verdict when the checkout has no remote at all: nothing to
      // resolve FROM. The rail draws that as a state; every other caller keeps
      // the failure sentence it has always shown.
      ...(reported && reported.noRemote === true ? { noRemote: true } : {}),
    };
  }
  const normalized = gh.normalizeScopeIdentity(reported.nameWithOwner, process.env);
  if (!normalized || normalized.ok !== true) {
    return { ok: false, error: (normalized && normalized.error) || "cannot normalize the repository identity" };
  }
  return { ok: true, identity: normalized.identity };
}

// S1 (issues-sidebar-click T1): the rail click that dispatched this command — if
// one did — owns the single-flight guard, and EVERY exit of the open releases it:
// the early returns below, a throw, and the moment the overlay mounts (which is
// where `openIssuesPanel` releases it, before the human is looking at it). The
// release is scoped to the token captured HERE, so a typed `/issues` (which owns
// no token) releases nothing and can never clear a newer click's guard.
async function executeIssues(rawArgs: string | undefined, ctx: IssuesContext, checkoutRoot: string, pi: IssuesHost): Promise<void> {
  const openToken = issuesPanelOpenToken;
  const releaseOpen = () => {
    if (openToken === null) return;
    releaseIssuesPanelOpen(openToken);
  };
  try {
    return await openIssuesPanel(rawArgs, ctx, releaseOpen, checkoutRoot, pi);
  } finally {
    releaseOpen();
  }
}

// S3 (issues-startup-performance T2): `checkoutRoot` is the local resolution the
// command's own gate ALREADY performed (one `git rev-parse` pair) — handed over so
// the open never pays for a second one. Absent, the open resolves it itself exactly
// as before.
async function openIssuesPanel(rawArgs: string | undefined, ctx: IssuesContext, releaseOpen: () => void, resolvedCheckoutRoot: string, pi: IssuesHost): Promise<void> {
  const notify = ctx && ctx.ui ? ctx.ui.notify : undefined;
  const raw = String(rawArgs ?? "").trim();
  // S7: `/issues <number>` (also `#<number>`) opens the same panel on one
  // issue. ONLY a bare positive integer is accepted; every other argument keeps
  // this command's original refusal, so `/issues`, a typo and a second argument
  // behave exactly as before. The number adds nothing before the gate, the
  // checkout resolution or the identity pin — they all run as for a plain open.
  let initialIssue = null;
  if (raw !== "") {
    const match = /^#?(\d+)$/.exec(raw);
    const number = match ? Number(match[1]) : NaN;
    if (!match || !Number.isInteger(number) || number <= 0) {
      if (typeof notify === "function") notify(`Unknown option "${raw}". Use /issues.`, "error");
      return;
    }
    initialIssue = number;
  }
  const cwd = toolCwd(ctx);
  // The reader belongs to the checkout the session runs in: inside a worktree
  // that is the worktree, never the principal. Anything that cannot resolve to
  // a Git root fails closed instead of guessing.
  const checkoutRoot = typeof resolvedCheckoutRoot === "string" && resolvedCheckoutRoot.length > 0
    ? resolvedCheckoutRoot
    : await oddCheckoutRootAsync(cwd);
  if (!checkoutRoot) {
    if (typeof notify === "function") notify(notGitRepositoryLine(cwd), "info");
    return;
  }
  let gh = null;
  try {
    gh = libRequire("gh-issues.js");
  } catch (err) {
    if (typeof notify === "function") notify(`issues: cannot load the gh client: ${(err && (err as { message?: unknown }).message) || err}`, "error");
    return;
  }
  // S2 (issues-sidebar-click T1, second half): a click on a rail row carries the
  // identity the section proved when it READ that row, and this consumes it as a
  // one-shot hint: that exact identity is pinned with NO probe at all — no `git`,
  // no `gh`, no cached-scope read — so the first frame paints as soon as the TUI
  // helper is loaded. The issue number belongs to the repository the row was read
  // from, so opening THAT repository is the right target even if the checkout has
  // moved since; nothing that mutates rides it, because every action still
  // re-proves the checkout fresh in `scopeDrift` and refuses on drift. A numbered
  // open without a matching hint (a typed `/issues 12`, a stale generation, a hint
  // for another number) takes the cached-scope pin below, and a plain `/issues`
  // keeps the fresh proof.
  const hintedIdentity = initialIssue === null ? null : takeIssuesPanelOpenHint(initialIssue);
  // The repository identity is PINNED when the list loads, as ONE
  // HOST-QUALIFIED string (`<host>/<owner>/<repo>`, the form gh accepts for
  // GH_REPO and `-R`). The proof itself is the shared helper, so the sidebar
  // section opens the same repository this reader does.
  // Every later read, every action and the `o` opener bind exactly that string.
  const effectiveRepo = async (fresh?: unknown) => issuesBrowserRepoIdentity(gh, checkoutRoot, fresh);
  // S2 (issues-sidebar-click T1): a numbered open — the form the rail dispatches —
  // pins the identity the checkout already proved for the rail's read, so its
  // first frame no longer waits on a fresh `git`/`gh` proof. A typed `/issues`
  // keeps that fresh proof, and a cached pin that cannot be read falls back to it
  // ONCE. Nothing that mutates rides this: `scopeDrift` still re-proves the
  // checkout with a fresh read before every action.
  const pinIdentity = (fresh?: unknown) => effectiveRepo(fresh)
    .catch(() => ({ ok: false, error: "cannot resolve this checkout's own repository" }));
  let pinnedRepo: any;
  let pinnedPromise: Promise<any> | null = null;
  const pinRepo = async () => {
    if (pinnedRepo !== undefined) return pinnedRepo;
    if (pinnedPromise === null) {
      const pin = hintedIdentity !== null
        // The click already named the repository this panel opens: pin it as given.
        ? Promise.resolve({ ok: true, identity: hintedIdentity })
        : (initialIssue === null
          ? pinIdentity(true)
          : pinIdentity(false).then((cached) => (cached && cached.ok === true ? cached : pinIdentity(true))));
      pinnedPromise = pin.then((pinned) => {
        pinnedRepo = pinned;
        return pinned;
      });
    }
    return pinnedPromise;
  };
  const pinnedReadArgs = async (): Promise<any> => {
    const pinned = await pinRepo();
    if (!pinned || pinned.ok !== true) {
      return { ok: false, error: (pinned && pinned.error) || "cannot resolve this checkout's own repository" };
    }
    return { ok: true, args: { cwd: checkoutRoot, scope: pinned.identity } };
  };
  // An action runs only while the checkout still resolves to the displayed
  // repository — a resolution failure (including a corrupt configuration)
  // refuses — and then BINDS the pinned name, so it can never send a displayed
  // issue number to another repository.
  const scopeDrift = async () => {
    const pinned = await pinRepo();
    if (!pinned || pinned.ok !== true) {
      return { ok: false, error: (pinned && pinned.error) || "cannot resolve this checkout's own repository" };
    }
    const current = await effectiveRepo(true);
    if (!current || current.ok !== true) {
      return { ok: false, error: (current && current.error) || "cannot verify this checkout's own repository" };
    }
    if (current.identity !== pinned.identity) {
      return { ok: false, error: issuesScopeDriftLine(current.identity, pinned.identity) };
    }
    return { ok: true, scope: pinned.identity };
  };
  // One page per request, straight through the real client. The bucket id
  // selects the EXACT source query; an unknown bucket is an explicit failure
  // and never reaches a subprocess. A typed query rides along as additional
  // search text, so the read searches the COMPLETE bucket. A client error
  // (including the GitHub 1000-match search cap) passes through unchanged.
  const loadIssuePage = (request: any = {}) => {
    const spec: any = ISSUES_INTERACTIVE_BUCKETS.find((bucket) => bucket.id === request.bucketId);
    if (!spec) return { ok: false, error: `unknown issues bucket "${String(request.bucketId)}"` };
    const asked = Number(request.limit);
    const limit = Number.isFinite(asked) ? Math.min(1000, Math.max(1, Math.floor(asked))) : 1;
    const cursor = request.cursor == null || request.cursor === "" ? null : String(request.cursor);
    const typed = typeof request.query === "string" ? request.query.trim() : "";
    return issuesWrapFailure((async () => {
      const pinned = await pinnedReadArgs();
      if (pinned.ok !== true) return pinned;
      // The unfiltered `All` bucket reads the repository's issue CONNECTION:
      // cursor-paged to its end with an exact total, instead of a search capped
      // at 1000 matches. It takes NO search text, so only an EMPTY reader query
      // takes this path; a typed query stays on the search API, whose cap is
      // reported honestly rather than routed around.
      if (spec.connection === true && typed === "") {
        if (typeof gh.getIssueConnectionPage !== "function") {
          return { ok: false, error: "cannot read issues: the gh client has no unfiltered issue connection reader" };
        }
        return await gh.getIssueConnectionPage({ after: cursor, first: limit }, pinned.args);
      }
      return await gh.getIssuePage(
        { query: issuesPageQuery(spec, request.query), after: cursor, first: limit },
        pinned.args,
      );
    })(), "cannot read issues");
  };
  const loadLabels = async () => {
    const pinned = await pinnedReadArgs();
    if (pinned.ok !== true) return pinned;
    return await gh.listLabels(pinned.args);
  };
  // The assignee editor's candidates are the repository's assignable users,
  // read lazily on the editor's first open and scoped to this checkout.
  const loadAssignees = async () => {
    const pinned = await pinnedReadArgs();
    if (pinned.ok !== true) return pinned;
    return await gh.listAssignableUsers(pinned.args);
  };
  const checkoutName = path.basename(checkoutRoot);
  // Pin the identity before the overlay mounts, so the first screenful is not
  // a git probe per gh call and every row is read from that one repository. S2
  // (issues-sidebar-click T1): the TUI helper load runs WITH the pin instead of
  // behind it — it is local work, and waiting for the identity first put it on
  // the path the human waits on.
  const helpersPromise = Promise.resolve()
    .then(() => issuesTuiLoader())
    .catch(() => null);
  const [helpers] = await Promise.all([helpersPromise, pinRepo()]);
  if (!helpers || !ctx || !ctx.ui || typeof ctx.ui.custom !== "function") {
    // No interactive host: read once so the one-line notice states a real
    // total, then say the viewer needs an interactive session.
    const pinned = await pinnedReadArgs();
    const loaded = pinned.ok === true
      ? await issuesFetchPages(gh, checkoutRoot, "open", pinned.args.scope)
      : { ok: false, error: pinned.error, pages: [] };
    const pages = Array.isArray(loaded.pages) ? loaded.pages : [];
    if (typeof notify === "function") {
      if (loaded.ok !== true) {
        notify(`issues: ${loaded.error || "gh issue list failed"}`, "info");
      } else {
        const total = pages.reduce((sum: number, page: any) => sum + (Array.isArray(page.issues) ? page.issues.length : 0), 0);
        notify(`issues: ${total} issue(s) across ${pages.length} pages (the viewer needs an interactive session)`, "info");
      }
    }
    return;
  }
  // The overlay factory's own host object is what the browser opener suspends.
  // Set just before the factory runs so no action can reach a stale host.
  let hostTuiRef: IssuesHostTui | null = null;
  // S6 (prs): the panel's own close, captured from the host's factory, so a
  // cross-panel click can end this panel before opening the other one.
  let closePanel = () => {};
  let panelClosed = false;
  const actions = {
    // Created names go through `gh label create` first, then the whole delta
    // through `gh issue edit`. A failure at either step returns honestly and
    // the view keeps the editor open with local state unchanged.
    editLabels: (number: number, add: unknown, remove: unknown, created?: unknown) => issuesWrapFailure((async () => {
      const gate = await scopeDrift();
      if (gate.ok !== true) return gate;
      const args = { cwd: checkoutRoot, scope: gate.scope };
      for (const name of Array.isArray(created) ? created : []) {
        if (typeof name !== "string" || name === "") continue;
        const made = await gh.createLabel({ name }, args);
        if (!made || made.ok !== true) return { ok: false, error: (made && made.error) || `cannot create label ${name}` };
      }
      return await gh.editLabels(number, { add, remove }, args);
    })(), "cannot edit labels"),
    postComment: (number: number, text: string) => issuesWrapFailure((async () => {
      const gate = await scopeDrift();
      if (gate.ok !== true) return gate;
      return await gh.commentIssue(number, text, { cwd: checkoutRoot, scope: gate.scope });
    })(), "cannot comment"),
    // Assignee toggles save only the add/remove delta through one fixed-argv
    // `gh issue edit`; the repository role check inside the client is the final
    // authority, so a refused save is reported, never assumed. S21 (T17): the
    // write's own answer says whether it touched the VIEWER's assignment, and
    // that is the one case where the rail's cache entry for this repository is
    // no longer true — so only that case invalidates it.
    editAssignees: (number: number, { add, remove }: { add: unknown; remove: unknown }) => issuesWrapFailure((async () => {
      const gate = await scopeDrift();
      if (gate.ok !== true) return gate;
      const result = await gh.editAssignees(number, { add, remove }, { cwd: checkoutRoot, scope: gate.scope });
      if (result && result.ok === true && result.self === true) {
        invalidateIssuesSidebarAssignment(gate.scope);
      }
      return result;
    })(), "cannot edit assignees"),
    setState: (number: number, state: any) => issuesWrapFailure((async () => {
      const gate = await scopeDrift();
      if (gate.ok !== true) return gate;
      return await gh.setIssueState(number, state, { cwd: checkoutRoot, scope: gate.scope });
    })(), "cannot change the issue state"),
    openBrowser: (number: number) => {
      if (pinnedRepo === undefined) return { ok: false, error: "the issue list has not loaded a repository yet" };
      if (pinnedRepo.ok !== true) {
        return { ok: false, error: pinnedRepo.error || "cannot resolve this checkout's own repository" };
      }
      return issuesOpenInBrowser(hostTuiRef, checkoutRoot, number, pinnedRepo.identity);
    },
    // S7 (prs): `enter` inserts `ISSUE #N` into the chat input and the view
    // closes itself; the text is never sent.
    insert: (text: string) => panelInsert(ctx, "issues", text),
    // S6 (prs): a click on one linked pull request opens `/prs N` in its place.
    openLinked: (link: any) => openLinkedPanel(pi, link, () => closePanel()),
  };
  // S8 (T4): the identity the panel just proved is the ONLY key that may seed
  // the first frame. Read ONCE, here, so every page of this mount comes from the
  // same entry; a cache entry for another repository (or no entry at all) seeds
  // nothing and this open is exactly the one this command always performed.
  const seededPages = pinnedRepo && pinnedRepo.ok === true
    ? issuesSidebarCachedPages(pinnedRepo.identity)
    : null;
  // S9 (T10): the bucket the numbered open starts on, chosen from the cache the
  // rail filled; a cold cache leaves the view's own fallback to decide.
  const initialBucket = initialIssue === null ? null : issuesSidebarInitialBucket(pinnedRepo, initialIssue);
  // S1 (issues-sidebar-click T1): the open is over the moment the panel mounts, so
  // the rail's clicks take effect again from the next frame on.
  releaseOpen();
  try {
    await ctx.ui.custom(
      (hostTui, theme, _keybindings, done) => {
        hostTuiRef = hostTui;
        closePanel = () => {
          if (panelClosed) return;
          panelClosed = true;
          try {
            done(null);
          } catch {
            // A host that refuses the close is still the host's own decision.
          }
        };
        return libRequire("issues-view.js").createIssuesView({
          // Bucket metadata only: the rows arrive page by page through
          // `loadIssuePage`, so no accumulated list is handed over. The three
          // scoped tabs are prefetched once at open, so none sits at a false
          // zero; `All` is marked lazy there, so the prefetch skips it and it is
          // read the first time the reader's shortcut key enters it (S1/S2).
          //
          // S8 (T4): a page the RAIL's cache answered is seeded instead, so the
          // first frame paints those rows. The seed is never the last word: the
          // mount always reads the visible bucket, every other seeded page
          // carries no `loaded` stamp, so the first activation reads it, and `r`
          // re-reads the bucket on screen — every seeded row is replaced by a
          // real answer.
          pages: ISSUES_INTERACTIVE_BUCKETS.map((spec: any) => {
            const seeded = seededPages === null ? null : seededPages.get(spec.id);
            if (seeded === null || seeded === undefined) {
              return { id: spec.id, label: spec.label, issues: null, lazy: spec.lazy === true };
            }
            return {
              id: spec.id,
              label: spec.label,
              issues: seeded.issues,
              lazy: spec.lazy === true,
              total: seeded.total,
              truncated: seeded.truncated,
            };
          }),
          loadIssuePage,
          // S7/S9: a numbered open starts on the bucket the cache says holds
          // the number (`assigned` when it is there, `mine` when it is only
          // there, `assigned` when the cache is cold) with that issue selected;
          // the command already refused anything that is not a positive
          // integer. A plain open passes neither option, so its mount is exactly
          // the previous one.
          ...(initialIssue === null ? {} : { initialBucket, initialIssue }),
          loadLabels,
          loadAssignees,
          checkoutName,
          prefetchBuckets: true,
          // `includeMetadata` carries the authoritative repository role, the
          // current assignees and the linked PR count into the view; without
          // it the view sees no confirmed capability and offers no editors.
          loadIssue: async (number: number) => {
            const pinned = await pinnedReadArgs();
            if (pinned.ok !== true) return pinned;
            return await gh.getIssue(number, { ...pinned.args, includeMetadata: true });
          },
          // No association props: a checkout carries no issue list, so nothing
          // is marked as assigned and nothing is saved.
          actions,
          helpers,
          theme,
          rowsAvailable: () => oddTerminalRows(hostTui),
          requestRender: () => {
            if (panelClosed) return;
            try {
              if (hostTui && typeof hostTui.requestRender === "function") hostTui.requestRender();
            } catch {
              // A repaint failure never breaks navigation.
            }
          },
          done,
        });
      },
      // Full screen like the odd viewer: the point of this surface is reading
      // long issues with their comments.
      { overlay: true, overlayOptions: { anchor: "center", width: "100%", maxHeight: "100%", margin: 0 } },
    );
  } catch {
    // A host that rejects the overlay degrades to one muted line.
    if (typeof notify === "function") notify("issues: the viewer could not open in this session", "info");
  }
}

// ---------------------------------------------------------------------------
// S1, S4-S7 (prs panel): `/prs`, the pull-request sibling of `/issues`.
//
// Every mechanism here is the issues one, deliberately: the SAME `gh` gate and
// session probe (invariant 24 — nothing on a session path waits on `gh`), the
// same full-screen overlay, the same single-flight open with its one-shot hint,
// the same pinned repository identity (invariant 6), the same fail-closed
// capabilities (invariant 7 — the view reads them from the pull request's own
// `permissions`, which T1 attaches with `includeMetadata`), the same `o` opener
// through one fixed argv (invariant 9), and the same `enter` insert / linked
// click seams the two views already implement.
//
// Cross-panel opening (S6): a click on a linked number CLOSES the panel it was
// clicked in and dispatches the other command through the SAME single-flight
// path a rail click uses, so two panels never stack. A dispatch that cannot
// happen (a host without `sendUserMessage`, one that throws) is refused
// visibly, exactly like a rail click's refusal.
// ---------------------------------------------------------------------------

// The four buckets the reader's tabs and its lazy `g` view name. The client
// derives the search qualifier from the bucket id (`author:@me`,
// `review-requested:@me`, `involves:@me -author:@me`) and reads the repository's own
// pull-request connection for an unfiltered `all`, exactly like the issues
// client. `lazy` keeps `all` out of the tab bar, the tab cycle and the prefetch.
const PRS_INTERACTIVE_BUCKETS = [
  { id: "mine", label: "My Pull Request" },
  { id: "review", label: "Needs My Review" },
  { id: "involved", label: "Involved" },
  { id: "all", label: "All", connection: true, lazy: true },
];
const PRS_FETCH_PAGE_SIZE = 30;
// The client fills one GraphQL request with at most this many rows; asking for
// more is a bug here, not a bigger read.
const PRS_PAGE_MAX = 100;

const PRS_PANEL_DISPATCH_FAILED = "the host cannot dispatch the /prs command here";
// One rail open at a time, the same bounded backstop the issues panel keeps:
// `pi.sendUserMessage` returns `void`, so a command the host never runs must not
// leave the rail dead. A token from a previous session generation is inert.
const PRS_PANEL_OPEN_GUARD_MS = 10000;
let prsPanelOpenToken: IssuesPanelOpenToken | null = null;
let prsPanelOpenTimer: ReturnType<typeof setTimeout> | null = null;
// S5 (T4): the bucket the rail's click named, for the ONE numbered open it
// dispatches. Cleared with the token it belongs to.
let prsPanelOpenHint: { number: number; generation: number; bucket: string | null } | null = null;

// The pull-request client is built ONCE per extension load and keeps the issue
// client INJECTED: `lib/issues/gh-prs.ts` refuses to require it (package-surface pins
// that), and the injected instance is the one whose runner seam and scope cache
// every read here shares with `/issues`.
let prsBoundClient: any = null;
let prsBoundIssues: any = null;

// S4 (T4): the rail's stored pull-request read, built lazily like the issues
// cache store so a host that never draws the rail never touches the file. A
// mutation the panel makes marks its identity here, so the stored entry is never
// offered back as if nothing had changed.
let prsRailDiskStore: any = null;
const prsRailStaleIdentities = new Set<string>();
// S4 (D9): ONE disk read serves BOTH halves of a flight — the section's cold
// start hydration (which paints the stored count while `gh` answers) and the
// loader's own fallback for a failed live read. The entry is remembered for the
// identity it was read for, so a second read of the same identity costs no file.
let prsRailStoredIdentity: string | null = null;
let prsRailStoredEntry: any = null;

function clearPrsRailStoredEntry(identity: unknown) {
  if (typeof identity !== "string" || identity.length === 0) {
    prsRailStoredIdentity = null;
    prsRailStoredEntry = null;
    return;
  }
  if (prsRailStoredIdentity !== identity) return;
  prsRailStoredIdentity = null;
  prsRailStoredEntry = null;
}

// The stored entry for ONE identity: `{ mine, review, counts, syncedAt }`, or
// `null` for an identity a panel write invalidated, a document that is missing,
// malformed, of a previous version or unreadable, and a host with no store at
// all. The `counts` are the bucket totals that slept beside the rows (T10b, S4,
// D15), already normalized by the store: a total it could not prove is `null`. It
// is read at most once per identity (a `null` is remembered too, so a machine with
// no cache file never asks the disk again), which is the same cost the loader
// paid before the cold start needed it: no flight reads this file twice.
async function loadStoredRailPullRequests(identity: string): Promise<any> {
  if (typeof identity !== "string" || identity.length === 0) return null;
  if (prsRailStaleIdentities.has(identity)) return null;
  if (prsRailStoredIdentity === identity) return prsRailStoredEntry;
  const store = prsRailStore();
  if (store === null) return null;
  let stored = null;
  try {
    stored = await store.load(identity);
  } catch {
    stored = null;
  }
  // A write made while the disk was answering owns the answer: it is never
  // remembered, so nothing paints an entry the panel just invalidated.
  if (prsRailStaleIdentities.has(identity)) return null;
  prsRailStoredIdentity = identity;
  prsRailStoredEntry = stored && Array.isArray(stored.mine) && Array.isArray(stored.review) ? stored : null;
  return prsRailStoredEntry;
}

// S1/S8 (T22): `/issues` paints its first frame from the rail's in-process cache
// (`issuesSidebarCachedPages`), and `/prs` must open just as fast. The rail's
// pull-request read and the stored-entry load both land in the same in-memory
// pair, so this reader is synchronous — no child, no disk read on the open path —
// and it answers only for the identity the panel just PROVED, never for another
// repository's rows. A bucket with no rows seeds nothing, so every page keeps
// exactly the behaviour it had before this seed existed.
function prsRailCachedPages(identity: string): any {
  if (typeof identity !== "string" || identity.length === 0) return null;
  if (prsRailStaleIdentities.has(identity)) return null;
  if (prsRailStoredIdentity !== identity) return null;
  const entry = prsRailStoredEntry;
  if (!entry || typeof entry !== "object") return null;
  const counts = storedRailCounts(entry);
  const pages = new Map();
  for (const id of ["mine", "review"]) {
    const rows = Array.isArray(entry[id]) ? entry[id] : [];
    if (rows.length === 0) continue;
    const total = counts && Number.isFinite(Number(counts[id])) ? Number(counts[id]) : rows.length;
    // A total below its own rows is not a count: the store already refuses one,
    // and this reader never invents one either.
    pages.set(id, { rows, total: total >= rows.length ? total : rows.length });
  }
  return pages.size === 0 ? null : pages;
}

// T10b (S4, D15): the bucket totals a stored entry carries, or `null` when it
// carries none. The store already dropped every total it could not prove (one
// below its own rows, one that is not a count), so what arrives here is exactly
// what the section's own count may add to the rows it paints.
function storedRailCounts(stored: any): any {
  if (!stored || typeof stored !== "object") return null;
  const counts = stored.counts;
  if (!counts || typeof counts !== "object" || Array.isArray(counts)) return null;
  return {
    mine: counts.mine === undefined ? null : counts.mine,
    review: counts.review === undefined ? null : counts.review,
  };
}

function prsClient(): any {
  const issues = libRequire("gh-issues.js");
  if (prsBoundClient !== null && prsBoundIssues === issues) return prsBoundClient;
  const factory = libRequire("gh-prs.js");
  if (!factory || typeof factory.createPrsClient !== "function") {
    throw new Error("the pull-request client is unavailable");
  }
  prsBoundIssues = issues;
  prsBoundClient = factory.createPrsClient({ issues });
  return prsBoundClient;
}

function prsRailStore(): any {
  if (prsRailDiskStore !== null) return prsRailDiskStore;
  try {
    const factory = libRequire("prs-rail-store.js");
    if (!factory || typeof factory.createPrsRailStore !== "function") return null;
    prsRailDiskStore = factory.createPrsRailStore();
  } catch {
    prsRailDiskStore = null;
  }
  return prsRailDiskStore;
}

function clearPrsPanelOpenTimer() {
  if (prsPanelOpenTimer === null) return;
  const timer = prsPanelOpenTimer;
  prsPanelOpenTimer = null;
  try {
    clearTimeout(timer);
  } catch {
    // A host timer that cannot be cancelled still fires into a released guard.
  }
}

// Idempotent, and scoped to one token when one is named, so a release can never
// clear a NEWER open's guard.
function releasePrsPanelOpen(token?: IssuesPanelOpenToken) {
  if (token !== undefined && prsPanelOpenToken !== token) return;
  clearPrsPanelOpenTimer();
  prsPanelOpenToken = null;
  prsPanelOpenHint = null;
}

function prsPanelOpenBlocked() {
  if (prsPanelOpenToken === null) return false;
  return prsPanelOpenToken.generation === issuesSidebarCacheGeneration;
}

// The bucket a rail click left for the numbered open it dispatches. It applies
// to the SAME number only, and only in the generation it was recorded under;
// taking it consumes it. A hint for another number is left alone.
function takePrsPanelOpenBucketHint(number: unknown): string | null {
  const hint = prsPanelOpenHint;
  if (hint === null) return null;
  if (!Number.isInteger(number) || hint.number !== number) return null;
  if (hint.generation !== issuesSidebarCacheGeneration) return null;
  prsPanelOpenHint = null;
  return hint.bucket;
}

function prsBucketHint(bucket: unknown): string | null {
  return bucket === "mine" || bucket === "review" || bucket === "involved" || bucket === "all"
    ? bucket
    : null;
}

function armPrsPanelOpenGuard(token: IssuesPanelOpenToken) {
  clearPrsPanelOpenTimer();
  let timer = null;
  try {
    timer = setTimeout(() => {
      releasePrsPanelOpen(token);
    }, PRS_PANEL_OPEN_GUARD_MS);
  } catch {
    timer = null;
  }
  // Unref'd: the interval is a safety net for the rail, never a reason for the
  // process to stay alive.
  if (timer && typeof timer.unref === "function") {
    try {
      timer.unref();
    } catch {
      // A host timer without a working unref still bounds the wait.
    }
  }
  prsPanelOpenTimer = timer;
}

// A missing binary needs an install plus login; anything else already carries
// gh's own `gh auth login` wording. The note says the command cannot OPEN,
// never that it is unregistered, because registration is eager.
function prsGateMessage(error: unknown): string {
  const text = String(error || "gh check failed");
  if (/ENOENT|not available|not found/i.test(text)) {
    return "prs: the gh CLI is not available; install it (https://cli.github.com) and run `gh auth login` — /prs cannot open until then";
  }
  return `prs: ${text} — /prs cannot open until then`;
}

// S7 (both panels): `enter` hands one line to the host's own insertion seam and
// NOTHING is sent. `ctx.ui.pasteToEditor` is the seam the file picker's insert
// already uses, so the chat input is the same editor and the fallback line is
// the same honest one.
function panelInsert(ctx: IssuesContext | null | undefined, label: string, text: string) {
  const value = typeof text === "string" ? text : "";
  if (value.length === 0) return;
  try {
    if (ctx && ctx.ui && typeof ctx.ui.pasteToEditor === "function") {
      ctx.ui.pasteToEditor(value);
      return;
    }
  } catch {
    // Fall through to the honest line: the text never reached the editor.
  }
  const notify = ctx && ctx.ui ? ctx.ui.notify : undefined;
  if (typeof notify === "function") notify(`${label}: the editor did not accept the insertion: ${value}`, "warning");
}

// S6 (both panels): one linked number opens the OTHER panel on that number. The
// current panel is closed FIRST (never stacked), and the other one is dispatched
// through the same single-flight path a rail click uses. While that other open is
// already in flight the click changes nothing and the panel stays where it is,
// instead of closing onto a dispatch that would be dropped.
function openLinkedPanel(pi: IssuesHost, link: any, closePanel: () => void) {
  const kind = link && (link.kind === "issue" || link.kind === "pullRequest") ? link.kind : null;
  const number = link ? Number(link.number) : NaN;
  if (kind === null || !Number.isInteger(number) || number <= 0) return;
  if (kind === "issue" ? issuesPanelOpenBlocked() : prsPanelOpenBlocked()) return;
  try {
    closePanel();
  } catch {
    // A host that refuses the close still gets the dispatch below.
  }
  if (kind === "issue") dispatchIssuesPanel(pi, number);
  else dispatchPrsPanel(pi, number);
}

// S4 (T4): a panel write changed the repository's pull requests, so the rail's
// count is no longer what its read said. The identity is marked so the disk half
// cannot hand the old rows back, and the rail reads NOW when it is on screen (a
// human's save is one action, so it is neither a script that needs the bash
// anti-storm cap nor something to wait a floor for). Nothing here starts a read
// for a section nobody is drawing (S11).
function invalidatePrsRail(identity: unknown) {
  if (typeof identity === "string" && identity.length > 0) prsRailStaleIdentities.add(identity);
  // D9: the entry remembered for a cold start is gone with it.
  clearPrsRailStoredEntry(identity);
  const handle = issuesSidebarHandle;
  if (!handle) return;
  try {
    if (typeof handle.drawnWithin !== "function") return;
    if (handle.drawnWithin(ISSUES_SIDEBAR_DRAWN_WINDOW_MS) !== true) return;
    // FORCED, not merely refreshed: the section's pull-request read holds its own
    // TTL, so a plain `refresh()` would leave the stale count on screen after the
    // write the human just made. `forceRefresh(0)` reads both halves now (a
    // human's save is one action, so no anti-storm cap applies).
    if (typeof handle.forceRefresh === "function") {
      handle.forceRefresh(0);
      return;
    }
    if (typeof handle.refresh !== "function") return;
    const pending = handle.refresh();
    if (pending && typeof pending.catch === "function") pending.catch(() => {});
  } catch {
    // The rail is optional: a failed refresh never breaks the panel's write.
  }
}

// S4 (T4): the rail's second read. ONE aliased GraphQL answers both counted
// buckets; the identity is proved with the SAME composition the issues read and
// the panel pin use, so the count and the click's routing belong to one
// repository. The disk entry is a FALLBACK for a failed live read only — the rail
// never paints a stored count as if the network had answered — and the entry is
// written only from here, after a successful read in the generation that asked.
// No session context reads nothing, and a missing `gh` costs no child.
async function loadIssuesRailPullRequests(): Promise<any> {
  const generation = issuesSidebarCacheGeneration;
  if (issuesGhCliMissing()) {
    return { ok: false, error: ISSUES_GH_CLI_MISSING_RAIL, errorTone: "dim" };
  }
  const sessionCtx = sessionContext();
  if (sessionCtx === null) {
    return { ok: false, error: "cannot read pull requests: the session has ended" };
  }
  const cwd = toolCwd(sessionCtx);
  let issues;
  let prs;
  try {
    issues = libRequire("gh-issues.js");
    prs = prsClient();
  } catch (err) {
    return { ok: false, error: `pull requests: cannot load the gh client: ${issuesSidebarError(err, "unknown error")}` };
  }
  const checkoutRoot = await oddCheckoutRootAsync(cwd);
  if (!checkoutRoot) return { ok: false, error: ISSUES_SIDEBAR_NOT_REPOSITORY, errorTone: "dim" };
  let resolved = null;
  try {
    resolved = await issuesBrowserRepoIdentity(issues, checkoutRoot);
  } catch (err) {
    resolved = { ok: false, error: issuesSidebarError(err, "cannot resolve this checkout's own repository") };
  }
  if (!resolved || resolved.ok !== true) {
    if (resolved && resolved.noRemote === true) {
      return { ok: false, error: ISSUES_SIDEBAR_NOT_GITHUB, errorTone: "dim" };
    }
    return { ok: false, error: (resolved && resolved.error) || "cannot resolve this checkout's own repository" };
  }
  const identity = resolved.identity;
  const store = prsRailStore();
  // D9: the stored entry is the SAME one the section's cold-start hydration asks
  // for, so a flight reads the document once and both halves agree on it.
  const stored = await loadStoredRailPullRequests(identity);
  let read = null;
  try {
    read = await prs.listRailPullRequests({}, { cwd: checkoutRoot, scope: identity });
  } catch (err) {
    read = { ok: false, error: issuesSidebarError(err, "GitHub query failed") };
  }
  if (!read || read.ok !== true) {
    // A failed live read paints the last SUCCESSFUL one when the disk has it, so
    // a cold start is not blank; nothing else is written from a failure.
    if (stored && Array.isArray(stored.mine) && Array.isArray(stored.review)) {
      // T10b (S4, D15): the fallback carries the bucket totals too, so the number
      // the last read painted survives the failure as well as the rows do.
      return {
        ok: true,
        identity,
        mine: stored.mine,
        review: stored.review,
        counts: storedRailCounts(stored),
        cached: true,
      };
    }
    return { ok: false, error: (read && read.error) || "GitHub query failed" };
  }
  prsRailStaleIdentities.delete(identity);
  // D8 (S4): the buckets' EXACT totals travel with their rows — the section
  // counts what the window cut as well as the numbers it carried. T10b (S4, D15):
  // they are also what the entry keeps, so a restart paints the same number.
  const counts = read.counts && typeof read.counts === "object" ? read.counts : null;
  if (store !== null && issuesSidebarCacheGeneration === generation) {
    const snapshot = {
      mine: read.mine,
      review: read.review,
      ...(counts === null ? {} : { counts }),
      syncedAt: Date.now(),
    };
    // The live answer IS what the entry now holds, so a later cold start paints
    // it without another read of the file.
    prsRailStoredIdentity = identity;
    prsRailStoredEntry = { ...snapshot };
    // Fire and forget: the answer is already visible, and a slow disk must not
    // hold the rail's next read.
    Promise.resolve().then(() => store.save(identity, snapshot)).catch(() => {});
  }
  return { ok: true, identity, mine: read.mine, review: read.review, ...(counts === null ? {} : { counts }) };
}

// D9 (S4): the stored entry, asked BESIDE the live read by the section's own
// dispatched pull-request read, so a cold start paints `N issues · M pr` while
// `gh` is still answering. It is the same document `loadIssuesRailPullRequests`
// writes, read for the identity the issues read just PROVED — so no entry is ever
// painted under another repository's name — and it answers `null` for anything
// that must not hydrate: no session, no `gh` CLI (a settled `dim` state reads no
// disk at all, invariant 28), an identity a panel write invalidated (invariant
// 25), or a document that is missing or unreadable. Nothing here is awaited by a
// frame or a session path: only the section's async loader calls it.
async function hydrateIssuesRailPullRequests(identity: string): Promise<any> {
  if (typeof identity !== "string" || identity.length === 0) return null;
  if (issuesGhCliMissing()) return null;
  if (sessionContext() === null) return null;
  if (prsRailStaleIdentities.has(identity)) return null;
  const stored = await loadStoredRailPullRequests(identity);
  if (!stored) return null;
  return { mine: stored.mine, review: stored.review, counts: storedRailCounts(stored), syncedAt: stored.syncedAt };
}

function registerPrsCommand(pi: IssuesHost | null | undefined) {
  if (typeof pi?.registerCommand !== "function") return;
  // S13 (T11) parity: without the `gh` CLI this command could do nothing, so it
  // is never registered — the same registration-time decision `/issues` makes.
  if (ISSUES_GH_CLI_ABSENT) return;
  const handler = async (args: string | undefined, ctx: IssuesContext) => {
    const notify = ctx && ctx.ui ? ctx.ui.notify : undefined;
    const gate = await probeIssuesGate(ctx);
    if (gate.ok !== true) {
      releasePrsPanelOpen();
      if (gate.notRepository === true) {
        if (typeof notify === "function") notify(notGitRepositoryLine(toolCwd(ctx)), "info");
        return;
      }
      if (typeof notify === "function") notify(prsGateMessage(gate.error), "error");
      return;
    }
    await executePrs(args, ctx, gate.checkoutRoot, pi);
  };
  pi.registerCommand("prs", {
    description: "Browse fresh GitHub pull request pages and details; comment, label, assign, link, merge or close when permitted",
    handler,
  });
}

// The rail click that dispatched this command owns the single-flight guard, and
// EVERY exit of the open releases it, exactly like `executeIssues`. The release
// is scoped to the token captured HERE, so a typed `/prs` releases nothing and
// can never clear a newer click's guard.
async function executePrs(rawArgs: string | undefined, ctx: IssuesContext, checkoutRoot: string, pi: IssuesHost): Promise<void> {
  const openToken = prsPanelOpenToken;
  const releaseOpen = () => {
    if (openToken === null) return;
    releasePrsPanelOpen(openToken);
  };
  try {
    return await openPrsPanel(rawArgs, ctx, releaseOpen, checkoutRoot, pi);
  } finally {
    releaseOpen();
  }
}

// The no-UI fallback: the three scoped reads happen together; partial failure
// keeps what answered and reports the first error, and a total failure claims no
// rows.
async function prsFetchPages(prs: any, cwd: string, scope: unknown): Promise<any> {
  const specs = PRS_INTERACTIVE_BUCKETS.filter((spec) => spec.lazy !== true);
  const outcomes = await Promise.all(specs.map(async (spec) => {
    try {
      const res = await prs.getPullRequestPage(
        { bucket: spec.id, pageSize: PRS_FETCH_PAGE_SIZE },
        { cwd, scope },
      );
      if (res && res.ok === true) {
        return { ok: true, rows: Array.isArray(res.rows) ? res.rows : [] };
      }
      return { ok: false, error: (res && res.error) || "gh pr list failed", rows: [] };
    } catch (err) {
      return { ok: false, error: (err && (err as { message?: unknown }).message) || "gh pr list failed", rows: [] };
    }
  }));
  const firstError = outcomes.find((outcome) => outcome.ok !== true);
  if (!outcomes.some((outcome) => outcome.ok === true)) {
    return { ok: false, error: (firstError && firstError.error) || "gh pr list failed", pages: outcomes.length };
  }
  return {
    ok: true,
    rows: outcomes.flatMap((outcome) => outcome.rows),
    pages: outcomes.length,
    loadError: firstError ? firstError.error : null,
  };
}

async function openPrsPanel(rawArgs: string | undefined, ctx: IssuesContext, releaseOpen: () => void, resolvedCheckoutRoot: string, pi: IssuesHost): Promise<void> {
  const notify = ctx && ctx.ui ? ctx.ui.notify : undefined;
  const raw = String(rawArgs ?? "").trim();
  // `/prs <number>` (also `#<number>`) opens the same panel on one pull request.
  // ONLY a bare positive integer is accepted; every other argument keeps this
  // command's refusal, so a typo and a second argument behave exactly as before.
  let initialPullRequest = null;
  if (raw !== "") {
    const match = /^#?(\d+)$/.exec(raw);
    const number = match ? Number(match[1]) : NaN;
    if (!match || !Number.isInteger(number) || number <= 0) {
      if (typeof notify === "function") notify(`Unknown option "${raw}". Use /prs.`, "error");
      return;
    }
    initialPullRequest = number;
  }
  const cwd = toolCwd(ctx);
  const checkoutRoot = typeof resolvedCheckoutRoot === "string" && resolvedCheckoutRoot.length > 0
    ? resolvedCheckoutRoot
    : await oddCheckoutRootAsync(cwd);
  if (!checkoutRoot) {
    if (typeof notify === "function") notify(notGitRepositoryLine(cwd), "info");
    return;
  }
  let issues = null;
  let prs = null;
  try {
    issues = libRequire("gh-issues.js");
    prs = prsClient();
  } catch (err) {
    if (typeof notify === "function") notify(`prs: cannot load the gh client: ${(err && (err as { message?: unknown }).message) || err}`, "error");
    return;
  }
  // S5 (T4): a rail click leaves the bucket its row belonged to as a one-shot
  // hint, so the panel opens on the list that actually holds the pull request.
  // A typed `/prs N` has no hint and the view's own fallback decides.
  const hintedBucket = initialPullRequest === null ? null : takePrsPanelOpenBucketHint(initialPullRequest);
  const effectiveRepo = async (fresh?: unknown) => issuesBrowserRepoIdentity(issues, checkoutRoot, fresh);
  const pinIdentity = (fresh?: unknown) => effectiveRepo(fresh)
    .catch(() => ({ ok: false, error: "cannot resolve this checkout's own repository" }));
  let pinnedRepo: any;
  let pinnedPromise: Promise<any> | null = null;
  const pinRepo = async () => {
    if (pinnedRepo !== undefined) return pinnedRepo;
    if (pinnedPromise === null) {
      // A numbered open — the form the rail dispatches — pins the scope the
      // checkout already proved, so its first frame is not behind a fresh probe;
      // a plain `/prs` keeps the fresh proof, and a cached pin that cannot be
      // read falls back to it ONCE. Nothing that mutates rides the pin: every
      // action still re-proves the checkout in `scopeDrift`.
      const pin = initialPullRequest === null
        ? pinIdentity(true)
        : pinIdentity(false).then((cached) => (cached && cached.ok === true ? cached : pinIdentity(true)));
      pinnedPromise = pin.then((pinned) => {
        pinnedRepo = pinned;
        return pinned;
      });
    }
    return pinnedPromise;
  };
  const pinnedReadArgs = async (): Promise<any> => {
    const pinned = await pinRepo();
    if (!pinned || pinned.ok !== true) {
      return { ok: false, error: (pinned && pinned.error) || "cannot resolve this checkout's own repository" };
    }
    return { ok: true, args: { cwd: checkoutRoot, scope: pinned.identity } };
  };
  // An action runs only while the checkout still resolves to the displayed
  // repository and then BINDS the pinned identity, so a displayed number can
  // never be sent to another repository (invariant 6).
  const scopeDrift = async () => {
    const pinned = await pinRepo();
    if (!pinned || pinned.ok !== true) {
      return { ok: false, error: (pinned && pinned.error) || "cannot resolve this checkout's own repository" };
    }
    const current = await effectiveRepo(true);
    if (!current || current.ok !== true) {
      return { ok: false, error: (current && current.error) || "cannot verify this checkout's own repository" };
    }
    if (current.identity !== pinned.identity) {
      // D10 (S2): a `/prs` action tells the human to reopen `/prs`.
      return { ok: false, error: issuesScopeDriftLine(current.identity, pinned.identity, "/prs") };
    }
    return { ok: true, scope: pinned.identity };
  };
  // One page per request through the real client: `mine`, `review` and
  // `involved` are repository searches with the reader's text appended, and an
  // unfiltered `all` is the repository connection with an exact total. A typed
  // query inside `all` stays a capped search, exactly like issues.
  const loadPullRequestPage = (request: any = {}) => {
    const spec: any = PRS_INTERACTIVE_BUCKETS.find((bucket) => bucket.id === request.bucketId);
    if (!spec) return { ok: false, error: `unknown prs bucket "${String(request.bucketId)}"` };
    const asked = Number(request.limit);
    const limit = Number.isFinite(asked) ? Math.min(PRS_PAGE_MAX, Math.max(1, Math.floor(asked))) : 1;
    const cursor = request.cursor == null || request.cursor === "" ? null : String(request.cursor);
    const typed = typeof request.query === "string" ? request.query.trim() : "";
    return issuesWrapFailure((async () => {
      const pinned = await pinnedReadArgs();
      if (pinned.ok !== true) return pinned;
      if (spec.connection === true && typed === "") {
        if (typeof prs.getPullRequestConnectionPage !== "function") {
          return { ok: false, error: "cannot read pull requests: the gh client has no unfiltered pull request connection reader" };
        }
        return await prs.getPullRequestConnectionPage({ cursor, pageSize: limit }, pinned.args);
      }
      return await prs.getPullRequestPage({ bucket: spec.id, cursor, pageSize: limit, query: typed }, pinned.args);
    })(), "cannot read pull requests");
  };
  const loadLabels = async () => {
    const pinned = await pinnedReadArgs();
    if (pinned.ok !== true) return pinned;
    return await prs.listLabels(pinned.args);
  };
  const loadAssignees = async () => {
    const pinned = await pinnedReadArgs();
    if (pinned.ok !== true) return pinned;
    return await prs.listAssignableUsers(pinned.args);
  };
  // T20: the linked-issues editor's candidate list. It asks the ISSUE client's
  // search page for the pinned repository's open issues, hottest-updated first,
  // one bounded cursor page at a time — the view never imports a client file.
  // `getIssuePage` already pins `repo:<pinned> is:issue is:open` and the
  // `sort:updated-desc` order, and answers one row cursor per issue, so the
  // continuation is the last row's own cursor.
  const loadIssueCandidates = (request: any = {}) => {
    const after = request.after == null || request.after === "" ? null : String(request.after);
    const asked = Number(request.pageSize);
    const pageSize = Number.isFinite(asked) ? Math.min(PRS_PAGE_MAX, Math.max(1, Math.floor(asked))) : PRS_PAGE_MAX;
    return issuesWrapFailure((async () => {
      const pinned = await pinnedReadArgs();
      if (pinned.ok !== true) return pinned;
      const page = await issues.getIssuePage({ query: "", after, first: pageSize }, pinned.args);
      if (!page || page.ok !== true) {
        return { ok: false, error: (page && page.error) || "cannot read the repository's open issues" };
      }
      const source = Array.isArray(page.issues) ? page.issues : [];
      const rows = source.map((row: any) => ({ number: row.number, title: row.title, state: row.state }));
      const last = source[source.length - 1];
      const cursor = last && typeof last.cursor === "string" && last.cursor !== "" ? last.cursor : null;
      return { ok: true, rows, hasMore: page.hasNextPage === true && cursor !== null, cursor };
    })(), "cannot read the repository's open issues");
  };
  const helpersPromise = Promise.resolve()
    .then(() => issuesTuiLoader())
    .catch(() => null);
  const [helpers] = await Promise.all([helpersPromise, pinRepo()]);
  if (!helpers || !ctx || !ctx.ui || typeof ctx.ui.custom !== "function") {
    const pinned = await pinnedReadArgs();
    const loaded = pinned.ok === true
      ? await prsFetchPages(prs, checkoutRoot, pinned.args.scope)
      : { ok: false, error: pinned.error, rows: [] };
    if (typeof notify === "function") {
      if (loaded.ok !== true) notify(`prs: ${loaded.error || "gh pr list failed"}`, "info");
      else notify(`prs: ${loaded.rows.length} pull request(s) across ${loaded.pages} pages (the viewer needs an interactive session)`, "info");
    }
    return;
  }
  // T22: the identity this open PROVED is the only key that may seed the first
  // frame, read once so every page of this mount comes from the same entry.
  const seededPrsPages = pinnedRepo && pinnedRepo.ok === true ? prsRailCachedPages(pinnedRepo.identity) : null;
  // The overlay factory's own host object is what the browser opener suspends.
  let hostTuiRef: IssuesHostTui | null = null;
  // S6: the panel's own close, captured from the host's factory, so a cross-panel
  // click can end it before opening the other one.
  let closePanel = () => {};
  let panelClosed = false;
  // S4: every successful write invalidates the rail's count for THIS repository.
  const afterRailMutation = (result: any) => {
    if (result && result.ok === true) {
      invalidatePrsRail(pinnedRepo && pinnedRepo.ok === true ? pinnedRepo.identity : null);
    }
    return result;
  };
  const mutate = (what: string, run: (args: any) => Promise<any>) => issuesWrapFailure((async () => {
    const gate = await scopeDrift();
    if (gate.ok !== true) return gate;
    return afterRailMutation(await run({ cwd: checkoutRoot, scope: gate.scope }));
  })(), what);
  const actions = {
    // Created names go through `gh label create` first, then the whole delta
    // through `gh pr edit`; a failure at either step returns honestly and the
    // view keeps the editor open with local state unchanged.
    editLabels: (number: number, add: unknown, remove: unknown, created?: unknown) => mutate("cannot edit labels", async (args: any) => {
      for (const name of Array.isArray(created) ? created : []) {
        if (typeof name !== "string" || name === "") continue;
        const made = await prs.createLabel({ name }, args);
        if (!made || made.ok !== true) return { ok: false, error: (made && made.error) || `cannot create label ${name}` };
      }
      return await prs.editLabels(number, { add, remove }, args);
    }),
    commentPullRequest: (number: number, text: string) => mutate("cannot comment", (args: any) => prs.commentPullRequest(number, text, args)),
    editAssignees: (number: number, changes: any) => mutate("cannot edit assignees", (args: any) => prs.editAssignees(number, changes, args)),
    closePullRequest: (number: number) => mutate("cannot close the pull request", (args: any) => prs.closePullRequest(number, args)),
    mergePullRequest: (number: number, entry: any) => mutate("cannot merge the pull request", (args: any) => prs.mergePullRequest(number, entry, args)),
    editLinkedIssues: (number: number, changes: any) => mutate("cannot edit the linked issues", (args: any) => prs.editLinkedIssues(number, changes, args)),
    // S7: `enter` inserts `PR #N` into the chat input and the view closes itself.
    insert: (text: string) => panelInsert(ctx, "prs", text),
    // S6: a click on one linked issue opens `/issues N` in its place.
    openLinked: (link: any) => openLinkedPanel(pi, link, () => closePanel()),
    openBrowser: (number: number) => {
      if (pinnedRepo === undefined) return { ok: false, error: "the pull request list has not loaded a repository yet" };
      if (pinnedRepo.ok !== true) {
        return { ok: false, error: pinnedRepo.error || "cannot resolve this checkout's own repository" };
      }
      return prsOpenInBrowser(hostTuiRef, checkoutRoot, number, pinnedRepo.identity);
    },
  };
  // S1 (issues-sidebar-click T1): the open is over the moment the panel mounts,
  // so the rail's clicks take effect again from the next frame on.
  releaseOpen();
  try {
    await ctx.ui.custom(
      (hostTui, theme, _keybindings, done) => {
        hostTuiRef = hostTui;
        closePanel = () => {
          if (panelClosed) return;
          panelClosed = true;
          try {
            done(null);
          } catch {
            // A host that refuses the close is still the host's own decision.
          }
        };
        return libRequire("prs-view.js").createPrsView({
          // S8/T22: a bucket the rail already read (or the store answers) is
          // seeded, so the first frame paints its rows instead of `loading…`.
          // The seed is never the last word: the mount still reads the visible
          // bucket and every seeded page carries no `loaded` stamp, so its first
          // activation reads it and `r` re-reads the one on screen.
          pages: PRS_INTERACTIVE_BUCKETS.map((spec) => {
            const seeded = seededPrsPages === null ? null : seededPrsPages.get(spec.id);
            if (!seeded) {
              return { id: spec.id, label: spec.label, rows: null, lazy: spec.lazy === true };
            }
            return {
              id: spec.id,
              label: spec.label,
              rows: seeded.rows,
              total: seeded.total,
              lazy: spec.lazy === true,
            };
          }),
          loadPullRequestPage,
          // S1/T4: a numbered open starts on the bucket the rail's click named,
          // with that pull request pending selection; the command already
          // refused anything that is not a positive integer.
          ...(initialPullRequest === null
            ? {}
            : { initialPullRequest, ...(hintedBucket === null ? {} : { initialBucket: hintedBucket }) }),
          loadLabels,
          loadAssignees,
          loadIssueCandidates,
          prefetchBuckets: true,
          // `includeMetadata` is what carries the permissions, the merge methods
          // and the linked issues into the pane: without it the view sees no
          // confirmed capability and offers no editor or merge step (invariant 7).
          loadPullRequest: async (number: number) => {
            const pinned = await pinnedReadArgs();
            if (pinned.ok !== true) return pinned;
            return await prs.getPullRequest(number, { includeMetadata: true }, pinned.args);
          },
          actions,
          helpers,
          theme,
          rowsAvailable: () => oddTerminalRows(hostTui),
          requestRender: () => {
            if (panelClosed) return;
            try {
              if (hostTui && typeof hostTui.requestRender === "function") hostTui.requestRender();
            } catch {
              // A repaint failure never breaks navigation.
            }
          },
          done,
        });
      },
      // Full screen like the odd viewer and the issues reader.
      { overlay: true, overlayOptions: { anchor: "center", width: "100%", maxHeight: "100%", margin: 0 } },
    );
  } catch {
    if (typeof notify === "function") notify("prs: the viewer could not open in this session", "info");
  }
}

// The rail's PR open: one token, one dispatch, and the bucket its row named as a
// one-shot hint for the command the host runs next. Refusals are the issues
// panel's (one transcript entry, else the notice seam), because there is one
// visible surface for a rail click that cannot be dispatched at all.
function dispatchPrsPanel(pi: IssuesHost, number?: unknown, bucket?: unknown): unknown {
  // S1: a click while a rail open is in flight has no effect at all.
  if (prsPanelOpenBlocked()) return { ok: true };
  const token = { generation: issuesSidebarCacheGeneration };
  prsPanelOpenToken = token;
  const asked = Number(number);
  const namesPullRequest = Number.isInteger(asked) && asked > 0;
  const bucketHint = namesPullRequest ? prsBucketHint(bucket) : null;
  prsPanelOpenHint = namesPullRequest
    ? { number: asked, bucket: bucketHint, generation: token.generation }
    : null;
  armPrsPanelOpenGuard(token);
  const command = namesPullRequest ? `/prs ${asked}` : "/prs";
  if (!pi || typeof pi.sendUserMessage !== "function") {
    releasePrsPanelOpen(token);
    announceIssuesPanelRefusal(pi, PRS_PANEL_DISPATCH_FAILED);
    return { ok: false, error: PRS_PANEL_DISPATCH_FAILED };
  }
  try {
    pi.sendUserMessage(command, { expandPromptTemplates: true });
  } catch (err) {
    releasePrsPanelOpen(token);
    const message = `the /prs command could not be dispatched: ${issuesSidebarError(err, "unknown error")}`;
    announceIssuesPanelRefusal(pi, message);
    return { ok: false, error: message };
  }
  return { ok: true };
}

// A missing binary needs an install plus login; anything else already carries
// gh's own `gh auth login` wording. The note says the command cannot OPEN,
// never that it is unregistered, because registration is eager.
function issuesGateMessage(error: unknown): string {
  const text = String(error || "gh check failed");
  if (/ENOENT|not available|not found/i.test(text)) {
    return "issues: the gh CLI is not available; install it (https://cli.github.com) and run `gh auth login` — /issues cannot open until then";
  }
  return `issues: ${text} — /issues cannot open until then`;
}

// S13 (issues-startup-performance T11, corrected): without the `gh` CLI the two
// issues surfaces are NEVER REGISTERED — "/issues nunca se carga ni nunca se agrega
// a sidebar github sidebar, pues no serian funcionales". So there is no dim line, no
// startup notice and no refusal line for that host: with nothing registered there
// is nothing to draw, announce or refuse. The decision is REGISTRATION-TIME and
// LOCAL — one PATH walk through `lib/shared/which-command.ts`, never a child process and
// never a `gh` invocation "to see whether gh exists" — and it covers exactly two
// registrations: the `/issues` command and the `GITHUB` rail section.
//
// Every other surface keeps working without `gh` — `/warp`, `/odd`, `/files`,
// the tools, the cards, the bash design, the prompt append and CodeGraph — because
// "no desactiva todo el plugin, eso dije". The shell API is this package's own now
// (native-shell API S2), so the only plugin-wide switch left is the published
// object's own schema and version gate (S18): an INCOMPATIBLE slot registers nothing.
//
// The guards below stay as DEFENCE IN DEPTH, not as the policy: a `gh` that
// disappears after the extension loaded still fails the gate and the rail's read
// closed, with no child and no network call.
const ISSUES_GH_CLI_MISSING = "the gh CLI is not installed or not on PATH";
// The rail's read-time line for the one case registration cannot cover: `gh` was
// on PATH when this extension loaded and is gone now. It is a dim settled state
// with no child behind it, exactly like its `not a git repository` sibling.
const ISSUES_GH_CLI_MISSING_RAIL = "gh CLI not installed";

// True only when the local probe can PROVE the CLI is absent. A host whose probe
// cannot answer at all is not a missing CLI: failing the surfaces off on an
// internal error would hide the reader for a working install.
function issuesGhCliMissing() {
  try {
    const gh = libRequire("gh-issues.js");
    if (!gh || typeof gh.ghCliPresent !== "function") return false;
    return gh.ghCliPresent({ env: process.env }) === false;
  } catch {
    return false;
  }
}

// The REGISTRATION-time answer, taken once per load. This one is the POLICY: it
// decides whether the two issues surfaces exist at all, so it is asked where they
// register and never again — a chrome-less host keeps no surface and no probe, and
// `/reload` rebuilds this module, so a fresh install is noticed on the next load
// and not before. The live `issuesGhCliMissing()` above stays the RUNTIME question,
// asked by the gate and by the rail's read, so a `gh` that vanishes mid-session
// still fails closed with no child.
const ISSUES_GH_CLI_ABSENT = issuesGhCliMissing();

// The probe alone: `gh api user` (and, through the client, `gh repo view`), which is
// ~1.1 s of network plus the checkout's git probes. It reads and writes no module
// state and no UI, so the background startup task and a typed command can share it,
// and the client's own in-flight cache turns the second caller into a waiter on the
// FIRST probe instead of a second pair of children. Never rejects: a missing or
// broken `gh` is a verdict, not a crash.
//
// S1/S3 (issues-startup-performance T1, T2): and it is STARTUP WORK, never an
// awaited step of `session_start`: the host awaits every handler it is handed, so
// awaiting this probe put `gh api user` (≈485 ms) and `gh repo view` (≈550 ms) —
// serially — in front of the first prompt of every session start AND every session
// switch. `/issues` takes the same verdict when it opens (`probeIssuesGate`), so
// nothing is lost by answering it in the background.
//
// T2: repository-ness comes FIRST, through the same local checkout seam every
// other surface uses, so a session outside a repository costs one `git rev-parse`
// and no `gh` child at all — and says nothing, because that is a state, not an
// error. A late verdict is dropped by the generation `dispatchIssuesGate` captures:
// it sets no state and notifies no dead UI, and `issuesGateNotified` stays clear so
// the next session's gate can still speak.
async function probeIssuesGateStatus(ctx: IssuesContext | null | undefined): Promise<any> {
  try {
    const gh = libRequire("gh-issues.js");
    // S13 (T11) defence in depth: with `gh` absent nothing was registered, so this
    // path is a `gh` that vanished after load. It costs no child either way, and
    // the gate then fails like any other `gh` failure.
    if (issuesGhCliMissing()) {
      return { ok: false, error: ISSUES_GH_CLI_MISSING };
    }
    const cwd = ctx && typeof ctx.cwd === "string" && ctx.cwd.length > 0 ? ctx.cwd : process.cwd();
    let checkoutRoot = null;
    try {
      checkoutRoot = await oddCheckoutRootAsync(cwd);
    } catch {
      checkoutRoot = null;
    }
    if (!checkoutRoot) {
      return { ok: false, notRepository: true, error: ISSUES_SIDEBAR_NOT_REPOSITORY };
    }
    // S3 (T2): the gate asks gh ONE thing — is it usable this session (installed,
    // authenticated, and able to answer)? `scope: null` keeps the checkout's own
    // repository OUT of it: a checkout whose remote is not a GitHub repository is
    // the READ's question, and the panel answers it with its own honest error
    // instead of being refused before it can even open. Through the client's cache
    // the gate shares one probe with a typed `/issues`, so the second caller waits
    // on the first promise instead of spawning a second pair of children.
    const res = await gh.cachedGhStatus({ cwd: checkoutRoot, scope: null });
    const ok = !!(res && res.ok === true);
    if (ok) return { ok: true, checkoutRoot };
    return { ok: false, error: (res && res.error) || "gh check failed", checkoutRoot };
  } catch (err) {
    // The gate must never break startup.
    return { ok: false, error: (err && (err as { message?: unknown }).message) || String(err) };
  }
}

// Apply a resolved verdict to the session that asked for it: the open state, and the
// ONE startup notice a failing gate hands the human. Split from the probe so the
// caller can drop a verdict whose session was superseded before it landed, and so a
// command that dispatches on its own (`/reload` fires no `session_start`) keeps its
// own, fuller refusal as the only thing it says.
function applyIssuesGateStatus(gate: any, ctx: IssuesContext | null | undefined, notifyStartup: boolean = true): any {
  issuesGateOpen = !!(gate && gate.ok === true);
  if (issuesGateOpen) return { ok: true, checkoutRoot: gate && gate.checkoutRoot };
  const error = (gate && gate.error) || "gh check failed";
  // S3 (T2): a cwd outside a repository speaks for itself — the surfaces draw the
  // state and there is nothing for the human to fix — so nothing is announced.
  // `gh`'s own wording (`gh auth login`, a killed probe) still is.
  const notRepository = !!(gate && gate.notRepository === true);
  if (notifyStartup && !issuesGateNotified && !notRepository && ctx && ctx.ui && typeof ctx.ui.notify === "function") {
    try {
      ctx.ui.notify(issuesGateMessage(error), "info");
      issuesGateNotified = true;
    } catch {
      // Notifying never breaks startup.
    }
  }
  return {
    ok: false,
    error,
    ...(notRepository ? { notRepository: true } : {}),
  };
}

// S5 (T8): dispatch the session's gate and return at once. The host awaits every
// handler it is handed, one at a time, so awaiting this probe is what delayed the
// first prompt on every open, resume and session switch; it now runs in the
// background and applies its verdict when it lands. A verdict that outlives its
// generation (another checkout, or a shutdown) is dropped whole, so it can neither
// notify a dead UI nor gate the session that replaced it.
function dispatchIssuesGate(ctx: IssuesContext | null | undefined, notifyStartup: boolean = true): any {
  const generation = issuesGateGeneration;
  const probe = probeIssuesGateStatus(ctx).then((gate) => {
    if (generation !== issuesGateGeneration) return gate;
    return applyIssuesGateStatus(gate, ctx, notifyStartup);
  });
  issuesGateProbe = { generation, run: probe };
  trackStartupTask(probe);
  return probe;
}

// The verdict this session already asked for, shared: the dispatched probe while it
// is the current generation's, and a fresh one when the session has none (`/reload`
// fires no `session_start`, and a superseded probe is never reused). A probe
// dispatched from here says nothing on its own: the caller reports its own refusal.
function sessionIssuesGate(ctx: IssuesContext | null | undefined): any {
  const dispatched = issuesGateProbe;
  if (dispatched !== null && dispatched.generation === issuesGateGeneration) return dispatched.run;
  return dispatchIssuesGate(ctx, false);
}

// The command stays discoverable even before the session gate resolves, so
// running it takes the verdict on demand. A session that already answered `ok` never
// re-probes; while its own probe is still in flight the command WAITS for that one
// promise rather than spawning a second pair of `gh` children, and a failure
// notifies the same honest fix every time it is asked.
//
// S3 (T2): the checkout comes FIRST, from THIS ctx — one local `git rev-parse` pair
// that the panel then reuses — so a cwd outside a repository is handed back as that
// state (the caller draws the shared line) instead of a `gh` error string. S13 (T11)
// defence in depth: a `gh` that disappeared after registration is refused here,
// before any child.
async function probeIssuesGate(ctx: IssuesContext | null | undefined): Promise<any> {
  if (issuesGhCliMissing()) {
    return { ok: false, error: ISSUES_GH_CLI_MISSING };
  }
  const cwd = ctx && typeof ctx.cwd === "string" && ctx.cwd.length > 0 ? ctx.cwd : process.cwd();
  let checkoutRoot = null;
  try {
    checkoutRoot = await oddCheckoutRootAsync(cwd);
  } catch {
    checkoutRoot = null;
  }
  if (!checkoutRoot) return { ok: false, notRepository: true, error: ISSUES_SIDEBAR_NOT_REPOSITORY };
  if (issuesGateOpen === true) return { ok: true, checkoutRoot };
  let gate = await sessionIssuesGate(ctx);
  // S3 (T2): `notRepository` is a fact about the directory it was measured in, and
  // this ctx just resolved a checkout of its own. A command typed in a session that
  // started elsewhere asks its own question instead of inheriting a refusal about
  // another directory; the shared probe stays shared for every `gh` answer.
  if (gate && gate.notRepository === true) {
    gate = await dispatchIssuesGate(ctx, false);
  }
  if (gate && gate.ok === true) return { ok: true, checkoutRoot };
  return {
    ok: false,
    error: (gate && gate.error) || "gh check failed",
    ...(gate && gate.notRepository === true ? { notRepository: true } : {}),
  };
}

// S5 (issues-linked-prs-and-alt-i T2): the handler `/issues` registered, kept the
// way the picker's is — the bound key runs the SAME path as the command,
// never a second copy of it. `null` until the command is registered, which this
// `gh`-absent gate may leave it for the whole process.
let issuesCommandHandler: ((args: string, ctx: IssuesContext) => Promise<void>) | null = null;

function registerIssuesCommand(pi: IssuesHost | null | undefined) {
  if (typeof pi?.registerCommand !== "function") return;
  // S13 (T11, corrected): without the `gh` CLI there is nothing this command could
  // do, so it is never registered — "/issues nunca se carga". The answer is the one
  // recorded at registration, with no child process, and every other command and
  // tool this package contributes is registered above and below regardless.
  if (ISSUES_GH_CLI_ABSENT) return;
  const handler = async (args: string | undefined, ctx: IssuesContext) => {
    const notify = ctx && ctx.ui ? ctx.ui.notify : undefined;
    const gate = await probeIssuesGate(ctx);
    if (gate.ok !== true) {
      // S1 (issues-sidebar-click T1): the rail click whose command refuses here
      // is over, so the guard goes with it instead of waiting for its timer.
      releaseIssuesPanelOpen();
      // S3 (T2): a cwd outside a repository is the shared statement every
      // surface makes, at info — never a `gh` error and never an error tone.
      if (gate.notRepository === true) {
        if (typeof notify === "function") notify(notGitRepositoryLine(toolCwd(ctx)), "info");
        return;
      }
      if (typeof notify === "function") notify(issuesGateMessage(gate.error), "error");
      return;
    }
    await executeIssues(args, ctx, gate.checkoutRoot, pi);
  };
  pi.registerCommand("issues", {
    description: "Browse fresh GitHub issue pages and details; edit labels/assignees, comment or close when permitted",
    handler,
  });
  issuesCommandHandler = handler;
}

function issuesSidebarError(err: unknown, fallback: string): string {
  const message = (err as { message?: unknown } | null | undefined)?.message;
  if (typeof message === "string" && message.length > 0) return message;
  if (typeof err === "string" && err.length > 0) return err;
  return fallback;
}

// S9 (issues-sidebar T14): ONE cache per extension instance, built lazily so a
// host that never draws the rail never pays for it. A missing cache module is
// not fatal: the read then merges the response's own mine and assigned buckets
// instead of storing them.
function issuesSidebarRelatedCache(): any {
  if (issuesSidebarCache !== null) return issuesSidebarCache;
  try {
    const factory = libRequire("related-issues-cache.js");
    if (!factory || typeof factory.createIssuesCache !== "function") return null;
    // S4 (T3): the full-read TTL is named ONCE, so the in-memory cache and the
    // loader's hydration hold a stored entry to the same bound.
    issuesSidebarCache = factory.createIssuesCache({ fullTtlMs: ISSUES_CACHE_FULL_TTL_MS });
  } catch {
    issuesSidebarCache = null;
  }
  return issuesSidebarCache;
}

// S4 (T3): the DISK half of the same cache, built lazily exactly like it. A
// missing module is not fatal — the read is then the in-process one it always
// was — and nothing is created here: a host that never draws the rail never
// touches the file.
function issuesSidebarCacheStore(): any {
  if (issuesCacheStore !== null) return issuesCacheStore;
  try {
    const factory = libRequire("issues-cache-store.js");
    if (!factory || typeof factory.createIssuesCacheStore !== "function") return null;
    issuesCacheStore = factory.createIssuesCacheStore();
  } catch {
    issuesCacheStore = null;
  }
  return issuesCacheStore;
}

// S4 (T3): the read the loader replays into the cache for a stored entry. It is
// the SAME `{ ok, buckets: { <id>: { issueCount, issues } } }` shape a real answer
// has, so the cache's own `apply` re-applies every invariant it owns (the count
// per bucket, the truncation rule, the sort and the cap) instead of this file
// inventing a second way to write an entry.
function issuesSidebarHydratedRead(entry: any): any {
  const buckets: any = {};
  const source = entry && entry.buckets && typeof entry.buckets === "object" ? entry.buckets : {};
  const counts = entry && entry.counts && typeof entry.counts === "object" ? entry.counts : {};
  for (const spec of ISSUES_PAGE_QUERIES) {
    const rows = Array.isArray(source[spec.id]) ? source[spec.id] : [];
    const count = Number.isInteger(counts[spec.id]) ? counts[spec.id] : rows.length;
    buckets[spec.id] = { issueCount: count, issues: rows };
  }
  return { ok: true, buckets };
}

// S4 (T3): hydrate ONE identity from the disk half, lazily, before `plan` — so a
// warm identity's first read in a new process is already a delta. It runs on the
// async loader alone: never at `session_start`, never on `lines()`/`meta()` and
// never on a paint path, and it answers `false` for every reason it could not
// (an identity already warm in memory, no store, no entry, a late session, an
// entry the cache's own rules would not trust, a hostile document).
async function hydrateIssuesSidebarCache(cache: any, identity: string, cacheGeneration: number): Promise<any> {
  if (cache === null || typeof identity !== "string" || identity.length === 0) return false;
  let warm = null;
  try {
    warm = cache.get(identity);
  } catch {
    warm = null;
  }
  if (warm !== null) return false;
  const store = issuesSidebarCacheStore();
  if (store === null) return false;
  let entry = null;
  try {
    entry = await store.load(identity);
  } catch {
    entry = null;
  }
  if (!entry) return false;
  // T15 (defect 4): a load that answered after its session ended fills nothing.
  if (cacheGeneration !== issuesSidebarCacheGeneration) return false;
  // S4 (T3): persistence never defeats the correctness rules the cache already
  // enforces — an entry whose rows no longer match the count its response reported,
  // or one past the full-read TTL, is one `plan` must answer a FULL read for, so it
  // is never hydrated at all.
  //
  // Nuance accepted here (S4/T3 correction): `cache.apply(..., { full: false })` on a
  // COLD cache takes the `!previous` branch, so it stamps `fullAt` at hydration time
  // — a hydrated entry restarts the full-read clock instead of inheriting the stored
  // one. That is safe: every later read is a delta, and a delta MERGES by issue
  // number and is held to the cache's count invariant, so the moment the cached rows
  // stop matching the `issueCount` its own answer reports the entry is
  // `inconsistent` and `plan` answers a FULL read. The stored `fullAt` still decides
  // WHETHER an entry is hydrated (the TTL check below), so a stale document is never
  // trusted; only the clock of a trusted one is renewed, by at most this
  // process's own lifetime.
  if (entry.inconsistent === true) return false;
  const age = Date.now() - entry.fullAt;
  if (!Number.isFinite(age) || age >= ISSUES_CACHE_FULL_TTL_MS) return false;
  try {
    cache.apply(identity, issuesSidebarHydratedRead(entry), { full: false });
  } catch {
    return false;
  }
  return true;
}

// S4 (T3): the snapshot one answer's `apply` left in the cache, in the shape the
// disk half stores. The rows and the cache's own facts come from the cache (so the
// file can never disagree with memory); the counts come from the response, which is
// the only place the authoritative total lives. Synchronous and side-effect free:
// the write it feeds is queued below.
function issuesSidebarCacheSnapshot(cache: any, identity: string, read: any, plan: any, sequence: number): any {
  let entry = null;
  try {
    entry = cache.get(identity);
  } catch {
    return null;
  }
  if (!entry || !entry.buckets) return null;
  const readBuckets = read && read.buckets && typeof read.buckets === "object" ? read.buckets : {};
  const counts: any = {};
  for (const spec of ISSUES_PAGE_QUERIES) {
    const rows = Array.isArray(entry.buckets[spec.id]) ? entry.buckets[spec.id] : [];
    const bucket = readBuckets[spec.id];
    counts[spec.id] = bucket && Number.isInteger(bucket.issueCount) ? bucket.issueCount : rows.length;
  }
  return {
    buckets: entry.buckets,
    counts,
    truncated: entry.truncated,
    inconsistent: entry.inconsistent === true,
    full: plan.full === true,
    syncedAt: Number.isFinite(entry.syncedAt) ? entry.syncedAt : Date.now(),
    lastApplied: Number.isFinite(sequence) ? sequence : issuesSidebarReadSequence,
  };
}

// S4 (T3 correction): the disk half is FIRE AND FORGET, because the read must
// settle the moment `apply` made its answer visible in memory — the section's own
// `running` gate refuses to schedule while a read is in flight, so a read that
// waits for a file write postpones every later read and the rail paints late. Two
// rules keep that freedom safe:
//   - ONE write is in flight per process, so a second save can never interleave
//     its own read-modify-write over the one document;
//   - a save that arrives while one runs lands in a single PENDING slot that the
//     latest entry overwrites, so a stalled disk accumulates nothing and the next
//     finished write carries the newest state (coalescing costs at most one full
//     read later, never correctness).
// A save that never settles therefore defers nothing: the read has already
// returned, the pending slot keeps the newest entry, and no rejection can escape —
// the tracked promise swallows both outcomes.
let issuesCacheWriteInFlight: Promise<unknown> | null = null;
let issuesCacheWritePending: any = null;

function drainIssuesSidebarCacheWrites(): any {
  if (issuesCacheWriteInFlight !== null || issuesCacheWritePending === null) return;
  const job = issuesCacheWritePending;
  issuesCacheWritePending = null;
  let run;
  try {
    run = Promise.resolve(job.store.save(job.identity, job.snapshot));
  } catch {
    run = Promise.resolve(false);
  }
  const settled = run.then(() => undefined, () => undefined);
  issuesCacheWriteInFlight = settled;
  settled.then(() => {
    if (issuesCacheWriteInFlight === settled) issuesCacheWriteInFlight = null;
    drainIssuesSidebarCacheWrites();
  });
}

function queueIssuesSidebarCacheWrite(cache: any, identity: string, read: any, plan: any, sequence: number): any {
  const store = issuesSidebarCacheStore();
  if (store === null) return false;
  const snapshot = issuesSidebarCacheSnapshot(cache, identity, read, plan, sequence);
  if (snapshot === null) return false;
  issuesCacheWritePending = { store, identity, snapshot };
  drainIssuesSidebarCacheWrites();
  return true;
}

// S4 (T3, L7): a session boundary no longer throws the cache away — the entries
// are the whole point of it, and the next session's first read is a delta because
// they are still there. What a boundary DOES still do is move the generation on,
// so an answer the ended session is still holding can never land in the cache the
// next session reads; the section's snapshot is dropped by `invalidateIssuesSidebar`
// beside it, so no frame drawn afterwards shows the ended session's rows.
function clearIssuesSidebarCache(): any {
  // The bump comes FIRST, so a read still holding the previous generation can
  // never write an entry this boundary has already moved past.
  issuesSidebarCacheGeneration += 1;
}

// S5 (T8): the client's cached gate answers (`gh-issues.js`) belong to the session
// that paid for them; a session that ends clears them so the next one starts from
// its own probe. Best effort: a missing seam or a failed clear never breaks the end
// of a session.
function clearIssuesGateCache(): any {
  try {
    const gh = libRequire("gh-issues.js");
    if (gh && typeof gh.clearCachedGhStatus === "function") gh.clearCachedGhStatus();
  } catch {
    // The cache is optional: a failed clear never breaks the end of a session.
  }
}

// S9 consumer half (issues-sidebar) / S8 (issues panel, T4): the panel READS the
// rail's cache so its first frame paints rows instead of waiting for `gh`. It is
// a READER only — the rail owns that entry (its one combined read, its merge, its
// count invariant and its invalidation) — and nothing here clears, shrinks or
// rewrites it.
//
// The key is the identity the panel just PROVED for this checkout, so an entry
// belonging to another repository is never used: no path may serve one
// repository's rows under another's name. No entry means `null`, which is what
// leaves every page exactly as it was before this cache existed (the mount reads
// the three scoped buckets as it always did). `get` answers deep-enough copies,
// so nothing the view does can reach the cached rows.
//
// A bucket the cache reported TRUNCATED (its `issueCount` exceeded what it can
// hold) cannot report an exact total: it is seeded with `truncated: true`, so the
// view paints `N+` and never claims a count it does not have. E17b: the SAME
// holds for an entry the cache calls INCONSISTENT — its cached rows no longer
// match the `issueCount` the response reported (which is why the rail's next sync
// is a full re-read), so a total derived from those rows is exactly the number
// the rail itself refuses to trust.
function issuesSidebarCachedPages(identity: string): any {
  if (issuesSidebarCache === null) return null;
  if (typeof identity !== "string" || identity.length === 0) return null;
  let cached = null;
  try {
    cached = issuesSidebarCache.get(identity);
  } catch {
    cached = null;
  }
  if (!cached || !cached.buckets || typeof cached.buckets !== "object") return null;
  const inexact = cached.inconsistent === true;
  const pages = new Map();
  for (const spec of ISSUES_PAGE_QUERIES) {
    const rows = cached.buckets[spec.id];
    if (!Array.isArray(rows)) continue;
    const truncated = inexact || !!(cached.truncated && cached.truncated[spec.id] === true);
    pages.set(spec.id, { issues: rows, total: rows.length, truncated });
  }
  return pages.size === 0 ? null : pages;
}

// S7 (T8): the rail's rows are the UNION of the two buckets the user named — the
// issues they authored (`mine`) and the ones they are assigned (`assigned`) —
// merged and deduplicated by issue number, with the `assigned` row winning a
// collision (it is the bucket the row's click opens). Each row keeps the bucket
// it came from, so the section can hand it to the opener. `involved` is not part
// of the merge.
//
// The merge never invents a row: a malformed entry with no usable number cannot
// be deduplicated, so it is dropped exactly like the cache drops it.
function mergeRailIssues(buckets: any): any[] {
  const byNumber = new Map();
  const source = buckets && typeof buckets === 'object' ? buckets : {};
  for (const key of ["mine", "assigned"]) {
    const rows = Array.isArray(source[key]) ? source[key] : [];
    for (const row of rows) {
      if (!row || typeof row !== "object" || !Number.isInteger(row.number) || row.number <= 0) continue;
      if (byNumber.has(row.number) && key !== "assigned") continue;
      byNumber.set(row.number, { ...row, bucket: key });
    }
  }
  return [...byNumber.values()];
}

// S9 (T10) part 3: the bucket a numbered open starts on. The rail's cache already
// knows where the number is: `assigned` when it holds it there, `mine` when it
// holds it ONLY there (the user's own priority — "assigned tiene prioridad"),
// and `assigned` when the cache is cold or unknown, which leaves the view to try
// the other bucket of the pair before it reports the number absent. A cache read
// that throws answers nothing, exactly like no cache: the panel still opens.
function issuesSidebarInitialBucket(pinned: any, number: unknown): string {
  if (issuesSidebarCache === null) return "assigned";
  if (!pinned || pinned.ok !== true || typeof pinned.identity !== "string") return "assigned";
  let entry = null;
  try {
    entry = issuesSidebarCache.get(pinned.identity);
  } catch {
    entry = null;
  }
  const has = (key: string) => {
    const rows = entry && entry.buckets && Array.isArray(entry.buckets[key]) ? entry.buckets[key] : [];
    return rows.some((row) => row && row.number === number);
  };
  if (has("assigned")) return "assigned";
  if (has("mine")) return "mine";
  return "assigned";
}

// S1/S6/S7 + S9: ONE read — a single `gh api graphql` request with the three
// scoped views (`mine`, `assigned`, `involved`) — for the checkout the session
// runs in. `/issues` keeps its own four tabs and the rail DRAWS the merged mine +
// assigned list (S7/T8); the same read fills the process cache, so a later
// consumer can open instantly. The identity is resolved FIRST — through the SAME
// composition `/issues` proves a browser open with, so a single-remote checkout
// has one too — and the read is bound to it; a resolution failure returns the S5
// error and makes no `gh` call at all. The cache decides the size: 100 per bucket
// with no (or an aged, or an inconsistent) entry, the newest 20 afterwards,
// merged by issue number. A failed read never touches the cache and returns the
// S5 error, so the section's T10 stale handling keeps working unchanged.
// `truncated` is true when EITHER contributing bucket's `issueCount` exceeded the
// cache cap, so the real total is larger than the merged rows and the overflow
// row says so.
//
// T15 (S6/S9): the read is numbered and generation-stamped BEFORE its first
// await, so its place in the order is the START, not the answer. A read with no
// bound session context reads nothing at all, and one whose generation moved on
// (shutdown, rebinding) never writes the cache — though it still returns the
// rows it read, for the section's own token to accept or discard.
async function loadIssuesSidebar(): Promise<any> {
  const sequence = (issuesSidebarReadSequence += 1);
  const cacheGeneration = issuesSidebarCacheGeneration;
  // S13 (T11) defence in depth: a host without the CLI never mounts this section,
  // so reaching this line means `gh` was on PATH at registration and is gone now.
  // Nothing to read, then — no `gh` child, no cache hydrate, not even the git
  // checkout probe (so this settled state costs zero children, which is what the
  // rail's own test measures). The line is the short dim one, exactly like the
  // non-repository state below, so the section's `stateSettled` keeps NO timer and
  // no later frame retries it.
  if (issuesGhCliMissing()) {
    return { ok: false, error: ISSUES_GH_CLI_MISSING_RAIL, errorTone: "dim" };
  }
  const sessionCtx = sessionContext();
  if (sessionCtx === null) {
    return { ok: false, error: "cannot read issues: the session has ended" };
  }
  const cwd = toolCwd(sessionCtx);
  let gh;
  try {
    gh = libRequire("gh-issues.js");
  } catch (err) {
    return { ok: false, error: `issues: cannot load the gh client: ${issuesSidebarError(err, "unknown error")}` };
  }
  const checkoutRoot = await oddCheckoutRootAsync(cwd);
  // S12 (T11): a cwd outside a repository is not a failure of the read — there is
  // simply nothing to read. The rail's own line is the short one, in the gray
  // tone, and names no path; `/warp` and `/issues` keep their fuller sentence.
  if (!checkoutRoot) return { ok: false, error: ISSUES_SIDEBAR_NOT_REPOSITORY, errorTone: "dim" };
  let resolved = null;
  try {
    resolved = await issuesBrowserRepoIdentity(gh, checkoutRoot);
  } catch (err) {
    resolved = { ok: false, error: issuesSidebarError(err, "cannot resolve this checkout's own repository") };
  }
  if (!resolved || resolved.ok !== true) {
    // S12 (T11) parity: a checkout with no remote at all is not a broken read
    // either — there is no GitHub repository to read from. Its one line is short
    // and gray, like the non-repository one, and the settled state keeps no
    // retry timer.
    if (resolved && resolved.noRemote === true) {
      return { ok: false, error: ISSUES_SIDEBAR_NOT_GITHUB, errorTone: "dim" };
    }
    return { ok: false, error: (resolved && resolved.error) || "cannot resolve this checkout's own repository" };
  }
  const identity = resolved.identity;
  const cache = issuesSidebarRelatedCache();
  // S21 (T17): a panel write marked this identity, which means its entry was
  // dropped on purpose and the disk half must not hand the stale one back: the
  // write invalidated the buckets, so the next read of them is the full one.
  const mustReadFull = issuesSidebarFullReadIdentities.has(identity);
  if (mustReadFull && cache !== null && typeof cache.drop === "function") {
    try {
      cache.drop(identity);
    } catch {
      // The mark alone still refuses the hydration below.
    }
  }
  // S4 (T3): hydrate the identity from the disk half BEFORE `plan`, so a warm
  // identity's first read in a new process is already a delta. Lazy by identity,
  // best effort, and only ever here. S21: never for an identity a write just
  // invalidated — that read exists to replace what the removed entry said.
  if (!mustReadFull) await hydrateIssuesSidebarCache(cache, identity, cacheGeneration);
  const plan = cache !== null ? cache.plan(identity) : { full: true, first: 20 };
  let read;
  try {
    read = await gh.listRelatedIssues({ first: plan.first }, { cwd: checkoutRoot, scope: identity });
  } catch (err) {
    return { ok: false, error: issuesSidebarError(err, "GitHub query failed") };
  }
  if (!read || read.ok !== true) {
    return { ok: false, error: (read && read.error) || "GitHub query failed" };
  }
  // T15 (defects 4 and 5): only an answer from the current generation, and only
  // one the cache has not already superseded, may write. The rows are returned
  // either way.
  const canWriteCache = cache !== null && issuesSidebarCacheGeneration === cacheGeneration;
  if (canWriteCache) {
    try {
      cache.apply(identity, read, { full: plan.full === true, sequence });
    } catch {
      // A cache that refuses the answer is no reason to lose the read itself.
    }
    // S21 (T17): the full read a write asked for has landed, so the buckets the
    // old entry held are replaced and the mark has done its job.
    if (plan.full === true) issuesSidebarFullReadIdentities.delete(identity);
    // S4 (T3): and only after a successful apply is the entry offered to the disk
    // half, so the file never holds rows memory refused — and only by a read that
    // is still the newest one STARTED, so an older answer can never overwrite the
    // file a newer read just wrote. It is QUEUED, never awaited: the answer is
    // already visible, and a slow disk must not hold the rail's next read.
    if (issuesSidebarReadSequence === sequence) {
      queueIssuesSidebarCacheWrite(cache, identity, read, plan, sequence);
    }
  }
  const cached = canWriteCache ? cache.get(identity) : null;
  const readBuckets = read.buckets && typeof read.buckets === "object" ? read.buckets : null;
  const issues = cached !== null && cached.buckets
    ? mergeRailIssues(cached.buckets)
    : mergeRailIssues({
      mine: readBuckets && readBuckets.mine ? readBuckets.mine.issues : [],
      assigned: readBuckets && readBuckets.assigned ? readBuckets.assigned.issues : [],
    });
  // A bucket whose `issueCount` outruns the rows the same answer carried is
  // truncated: the merged list cannot be the whole result.
  const readTruncated = (key: string) => {
    const bucket = readBuckets ? readBuckets[key] : null;
    if (!bucket || !Array.isArray(bucket.issues)) return false;
    return Number.isInteger(bucket.issueCount) && bucket.issueCount > bucket.issues.length;
  };
  const truncated = cached !== null && cached.truncated
    ? (cached.truncated.mine === true || cached.truncated.assigned === true)
    : (readTruncated("mine") || readTruncated("assigned"));
  return {
    ok: true,
    identity,
    issues,
    truncated,
    // S2 (issues-sidebar-click T1, correction): the generation this read was taken
    // under, so the section can carry it with the row and the click that opens it
    // can tell a live session's row from one the host retained across a boundary.
    generation: cacheGeneration,
  };
}

// S4 (issues-sidebar, L11/T12): a row click opens the PANEL on that issue
// instead of the browser. It reaches it through the SAME host route the overflow
// row uses — `pi.sendUserMessage("/issues <n>", { expandPromptTemplates: true })`.
//
// S9 (T10) removed the click's second identity proof. The panel PINS and PROVES
// the repository itself when it opens (invariant 6, `executeIssues`'s own pin and
// scope-drift gate), and the section's contract says so; the pre-dispatch proof
// awaited git (and, on a single-remote checkout, `gh`) before dispatching, so a
// click could be refused — or simply take a visible beat — for a repository the
// panel was about to prove anyway, and every refusal landed in a snapshot field
// nothing draws. The click is now synchronous: no awaited read, no generation
// check, no identity comparison. The number alone travels, and the panel decides.
//
// What the click still refuses is a host that truly cannot dispatch: no
// `sendUserMessage`, or one that throws. That refusal is made VISIBLE (S9) —
// one transcript entry through the host's `appendEntry` seam when it has one,
// else the notice seam, and never only the silent snapshot field. The
// `{ ok, error }` this returns is what the section records for its own readers.
//
// The row's bucket (S7/T8) may ride along as a third argument, but this seam does
// not dispatch it: the `/issues <n>` command picks the bucket from the cache when
// it runs, so the panel does not depend on a row the human clicked seconds ago.
// The row's identity rides along for the same reason the number does — it is what
// the section proved for THAT row — and is left as a one-shot hint for the open
// this dispatch starts (S2 above).
// `pi.sendUserMessage` returns void by contract, so this reports that the command
// was dispatched, never that a panel opened. Never throws.
const ISSUES_SIDEBAR_NOT_REPOSITORY = "not a git repository";
// The same short-line state one step further in: the checkout IS a repository,
// but it has no remote, so there is no GitHub repository to read issues from.
const ISSUES_SIDEBAR_NOT_GITHUB = "not a GitHub repository";
const ISSUES_PANEL_REFUSAL_ENTRY = "odd-worktree-issues-refusal";
const ISSUES_PANEL_DISPATCH_FAILED = "the host cannot dispatch the /issues command here";

// S9 (T10): one refusal, one visible surface. The host's own transcript entry is
// first (it survives the frame and needs no permission); the notice seam is the
// fallback a host that exposes one gets. Neither exists → the message lives only
// in the returned `{ ok: false }`, which the section still records.
function announceIssuesPanelRefusal(pi: IssuesHost, message: string): unknown {
  if (pi && typeof pi.appendEntry === "function") {
    try {
      pi.appendEntry(ISSUES_PANEL_REFUSAL_ENTRY, { line: message });
      return true;
    } catch {
      // A host that refuses the entry gets the notice seam below.
    }
  }
  const sessionCtx = sessionContext();
  const notify = sessionCtx && sessionCtx.ui ? sessionCtx.ui.notify : undefined;
  if (typeof notify === "function") {
    try {
      notify(message, "warning");
      return true;
    } catch {
      // Nothing left to tell; the caller still gets the refusal.
    }
  }
  return false;
}

// S2 (issues-sidebar-click T1, second half): the identity a rail click may leave as
// the one-shot hint for the open it dispatches. It is normalized with the SAME
// function every pinned read uses (`GH_REPO` in `issuesBrowserRepoIdentity`, a
// caller's `scope` in `scopeForCall`), so the hint is exactly the `<host>/<owner>/<repo>
// the read also keys the rail cache with. A value that does not normalize is no
// identity at all: no hint is recorded and the open takes the cached-scope pin.
function issuesPanelOpenHintIdentity(identity: unknown): string | null {
  if (typeof identity !== "string" || identity.trim() === "") return null;
  let gh;
  try {
    gh = libRequire("gh-issues.js");
  } catch {
    return null;
  }
  if (!gh || typeof gh.normalizeScopeIdentity !== "function") return null;
  let normalized;
  try {
    normalized = gh.normalizeScopeIdentity(identity, process.env);
  } catch {
    return null;
  }
  if (!normalized || normalized.ok !== true) return null;
  if (typeof normalized.identity !== "string" || normalized.identity.length === 0) return null;
  return normalized.identity;
}

// Test seam only: the cache/click generation a rail row's read is stamped with.
// A test that models a click the extension cannot construct on its own (one that
// carries a malformed identity) needs the CURRENT generation, and production code
// never reads this — the extension is the one place that owns the clock.
function issuesSidebarGeneration() {
  return issuesSidebarCacheGeneration;
}

function dispatchIssuesPanel(pi: IssuesHost, number?: unknown, identity?: unknown, _bucket?: unknown, generation?: number): any {
  // S1 (issues-sidebar-click T1): a click while a rail open is in flight has no
  // effect at all — not even a visible refusal — so it returns normally and
  // claims nothing.
  if (issuesPanelOpenBlocked()) return { ok: true };
  const token = { generation: issuesSidebarCacheGeneration };
  issuesPanelOpenToken = token;
  const asked = Number(number);
  const namesIssue = Number.isInteger(asked) && asked > 0;
  // S2 (issues-sidebar-click T1, second half): a click that names an issue AND
  // carries the identity its row was read from leaves both as the one-shot hint the
  // open it dispatches consumes. The dispatch still sends the number alone and stays
  // synchronous; the guard's release clears the hint with the token.
  //
  // Two facts decide whether that identity may still be trusted, and both belong to
  // the row, not to the click:
  // - the GENERATION its read was taken under. `session_start`, `session_shutdown`
  //   and a shell API rebinding move the generation on without invalidating the row
  //   callbacks the host already holds, so a deferred click can land after the
  //   session that read its row has ended. It still dispatches `/<issues> N`, but it
  //   must leave no hint: the repository it names belongs to the session that ended,
  //   and the open's own cached-scope pin is what the next session proved.
  // - the identity itself, normalized (see `issuesPanelOpenHintIdentity`).
  const rowGeneration = Number.isFinite(generation) ? generation : null;
  const hintIdentity = namesIssue && rowGeneration !== null && rowGeneration === token.generation
    ? issuesPanelOpenHintIdentity(identity)
    : null;
  issuesPanelOpenHint = hintIdentity === null
    ? null
    : { number: asked, identity: hintIdentity, generation: token.generation };
  armIssuesPanelOpenGuard(token);
  const command = namesIssue ? `/issues ${asked}` : "/issues";
  if (!pi || typeof pi.sendUserMessage !== "function") {
    // The host cannot dispatch, so nothing will run to release the guard.
    releaseIssuesPanelOpen(token);
    announceIssuesPanelRefusal(pi, ISSUES_PANEL_DISPATCH_FAILED);
    return { ok: false, error: ISSUES_PANEL_DISPATCH_FAILED };
  }
  try {
    pi.sendUserMessage(command, { expandPromptTemplates: true });
  } catch (err) {
    // A dispatch that threw reaches no command either.
    releaseIssuesPanelOpen(token);
    const message = `the /issues command could not be dispatched: ${issuesSidebarError(err, "unknown error")}`;
    announceIssuesPanelRefusal(pi, message);
    return { ok: false, error: message };
  }
  return { ok: true };
}

// S9 (T10): the refusal entry is one plain dim line, exactly like the warp
// queue's durable fallback, so a host that can append entries paints it as text
// instead of an unknown custom shape. A host without the renderer seam simply
// never shows the fallback.
//
// The shape is this file's own copy. The warp group's lives in its entry, and a module of one entry
// cannot reach another's scope, so the two surfaces paint the same line by construction: one row by
// contract, cut to the width the host offers (a narrow terminal loses the tail instead of wrapping),
// painted dim when the theme can paint.
function issuesRefusalLine(text: string, width: number): string {
  const room = Number.isSafeInteger(width) && width > 0 ? width : 0;
  if (room === 0) return "";
  const chars = [...String(text ?? "")];
  if (chars.length <= room) return chars.join("");
  return `${chars.slice(0, room - 1).join("").replace(/\s+$/, "")}…`;
}

function issuesRefusalWidget(line: string) {
  const text = String(line ?? "");
  return (tui: unknown, theme: any) => ({
    render(width: number) {
      const cut = issuesRefusalLine(text, width);
      if (cut.length === 0) return [];
      try {
        if (theme && typeof theme.fg === "function") {
          const painted = theme.fg("dim", cut);
          if (typeof painted === "string") return [painted];
        }
      } catch {
        // Fall through to the plain row.
      }
      return [cut];
    },
    invalidate() {},
  });
}

function registerIssuesRefusalEntryRenderer(pi: IssuesHost | null | undefined) {
  if (typeof pi?.registerEntryRenderer !== "function") return;
  try {
    pi.registerEntryRenderer(ISSUES_PANEL_REFUSAL_ENTRY, (entry, _options, theme) => {
      const line = entry && entry.data && typeof entry.data.line === "string" ? entry.data.line : "";
      return issuesRefusalWidget(line)(null, theme);
    });
  } catch {
    // Presentation only: a host that cannot register it still keeps the entry.
  }
}

// T18 (S11): end ONE binding — the shell API's own unregister first, then the
// section's `dispose()`, each guarded on its own so a teardown that throws still
// leaves the caller free to register the replacement. The slots are cleared
// BEFORE either call, so a re-entrant teardown cannot run twice and nothing keeps
// pointing at a section this module no longer owns. It is what a replacement (a
// republished shell API, a second mount) and `session_shutdown` both perform: without
// it the abandoned section keeps its self-scheduled floor timer alive for the
// rest of its drawn window and keeps reading the same `gh` traffic this feature
// exists to remove.
function teardownIssuesSidebar(): void {
  const disposer = issuesSidebarDisposer;
  const handle = issuesSidebarHandle;
  issuesSidebarDisposer = null;
  issuesSidebarHandle = null;
  if (disposer !== null) {
    try {
      disposer();
    } catch {
      // A shell API that refuses the unregister still gets its section disposed.
    }
  }
  if (handle !== null && typeof handle.dispose === "function") {
    try {
      handle.dispose();
    } catch {
      // A section that refuses `dispose()` never blocks the replacement.
    }
  }
}

// S3 (issues-sidebar): the repaint the shell API offers is the only thing the
// refresh reports; a host that paints by other means gets nothing extra.
function mountIssuesSidebar(pi: IssuesHost, api: any): void {
  let factory;
  try {
    factory = libRequire("issues-section.js");
  } catch {
    return;
  }
  if (!factory || typeof factory.createIssuesSection !== "function") return;
  // T18 (S11): a mount REPLACES the binding, so the previous one is torn down
  // before a new section exists (`/reload`, a republished shell API, a second
  // mount). Tearing down only once the factory is known to exist keeps a broken
  // module from costing the rail that was working.
  teardownIssuesSidebar();
  // T15 (S9, defect 4): binding the section to the shell API is a rebinding of this
  // cache wiring, like `/reload`; an answer a previous binding still holds must
  // not land in the new section's cache. S1 (issues-sidebar-click T1): a rebinding
  // also ends any rail open the previous binding dispatched, so it releases the
  // single-flight guard instead of leaving it to its timer.
  issuesSidebarCacheGeneration += 1;
  releaseIssuesPanelOpen();
  releasePrsPanelOpen();
  const onRefreshed = typeof api.requestRepaint === "function"
    ? () => {
      try {
        api.requestRepaint();
      } catch {
        // A repaint failure never breaks the section.
      }
    }
    : undefined;
  let handle;
  try {
    handle = factory.createIssuesSection({
      load: () => loadIssuesSidebar(),
      // S4 (T4): the second read — the viewer's own pull requests and the ones
      // awaiting their review — paints the header's `· N pr` and routes a row's
      // click to its linked pull request. The section starts it only after the
      // issues read proved a repository, and it keeps the `github` row label the
      // human named in customize.
      loadPullRequests: () => loadIssuesRailPullRequests(),
      // D9 (S4): the persisted count paints a cold start while that read is in
      // flight. Hydration belongs to the read alone — this seam is reached only
      // from the section's async loader, never from a frame or a session path —
      // and the live answer always replaces what it painted.
      hydratePullRequests: (identity: string) => hydrateIssuesRailPullRequests(identity),
      rowLabel: "github",
      // S10 (T8, L9): the rail re-reads on TIME, not on the session's activity.
      // The section owns the timer (armed by a draw, unref'd, cleared by
      // `invalidate()`/`dispose()`) and stops it once the section leaves the
      // drawn window below, so a hidden section keeps no timer (S11).
      refreshFloorMs: ISSUES_SIDEBAR_TIME_FLOOR_MS,
      timerDrawnWindowMs: ISSUES_SIDEBAR_DRAWN_WINDOW_MS,
      // T12/T17/S9: a row click and the overflow row dispatch the panel command.
      // The row's number and the bucket it came from ride the seam; the panel
      // proves the repository itself when it opens, so no proof runs on the click
      // path (`dispatchIssuesPanel` is synchronous). `openIssuesSidebarIssue` (the
      // browser opener this seam used to run) is gone with its only caller —
      // `issuesOpenInBrowser` survives for `/issues`' own `o` key.
      // S5 (T4): a row whose issue links a pull request carries the routed
      // destination instead of a click identity — the PR panel opens on THAT
      // number with the bucket its row belonged to. Every other row keeps the
      // old call, and the overflow row still opens the issues reader.
      open: (number: number, identity: any, bucket: string, generation: number) => {
        if (identity && typeof identity === "object" && Number.isInteger(identity.pullRequest)) {
          return dispatchPrsPanel(pi, identity.pullRequest, identity.pullRequestBucket);
        }
        return dispatchIssuesPanel(pi, number, identity, bucket, generation);
      },
      openAll: () => dispatchIssuesPanel(pi),
      onRefreshed,
    });
  } catch {
    return;
  }
  if (!handle || !handle.section) return;
  let disposer;
  try {
    disposer = api.registerSection(handle.section);
  } catch {
    return;
  }
  issuesSidebarHandle = handle;
  issuesSidebarDisposer = typeof disposer === "function" ? disposer : null;
  issuesSidebarApi = api;
}

// S2 (issues-sidebar): the section reaches the rail ONLY through the shell API's
// published object. A host without it is subscribed to the ready announcement
// ONCE and nothing else happens: no notify, no throw, no other surface touched.
// The pages and the designs this package contributes answer the same two paths from
// `extensions/cards.ts`, which owns its own subscription for them.
function registerIssuesSidebar(pi: IssuesHost) {
  try {
    const api = issuesSidebarShellApi();
    if (api !== null) {
      // T18 (S11): the SAME published object is the same shell API, so a second
      // moment (a `session_start` after a `session_shutdown` disposed the
      // section) binds the rail again only when it has no section; otherwise it
      // contributes nothing twice. A DIFFERENT object is a republished shell API:
      // its section is registered on it and the previous binding is replaced,
      // with `mountIssuesSidebar` tearing the old section down first.
      if (api !== issuesSidebarApi) {
        issuesSidebarApi = api;
      } else if (issuesSidebarHandle !== null) {
        return;
      }
      // S13 (T11, corrected): without the `gh` CLI this section is NEVER ADDED to
      // the rail — "nunca se agrega a sidebar github sidebar" — and there is no
      // line, notice or refusal to draw for it, because nothing was registered.
      // Only the GITHUB section is withheld: the picker's `alt+p`
      // shortcut and every other surface still register.
      if (!ISSUES_GH_CLI_ABSENT) mountIssuesSidebar(pi, api);
      return;
    }
    if (issuesSidebarSubscribed) return;
    const subscribed = subscribeShellReady(pi, () => {
      try {
        registerIssuesSidebar(pi);
      } catch {
        // The rail stays absent; every other surface keeps working.
      }
    });
    if (subscribed) issuesSidebarSubscribed = true;
  } catch {
    // The rail is optional: a broken shell API never breaks this extension.
  }
}

// S5 (issues-linked-prs-and-alt-i T2): the issues panel's key, the SECOND host
// shortcut and the picker's twin — same env-name convention, same fallback rule:
// the default is a convenience, never a requirement, and `/issues` stays reachable
// as a command with no key at all.
const ISSUES_KEYMAP_ENV = "GENTLE_PI_ISSUES_KEY";
// S5 (round L2): `alt+i` is the human's own call, exactly as `alt+p` was (S41),
// and it is bound the same way: on the host, once, never through the shell API.
const ISSUES_KEYMAP_DEFAULT = "alt+i";
const ISSUES_SHORTCUT_DESCRIPTION = "Open the issues panel: three scoped tabs, a filter and edits when permitted";

// S5: the environment's key when it holds a non-empty one, the default otherwise.
function issuesShortcutKey(): string {
  const configured = process.env[ISSUES_KEYMAP_ENV];
  if (typeof configured === "string") {
    const trimmed = configured.trim();
    if (trimmed !== "") return trimmed;
  }
  return ISSUES_KEYMAP_DEFAULT;
}

// S5: bound ONCE, at load, and ONLY when the `issues` command actually registered:
// the `gh`-absent gate skips that registration entirely, and a key with no command
// behind it would be a key that opens nothing forever. A host with no
// `registerShortcut` and a host that throws from it are that same silence — no key,
// no message, nothing else touched.
function bindIssuesShortcut(pi: IssuesHost | null | undefined) {
  try {
    if (typeof pi?.registerShortcut !== "function") return;
    if (typeof issuesCommandHandler !== "function") return;
    const handler = (...args: unknown[]) => {
      const run = issuesCommandHandler;
      if (typeof run !== "function") return;
      // The host hands a shortcut the session context; the command's own handler
      // is the ONE implementation, invoked with no argument (exactly `/issues`).
      // The host hands a shortcut the session context, the same one a command receives.
      const ctx = (args.length > 0 ? args[args.length - 1] : undefined) as IssuesContext;
      try {
        void run("", ctx);
      } catch {
        // A key never breaks the host.
      }
    };
    pi.registerShortcut(issuesShortcutKey(), { description: ISSUES_SHORTCUT_DESCRIPTION, handler });
  } catch {
    // The key is a convenience: a host that refuses it never breaks this extension.
  }
}

function rememberIssuesSidebarSession(ctx: IssuesContext | null | undefined): void {
  if (!ctx || typeof ctx !== "object") return;
  setSessionContext(ctx);
}

// S6 (issues-sidebar): a session that starts in ANOTHER checkout supersedes the
// previous one HERE, synchronously, before any awaited probe in the boundary
// piece below. The section drops its snapshot (the rail shows the loading row) and
// moves its latest-wins token on, so an answer the previous checkout's read is
// still holding lands nowhere instead of painting the repository the session
// left. A throwing seam never breaks session start.
function invalidateIssuesSidebar(): void {
  const handle = issuesSidebarHandle;
  if (!handle || typeof handle.invalidate !== "function") return;
  try {
    handle.invalidate();
  } catch {
    // The rail is optional: a failed supersede never breaks startup.
  }
}

// S3 amended (T13, L11): the session's own events ask the section for a read
// ONLY while the section is actually shown. A hidden section must cost nothing —
// no child process, no network, no timer — so the section is asked whether it
// was drawn inside the window, and only then does the activity floor apply (a
// fresher snapshot, a read in flight and a disposed section are the section's own
// business). Best effort like its neighbours: a throwing seam never breaks the
// hook that fired it.
function refreshIssuesSidebarIfDrawn(): void {
  const handle = issuesSidebarHandle;
  if (!handle) return;
  try {
    if (typeof handle.drawnWithin !== "function") return;
    if (handle.drawnWithin(ISSUES_SIDEBAR_DRAWN_WINDOW_MS) !== true) return;
    if (typeof handle.refreshIfStale !== "function") return;
    handle.refreshIfStale(ISSUES_SIDEBAR_ACTIVITY_FLOOR_MS);
  } catch {
    // A failed activity read never breaks the session; the next frame retries.
  }
}

// S5 (T4/S5): was the rail on screen in the session a boundary is replacing? A
// hidden section answers false and keeps costing nothing (invariant 28); the
// answer is taken BEFORE the boundary drops the drawn stamp.
function issuesSidebarWasDrawn(): boolean {
  const handle = issuesSidebarHandle;
  if (!handle || typeof handle.drawnWithin !== "function") return false;
  try {
    return handle.drawnWithin(ISSUES_SIDEBAR_DRAWN_WINDOW_MS) === true;
  } catch {
    return false;
  }
}

// S5 (T4/S5): the start-of-session preload — the issues and pull-request reads
// the rail would otherwise start on its first drawn frame. It is DISPATCHED and
// never awaited (the host awaits every `session_start` handler, invariant 24's
// sibling rule for the rail), and it runs only for the SAME section the host was
// actually painting: a hidden, brand-new or re-mounted section starts its read
// on the first DRAW, exactly as before, so nothing here spawns a child for a
// section nobody sees, and a teardown-and-remount (a republished shell API) never
// adds a second read behind the replacement's own first draw.
function preloadIssuesSidebar(handleBefore: any, wasDrawn: boolean): void {
  if (handleBefore === null || wasDrawn !== true) return;
  const handle = issuesSidebarHandle;
  if (handle === null || handle !== handleBefore) return;
  if (typeof handle.refreshIfStale !== "function") return;
  trackStartupTask(Promise.resolve().then(() => handle.refreshIfStale(ISSUES_SIDEBAR_ACTIVITY_FLOOR_MS)));
}

// S10 (T9): the result of a `bash` call whose COMMAND mutates a GitHub issue or
// pull request is the one moment the plugin knows something changed, so it forces
// ONE read right after that tool ends. The decision is the classifier's
// (`lib/issues/issues-bash-mutation.ts`, text only, no child process), and the cap is the
// section's (`forceRefresh`, L9: one forced read per 5 s, so a script running
// several `gh` writes cannot storm the API). Nothing happens for a non-`bash`
// tool — the classifier never even runs — and nothing happens while the section
// is not drawn (S11) or for a result the session that is running did not produce.
// Best effort like its neighbours: a throwing seam never breaks the result it
// rides on.
function forceIssuesSidebarRefreshForBash(event: IssuesToolEvent, ctx: IssuesContext | null | undefined): unknown {
  try {
    // S10 (T9): the event is read through the SAME accessors every other handler
    // uses — `oddToolNameOf`/`oddArgsOf` accept the host's other spellings, so a
    // result that arrives as `tool`/`args` is the same bash call and forces the
    // same read instead of silently matching nothing.
    if (oddToolNameOf(event) !== "bash") return;
    const handle = issuesSidebarHandle;
    if (!handle) return;
    // S11: the whole feature only serves a section that is on screen.
    if (typeof handle.drawnWithin !== "function") return;
    if (handle.drawnWithin(ISSUES_SIDEBAR_DRAWN_WINDOW_MS) !== true) return;
    // A result from a session that already ended forces nothing: the ctx it
    // carries is not the session this rail belongs to.
    if (!oddSessionStillCurrent(ctx)) return;
    if (typeof handle.forceRefresh !== "function") return;
    const input = oddArgsOf(event);
    const command = input && typeof input === "object" ? (input as { command?: unknown }).command : undefined;
    if (typeof command !== "string" || command.length === 0) return;
    const mutation = libRequire("issues-bash-mutation.js");
    if (!mutation || typeof mutation.bashMutatesIssuesOrPullRequests !== "function") return;
    if (mutation.bashMutatesIssuesOrPullRequests(command) !== true) return;
    handle.forceRefresh(ISSUES_SIDEBAR_FORCED_FLOOR_MS);
  } catch {
    // A forced read is best effort: it never breaks the result it rides on.
  }
}

// S21 (T17): a panel write changed the viewer's OWN assignment, so the rail's
// `mine`+`assigned` merge for THIS repository is no longer what the cache
// holds. A DELTA read can never say so: it merges by issue number, so a row
// the viewer was removed from would survive it forever. The entry is dropped
// (which is what makes `plan` answer the full size) and the identity is marked
// so the disk half cannot hydrate it back before that plan, and the rail reads
// NOW when it is on screen — a human's save is one action, so it is neither a
// script that needs the bash anti-storm cap nor something to wait 20 s for.
// Nothing here starts a read for a section nobody is drawing (S11).
function invalidateIssuesSidebarAssignment(identity: unknown): void {
  if (typeof identity !== "string" || identity.length === 0) return;
  issuesSidebarFullReadIdentities.add(identity);
  const cache = issuesSidebarRelatedCache();
  if (cache !== null && typeof cache.drop === "function") {
    try {
      cache.drop(identity);
    } catch {
      // A cache that refuses the drop still leaves the marked read full.
    }
  }
  const handle = issuesSidebarHandle;
  if (!handle) return;
  try {
    if (typeof handle.drawnWithin !== "function") return;
    if (handle.drawnWithin(ISSUES_SIDEBAR_DRAWN_WINDOW_MS) !== true) return;
    if (typeof handle.refresh !== "function") return;
    const pending = handle.refresh();
    if (pending && typeof pending.catch === "function") pending.catch(() => {});
  } catch {
    // The rail is optional: a failed refresh never breaks the panel's write.
  }
}

// The event's own session, against the one this rail was bound to. A host that
// gives no id on either side is answered by the drawn window instead, and a rail
// with no remembered session (a `/reload`, a shutdown) is answered with `false`.
function oddSessionStillCurrent(ctx: IssuesContext | null | undefined): boolean {
  const bound = sessionContext();
  const current = bound === null ? undefined : oddSessionId(bound);
  if (current === undefined) return false;
  const event = oddSessionId(ctx);
  return event === undefined || event === current;
}

// The five pieces this entry contributes, and the ids are stable so a `/reload` replaces its own
// instead of doubling them. None of them ends a chain: every one either records the session, tears it
// down or asks the rail for a read, and the core's own handler owns the position of each.
//
// `pi` is captured HERE, at registration, for the two things a piece needs from the host: the rail's
// rebind at a session boundary, and nothing else.
function registerIssuesPieces(pi: IssuesHost) {
  registerPiece("odd-worktree/issues/session_start", {
    id: "issues-session-boundary",
    priority: 10,
    run: (event: unknown, ctx: IssuesContext | null | undefined) => {
      // The session context FIRST: the rail's read, the preload below and every entry's own read
      // belong to the checkout this session started in.
      rememberIssuesSidebarSession(ctx);
      // T16 (S6/S9): a session that starts in another checkout also cuts the CACHE write path, not
      // just the section's snapshot. The identity — not the checkout — keys the cache, so two checkouts
      // of one repository share an entry: an answer the previous checkout's read still holds must not
      // seed the repository the session moved to, or the moved session starts from rows it discarded and
      // its first read would be a delta instead of a full one.
      issuesSidebarCacheGeneration += 1;
      // S1 (issues-sidebar-click T1): a rail click left over by the previous session is over — released
      // here, and inert anyway through the generation above.
      releaseIssuesPanelOpen();
      releasePrsPanelOpen();
      // S5 (T4/S5): the drawn stamp is read BEFORE the boundary clears it, and the binding is
      // remembered, because only a rail the host was painting — and that is still the same section
      // afterwards — earns the background preload below.
      const railHandleBefore = issuesSidebarHandle;
      const railWasDrawn = issuesSidebarWasDrawn();
      invalidateIssuesSidebar();
      // T18 (S11): a shutdown disposed the section, and a republished shell API is a new binding. This
      // is the moment both are picked up again; with a live section on the same shell API it is a no-op.
      registerIssuesSidebar(pi);
      // S5 (T4/S5): dispatched, never awaited, and only while the rail is active.
      preloadIssuesSidebar(railHandleBefore, railWasDrawn);
      // S5 (T8): the `gh` gate is DISPATCHED here, never awaited. The host awaits every handler it is
      // handed, one at a time, so awaiting it put the first prompt behind `gh api user` + `gh repo view`
      // and the checkout's own git probes on every open, resume and session switch (~1.1 s of network,
      // every time). It now runs in the background and applies its verdict when it lands; the
      // generation it carries is bumped FIRST, so a probe the previous checkout dispatched can never
      // apply its verdict here, and `/issues` awaits this same promise instead of starting a second
      // probe.
      issuesGateGeneration += 1;
      issuesGateProbe = null;
      // S13 (T11): without the CLI there is nothing for this gate to answer and nothing registered to
      // use the answer, so no probe is dispatched at all — no child, no network, nothing said.
      if (!ISSUES_GH_CLI_ABSENT) dispatchIssuesGate(ctx);
    },
  });
  registerPiece("odd-worktree/issues/session_shutdown", {
    id: "issues-session-teardown",
    priority: 10,
    run: () => {
      // S1 (issues-sidebar-click T1): an open the ended session dispatched never blocks the next one.
      releaseIssuesPanelOpen();
      releasePrsPanelOpen();
      // S4 (T4): a mutation mark belongs to the session that made it; a new session reads the
      // repository fresh and may trust its stored fallback again.
      prsRailStaleIdentities.clear();
      // S6 (issues-sidebar): a session that ends takes its rail with it. The snapshot is dropped, so a
      // frame drawn afterwards shows the loading row instead of the ended session's rows, and the
      // latest-wins token moves on, so a read still in flight lands nowhere and never repaints a
      // torn-down host.
      invalidateIssuesSidebar();
      // S4 (issues-startup-performance T3, L7): the READ CACHE is not session state.
      // `clearIssuesSidebarCache` still moves the generation on — a late answer lands nowhere — but the
      // entries STAY, so the next session's first read is a delta and a rail click opens `/issues`
      // already populated.
      clearIssuesSidebarCache();
      // S5 (T8): the gate's own state is session state too. The generation moves on, so a probe still in
      // flight lands nowhere and never notifies a dead UI, and the client's cached answers are dropped
      // so the next session probes afresh instead of inheriting its predecessor's.
      issuesGateGeneration += 1;
      issuesGateProbe = null;
      clearIssuesGateCache();
      // The remembered context is this session's own: a frame drawn after shutdown can never read with
      // a dead session's cwd.
      setSessionContext(null);
      // T18 (S11): the session that is ending leaves no floor timer behind. The snapshot was dropped
      // above and the binding is ended here: the shell API's unregister and the section's own
      // `dispose()`, so a frame the host still paints after shutdown arms nothing and reads nothing.
      teardownIssuesSidebar();
    },
  });
  registerPiece("odd-worktree/issues/turn_end", {
    id: "issues-activity-refresh",
    priority: 10,
    run: (event: unknown, ctx: IssuesContext | null | undefined) => {
      // S3 (issues-sidebar): the session's own activity is what keeps the rail current, because the host
      // produces no frame on an idle session. The context is remembered FIRST: `/reload` fires no
      // `session_start`, so the next activity is what re-binds the section's reads to the checkout this
      // session actually runs in instead of whatever cwd the host process has. T13: the read itself
      // happens only while the section is drawn.
      rememberIssuesSidebarSession(ctx);
      refreshIssuesSidebarIfDrawn();
    },
  });
  registerPiece("odd-worktree/issues/before_agent_start", {
    id: "issues-prompt-refresh",
    priority: 10,
    run: (event: unknown, ctx: IssuesContext | null | undefined) => {
      // The same activity trigger as the turn boundary and for the same reason, in the same order.
      rememberIssuesSidebarSession(ctx);
      refreshIssuesSidebarIfDrawn();
    },
  });
  registerPiece("odd-worktree/issues/tool_result", {
    id: "issues-bash-forced-refresh",
    priority: 10,
    run: (event: IssuesToolEvent, ctx: IssuesContext | null | undefined) => forceIssuesSidebarRefreshForBash(event, ctx),
  });
}

// The group's registration: the surfaces the host takes from this entry, the five pieces of the
// moments the core owns, and the shortcut bound to the command it opens.
//
// A host that refuses a registration keeps what it accepted: a refused surface costs that surface,
// never the rest of the package. The same posture as the core's own registration.
function registerIssuesEntry(pi: IssuesHost) {
  try {
    // S9 (T10): the issues-panel refusal's one visible fallback line.
    registerIssuesRefusalEntryRenderer(pi);
    // S2 (issues-sidebar): the rail section, only when the shell API is published; otherwise one
    // ready-announcement subscription. The pages, the designs and the user prompt card are
    // `extensions/cards.ts`'s, on the same object.
    registerIssuesSidebar(pi);
    registerIssuesCommand(pi);
    // S1 (prs): the pull-request sibling, behind the SAME `gh` gate and the same session probe —
    // absent `gh` means it is never registered either.
    registerPrsCommand(pi);
    // S5 (issues-linked-prs-and-alt-i T2): the issues panel's key, beside the picker's — bound after
    // its command exists, and therefore never when the `gh`-absent gate left that command
    // unregistered.
    bindIssuesShortcut(pi);
    registerIssuesPieces(pi);
  } catch {
    // Whatever the host refused, every other entry of this package still loads.
  }
}

export default function (pi: IssuesHost) {
  // Nothing of this package registers without a compatible published object, and the GITHUB rail is a
  // surface. A slot another plugin filled with an incompatible object first ("first wins") is not one
  // this entry may load on, so the two commands, the rail and the key stay out and the shell API
  // records the notice.
  if (issuesSidebarShellApi() === null) return;
  registerIssuesEntry(pi);
}

// The surface the suites read off the composed package, exactly as the monolith exported it: the TUI
// seam both readers resolve their helpers through, the rail click's dispatch and its generation clock,
// the one browser opener, and the startup barrier the host's shutdown waits with.
export { awaitPendingStartupTasks, setIssuesTuiLoader, dispatchIssuesPanel, issuesSidebarGeneration, issuesOpenInBrowser };
