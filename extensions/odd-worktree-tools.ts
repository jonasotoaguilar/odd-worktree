// @ts-nocheck
// odd-worktree-tools.ts — the odd-worktree Pi extension's core: what is left of the one monolith
// after the groups left it, and the one handler each SHARED host event keeps.
//
// One package, several entries: every group that could stand alone is a flat file beside this one
// (`extensions/<group>.ts`), and what a group needs from another crosses on a process slot rather
// than on a module variable, because Pi gives each entry its own module instances.
//
// Registers the read/inspect panels and their commands:
//   /odd       read this checkout's odd/ documents
//   /issues    read this checkout's GitHub issues, with label/assignee,
//              comment and close actions when the repository permits them
//   /prs       read this checkout's pull requests the same way
//
// The bash heading is not a preference of this package either: it contributes one DESIGN
// (`activity`) to the shell API's `/gentle:customize` → `Cards` page, on its
// `Card tool` line when the shell API can group tools (`default` | `activity`) and on
// the per-tool `bash` line on anything older, which the shell API owns, persists and
// repaints (lib/bash/bash-design.ts). The skill/ODD file card owns no preference at all: it
// is painted while that same `Card tool` line answers with this design, asked of the
// shell API per paint (lib/files/file-card-resolver.ts), and the host draws its own row for any
// other value. Nothing of that is registered here: the design, the `Cards`, `Tools` and `Alert`
// pages and the user prompt card are `extensions/cards.ts`'s, and this file keeps the two rails
// (the design's own gate is the shell API's published reader, which the file card asks per paint).
//
// The two agent worktree tools are `extensions/worktree.ts`'s and `/warp` with its card and its
// queue is `extensions/warp.ts`'s: `/warp` is the only way to move the session and the warp panel's
// ctrl+d the only way to remove a checkout, so no agent surface can do either (S3, S4).
//
// Worktree creation and removal use git; no other workspace manager takes part.
//
// The file is plain JavaScript with a .ts extension (// @ts-nocheck, no type
// annotations), so the test copy-to-.mjs loading pattern keeps working under
// plain node.

// S2/S4 (native-shell API T5): the shell API is THIS PACKAGE'S OWN CODE (`lib/shell-api/`), not a
// second plugin. Importing it publishes the frozen API object at
// `Symbol.for("odd-worktree/shell-api/v1")` at MODULE LOAD — before any `session_start`,
// and with no external plugin required — which is why the slot is already published when
// the factory below runs. A plain-JS host stubs this one import
// (`tests/fixtures/load-extension.js`), which is what keeps `tests/<module>/*.test.js` free of
// TypeScript.
import shellApiExtension from "../lib/shell-api/extension.ts";
// The seam and the helpers every entry needs: they live OUTSIDE `extensions/`, because a stray
// `.ts` in that directory would load as an extension of its own, and none of them carries
// cross-extension state.
import { libModule, libRequire, libRunner } from "../lib/extension-support/lib-seam.ts";
import { issuesSidebarShellApi, subscribeShellReady } from "../lib/extension-support/shell-api.ts";
import { oddChildSession, toolCwd } from "../lib/extension-support/context.ts";
import { resolveCardMetrics, setCardMetricsOverride } from "../lib/extension-support/card-metrics.ts";
import { notGitRepositoryLine } from "../lib/extension-support/checkouts.ts";
import { diffDesignSeam } from "../lib/extension-support/diff-design-seam.ts";
import { openExternalSuspended } from "../lib/extension-support/host-terminal.ts";
import { filesSessionWorktreeRoots as sessionWorktreeRootsOf, setFilesAgentLoader, setFilesTuiLoader } from "../lib/extension-support/files-seams.ts";
import { oddAssociatedNames, oddSessionRecord, replaceOddAssociated, requestOddSessionRefresh, setOddSessionRefresh, startOddSession } from "../lib/extension-support/odd-session.ts";
import { piecesOf } from "../lib/extension-support/process-slot.ts";
import { sessionContext, setSessionContext } from "../lib/extension-support/session-context.ts";
import { skillTriggerSessionSlot } from "../lib/extension-support/skill-trigger-session.ts";
import { advanceStartupEpoch, awaitPendingStartupTasks, startStartupTasks, trackStartupTask } from "../lib/extension-support/startup-tasks.ts";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";

const require = createRequire(import.meta.url);

// Package-side helpers live in lib/. Tests point GENTLE_WORKTREE_LIB_DIR
// at the real lib dir before importing the copied module; production
// resolves relative to `lib/extension-support/lib-seam.ts`, which derives `lib/`
// from its own URL and holds the rest of the contract: one load reads lib/ from
// disk once, fresh, and the `GENTLE_WORKTREE_LIB_DIR` override wins as given.

// The measurement the four cards this file still registers render with (`file-card-resolver`,
// `jobs-card-resolver`, the image card and the message cards), and the seam a suite injects. The two
// worktree tool cards left with their tools (`extensions/worktree.ts`), which reads the SAME slot
// through its own resolver: `lib/extension-support/card-metrics.ts` is process-wide, so one
// injection reaches every card of the package.
/** The measurement seam tests inject; `undefined` restores the runtime lookup. */
function setWorktreeToolCardMetrics(metrics) {
  setCardMetricsOverride(metrics);
}

function loadRuntimeToolCardMetrics() {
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
      visibleWidth: (text) => visibleWidth(text),
      truncateToWidth: (text, width, ellipsis) => truncateToWidth(text, width, ellipsis),
      wrapTextWithAnsi: (text, width) => wrapTextWithAnsi(text, width),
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

// One factory per metrics identity, so a render never rebuilds the cards. The


function oddToolNameOf(event) {
  if (!event || typeof event !== "object") return undefined;
  const name = event.toolName ?? event.tool ?? event.name;
  return typeof name === "string" ? name : undefined;
}

function oddArgsOf(event) {
  if (!event || typeof event !== "object") return undefined;
  return event.args ?? event.input ?? event.params ?? event.arguments;
}

// Path arguments across the tool_call / tool_result shapes: the file tools
// carry the document under `path` (accepted aliases cover older shapes).
function oddTouchedPaths(args) {
  const out = [];
  const push = (value) => {
    if (typeof value === "string" && value.length > 0) out.push(value);
  };
  if (typeof args === "string") {
    push(args);
    return out;
  }
  if (!args || typeof args !== "object") return out;
  const direct = args.path ?? args.file ?? args.filePath ?? args.filename ?? args.target;
  if (Array.isArray(direct)) direct.forEach(push);
  else push(direct);
  const plural = args.paths ?? args.files;
  if (Array.isArray(plural)) plural.forEach(push);
  return out;
}

function oddEventCwd(event, ctx) {
  if (ctx && typeof ctx.cwd === "string" && ctx.cwd.length > 0) return ctx.cwd;
  if (event && typeof event.cwd === "string" && event.cwd.length > 0) return event.cwd;
  return process.cwd();
}


function oddSessionId(ctx) {
  try {
    const id = ctx && ctx.sessionManager && typeof ctx.sessionManager.getSessionId === "function"
      ? ctx.sessionManager.getSessionId()
      : undefined;
    return typeof id === "string" && id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// The ODDs THIS session wrote or edited (odd-rail-section T8: S8, S9).
//
// S9: this is an ANNOTATION, never the source of truth. What exists and where it lives
// is the grouped model's answer (`lib/odd/odd-group.ts`), and which copy of a name is
// newest belongs to the rail's row model (`lib/odd/odd-rail-model.ts`); the
// record below only says "this session touched that document", so the rail can order it
// first and ask for an immediate refresh instead of waiting for its TTL.
//
// S8: the rule is lib/odd/odd-session.ts's — a `write` or an `edit` landing on an
// `odd/tasks/*.md` document. The DECISION lives there, as a pure function of the
// `{ toolName, paths }` this file already extracts for every other observation
// (`oddToolNameOf`, `oddTouchedPaths`, `oddEventCwd`), so there is no second
// tool-argument parser here and the rule is testable without a host.
//
// S8: the observation is `tool_result`, not `tool_call`, because a write which FAILS
// must not leave a phantom row: only a result that is not an error is a touch.
//
// S9: a SUBAGENT's write never reaches this handler — a subagent runs in its own
// session, with its own instance of this extension — so the parent records nothing for
// it. That is by design and not a gap to work around: the filesystem scan is what
// covers a subagent's ODD, and this record only ever annotates the session that
// actually made the call.
//
// The record itself is module scope so the rail's section (T4) can read `touched()`
// and request a refresh; nothing here draws, lists or decides anything.
//
// It is NOT part of the `Worktrees+` half: the ODD rail belongs to the worktree module
// only through registration, so the attribution has to be there with that module OFF —
// a session that cannot register a worktree still works on ODDs. Only the observation
// lives here, so leaving it on costs one comparison per tool result and no surface.
//
// The record, the association and the section's immediate-refresh request live on ONE process-wide
// slot (`lib/extension-support/odd-session.ts`): the rail that reads them and the attribution that
// writes them are not the same entry for long. The association is rebuilt from the ACTIVE branch
// (`getBranch()`) at `session_start` and after a subagent result is persisted, and it is grown by the
// live touch record, so a document the session just wrote shows before any history read sees it.
// Name-keyed, exactly like the model: `railRows` draws only these names (lib/odd/odd-rail-model.ts).
//
// `oddSession` is the module surface's own view of the slot's record, and the factory is the one place
// it is assigned, beside the slot's write: an ES module export is a binding, not a property, so the
// value a suite reads off this module cannot be made to read the slot on access. `oddAssociated` is
// the slot's Set itself, refilled in place, so it needs no view to stay live.
let oddSession = null;
const oddAssociated = oddAssociatedNames();

// The record this load owns, or null when the module cannot be loaded. It is created
// whatever the `Worktrees+` switch says, because the attribution is not a worktree
// feature (see above); the module's own factory takes an injectable clock, and
// production passes none and gets `Date.now`.
function createOddSession() {
  try {
    // The PATH, not the bare name: `odd-session` is a stem two groups carry — this record and the
    // seam that shares it between entries — so the bare name is ambiguous and resolves to nothing.
    const lib = libRequire("odd/odd-session.js");
    if (!lib || typeof lib.createOddSession !== "function") return null;
    return lib.createOddSession();
  } catch {
    // No record: an annotation nobody can keep is left out, never fatal.
    return null;
  }
}

// S8 (T8): ONE durable entry per registered touch, guarded exactly like
// `warpAppendQueueEntry`: a host without the seam, or one that throws, simply records
// the touch in memory and shows nothing. No entry renderer is registered for it — a
// custom entry paints nothing in the transcript unless it is paired with one (Pi's
// `appendEntry`/`registerEntryRenderer` contract) — so a touch never adds a line.
function appendOddTouchEntry(pi, entry) {
  if (!pi || typeof pi.appendEntry !== "function") return false;
  try {
    pi.appendEntry(entry.customType, entry.data);
    return true;
  } catch {
    return false;
  }
}

// The `tool_result` observation (S8): never throws, never patches the result, and does
// nothing at all when the worktree module left no record.
// S1 (odd-auto-identity): the ODD this session just wrote to names the session, ONCE,
// and only while it has no name. `pi.setSessionName` is the host's own accessor — Pi
// persists the name as a session info entry, so no file of ours holds an identity and
// nothing here reaches the agent's tool set. A declared subject or a human rename always
// wins: a name that already exists is the latch that keeps every later write from
// touching it. Naming is bookkeeping, so a host without the accessors, or one that
// throws, never costs the touch record it rides on.
function autoNameSessionFromOdd(oddName, pi) {
  try {
    const host = pi && typeof pi === "object" ? pi : null;
    if (host === null || typeof host.setSessionName !== "function") return;
    // Both accessors or neither: without reading the name there is no way to know whether
    // an identity already exists, and a guess would replace somebody else's answer — and
    // then ask again on the next touch, because a guess cannot become a latch.
    if (typeof host.getSessionName !== "function") return;
    const lib = libRequire("odd-auto-identity.js");
    if (!lib || typeof lib.autoIdentityName !== "function") return;
    const next = lib.autoIdentityName(host.getSessionName(), oddName);
    if (next === null) return;
    host.setSessionName(next);
  } catch {
    // Never fatal: an unnamed session is the state this hook improves, not one it needs.
  }
}

function noteOddSessionTouch(event, ctx, pi) {
  try {
    const session = oddSessionRecord();
    if (session === null) return;
    const toolName = oddToolNameOf(event);
    // The registration test runs in lib before a timestamp is read, so a `read`, a
    // `bash` or any other tool costs no clock and no entry.
    const registered = session.note({
      toolName,
      paths: oddTouchedPaths(oddArgsOf(event)),
      cwd: oddEventCwd(event, ctx),
      isError: event && typeof event === "object" ? event.isError === true : false,
    });
    if (registered !== true) return;
    // The document this call just registered is the record's front row (a touch always
    // moves its document there), so the persisted entry carries exactly the recorded
    // path and `at` instead of a second reading of the clock.
    const touch = session.touched()[0];
    if (!touch) return;
    // S1 (odd-auto-identity): a session with no identity takes this ODD's name; one that
    // already has a name keeps it.
    autoNameSessionFromOdd(touch.name, pi);
    // T4 (S2): the live record is association evidence too, so the row can show now.
    for (const recorded of session.touched()) oddAssociated.add(recorded.name);
    appendOddTouchEntry(pi, session.entryOf(touch));
    requestOddSessionRefresh();
  } catch {
    // A `tool_result` observation is bookkeeping: it never breaks the result it rides on.
  }
  return undefined;
}

// S3 (odd-rail-session-scope): the entries of the ACTIVE branch, `getBranch()` and
// not `getEntries()`. `getEntries()` is append-only, so an abandoned branch still sits
// in it and its writes would claim work this session did not do. A manager that cannot
// answer the branch falls back to its append-only list rather than restoring nothing.
function sessionBranchEntries(ctx) {
  const sm = ctx && ctx.sessionManager ? ctx.sessionManager : null;
  if (!sm) return undefined;
  if (typeof sm.getBranch === "function") {
    try {
      const branch = sm.getBranch();
      if (Array.isArray(branch)) return branch;
    } catch {
      // A branch it cannot read still has its append-only answer below.
    }
  }
  if (typeof sm.getEntries === "function") {
    try {
      const entries = sm.getEntries();
      if (Array.isArray(entries)) return entries;
    } catch {
      // No answer at all: the caller restores nothing.
    }
  }
  return undefined;
}

// T4 (S2-S4): replace the association with what these branch entries name, UNIONED
// with the live touch record — a touch not yet persisted is still this session's
// work. Answers whether the association could be applied at all: the module may be
// unavailable, and a caller that gets `false` keeps whatever it already had.
function applyOddAssociation(entries) {
  try {
    const lib = libRequire("odd/odd-session.js");
    if (!lib || typeof lib.associatedFromHistory !== "function") return false;
    const next = lib.associatedFromHistory(entries);
    const session = oddSessionRecord();
    if (session !== null) {
      for (const touch of session.touched()) next.add(touch.name);
    }
    replaceOddAssociated(next);
    return true;
  } catch {
    // A module that cannot answer costs the association, never the boundary.
    return false;
  }
}

// T4: re-read the ACTIVE branch and apply it. The subagent-result hook is the one
// trigger besides `session_start`.
function syncOddAssociation(ctx) {
  try {
    const entries = sessionBranchEntries(ctx);
    if (!Array.isArray(entries)) return false;
    return applyOddAssociation(entries);
  } catch {
    return false;
  }
}

// S8 (T8): the resume boundary. `session_start` fires for a new, resumed, forked and
// reloaded session alike, and the persisted entries are what a resumed session
// remembers — so the record is rebuilt from them there and nowhere else. A manager that
// cannot answer restores nothing (lib/odd/odd-session.ts skips every garbage entry).
//
// T4 (S2, S3): the SAME boundary rebuilds the association, from the active branch.
// It is a replace, not a merge: a session boundary is a fresh session.
function restoreOddSession(ctx) {
  try {
    const entries = sessionBranchEntries(ctx);
    const session = oddSessionRecord();
    if (session !== null) session.restore(entries);
    replaceOddAssociated([]);
    if (Array.isArray(entries)) applyOddAssociation(entries);
  } catch {
    // An unreadable session manager leaves the record and the association empty,
    // never the boundary broken.
  }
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
function runSkillPieces(event, payload, ctx) {
  for (const piece of piecesOf(`odd-worktree/skills/${event}`)) {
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
function runPromptPieces(name, event, ctx) {
  for (const piece of piecesOf(`odd-worktree/prompt/${name}`)) piece.run(event, ctx);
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
function runUsagePieces(name, event, ctx) {
  for (const piece of piecesOf(`odd-worktree/usage/${name}`)) piece.run(event, ctx);
}

function runWorktreePieces(name, event, ctx) {
  for (const piece of piecesOf(`odd-worktree/worktree/${name}`)) {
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
function runTasksPieces(name, event, ctx) {
  for (const piece of piecesOf(`odd-worktree/tasks/${name}`)) {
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
function runCodegraphPieces(name, event, ctx) {
  for (const piece of piecesOf(`odd-worktree/codegraph/${name}`)) {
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
async function runWarpPieces(name, event, ctx) {
  for (const piece of piecesOf(`odd-worktree/warp/${name}`)) await piece.run(event, ctx);
}


let oddTuiLoader = () => import("@earendil-works/pi-tui");

function setOddTuiLoader(loader) {
  oddTuiLoader = loader;
}

// The checkout the session runs in (S2): inside a worktree that is the
// worktree, never the principal. Anything that cannot resolve to a Git root
// fails closed instead of guessing a directory.
function oddCheckoutRoot(cwd) {
  try {
    const repo = libRequire("worktree-git.js").repoIdentity(cwd);
    if (repo && typeof repo.root === "string" && repo.root.length > 0) return repo.root;
  } catch {
    // Not a Git checkout, or git is unavailable: fail closed below.
  }
  return null;
}

// S21: /odd is an INTERACTIVE path, so its checkout read is the ASYNC twin
// (`repoIdentityAsync`, the same two fixed `git rev-parse` probes awaited).
// `spawnSync` here froze the whole session for the child's lifetime — which is
// exactly the «se traba a veces» report — and a slow mount made that lifetime
// seconds long. The synchronous reader stays for the callers that cannot await.
async function oddCheckoutRootAsync(cwd) {
  try {
    const git = libRequire("worktree-git.js");
    const repo = await git.repoIdentityAsync(cwd, { runAsync: libRunner(git) });
    if (repo && typeof repo.root === "string" && repo.root.length > 0) return repo.root;
  } catch {
    // Not a Git checkout, or git is unavailable: fail closed below.
  }
  return null;
}

// The CHEAP listing of one checkout: `odd/tasks` on disk in the documented
// mtime order, with no Git process at all. The viewer paints its first frame
// from this and answers "is there anything to read here?" with it, so opening
// /odd never waits on a history walk.
function oddDocsLocal(root) {
  try {
    const listing = libRequire("odd-docs.js").listOddDocsLocal(root);
    if (listing && typeof listing === "object") return listing;
  } catch {
    // A missing or broken lib never opens a viewer over nothing.
  }
  return { ok: false, reason: "no-checkout", docs: [] };
}

// The ORDERED listing: the same documents ranked by the checkout's own git
// recency (commit time, or a local edit), read through the awaited reader so a
// slow or network-mounted checkout never freezes the host event loop. The caller
// applies it to the OPEN view, so the viewer is never blocked behind it.
async function oddDocsOrdered(root) {
  try {
    const listing = await libRequire("odd-docs.js").listOddDocsAsync(root);
    if (listing && typeof listing === "object") return listing;
  } catch {
    // A missing or broken lib never opens a viewer over nothing.
  }
  return { ok: false, reason: "no-checkout", docs: [] };
}

// The whole listing for a session cwd: checkout root, then the ranked order.
// This is what `r` reloads through, so a reload is awaited off the loop exactly
// like the initial load.
async function oddDocsFor(cwd) {
  const root = await oddCheckoutRootAsync(cwd);
  if (!root) return { ok: false, reason: "no-checkout", docs: [] };
  return oddDocsOrdered(root);
}

function oddTerminalRows(hostTui) {
  try {
    const rows = hostTui && hostTui.terminal ? hostTui.terminal.rows : undefined;
    if (Number.isFinite(rows) && rows > 0) return rows;
  } catch {
    // A hostile host object never breaks the view.
  }
  return 24;
}

// S6 (T4): the ONE optional target `/odd <target>` takes — and the reason the
// refusal sentence keeps exactly the wording it always had. Two shapes are
// targets: an ABSOLUTE path to an existing `odd/tasks/*.md` document (the rule
// lib/odd/odd-docs.ts scans: directly under that directory, never a dotfile), and a
// BARE ODD name, which is resolved against the loaded groups below because only
// the scan knows which names exist. Everything else — a flag, a relative path, a
// nested path, another extension, a document outside `odd/tasks` — is the
// unknown option it always was. This panel is never a general file opener.
function oddTargetRequest(raw, cwd) {
  if (raw === "") return { kind: "none" };
  // A flag is never a target, so `--nope` keeps refusing before any git read.
  if (raw.startsWith("-")) return { kind: "invalid" };
  if (path.isAbsolute(raw)) {
    return oddTaskDocument(raw, cwd) ? { kind: "path", target: raw } : { kind: "invalid" };
  }
  // A relative path is refused rather than resolved against the session cwd: the
  // target is either an absolute document or a name, and nothing in between.
  if (raw.includes("/") || raw.includes(path.sep)) return { kind: "invalid" };
  return { kind: "name", name: raw };
}

// S6/T17 (F4): a document is `<checkout>/odd/tasks/<name>.md`, non-recursive, no
// dotfile — the segments come from the library that owns the rule instead of being
// restated here, and the file has to be a regular one, exactly like the scan's own
// row. The argument is RESOLVED first (`path.resolve` against the call's cwd, the
// `odd/tasks` pair), because the grammar is about the path a
// reader MEANS: `tasks/./x.md` and `tasks/../tasks/x.md` name the listed document,
// and validating their raw segments refused paths `path.resolve` makes equal. Only
// the resolved path is validated, so a sibling that resolves outside `odd/tasks`, a
// non-`.md`, a dotfile and a nonexistent target keep the refusal they always had.
function oddTaskDocument(target, cwd) {
  let resolved;
  try {
    resolved = path.resolve(typeof cwd === "string" && cwd.length > 0 ? cwd : process.cwd(), target);
  } catch {
    return false;
  }
  const name = path.basename(resolved);
  if (!/\.md$/i.test(name) || name.startsWith(".")) return false;
  let segments = ["odd", "tasks"];
  try {
    const shared = libRequire("odd-docs.js").TASKS_DIR;
    if (typeof shared === "string" && shared.length > 0) {
      const parts = shared.split(/[\\/]+/).filter((part) => part.length > 0);
      if (parts.length >= 2) segments = parts;
    }
  } catch {
    // The documented default above stands.
  }
  const dir = path.dirname(resolved);
  if (path.basename(dir) !== segments[segments.length - 1]) return false;
  if (path.basename(path.dirname(dir)) !== segments[segments.length - 2]) return false;
  try {
    return fs.statSync(resolved).isFile();
  } catch {
    return false;
  }
}

// S10/S13 (T4): the grouped model the panel draws and `a` toggles. `roots` is the
// session's REGISTERED worktrees: an array groups exactly those, absent groups
// every owned worktree. S11 (T6): `all` is the panel's ALL-worktrees mode — every
// worktree Git lists, registered or not — and it wins over `roots`, so the two are
// never combined. The read is awaited off the same git seam the rest of this file
// uses, and a model that cannot be read is `null`, which leaves the flat listing
// the caller already holds standing.
async function oddGroupsFor(repoRoot, roots, all = false) {
  try {
    const git = libRequire("worktree-git.js");
    const scope = {};
    if (all === true) scope.all = true;
    else if (Array.isArray(roots)) scope.roots = roots;
    const grouped = await libRequire("odd-group.js").groupOddDocs({
      repoRoot,
      runAsync: libRunner(git),
      // S13 (T13): a listing Git cannot answer is NO model, never a synthetic
      // main made of this checkout — inside a linked worktree that would show
      // its private documents under main's name on both surfaces.
      failClosed: true,
      ...scope,
    });
    if (Array.isArray(grouped)) return grouped;
  } catch {
    // A missing or broken lib never opens a grouped panel.
  }
  return null;
}

// D2 (T6): the sentinel `lib/odd/odd-view.ts` exports for "this answer was SUPERSEDED,
// do nothing". Resolving it is how a reload reports that it lost the race without
// touching the frame, the preview scroll or the footer's reload state — the view
// owns that reading, this file only names it. `Symbol.for` keeps one identity even
// across this package's lib require-cache purge, so no second copy of the string
// lives here.
function oddReloadSuperseded() {
  return libRequire("odd-view.js").RELOAD_SUPERSEDED;
}

// S21 (T4): the listing that ranks ONE checkout's own documents belongs to main's
// group — the list the panel actually draws. Without this the ranked answer and
// `r` would refresh a listing nobody sees.
//
// odd-dedupe T3 (S3): that listing is a FRESH read of main's checkout, so it can
// name a document the grouped model no longer holds — a worktree's newer copy won
// the election and main's own copy was dropped. The merge therefore never copies the
// listing in: it walks the rank in order and keeps, for each ranked NAME main's group
// still holds, the group's OWN elected document (its `docPath` and `mtimeMs` are the
// model's), carrying the ranked entry's `order` when it has one; a ranked name main's
// group no longer holds is skipped, so the election is never undone; and an elected
// document the ranking did not name is appended in group order, so a listing that is
// short never hides a row. A group that is not main is returned untouched.
function oddGroupsWithRankedMain(groups, docs) {
  if (!Array.isArray(groups) || !Array.isArray(docs)) return groups;
  return groups.map((group) => (group && group.isMain === true
    ? { ...group, docs: oddElectedMainDocs(group, docs) }
    : group));
}

// T3's merge: main's group's own elected copies, in the rank. Only the ORDER and
// each ranked name's `order` come from the listing; what is drawn is the model's
// document, so a row the election dropped can never re-enter here.
function oddElectedMainDocs(group, ranked) {
  const kept = Array.isArray(group.docs) ? group.docs : [];
  const byName = new Map();
  for (const doc of kept) {
    if (!doc || typeof doc !== "object") continue;
    if (typeof doc.name !== "string" || doc.name.length === 0) continue;
    if (!byName.has(doc.name)) byName.set(doc.name, doc);
  }
  const merged = [];
  const placed = new Set();
  for (const entry of ranked) {
    const name = entry && typeof entry.name === "string" ? entry.name : "";
    const doc = name.length === 0 ? undefined : byName.get(name);
    if (doc === undefined || placed.has(doc)) continue;
    placed.add(doc);
    const order = entry.order;
    merged.push(typeof order === "number" && Number.isFinite(order) ? { ...doc, order } : doc);
  }
  for (const doc of kept) {
    if (placed.has(doc)) continue;
    placed.add(doc);
    merged.push(doc);
  }
  return merged;
}

// S10/S12 (T10): MAIN's own checkout, read off the group that says it is main. The
// session's checkout is only the fallback for a model that could not be read: a
// session running in a LINKED WORKTREE ranks that worktree's documents if the
// caller hands it `cwd`, and they would land in main's group.
function oddMainRoot(groups, fallback) {
  if (!Array.isArray(groups)) return fallback;
  const main = groups.find((group) => group && group.isMain === true);
  const root = main && typeof main.checkoutRoot === "string" ? main.checkoutRoot : "";
  return root.length > 0 ? root : fallback;
}

// S6/S10 (T10): "there is nothing to read" is the MODEL's answer, never one
// checkout's — true only when every loaded group, main included, is empty. A model
// that could not be read answers `true`, so the flat listing's own emptiness still
// decides exactly as it did before.
function oddModelIsEmpty(groups) {
  if (!Array.isArray(groups)) return true;
  return groups.every((group) => !Array.isArray(group && group.docs) || group.docs.length === 0);
}

// S13/T15 (L11): the ONE listing both ODD surfaces draw. The panel's list and the
// degraded menu are this single value: `lib/odd/odd-listing.ts` sorts each group's
// documents with one comparator, emits a duplicate path ONCE, and derives every
// label — a name that appears once keeps its exact plain text, a repeated name
// gains the checkout that holds it, and two checkouts with the SAME basename are
// told apart by the shortest path segments that distinguish them — so no two
// labels can collide and the menu can never drift from the panel. Nothing here
// sorts, dedupes or labels anything of its own: the module is the only authority.
// A document carrying `order` keeps the sequence its caller handed over (T16);
// nothing in this file puts one there for the panel, whose order comes from the
// model, and `oddMenuListing` below is the one caller that does.
function oddListingFor(groups) {
  const empty = { groups: [], menu: [] };
  let buildListing;
  try {
    buildListing = libRequire("odd-listing.js").buildListing;
  } catch {
    // A missing or broken lib never opens a viewer over a listing it invented.
    return empty;
  }
  if (typeof buildListing !== "function") return empty;
  let listed;
  try {
    listed = buildListing({ groups: Array.isArray(groups) ? groups : [] });
  } catch {
    return empty;
  }
  if (!listed || typeof listed !== "object") return empty;
  return {
    groups: Array.isArray(listed.groups) ? listed.groups : [],
    menu: Array.isArray(listed.menu) ? listed.menu : [],
  };
}

// T17/F3: the model's own groups carrying the LISTING's labels. `applyOddLoad` hands
// the view what it read, and the view paints a row from `label` when it has one; the
// labels come from the ONE listing (`lib/odd/odd-listing.ts`), keyed by resolved path, so
// the rows the panel paints and the choices the menu offers can never disagree about
// what a document is called — and two checkouts sharing a basename no longer paint
// the same text. The groups and documents themselves are handed over untouched (an
// empty main group included: the view needs it to draw a worktree's delta), so a
// model the listing could not label keeps exactly what it had.
function oddLabelledGroups(groups) {
  if (!Array.isArray(groups)) return null;
  const byPath = new Map();
  for (const group of oddListingFor(groups).groups) {
    for (const entry of group.entries) byPath.set(path.resolve(entry.path), entry.label);
  }
  return groups.map((group) => {
    if (!group || typeof group !== "object" || !Array.isArray(group.docs)) return group;
    return {
      ...group,
      docs: group.docs.map((doc) => {
        if (!doc || typeof doc !== "object") return doc;
        const target = typeof doc.docPath === "string" ? doc.docPath
          : (typeof doc.path === "string" ? doc.path : "");
        const label = target.length === 0 ? undefined : byPath.get(path.resolve(target));
        return label === undefined ? doc : { ...doc, label };
      }),
    };
  });
}

// S13/T15: MAIN's own documents for a model that could not be read. A session
// inside an UNREGISTERED linked checkout may never be offered that checkout's
// private documents, so this is main's `odd/tasks` and nothing else — and with no
// main root, or nothing under it, it is EMPTY rather than this checkout's.
// `ranked` is main's own ranking when a Git walk answered (T16): the documents keep
// ITS order — each carries the index it was ranked at — instead of the mtime order
// the cheap scan gives them. A caller that passes none gets the scan, exactly as
// before.
function oddMainListing(mainRoot, ranked) {
  if (typeof mainRoot !== "string" || mainRoot.length === 0) return { groups: [], menu: [] };
  const handed = Array.isArray(ranked) ? ranked : null;
  const scanned = handed === null ? oddDocsLocal(mainRoot) : null;
  const source = handed !== null ? handed : (Array.isArray(scanned && scanned.docs) ? scanned.docs : []);
  const docs = [];
  for (const doc of source) {
    if (!doc || typeof doc.path !== "string") continue;
    let mtimeMs = 0;
    try {
      const stats = fs.statSync(doc.path);
      if (Number.isFinite(stats.mtimeMs)) mtimeMs = stats.mtimeMs;
    } catch {
      // An unreadable time is the oldest instant there is; it never hides a
      // document (the listing's own rule).
    }
    const row = { path: doc.path, name: doc.name, mtimeMs };
    docs.push(handed === null ? row : { ...row, order: docs.length });
  }
  return oddListingFor([{ checkoutName: "main", checkoutRoot: mainRoot, isMain: true, docs }]);
}

// S13/T15 (L11/T16): the DEGRADED MENU's listing. 53ae2b2's menu listed a main
// checkout's documents in the order lib/odd/odd-docs.ts ranks them — commit recency,
// then display name — and that sequence is kept here: main's own documents are
// read through the SAME awaited ranking the panel's `r` uses, handed to main's
// group (`oddGroupsWithRankedMain`), and each carries the index it landed at so
// `buildListing` PRESERVES the rank instead of re-deriving one from mtime. This is
// the only place in this file that passes an order signal; it never re-ranks by
// hand and never reads a commit itself. A walk that cannot answer (or finds
// nothing) leaves `listed` exactly as it is — the documented mtime fallback, never
// an empty menu.
async function oddMenuListing(groups, mainRoot, listed) {
  const model = Array.isArray(groups) ? groups : null;
  const root = oddMainRoot(model, mainRoot);
  const ranked = await oddDocsOrdered(root);
  if (!ranked || ranked.ok !== true || !Array.isArray(ranked.docs) || ranked.docs.length === 0) return listed;
  const ordered = ranked.docs.map((doc, order) => ({ ...doc, order }));
  if (model === null) return oddMainListing(root, ordered);
  return oddListingFor(oddGroupsWithRankedMain(model, ordered));
}

// S6/S13/T15/T19: a document's identity is its REAL path, never its spelling.
// `fs.realpathSync` on its own is not enough here: its JavaScript implementation
// collapses a `..` that FOLLOWS a symlink lexically, which is exactly the case
// this rule exists for (`<link>/../<name>.md` names the linked tree's inode, not
// the local document the spelling collapses to). The platform's own `realpath`
// is asked FIRST and only a runtime without it falls back. `null` is a path the
// filesystem cannot resolve, which matches nothing — hence a STRICT helper of its
// own rather than `oddRealPathOf`, whose documented fallback is the resolved
// spelling and whose callers compare directories, not documents.
function oddDocumentRealPath(target) {
  try {
    if (typeof fs.realpathSync.native === "function") return fs.realpathSync.native(target);
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

// S6/S13/T15/T19: the document a listing carries at this absolute target, as the
// LISTED spelling — so a path with a `.` component opens the document the listing
// names, never whatever string the reader typed. `null` means the listing does
// NOT offer it, which is what refuses a private target of an unregistered
// checkout even when the grouped model could not be read. The match is by REAL
// path: a target that traverses a symlink names whatever inode that link reaches,
// so comparing the resolved spellings alone opened the LOCAL document while the
// reader's target was another tree's file (L13's one non-layout-gated finding). A
// listed document reached without a symlink realpaths to itself, so the `.`,
// `..` and `//` spellings that name the same inode keep opening. The target is
// realpath'd as the reader WROTE it: `path.resolve` collapses a `..` that follows
// a symlink lexically, which is what destroyed the evidence in the first place.
function oddListedEntry(listed, target) {
  const written = path.isAbsolute(target) ? target : path.resolve(target);
  const real = oddDocumentRealPath(written);
  if (real === null) return null;
  for (const group of listed.groups) {
    for (const entry of group.entries) {
      if (typeof entry.path === "string" && oddDocumentRealPath(entry.path) === real) return entry;
    }
  }
  return null;
}

// S6/S13/T15: a bare name is a target only when the listing carries it, so a name
// no group lists keeps the refusal it always had.
function oddListedName(listed, name) {
  for (const group of listed.groups) {
    for (const entry of group.entries) {
      if (entry.name === name) return entry.name;
    }
  }
  return null;
}

// S13/T15/T17 (F2): MAIN's own checkout. It is read from the SAME listing the
// grouped model reads — `git worktree list --porcelain`, the first entry Git does
// not flag `bare` — because that is the one answer that names the principal
// checkout of THIS repository. The old reading believed the basename of the common
// dir (`.git`), which a repository created with `git init --separate-git-dir` never
// has, and then fell back to `identity.root`: inside a LINKED checkout that made the
// linked root "main", so a failed listing offered that checkout's private documents
// as main's. There is no such fallback now.
//
// A listing that cannot answer still leaves one SOUND derivation (T18/F2, L11), and it
// has to be SOUND twice over: a directory is named only when it is VERIFIABLY this
// clone's main working tree — it carries its own `.git` marker, that marker resolves to
// the same common dir, and it is not the common dir itself. Git cannot arbitrate this
// on its own: with `git init --separate-git-dir storage/.git` it reports the metadata
// directory's PARENT as a worktree (`rev-parse --show-toplevel` answers that parent,
// because Git derives the worktree from the git dir), so a common dir whose basename is
// `.git` proves nothing. What separates the two claimants is which one was RE-POINTED at
// the common dir: the real checkout's marker is a link FILE naming it, and the package's
// own layout (`<repo-parent>/<repo-name>-worktrees/<odd>`) names that checkout for a
// session standing in one of its worktrees. Anything else is `null`: nothing is offered
// rather than this checkout's own listing or a metadata parent's.
async function oddPrincipalRootAsync(cwd) {
  try {
    const git = libRequire("worktree-git.js");
    const runAsync = libRunner(git);
    const listed = await runAsync("git", ["worktree", "list", "--porcelain", "-z"], cwd);
    if (listed && listed.status === 0) {
      const entries = libRequire("worktree-registry.js").parseWorktreePorcelain(String(listed.stdout || ""));
      const main = entries.find((entry) => entry && entry.bare !== true
        && typeof entry.path === "string" && entry.path.length > 0);
      if (main) return path.resolve(main.path);
    }
    const identity = await git.repoIdentityAsync(cwd, { runAsync });
    const common = identity && typeof identity.commonDir === "string" ? identity.commonDir : "";
    const checkoutRoot = identity && typeof identity.root === "string" ? identity.root : "";
    if (common.length === 0) return null;
    return oddMainCheckoutOf(checkoutRoot, common);
  } catch {
    // Not a checkout, or git cannot answer: no main root, so nothing is offered.
  }
  return null;
}

/** The `.git` marker a checkout root carries, resolved: `{ target, link }`, or null. */
function oddGitMarkerOf(root) {
  if (typeof root !== "string" || root.length === 0) return null;
  const marker = path.join(root, ".git");
  let stats = null;
  try {
    stats = fs.statSync(marker);
  } catch {
    return null;
  }
  if (stats.isDirectory()) return { target: oddRealPathOf(marker), link: false };
  if (!stats.isFile()) return null;
  let text = "";
  try {
    text = fs.readFileSync(marker, "utf8");
  } catch {
    return null;
  }
  const line = text.split("\n").map((value) => value.trim()).find((value) => value.length > 0) ?? "";
  if (!line.toLowerCase().startsWith("gitdir:")) return null;
  const name = line.slice("gitdir:".length).trim();
  if (name.length === 0) return null;
  // A link file may spell the git dir relative to the checkout that holds it.
  return { target: oddRealPathOf(path.resolve(root, name)), link: true };
}

/** Two paths mean the same directory, trailing separators aside. */
function oddSamePath(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length <= 1 || b.length <= 1) return false;
  return a.replace(/[\\/]+$/, "") === b.replace(/[\\/]+$/, "");
}

/** The real path of `target` when the system can answer, its resolved spelling otherwise. */
function oddRealPathOf(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/**
 * T18/F2: the main checkout this package's OWN layout names for a session standing in one
 * of its worktrees — a create only ever lands at `<repo-parent>/<repo-name>-worktrees/
 * <odd>` (S3), so that directory's sibling is the checkout that owns it. `null` for a
 * checkout this package did not create.
 */
function oddOwnedPrincipalOf(checkoutRoot) {
  if (typeof checkoutRoot !== "string" || checkoutRoot.length === 0) return null;
  const owned = path.dirname(checkoutRoot);
  const suffix = "-worktrees";
  const name = path.basename(owned);
  if (!name.endsWith(suffix) || name.length <= suffix.length) return null;
  const candidate = path.join(path.dirname(owned), name.slice(0, -suffix.length));
  return oddSamePath(candidate, checkoutRoot) ? null : candidate;
}

/**
 * T18/F2: the fallback main root — the verified candidate, or null. A candidate is
 * verified when it carries its own `.git` marker and that marker resolves to this same
 * common dir; a checkout RE-POINTED at it by `--separate-git-dir` (a marker link file)
 * wins over a directory that merely contains the git dir under the `.git` name.
 */
function oddMainCheckoutOf(checkoutRoot, common) {
  const wanted = oddRealPathOf(common);
  const candidates = [];
  const owned = oddOwnedPrincipalOf(checkoutRoot);
  if (owned !== null) candidates.push(owned);
  if (path.basename(common) === ".git") candidates.push(path.dirname(common));
  const verified = [];
  for (const candidate of candidates) {
    if (oddSamePath(candidate, wanted)) continue;
    const marker = oddGitMarkerOf(candidate);
    if (marker === null || !oddSamePath(marker.target, wanted)) continue;
    if (verified.some((seen) => oddSamePath(seen.root, candidate))) continue;
    verified.push({ root: path.resolve(candidate), link: marker.link === true });
  }
  const rePointed = verified.find((entry) => entry.link === true);
  if (rePointed) return rePointed.root;
  return verified.length > 0 ? verified[0].root : null;
}

// S6/S13/T15: the ONE degraded menu. Its choices ARE the listing's labels and its
// result maps back by INDEX into exactly the array offered, so it reports that
// entry's own path — never the first document whose name another checkout also
// carries, and never a list this file built for itself.
async function runOddFallback(ctx, listed) {
  const notify = ctx && ctx.ui ? ctx.ui.notify : undefined;
  const select = ctx && ctx.ui ? ctx.ui.select : undefined;
  const menu = listed && Array.isArray(listed.menu) ? listed.menu : [];
  if (menu.length === 0) {
    if (typeof notify === "function") notify("odd: no documents under odd/tasks/ in this checkout", "info");
    return;
  }
  if (typeof select !== "function") {
    if (typeof notify === "function") {
      notify(`odd: ${menu.length} document(s) under odd/tasks/ (the viewer needs an interactive session)`, "info");
    }
    return;
  }
  const labels = menu.map((entry) => entry.label);
  let picked = null;
  try {
    picked = await select("Odd documents", labels);
  } catch {
    picked = undefined;
  }
  if (picked === undefined || picked === null) return;
  const index = labels.indexOf(picked);
  if (index < 0) return;
  const entry = menu[index];
  if (!entry) return;
  if (typeof notify === "function") notify(entry.path, "info");
}

async function executeOdd(rawArgs, ctx) {
  // T4 (odd-rail-section S6): the rail click that dispatched this command is over
  // the instant the command runs, so the one-shot open guard is released HERE
  // instead of waiting for its timer. Idempotent, and a no-op when no rail click is
  // pending — `/odd` typed by hand never touches it.
  releaseOddRailOpen();
  const notify = ctx && ctx.ui ? ctx.ui.notify : undefined;
  const raw = String(rawArgs ?? "").trim();
  // S6 (T4): ONE optional target replaces the blanket refusal. A flag, a relative
  // path, a nested path, another extension and a document outside an `odd/tasks`
  // directory are all refused HERE, before any git read, with exactly the sentence
  // every unknown argument has always got. T17 (F4): the target is resolved in this
  // call's cwd before it is validated, so the three reads below still start from the
  // session's own checkout.
  const cwd = toolCwd(ctx);
  const request = oddTargetRequest(raw, cwd);
  if (request.kind === "invalid") {
    if (typeof notify === "function") notify(`Unknown option "${raw}". Use /odd.`, "error");
    return;
  }
  // S21: the checkout read is awaited, never a `spawnSync` probe, and the
  // listing that follows it is the CHEAP one — `odd/tasks` on disk with no Git
  // process at all. So the viewer appears at once even on a checkout whose
  // history walk takes seconds, and the ranked order lands in it afterwards
  // (below). Nothing on this path blocks the host event loop.
  const checkoutRoot = await oddCheckoutRootAsync(cwd);
  if (!checkoutRoot) {
    // A bare name can only be told apart from an unknown option by the scan, so a
    // checkout that cannot be read keeps the refusal it always answered with.
    if (request.kind === "name") {
      if (typeof notify === "function") notify(`Unknown option "${raw}". Use /odd.`, "error");
      return;
    }
    if (typeof notify === "function") notify(notGitRepositoryLine(cwd), "info");
    return;
  }
  // S10/S13 (T4): the panel draws the checkouts this SESSION registered — main
  // always, whole, plus one group per registered worktree carrying what that
  // worktree has that main does not. The set is the same one the files panel
  // reads, which is why both surfaces stay in sync. Nothing here reads
  // `oddModules.worktrees`: registration decides the scope, not the module
  // switch (corrected S7).
  const registeredRoots = filesSessionWorktreeRoots(ctx);
  const groups = await oddGroupsFor(checkoutRoot, registeredRoots);
  // S13 (T15): MAIN's own root. A readable model names it; a model that could not
  // be read (pending or failed) falls back to the PRINCIPAL checkout — never to
  // the session's own when that checkout is a linked worktree, whose private
  // documents would otherwise be offered as main's.
  const mainRoot = Array.isArray(groups) ? oddMainRoot(groups, null) : await oddPrincipalRootAsync(checkoutRoot);
  // S13/T15 (L11): the ONE listing both surfaces draw — the panel's groups and the
  // menu's entries, from the same entries, in the same order, under the same
  // labels. With no model the only documents there are are MAIN's own, and with
  // none of those either the listing is EMPTY: this checkout's own flat listing is
  // never a fallback, on any surface.
  const listed = Array.isArray(groups) ? oddListingFor(groups) : oddMainListing(mainRoot);
  // S13 (T6): the mount-time read above answers the FIRST frame only. Every reload
  // reads the register AT RELOAD TIME — `r`, and `a` back to the session's mode —
  // so a worktree the rail registered after this panel opened appears on the next
  // reload instead of waiting for the panel to be reopened.
  const registeredRootsNow = () => filesSessionWorktreeRoots(ctx);
  // S9/S6 (T10): the empty answer is the LOADED MODEL's, never the session
  // checkout's alone. A model that could not be read is not an empty model — the
  // panel opens on main's own documents (or on its empty copy) instead of
  // refusing the command.
  if (request.kind === "none" && Array.isArray(groups) && listed.menu.length === 0 && oddModelIsEmpty(groups)) {
    if (typeof notify === "function") notify("No odd documents under odd/tasks/ in this checkout.", "info");
    return;
  }
  // S6 (T10/T15): BOTH target shapes are answered from the LISTING. A bare name is
  // a target only when the listing carries it — main's ODDs and the registered
  // worktrees' alike — and an absolute document for the same reason: a path the
  // listing does not offer (an unregistered worktree's, a checkout outside the
  // scope) is refused instead of being handed to a view that cannot place it.
  let initialDoc = null;
  if (request.kind === "path") {
    // S6 (T13): the view matches a target by the LISTED identity, so a path with a
    // `.` component (or any other spelling that resolves to the same document)
    // must open the document the listing names, never whatever the raw string names.
    const entry = oddListedEntry(listed, request.target);
    if (entry === null) {
      if (typeof notify === "function") notify(`Unknown option "${raw}". Use /odd.`, "error");
      return;
    }
    initialDoc = entry.path;
  }
  if (request.kind === "name") {
    const known = oddListedName(listed, request.name);
    if (known === null) {
      if (typeof notify === "function") notify(`Unknown option "${raw}". Use /odd.`, "error");
      return;
    }
    initialDoc = request.name;
  }
  // The viewer names only the checkout it reads: nothing is assigned from this
  // surface (S10b), so the root exists solely to know what was listed.
  const checkoutName = path.basename(checkoutRoot);
  let helpers = null;
  try {
    helpers = await oddTuiLoader();
  } catch {
    helpers = null;
  }
  // S10/S11 (T4): the grouped model is reloaded OFF the key handler, and the live
  // view plus the reader's own scope are the only state these seams share: `a`
  // reports the new mode, the reload that follows keeps it, and `r` reloads in the
  // mode the reader is in.
  let liveView = null;
  let liveGroups = Array.isArray(groups) ? groups : null;
  // S11 (T15): ONE applied scope for this panel. It is written in exactly ONE
  // place — the success branch of `applyOddLoad` — so a request, a failed read or
  // a superseded one can never move it: it always describes the listing that is
  // really on screen, which is what the footer hint names.
  const appliedScope = { all: false };
  // S11/S13/D2 (T12): ONE generation counter orders EVERY load that can land on
  // this view — the startup ranking, each `a` toggle and each `r` reload. A load
  // takes its number when it STARTS and applies only while that number is still the
  // latest; a superseded load is dropped whole, the `r` path by answering the view's
  // SUPERSEDED sentinel and the others by simply not applying. ONE counter, never
  // one per path: a late answer of one kind must not land on top of a newer one of
  // another kind, which is exactly how the startup ranking used to replace a
  // completed `a` listing with the order it had ranked before the toggle ran.
  let oddGeneration = 0;
  const beginOddLoad = () => (oddGeneration += 1);
  const oddLoadIsLatest = (generation) => generation === oddGeneration;
  // T13/S11: ONE shape for every load and ONE place that applies it.
  //
  //   { groups, scope: { all } }  a load that carries the scope it was read in
  //   { groups, scope: null }     the startup rank: new order, no mode published
  //   null                        the load FAILED: nothing lands
  //
  // Applying drops anything but the latest generation, never applies a model on
  // `null` (the drawn rows and the applied mode stay), and hands the scope to the
  // view so its footer hint moves WITH the data instead of with the request.
  const applyOddLoad = (generation, load) => {
    if (!oddLoadIsLatest(generation)) return;
    if (!load || !Array.isArray(load.groups)) return;
    liveGroups = load.groups;
    // T17/F3: every load lands with the LISTING's labels, so a reload can never
    // draw a row the menu names differently.
    const labelled = () => oddLabelledGroups(liveGroups) ?? load.groups;
    if (load.scope === null || load.scope === undefined) {
      // The startup rank publishes NO mode: it only replaces main's order.
      if (liveView && typeof liveView.applyGroups === "function") liveView.applyGroups(labelled());
      return;
    }
    // S11 (T15): the ONE write. Nothing else in this file moves the applied
    // scope, so every read of it describes the data a load really landed.
    appliedScope.all = load.scope.all === true;
    if (liveView && typeof liveView.applyGroups === "function") {
      liveView.applyGroups(labelled(), { all: appliedScope.all });
    }
  };
// S11 (T15): the scope the READER is asking for. The view owns that request — it
  // flips it on each `a` press and returns it to the value before a press whose
  // read failed — so `r` reloads the scope the reader is really in WITHOUT a
  // second copy here that a failure, a supersede or a skip could leave stale (that
  // drift is what made a retry ask the wrong scope). A view that cannot answer
  // falls back to the applied scope: the last listing that really landed.
  const oddRequestedScope = () => {
    if (liveView && typeof liveView.requestedAll === "function") {
      try {
        const asked = liveView.requestedAll();
        if (asked === true || asked === false) return asked;
      } catch {
        // A view that cannot answer falls back to the applied scope below.
      }
    }
    return appliedScope.all;
  };
  // S10/S13 (T15): the groups the panel OPENS on are the ONE listing's groups —
  // its order and its deduplicated entries. A model whose main group carries
  // nothing keeps the model itself, because the view needs main to draw a
  // registered worktree's delta at all (the listing drops an empty group by
  // design). A load that lands later hands the view the model it read, whose main
  // group is the RANKED listing, so its order is never re-sorted here.
  const viewGroups = () => {
    if (!Array.isArray(groups)) return null;
    if (!listed.groups.some((group) => group.isMain === true)) return groups;
    return listed.groups.map((group) => ({
      checkoutName: group.checkoutName,
      checkoutRoot: group.checkoutRoot,
      isMain: group.isMain === true,
      docs: group.entries.map((entry) => ({
        name: entry.name,
        docPath: entry.path,
        mtimeMs: entry.mtimeMs,
        // T17/F3: the listing's own label, so the frame paints what the menu offers.
        label: entry.label,
      })),
    }));
  };
  // S13/T15: main's own documents for the FLAT listing the view falls back to,
  // taken from the same listing. With no main group there is nothing to draw —
  // never the session checkout's own documents.
  const flatDocs = () => {
    const main = listed.groups.find((group) => group.isMain === true);
    return main
      ? main.entries.map((entry) => ({ path: entry.path, name: entry.name, mtimeMs: entry.mtimeMs, label: entry.label }))
      : [];
  };
  // T18/L11: the model a load hands the view with main's RANKED order — main's own
  // documents read through lib/odd/odd-docs.ts's reader (commit recency, then display name),
  // exactly the order the startup rank and `r` land, merged into main's group by
  // `oddGroupsWithRankedMain`. Nothing is re-ranked here. `null` answers a generation a
  // newer load has already superseded, so a read that lost the race is never applied.
  const oddRankedMain = async (generation, groups) => {
    const ranked = await oddDocsFor(oddMainRoot(groups, mainRoot));
    if (!oddLoadIsLatest(generation)) return null;
    if (!ranked || ranked.ok !== true || !Array.isArray(ranked.docs)) return groups;
    return oddGroupsWithRankedMain(groups, ranked.docs);
  };
  if (helpers && ctx && ctx.ui && typeof ctx.ui.custom === "function") {
    try {
      await ctx.ui.custom(
        (hostTui, theme, _keybindings, done) => {
          // Started INSIDE the factory so the history walk overlaps the overlay
          // instead of preceding it, and never runs at all when the host falls
          // back to the plain menu. S10/S12 (T15): it ranks MAIN's documents from
          // main's OWN root — never the session's checkout, which inside a
          // worktree would pour that worktree's documents into main's group.
          const rankGeneration = beginOddLoad();
          const settled = oddDocsOrdered(oddMainRoot(liveGroups, mainRoot));
          const view = libRequire("odd-view.js").createOddView({
            docs: flatDocs(),
            // S10/S13 (T15): the panel draws the ONE listing — the same value the
            // degraded menu offers — so labels, order and identity are decided in
            // exactly one place. A model that could not be read leaves main's own
            // flat listing, or the empty copy.
            groups: viewGroups(),
            // S6 (T4): the target the command was given. The view resolves it
            // against the model above and, for one it cannot place, opens on its
            // own first document instead of failing.
            initialDoc,
            checkoutName,
            // S1: the viewer reads documents. It is handed NO association prop
            // and NO write callback — a worktree carries no ODD document, so
            // there is nothing to mark as assigned and nothing to save (the view
            // itself has not read these props since S10b).
            // `o` opens the focused document outside Pi through
            // $VISUAL/$EDITOR (key-consistency K3): the shared opener
            // reports honestly, so the view shows the miss or the failure
            // instead of failing silently. S17: the open suspends the TUI for
            // the editor's whole lifetime instead of sharing the terminal with
            // it.
            openExternal: (target) => openExternalSuspended(hostTui, target, libRequire("open-external.js")),
            loadDoc: (doc) => libRequire("odd-docs.js").readOddDoc(doc),
            // S11 (T4): `a` flips the mode in the view and reports the new value
            // once; the reload happens here, awaited off the key handler, and
            // lands back through `applyGroups`. `true` means EVERY worktree Git
            // lists — `all: true`, no ownership filter (S11) — and `false` the
            // session's registered set, read at THIS moment (S13).
            // A reload that fails keeps the groups already on screen and never
            // throws into the host.
            onToggleAll: (all) => {
              // S11 (T15): the scope is the one the VIEW asked for; the applied
              // scope is only written when this load lands (inside applyOddLoad).
              const scope = all === true;
              const generation = beginOddLoad();
              return Promise.resolve(oddGroupsFor(
                checkoutRoot,
                scope ? undefined : registeredRootsNow(),
                scope,
              )).then(async (next) => {
                if (!oddLoadIsLatest(generation)) return undefined;
                if (!Array.isArray(next)) return false;
                // T13/S11: the load's own scope travels with it, so the hint can
                // only ever describe the data that was actually applied. T18/L11:
                // a load that RETURNS to the session's scope carries main's RANKED
                // order — the one the first frame and `r` already have — instead of
                // the cheap scan's mtime order, so `a` twice cannot reorder a listing
                // whose rows did not change. `a` into the all-worktrees mode keeps the
                // scan, whose own walk ranks nothing.
                const groups = scope ? next : await oddRankedMain(generation, next);
                if (groups === null || !oddLoadIsLatest(generation)) return undefined;
                applyOddLoad(generation, { groups, scope: { all: scope } });
                return true;
              }, () => {
                if (!oddLoadIsLatest(generation)) return undefined;
                return false;
              });
            },
            // S21: the reload is the awaited reader too, so `r` never freezes
            // the frame on a slow history walk. S10/S11 (T4): the GROUPS are the
            // model actually drawn, so they are reloaded through the same seam
            // in the reader's own mode — otherwise a reload would refresh a
            // listing nobody sees and leave the drawn one stale.
            reloadDocs: async () => {
              const generation = beginOddLoad();
              // S11/S13 (T15): the model is reloaded in the reader's own scope —
              // `all: true` in the all-worktrees mode, the session's registered
              // set (read NOW) otherwise — read from the ONE request the view
              // owns, so a failed toggle can never leave this asking elsewhere.
              const scopeAll = oddRequestedScope();
              const next = await oddGroupsFor(
                checkoutRoot,
                scopeAll ? undefined : registeredRootsNow(),
                scopeAll,
              );
              // D2 (T6): a reload the generation has already superseded answers
              // with the documented sentinel, so it is INERT — the view ignores it
              // and nothing of it lands: not the listing, not the preview scroll,
              // not the footer's reload state.
              if (!oddLoadIsLatest(generation)) return oddReloadSuperseded();
              // T13/S11: a Git read that failed is NOT a model. Answering `null`
              // is the view's failure branch, which keeps the drawn rows and the
              // applied mode exactly as they were.
              if (!Array.isArray(next)) return null;
              // S10/S12 (T15): the ranked listing ranks MAIN's documents, so it is
              // read from main's own root — never from the session's checkout.
              const flat = await oddDocsFor(oddMainRoot(next, mainRoot));
              if (!oddLoadIsLatest(generation)) return oddReloadSuperseded();
              if (flat && flat.ok === true) {
                applyOddLoad(generation, {
                  groups: oddGroupsWithRankedMain(next, flat.docs),
                  scope: { all: scopeAll },
                });
              }
              return flat;
            },
            helpers,
            theme,
            rowsAvailable: () => oddTerminalRows(hostTui),
            requestRender: () => {
              try {
                if (hostTui && typeof hostTui.requestRender === "function") hostTui.requestRender();
              } catch {
                // A repaint failure never breaks navigation.
              }
            },
            done,
          });
          liveView = view;
          // The ranked order replaces the cheap one in the LIVE view: the
          // focused document survives by identity, so the reader never loses
          // the pane they are already reading. A walk that could not answer
          // leaves the cheap first frame standing — it is the documented mtime
          // fallback, never an empty viewer. S10/S21 (T4): a grouped panel draws
          // the MODEL, and this listing ranks one checkout's own documents, so
          // with groups the order lands on main's group.
          settled.then((next) => {
            // T12: the startup ranking took its number when it STARTED, so a
            // listing a newer `a` or `r` has already applied supersedes it and
            // this answer is dropped whole — it would otherwise put main's OLD
            // order back on screen and take a document added since with it.
            if (!oddLoadIsLatest(rankGeneration)) return;
            if (!next || next.ok !== true || !Array.isArray(next.docs)) return;
            if (Array.isArray(liveGroups)) {
              // T13/S11: the rank publishes NO mode (`scope: null`); it only
              // replaces main's order through the same one apply.
              applyOddLoad(rankGeneration, {
                groups: oddGroupsWithRankedMain(liveGroups, next.docs),
                scope: null,
              });
              return;
            }
            if (typeof view.applyDocs === "function") view.applyDocs(next.docs);
          }).catch(() => {
            // The cheap first frame already stands.
          });
          return view;
        },
        // Full screen like the reference Changes view: the point of this
        // surface is reading a long document.
        { overlay: true, overlayOptions: { anchor: "center", width: "100%", maxHeight: "100%", margin: 0 } },
      );
    } catch {
      // A host that rejects the overlay degrades to the menu below — the SAME
      // listing the panel would have drawn, in main's ranked order (T16).
      await runOddFallback(ctx, await oddMenuListing(groups, mainRoot, listed));
    }
    return;
  }
  await runOddFallback(ctx, await oddMenuListing(groups, mainRoot, listed));
}

// `/odd` (odd-viewer S1-S8): a two-pane viewer of this checkout's odd/
// documents — the list on the left, the styled markdown on the right.
function registerOddCommand(pi) {
  if (typeof pi?.registerCommand !== "function") return;
  pi.registerCommand("odd", {
    description: "Read this checkout's odd documents: list on the left, styled markdown on the right; one optional target — an ODD name, or the absolute odd/tasks/*.md document of main or of a worktree this session registered",
    handler: async (args, ctx) => {
      await executeOdd(args, ctx);
    },
  });
}

// ---------------------------------------------------------------------------
// What this file reads of the picker — the registered worktree roots the ODD rail and `/odd` draw, Pi's
// highlighter seam the `Card file` design and the file card paint through, and the tasks board's
// helpers, rows, repaint and close — comes from `lib/extension-support/files-seams.ts`. The picker is a
// separate module instance, so a module variable here would not be the one it sets: the seams live on
// one process slot, and both sides read that ONE object.
// ---------------------------------------------------------------------------

// The worktrees this session registered. The reader is the files seam's (the `/files` entry scopes
// itself by the same one), and the custom entry type `worktree_register` writes is read from THIS
// load's lib seam: a second lib read inside the seam would drop the module instances this load already
// holds, so each side supplies the constant from its own.
function filesSessionWorktreeRoots(ctx) {
  return sessionWorktreeRootsOf(ctx, libRequire("worktree-warp-sessions.js").SESSION_WORKTREE_CUSTOM_TYPE);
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

let issuesTuiLoader = () => import("@earendil-works/pi-tui");

function setIssuesTuiLoader(loader) {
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
let issuesGateOpen = null;
// S5 (T8): the probe `session_start` dispatched, and the generation it ran in.
// Nothing in `session_start` awaits it; a surface that needs the verdict (`/issues`)
// awaits this same promise instead of starting a second probe. The generation moves
// on at every session start and shutdown, so a verdict the previous checkout is
// still holding lands nowhere instead of gating the session that replaced it.
let issuesGateProbe = null;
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
let issuesSidebarHandle = null;
let issuesSidebarDisposer = null;
let issuesSidebarApi = null;
let issuesSidebarSubscribed = false;
// S9 (issues-sidebar T14): the process-local cache of the three scoped issue
// views. It is pure (`lib/issues/related-issues-cache.ts`), keyed by the PROVEN repository
// identity, and it is the layer that decides what a read means. Its DISK half is
// `lib/issues/issues-cache-store.ts` (S4/T3 of issues-startup-performance), reached from
// the async loader alone; a session boundary no longer clears these entries.
let issuesSidebarCache = null;
// S4 (T3): the disk half, built lazily like the cache. Missing or broken, the
// read is exactly the in-process one it always was.
let issuesCacheStore = null;
// S21 (T17): identities a panel write invalidated because it changed the
// VIEWER's own assignment. Dropping the entry is what makes `plan` answer the
// FULL read, but the disk half would hydrate that same stale entry back before
// `plan` sees the drop (an entry past the window is the only one the store
// refuses), so the identity is marked here until a full read lands: the next
// read of it skips hydration. It is keyed by repository identity like the cache
// itself, survives a session boundary for the same reason the disk half does,
// and costs nothing once the read replaces the document.
const issuesSidebarFullReadIdentities = new Set();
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
let issuesPanelOpenToken = null;
let issuesPanelOpenTimer = null;
// S2 (issues-sidebar-click T1, second half): the rail row carries the identity the
// section proved when it READ that row, and the click leaves it here as a ONE-SHOT
// hint for the numbered open it dispatches — so that open pins exactly that identity
// with no probe at all. It lives beside the token and is cleared with it, so a hint
// can never outlive the open (`releaseIssuesPanelOpen`).
let issuesPanelOpenHint = null;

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
function releaseIssuesPanelOpen(token) {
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
function takeIssuesPanelOpenHint(number) {
  const hint = issuesPanelOpenHint;
  if (hint === null) return null;
  if (!Number.isInteger(number) || hint.number !== number) return null;
  if (hint.generation !== issuesSidebarCacheGeneration) return null;
  issuesPanelOpenHint = null;
  return hint.identity;
}

function armIssuesPanelOpenGuard(token) {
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

function issuesPageQuery(spec, rawQuery) {
  const extra = typeof rawQuery === "string" ? rawQuery.trim() : "";
  return extra === "" ? spec.query : `${spec.query} ${extra}`;
}

function issuesListArgs(query, state) {
  return {
    query,
    state: state === "closed" ? "closed" : "open",
    page: 1,
    pageSize: ISSUES_FETCH_PAGE_SIZE,
  };
}

function issuesScopeLabel(name) {
  return typeof name === "string" && name.length > 0 ? name : "gh's default repository";
}

function issuesScopeDriftLine(currentName, pinnedName, command = "/issues") {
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
function githubItemOpenInBrowser(hostTui, cwd, kind, number, pinnedIdentity) {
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
    return Promise.resolve({ ok: false, error: (err && err.message) || `cannot open ${label} #${number} in the browser` });
  }
}

function issuesOpenInBrowser(hostTui, cwd, number, pinnedIdentity) {
  return githubItemOpenInBrowser(hostTui, cwd, "issue", number, pinnedIdentity);
}

function prsOpenInBrowser(hostTui, cwd, number, pinnedIdentity) {
  return githubItemOpenInBrowser(hostTui, cwd, "pr", number, pinnedIdentity);
}

function issuesWrapFailure(promise, what) {
  return Promise.resolve(promise).then((res) => {
    if (res && typeof res === "object") return res;
    return { ok: false, error: `${what}: unexpected result` };
  }).catch((err) => ({ ok: false, error: (err && err.message) || `${what}: failed` }));
}

// The no-UI fallback: the three bucket reads happen together, in order, for
// one state. Partial failure keeps the successful pages and reports the first
// error; when every bucket fails the result is `{ok:false}` so the caller
// never reports fake rows.
async function issuesFetchPages(gh, cwd, state, scope) {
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
      return { ok: false, error: (err && err.message) || "gh issue list failed", page: empty };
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
async function issuesBrowserRepoIdentity(gh, checkoutRoot, fresh) {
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
async function executeIssues(rawArgs, ctx, checkoutRoot, pi) {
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
async function openIssuesPanel(rawArgs, ctx, releaseOpen, resolvedCheckoutRoot, pi) {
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
    if (typeof notify === "function") notify(`issues: cannot load the gh client: ${(err && err.message) || err}`, "error");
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
  const effectiveRepo = async (fresh) => issuesBrowserRepoIdentity(gh, checkoutRoot, fresh);
  // S2 (issues-sidebar-click T1): a numbered open — the form the rail dispatches —
  // pins the identity the checkout already proved for the rail's read, so its
  // first frame no longer waits on a fresh `git`/`gh` proof. A typed `/issues`
  // keeps that fresh proof, and a cached pin that cannot be read falls back to it
  // ONCE. Nothing that mutates rides this: `scopeDrift` still re-proves the
  // checkout with a fresh read before every action.
  const pinIdentity = (fresh) => effectiveRepo(fresh)
    .catch(() => ({ ok: false, error: "cannot resolve this checkout's own repository" }));
  let pinnedRepo;
  let pinnedPromise = null;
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
  const pinnedReadArgs = async () => {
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
  const loadIssuePage = (request = {}) => {
    const spec = ISSUES_INTERACTIVE_BUCKETS.find((bucket) => bucket.id === request.bucketId);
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
        const total = pages.reduce((sum, page) => sum + (Array.isArray(page.issues) ? page.issues.length : 0), 0);
        notify(`issues: ${total} issue(s) across ${pages.length} pages (the viewer needs an interactive session)`, "info");
      }
    }
    return;
  }
  // The overlay factory's own host object is what the browser opener suspends.
  // Set just before the factory runs so no action can reach a stale host.
  let hostTuiRef = null;
  // S6 (prs): the panel's own close, captured from the host's factory, so a
  // cross-panel click can end this panel before opening the other one.
  let closePanel = () => {};
  let panelClosed = false;
  const actions = {
    // Created names go through `gh label create` first, then the whole delta
    // through `gh issue edit`. A failure at either step returns honestly and
    // the view keeps the editor open with local state unchanged.
    editLabels: (number, add, remove, created) => issuesWrapFailure((async () => {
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
    postComment: (number, text) => issuesWrapFailure((async () => {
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
    editAssignees: (number, { add, remove }) => issuesWrapFailure((async () => {
      const gate = await scopeDrift();
      if (gate.ok !== true) return gate;
      const result = await gh.editAssignees(number, { add, remove }, { cwd: checkoutRoot, scope: gate.scope });
      if (result && result.ok === true && result.self === true) {
        invalidateIssuesSidebarAssignment(gate.scope);
      }
      return result;
    })(), "cannot edit assignees"),
    setState: (number, state) => issuesWrapFailure((async () => {
      const gate = await scopeDrift();
      if (gate.ok !== true) return gate;
      return await gh.setIssueState(number, state, { cwd: checkoutRoot, scope: gate.scope });
    })(), "cannot change the issue state"),
    openBrowser: (number) => {
      if (pinnedRepo === undefined) return { ok: false, error: "the issue list has not loaded a repository yet" };
      if (pinnedRepo.ok !== true) {
        return { ok: false, error: pinnedRepo.error || "cannot resolve this checkout's own repository" };
      }
      return issuesOpenInBrowser(hostTuiRef, checkoutRoot, number, pinnedRepo.identity);
    },
    // S7 (prs): `enter` inserts `ISSUE #N` into the chat input and the view
    // closes itself; the text is never sent.
    insert: (text) => panelInsert(ctx, "issues", text),
    // S6 (prs): a click on one linked pull request opens `/prs N` in its place.
    openLinked: (link) => openLinkedPanel(pi, link, () => closePanel()),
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
          pages: ISSUES_INTERACTIVE_BUCKETS.map((spec) => {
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
          loadIssue: async (number) => {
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
let prsPanelOpenToken = null;
let prsPanelOpenTimer = null;
// S5 (T4): the bucket the rail's click named, for the ONE numbered open it
// dispatches. Cleared with the token it belongs to.
let prsPanelOpenHint = null;

// The pull-request client is built ONCE per extension load and keeps the issue
// client INJECTED: `lib/issues/gh-prs.ts` refuses to require it (package-surface pins
// that), and the injected instance is the one whose runner seam and scope cache
// every read here shares with `/issues`.
let prsBoundClient = null;
let prsBoundIssues = null;

// S4 (T4): the rail's stored pull-request read, built lazily like the issues
// cache store so a host that never draws the rail never touches the file. A
// mutation the panel makes marks its identity here, so the stored entry is never
// offered back as if nothing had changed.
let prsRailDiskStore = null;
const prsRailStaleIdentities = new Set();
// S4 (D9): ONE disk read serves BOTH halves of a flight — the section's cold
// start hydration (which paints the stored count while `gh` answers) and the
// loader's own fallback for a failed live read. The entry is remembered for the
// identity it was read for, so a second read of the same identity costs no file.
let prsRailStoredIdentity = null;
let prsRailStoredEntry = null;

function clearPrsRailStoredEntry(identity) {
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
async function loadStoredRailPullRequests(identity) {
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
function prsRailCachedPages(identity) {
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
function storedRailCounts(stored) {
  if (!stored || typeof stored !== "object") return null;
  const counts = stored.counts;
  if (!counts || typeof counts !== "object" || Array.isArray(counts)) return null;
  return {
    mine: counts.mine === undefined ? null : counts.mine,
    review: counts.review === undefined ? null : counts.review,
  };
}

function prsClient() {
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

function prsRailStore() {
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
function releasePrsPanelOpen(token) {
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
function takePrsPanelOpenBucketHint(number) {
  const hint = prsPanelOpenHint;
  if (hint === null) return null;
  if (!Number.isInteger(number) || hint.number !== number) return null;
  if (hint.generation !== issuesSidebarCacheGeneration) return null;
  prsPanelOpenHint = null;
  return hint.bucket;
}

function prsBucketHint(bucket) {
  return bucket === "mine" || bucket === "review" || bucket === "involved" || bucket === "all"
    ? bucket
    : null;
}

function armPrsPanelOpenGuard(token) {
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
function prsGateMessage(error) {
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
function panelInsert(ctx, label, text) {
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
function openLinkedPanel(pi, link, closePanel) {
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
function invalidatePrsRail(identity) {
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
async function loadIssuesRailPullRequests() {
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
async function hydrateIssuesRailPullRequests(identity) {
  if (typeof identity !== "string" || identity.length === 0) return null;
  if (issuesGhCliMissing()) return null;
  if (sessionContext() === null) return null;
  if (prsRailStaleIdentities.has(identity)) return null;
  const stored = await loadStoredRailPullRequests(identity);
  if (!stored) return null;
  return { mine: stored.mine, review: stored.review, counts: storedRailCounts(stored), syncedAt: stored.syncedAt };
}

function registerPrsCommand(pi) {
  if (typeof pi?.registerCommand !== "function") return;
  // S13 (T11) parity: without the `gh` CLI this command could do nothing, so it
  // is never registered — the same registration-time decision `/issues` makes.
  if (ISSUES_GH_CLI_ABSENT) return;
  const handler = async (args, ctx) => {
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
async function executePrs(rawArgs, ctx, checkoutRoot, pi) {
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
async function prsFetchPages(prs, cwd, scope) {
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
      return { ok: false, error: (err && err.message) || "gh pr list failed", rows: [] };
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

async function openPrsPanel(rawArgs, ctx, releaseOpen, resolvedCheckoutRoot, pi) {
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
    if (typeof notify === "function") notify(`prs: cannot load the gh client: ${(err && err.message) || err}`, "error");
    return;
  }
  // S5 (T4): a rail click leaves the bucket its row belonged to as a one-shot
  // hint, so the panel opens on the list that actually holds the pull request.
  // A typed `/prs N` has no hint and the view's own fallback decides.
  const hintedBucket = initialPullRequest === null ? null : takePrsPanelOpenBucketHint(initialPullRequest);
  const effectiveRepo = async (fresh) => issuesBrowserRepoIdentity(issues, checkoutRoot, fresh);
  const pinIdentity = (fresh) => effectiveRepo(fresh)
    .catch(() => ({ ok: false, error: "cannot resolve this checkout's own repository" }));
  let pinnedRepo;
  let pinnedPromise = null;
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
  const pinnedReadArgs = async () => {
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
  const loadPullRequestPage = (request = {}) => {
    const spec = PRS_INTERACTIVE_BUCKETS.find((bucket) => bucket.id === request.bucketId);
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
  const loadIssueCandidates = (request = {}) => {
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
      const rows = source.map((row) => ({ number: row.number, title: row.title, state: row.state }));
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
  let hostTuiRef = null;
  // S6: the panel's own close, captured from the host's factory, so a cross-panel
  // click can end it before opening the other one.
  let closePanel = () => {};
  let panelClosed = false;
  // S4: every successful write invalidates the rail's count for THIS repository.
  const afterRailMutation = (result) => {
    if (result && result.ok === true) {
      invalidatePrsRail(pinnedRepo && pinnedRepo.ok === true ? pinnedRepo.identity : null);
    }
    return result;
  };
  const mutate = (what, run) => issuesWrapFailure((async () => {
    const gate = await scopeDrift();
    if (gate.ok !== true) return gate;
    return afterRailMutation(await run({ cwd: checkoutRoot, scope: gate.scope }));
  })(), what);
  const actions = {
    // Created names go through `gh label create` first, then the whole delta
    // through `gh pr edit`; a failure at either step returns honestly and the
    // view keeps the editor open with local state unchanged.
    editLabels: (number, add, remove, created) => mutate("cannot edit labels", async (args) => {
      for (const name of Array.isArray(created) ? created : []) {
        if (typeof name !== "string" || name === "") continue;
        const made = await prs.createLabel({ name }, args);
        if (!made || made.ok !== true) return { ok: false, error: (made && made.error) || `cannot create label ${name}` };
      }
      return await prs.editLabels(number, { add, remove }, args);
    }),
    commentPullRequest: (number, text) => mutate("cannot comment", (args) => prs.commentPullRequest(number, text, args)),
    editAssignees: (number, changes) => mutate("cannot edit assignees", (args) => prs.editAssignees(number, changes, args)),
    closePullRequest: (number) => mutate("cannot close the pull request", (args) => prs.closePullRequest(number, args)),
    mergePullRequest: (number, entry) => mutate("cannot merge the pull request", (args) => prs.mergePullRequest(number, entry, args)),
    editLinkedIssues: (number, changes) => mutate("cannot edit the linked issues", (args) => prs.editLinkedIssues(number, changes, args)),
    // S7: `enter` inserts `PR #N` into the chat input and the view closes itself.
    insert: (text) => panelInsert(ctx, "prs", text),
    // S6: a click on one linked issue opens `/issues N` in its place.
    openLinked: (link) => openLinkedPanel(pi, link, () => closePanel()),
    openBrowser: (number) => {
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
          loadPullRequest: async (number) => {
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
function dispatchPrsPanel(pi, number, bucket) {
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
function issuesGateMessage(error) {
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
async function probeIssuesGateStatus(ctx) {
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
    return { ok: false, error: (err && err.message) || String(err) };
  }
}

// Apply a resolved verdict to the session that asked for it: the open state, and the
// ONE startup notice a failing gate hands the human. Split from the probe so the
// caller can drop a verdict whose session was superseded before it landed, and so a
// command that dispatches on its own (`/reload` fires no `session_start`) keeps its
// own, fuller refusal as the only thing it says.
function applyIssuesGateStatus(gate, ctx, notifyStartup = true) {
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
function dispatchIssuesGate(ctx, notifyStartup = true) {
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
function sessionIssuesGate(ctx) {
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
async function probeIssuesGate(ctx) {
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
let issuesCommandHandler = null;

function registerIssuesCommand(pi) {
  if (typeof pi?.registerCommand !== "function") return;
  // S13 (T11, corrected): without the `gh` CLI there is nothing this command could
  // do, so it is never registered — "/issues nunca se carga". The answer is the one
  // recorded at registration, with no child process, and every other command and
  // tool this package contributes is registered above and below regardless.
  if (ISSUES_GH_CLI_ABSENT) return;
  const handler = async (args, ctx) => {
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

function issuesSidebarError(err, fallback) {
  if (err && typeof err.message === "string" && err.message.length > 0) return err.message;
  if (typeof err === "string" && err.length > 0) return err;
  return fallback;
}

// S9 (issues-sidebar T14): ONE cache per extension instance, built lazily so a
// host that never draws the rail never pays for it. A missing cache module is
// not fatal: the read then merges the response's own mine and assigned buckets
// instead of storing them.
function issuesSidebarRelatedCache() {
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
function issuesSidebarCacheStore() {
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
function issuesSidebarHydratedRead(entry) {
  const buckets = {};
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
async function hydrateIssuesSidebarCache(cache, identity, cacheGeneration) {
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
function issuesSidebarCacheSnapshot(cache, identity, read, plan, sequence) {
  let entry = null;
  try {
    entry = cache.get(identity);
  } catch {
    return null;
  }
  if (!entry || !entry.buckets) return null;
  const readBuckets = read && read.buckets && typeof read.buckets === "object" ? read.buckets : {};
  const counts = {};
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
let issuesCacheWriteInFlight = null;
let issuesCacheWritePending = null;

function drainIssuesSidebarCacheWrites() {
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

function queueIssuesSidebarCacheWrite(cache, identity, read, plan, sequence) {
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
function clearIssuesSidebarCache() {
  // The bump comes FIRST, so a read still holding the previous generation can
  // never write an entry this boundary has already moved past.
  issuesSidebarCacheGeneration += 1;
}

// S5 (T8): the client's cached gate answers (`gh-issues.js`) belong to the session
// that paid for them; a session that ends clears them so the next one starts from
// its own probe. Best effort: a missing seam or a failed clear never breaks the end
// of a session.
function clearIssuesGateCache() {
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
function issuesSidebarCachedPages(identity) {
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
function mergeRailIssues(buckets) {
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
function issuesSidebarInitialBucket(pinned, number) {
  if (issuesSidebarCache === null) return "assigned";
  if (!pinned || pinned.ok !== true || typeof pinned.identity !== "string") return "assigned";
  let entry = null;
  try {
    entry = issuesSidebarCache.get(pinned.identity);
  } catch {
    entry = null;
  }
  const has = (key) => {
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
async function loadIssuesSidebar() {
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
  const readTruncated = (key) => {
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
function announceIssuesPanelRefusal(pi, message) {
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
function issuesPanelOpenHintIdentity(identity) {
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

function dispatchIssuesPanel(pi, number, identity, _bucket, generation) {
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
function issuesRefusalLine(text, width) {
  const room = Number.isSafeInteger(width) && width > 0 ? width : 0;
  if (room === 0) return "";
  const chars = [...String(text ?? "")];
  if (chars.length <= room) return chars.join("");
  return `${chars.slice(0, room - 1).join("").replace(/\s+$/, "")}…`;
}

function issuesRefusalWidget(line) {
  const text = String(line ?? "");
  return (tui, theme) => ({
    render(width) {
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

function registerIssuesRefusalEntryRenderer(pi) {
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
function teardownIssuesSidebar() {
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
function mountIssuesSidebar(pi, api) {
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
      hydratePullRequests: (identity) => hydrateIssuesRailPullRequests(identity),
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
      open: (number, identity, bucket, generation) => {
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
  const read = (name) => {
    const seam = diffDesignSeam().current;
    const member = seam && typeof seam === "object" ? seam[name] : undefined;
    return typeof member === "function" ? member : undefined;
  };
  return {
    highlight: (code, language) => {
      const highlight = read("highlight");
      if (highlight === undefined) return undefined;
      try {
        return highlight(code, language);
      } catch {
        return undefined;
      }
    },
    languageForPath: (path) => {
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

// S2 (issues-sidebar): the section reaches the rail ONLY through the shell API's
// published object. A host without it is subscribed to the ready announcement
// ONCE and nothing else happens: no notify, no throw, no other surface touched.
// The pages and the designs this package contributes answer the same two paths from
// `extensions/cards.ts`, which owns its own subscription for them.
function registerIssuesSidebar(pi) {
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

// ---------------------------------------------------------------------------
// The ODD rail (odd-rail-section T4: S1, S2, S5, S6, S9, S12, S13). A SECOND
// section beside the issues one, answered by the same shell API object and by the
// package's own `lib/odd/odd-rail-section.ts` factory. It is the sibling of
// `registerIssuesSidebar` above, not a part of it: same gate, same subscription,
// same teardown, different read.
//
// The corrected S7 is the reason nothing below reads `oddModules.worktrees`: the
// rail is driven by the worktrees REGISTERED in this session (the `worktree_register`
// entries `filesSessionWorktreeRoots` reads, the same reader the files panel uses),
// so it works with Worktrees+ off. The ONE gate is the shell API having published a
// compatible object — without it there is no rail to register.
//
// S9/S13: the rows are the grouped model's, scoped to the registered set, one row per
// ODD name (S12), with the session's `write`/`edit` record only ORDERING them.
// `lines()` never runs git: the section reads ONE in-process snapshot and schedules
// its own read, so a frame is never spent on a checkout listing.
//
// S6: the click DISPATCHES `/odd <document>`, it does not mount a panel — the command
// is the one way in, exactly like the issues rail's. One open at a time, guarded
// synchronously before `sendUserMessage` and released by the command it started or by
// the bounded timer below (`sendUserMessage` returns `void` by contract, so a command
// the host never runs must not leave the rail dead).
const ODD_RAIL_OPEN_GUARD_MS = 10000;
const ODD_RAIL_DISPATCH_FAILED = "the /odd command could not be dispatched";

// The live binding, torn down and remade exactly like the issues one: `oddRailHandle`
// owns the section's floor timer, `oddRailDisposer` is the shell API's own unregister
// for it, and `oddRailApi` is the published object the section was registered on.
let oddRailHandle = null;
let oddRailDisposer = null;
let oddRailApi = null;
let oddRailSubscribed = false;
// The one-shot open guard: a token taken synchronously by a click, and the bounded
// timer that releases it if the command never runs.
let oddRailOpenToken = null;
let oddRailOpenTimer = null;

function clearOddRailOpenTimer() {
  if (oddRailOpenTimer === null) return;
  const timer = oddRailOpenTimer;
  oddRailOpenTimer = null;
  try {
    clearTimeout(timer);
  } catch {
    // A host timer that cannot be cancelled still fires into a released guard.
  }
}

// Idempotent, and scoped to one token when one is named, so a release can never
// clear a NEWER open's guard.
function releaseOddRailOpen(token) {
  if (token !== undefined && oddRailOpenToken !== token) return;
  clearOddRailOpenTimer();
  oddRailOpenToken = null;
}

function armOddRailOpenGuard(token) {
  clearOddRailOpenTimer();
  let timer = null;
  try {
    timer = setTimeout(() => {
      releaseOddRailOpen(token);
    }, ODD_RAIL_OPEN_GUARD_MS);
  } catch {
    timer = null;
  }
  // Unref'd: the guard is a safety net for the rail, never a reason for the process
  // to stay alive.
  if (timer && typeof timer.unref === "function") {
    try {
      timer.unref();
    } catch {
      // A host timer without a working unref still bounds the wait.
    }
  }
  oddRailOpenTimer = timer;
}

// The documented path travels in the message and nowhere else: it is not logged,
// not announced and not kept once the open is released.
function dispatchOddRailOpen(pi, target) {
  // A click while a rail open is in flight has no effect at all, exactly like the
  // issues rail's: no second command, no notice, no paint.
  if (oddRailOpenToken !== null) return { ok: true };
  const docPath = target && typeof target.docPath === "string" ? target.docPath : "";
  if (docPath.length === 0) return { ok: false, error: ODD_RAIL_DISPATCH_FAILED };
  const token = {};
  oddRailOpenToken = token;
  armOddRailOpenGuard(token);
  if (!pi || typeof pi.sendUserMessage !== "function") {
    // The host cannot dispatch, so nothing will run to release the guard.
    releaseOddRailOpen(token);
    return { ok: false, error: ODD_RAIL_DISPATCH_FAILED };
  }
  try {
    pi.sendUserMessage(`/odd ${docPath}`, { expandPromptTemplates: true });
  } catch (err) {
    // A dispatch that threw reaches no command either.
    releaseOddRailOpen(token);
    return { ok: false, error: `${ODD_RAIL_DISPATCH_FAILED}: ${issuesSidebarError(err, "unknown error")}` };
  }
  return { ok: true };
}

// The section's read: the session's own checkout, the checkouts it REGISTERED, the
// grouped model over those, and the session's touch record (S9) — the one argument
// that never decides existence, only order. A read with no session, no checkout or
// no model answers an empty list rather than an error row: there is simply nothing
// to draw.
async function loadOddRailRows() {
  const ctx = sessionContext();
  if (ctx === null) return [];
  const repoRoot = await oddCheckoutRootAsync(toolCwd(ctx));
  if (!repoRoot) return [];
  const groups = await oddGroupsFor(repoRoot, filesSessionWorktreeRoots(ctx));
  // S13 (T13): a listing Git could not read is no model at all. REJECT instead of
  // drawing an unregistered checkout's private documents under main: the
  // section's failure branch keeps its previous rows and marks them stale.
  if (!Array.isArray(groups)) throw new Error("cannot read the ODDs");
  const model = libRequire("odd-rail-model.js");
  const session = oddSessionRecord();
  return model.railRows({
    groups,
    touched: session === null ? [] : session.touched(),
    // S2 (odd-rail-session-scope): the rail draws ONLY the ODDs this session is
    // associated with — never everything on disk. A new session's association is
    // empty, so it draws the section's own `no ODD associated` line.
    associated: oddAssociated,
  });
}

// T10 (S13): ONE refresh of the live section for the triggers that ask for a read
// without drawing a frame — this session's `write`/`edit` on an ODD (T8/S9) and the
// host's own worktree registration, below. No live section is nothing to do, and a
// section that throws never breaks the trigger.
function refreshOddRailNow() {
  const live = oddRailHandle;
  if (live === null || typeof live.refresh !== "function") return;
  try {
    const pending = live.refresh();
    if (pending && typeof pending.catch === "function") pending.catch(() => {});
  } catch {
    // The rail is optional: a failed refresh never breaks the record.
  }
}

// T10 (S13): `gentle-pi:session-worktree-changed` — the host event gentle-shell
// emits after each successful worktree registration. This is an OBSERVED,
// UNDOCUMENTED seam of that host, not a contract: it is listened to best effort,
// nothing else depends on it, and the section's TTL stays the floor if it never
// arrives. ONE subscription for the section's whole life; a host without
// `pi.events`, a seam that throws and an event with no live section are all the
// same silence.
const ODD_RAIL_WORKTREES_EVENT = "gentle-pi:session-worktree-changed";
let oddRailWorktreesSubscribed = false;

function subscribeOddRailWorktreesChanged(pi) {
  if (oddRailWorktreesSubscribed) return;
  try {
    const events = pi && pi.events ? pi.events : null;
    if (!events || typeof events.on !== "function") return;
    events.on(ODD_RAIL_WORKTREES_EVENT, () => {
      try {
        refreshOddRailNow();
      } catch {
        // A host event never breaks the rail.
      }
    });
    oddRailWorktreesSubscribed = true;
  } catch {
    // A host whose event seam throws keeps the TTL as its only refresh.
  }
}

// T18's teardown, for this section: the shell API's unregister first, then the
// section's own `dispose()`, each guarded on its own so a teardown that throws still
// leaves the caller free to register the replacement. The slots are cleared BEFORE
// either call, so a re-entrant teardown cannot run twice and nothing keeps pointing
// at a section this module no longer owns. The touch callback is unset here as well,
// so a write after the session ended asks nobody for a refresh.
function teardownOddRail() {
  const disposer = oddRailDisposer;
  const handle = oddRailHandle;
  oddRailDisposer = null;
  oddRailHandle = null;
  releaseOddRailOpen();
  setOddSessionRefresh(null);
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

function mountOddRail(pi, api) {
  let factory;
  try {
    factory = libRequire("odd-rail-section.js");
  } catch {
    return;
  }
  if (!factory || typeof factory.createOddRailSection !== "function") return;
  // A mount REPLACES the binding (`/reload`, a republished shell API, a second mount).
  teardownOddRail();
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
    handle = factory.createOddRailSection({
      load: () => loadOddRailRows(),
      open: (target) => dispatchOddRailOpen(pi, target),
      ...(onRefreshed === undefined ? {} : { requestRepaint: onRefreshed }),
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
  oddRailHandle = handle;
  oddRailDisposer = typeof disposer === "function" ? disposer : null;
  oddRailApi = api;
  // T8 (S9): a `write`/`edit` this session made on an `odd/tasks` document asks the
  // section for ONE immediate read — the touch already moved that ODD to the front of
  // the record, so the refresh is what puts it first on screen. Unset by
  // `teardownOddRail()`, and calling it while unset is a no-op.
  setOddSessionRefresh(refreshOddRailNow);
}

// T10 (S13): the session boundary for a rail that SURVIVES it. The section is torn
// down on shutdown only, so a session_start on the same shell API would otherwise keep
// the PREVIOUS session's rows until the one-minute TTL happened to expire. Dropping
// the snapshot here makes the next drawn frame reload — new, resumed, forked and
// reloaded alike, because they all arrive through the one `session_start` hook.
function invalidateOddRail() {
  const live = oddRailHandle;
  if (live === null || typeof live.invalidate !== "function") return;
  try {
    live.invalidate();
  } catch {
    // The rail is optional: a section that refuses the supersede never breaks the
    // boundary.
  }
}

// The rail reaches the host ONLY through the published shell API object — the same gate
// the issues section uses, and the ONLY one: nothing here reads `oddModules`. A host
// without the object is subscribed to the ready announcement ONCE and nothing else
// happens (no notify, no throw, no other surface touched).
function registerOddRail(pi) {
  try {
    // T10 (S13): the host's own worktree-registration announcement, listened to
    // once for the section's whole life and guarded like every other `pi.events`
    // listener here.
    subscribeOddRailWorktreesChanged(pi);
    const api = issuesSidebarShellApi();
    if (api !== null) {
      // The SAME published object is the same shell API, so a second moment (a
      // `session_start` after a shutdown tore the section down) binds the rail again
      // only when it has no section; otherwise it contributes nothing twice. A
      // DIFFERENT object is a republished shell API, and `mountOddRail` replaces the
      // previous binding.
      if (api === oddRailApi && oddRailHandle !== null) return;
      mountOddRail(pi, api);
      return;
    }
    if (oddRailSubscribed) return;
    const subscribed = subscribeShellReady(pi, () => {
      try {
        registerOddRail(pi);
      } catch {
        // The rail stays absent; every other surface keeps working.
      }
    });
    if (subscribed) oddRailSubscribed = true;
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
function issuesShortcutKey() {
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
function bindIssuesShortcut(pi) {
  try {
    if (typeof pi?.registerShortcut !== "function") return;
    if (typeof issuesCommandHandler !== "function") return;
    const handler = (...args) => {
      const run = issuesCommandHandler;
      if (typeof run !== "function") return;
      // The host hands a shortcut the session context; the command's own handler
      // is the ONE implementation, invoked with no argument (exactly `/issues`).
      const ctx = args.length > 0 ? args[args.length - 1] : undefined;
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

function rememberIssuesSidebarSession(ctx) {
  if (!ctx || typeof ctx !== "object") return;
  setSessionContext(ctx);
}

// S6 (issues-sidebar): a session that starts in ANOTHER checkout supersedes the
// previous one HERE, synchronously, before any awaited probe in the handler
// below. The section drops its snapshot (the rail shows the loading row) and
// moves its latest-wins token on, so an answer the previous checkout's read is
// still holding lands nowhere instead of painting the repository the session
// left. A throwing seam never breaks session start.
function invalidateIssuesSidebar() {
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
function refreshIssuesSidebarIfDrawn() {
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
function issuesSidebarWasDrawn() {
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
function preloadIssuesSidebar(handleBefore, wasDrawn) {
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
function forceIssuesSidebarRefreshForBash(event, ctx) {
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
    const command = input && typeof input === "object" ? input.command : undefined;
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
function invalidateIssuesSidebarAssignment(identity) {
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
function oddSessionStillCurrent(ctx) {
  const bound = sessionContext();
  const current = bound === null ? undefined : oddSessionId(bound);
  if (current === undefined) return false;
  const event = oddSessionId(ctx);
  return event === undefined || event === current;
}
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
// `subscribeShellReady` stays (the rail rebinds on a republished object, which is generic and
// harmless), and nothing may register twice, whichever moment arrives first.
let oddSurfaceRegistered = false;

// ONE registration per factory call. The flag is set FIRST, so a path that fails
// half way can never re-register the parts that did land.
function registerOddWorktreeSurface(pi) {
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

export default function (pi) {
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

function registerOddWorktreeSurfaceEntries(pi) {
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
  // S8/S9 (T8): the record of the ODDs this session wrote or edited is NOT part of the
  // worktree half: the ODD rail is `Worktrees+`'s surface, so the attribution has to be
  // there with that module OFF too. One record per load — a `session_start` restores it
  // from the session's own entries. Both lines are one step: the episode starts on the
  // process-wide slot, and `oddSession` is this module's view of the record it put there.
  oddSession = createOddSession();
  startOddSession(oddSession);
  // `/warp` with its card, its queued line's renderer and the queue behind it is
  // `extensions/warp.ts`'s: that entry reads its own `Worktrees+` and registers where the host
  // takes it from there, and the two moments it shares with a surface here arrive as pieces.
  // S9 (T10): the issues-panel refusal's one visible fallback line.
  registerIssuesRefusalEntryRenderer(pi);
  // S2 (issues-sidebar): the rail section, only when the shell API
  // is published; otherwise one ready-announcement subscription. The pages, the
  // designs and the user prompt card are `extensions/cards.ts`'s, on the same object.
  registerIssuesSidebar(pi);
  // T4 (odd-rail-section): the ODD rail, a second section on the SAME published
  // object. It is registered here rather than inside the `Worktrees+` half because
  // the corrected S7 makes the session's REGISTERED worktrees its scope.
  registerOddRail(pi);
  registerOddCommand(pi);
  registerIssuesCommand(pi);
  // S1 (prs): the pull-request sibling, behind the SAME `gh` gate and the same
  // session probe — absent `gh` means it is never registered either.
  registerPrsCommand(pi);
  // S5 (issues-linked-prs-and-alt-i T2): the issues panel's key, beside the
  // picker's — bound after its command exists, and therefore never when the
  // `gh`-absent gate left that command unregistered.
  bindIssuesShortcut(pi);
  if (typeof pi?.on !== "function") return;
  // S5: the cards follow the style chosen in Gentle Shell with no hook of their
  // own. The shell publishes the live value on a process-wide slot and the card
  // substrate reads it on every render; when no host is present the substrate reads
  // `<home>/card-style.json` on every render too. So there is nothing to re-read at
  // `session_start` and nothing cached to invalidate.
  // The session-start `gh` check only gates whether `/issues` may open; the
  // command itself is registered eagerly above. The same boundary is the
  // session context the section's reads belong to.
  // S6 (issues-sidebar): the supersede of a previous checkout's read happens
  // FIRST and synchronously — the session context is remembered and the section
  // is invalidated before anything else in this boundary runs, so an answer the
  // previous checkout's read settles with finds no latest token to win and no
  // snapshot to keep.
  // S3 amended (T13, L11): NO read happens here. A hidden section costs nothing,
  // so the first DRAW is what starts the section's read: an absent snapshot is
  // stale inside `lines()`, which schedules its own refresh. The hidden section
  // therefore makes no child process and no network call, and starts no timer.
  // S1/S2/S3 (issues-startup-performance T1, T2): and NOTHING awaited here spawns a
  // child process or makes a network call. The `gh` gate is dispatched as tracked
  // startup work instead of being awaited, so the host's own await of this handler
  // returns at once — on every session start and every session switch — and it
  // resolves the checkout first, so outside a repository it does not even start a
  // `gh` child. The handler is therefore NOT `async`.
  // S36 (files-picker T15): the picker's key is no longer a shell API contribution
  // that a later moment retries — it is bound ONCE at load through the host's own
  // `registerShortcut`, so this boundary has nothing of the picker's to do.
  pi.on("session_start", (event, ctx) => {
    rememberIssuesSidebarSession(ctx);
    // S8/S9 (T8): the resume boundary. A resumed (or new, forked, reloaded) session
    // remembers the ODD documents it wrote or edited because the entries are rebuilt
    // here. It sits in the ONE `session_start` hook rather than a second one for the
    // same event, and it is not gated by the `Worktrees+` switch: the attribution of
    // this session's ODDs exists with that module off as well.
    restoreOddSession(ctx);
    // T16 (S6/S9): a session that starts in another checkout also cuts the CACHE
    // write path, not just the section's snapshot. The identity — not the checkout
    // — keys the cache, so two checkouts of one repository share an entry: an
    // answer the previous checkout's read still holds must not seed the repository
    // the session moved to, or the moved session starts from rows it discarded and
    // its first read would be a delta instead of a full one.
    issuesSidebarCacheGeneration += 1;
    // S1 (issues-sidebar-click T1): a rail click left over by the previous
    // session is over — released here, and inert anyway through the generation
    // above.
    releaseIssuesPanelOpen();
    releasePrsPanelOpen();
    // S5 (T4/S5): the drawn stamp is read BEFORE the boundary clears it, and the
    // binding is remembered, because only a rail the host was painting — and that
    // is still the same section afterwards — earns the background preload below.
    const railHandleBefore = issuesSidebarHandle;
    const railWasDrawn = issuesSidebarWasDrawn();
    invalidateIssuesSidebar();
    // T18 (S11): a shutdown disposed the section, and a republished shell API is a
    // new binding. This is the moment both are picked up again; with a live
    // section on the same shell API it is a no-op.
    registerIssuesSidebar(pi);
    // T4 (odd-rail-section): the same moment for the ODD rail, for the same reason.
    // T10 (S13): and the rows belong to the session that read them — a rail that
    // survives the boundary is invalidated here, so the next drawn frame reloads
    // instead of showing the previous session's rows until the TTL expires.
    invalidateOddRail();
    registerOddRail(pi);
    // S5 (T4/S5): dispatched, never awaited, and only while the rail is active.
    preloadIssuesSidebar(railHandleBefore, railWasDrawn);
    // S7: the prompt card's install belongs to the lifecycle pair the factory registers
    // BEFORE the surface (it exists on its own, one owner for one session state), so this
    // boundary leaves it alone.
    // S5 (T8): the `gh` gate is DISPATCHED here, never awaited. The host awaits
    // every handler it is handed, one at a time, so awaiting it put the first
    // prompt behind `gh api user` + `gh repo view` and the checkout's own git
    // probes on every open, resume and session switch (~1.1 s of network, every
    // time). It now runs in the background and applies its verdict when it lands;
    // the generation it carries is bumped FIRST, so a probe the previous checkout
    // dispatched can never apply its verdict here, and `/issues` awaits this same
    // promise instead of starting a second probe.
    issuesGateGeneration += 1;
    issuesGateProbe = null;
    // S13 (T11): without the CLI there is nothing for this gate to answer and
    // nothing registered to use the answer, so no probe is dispatched at all — no
    // child, no network, nothing said.
    if (!ISSUES_GH_CLI_ABSENT) dispatchIssuesGate(ctx);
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
  // load's. S6 (issues-sidebar):
  // a session that ends takes its rail with it. The snapshot is dropped, so a
  // frame drawn afterwards shows the loading row instead of the ended session's
  // rows, the latest-wins token moves on, so a read still in flight lands
  // nowhere and never repaints a torn-down host, and the remembered context is
  // cleared, so a frame drawn after shutdown can never read with a dead
  // session's cwd.
  // S4 (issues-startup-performance T3, L7): the READ CACHE is not session state.
  // `clearIssuesSidebarCache` still moves the generation on — a late answer lands
  // nowhere — but the entries STAY, so the next session's first read is a delta
  // and a rail click opens `/issues` already populated.
  pi.on("session_shutdown", (event, ctx) => {
    runWarpPieces("session_shutdown", event, ctx);
    // S1 (issues-sidebar-click T1): an open the ended session dispatched never
    // blocks the next one.
    releaseIssuesPanelOpen();
    releasePrsPanelOpen();
    // S4 (T4): a mutation mark belongs to the session that made it; a new session
    // reads the repository fresh and may trust its stored fallback again.
    prsRailStaleIdentities.clear();
    invalidateIssuesSidebar();
    clearIssuesSidebarCache();
    // S5 (T8): the gate's own state is session state too. The generation moves on,
    // so a probe still in flight lands nowhere and never notifies a dead UI, and
    // the client's cached answers are dropped so the next session probes afresh
    // instead of inheriting its predecessor's.
    issuesGateGeneration += 1;
    issuesGateProbe = null;
    clearIssuesGateCache();
    setSessionContext(null);
    // T18 (S11): the session that is ending leaves no floor timer behind. The
    // snapshot was dropped by `invalidateIssuesSidebar` above and the binding is
    // ended here: the shell API's unregister and the section's own `dispose()`, so a
    // frame the host still paints after shutdown arms nothing and reads nothing.
    teardownIssuesSidebar();
    // T4 (odd-rail-section): the ODD rail goes with the session it read for, and
    // the open guard goes with it too, so a click left over never blocks the next
    // session.
    teardownOddRail();
    // T4 (odd-rail-session-scope S2): the association is this session's alone, so the
    // ended session leaves none behind for a frame drawn before the next start.
    replaceOddAssociated([]);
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
  // S8/S9 (T8): the ODD documents THIS session wrote or edited. This observes
  // `tool_result` on purpose: a write that never landed is not a touch. Nothing here draws: the record is what the rail's
  // section reads (T4). It is deliberately NOT gated by `Worktrees+`: the rail's ODD
  // list belongs to that module, so the attribution must already be recording when the
  // module is off. Every worktree observation above and below keeps its own gate.
  pi.on("tool_result", (event, ctx) => noteOddSessionTouch(event, ctx, pi));
  // T4 (S4 of odd-rail-session-scope): a subagent's work reaches the PARENT as ONE
  // persisted `custom_message` under `gentle-agents.result` — the child runs in its
  // own session, so the parent reads its OWN history. That moment is when the parent
  // rebuilds the association from its active branch and refreshes the rail, so the
  // subagent's ODD appears without waiting out the section's TTL. Like the touch
  // record it is NOT gated by `Worktrees+`: the association is session state.
  pi.on("message_end", (event, ctx) => {
    try {
      const message = event && typeof event === "object" ? event.message : null;
      if (!message || typeof message !== "object" || message.role !== "custom") return;
      if (message.customType !== "gentle-agents.result") return;
      if (syncOddAssociation(ctx) !== true) return;
      refreshOddRailNow();
    } catch {
      // A subagent report never breaks the host.
    }
  });
  // S10 (T9): ONE `tool_result` observation for the rail's forced refresh. It
  // answers the `bash` tool only — every other tool returns before the classifier
  // is even loaded — and it is separate from the naming handler because the two
  // answer different questions about the same event.
  pi.on("tool_result", (event, ctx) => forceIssuesSidebarRefreshForBash(event, ctx));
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
    // S3 (issues-sidebar): the session's own activity is what keeps the rail
    // current, because the host produces no frame on an idle session. The
    // context is remembered FIRST: `/reload` fires no `session_start`, so the
    // next activity is what re-binds the section's reads to the checkout this
    // session actually runs in instead of whatever cwd the host process has.
    // T13: the read itself happens only while the section is drawn.
    rememberIssuesSidebarSession(ctx);
    refreshIssuesSidebarIfDrawn();
    if (oddModules.worktrees) await runWarpPieces("turn_end", event, ctx);
  });
  // S7: the ODD worktree rules ride the prompt options, appended after the
  // harness's own text. Sync mutation, so the host reads the final string.
  pi.on("before_agent_start", (event, ctx) => {
    // S3 (issues-sidebar): the same activity trigger as the turn boundary, with
    // the same ordering — remember the context, then ask for a read behind the
    // floor. This is the `/reload` recovery: a reload registers no session
    // context at all, so the next activity adopts the one the session runs in.
    // T13: and like the turn boundary, it reads only while the section is drawn.
    rememberIssuesSidebarSession(ctx);
    refreshIssuesSidebarIfDrawn();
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

// The surface the suites read off the composed package: the two rails' openings, the startup wait, the
// four TUI seams, the card measurement seam, the two ODD-session readers and the lib seam. What the
// warp group exported moved with it to `extensions/warp.ts`, and the composed package still answers to
// it.
export { awaitPendingStartupTasks, setOddTuiLoader, setIssuesTuiLoader, setFilesTuiLoader, setFilesAgentLoader, setWorktreeToolCardMetrics, dispatchIssuesPanel, issuesSidebarGeneration, issuesOpenInBrowser, libModule, oddSession, oddAssociated, setOddSessionRefresh };
