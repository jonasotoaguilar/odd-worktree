// The WARP group as its own extension: `/warp` moves this session to another checkout of the project,
// and everything that move needs — the handoff token the queue re-dispatches through the host, the
// busy state a request waits for, the pending-changes question, `performWorktreeWarp`, the selector
// and the create panel, the delete confirmation, and the queued line's own entry renderer — beside the
// one card that confirms a move.
//
// Pi loads each entry as an INDEPENDENT module instance, in `readdirSync` order, so no two
// entries share in-memory module state and none may rely on having loaded first. That is why every
// top-level name here is unique across the entries.
//
// The checkout LIFECYCLE this flow runs is `lib/worktree/`'s: the two agent tools run the same code
// from another entry, and a module of one entry cannot reach another's scope, so
// `worktree-create-front.ts` and `worktree-close-front.ts` are called here BY NAME and nothing of
// either is copied.
//
// One value crosses the entry boundary, and it travels through `lib/extension-support/`:
// `warp-handoff.ts` holds the host API the queue re-dispatches `/warp` through — the surface captures it
// at registration and the queue's own timer reads it later, and because a `/reload` replaces the load it
// is one value per PROCESS on a slot rather than one module variable per entry.
//
// WHERE the two moments the group shares with another surface SIT is the core's, and that is the
// contract: `turn_end` also carries the issues rail's own re-sync, and `session_shutdown` tears the
// whole session down, so a handler of this file's own could not promise its place — Pi loads entries
// in `readdirSync` order. The turn boundary and the teardown arrive as pieces on
// `odd-worktree/warp/turn_end` and `odd-worktree/warp/session_shutdown`
// (`lib/extension-support/process-slot.ts`), and the core asks them where the monolith ran them. The
// moments nobody else answers — the in-flight tool counter and the settle tick — are registered here,
// because no other surface's answer depends on them.

import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { checkoutState, notGitRepositoryLine } from "../lib/extension-support/checkouts.ts";
import { toolCwd } from "../lib/extension-support/context.ts";
import { libRequire, libRunner } from "../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../lib/extension-support/process-slot.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
import { setWarpHandoffHost, warpHandoffHost } from "../lib/extension-support/warp-handoff.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes it
// at module load (first publish wins; every later copy hands back the same object). Pi's discovery is a
// directory listing, not a sorted walk, so this entry may be the first one loaded and the core's own
// import has not run yet: without this the gate would answer "absent" and `/warp` would silently not
// register. It publishes the object and does nothing else — the shell surfaces are still armed by the
// core's own factory.
import "../lib/shell-api/api.ts";

// A `tool_execution_start` / `tool_execution_end` event, the host TUI the panels are handed, and the
// context a command, a picker or an observation runs in: the UI that draws the panels and reports a
// refusal, the session manager `/warp` switches on, and the checkout it runs in. What comes back from
// `lib/` — the git readings, the pickers, the panel views and the session facts — is the lib seam's own
// shape and stays `any` here.
// The one host seam the queued row paints through: the above-editor widget zone.
interface WarpWidgetUi {
	setWidget: (key: string, content: unknown, options: { placement: string }) => unknown;
}

interface WarpHostTui {
	terminal?: { rows?: number };
	requestRender?: (force?: boolean) => unknown;
}

interface WarpContext {
	ui?: {
		// Every host UI reports; the overlay, the menu and the widget zone are the members a host
		// without them may answer `undefined` for, so each call site guards that one with `typeof`.
		notify: (text: string, level?: string) => void;
		custom?: (
			factory: (hostTui: any, theme: any, keybindings: unknown, done: (value?: unknown) => void) => unknown,
			overlay?: unknown,
		) => Promise<unknown>;
		confirm?: (title: string, body: string) => Promise<boolean>;
		select?: (title: string, options: string[]) => Promise<string | undefined>;
		setWidget?: (key: string, content: unknown, options: { placement: string }) => unknown;
	};
	sessionManager?: any;
	tools?: unknown;
	executeTool?: (name: string, args: unknown) => Promise<unknown>;
	isIdle?: () => unknown;
	waitForIdle?: () => Promise<unknown>;
	switchSession?: (target: unknown, options?: any) => Promise<unknown>;
	abort?: () => unknown;
	cwd?: string;
}

interface WarpHost {
	registerCommand?: (name: string, command: {
		description: string;
		handler: (args: string, ctx: WarpContext) => Promise<void>;
	}) => void;
	registerMessageRenderer?: (type: string, renderer: (message: any, options: any, theme: any) => unknown) => unknown;
	registerEntryRenderer?: (customType: string, renderer: (entry: any, options: any, theme: any) => unknown) => unknown;
	on?: (event: string, handler: (event: any, ctx: any) => unknown) => unknown;
}

// This load's own resolver base for the host packages. It is NOT the core's `require`: Pi gives every
// entry its own module, and two entries in one composed copy cannot bind one name twice.
const warpRequire = createRequire(import.meta.url);

// The `Worktrees+` switch THIS load read. It is set before the gate at the bottom, always from the same
// document the core reads, because a module of `lib/` cannot read the document an entry read: the
// delete flow hands it to the close front's session guard, which answers `module-off` for a load whose
// switch was off.
let warpModulesOn = false;

// Pi's TUI helpers are resolved lazily INSIDE a handler, never imported at
// module load: a top-level import would force every test loader to stub it.
// Tests replace this seam per load.
let warpTuiLoader: () => Promise<any> = () => import("@earendil-works/pi-tui");

function setWarpTuiLoader(loader: () => Promise<any>) {
  warpTuiLoader = loader;
}

// The checkout lifecycle this flow runs is `lib/worktree/`'s, because the two agent tools run the
// same code and Pi gives every entry its own module instances: the create front holds the plan, the
// hooks and the registry chain; the close front holds the removal and the readings around it. This
// entry calls both BY NAME, through the lib seam, and holds no copy of either; the switch the close
// front's guard answers with is the `Worktrees+` reading at the bottom of this file.
function worktreeCreateFront() {
  return libRequire("worktree-create-front.js");
}

function worktreeCloseFront() {
  return libRequire("worktree-close-front.js");
}


// The visible text of a TOOL result — the shape `textResult`/`errorResult`
// build: `{ content: [{ type: "text", text }] }`. A warp failure is a
// DIFFERENT shape (`{ text }`), so a refusal forwarded from a tool call must be
// flattened here: reading `.text` off a tool result yields undefined, and the
// reason then never reaches the human at all. Both shapes are accepted exactly
// as they are; nothing is invented.
function toolResultText(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const shape = result as { text?: unknown; content?: unknown };
  if (typeof shape.text === "string" && shape.text.length > 0) return shape.text;
  const parts = Array.isArray(shape.content) ? shape.content : [];
  return parts
    .map((part: { text?: unknown }) => (part && typeof part.text === "string" ? part.text : ""))
    .filter((text: string) => text.length > 0)
    .join("\n");
}


// Warp message card wiring: the warp is a COMMAND, so its one visible
// confirmation is the `worktree-warp` custom message renderer built on
// lib/worktree/worktree-card.ts. Width helpers resolve lazily here — never a
// top-level package import (S6/S10: every test loader stubs only the two
// package import lines) — preferring the real pi-tui measurement
// (emoji/wide-char aware) and degrading to the lib's local fallback when
// the host has no such module. keyHint rides along only when the
// coding-agent module resolves; otherwise the lib's static ctrl+o hint
// stands in.
let worktreeCardHelpersOverride: any;
// The runtime resolution below runs once per process: rebuilding the
// helpers object on every render would defeat the per-identity deps
// memo below. The injectable seam still wins whenever set, and resetting
// it returns to this stable resolution — never to a fresh rebuild.
let worktreeCardAutoHelpers: any;
let worktreeCardAutoResolved = false;

function setWorktreeCardHelpers(helpers: any) {
  worktreeCardHelpersOverride = helpers;
}

function loadRuntimeCardHelpers(): any {
  try {
    const tui = warpRequire("@earendil-works/pi-tui");
    const helpers: any = {};
    if (tui && typeof tui.visibleWidth === "function") helpers.visibleWidth = tui.visibleWidth;
    if (tui && typeof tui.truncateToWidth === "function") {
      helpers.truncateToWidth = (text: string, width: number, ellipsis?: string) => tui.truncateToWidth(text, width, ellipsis);
    }
    try {
      const agent = warpRequire("@earendil-works/pi-coding-agent");
      if (agent && typeof agent.keyHint === "function") helpers.keyHint = agent.keyHint;
    } catch {
      // keyHint stays on the lib's static fallback; never fatal.
    }
    return helpers;
  } catch {
    return null;
  }
}

function resolveWorktreeCardHelpers(): any {
  if (worktreeCardHelpersOverride !== undefined) return worktreeCardHelpersOverride || null;
  if (!worktreeCardAutoResolved) {
    worktreeCardAutoResolved = true;
    worktreeCardAutoHelpers = loadRuntimeCardHelpers();
  }
  return worktreeCardAutoHelpers;
}

function warpForkSourceUsable(file: any) {
  try {
    if (typeof file !== "string" || file.length === 0) return false;
    const st = fs.statSync(file);
    if (!st.isFile() || st.size === 0) return false;
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(Math.min(4096, st.size));
      const read = fs.readSync(fd, buf, 0, buf.length, 0);
      let first = null;
      for (const line of buf.toString("utf8", 0, read).split("\n")) {
        if (line.length > 0) {
          first = line;
          break;
        }
      }
      if (first === null) return false;
      if (first.charCodeAt(0) === 0xFEFF) first = first.slice(1);
      const header = JSON.parse(first);
      return !!header && typeof header === "object" && header.type === "session";
    } finally {
      try {
        fs.closeSync(fd);
      } catch {
        // A close failure never fails the validation.
      }
    }
  } catch {
    return false;
  }
}

// The test seam models the live runtime's view of a session file (a
// fake path the real filesystem never sees), so usability consults it
// too: disk proof first, then the seam's entries. Production passes no
// seam, so only the disk decides there. Never throws.
function warpSourceUsable(file: any, open: unknown) {
  if (warpForkSourceUsable(file)) return true;
  if (typeof open === "function") {
    try {
      const seen = open(file);
      if (Array.isArray(seen)) return true;
      if (seen && typeof seen === "object" && !Array.isArray(seen) && Array.isArray(seen.entries)) return true;
    } catch {
      // An unreadable seam entry is not usable.
    }
  }
  return false;
}

// Fork-source availability of a session about to be CARRIED into another
// checkout: a usable persisted session file (validated above, never a bare
// nonempty string) or in-memory entries the carry path can clone.
//
// S7: no flow calls this any more. It guarded the CREATE flow, which ended in a
// warp and therefore needed a fork source; creation no longer warps, so the
// guard went with that step. It stays exported so tests keep pinning the
// refusal it produced, while every real fork is validated where a warp actually
// forks (`warpForkSourceUsable` / `warpSourceUsable`, above, in the carry path).
function warpCreatePreflight(ctx: WarpContext | null | undefined) {
  const sm = ctx && ctx.sessionManager;
  const safe = (fn: () => any) => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };
  const file = sm && typeof sm.getSessionFile === "function" ? safe(() => sm.getSessionFile()) : undefined;
  if (typeof file === "string" && file.length > 0 && warpForkSourceUsable(file)) return { ok: true };
  const entries = sm && typeof sm.getEntries === "function" ? safe(() => sm.getEntries()) : undefined;
  const carried = Array.isArray(entries) ? entries : [];
  if (carried.length === 0) {
    return { ok: false, reason: "warp: no persisted session for this session and nothing in memory to carry over; open or write the session first and retry" };
  }
  return { ok: true };
}

// The handoff's change selection, applied at MOVE time by the command: after
// every refusal check above and before the switch. A handoff refused before this
// point mutates NOTHING, and the copy that does run never mutates the source or
// either index (lib/worktree/worktree-changes.ts): an unknown file, a destination overlap
// or a drifted snapshot rejects with zero destination mutation. Never throws.
async function warpHandoffCopyChanges({ git, fromCheckout, targetCwd, changes }: { git: any; fromCheckout: string; targetCwd: string; changes: any }): Promise<any> {
  if (!changes || changes.mode === 'none') return { ok: true, copied: null };
  let changesLib = null;
  try {
    changesLib = libRequire('worktree-changes.js');
  } catch (err) {
    return { ok: true, copied: null };
  }
  let copied;
  try {
    copied = await changesLib.copyChanges(
      { from: fromCheckout, to: targetCwd, selectMode: changes.mode, selection: changes.paths },
      { git },
    );
  } catch (err) {
    // A THROWN copy is not evidence that nothing was written: the failure may
    // have struck after a write landed. The report therefore claims only what is
    // certainly true — the session stays where it is — and sends the human to
    // the destination before retrying.
    return { error: `cannot copy changes: ${(err && (err as { message?: unknown }).message) || err} (the session stays where it is; inspect the destination before retrying)` };
  }
  if (!copied || copied.ok !== true) {
    return { error: (copied && copied.error) || 'cannot copy changes' };
  }
  return { ok: true, copied };
}

// S9 (warp-queue-boundary): a refusal that PROVES nothing landed. The copy helper
// ends every one of those with `(nothing was copied)` — a plan-time refusal, a
// path it cannot prove identical, an overlap it will not overwrite, an
// apply-time failure before anything was written — and the destination is
// therefore untouched, which is what makes moving on safe. A copy that landed
// ANY file says so instead (`N of M files already copied`), and a thrown copy
// says nothing about the state at all: neither is read as this case.
const WARP_COPY_NOTHING_LANDED = /nothing was copied/;
const WARP_COPY_PARTIAL = /already copied/;
function warpCopyRefusedWithoutWriting(gate: any) {
  if (!gate || typeof gate.error !== 'string') return false;
  if (WARP_COPY_PARTIAL.test(gate.error)) return false;
  return WARP_COPY_NOTHING_LANDED.test(gate.error);
}

// The ONE disclosure line of a refused carry-copy (S9): which copies could not
// be carried, and the two facts that follow — nothing was overwritten, and the
// move happened without them. One line, never a second paragraph.
function warpCopyRefusedText(files: any) {
  const summary = warpCopyFilesSummary(files);
  const what = summary.count > 0
    ? `${summary.line} could not be carried`
    : 'the requested changes could not be carried';
  return `changes not copied: ${what} (the destination refused them); nothing was overwritten`;
}

// The moved result carries that line, and a command front — which never prints a
// result — says it once, so the human learns what the move left behind. Never
// throws, and never prints anything for a move that carries it in its details.
function notifyWarpCopyRefused(notify: ((text: string, level?: string) => void) | null | undefined, out: any): void {
  if (typeof notify !== 'function' || !out || out.isError === true) return;
  const line = out.details && typeof out.details.copyRefused === 'string' ? out.details.copyRefused : null;
  if (line === null || line.length === 0) return;
  try {
    notify(line, 'info');
  } catch {
    // A dead UI never fails a move that already happened.
  }
}

// One side of the proof: what this process can actually observe at a path.
// 'missing' is ENOENT and NOTHING else — a permission error, an I/O error, a
// symlink or any non-regular file reads as 'failed', because a failed read is not
// evidence of absence (treating it as "absent on both sides" is exactly how an
// unreadable selected file was once passed off as an already-applied copy).
// Never throws.
function warpProofRead(file: string): any {
  try {
    let stat;
    try {
      stat = fs.lstatSync(file);
    } catch (err) {
      return (err as { code?: unknown } | null | undefined)?.code === 'ENOENT' ? { state: 'missing' } : { state: 'failed' };
    }
    // A symlink is not provable: the copy materializes the referent's BYTES as a
    // regular file, so "equal content" says nothing about the resulting file
    // type. Any other non-regular file (fifo, socket, device, directory) has no
    // byte content a copy could reproduce either.
    if (stat.isSymbolicLink() || !stat.isFile()) return { state: 'failed' };
    try {
      return { state: 'bytes', bytes: fs.readFileSync(file) };
    } catch {
      return { state: 'failed' };
    }
  } catch {
    return { state: 'failed' };
  }
}

// Byte-identity proof for a retry whose copy an EARLIER attempt already left in
// the destination (the move failed after the copy). Proven only when EVERY
// selected path holds the same content on both sides — identical bytes on both,
// or a TRACKED DELETION already applied (ENOENT on both) — because that is
// exactly the post-copy state: skipping the copy can then neither lose nor change
// anything, and nothing is written at all. The source, the destination's other
// edits and both indexes are left untouched, and no file is deleted or reverted.
// Anything unreadable (any non-ENOENT failure), non-regular, escaping or
// different reads as NOT proved, so the caller fails closed instead of guessing.
// Never throws.
async function warpHandoffCopyAlreadyApplied({ git, fromCheckout, targetCwd, changes }: { git: any; fromCheckout: string; targetCwd: string; changes: any }): Promise<any> {
  const notProved = { ok: false, applied: false, identical: [], differing: [], unreadable: [] };
  try {
    if (!changes || changes.mode === 'none') return notProved;
    if (typeof fromCheckout !== 'string' || fromCheckout.length === 0) return notProved;
    let changesLib = null;
    try {
      changesLib = libRequire('worktree-changes.js');
    } catch (err) {
      return notProved;
    }
    const summary = await changesLib.summarizeChanges(fromCheckout, { git });
    if (!summary || summary.ok !== true) return notProved;
    const matched = changesLib.matchSelection(summary, changes.mode, changes.paths);
    if (!matched || matched.ok !== true || matched.entries.length === 0) return notProved;
    const identical = [];
    const differing = [];
    const unreadable = [];
    for (const entry of matched.entries) {
      const destPath = path.resolve(targetCwd, entry.rel);
      if (!changesLib.isInsideOrEqual(targetCwd, destPath)
        || !changesLib.isInsideOrEqual(fromCheckout, entry.path)) {
        // A path escaping either checkout proves nothing.
        unreadable.push(entry.rel);
        continue;
      }
      const source = warpProofRead(entry.path);
      const dest = warpProofRead(destPath);
      if (source.state === 'failed' || dest.state === 'failed') {
        unreadable.push(entry.rel);
      } else if (source.state === 'missing' && dest.state === 'missing') {
        // Absent on both sides is a deletion already applied — but only a TRACKED
        // deletion travels as a patch. An UNTRACKED entry with no source file is
        // unreadable evidence (the shared helper calls it "the source file is
        // unreadable"), never a proven copy.
        if (entry.untracked === true) unreadable.push(entry.rel);
        else identical.push(entry.rel);
      } else if (source.state === 'bytes' && dest.state === 'bytes') {
        if (Buffer.compare(source.bytes, dest.bytes) === 0) identical.push(entry.rel);
        else differing.push(entry.rel);
      } else {
        // Present on one side only: the copy would still have work to do.
        differing.push(entry.rel);
      }
    }
    return {
      ok: true,
      applied: differing.length === 0 && unreadable.length === 0 && identical.length > 0,
      identical, differing, unreadable,
    };
  } catch {
    return notProved;
  }
}

// How many copied files a report names before it summarizes the rest. A large
// selection must never turn a failure message into a wall of paths.
const WARP_COPY_REPORT_MAX_FILES = 12;

// The `N files: a, b (+M more)` cell every copy report uses. Never throws.
function warpCopyFilesSummary(files: any): { count: number; line: string } {
  const list = Array.isArray(files) ? files.filter((entry) => typeof entry === 'string') : [];
  const count = list.length;
  const shown = list.slice(0, WARP_COPY_REPORT_MAX_FILES);
  const more = count - shown.length;
  const detail = shown.length === 0 ? '' : `: ${shown.join(', ')}${more > 0 ? ` (+${more} more)` : ''}`;
  return { count, line: `${count} file${count === 1 ? '' : 's'}${detail}` };
}
// ---------------------------------------------------------------------------
// The warp handoff (`/warp @<token>`).
//
// The host keeps session control on the extension COMMAND context: a tool's
// context carries no `switchSession`, and awaiting `waitForIdle` from inside a
// tool is a self-deadlock (the tool runs inside the turn it would wait for).
// No agent tool warps any more (S3), but the QUEUE still re-dispatches its own
// validated handoff through the host's documented route (see the installed
// `examples/extensions/reload-runtime.ts`): queue the extension COMMAND that
// owns the privileged action with `pi.sendUserMessage(text, {
// expandPromptTemplates: true })`. That dispatches the command immediately —
// even while the tool is still running — with a command context bound to the
// session, and its handler waits for idle before it touches the session, so
// the switch lands after the current turn settles.
//
// The request travels as ONE `@<token>` argument: base64url of a small JSON
// object. The charset is [A-Za-z0-9_-], so a checkout name or path can never
// inject a second argument, a newline, a control character, a second command
// or a shell word — the token is the ONLY thing the command parses. What it
// carries is checkout identity (name, target, source, branch) and the change
// selection; never file contents, environment or credentials. The token is also
// length-bounded, and that bound is enforced on the way OUT as well as in (see
// `prepareWarpHandoff`): a token over the cap was previously queued and then
// always rejected by the command, which reported a move that could never happen.
const WARP_HANDOFF_VERSION = 1;
const WARP_HANDOFF_PREFIX = '@';
const WARP_HANDOFF_MAX_TOKEN = 2048;
const WARP_HANDOFF_MAX_NAME = 200;

// The host API captured at load: `sendUserMessage` is the only supported way
// to re-dispatch the queued `/warp` command from the queue's own timer. It is not a module
// variable: it lives on the process-wide slot in `lib/extension-support/warp-handoff.ts`, so
// the surface that registers the command and the timer that fires much later read ONE host
// even though a `/reload` replaced the load that captured it.

// The ONE token contract, shared by the encode and the decode side: a non-empty
// base64url spelling within the length cap. Anything else is refused, and never
// echoed back.
function warpHandoffTokenAccepted(token: unknown) {
  return typeof token === 'string'
    && token.length > 0
    && token.length <= WARP_HANDOFF_MAX_TOKEN
    && /^[A-Za-z0-9_-]+$/.test(token);
}

// The change selection as it travels in the token: absent for "copy nothing",
// `{mode: "all"}` for everything, `{mode: "paths", paths: [...]}` for a list.
// The copy is applied by the command at move time, so the selection must travel
// WITH the request instead of being acted on before it is queued. Null means the
// value is not one of those three shapes. Never throws.
function warpHandoffChangesPayload(changes: any) {
  try {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return undefined;
    if (changes.mode === 'none') return undefined;
    if (changes.mode === 'all') return { mode: 'all' };
    if (changes.mode === 'paths' && Array.isArray(changes.paths) && changes.paths.length > 0) {
      const paths = changes.paths.map((entry: unknown) => String(entry));
      if (paths.some((entry: string) => entry.trim().length === 0)) return null;
      return { mode: 'paths', paths };
    }
    return null;
  } catch {
    return null;
  }
}

// Normalize a decoded/injected `changes` value into the internal shape. Null
// means an unusable shape; `undefined`/absent means "copy nothing". Never throws.
function normalizeHandoffChanges(value: any) {
  try {
    if (value === undefined || value === null) return { mode: 'none', paths: [] };
    if (typeof value !== 'object' || Array.isArray(value)) return null;
    if (value.mode === 'none') return { mode: 'none', paths: [] };
    if (value.mode === 'all') return { mode: 'all', paths: [] };
    if (value.mode === 'paths') {
      if (!Array.isArray(value.paths) || value.paths.length === 0) return null;
      const paths = value.paths;
      if (!paths.every((entry: any) => typeof entry === 'string' && entry.trim().length > 0)) return null;
      return { mode: 'paths', paths: paths.slice() };
    }
    return null;
  } catch {
    return null;
  }
}

// Encode a handoff request as the single command argument. The token is bounded
// on the way OUT here (length cap and charset), so an oversized or
// unrepresentable request is refused before anything is queued — the defect this
// closes was a cap enforced only on decode, which let the tool queue a token the
// command always rejected. Returns {ok:true, token} or {ok:false, error}; the
// error names the limit but never the rejected value or the produced token.
// Never throws.
function encodeWarpHandoff(request: any) {
  let token;
  try {
    const payload: any = {
      v: WARP_HANDOFF_VERSION,
      name: String(request && request.name !== undefined ? request.name : ''),
      target: String(request && request.target !== undefined ? request.target : ''),
      from: String(request && request.from !== undefined ? request.from : ''),
      branch: String(request && request.branch !== undefined ? request.branch : ''),
    };
    // The moment this request was ACCEPTED travels with it, so the move it is
    // re-dispatched into reports ONE real span — request accepted to the
    // hand-off of the confirmation card, the last instant this code can observe
    // it: the host applies the new session, awaits that callback and only then
    // returns from `switchSession`, so the return is NOT in the number (the
    // reading that measures it says the same). Absent when the caller has no such
    // stamp; nothing is invented here.
    const stamped = handoffRequestedAt(request && request.requestedAt);
    if (stamped !== undefined) payload.requestedAt = stamped;
    const changes = warpHandoffChangesPayload(request && request.changes);
    if (changes === null) {
      return { ok: false, error: 'the warp handoff could not be encoded: the change selection is not "all" or a list of files' };
    }
    if (changes !== undefined) payload.changes = changes;
    token = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  } catch {
    return { ok: false, error: 'the warp handoff could not be encoded' };
  }
  if (token.length === 0) {
    return { ok: false, error: 'the warp handoff could not be encoded' };
  }
  if (!warpHandoffTokenAccepted(token)) {
    return {
      ok: false,
      error: `the warp handoff is too large to queue: ${token.length} characters exceeds the ${WARP_HANDOFF_MAX_TOKEN}-character handoff limit; select fewer files in changes, or pass "all", and warp again`,
    };
  }
  return { ok: true, token: `${WARP_HANDOFF_PREFIX}${token}` };
}

// Prepare (encode, bound, and PROVE the command will accept) one handoff
// request. This is the tool's preflight: it runs before the handoff is queued at
// all, so a token the command could never decode refuses here with nothing
// queued, nothing copied and nothing claimed. Returns {ok:true, token, request}
// or {ok:false, error}. Never throws.
function prepareWarpHandoff(request: any) {
  const encoded = encodeWarpHandoff(request);
  if (!encoded.ok) return encoded;
  // Round-trip through the command's own decoder: the front may only claim the
  // warp is queued for a token the command will actually accept.
  const decoded = decodeWarpHandoff(encoded.token);
  if (!decoded.ok) {
    return { ok: false, error: 'the warp handoff could not be verified; nothing was queued' };
  }
  return { ok: true, token: encoded.token, request: decoded.request };
}

// Decode and validate one `@<token>` argument. Strict on purpose: the token is
// the only input this path trusts, so every field is re-checked here (shape,
// version, absolute paths, bounded name, a legal change selection) and any doubt
// reads as a refusal with no echo of the rejected value. Returns {ok:true,
// request} or {ok:false, error}. Never throws.
function decodeWarpHandoff(raw: unknown) {
  try {
    if (typeof raw !== 'string' || !raw.startsWith(WARP_HANDOFF_PREFIX)) {
      return { ok: false, error: 'invalid warp handoff' };
    }
    const token = raw.slice(WARP_HANDOFF_PREFIX.length);
    if (!warpHandoffTokenAccepted(token)) {
      return { ok: false, error: 'invalid warp handoff' };
    }
    let payload;
    try {
      payload = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    } catch {
      return { ok: false, error: 'invalid warp handoff' };
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.v !== WARP_HANDOFF_VERSION) {
      return { ok: false, error: 'invalid warp handoff' };
    }
    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    const target = typeof payload.target === 'string' ? payload.target : '';
    const from = typeof payload.from === 'string' ? payload.from : '';
    const branch = typeof payload.branch === 'string' ? payload.branch : '';
    if (name.length === 0 || name.length > WARP_HANDOFF_MAX_NAME) {
      return { ok: false, error: 'invalid warp handoff' };
    }
    if (!path.isAbsolute(target) || !path.isAbsolute(from)) {
      return { ok: false, error: 'invalid warp handoff' };
    }
    const changes = normalizeHandoffChanges(payload.changes);
    if (changes === null) {
      return { ok: false, error: 'invalid warp handoff' };
    }
    // The request stamp is optional and cosmetic to correctness: a token without
    // one (an older token, or a caller with no clock) simply reports no elapsed
    // time, and an unusable value is dropped rather than refusing the move.
    const requestedAt = handoffRequestedAt(payload.requestedAt);
    return {
      ok: true,
      request: {
        name, target, from, branch, changes,
        ...(requestedAt === undefined ? {} : { requestedAt }),
      },
    };
  } catch {
    return { ok: false, error: 'invalid warp handoff' };
  }
}

// Dispatch the move to the one verb that can perform it. `pi.sendUserMessage`
// returns void by contract (the host runs the command asynchronously), so this
// can only report that the handoff was QUEUED — never that the session moved.
// It dispatches a PREPARED handoff (`prepareWarpHandoff`), so a token the command
// would reject can never leave this function claiming success. A host without
// the route, or one that throws synchronously, refuses here with nothing
// dispatched. Never throws.
function dispatchWarpHandoff(prepared: any) {
  const pi = warpHandoffHost();
  if (!pi || typeof pi.sendUserMessage !== 'function') {
    return { ok: false, error: 'the host cannot dispatch the warp command here' };
  }
  if (!prepared || prepared.ok !== true || typeof prepared.token !== 'string' || prepared.token.length === 0) {
    return { ok: false, error: (prepared && prepared.error) || 'the warp handoff could not be encoded' };
  }
  try {
    pi.sendUserMessage(`/warp ${prepared.token}`, { expandPromptTemplates: true });
  } catch (err) {
    return { ok: false, error: `the warp handoff could not be queued: ${(err && (err as { message?: unknown }).message) || err}` };
  }
  return { ok: true };
}

// Normalize the handoff a command invocation carries (already decoded by
// decodeWarpHandoff; re-read defensively so a direct caller cannot smuggle a
// different shape). Null means an ordinary, name-resolved warp. Never throws.
function normalizeWarpHandoff(value: any) {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const name = typeof value.name === 'string' ? value.name.trim() : '';
    const target = typeof value.target === 'string' ? value.target : '';
    const from = typeof value.from === 'string' ? value.from : '';
    if (name.length === 0 || name.length > WARP_HANDOFF_MAX_NAME) return null;
    if (!path.isAbsolute(target) || !path.isAbsolute(from)) return null;
    const changes = normalizeHandoffChanges(value.changes);
    if (changes === null) return null;
    const requestedAt = handoffRequestedAt(value.requestedAt);
    return {
      name,
      target,
      from,
      branch: typeof value.branch === 'string' ? value.branch : '',
      changes,
      ...(requestedAt === undefined ? {} : { requestedAt }),
    };
  } catch {
    return null;
  }
}

// One acceptance stamp, as the handoff carries it: a finite, non-negative
// millisecond value, or undefined for "this request carries none". Never throws.
function handoffRequestedAt(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return value;
}

// The wall clock this flow reads, as a seam: production reads `Date.now()`, and a
// test may pin the span it measures with `options.now` (the same shape
// `oscStream` uses). This is the ONLY clock in the warp path, and it is never
// read while a card renders: the number it produces travels in the message
// details. Never throws: a hostile clock falls back to the real one.
function warpNow(options?: any): number {
  try {
    if (options && typeof options.now === 'function') {
      const value = options.now();
      if (Number.isFinite(value)) return value;
    }
  } catch {
    // Fall through to the real clock.
  }
  return Date.now();
}

// When this warp's request was accepted: the moment the queue accepted it (which
// its handoff token carries, so a request that waited keeps ONE start and its
// wait belongs to the same span), else the moment this invocation began. Never a
// value read at render time.
function warpRequestStart(options: any, handoff: any): any {
  try {
    if (handoff && Number.isFinite(handoff.requestedAt) && handoff.requestedAt >= 0) return handoff.requestedAt;
  } catch {
    // No usable stamp: measure from now.
  }
  return warpNow(options);
}

// The real span between that start and the last instant this code observes before
// the host returns from the switch: the request's acceptance to the hand-off of the
// confirmation card. The host's own return comes after that hand-off, so it is not
// in the number. Null when the two do not form one (an absent, non-finite or
// backdated pair). Null is never rendered: the card then has no elapsed time at
// all — never a 0 as a stand-in.
function warpMeasuredSpan(startedAt: number, endedAt: number) {
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return null;
  const span = endedAt - startedAt;
  return Number.isFinite(span) && span >= 0 ? span : null;
}

// ---------------------------------------------------------------------------
// `/warp <name>` (S23): move the SESSION to another
// checkout by NAME.
//
// The platform keeps session control (`waitForIdle`/`switchSession`) on
// the extension COMMAND context, and that is exactly why the warp is a
// command verb. Nothing else can call either, so the queue re-dispatches THIS
// command through `pi.sendUserMessage(..., {
// expandPromptTemplates: true })` (S14, `dispatchWarpHandoff`): one
// implementation of the move, queued by the same verb that performs it. The name is
// the flattened branch slug S24 prints (or `principal`), resolved through
// the SAME `resolveCheckoutByName` the close-by-name path uses — one
// place, never two.
//
// Measured scope of the move (nothing over-promised): the SESSION cwd
// changes and the tools operate in the target, while the PROCESS cwd does
// not (Pi never calls `process.chdir`); emitting OSC-7 tells the TERMINAL
// the new cwd, and a terminal that parses OSC 7 updates its own pane pwd, so
// new panes/tabs/workspaces inherit it; the interactive bash shell in that
// pane does NOT change directory, because a child process cannot change
// its parent shell's cwd.
// ---------------------------------------------------------------------------

// Emit OSC-7 announcing the session's new cwd to the terminal — written
// ONLY when the stream is a TTY, so a stream the TUI owns when it is not a
// TTY is never written to. The payload is a file URL, so a path holding a
// space or a non-ASCII character is percent-encoded instead of splitting
// the OSC-7 argument. The stream is injectable so tests can assert the
// exact bytes.
function emitOsc7(stream: any, cwd: string): boolean {
  try {
    if (!stream || stream.isTTY !== true || typeof stream.write !== "function") return false;
    if (typeof cwd !== "string" || cwd.length === 0) return false;
    stream.write(`\x1b]7;${pathToFileURL(cwd).href}\x1b\\`);
    return true;
  } catch {
    return false;
  }
}

// Resolve the SessionManager class for the warp without a static package
// import (which would force every extension test double to stub a third
// line): prefer the canonical package export when the loader resolves it
// (the production Pi loader, which already resolves the sibling static
// imports from the same package), else the session instance's own
// constructor — the class that produced it, whose statics (`forkFrom`,
// `create`, `open`) are the mechanism. Null when neither is available.
async function sessionManagerClassFor(ctx: WarpContext | null | undefined) {
  try {
    const mod = await import("@earendil-works/pi-coding-agent");
    if (mod && mod.SessionManager && typeof mod.SessionManager.forkFrom === "function") {
      return mod.SessionManager;
    }
  } catch {
    // Plain-node test copies cannot resolve the package: fall through to
    // the instance constructor (the injected fake) below.
  }
  try {
    const ctor = ctx && ctx.sessionManager ? ctx.sessionManager.constructor : null;
    if (ctor && typeof ctor.forkFrom === "function") return ctor;
  } catch {
    // Unreachable: fall through to null.
  }
  return null;
}

// S4/S9: THIS session's own work — the tools it is executing, its agent-task
// counters, and its background jobs — as one answer from
// `lib/worktree/worktree-warp-busy.ts`: `busy` is true while a tool still executes, an
// agent task runs or queues, OR a job runs.
//
// The job seam is the one `session-worktree-register.js` already uses:
// `ctx.tools` names `job_list` and `ctx.executeTool` calls it. Only those two
// members are kept for a queued warp's lifetime, so a 30-minute record pins one
// host method (and a projected tool list) instead of the whole command context.
// A host without the tool answers `unknown` and blocks nothing.
function warpJobHost(ctx: WarpContext | null | undefined) {
  try {
    if (!ctx || typeof ctx.executeTool !== "function") return null;
    const tools = Array.isArray(ctx.tools) ? ctx.tools : null;
    if (tools === null) return null;
    const executeTool = ctx.executeTool;
    return {
      tools: tools.map((tool: any) => ({ name: tool && typeof tool.name === "string" ? tool.name : "" })),
      executeTool: (name: string, args: unknown) => executeTool.call(ctx, name, args),
    };
  } catch {
    return null;
  }
}

async function warpSessionActivityById(sessionId: string, host: any) {
  if (typeof sessionId !== "string" || sessionId.length === 0) return null;
  let lib = null;
  try {
    lib = libRequire("worktree-warp-busy.js");
  } catch {
    return null;
  }
  if (!lib || typeof lib.sessionActivity !== "function") return null;
  try {
    return await lib.sessionActivity({ sessionId, host: host || null });
  } catch {
    return null;
  }
}

// S3/S4 (warp-queue-boundary): the ONE line a queued warp says, anywhere a human
// reads it — the row above the editor, the transcript line, the notice — is one
// brief sentence, exactly like Pi's `Steering:` row. It comes from the module
// that produced the counters, so the row and the notice cannot drift apart, and
// a missing module falls back to the same sentence.
function warpQueuedText(name: unknown, activity: any) {
  try {
    const lib = libRequire("worktree-warp-busy.js");
    if (lib && typeof lib.queuedText === "function") return lib.queuedText(name, activity);
    if (lib && typeof lib.pendingSteeringLine === "function") return lib.pendingSteeringLine(name, activity);
  } catch {
    // fall through to the fixed sentence
  }
  return `Queued: warp ${typeof name === "string" && name.length > 0 ? name : "that checkout"} — waiting for this session's tools, agent tasks and background jobs`;
}

// S9 (warp-idle-gate): the ONE persistent row of a queued warp. It reaches the
// human through `ctx.ui.setWidget`, whose default `aboveEditor` placement the
// host mounts between the status area and the editor — the same zone, and the
// same shape (dim, one truncated line) as Pi's own `Steering:` row. That zone
// already means "standing in line for the work that is running", which is
// exactly what a queued warp is: the request waits for the tool, agent task or
// job, and the row never claims the move happened.
const WARP_STEERING_KEY = "odd-worktree-warp";
const WARP_STEERING_PLACEMENT = "aboveEditor";
// S5 (warp-queue-boundary): the durable fallback. A host that cannot paint the
// zone above the editor (`ctx.ui.setWidget` absent or throwing) gets ONE fixed
// transcript entry — the same shape Pi uses for its own `restored N messages`
// line — carrying the same one-line text, painted once per record and never a
// second line per poll.
const WARP_QUEUE_ENTRY_TYPE = "odd-worktree-warp-queue";

// One line, cut to the terminal width: the row is one row by contract, so a
// narrow terminal loses the tail (with an ellipsis) instead of wrapping into
// several. The trailing space before the ellipsis is dropped, so a cut always
// reads as one word.
function warpTruncateLine(text: string, width: number): string {
  const room = Number.isSafeInteger(width) && width > 0 ? width : 0;
  if (room === 0) return "";
  const chars = [...String(text ?? "")];
  if (chars.length <= room) return chars.join("");
  return `${chars.slice(0, room - 1).join("").replace(/\s+$/, "")}…`;
}

// The widget content: a component factory, so the row is painted dim and cut to
// the exact width the host offers instead of being wrapped by a `Text`. A theme
// that is absent or throws renders the same line unpainted rather than failing
// the render.
function warpSteeringWidget(line: string) {
  const text = String(line ?? "");
  return (tui: unknown, theme: any) => ({
    render(width: number) {
      const cut = warpTruncateLine(text, width);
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

// The paint seam the queue holds. Only the bound `setWidget` is captured — not
// the command context around it — because a pending record can live for half an
// hour and must not pin a context it no longer runs in. An empty line clears the
// widget, which the host removes without leaving a blank row behind.
//
// S5 (warp-queue-boundary): when this host offers no such seam, or the seam
// throws, the record falls back to ONE durable transcript entry instead of the
// row. The latch is per call — one painter per pending record — so the entry is
// appended once for the record, never once per poll, and the durable line can
// never be withdrawn (a record's terminal outcome clears the ROW only).
function warpSteeringPainter(ctx: WarpContext | null | undefined) {
  let ui: WarpWidgetUi | null = null;
  try {
    ui = ctx && ctx.ui && typeof ctx.ui.setWidget === "function" ? (ctx.ui as WarpWidgetUi) : null;
  } catch {
    ui = null;
  }
  const setWidget = ui !== null ? ui.setWidget : null;
  let fellBack = false;
  // S8 (warp-queue-boundary): the painter answers whether a surface ACTUALLY took
  // the line, so the queued answer never repeats a sentence the human can already
  // see. `true` means the row above the editor (or the one durable fallback
  // entry) is showing it; `false` means this request has no surface at all.
  return (line: string) => {
    const text = typeof line === "string" && line.length > 0 ? line : null;
    if (ui === null || setWidget === null) {
      if (text === null) return false;
      if (!fellBack) fellBack = warpAppendQueueEntry(text);
      return fellBack === true;
    }
    try {
      const content = text !== null ? warpSteeringWidget(text) : undefined;
      setWidget.call(ui, WARP_STEERING_KEY, content, { placement: WARP_STEERING_PLACEMENT });
      return text !== null;
    } catch {
      // A host that cannot paint here gets the durable entry below instead.
    }
    if (text === null) return false;
    if (!fellBack) fellBack = warpAppendQueueEntry(text);
    return fellBack === true;
  };
}

// The one durable line: `pi.appendEntry` plus the entry renderer registered at
// load. A host without the seam, or one that throws, simply shows nothing — the
// queue itself never depends on presentation.
function warpAppendQueueEntry(line: string): any {
  const pi = warpHandoffHost();
  if (!pi || typeof pi.appendEntry !== "function") return false;
  try {
    pi.appendEntry(WARP_QUEUE_ENTRY_TYPE, { line: String(line) });
    return true;
  } catch {
    return false;
  }
}

// The entry renderer that makes the fallback one plain, dim, width-cut line —
// the same component the row uses, so the two surfaces cannot look different.
function registerWarpQueueEntryRenderer(pi: WarpHost | null | undefined): void {
  if (typeof pi?.registerEntryRenderer !== "function") return;
  pi.registerEntryRenderer(WARP_QUEUE_ENTRY_TYPE, (entry: any, _options: any, theme: any) => {
    const line = entry && entry.data && typeof entry.data.line === "string" ? entry.data.line : "";
    return warpSteeringWidget(line)(null, theme);
  });
}

// S10: the in-flight tool counter. The host emits `tool_execution_start` /
// `tool_execution_end` for EVERY tool execution of the session — its own `bash`,
// `read` and the rest, not only this package's tools — so that pair is the
// "something is executing" fact a warp waits for. `tool_call`/`tool_result` is
// not that signal: a blocked or aborted call skips `tool_result`, while every
// finalized call still gets its `tool_execution_end`. The module counts
// top-level executions only, which is also why the queue's own `job_list` probe
// (a nested call inside a parent execution) never counts as busy.
function warpNoteToolExecution(event: unknown, ended: boolean): void {
  try {
    const lib = libRequire("worktree-warp-busy.js");
    const note = lib && (ended ? lib.noteToolEnd : lib.noteToolStart);
    if (typeof note === "function") note(event);
  } catch {
    // A host that cannot feed the counter blocks nothing.
  }
}

// The queue's in-flight counter dies with the session that saw its starts: a
// tool whose end the host could not deliver (a crash or a reload mid-call) must
// not hold a replacement session's warp.
function forgetInFlightWarpTools() {
  try {
    const lib = libRequire("worktree-warp-busy.js");
    if (lib && typeof lib.forgetInFlightTools === "function") lib.forgetInFlightTools();
  } catch {
    // A shutdown never fails on bookkeeping.
  }
}

function warpPendingRefusalText(pending: unknown, requestedName: unknown) {
  try {
    const lib = libRequire("worktree-warp-busy.js");
    if (lib && typeof lib.pendingWarpRefusalText === "function") return lib.pendingWarpRefusalText(pending, requestedName);
  } catch {
    // fall through to the fixed sentence
  }
  const named = pending && typeof (pending as { name?: unknown }).name === "string" ? (pending as { name: string }).name : "";
  const name = named.length > 0 ? named : "that checkout";
  return `a warp to ${name} is already pending for this session — it runs when this session's tools, agent tasks and background jobs finish; wait for it or let it expire`;
}

// S5: the ONE pending-warp gate. Both fronts ask it, keyed by the session id
// (falling back to the checkout the session stands in) so the tool and the
// command can never disagree about whether a warp is queued. `retry` is true
// only for the pending request's OWN re-dispatched handoff, which must not be
// refused as a second warp.
function warpPendingGate(ctx: WarpContext | null | undefined, fromCwd: any, handoff: any) {
  const empty = { key: null, pending: null, retry: false };
  let lib = null;
  try {
    lib = libRequire("worktree-warp-busy.js");
  } catch {
    return empty;
  }
  if (!lib || typeof lib.pendingKeyFor !== "function" || typeof lib.pendingWarpFor !== "function") return empty;
  let key = null;
  try {
    key = lib.pendingKeyFor({ sessionId: worktreeCloseFront().closeSessionString(ctx, "getSessionId"), root: fromCwd });
  } catch {
    return empty;
  }
  if (key === null) return empty;
  const pending = lib.pendingWarpFor(key);
  if (!pending) return { key, pending: null, retry: false };
  let retry = false;
  try {
    retry = handoff !== null
      && handoff !== undefined
      && typeof lib.sameWarpHandoff === "function"
      && lib.sameWarpHandoff(pending.handoff, handoff) === true;
  } catch {
    retry = false;
  }
  return { key, pending, retry };
}

// Hold the validated handoff as this session's one pending warp and start its
// poller, which re-dispatches the SAME token through `ctx`-free closures (a
// 30-minute queue must not pin a command context). Never throws; `ok:false`
// with `pending` means another request got there first, and `ok:false` alone
// means this process cannot hold a queue at all.
function warpQueuePending({ ctx, fromCwd, name, prepared, activity }: { ctx: WarpContext | null | undefined; fromCwd: any; name: unknown; prepared: any; activity: any }): any {
  let lib = null;
  try {
    lib = libRequire("worktree-warp-busy.js");
  } catch {
    return { ok: false };
  }
  if (!lib || typeof lib.queuePendingWarp !== "function" || typeof lib.pendingKeyFor !== "function") return { ok: false };
  const sessionId = worktreeCloseFront().closeSessionString(ctx, "getSessionId");
  const host = warpJobHost(ctx);
  let key = null;
  try {
    key = lib.pendingKeyFor({ sessionId, root: fromCwd });
  } catch {
    return { ok: false };
  }
  if (key === null) return { ok: false };
  // Only the bound notifier is captured: the queue outlives this invocation, and
  // a 30-minute record must not pin the whole command context (nor anything it
  // reaches through) just to report an expiry.
  const ui = ctx && ctx.ui && typeof ctx.ui.notify === "function" ? ctx.ui : null;
  // The persistent row (S9) is the same context's `setWidget`, bound once: the
  // queue paints it on every state change and clears it on every terminal
  // outcome. A host without the seam queues exactly as before, and falls back to
  // one durable transcript entry (S5, warp-queue-boundary).
  const paint = warpSteeringPainter(ctx);
  // S2 (warp-queue-boundary): the host's own idle state travels WITH the record,
  // so a dispatch is only ever attempted into an idle host. Only the bound seam
  // is captured; an absent, throwing or unknown answer blocks nothing.
  const isIdle = warpIdleSeam(ctx);
  try {
    return lib.queuePendingWarp({
      key,
      name,
      token: prepared.token,
      handoff: prepared.request,
      activity: activity || null,
      env: process.env,
      host,
      isIdle,
      read: () => warpSessionActivityById(sessionId, host),
      dispatch: (queuedHandoff: any) => {
        // The queue's own shape carries the acceptance stamp natively
        // (`handoffShape`), so the re-dispatched token reports the SAME one span
        // (request accepted -> the confirmation handed over, exactly as the
        // first dispatch would), never one restarted at dispatch.
        const reprepared: any = prepareWarpHandoff(queuedHandoff);
        if (!reprepared.ok) return { ok: false, error: reprepared.error };
        return dispatchWarpHandoff(reprepared);
      },
      notify: ui
        ? (text: string, level?: string) => { try { ui.notify(text, level); } catch { /* a dead UI never fails the queue */ } }
        : null,
      paint,
    });
  } catch {
    return { ok: false };
  }
}

function warpSettlePending(key: unknown): any {
  if (typeof key !== "string" || key.length === 0) return;
  try {
    const lib = libRequire("worktree-warp-busy.js");
    if (lib && typeof lib.settlePendingWarp === "function") lib.settlePendingWarp(key);
  } catch {
    // Nothing to clear without the module that holds the queue.
  }
}

function warpResumePending(key: unknown): any {
  if (typeof key !== "string" || key.length === 0) return;
  try {
    const lib = libRequire("worktree-warp-busy.js");
    if (lib && typeof lib.resumePendingWarp === "function") lib.resumePendingWarp(key);
  } catch {
    // The dispatched retry settles or expires on its own.
  }
}

// Nothing deferred survives its session: a queued warp dies with the session
// that asked for it, so no timer outlives the context it would move.
function forgetPendingWarp(ctx: WarpContext | null | undefined): void {
  try {
    const lib = libRequire("worktree-warp-busy.js");
    if (!lib || typeof lib.pendingKeyFor !== "function" || typeof lib.settlePendingWarp !== "function") return;
    const root = ctx && typeof ctx.cwd === "string" && ctx.cwd.length > 0 ? ctx.cwd : null;
    const key = lib.pendingKeyFor({ sessionId: worktreeCloseFront().closeSessionString(ctx, "getSessionId"), root });
    if (key !== null) lib.settlePendingWarp(key);
  } catch {
    // A shutdown never fails on bookkeeping.
  }
}

// S1 (warp-settle-dispatch): the host's own idle state, the busy source the
// counters cannot see. `ctx.isIdle()` is false while Pi processes an agent run,
// an automatic retry, an auto-compaction retry or a queued continuation, so a
// warp typed while the assistant is still thinking is queued like any other
// request even though no tool, task or job reports the work. Null when the
// context offers no such seam, or it throws: the decision then degrades to the
// counters alone, exactly as before.
function warpHostIdle(ctx: WarpContext | null | undefined) {
  try {
    if (ctx && typeof ctx.isIdle === "function") return ctx.isIdle() === true;
  } catch {
    // An unreadable host state blocks nothing.
  }
  return null;
}

// S2 (warp-queue-boundary): that read as a SEAM the pending record holds, so the
// poller can ask the host whether it is idle before every dispatch instead of
// only at request time. `null` when this host offers no such seam: the queue then
// behaves exactly as it does with any other unknown source and blocks nothing.
function warpIdleSeam(ctx: WarpContext | null | undefined) {
  try {
    if (!ctx || typeof ctx.isIdle !== "function") return null;
  } catch {
    return null;
  }
  return () => warpHostIdle(ctx);
}

// The COMMAND front's counters, read ONCE as they are (S2, warp-queue-order):
// a session with a tool executing, agent tasks or background jobs QUEUES the
// warp at once and is never waited on until it drains — a wait made the request
// land on the idle path afterwards, so it never queued (and never painted its
// steering row) and asked the pending-changes question again on every attempt.
//
// S1 (warp-settle-dispatch): the host's own idle state is part of that one
// answer, so a request made while `ctx.isIdle()` is false is queued too. The
// queued request's OWN re-dispatch (`hostIdle: false`) is exempt: the queue
// dispatches it into a settled host by construction, and re-reading the gate
// there could only re-queue the same move.
//
// An absent, empty or throwing session id is NOT a reason to skip the counters:
// the tool counter and the host's `job_list` belong to THIS session whatever its
// id is, and the queue is keyed for the id-less case too (`pendingKeyFor` falls
// back to the checkout the session stands in). Only the agent-task presence hash
// needs the id, and `sessionActivity` answers that source `unknown` — which
// blocks nothing — when it is missing. Null only when the module is unavailable
// (best effort, blocks nothing).
async function warpRequestActivity(ctx: WarpContext | null | undefined, options: any): Promise<any> {
  const opts = options && typeof options === "object" ? options : {};
  let lib = null;
  try {
    lib = libRequire("worktree-warp-busy.js");
  } catch {
    return null;
  }
  if (!lib || typeof lib.sessionActivity !== "function") return null;
  try {
    return await lib.sessionActivity({
      sessionId: worktreeCloseFront().closeSessionString(ctx, "getSessionId"),
      host: warpJobHost(ctx),
      hostIdle: opts.hostIdle === false ? null : warpHostIdle(ctx),
    });
  } catch {
    return null;
  }
}

function warpFail(text: string, details: any) {
  return { text, details: details || {}, isError: true };
}


// The S19 compact: exactly two ordered lines — the checkout left, then
// the checkout entered as `name · branch`. Never a paragraph dump; the
// longer explanation lives in the transition notice and the docs.
function warpCompactText(fromDesc: unknown, name: unknown, branch: unknown) {
  const from = worktreeCreateFront().warpClean(fromDesc, '(unknown checkout)');
  const toName = worktreeCreateFront().warpClean(name, 'worktree');
  const toBranch = worktreeCreateFront().warpClean(branch, '(detached)');
  return `moved: ${from}\nto: ${toName} · ${toBranch}`;
}

// The ONE agent-facing transition notice per real move (S18): a single
// line naming the new checkout. Both the fork
// and the resume path send exactly this through withSession; already-there
// warps, cancelled switches (the host never runs withSession for those)
// and refusals never reach it.
function warpNoticeText(targetCwd: unknown, branch: unknown) {
  const to = worktreeCreateFront().warpClean(targetCwd, '(unknown checkout)');
  const cleanBranch = worktreeCreateFront().warpClean(branch, '(detached)');
  return `Worktree warp: now in ${to} (branch '${cleanBranch}').`;
}

// S1 (warp-empty-session): what an EMPTY session's warp reports. It names
// WHERE the session now is and never a move: nothing was carried, so the
// `moved:`/`to:` compact — and the card that accompanies it — would claim a
// transition that did not happen.
function warpEmptyText(name: unknown, targetCwd: unknown) {
  const toName = worktreeCreateFront().warpClean(name, 'worktree');
  const to = worktreeCreateFront().warpClean(targetCwd, '(unknown checkout)');
  return `worktree warp: ${toName} (empty session, nothing to carry; now at ${to})`;
}

// Deepest live checkout containing a cwd, by resolved identity — the one
// rule the listing, the selector title and the already-there check share.
// `extraIds` lets the already-there check keep its target-cwd candidate
// without a second notion of containment.
function warpDeepestContaining(sessionId: any, ids: any) {
  if (sessionId === null) return null;
  let active = null;
  for (const id of ids || []) {
    if (typeof id !== 'string' || id.length === 0) continue;
    if (sessionId === id || sessionId.startsWith(id + path.sep)) {
      if (active === null || id.length > active.length) active = id;
    }
  }
  return active;
}

function warpLiveIdentities(live: any, repoRoot: unknown) {
  const ids: string[] = [];
  for (const entry of live || []) {
    if (!entry || typeof entry.path !== 'string' || entry.path.length === 0) continue;
    const st = checkoutState(entry.path, repoRoot);
    const id = st.real !== null ? st.real : st.absolute;
    if (id !== null && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function warpSessionIdentity(fromCwd: unknown, repoRoot: unknown) {
  const sessionState = checkoutState(fromCwd, repoRoot);
  return sessionState.real !== null ? sessionState.real : sessionState.absolute;
}

// Current branch/head for a checkout identity from git's live listing
// (S39): the registry row keeps name/branch as recorded at creation time,
// so the warp and the listing print the CURRENT branch from git instead.
// Returns the live branch string, or null when git names no such checkout
// (the caller then falls back to the registry field).
function warpLiveBranchFor(targetCwd: unknown, live: any, repoRoot: unknown) {
  try {
    if (typeof targetCwd !== "string" || targetCwd.length === 0) return null;
    for (const entry of live || []) {
      if (!entry || typeof entry.path !== "string" || entry.path.length === 0) continue;
      const st = checkoutState(entry.path, repoRoot);
      const id = st.real !== null ? st.real : st.absolute;
      if (id !== null && id === targetCwd) {
        if (typeof entry.branch === "string" && entry.branch.length > 0) return entry.branch;
        return null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

// `name · branch` for a checkout identity, or null when the session sits
// outside every known checkout (the caller then prints the raw path).
function warpDescribeCheckout(identity: any, git: any, live: any, repoRoot: any, principal: any) {
  try {
    if (identity === null) return null;
    if (principal && typeof principal.path === 'string' && principal.path.length > 0) {
      const st = checkoutState(principal.path, repoRoot);
      const id = st.real !== null ? st.real : st.absolute;
      if (id !== null && id === identity) {
        return `principal · ${worktreeCreateFront().warpClean(principal.branch, '(detached)')}`;
      }
    }
    for (const entry of live || []) {
      if (!entry || typeof entry.path !== 'string' || entry.path.length === 0) continue;
      const st = checkoutState(entry.path, repoRoot);
      const id = st.real !== null ? st.real : st.absolute;
      if (id === identity) {
        const slug = worktreeCloseFront().slugOf(git, entry.branch);
        return `${worktreeCreateFront().warpClean(slug || 'worktree', 'worktree')} · ${worktreeCreateFront().warpClean(entry.branch || '(detached)', '(detached)')}`;
      }
    }
  } catch {
    return null;
  }
  return null;
}

// The S42 source name: the checkout's name only — `principal` for the
// principal checkout, the flattened slug for a worktree — or null when the
// session sits outside every known checkout (the caller then falls back to
// the fromDesc text). Parallel to warpDescribeCheckout, which keeps the
// `name · branch` form the agent text prints; the card reads this field
// for its names-only `moved:` row.
function warpDescribeName(identity: any, git: any, live: any, repoRoot: any, principal: any) {
  try {
    if (identity === null) return null;
    if (principal && typeof principal.path === 'string' && principal.path.length > 0) {
      const st = checkoutState(principal.path, repoRoot);
      const id = st.real !== null ? st.real : st.absolute;
      if (id !== null && id === identity) return 'principal';
    }
    for (const entry of live || []) {
      if (!entry || typeof entry.path !== 'string' || entry.path.length === 0) continue;
      const st = checkoutState(entry.path, repoRoot);
      const id = st.real !== null ? st.real : st.absolute;
      if (id === identity) {
        const slug = worktreeCloseFront().slugOf(git, entry.branch);
        return worktreeCreateFront().warpClean(slug || 'worktree', 'worktree');
      }
    }
  } catch {
    return null;
  }
  return null;
}

// True when the target session already carries this exact transition
// record (S18): the fork path then skips a duplicate appendCustomEntry,
// so the custom-entry sequence never accumulates one paragraph per warp.
// Unreadable entries read as absent — the record is history and is never
// silently dropped when it cannot be inspected.
function warpTransitionRecorded(target: any, fromCwd: any, targetCwd: any) {
  try {
    const carried = target && typeof target.getEntries === 'function' ? target.getEntries() : undefined;
    if (!Array.isArray(carried)) return false;
    return carried.some((entry) => entry && entry.type === 'custom'
      && entry.customType === 'worktree-warp' && entry.data
      && entry.data.from === fromCwd && entry.data.to === targetCwd);
  } catch {
    return false;
  }
}

// Core of the `warp` verb. Exported for unit tests, which inject a fake
// SessionManager class plus a fake OSC stream through `opts` and drive a
// fake command context (`waitForIdle`, `sessionManager` with
// `getSessionFile`/`getLeafId`/`getEntries`/`getSessionDir`,
// `switchSession`, `ui.setStatus`, `cwd`); the registered command calls
// it with the live Pi context and notifies the returned text.
//
// Mechanism (S23): `await ctx.waitForIdle()`; capture
// `{file: getSessionFile(), leaf: getLeafId(), cwd: ctx.cwd, sessionDir}`
// and refuse when there is no persisted session; `SessionManager.forkFrom`
// (or, for a session Pi has not written to disk yet — brand-new, living
// only in memory — clone the in-memory entries into a session allocated
// for the target cwd via `SessionManager.create` + `open`); `branch(leaf)`
// (or `resetLeaf()` when there is no leaf) plus one `appendCustomEntry`
// transition record naming both cwds; then
// `ctx.switchSession(targetFile, { withSession: r => r.ui.setStatus(...)
// + r.sendMessage(..., {triggerTurn: false}) })`, whose message names the
// new checkout. `cancelled` is a real outcome: it removes the target session file,
// reports it, and changes nothing else. S17: at
// most ONE fork per checkout — a checkout with a usable recorded session
// resumes that same file with a plain `switchSession` (no fork, no
// branch/append bookkeeping); only a missing, corrupt, or stale record
// forks once and overwrites the record, principal included.
// S61 pending-changes guard: when the source checkout holds uncommitted
// changes, the warp asks whether to copy them into the destination
// checkout (YES COPY / NO COPY), while Esc/Ctrl+C cancels the warp with
// no switch and no mutation. The built-in boolean confirm collapses No
// and Esc, so the choice rides the existing custom inline single-select
// (lib/worktree/warp-create-picker.ts), never an invented API. A clean checkout
// never prompts; a summary failure degrades to an ordinary warp (no
// copy) instead of blocking the scripted path. Copying uses the shared
// lib/worktree/worktree-changes.ts transfer (snapshot preflight, destination
// overlap rejects with zero mutation, dry-run patch validation).
let warpDirtyAsker: ((ctx: WarpContext | null | undefined, summaryLine: string) => Promise<unknown>) | null = null;
function setWarpDirtyAsker(asker: any) {
  warpDirtyAsker = asker;
}
// Returns 'yes' | 'no' | null (null = cancel). Never throws: any UI
// failure reads as cancel (no switch, no mutation).
async function askWarpDirtyChoice(ctx: WarpContext | null | undefined, summaryLine: string, opts?: any): Promise<any> {
  if (typeof warpDirtyAsker === 'function') {
    try {
      const value = await warpDirtyAsker(ctx, summaryLine);
      if (value === 'yes' || value === 'no' || value === null) return value;
      return null;
    } catch {
      return null;
    }
  }
  if (ctx && ctx.ui && typeof ctx.ui.custom === 'function') {
    let helpers = null;
    try {
      helpers = await warpTuiLoader();
    } catch {
      helpers = null;
    }
    let pickerLib = null;
    try {
      pickerLib = libRequire('warp-create-picker.js');
    } catch {
      pickerLib = null;
    }
    if (pickerLib && typeof pickerLib.createSingleSelect === 'function') {
      let out: any;
      try {
        out = await ctx.ui.custom(
          (hostTui: any, theme: any, _keybindings: unknown, done: (value?: unknown) => void) => pickerLib.createSingleSelect({
            title: `Uncommitted changes: ${summaryLine}. Copy to the destination checkout?`,
            // S11 (T8, warp-queue-boundary): the ONE question that writes files
            // into another checkout opens on the NON-destructive answer (`NO
            // COPY`) and drops every input event inside a short grace window, so
            // a buffered or double-tapped Enter — the one that submitted the
            // command, or one meant for a queued message — cannot answer a
            // question the human never saw. Both fronts that ask it (the /warp
            // front and the create flow) reach THIS ONE mount, so the wiring
            // lives in the picker lib and is read, never restated here. The
            // visible item order is unchanged.
            ...pickerLib.copyQuestionOptions(),
            helpers,
            hostTui,
            theme,
            showTab: false,
            confirmLabel: 'choose',
            rowsAvailable: () => {
              try {
                const rows = hostTui && hostTui.terminal ? hostTui.terminal.rows : undefined;
                if (Number.isFinite(rows) && rows > 0) return rows;
              } catch {
                // A hostile host object never breaks the prompt.
              }
              return 24;
            },
            done,
          }),
        );
      } catch {
        return null;
      }
      if (out === null || out === undefined) return null;
      if (typeof out === 'string') {
        if (out === 'YES COPY') return 'yes';
        if (out === 'NO COPY') return 'no';
      }
      return null;
    }
  }
  // No custom UI (scripted/headless path): ordinary warp, no copy.
  return 'no';
}
// S61 source-dirty gate shared by the warp command: the answer the human gave at
// REQUEST time is applied here (S1, warp-queue-order), so this path never asks
// the question a second time. A `none` selection copies nothing. Returns
// {ok:true, copied} or {error} to refuse with no switch. Never throws.
async function warpCopyRequestedChanges({ git, fromCheckout, targetCwd, changes }: { git: any; fromCheckout: string; targetCwd: string; changes: any }): Promise<any> {
  if (!changes || changes.mode === 'none') return { ok: true, copied: null };
  let changesLib = null;
  try {
    changesLib = libRequire('worktree-changes.js');
  } catch (err) {
    return { ok: true, copied: null };
  }
  let copied;
  try {
    copied = await changesLib.copyChanges(
      {
        from: fromCheckout,
        to: targetCwd,
        selectMode: changes.mode,
        ...(changes.mode === 'paths' ? { selection: changes.paths } : {}),
      },
      { git },
    );
  } catch (err) {
    return { error: `cannot copy changes: ${(err && (err as { message?: unknown }).message) || err} (nothing was warped)` };
  }
  if (!copied || copied.ok !== true) {
    return { error: `${(copied && copied.error) || 'cannot copy changes'} (nothing was warped)` };
  }
  return { ok: true, copied };
}
// S5: the change selection a warp carries, asked ONCE at REQUEST time (S1,
// warp-queue-order) — before the busy decision, so a queued request asks now
// instead of after the session drains, and the immediate move applies the same
// answer instead of asking again. The answer travels in the queued token and
// the copy itself still runs at move time. Cancelling queues nothing. Never
// throws.
async function warpRequestChangesSelection({ ctx, git, fromCheckout, skipPrompt, options }: { ctx: WarpContext | null | undefined; git: any; fromCheckout: string; skipPrompt?: unknown; options?: any }): Promise<any> {
  const none = { ok: true, changes: { mode: 'none', paths: [] } };
  if (skipPrompt === true) return none;
  let changesLib = null;
  try {
    changesLib = libRequire('worktree-changes.js');
  } catch {
    return none;
  }
  let summary;
  try {
    summary = await changesLib.summarizeChanges(fromCheckout, { git });
  } catch {
    return none;
  }
  if (!summary || summary.ok !== true || summary.files === 0) return none;
  const summaryLine = `${summary.files} file${summary.files === 1 ? '' : 's'}, +${summary.added}/-${summary.deleted}`;
  const choice = await askWarpDirtyChoice(ctx, summaryLine, options);
  if (choice === null) return { cancelled: true };
  return choice === 'yes'
    ? { ok: true, changes: { mode: 'all', paths: [] } }
    : none;
}

// S5: the ONE warp gate every front shares (the tool's queued handoff, a typed
// `/warp <name>`, the selector pick and a create's follow-up warp). While a
// pending warp exists, a SECOND request is refused here — it queues nothing,
// switches nothing and never touches the pending request. The pending retry is
// recognised by its own handoff, so the re-dispatched `/warp @<token>` runs, and
// every terminal outcome (moved, refused, cancelled) clears the record so a
// later warp is accepted again. A retry that finds the counters busy again
// resumes the queue instead of settling it.
async function executeWorktreeWarp(rawName: unknown, ctx: WarpContext | null | undefined, opts?: any): Promise<any> {
  const options = opts || {};
  const gate = warpPendingGate(ctx, toolCwd(ctx), normalizeWarpHandoff(options.handoff));
  if (gate.pending && gate.retry !== true) {
    return warpFail(`worktree warp: ${warpPendingRefusalText(gate.pending, rawName)}`, {
      name: typeof rawName === "string" ? rawName.trim() : "",
      alreadyThere: false, cancelled: false, pending: true,
    });
  }
  const out = await performWorktreeWarp(rawName, ctx, options, gate.retry === true);
  if (out && out.stillQueued === true) {
    if (gate.pending && gate.key !== null) warpResumePending(gate.key);
    return out;
  }
  if (gate.key !== null) warpSettlePending(gate.key);
  return out;
}

async function performWorktreeWarp(rawName: unknown, ctx: WarpContext | null | undefined, opts: any, retry?: unknown): Promise<any> {
  const options = opts || {};
  const git = libRequire("worktree-git.js");
  const registry = libRequire("worktree-registry.js");
  // A handoff (queued by this session's own pending warp) names the checkout it
  // resolved, so this invocation never re-picks a destination: it re-checks
  // that the very same live checkout is still the one the name resolves to
  // and refuses otherwise. An ordinary invocation (a human typing
  // `/warp <name>`) carries none.
  const handoff = normalizeWarpHandoff(options.handoff);
  // The span this warp's confirmation reports starts HERE: when its request was
  // accepted. A queued handoff carries that moment in its token, so the wait it
  // spent queued belongs to the same one real span instead of restarting at
  // dispatch. Measured once, reported in the message details — never at render.
  const requestedAt = warpRequestStart(options, handoff);
  // A create from the SAME flow already asked the pending-changes question and
  // applied the answer, so this move reuses that answer instead of asking the
  // same question twice: nothing is copied here (a second copy would be refused
  // by the destination as an overlap) and nothing is asked. Only the flow that
  // owns the answer sets it, and only for the checkout that create made.
  const skipDirtyPrompt = options.skipDirtyPrompt === true;
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (name === "") {
    return warpFail(
      "worktree warp needs a name: use /warp <name> (the flattened branch slug, or principal)",
      { name, alreadyThere: false, cancelled: false },
    );
  }
  if (!ctx || typeof ctx.waitForIdle !== "function" || typeof ctx.switchSession !== "function") {
    return warpFail(
      "worktree warp is only available as a session command: run /warp <name> from a Pi session",
      { name, alreadyThere: false, cancelled: false },
    );
  }
  const fromCwd = typeof ctx.cwd === "string" && ctx.cwd.length > 0 ? ctx.cwd : process.cwd();
  // S21: the same awaited preflight reads as the tool, so a slow repository
  // never freezes the session that is being moved.
  const runAsync = libRunner(git);
  let repo;
  try {
    repo = await git.repoIdentityAsync(fromCwd, { runAsync });
  } catch (err) {
    return warpFail(`worktree warp: not a git repository: ${fromCwd}`, { name, alreadyThere: false, cancelled: false });
  }
  let live;
  try {
    live = await git.listWorktreesAsync(repo.root, { runAsync });
  } catch (err) {
    return warpFail(`worktree warp: cannot list worktrees: ${(err && (err as { message?: unknown }).message) || err}`, { name, alreadyThere: false, cancelled: false });
  }
  // S3: the name resolves against Git's listing. There is no stored row, so a live
  // checkout is warpable the moment it exists and one Git no longer lists is not.
  const read = { ok: true, worktrees: registry.checkoutRows(live) };
  // S14: this fresh scan is the warp-time discovery refresh.
  noteWarpDiscovery(repo.root, live);
  // The SAME resolver as close-by-name (S14: the warp allows a lone
  // unregistered match): unknown or ambiguous fails closed.
  const resolved = worktreeCloseFront().resolveCheckoutByName(name, git, read, worktreeCloseFront().principalForName(git, repo.root, repo, live), live, repo.root, { allowUnregistered: true });
  if (!resolved.ok) {
    return warpFail(`worktree warp: ${resolved.error}`, { name, alreadyThere: false, cancelled: false, candidates: resolved.candidates });
  }
  // Normalize the target cwd through the one liveness predicate (a row
  // reaching the checkout through a symlink warps to the real checkout).
  // S39 fail-closed: the target must exist as a directory AND still be a
  // checkout of this repository in git's listing — no fork, no notice,
  // no record write when it is missing or foreign.
  const targetState = checkoutState(resolved.path, repo.root);
  const targetCwd = targetState.real !== null ? targetState.real
    : targetState.absolute !== null ? targetState.absolute
    : path.resolve(resolved.path);
  if (!targetState.exists || !targetState.isDirectory || !worktreeCloseFront().liveIdentities(live, repo.root).has(targetCwd)) {
    return warpFail(
      `worktree warp: no live checkout for "${name}" at ${targetCwd}: the path is missing or is not a checkout of this repository; run 'git worktree list' to see the live checkouts`,
      { name, alreadyThere: false, cancelled: false },
    );
  }
  // Handoff drift, refuse-don't-guess (never applied to a human invocation):
  // the destination must still be the checkout the tool resolved, and the
  // session must still sit where the tool left it. Either mismatch means the
  // tree moved between the queue and this turn, so the move the agent was
  // promised is no longer the move this command would perform.
  if (handoff) {
    const handoffState = checkoutState(handoff.target, repo.root);
    const handoffId = handoffState.real !== null ? handoffState.real : handoffState.absolute;
    if (handoffId === null || handoffId !== targetCwd) {
      return warpFail(
        `worktree warp: the checkout for "${name}" changed since the handoff was queued; warp again`,
        { name, alreadyThere: false, cancelled: false },
      );
    }
    const sessionState = checkoutState(fromCwd, repo.root);
    const sessionRoot = sessionState.real !== null ? sessionState.real : sessionState.absolute;
    const handoffSource = checkoutState(handoff.from, repo.root);
    const sourceRoot = handoffSource.real !== null ? handoffSource.real : handoffSource.absolute;
    if (sessionRoot === null || sourceRoot === null || sessionRoot !== sourceRoot) {
      return warpFail(
        "worktree warp: the session moved since the handoff was queued; warp again",
        { name, alreadyThere: false, cancelled: false },
      );
    }
  }
  // S39 current branch: the registry row keeps the branch recorded at
  // creation time, so the warp shows the checkout's CURRENT branch from
  // git (the registry field is the fallback only). Sole claimants refresh;
  // shared checkouts keep the resolved row so the ambiguity keeps resolving.
  // The principal keeps its reserved name whatever the default branch is.
  const liveBranch = (worktreeCloseFront().registryClaimCounts(read.worktrees, repo.root).get(targetCwd) || 0) <= 1
    ? warpLiveBranchFor(targetCwd, live, repo.root)
    : null;
  let displayName = resolved.name;
  let displayBranch = resolved.branch;
  if (typeof liveBranch === "string" && liveBranch.length > 0) {
    displayBranch = liveBranch;
    if (resolved.kind !== "principal") {
      const liveSlug = worktreeCloseFront().slugOf(git, liveBranch);
      if (liveSlug !== null) displayName = liveSlug;
    }
  }
  // Warping to the checkout the session already runs in reports that and
  // changes nothing: no fork, no switch, no OSC-7. "Already there" is the
  // DEEPEST live checkout containing the session, the rule the listing
  // already uses: a session inside a nested worktree under the principal
  // is not in the principal, while a session in a subdirectory of the
  // target is in the target.
  const sessionId = warpSessionIdentity(fromCwd, repo.root);
  const sessionCheckout = warpDeepestContaining(sessionId, [targetCwd, ...warpLiveIdentities(live, repo.root)]);
  if (sessionCheckout !== null && sessionCheckout === targetCwd) {
    return {
      text: `worktree warp: ${name} (already there)`,
      details: { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: true, cancelled: false },
    };
  }
  // S61: the source checkout's pending changes gate. The destination is
  // resolved and verified above; a dirty source asks YES COPY / NO COPY
  // (Esc/Ctrl+C cancels with no switch), a clean source warps silently.
  // The source is the deepest live checkout containing the session (the
  // same rule the already-there check uses); outside every checkout the
  // session cwd itself is summarized.
  //
  // A HANDOFF never asks: the queue already validated the
  // requested selection and an interactive picker fired from a queued command
  // would block the move on a prompt nobody asked for. It carries the selection
  // in its token instead, and the copy happens HERE — after every refusal check
  // above and before the switch — so a handoff refused for decode, drift or a
  // selection it cannot match mutates nothing. What the copy CANNOT promise is
  // that the switch then succeeds: a host that cancels or throws after the copy
  // leaves real files in the destination, which is why every later failure goes
  // through `failAfterCopy` (below) and why a retry must prove the copied state
  // byte for byte before it skips anything.
  const dirtyFrom = warpDeepestContaining(sessionId, warpLiveIdentities(live, repo.root)) || fromCwd;
  // S1 (warp-queue-order): the pending-changes question is answered HERE, at
  // REQUEST time and before the busy decision, so a request that will be queued
  // asks ONCE now instead of after the session drains — and the immediate move
  // below applies the very same answer instead of asking it again. A handoff (a
  // queued request's own re-dispatch) never asks: it already carries the answer
  // it was queued with.
  let requestChanges = { mode: 'none', paths: [] };
  if (!handoff) {
    const requestSelection = await warpRequestChangesSelection({
      ctx, git, fromCheckout: dirtyFrom, skipPrompt: skipDirtyPrompt, options: opts,
    });
    if (requestSelection.cancelled === true) {
      return warpFail(
        `worktree warp: ${name} cancelled (the session stays in ${fromCwd})`,
        { name, alreadyThere: false, cancelled: true },
      );
    }
    requestChanges = requestSelection.changes;
  }
  // S2: the counters decide queue-vs-move AS THEY ARE, read once. Nothing here
  // waits for this session's tools, agent tasks or jobs to drain: a request that
  // waited found the session idle afterwards and took the move path, so it never
  // queued, never painted the steering row and asked the copy question again on
  // every attempt. A store that is absent or unreadable blocks nothing. S1: the
  // host's own idle state is part of that answer, so a request made mid-run is
  // queued and the host wait below is never reached.
  const sessionLoad = await warpRequestActivity(ctx, { hostIdle: retry !== true });
  // S5: the QUEUED warp. This session still reports a tool executing, running or
  // queued agent tasks, or an active job, so nothing switches: the request is
  // validated and kept as this session's one pending warp, and
  // lib/worktree/worktree-warp-busy.ts re-dispatches the SAME handoff once the counters
  // drain. What this returns says queued, never moved, and says plainly what it
  // is waiting for.
  if (sessionLoad && sessionLoad.busy === true) {
    const queuedChanges = handoff ? handoff.changes : requestChanges;
    const queuedHandoff = prepareWarpHandoff({
      name: displayName,
      target: targetCwd,
      from: fromCwd,
      branch: displayBranch,
      changes: queuedChanges,
      // The request was accepted a moment ago (or, on a re-queue, when it was
      // FIRST accepted): the token keeps that one start across the wait.
      requestedAt,
    });
    if (!queuedHandoff.ok) {
      return warpFail(`worktree warp: ${(queuedHandoff as any).error}`, { name, alreadyThere: false, cancelled: false });
    }
    const queued = warpQueuePending({ ctx, fromCwd, name: displayName, prepared: queuedHandoff, activity: sessionLoad });
    // S3/S4 (warp-queue-boundary): ONE brief sentence, exactly the row above the
    // editor — no `queue:` caveat row, no `;`-joined notice, no path dump. The
    // unknown-job disclosure lives in the expiry notice alone.
    const queuedLine = warpQueuedText(displayName, sessionLoad);
    if (!queued.ok && queued.pending) {
      // This IS the pending retry and the workloads filled up again: keep the
      // queue (the wrapper resumes its poller) instead of refusing our own move.
      if (retry === true) {
        return {
          text: queuedLine,
          details: {
            name: displayName, path: targetCwd, branch: displayBranch, kind: resolved.kind,
            alreadyThere: false, cancelled: false, busy: true, queued: true, pending: true,
          },
          stillQueued: true,
        };
      }
      return warpFail(`worktree warp: ${warpPendingRefusalText(queued.pending, name)}`, {
        name, alreadyThere: false, cancelled: false, pending: true,
      });
    }
    if (!queued.ok) {
      return warpFail(
        "worktree warp: this session still has a tool executing, agent tasks or background jobs and this host cannot hold a queued warp; nothing moved — warp again when they finish",
        { name, alreadyThere: false, cancelled: false, busy: true },
      );
    }
    // S8 (warp-queue-boundary): ONE surface per request. The row above the editor
    // — or its one durable fallback entry — already carries this sentence, so a
    // request whose line was shown prints nothing here: no second copy in the
    // chat. Only a host with no surface at all (no row, no entry) gets the one
    // notice, because otherwise the human would never learn the request is
    // queued. The result object still carries the line either way.
    if (!handoff && queued.painted !== true && ctx && ctx.ui && typeof ctx.ui.notify === "function") {
      try {
        ctx.ui.notify(queuedLine, "info");
      } catch {
        // A dead UI never fails the queue.
      }
    }
    return {
      text: queuedLine,
      details: {
        name: displayName, path: targetCwd, branch: displayBranch, kind: resolved.kind,
        alreadyThere: false, cancelled: false, busy: true, queued: true, pending: true,
        expiresAt: queued.pending ? queued.pending.expiresAt : null,
      },
      stillQueued: true,
    };
  }
  // The host's own idle wait belongs to the MOVE, never to the request: Pi runs
  // an extension command the moment it is typed, even while the agent is
  // streaming, so a warp requested mid-turn must ask its question, read the
  // counters and QUEUE before anything waits — otherwise the wait parks the
  // whole request until the turn ends and the human sees the question only at
  // idle, with no steering row in between.
  await ctx.waitForIdle();
  // A handoff copy that has landed in the destination is REAL state. It is never
  // rolled back automatically — deleting or reverting files nobody authorized us
  // to touch is exactly the destructive guess this path refuses — so every
  // failure after it names the destination, the copied files and the recovery.
  // `skipped` marks the retry that PROVED the destination already holds exactly
  // those bytes, so the wording says "already holds" instead of "copied now".
  let handoffCopy: any = null;
  // S9 (warp-queue-boundary): a handoff copy the destination REFUSED without
  // writing anything. The move goes ahead without it, so this holds the one line
  // that says what could not be carried — never an error, never a second
  // paragraph.
  let copyRefused: any = null;
  const handoffCopyDetails = () => (handoffCopy
    ? {
      copyDestination: targetCwd,
      copiedFiles: (handoffCopy.copied || []).slice(),
      ...(handoffCopy.skipped === true ? { copyAlreadyPresent: true } : {}),
    }
    : copyRefused
      ? { copyDestination: targetCwd, copiedFiles: [], copyRefused: copyRefused.line }
      : {});
  // What the moved result says: the move's own compact, plus the one disclosure
  // line when the carry-copy never happened. One line, no log.
  const movedText = (text: string) => (copyRefused ? `${text}\n${copyRefused.line}` : text);
  const handoffCopyLanding = () => {
    const summary = warpCopyFilesSummary(handoffCopy && handoffCopy.copied);
    return handoffCopy && handoffCopy.skipped === true
      ? `${targetCwd} already holds the requested changes (${summary.line}, proved byte for byte from an earlier attempt)`
      : `copied into ${targetCwd} before the move failed: ${summary.line}`;
  };
  const failAfterCopy = (text: string, details: any) => {
    if (!handoffCopy) return warpFail(text, details);
    // Two tails, because the two states are not the same: a copy this attempt
    // made is REAL new state, while a skipped copy means the destination already
    // held it and this attempt changed nothing there.
    const tail = handoffCopy.skipped === true
      ? `nothing was overwritten: ${worktreeCreateFront().warpClean(dirtyFrom, 'the source checkout')} keeps its pending work and ${targetCwd} keeps the copy it already held\n`
        + `recovery: this attempt changed nothing in ${targetCwd}; warp again (the same byte-for-byte proof runs first), or warp again without changes to leave it as it is`
      : `nothing was rolled back: ${worktreeCreateFront().warpClean(dirtyFrom, 'the source checkout')} keeps its pending work and ${targetCwd} keeps its copy\n`
        + 'recovery: warp again with the same changes (a copy the destination already holds byte for byte is skipped, never duplicated), or commit or revert those files in the destination and warp again, or warp again without changes to leave the copy in place';
    return warpFail(`${text}\n\n${handoffCopyLanding()}\n${tail}`, { ...details, ...handoffCopyDetails() });
  };
  if (!handoff) {
    // S1: apply the answer the human already gave at request time. No question
    // is asked here — asking it once per request is the point.
    const dirtyGate = await warpCopyRequestedChanges({
      git, fromCheckout: dirtyFrom, targetCwd, changes: requestChanges,
    });
    if (dirtyGate && typeof dirtyGate.error === 'string') {
      return warpFail(dirtyGate.error, { name, alreadyThere: false, cancelled: false });
    }
  } else if (handoff.changes && handoff.changes.mode !== 'none') {
    const copyGate = await warpHandoffCopyChanges({
      git, fromCheckout: dirtyFrom, targetCwd, changes: handoff.changes,
    });
    if (copyGate && copyGate.ok === true) {
      handoffCopy = copyGate.copied && Array.isArray(copyGate.copied.copied) && copyGate.copied.copied.length > 0
        ? { copied: copyGate.copied.copied.slice(), skipped: false }
        : null;
    } else {
      // The copy refused. One benign cause: an EARLIER attempt already copied
      // exactly this content and the move failed afterwards (the host cancelled
      // or threw the switch). Prove that state byte for byte and skip the copy
      // only then. One refusal is not a failure at all (S9, warp-queue-boundary):
      // the one that proves nothing landed, because the destination is then
      // untouched and the human asked to move. Everything else fails closed with
      // the concrete recovery, never guessing and never overwriting what the
      // destination holds.
      const proof = await warpHandoffCopyAlreadyApplied({
        git, fromCheckout: dirtyFrom, targetCwd, changes: handoff.changes,
      });
      if (proof.ok === true && proof.applied === true) {
        handoffCopy = { copied: proof.identical.slice(), skipped: true };
      } else if (warpCopyRefusedWithoutWriting(copyGate)) {
        // S9 (warp-queue-boundary): the copy refused and PROVED nothing landed —
        // the destination is untouched, so moving on is always safe. The human
        // asked to move, so the move happens WITHOUT the copy, overwriting
        // nothing, and says so in one line naming the copies it could not carry.
        // A refusal is disclosed, never silently dropped and never turned into a
        // failed warp. A copy that DID land anything is the next branches' hard
        // failure, because that is real state.
        copyRefused = {
          line: warpCopyRefusedText(proof.ok === true
            ? [...proof.identical, ...proof.differing, ...proof.unreadable]
            : []),
        };
      } else if (proof.ok === true) {
        // Nothing was proven byte for byte, so the copy is NOT skipped. The
        // message says what the destination actually holds — and, separately,
        // which selected files could not be READ, since an unreadable file is
        // not evidence of an absent one. The first line is the copy's own error,
        // which counts any file that DID land (a copy can fail partway), so the
        // safety line below is chosen by that evidence and never promises
        // "nothing was written" while the destination holds files this attempt
        // put there.
        const held = proof.identical.length > 0
          ? `${targetCwd} now holds ${warpCopyFilesSummary(proof.identical).line}; `
          : '';
        const problems = [];
        if (proof.differing.length > 0) {
          problems.push(`${proof.differing.join(', ')} ${proof.differing.length === 1 ? 'does' : 'do'} not match the source byte for byte`);
        }
        if (proof.unreadable.length > 0) {
          problems.push(`${proof.unreadable.join(', ')} could not be read (a permission error, an unsafe file type or a path outside the checkout)`);
        }
        return warpFail(
          `worktree warp: ${copyGate.error}\n\n${held}${problems.join(', and ')}; the copy cannot be skipped\n`
          // The safety sentence is EVIDENCE-BASED, never a blanket promise. A copy
          // can fail PARTWAY: the error above counts the files that landed, and
          // those files really are in the destination now, so the refusal may
          // never claim an unqualified "nothing was overwritten". The scope is
          // named instead — nothing BEYOND the files just listed — which stays
          // true for a full refusal and for a partial copy alike.
          + (proof.identical.length === 0
            ? 'nothing was rolled back and nothing was overwritten\n'
            : 'nothing was rolled back and nothing was overwritten beyond the files listed above\n')
          + `recovery: warp again without changes to leave the destination as it is, or reconcile those files in ${targetCwd} (commit or revert them) and warp again with the same changes`,
          {
            name, alreadyThere: false, cancelled: false,
            copyDestination: targetCwd, copiedFiles: proof.identical.slice(),
          },
        );
      } else {
        return warpFail(`worktree warp: ${copyGate.error}`, { name, alreadyThere: false, cancelled: false });
      }
    }
  }
  // The S19 compact both success paths report: the checkout left, then
  // the checkout entered. One builder, so fork and resume never diverge.
  // fromDesc keeps the `name · branch` form the agent text prints; fromName
  // carries the source worktree's name alone for the card's S42 `moved:` row.
  const sourceCheckout = warpDeepestContaining(sessionId, warpLiveIdentities(live, repo.root));
  const principalCheckout = worktreeCloseFront().principalForName(git, repo.root, repo, live);
  const fromDesc = warpDescribeCheckout(
    sourceCheckout,
    git, live, repo.root, principalCheckout,
  ) || fromCwd;
  const fromName = warpDescribeName(sourceCheckout, git, live, repo.root, principalCheckout)
    || worktreeCreateFront().warpClean(fromDesc, '(unknown checkout)');
  const moveText = warpCompactText(fromDesc, displayName, displayBranch);
  // The notice the switched-to session delivers on a FORK: the new fork
  // carries the session's work into a new checkout. One closure, one short
  // notice — never a repeated paragraph (S18). Resumes send nothing (R2):
  // the recorded session already carries its notice, so re-entering must
  // not append another copy; the resume path below only updates status.
  //
  // A HANDOFF always continues (S49): the agent queued a move and stopped
  // waiting for it, so the switched-to session must both confirm the move
  // and start the turn that keeps working in the new checkout — on the fork
  // AND on the resume path, which is silent for a human.
  const warpNotice = warpNoticeText(targetCwd, displayBranch);
  const warpHandoffNotice = `${warpNotice} Continue the task from here.`;
  const warpConfirm = async (r: any, content: any, triggerTurn: boolean) => {
    try {
      r.ui.setStatus("worktree", `${displayName} (${targetCwd})`);
    } catch {
      // Status is cosmetic; the notice below is not.
    }
    // The real span this confirmation reports, and exactly where it ENDS.
    //
    // The installed host applies the new session, awaits this callback, and only
    // then returns from `switchSession`
    // (`core/agent-session-runtime.js`: `apply(...)`,
    // `finishSessionReplacement(options?.withSession)`, `return { cancelled:
    // false }`). The number must travel in the message this callback sends, so
    // the last instant THIS code can observe it is here: immediately before the
    // card is handed over. Both the callback's own final await and the host's
    // return happen AFTER this read, so they are NOT in the number — the label
    // ends at the hand-off, not at the switch's return. Never re-measured, never
    // clamped: a pair that does not form a span sends none at all.
    const elapsedMs = warpMeasuredSpan(requestedAt, warpNow(options));
    await r.sendMessage({
      customType: "worktree-warp",
      content,
      display: true,
      // S20: the card renderer reads the compact rows from here — never
      // by parsing text — so the styled confirmation, the agent text and
      // the listing identifier cannot drift apart. S42: fromName is the
      // source worktree's name alone for the card's `moved:` row. The
      // measured span rides beside them and is the card's bottom-right
      // elapsed time, omitted when there is no real measurement.
      details: {
        from: fromCwd, to: targetCwd, fromDesc, fromName, name: displayName, branch: displayBranch,
        ...(elapsedMs === null ? {} : { durationMs: elapsedMs }),
      },
    }, triggerTurn ? { triggerTurn: true, deliverAs: "followUp" } : { triggerTurn: false });
  };
  const warpWithSession = async (r: any) => {
    await warpConfirm(r, handoff ? warpHandoffNotice : warpNotice, handoff !== null);
  };
  const warpResumeWithSession = async (r: any) => {
    try {
      r.ui.setStatus("worktree", `${displayName} (${targetCwd})`);
    } catch {
      // Status is cosmetic; the recorded session already carries its
      // confirmation, so no message is sent here (R2).
    }
    if (handoff) await warpConfirm(r, warpHandoffNotice, true);
  };
  // S1/S3 (warp-empty-session): the switched-to session of an EMPTY warp is
  // told nothing — no card, and no handoff continuation either, because the
  // session carries no task yet (the already-there no-op answers a handoff
  // with text only, for the same reason). The status line stays: it says
  // WHERE the session is, not what it carried.
  const warpSilentWithSession = async (r: any) => {
    try {
      r.ui.setStatus("worktree", `${displayName} (${targetCwd})`);
    } catch {
      // Status is cosmetic; the silence is the point.
    }
  };
  // S43 records. The POINT of a session is its ACTIVE branch (the live
  // leaf's parentId path, never all append-only entries) filtered to
  // entries that are NOT our own bookkeeping — the custom marker, the
  // custom_message notice, the session-worktree registration entry and
  // the renames never count as advancement — so a fresh fork's filtered
  // point equals its source's. BOTH sides of every transition are
  // recorded at their post-transition points from FRESH state: the
  // destination file as re-read after the switch, and the source session
  // file just left, each its OWN point. The resume gate below compares
  // the current point against the destination file's actual point (see
  // below); a first visit forks the current work into the target, appends
  // exactly one marker, names the fork after the checkout, and shows
  // exactly one card (R2).
  const warpSessions = libRequire("worktree-warp-sessions.js");
  const smEarly = ctx.sessionManager || {};
  const safeEarly = (fn: () => any) => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };
  const currentFile = typeof smEarly.getSessionFile === "function" ? safeEarly(() => smEarly.getSessionFile()) : undefined;
  let currentEntriesList = [];
  try {
    const seen = typeof smEarly.getEntries === "function" ? safeEarly(() => smEarly.getEntries()) : undefined;
    if (Array.isArray(seen)) currentEntriesList = seen;
  } catch {
    currentEntriesList = [];
  }
  // S43 identity reads. The POINT of a session is its ACTIVE branch
  // filtered to non-bookkeeping entries (lib/worktree/worktree-warp-sessions.ts):
  // getEntries() returns every branch while getLeafId() selects the live
  // one, so the leaf travels with the entries. File points are recovered
  // from the file itself (installed _buildIndex rule: the last entry is
  // the leaf), seam first, then the file's own lines — the live runtime
  // reopens the manager and keeps appending there, so the file is the
  // actual destination state, never a stale manager or cached fingerprint.
  const currentLeaf = typeof smEarly.getLeafId === "function" ? safeEarly(() => smEarly.getLeafId()) : undefined;
  const currentPoint = warpSessions.sessionPoint(
    currentEntriesList, typeof currentLeaf === "string" ? currentLeaf : undefined,
  );
  // S1/S5 (warp-empty-session): an EMPTY session is one whose active branch
  // carries no conversation — no `message` entry with role user or assistant
  // outside the warp bookkeeping, so a rename, the session-worktree
  // registration or a transition marker never counts as content. It has
  // nothing to carry, so its warp changes PATH instead of moving work: never
  // a fork (the host refuses a conversation-less source), never a card, never
  // a "moved:" claim.
  const sessionEmpty = !warpSessions.hasConversation(
    currentEntriesList, typeof currentLeaf === "string" ? currentLeaf : undefined,
  );
  const warpFileOpen = options && typeof options.warpSessionFileOpen === "function"
    ? options.warpSessionFileOpen
    : undefined;
  const warpFreshPoint = (sessionFile: any) => {
    try {
      return warpSessions.pointOfSessionFile(sessionFile, warpFileOpen ? { open: warpFileOpen } : {});
    } catch {
      return null;
    }
  };
  // The checkout being left: the deepest live checkout containing the
  // session, the same rule the already-there check uses. Null when the
  // session sits outside every checkout: then only the destination side
  // is recorded. It never gates the resume decision — S37 compares the
  // destination record against the current session, not this checkout.
  const sourceIdentity = warpDeepestContaining(sessionId, warpLiveIdentities(live, repo.root));
  // Latest session_info name: the human-visible name the session carries
  // right now (what getSessionName() returns). Used only for the
  // already-there equality checks below, never as the rename base — the
  // latest is the already-appended one, so suffixing onto it stacks a
  // pair of segments per hop.
  const lastSessionInfoName = (entries: any) => {
    try {
      const list = Array.isArray(entries) ? entries : [];
      for (let index = list.length - 1; index >= 0; index -= 1) {
        const entry = list[index];
        if (entry && entry.type === 'session_info' && typeof entry.name === 'string') {
          const clean = worktreeCreateFront().warpClean(entry.name, '');
          if (clean.length > 0) return clean;
        }
      }
    } catch {
      // No name: the checkout label stands alone below.
    }
    return '';
  };
  // Base session name for the fork rename: the FIRST session_info
  // entry's name — the session's original name before any warp appended
  // a checkout — because entries arrive in append order while
  // getSessionName() sees only the latest. Falls back to the manager's
  // current name when the entries carry none (getEntries() copies the
  // session while getSessionName() reads the live list, so one can
  // answer when the other cannot). Empty when there is no name at all.
  const firstSessionInfoName = (entries: any) => {
    try {
      const list = Array.isArray(entries) ? entries : [];
      for (let index = 0; index < list.length; index += 1) {
        const entry = list[index];
        if (entry && entry.type === 'session_info' && typeof entry.name === 'string') {
          const clean = worktreeCreateFront().warpClean(entry.name, '');
          if (clean.length > 0) return clean;
        }
      }
    } catch {
      // No base: the caller falls back below.
    }
    return '';
  };
  const currentSessionName = () => {
    try {
      const sm = ctx.sessionManager || {};
      if (typeof sm.getSessionName === 'function') {
        return worktreeCreateFront().warpClean(sm.getSessionName(), '');
      }
    } catch {
      // No current name: the checkout label stands alone below.
    }
    return '';
  };
  // Short form: "<base> · <checkout>", the checkout written ONCE as the
  // warp identifier (displayName — the slug the selector shows and
  // `warp <name>` accepts, so "principal" stays "principal" whatever
  // the default branch is). The base is the session's ORIGINAL name, so
  // a second hop re-derives "base · b" instead of stacking
  // "base · a · b"; with no name at all the checkout label alone is
  // the stable default (still a usable name). Sanitized and
  // structurally bounded — one segment per fork, never accumulated.
  // Empty only when there is nothing to say.
  const warpForkName = (entries: any) => {
    const label = worktreeCreateFront().warpClean(displayName, '');
    if (label.length === 0) return '';
    let base = firstSessionInfoName(entries);
    if (base.length === 0) base = currentSessionName();
    if (base.length === 0) return label;
    if (base === label || base.endsWith(` · ${label}`)) return base;
    return `${base} · ${label}`;
  };
  // Name the fork after the checkout through the real
  // SessionManager.open(path).appendSessionInfo(name): a rename is a
  // session_info entry, so it never moves the filtered point. The base
  // name comes from the source entries (the fork inherits them verbatim)
  // while the already-there check reads the fork itself. Best-effort and
  // never on resume: a name that is already there is left alone, and a
  // rename failure never fails the warp that already switched.
  const nameForkAfterCheckout = (renameView: any, sourceEntries: any, forkEntries: any) => {
    try {
      if (!renameView || typeof renameView.appendSessionInfo !== 'function') return;
      const wanted = warpForkName(sourceEntries);
      if (wanted.length === 0) return;
      // The fork inherits the source entries verbatim, so a name that is
      // already there — on either leg — is left alone, never rewritten.
      if (lastSessionInfoName(forkEntries) === wanted) return;
      if (lastSessionInfoName(sourceEntries) === wanted) return;
      renameView.appendSessionInfo(wanted);
    } catch {
      // Best effort: the warp already succeeded.
    }
  };
  const recordBothSides = (destCwd: any, destFile: any, destPoint: any, srcCwd: any, srcFile: any, srcPoint: any) => {
    try {
      // A null destination point skips its side instead of recording a
      // borrowed one: each side reflects its OWN file, never copied.
      if (typeof destFile === 'string' && destFile.length > 0 && destPoint) {
        warpSessions.recordWarpSession(repo.root, destCwd, {
          sessionFile: destFile, tipId: destPoint.tipId, count: destPoint.count,
        });
      }
    } catch {
      // Best effort: the warp already succeeded.
    }
    try {
      if (typeof srcCwd === 'string' && srcCwd.length > 0
        && typeof srcFile === 'string' && srcFile.length > 0) {
        warpSessions.recordWarpSession(repo.root, srcCwd, {
          sessionFile: srcFile, tipId: srcPoint.tipId, count: srcPoint.count,
        });
      }
    } catch {
      // Best effort: the warp already succeeded.
    }
  };
  // S43 resume (point comparison at the gate): the destination owns a
  // warp session whose file is an absolute path that still exists AND
  // whose recorded filtered point equals the CURRENT session's filtered
  // point (our warp markers and renames excluded from both) — then switch
  // to it with NO new fork, no fresh confirmation (R2: it already
  // carries its notice), no rename and no new bookkeeping: the two
  // threads hold the same content. A missing, corrupt, or stale (file
  // gone) destination record — the checkout's first visit — or a record
  // at a DIFFERENT point (real work happened) falls through to the
  // single fork below, which records both sides. The lookup never throws
  // and never writes.
  let recordedSession = null;
  let recordedFreshPoint = null;
  try {
    const recorded = warpSessions.getWarpSession(repo.root, targetCwd);
    // Absolute only: a relative entry can never name a session file
    // without resolving against the process cwd, so it reads as no
    // record and the warp forks again.
    if (recorded && typeof recorded.sessionFile === "string" && recorded.sessionFile.length > 0
      && path.isAbsolute(recorded.sessionFile)) {
      let usable = false;
      try {
        usable = fs.statSync(recorded.sessionFile).isFile();
      } catch {
        usable = false;
      }
      // Equal points mean the same content, so resume; different points
      // mean real work happened, so fork below. Never throws: any
      // comparison failure reads as "fork".
      if (usable) {
        try {
          // Equal points mean the same content, so resume; different points
          // mean real work happened, so fork below. The comparison reads
          // the destination FILE's actual point — never the blindly stale
          // cached fingerprint. An unreadable destination never resumes.
          // Never throws: any comparison failure reads as "fork".
          const freshDestPoint = warpFreshPoint(recorded.sessionFile);
          // An empty source has no point to compare (its own point is empty
          // by definition), so it RESUMES the destination session whenever
          // that file is readable — the conversation it already holds (S4)
          // or its own emptiness — instead of allocating a copy of nothing. A
          // session with conversation keeps the same-point gate.
          if (freshDestPoint !== null
            && (sessionEmpty || warpSessions.samePoint(currentPoint, freshDestPoint))) {
            recordedSession = recorded;
            recordedFreshPoint = freshDestPoint;
          }
        } catch {
          recordedSession = null;
        }
      }
    }
  } catch {
    recordedSession = null;
  }
  const recordedSessionFile = recordedSession !== null ? recordedSession.sessionFile : null;
  if (recordedSessionFile !== null) {
    let resumed: any;
    try {
      resumed = await ctx.switchSession(recordedSessionFile, {
        withSession: sessionEmpty ? warpSilentWithSession : warpResumeWithSession,
      });
    } catch (err) {
      return failAfterCopy(
        `worktree warp: the session switch to ${targetCwd} failed: ${(err && (err as { message?: unknown }).message) || err}; the recorded warp session was kept`,
        { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
      );
    }
    if (resumed && resumed.cancelled === true) {
      // Like the fork path, `cancelled` is a real outcome, not a
      // success — except the recorded file is kept: it still belongs to
      // this checkout, so a later warp resumes it.
      return failAfterCopy(
        `worktree warp: ${name} cancelled (the session stays in ${fromCwd})`,
        { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: true },
      );
    }
    // After a successful switch only: refresh both records at their
    // post-transition points. The resume appends nothing, so the
    // destination keeps its recorded point (only the timestamp moves)
    // while the source records the session file just left at its point.
    // Then tell the terminal the new cwd (nothing unless a TTY).
    recordBothSides(
      targetCwd, recordedSessionFile, recordedFreshPoint,
      sourceIdentity, currentFile, currentPoint,
    );
    emitOsc7(options.oscStream || process.stdout, targetCwd);
    return {
      text: movedText(sessionEmpty ? warpEmptyText(name, targetCwd) : moveText),
      details: {
        name: displayName, path: targetCwd, branch: displayBranch, kind: resolved.kind,
        alreadyThere: false, cancelled: false,
        ...(sessionEmpty ? { emptySession: true } : {}), ...handoffCopyDetails(),
      },
    };
  }
  const sm = ctx.sessionManager || {};
  const safe = (fn: () => any) => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };
  const file = typeof sm.getSessionFile === "function" ? safe(() => sm.getSessionFile()) : undefined;
  const leaf = typeof sm.getLeafId === "function" ? safe(() => sm.getLeafId()) : null;
  const sessionDir = typeof sm.getSessionDir === "function" ? safe(() => sm.getSessionDir()) : undefined;
  let carried = [];
  // S1: an empty session is allowed through without a persisted file or
  // in-memory entries — the refusal below exists because a session with
  // nothing to carry had nothing to warp FOR, and the empty path now changes
  // its path instead of carrying anything.
  if (!sessionEmpty && !warpSourceUsable(file, warpFileOpen)) {
    const entries = typeof sm.getEntries === "function" ? safe(() => sm.getEntries()) : undefined;
    carried = Array.isArray(entries) ? entries : [];
    if (carried.length === 0) {
      return failAfterCopy(
        "worktree warp: no persisted session for this session and nothing in memory to carry over; open or write the session first and retry",
        { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
      );
    }
  }
  const SM = options.sessionManagerClass || await sessionManagerClassFor(ctx);
  // S3 (warp-empty-session): an empty session changes PATH. There is nothing
  // to carry, so nothing is forked (`forkFrom` refuses a conversation-less
  // source anyway) and the in-place move the host would need does not exist —
  // `switchSession(file)` is the only mount, and a session's cwd comes from
  // its own header. So the equivalent is used: a FRESH session allocated at
  // the target cwd through the same create/switch machinery the non-persisted
  // path uses, with only its header written (`wx`, never clobbering) so the
  // mount and the record both have a real file. The switch is silent: no
  // card, no transition entry, no rename — bookkeeping this flow did not earn.
  if (sessionEmpty) {
    if (!SM || typeof SM.create !== "function") {
      return failAfterCopy(
        "worktree warp is unavailable here: the host SessionManager has no create",
        { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
      );
    }
    let emptyFile = null;
    try {
      const allocated = SM.create(targetCwd, sessionDir);
      const allocatedFile = allocated && typeof allocated.getSessionFile === "function" ? allocated.getSessionFile() : undefined;
      if (typeof allocatedFile !== "string" || allocatedFile.length === 0) {
        throw new Error("the host allocated no session file for the target");
      }
      const header = typeof allocated.getHeader === "function" ? allocated.getHeader() : null;
      if (!header) throw new Error("the allocated session has no header");
      // The file is the header alone: there is no entry to carry, and a file
      // naming the target cwd is what makes the mount and the fresh point
      // real. `wx` never clobbers an existing file.
      fs.writeFileSync(allocatedFile, `${JSON.stringify(header)}\n`, { flag: "wx" });
      emptyFile = allocatedFile;
    } catch (err) {
      return failAfterCopy(
        `worktree warp: could not change this session's path to ${targetCwd}: ${(err && (err as { message?: unknown }).message) || err}`,
        { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
      );
    }
    let changed: any;
    try {
      changed = await ctx.switchSession(emptyFile, { withSession: warpSilentWithSession });
    } catch (err) {
      return failAfterCopy(
        `worktree warp: the session switch to ${targetCwd} failed: ${(err && (err as { message?: unknown }).message) || err}; the new session file was kept at ${emptyFile}`,
        { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
      );
    }
    if (changed && changed.cancelled === true) {
      try {
        fs.unlinkSync(emptyFile);
      } catch {
        // Best effort: the report below is what matters.
      }
      return failAfterCopy(
        `worktree warp: ${name} cancelled (the session stays in ${fromCwd}; the new session file was removed)`,
        { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: true },
      );
    }
    // Recording is unchanged: both sides are recorded at their own points, so
    // a later warp finds this destination session again (S2: warping back
    // from an empty session is the same empty case).
    try {
      recordBothSides(
        targetCwd, emptyFile, warpFreshPoint(emptyFile),
        sourceIdentity, currentFile, currentPoint,
      );
    } catch {
      // Best effort: the warp already switched.
    }
    emitOsc7(options.oscStream || process.stdout, targetCwd);
    return {
      text: movedText(warpEmptyText(name, targetCwd)),
      details: {
        name: displayName, path: targetCwd, branch: displayBranch, kind: resolved.kind,
        alreadyThere: false, cancelled: false, emptySession: true, ...handoffCopyDetails(),
      },
    };
  }
  if (!SM || typeof SM.forkFrom !== "function") {
    return failAfterCopy(
      "worktree warp is unavailable here: the host SessionManager has no forkFrom",
      { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
    );
  }
  let target: any = null;
  let targetFile = null;
  // Only a validated source forks; an allocated-but-unwritten file
  // falls through to the in-memory carry path below.
  if (warpSourceUsable(file, warpFileOpen)) {
    // S43 parent priority: fork from the HIGHEST ancestor whose filtered
    // point still equals this session's, so an untouched fork yields a
    // SIBLING (both children of the original) while an advanced session
    // yields its own child. The climb reads the `parentSession` chain and
    // never throws: any unreadable link, mismatch, cycle or depth-cap stop
    // keeps the last good file. `warpSessionFileOpen` is the test seam
    // (open(file) -> {entries, parentSession}); production omits it and
    // the climb reads the real session files.
    let forkSource = file;
    try {
      const climbed = warpSessions.topmostIdenticalAncestor(
        file, currentPoint, warpFileOpen ? { open: warpFileOpen } : {},
      );
      if (typeof climbed === "string" && climbed.length > 0) forkSource = climbed;
    } catch {
      forkSource = file;
    }
    try {
      target = SM.forkFrom(forkSource, targetCwd, sessionDir);
    } catch (err) {
      return failAfterCopy(
        `worktree warp: could not fork the session into ${targetCwd}: ${(err && (err as { message?: unknown }).message) || err}`,
        { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
      );
    }
    targetFile = target && typeof target.getSessionFile === "function" ? safe(() => target.getSessionFile()) : undefined;
  } else {
    // Pi has not written this session to disk yet: allocate a session for
    // the target cwd and put the carried entries in its file ourselves,
    // preserving order and ids so the history (and the leaf below)
    // survives.
    try {
      const allocated = SM.create(targetCwd, sessionDir);
      const allocatedFile = allocated && typeof allocated.getSessionFile === "function" ? allocated.getSessionFile() : undefined;
      if (typeof allocatedFile !== "string" || allocatedFile.length === 0) {
        throw new Error("the host allocated no session file for the target");
      }
      const header = typeof allocated.getHeader === "function" ? allocated.getHeader() : null;
      if (!header) throw new Error("the allocated session has no header");
      // Written rather than replayed through the manager's private append:
      // a private append is not guaranteed to reach disk before the switch,
      // and a target holding only its header would silently lose the whole
      // conversation. `wx` never clobbers an existing file.
      const lines = [header, ...carried].map((entry) => `${JSON.stringify(entry)}\n`).join("");
      fs.writeFileSync(allocatedFile, lines, { flag: "wx" });
      target = SM.open(allocatedFile, sessionDir, targetCwd);
    } catch (err) {
      return failAfterCopy(
        `worktree warp: could not carry this session into ${targetCwd}: ${(err && (err as { message?: unknown }).message) || err}`,
        { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
      );
    }
    targetFile = target && typeof target.getSessionFile === "function" ? safe(() => target.getSessionFile()) : undefined;
  }
  if (typeof targetFile !== "string" || targetFile.length === 0) {
    return failAfterCopy(
      `worktree warp: the forked session for ${targetCwd} has no session file`,
      { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
    );
  }
  try {
    if (leaf !== null && leaf !== undefined) target.branch(leaf);
    else target.resetLeaf();
  } catch (err) {
    // S43 sibling case: the fork branched from the highest identical
    // ancestor, which does not carry the current leaf (bookkeeping the
    // fork appended after branching — the real branch() refuses unknown
    // ids). Fall back to the deepest non-bookkeeping entry of the current
    // active branch: the climb guarantees the fork holds it. Reset when
    // the session holds no real entry at all.
    try {
      const liveBranch = warpSessions.activeBranch(
        currentEntriesList, typeof leaf === "string" ? leaf : undefined,
      );
      let anchor = null;
      for (const entry of liveBranch) {
        if (entry && typeof entry.id === "string" && !warpSessions.isWarpBookkeepingEntry(entry)) {
          anchor = entry.id;
        }
      }
      if (anchor !== null) target.branch(anchor);
      else target.resetLeaf();
    } catch (err2) {
      return failAfterCopy(
        `worktree warp: could not position the forked session at ${targetFile}: ${(err2 && (err2 as { message?: unknown }).message) || err2}; the forked session file was kept for inspection`,
      { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
      );
    }
  }
  // S18 dedupe: the target may already carry this exact transition (a
  // fork of a session that recorded it), in which case no second record
  // is appended — the custom-entry sequence stays at one per transition.
  // The marker is our own bookkeeping: it advances the raw leaf but never
  // the filtered point, so it can never force a second fork by itself.
  if (!warpTransitionRecorded(target, fromCwd, targetCwd)) {
    try {
      target.appendCustomEntry("worktree-warp", { from: fromCwd, to: targetCwd, name: displayName, branch: displayBranch });
    } catch (err) {
      return failAfterCopy(
        `worktree warp: could not record the transition into ${targetCwd}: ${(err && (err as { message?: unknown }).message) || err}; the forked session file was kept for inspection`,
        { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
      );
    }
  }
  // S23 naming: each fork carries its checkout. Never on resume (that
  // path returns before any fork exists), never when the fork already
  // carries the name, never a warp failure.
  try {
    let renameView = null;
    if (SM && typeof SM.open === "function") {
      renameView = SM.open(targetFile, sessionDir);
    }
    if (!renameView || typeof renameView.appendSessionInfo !== "function") {
      renameView = target && typeof target.appendSessionInfo === "function" ? target : null;
    }
    if (renameView) {
      const seen = typeof renameView.getEntries === "function" ? safe(() => renameView.getEntries()) : undefined;
      nameForkAfterCheckout(renameView, currentEntriesList, Array.isArray(seen) ? seen : []);
    }
  } catch {
    // Best effort: the warp already succeeded.
  }
  let switched: any;
  try {
    switched = await ctx.switchSession(targetFile, { withSession: warpWithSession });
  } catch (err) {
    return failAfterCopy(
      `worktree warp: the session switch to ${targetCwd} failed: ${(err && (err as { message?: unknown }).message) || err}; the forked session file was kept at ${targetFile}`,
      { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false },
    );
  }
  if (switched && switched.cancelled === true) {
    // `cancelled` is a real outcome, not a success: remove the target
    // session file, report it, change nothing else.
    try {
      fs.unlinkSync(targetFile);
    } catch {
      // Best effort: the report below is what matters.
    }
    return failAfterCopy(
      `worktree warp: ${name} cancelled (the session stays in ${fromCwd}; the forked session file was removed)`,
      { name, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: true },
    );
  }
  // S23: the fork (or the carried memory session) is the destination's
  // warp session at its post-transition point — read AFTER the marker and
  // the rename landed, so what is stored is the filtered point, identical
  // to the source's by the verbatim-copy property (our own appends are
  // excluded from the filter). The target read wins when it carries
  // entries; an empty or unreadable target read falls back to the source
  // point, which names the same filtered position. The source checkout
  // records the session file just left at its own point. Best-effort and
  // only on success: a cancelled switch removed the file above (nothing
  // to record), and a failed record write never fails the warp that
  // already switched.
  try {
    // The destination record comes from FRESH destination state read after
    // the switch (the file the live runtime appended to), never from the
    // stale pre-switch manager and never copied from the source.
    const freshForkPoint = warpFreshPoint(targetFile);
    recordBothSides(targetCwd, targetFile, freshForkPoint, sourceIdentity, currentFile, currentPoint);
  } catch {
    // Best effort: the warp already succeeded.
  }
  // After a successful switch only: tell the terminal the new cwd. The
  // helper writes nothing unless the stream is a TTY.
  emitOsc7(options.oscStream || process.stdout, targetCwd);
  return {
    text: movedText(moveText),
    details: { name: displayName, path: targetCwd, branch: displayBranch, kind: resolved.kind, alreadyThere: false, cancelled: false, ...handoffCopyDetails() },
  };
}

// ---------------------------------------------------------------------------
// `/warp` (S11): move the SESSION to another
// checkout of the project through a popup selector, or by explicit `<name>`.
//
// WHY its own command instead of a `warp` verb only: S11 wants the
// project's checkouts offered as a selector with the active checkout shown
// as text, and an explicit `<name>` keeps the scripted path. Both paths end
// in the SAME `executeWorktreeWarp` above — one resolver, one mover — so a
// name carried by more than one live checkout keeps failing closed here
// exactly as it does for the `worktree` verb, and the notification, the
// cancelled outcome and the OSC-7 behaviour stay byte for byte. Session
// control (`waitForIdle`, `switchSession`) exists only on a command
// context, which is why this is a command and never a tool.
// ---------------------------------------------------------------------------

// Live, selectable checkouts for the warp selector (S11, S14): the
// principal checkout first, then the registry rows in registry order, then
// the live checkouts the registry does not own (S14 discovery, in git
// listing order) — every entry live through the ONE liveness predicate
// (`checkoutState`: something exists there AND it is a directory AND git
// still lists it), so a hand-deleted checkout or a path replaced by a file
// is never offered. Nothing here is written to the registry: unregistered
// checkouts are offered without being adopted.
function warpOfferedCheckouts(git: any, read: any, principal: any, live: any, repoRoot: any) {
  const liveIds = worktreeCloseFront().liveIdentities(live, repoRoot);
  const offered = [];
  if (principal) {
    offered.push({ name: "principal", path: principal.path, branch: principal.branch });
  }
  // S10: a registry row naming the principal's own path is the principal
  // entry already offered above, never a second agent row.
  const principalState = principal && typeof principal.path === "string" && principal.path.length > 0
    ? checkoutState(principal.path, repoRoot)
    : null;
  const principalId = principalState && principalState.absolute !== null
    ? (principalState.real !== null ? principalState.real : principalState.absolute)
    : null;
  const rows = read && Array.isArray(read.worktrees) ? read.worktrees : [];
  // S39: sole claimants offer the CURRENT git branch; shared checkouts keep
  // their stored names so the ambiguity keeps resolving (and every offered
  // name stays warpable through the resolver's live-slug match).
  const liveBranchById = worktreeCloseFront().liveBranchMap(live, repoRoot);
  const claimCounts = worktreeCloseFront().registryClaimCounts(rows, repoRoot);
  for (const row of rows) {
    if (!row || typeof row.path !== "string" || !path.isAbsolute(row.path)) continue;
    const st = checkoutState(row.path, repoRoot);
    if (!st.exists || !st.isDirectory) continue;
    const id = st.real !== null ? st.real : st.absolute;
    if (id === null || !liveIds.has(id)) continue;
    if (principalId !== null && id === principalId) continue;
    const liveShown = (claimCounts.get(id) || 0) === 1 ? liveBranchById.get(id) : undefined;
    const shownBranch = liveShown || row.branch;
    const name = worktreeCloseFront().slugOf(git, shownBranch);
    if (name === null) continue;
    offered.push({ name, path: id, branch: typeof shownBranch === "string" ? shownBranch : "(detached)" });
  }
  // S14 discovery: live checkouts the registry does not own are offered
  // too (never written or adopted here). A name already offered keeps its
  // registered row: the duplicate fails closed at resolution time instead
  // of hiding a checkout.
  for (const extra of worktreeCloseFront().liveUnregisteredEntries(rows, live, repoRoot, principal)) {
    const name = worktreeCloseFront().slugOf(git, extra.branch);
    if (name === null) continue;
    offered.push({ name, path: extra.path, branch: extra.branch || "(detached)" });
  }
  return offered;
}

// The active checkout for the warp selector (S11): the checkout containing
// or equal to the command context's cwd, deepest match winning, the
// principal as a candidate — the SAME rule the listing (S19) and the warp
// already-there check use, never a second notion. Identity is the resolved
// realpath with an absolute fallback on both legs (never the process cwd
// and never a lexical resolve alone), so a symlink spelling of a checkout
// still matches it. Returns the identity string, or null when the session
// sits outside every checkout.
function warpActiveIdentity(live: any, repoRoot: any, principal: any, fromCwd: any) {
  const sessionState = checkoutState(fromCwd, repoRoot);
  const sessionId = sessionState.real !== null ? sessionState.real : sessionState.absolute;
  if (sessionId === null) return null;
  const ids = [];
  if (principal && typeof principal.path === "string" && principal.path.length > 0) ids.push(principal.path);
  for (const entry of live || []) {
    if (!entry || typeof entry.path !== "string" || entry.path.length === 0) continue;
    const st = checkoutState(entry.path, repoRoot);
    const id = st.real !== null ? st.real : st.absolute;
    if (id !== null && !ids.includes(id)) ids.push(id);
  }
  let active = null;
  for (const id of ids) {
    if (sessionId === id || sessionId.startsWith(id + path.sep)) {
      if (active === null || id.length > active.length) active = id;
    }
  }
  return active;
}

// The title entry for the warp selector (S11): the active checkout as
// `{name, path}`, resolved against the offered rows first (so the title
// spells the checkout exactly as the options would), then against the live
// listing for a checkout the registry does not own. A session outside
// every checkout titles itself honestly instead of inventing one.
function warpTitleEntry(git: any, offered: any, live: any, repoRoot: any, active: any, fromCwd: any) {
  const current = offered.find((entry: any) => entry.path === active);
  if (current) return current;
  if (active !== null) {
    for (const entry of live || []) {
      if (!entry || typeof entry.path !== "string" || entry.path.length === 0) continue;
      const st = checkoutState(entry.path, repoRoot);
      const id = st.real !== null ? st.real : st.absolute;
      if (id === active) {
        return { name: worktreeCloseFront().slugOf(git, entry.branch) || "worktree", path: active };
      }
    }
  }
  return { name: "unknown", path: fromCwd };
}

// Startup + warp-time discovery (S14): the project's
// live checkouts, refreshed on `session_start` and freshly on every warp
// invocation, so the selector sees checkouts created or closed since the
// session started — including live checkouts the registry does not own.
// Read-only by construction: the scan never writes the registry, never
// adopts anything, never throws. The last successful scan is kept in
// `warpDiscoveryCache` for inspection; every warp still lists fresh before
// acting, so a stale cache can never move the session somewhere stale.
let warpDiscoveryCache = null;

function noteWarpDiscovery(repoRoot: any, live: any) {
  warpDiscoveryCache = { repoRoot, live, at: Date.now() };
  return warpDiscoveryCache;
}


function registerWarpMessageRenderer(pi: WarpHost | null | undefined): void {
  if (typeof pi?.registerMessageRenderer !== "function") return;
  try {
    const factory = libRequire("worktree-card.js");
    if (typeof factory.createWarpMessageRenderer !== "function") return;
    // Resolved per render (memoized by dependency identity) so an injected test
    // seam takes effect on the next card; the renderer needs no session UI.
    let cache: any = null;
    pi.registerMessageRenderer("worktree-warp", (message: any, options: any, theme: any) => {
      const deps = resolveWorktreeCardHelpers() || undefined;
      if (!cache || cache.deps !== deps) {
        cache = { deps, render: factory.createWarpMessageRenderer(deps) };
      }
      return cache.render(message, options, theme);
    });
  } catch {
    // The default block still shows the notice; the warp itself is unaffected.
  }
}

// S45: the warp selector's FINAL entry — create a worktree from the
// selector, in TWO steps: the change TYPE first, then the change NAME.
// S47: plain action text with an ellipsis (never the em-dash path shape
// of a checkout row, so it can never collide with one) and always last.
// There is deliberately NO separator row above it: the host selector
// takes a plain string array where EVERY row is selectable
// (ExtensionSelectorComponent moves and confirms over all indices — no
// disabled flag, no divider, no header concept), so a fake blank row
// would itself be pickable. The old `+ ` prefix is gone for the same
// alignment reason the user flagged.
const WARP_CREATE_ENTRY = "Create new worktree…";

// S45: the Conventional Commit change types (skills/branch-pr/SKILL.md),
// in the skill's order with its human labels. `feat` rides first on
// purpose: the host selector highlights the first row, so the default
// highlight lands on it with no extra API.
const WARP_CHANGE_TYPES = [
  { id: "feat", label: "Feature" },
  { id: "fix", label: "Bug fix" },
  { id: "chore", label: "Chore" },
  { id: "docs", label: "Docs" },
  { id: "style", label: "Style" },
  { id: "refactor", label: "Refactor" },
  { id: "perf", label: "Performance" },
  { id: "test", label: "Test" },
  { id: "build", label: "Build" },
  { id: "ci", label: "CI" },
  { id: "revert", label: "Revert" },
];

// The create panel is the selector's create completion: it asks for exactly
// TWO things — the BRANCH (`<type>/<name>`, composed by the panel) and the ODD
// that names the checkout's directory (warp-branch-field S1,S2) — and then
// `executeWorktreeCreate` runs. It never prompts: those two answers ARE the
// human's intent, and the branch travels through unchanged (created when it is
// absent, adopted when it exists). A creation supplies NEITHER `issues` nor a
// derived name: a brand-new row is born without an association, so the invalid,
// duplicate, occupied and principal refusals keep their exact shape.

// Where the warp surface mounts (T3/S3-S4 revised, L6). Every screen of this
// flow — the selector, the create panel and the pending-changes question —
// takes the INPUT SLOT: `ctx.ui.custom` with NO options object. That is the
// slot Pi's own dialogs use, `/gentle:rdd` among them: the editor is replaced
// while the panel is open, and the panel's rows are laid out IN the screen, so
// the frame the view draws is the only thing painted and the terminal's own
// background shows behind it. An `overlay: true` mount composites its cells
// over the transcript instead, which is why these panels read as painted on top
// of the input.
//
// The height is still the view's own content (S4), never a fixed frame, and
// `rowsAvailable` is the ceiling it may use; creation and editing are bounded
// the same way they were.
const WARP_PANEL_MAX_ROWS = 24;
function warpPanelRows(hostTui: WarpHostTui | null | undefined): number {
  let rows = WARP_PANEL_MAX_ROWS;
  try {
    const value = hostTui && hostTui.terminal ? hostTui.terminal.rows : undefined;
    if (value !== undefined && Number.isFinite(value) && value > 0) rows = value;
  } catch {
    // A hostile host object never breaks the view.
  }
  return Math.min(rows, WARP_PANEL_MAX_ROWS);
}

// Map lib/worktree/checkout-facts.ts's per-fact envelopes to the flat shape
// lib/worktree/warp-selector-view.ts renders. Each fact stays independently
// honest (S9): an unavailable read is the literal `unavailable`, never
// zero and never an empty list, so the popup can say so.
function warpFactsForView(entry: any): any {
  if (!entry || typeof entry !== "object") return null;
  const value = (fact: any) => (fact && fact.available === true ? fact.value : "unavailable");
  const branch = entry.branch && entry.branch.available === true
    ? (entry.branch.detached === true || entry.branch.value === null ? "detached" : entry.branch.value)
    : "unavailable";
  const changes = entry.changes && entry.changes.available === true && entry.changes.value
    ? { added: entry.changes.value.added, deleted: entry.changes.value.deleted }
    : "unavailable";
  const compared = entry.aheadBehind && entry.aheadBehind.available === true ? entry.aheadBehind.value : null;
  // S1: the view is handed NO association. `lib/worktree/checkout-facts.ts` stopped
  // reading `issues`/`odd` facts at all, so mapping them here would only
  // project two permanent "unavailable" cells for a worktree that carries
  // neither an issue list nor an ODD document.
  return {
    branch,
    changes,
    ahead: compared ? compared.ahead : "unavailable",
    behind: compared ? compared.behind : "unavailable",
    createdAt: value(entry.createdAt),
    // S12: the footer names both ages, so the activity fact travels with
    // its reason instead of being dropped here.
    lastActivity: value(entry.lastActivity),
    lastActivityReason: entry.lastActivity && entry.lastActivity.available === false
      && typeof entry.lastActivity.reason === "string"
      ? entry.lastActivity.reason
      : undefined,
  };
}

// Injectable seam for the warp selector's checkout-facts provider (tests):
// production leaves it null and the loop builds lib/worktree/checkout-facts.ts. Tests
// inject a deterministic delayed provider to prove the selector mounts before
// the facts resolve.
let warpFactsFactory: ((options: any) => any) | null = null;

function setWarpFactsFactory(factory: any) {
  warpFactsFactory = typeof factory === "function" ? factory : null;
}

// The checkouts the popup hands its view at MOUNT time (S1): only the
// synchronous `peek` cache is read — never a git spawn — so the first frame
// paints immediately and a re-mount reuses whatever ages were already read.
// A checkout with no cached facts keeps no timestamp (it sorts last until the
// background enrichment arrives).
function warpCheckoutsWithCachedActivity(checkoutFacts: any, entries: any) {
  const rows = Array.isArray(entries) ? entries : [];
  if (!checkoutFacts || typeof checkoutFacts.peek !== "function") return rows;
  return rows.map((entry) => {
    if (!entry || typeof entry.path !== "string" || entry.path.length === 0) return entry;
    let facts = null;
    try {
      facts = checkoutFacts.peek(entry.path);
    } catch {
      facts = null;
    }
    if (!facts) return entry;
    const activity = facts.lastActivity;
    return {
      ...entry,
      lastActivity: activity,
      createdAt: facts.createdAt,
      lastActivityReason: activity && activity.available === false && typeof activity.reason === "string"
        ? activity.reason
        : undefined,
    };
  });
}

// The checkouts the popup hands its view: every row carries its own
// lastActivity and createdAt, so the VIEW orders the list newest-first and
// no caller re-sorts (S12, S15). The reads share lib/worktree/checkout-facts.ts's
// cache, and a checkout whose value cannot be read keeps no timestamp and
// sorts last with its reason attached (S9).
async function warpCheckoutsWithActivity(checkoutFacts: any, entries: any) {
  const rows = Array.isArray(entries) ? entries : [];
  if (!checkoutFacts || typeof checkoutFacts.facts !== "function") return rows;
  return Promise.all(rows.map(async (entry) => {
    if (!entry || typeof entry.path !== "string" || entry.path.length === 0) return entry;
    let facts = null;
    try {
      facts = await checkoutFacts.facts(entry.path);
    } catch {
      facts = null;
    }
    if (!facts) return entry;
    const activity = facts.lastActivity;
    return {
      ...entry,
      lastActivity: activity,
      createdAt: facts.createdAt,
      lastActivityReason: activity && activity.available === false && typeof activity.reason === "string"
        ? activity.reason
        : undefined,
    };
  }));
}

// S2: the invoking checkout's pending work, offered ONCE at creation time.
//
// The human answers the same YES COPY / NO COPY question (and gets the same
// Esc-means-cancel behaviour) the warp already asks, through the SAME helper
// and the SAME injectable seam (`setWarpDirtyAsker`) — never a second prompt
// implementation. The answer becomes the create path's own `changes`
// selection ("all" or "none"), so the transfer, its preflight and its refusals
// stay in one place. `asked` says whether the human actually answered (a clean
// checkout answers nothing), because the ONE warp that follows this create must
// not ask the same question a second time. Returns {ok:true, copy, asked} /
// {cancelled:true}; never throws.
async function askCreatePendingChanges({ ctx, git, fromCheckout }: { ctx: WarpContext | null | undefined; git: any; fromCheckout: string }) {
  let changesLib = null;
  try {
    changesLib = libRequire('worktree-changes.js');
  } catch {
    changesLib = null;
  }
  // No helper means the pending set CANNOT be read, which is not the same as
  // "nothing pending": the caller refuses instead of creating blind.
  if (!changesLib || typeof changesLib.summarizeChanges !== 'function') {
    return { error: 'the pending-changes helper is unavailable (lib/worktree/worktree-changes.ts could not load)' };
  }
  let summary;
  try {
    summary = await changesLib.summarizeChanges(fromCheckout, { git });
  } catch (err) {
    summary = { ok: false, error: (err && (err as { message?: unknown }).message) || String(err) };
  }
  // FAIL CLOSED (S2): only a POSITIVE "nothing pending" answer skips the
  // question. An unreadable summary is not clean — creating from it would
  // silently leave the human's pending work behind right after they asked for a
  // worktree — so the creation is refused with the reason instead.
  if (!summary || summary.ok !== true) {
    return { error: `cannot read the pending changes of ${fromCheckout} (${(summary && summary.error) || 'unknown error'})` };
  }
  if (summary.files === 0) return { ok: true, copy: false, asked: false };
  const summaryLine = `${summary.files} file${summary.files === 1 ? '' : 's'}, +${summary.added}/-${summary.deleted}`;
  const choice = await askWarpDirtyChoice(ctx, summaryLine);
  if (choice === null) return { cancelled: true };
  return { ok: true, copy: choice === 'yes', asked: true };
}

// S5 (warp-branch-field): the checkouts that already exist, as absolute paths —
// the evidence the create panel filters its ODD list with. `git worktree list`
// is the live side and the registry is the stored side, and a stored row only
// counts while its directory still exists: reconciling the two is what keeps a
// removed checkout's stale row from hiding an ODD that is free again. Never
// throws — an unreadable side contributes nothing, and the create still refuses
// a collision with its own sentence.
async function warpOccupiedCheckoutPaths(git: any, cwd: string) {
  const paths = new Set();
  const add = (value: unknown) => {
    if (typeof value !== "string" || value.length === 0) return;
    try {
      paths.add(path.resolve(value));
    } catch {
      // An unresolvable spelling names no checkout.
    }
  };
  let live = [];
  try {
    live = await git.listWorktreesAsync(cwd, { runAsync: libRunner(git) });
  } catch {
    live = [];
  }
  for (const entry of Array.isArray(live) ? live : []) {
    if (entry && typeof entry === "object") add(entry.path);
  }
  return [...paths];
}

// Create-then-return (S7): the selector's create completion mounts the
// TWO-FIELD panel (the change type and the ODD, where the ODD is picked from the
// ODDs `main` carries with `new odd` as its first entry and its only typed case)
// as an overlay, then runs the SAME creation path `worktree_create` uses — which
// never prompts — and STOPS there. Creation is creation: nothing is warped by
// itself, so the caller can hand the selector back with a fresh listing that
// includes the checkout just made, and the human picks where the session
// goes. The ODD names the checkout's directory (S7), so the create carries it
// and keeps its invalid, duplicate, occupied and principal refusals' shape. There
// is NO second name: the branch is derived from the type and the ODD. A new row
// is still born without an issue association.
//
// It ALWAYS reports `{ closed: true, created, cancelled?, worktree?, branch? }`
// once the panel closed, so the caller hands the selector back every time: a
// creation, a refusal (its reason already notified, `created: false`) and a
// CANCEL (`cancelled: true`, nothing written) all return to the selector, which
// is what closing the flow means. Only the paths that never reached a panel at
// all (no host UI, the panel cannot load, the panel threw — each already
// notified) return `undefined` and end the flow.
async function warpCreateAndEnter(ctx: WarpContext | null | undefined, git: any, notify: any) {
  if (!ctx || !ctx.ui || typeof ctx.ui.custom !== "function") {
    notify?.("warp: the host UI cannot open the create panel here; create one with the worktree_create tool first, then /warp <name>.", "error");
    return undefined;
  }
  let panelLib = null;
  try {
    panelLib = libRequire("warp-create-panel.js");
  } catch (err) {
    notify?.(`warp: the create panel cannot load (${(err && (err as { message?: unknown }).message) || err}); nothing was created.`, "error");
    return undefined;
  }
  if (!panelLib || typeof panelLib.createWarpCreatePanel !== "function") {
    notify?.("warp: the create panel cannot load; nothing was created.", "error");
    return undefined;
  }
  let helpers = null;
  try {
    helpers = await warpTuiLoader();
  } catch {
    helpers = null;
  }
  const panelCwd = toolCwd(ctx);
  // S2: the ODD picker offers the ODDs that exist in `main`, read from its tree
  // with ONE bounded child here — never on a render or a keystroke, and never
  // from the working tree of whichever checkout this session happens to stand
  // in. A read that cannot answer is an EMPTY list: the picker still opens with
  // its `new odd` entry, so an unreadable `odd/tasks` is never an error.
  let oddOptions = [];
  try {
    if (typeof panelLib.listMainOddTasks === "function") {
      oddOptions = await panelLib.listMainOddTasks({ runAsync: libRunner(git), cwd: panelCwd });
    }
  } catch {
    oddOptions = [];
  }
  // S5 (warp-branch-field): one ODD is one worktree, so an ODD whose checkout
  // already exists is not a choice — the create would only refuse it. The
  // evidence is the RECONCILED pair the create itself resolves against: git's
  // live listing plus the registry rows whose directory still exists, so a stale
  // row for a removed checkout never hides an ODD that is free again.
  const occupiedPaths = await warpOccupiedCheckoutPaths(git, panelCwd);
  let out: any;
  try {
    out = await ctx.ui.custom(
      (hostTui: any, theme: any, _keybindings: unknown, done: (value?: unknown) => void) => panelLib.createWarpCreatePanel({
        cwd: panelCwd,
        changeTypes: WARP_CHANGE_TYPES,
        oddOptions,
        occupiedPaths,
        git,
        helpers,
        hostTui,
        theme,
        principalLayout: true,
        rowsAvailable: () => warpPanelRows(hostTui),
        done,
      }),
    );
  } catch (err) {
    notify?.(`warp: the create panel failed (${(err && (err as { message?: unknown }).message) || err}); nothing was created.`, "error");
    return undefined;
  }
  // Esc cancels the CREATION quietly — no branch, no checkout, no registry row
  // — and hands the SELECTOR back like every other way this flow closes (S7):
  // the user asked for the selector to return after the create flow closes, so
  // a human who changes their mind about the name still picks where the session
  // goes, including any checkout just made. `cancelled` distinguishes this from
  // a refusal; closing the RETURNED selector is what ends the flow.
  if (!out || out.ok !== true) return { closed: true, created: false, cancelled: true };
  // S1/S4 (warp-branch-field): the panel answers the branch it composed and the
  // ODD that names the directory, and the branch travels through UNCHANGED —
  // created when it is absent, adopted when it exists. Nothing derives it from
  // the ODD any more; the create core still owns the branch's own validity.
  const odd = typeof out.odd === "string" ? out.odd.trim() : "";
  if (odd === "") {
    notify?.('warp: the ODD is required: it names the checkout\'s directory (for example "login-ui"); nothing was created.', "error");
    return { closed: true, created: false };
  }
  const branch = typeof out.branch === "string" ? out.branch.trim() : "";
  if (branch === "") {
    notify?.('warp: the branch is required (for example "feat/login-ui"); nothing was created.', "error");
    return { closed: true, created: false };
  }
  const createParams: any = { branch, odd };
  // S2: before anything is written, offer the invoking checkout's pending work:
  // the new worktree is either born from the commit or carries what is pending
  // here. A cancel (Esc / Ctrl+C at the question) is a real outcome — no
  // branch, no checkout, no registry row — and hands the selector back like
  // every other way this flow closes.
  const pending = await askCreatePendingChanges({ ctx, git, fromCheckout: panelCwd });
  if (pending.error) {
    // The one thing a create may never do is silently skip the question: the
    // reason is visible (error level), the creation is refused with nothing
    // written, and the selector comes back like every other closed flow.
    notify?.(`warp: the creation was refused: ${pending.error}; nothing was created (fix the checkout's git state and retry)`, 'error');
    return { closed: true, created: false };
  }
  if (pending.cancelled) {
    // Esc/Ctrl+C at the question cancels the CREATION silently, exactly like
    // `esc` on the panel itself: nothing was written, so nothing is reported.
    return { closed: true, created: false, cancelled: true };
  }
  createParams.changes = pending.copy ? 'all' : 'none';
  // S53: the panel's create — a plain git checkout plus the registry row —
  // reusing the same creation path (validations,
  // refusals, registration), which never prompts. The layout is
  // principal-anchored (S56): the new checkout lands beside the PRINCIPAL
  // checkout even when the panel runs inside a linked worktree, while the
  // branch base is local main (S2).
  //
  // `backgroundHooks` is what makes a confirmed create feel instant: the
  // checkout path is all the warp needs, so the slow setup (install)
  // runs behind it and reports itself when it settles. The pending-change copy
  // is still AWAITED inside the create — it must be complete before the session
  // can move, or the human would switch into a checkout that is missing the
  // work they just asked to carry.
  const created = await worktreeCreateFront().executeWorktreeCreate(createParams, ctx, {
    principalLayout: true,
    backgroundHooks: true,
    ...(typeof notify === 'function' ? { notify } : {}),
  });
  if (created && created.isError) {
    // The refusal is a TOOL result, so its words live in `content[].text`
    // (`toolResultText`): it is reported verbatim, because it already names the
    // cause and the next step. An empty refusal still says something truthful
    // instead of notifying `undefined`.
    const reason = toolResultText(created);
    notify?.(reason !== "" ? reason : "warp: the creation was refused; nothing was created.", "error");
    // S7: the panel closed and the create was attempted, so the caller hands
    // the selector back instead of ending the flow on a refusal.
    return { closed: true, created: false };
  }
  const storedBranch = created && created.details && typeof created.details.branch === "string"
    ? created.details.branch
    : branch;
  // S7: the created checkout is a selector ROW, never an automatic move. The
  // name travels back so the caller can report/focus it; the session stays
  // exactly where it is until the human chooses. `dirtyAsked` tells the caller
  // that the pending-changes question was ALREADY answered in this flow, so the
  // one warp that follows must not ask it again.
  return {
    closed: true,
    created: true,
    worktree: worktreeCloseFront().slugOf(git, storedBranch) || storedBranch,
    branch: storedBranch,
    dirtyAsked: pending.asked === true,
    dirtyCopy: pending.copy === true,
  };
}

async function warpDeleteCheckout(targetPath: string, ctx: WarpContext | null | undefined, deps: any) {
  const git = deps.git;
  const registry = deps.registry;
  const repo = deps.repo;
  const notify = deps.notify;
  const offered = Array.isArray(deps.offered) ? deps.offered : [];
  const principal = deps.principal && typeof deps.principal === "object" ? deps.principal : null;
  const active = typeof deps.active === "string" && deps.active.length > 0 ? deps.active : null;
  let confirmLib = null;
  try {
    confirmLib = libRequire("warp-delete-confirm.js");
  } catch {
    confirmLib = null;
  }
  if (!confirmLib
    || typeof confirmLib.readWarpDeleteEvidence !== "function"
    || typeof confirmLib.warpDeletePrompt !== "function"
    || typeof confirmLib.warpDeleteEvidenceKey !== "function") {
    notify?.("warp: cannot delete a worktree here: the removal disclosure is unavailable; nothing was removed.", "error");
    return;
  }

  // 1. The exact checkout this selector listed, or nothing.
  const target = offered.find((entry: any) => entry && entry.path === targetPath) || null;
  if (!target) {
    notify?.(`warp: refusing to delete ${JSON.stringify(targetPath)}: it is not one of the checkouts this selector listed; nothing was removed.`, "error");
    return;
  }
  const targetState = checkoutState(target.path, repo.root);
  const targetId = targetState.real !== null ? targetState.real : targetState.absolute;
  // The identity the human is shown and the only checkout this removal may
  // ever name: the path the selector listed, which is a live checkout's own
  // realpath (`warpOfferedCheckouts` offers `st.real`). Everything below pins
  // to this value, never to whatever the path resolves to later.
  const approvedReal = targetState.absolute !== null ? targetState.absolute : path.resolve(target.path);

  // 2. The project itself is never a deletion target.
  if (principal && typeof principal.path === "string" && principal.path.length > 0) {
    const principalState = checkoutState(principal.path, repo.root);
    const principalId = principalState.real !== null ? principalState.real : principalState.absolute;
    if (targetId !== null && principalId !== null && targetId === principalId) {
      notify?.(`warp: refusing to delete the principal checkout at ${principal.path}: it is the project itself; nothing was removed.`, "error");
      return;
    }
  }

  // 3. Neither is the checkout this session stands on.
  if (active !== null) {
    const activeState = checkoutState(active, repo.root);
    const activeId = activeState.real !== null ? activeState.real : activeState.absolute;
    const coversTarget = activeId !== null && targetId !== null
      && (activeId === targetId || activeId.startsWith(targetId + path.sep));
    if (coversTarget) {
      notify?.(`warp: refusing to delete the checkout this session is running in (${target.path}): warp to another checkout first; nothing was removed.`, "error");
      return;
    }
  }

  // S7/S8/S9: the SAME active-session guard the close runs, and it runs
  // BEFORE anything reads the pending changes or builds the deletion question.
  // A keypress may never turn into a confirmation dialog for a checkout a live
  // Pi session is working in: the human is told to finish/warp that session
  // first, and the checkout is left exactly as it was. `approvedReal` is the
  // identity the panel listed, so the guard is asked about the same checkout the
  // human is looking at.
  const sessionCheck = await worktreeCloseFront().checkoutSessionGuard({ ctx, target: approvedReal, moduleOn: warpModulesOn === true });
  if (sessionCheck.refused) {
    notify?.(sessionCheck.text, 'error');
    return;
  }

  // 4. Only a checkout THIS PACKAGE created can be closed. S3 makes the directory the
  // record, so a live checkout outside `<repo-name>-worktrees` was never ours to
  // remove; asking about one would be a question a human cannot act on, so it is
  // refused here — before the dialog.
  const mainRootForDelete = principal && typeof principal.path === "string" && principal.path.length > 0
    ? principal.path
    : repo.root;
  if (!registry.isOwnedCheckout(target.path, mainRootForDelete)) {
    notify?.(`warp: refusing to delete ${target.path}: it is a live checkout this package did not create (it is not under ${registry.worktreeDirectoryPath(mainRootForDelete)}); nothing was removed.`, "error");
    return;
  }

  // 5. The BEFORE reading: one snapshot of the exact target (its registered
  // row, its LIVE branch, whether it is still a live checkout) together with
  // the disclosure. The same snapshot is taken again AFTER the answer, and each
  // component is compared with its OWN earlier value — never the live branch
  // against the registry row, which legitimately disagree (the listing offers a
  // sole claimant's CURRENT branch, while the row stores the branch it was
  // registered with; B1: comparing the two refused every such deletion).
  const before = await warpDeleteSnapshot({ git, repo, targetPath: target.path, confirmLib });
  if (before.ok !== true) {
    notify?.(before.text, "error");
    return;
  }
  // 5b. The path must STILL BE the checkout the selector listed. A swap that
  // landed between the listing and this reading leaves every other component
  // identical (two DETACHED checkouts share an unknown live branch and the
  // same disclosure), so the identity is the only fact that reveals it — and
  // it is checked here, before any question is asked about a path that no
  // longer names the checkout the human believes they are answering about.
  if (before.identity.real === null || before.identity.real !== approvedReal) {
    notify?.(`warp: refusing to delete ${target.path}: it no longer resolves to the checkout this selector listed (it now resolves to ${worktreeCloseFront().warpIdentityWords(before.identity)}); nothing was removed — reopen the warp selector to review the checkouts.`, "error");
    return;
  }
  // 5c. The approved DIRECTORY is pinned too, not only its spelling: the
  // device/inode pair of the object at that path. `dev`/`ino` are read from the
  // SAME reading that just matched the selector's identity, and they travel
  // into the shared close, which re-reads them immediately before the remover
  // is launched — that is what catches a path replaced by ANOTHER directory
  // (identical spelling, identical realpath, different object), the one swap a
  // realpath comparison cannot see. An unreadable pair is a REFUSAL: without it
  // the removal cannot say which directory it is about to destroy.
  if (typeof before.identity.dev !== "number" || typeof before.identity.ino !== "number") {
    notify?.(`warp: refusing to delete ${target.path}: the identity of its directory could not be read, so a path replaced by another directory could not be told apart; nothing was removed — retry.`, "error");
    return;
  }
  const approvedPin = { real: approvedReal, dev: before.identity.dev, ino: before.identity.ino };
  const evidence = before.evidence;

  // 5a. FAIL CLOSED on unknown evidence: if the pending work cannot be read —
  // the change summary, the CONTENT fingerprint that binds the counts to real
  // bytes, or the ignored files that die with the checkout — nothing can say
  // what this deletion would destroy, so there is no honest question to ask and
  // no answer that could authorize it.
  const changes = evidence.changes && typeof evidence.changes === "object" ? evidence.changes : null;
  if (!changes || changes.status === "unknown") {
    const reason = changes && typeof changes.reason === "string" && changes.reason.length > 0
      ? changes.reason
      : "the change summary failed";
    notify?.(`warp: refusing to delete ${target.path}: its uncommitted changes could not be read (${reason}), so nothing can say what would be lost; nothing was removed — retry.`, "error");
    return;
  }
  const content = evidence.content && typeof evidence.content === "object" ? evidence.content : null;
  if (!content || content.status !== "known") {
    const reason = content && typeof content.reason === "string" && content.reason.length > 0
      ? content.reason
      : "the pending content could not be fingerprinted";
    notify?.(`warp: refusing to delete ${target.path}: what is pending in it could not be fingerprinted (${reason}), so an identical +/- count could hide different work; nothing was removed — retry.`, "error");
    return;
  }
  const ignored = evidence.ignored && typeof evidence.ignored === "object" ? evidence.ignored : null;
  if (!ignored || ignored.status === "unknown") {
    const reason = ignored && typeof ignored.reason === "string" && ignored.reason.length > 0
      ? ignored.reason
      : "the ignored-file listing failed";
    notify?.(`warp: refusing to delete ${target.path}: the files git ignores there could not be listed (${reason}), so the removal could destroy work nobody was shown; nothing was removed — retry.`, "error");
    return;
  }

  const prompt = confirmLib.warpDeletePrompt(
    { name: target.name, path: target.path, branch: target.branch },
    evidence,
  );

  // 6. Always asked. No permission mode is read on this path.
  if (!ctx || !ctx.ui || typeof ctx.ui.confirm !== "function") {
    notify?.(`warp: cannot delete ${target.path}: this host cannot ask the confirmation a removal requires; nothing was removed.`, "error");
    return;
  }
  let approved = false;
  try {
    approved = await ctx.ui.confirm(prompt.title, prompt.body);
  } catch {
    approved = false;
  }
  if (!approved) {
    notify?.(`worktree delete cancelled: nothing was removed at ${target.path}.`, "info");
    return;
  }

  // 7. Revalidate the EXACT target and its evidence after the answer, so a
  // checkout that changed while the dialog was open is never removed on the
  // strength of what the human read a moment ago.
  const after = await warpDeleteSnapshot({ git, repo, targetPath: target.path, confirmLib });
  if (after.ok !== true) {
    notify?.(after.text, "error");
    return;
  }
  const moved = warpDeleteSnapshotDelta(before, after);
  if (moved.length > 0) {
    notify?.(`refusing to delete ${target.path}: the checkout changed while the confirmation was open (${moved.join("; ")}); nothing was removed — run the delete again to review the new state.`, "error");
    return;
  }

  // 8. The shared close, told its own dialog already happened. `force` still
  // comes only from positive dirty evidence. `expectedReal` carries the
  // approval into the removal itself: the close re-reads the identity right
  // before it names a checkout to a backend, so the narrowest possible window
  // remains between that read and the remover. It also RE-RUNS the
  // active-session guard immediately before the removal, so a session that
  // started working in the checkout while the question was open refuses there
  // (S8: the check precedes the question, and it is repeated after it).
  let result;
  try {
    result = await worktreeCloseFront().executeWorktreeClose({ path: target.path, force: prompt.force === true }, ctx, { approved: true, expectedReal: approvedReal, expectedPin: approvedPin, moduleOn: warpModulesOn === true });
  } catch (err) {
    notify?.(`worktree delete failed at ${target.path}: ${(err && (err as { message?: unknown }).message) || err}; inspect the checkout before retrying.`, "error");
    return;
  }
  if (result && result.isError === true) {
    const reason = toolResultText(result) || "the removal reported no reason";
    notify?.(`worktree delete failed at ${target.path}: ${reason}`, "error");
    return;
  }
  notify?.(`worktree deleted: ${target.name} · ${target.path}; the branch '${target.branch}' is kept.`, "info");
  const caveats = result && result.details && Array.isArray(result.details.warnings)
    ? result.details.warnings
    : [];
  for (const caveat of caveats) {
    if (typeof caveat !== "string" || caveat.length === 0) continue;
    notify?.(caveat, "warning");
  }
  // S7/S8/S9 as they reach the HUMAN: the shared close publishes the
  // active-session guard's caveats in `details.warnings` — a stale presence
  // record, a session it could not attribute, a truncated scan — and this panel
  // is the only surface that removes a checkout now, so here is where that
  // evidence is disclosed (docs/codebase/invariants.md invariant 4: disclosed,
  // never silently dropped). The guard's own strings are passed through
  // verbatim; one notice per caveat, and none of them changes the fact that the
  // removal happened.
}


// Two readings name the same checkout through the same kind of path only when
// every one of these agrees. A realpath that moved is a different checkout; a
// path that became a link (or stopped being one) is a different spelling, so
// whatever a remover resolves it to is no longer the approved target; and a
// `dev`/`ino` pair that moved is a DIFFERENT directory reached through the same
// spelling — the one swap a realpath comparison alone cannot see.
function warpSameIdentity(before: any, after: any) {
  const a = before && typeof before === "object" ? before : {};
  const b = after && typeof after === "object" ? after : {};
  return (a.real ?? null) === (b.real ?? null)
    && a.link === b.link
    && (a.linkTarget ?? null) === (b.linkTarget ?? null)
    && a.exists === b.exists
    && a.isDirectory === b.isDirectory
    && (a.dev ?? null) === (b.dev ?? null)
    && (a.ino ?? null) === (b.ino ?? null);
}


// One reading of the deletion target, taken BEFORE the question and again after
// the answer. Every component is compared with its own twin:
//   - `identity`: the checkout the path resolves to, and whether that path is a
//     symbolic link (see `warpSameIdentity`),
//   - `live`: whether the checkout is still live AND the branch git reports for
//     it (whichever branch it is on — the listing offers a sole claimant's
//     CURRENT branch, so a checkout that was moved to another branch before the
//     dialog is normal and must never look like a mismatch),
//   - `evidence`: the disclosure, whose key covers counts, pending CONTENT and
//     the ignored-file list.
// A component that cannot be read makes the whole snapshot `ok:false`, because
// a comparison against an unreadable value would either pass on nothing or
// refuse on nothing.
async function warpDeleteSnapshot({ git, repo, targetPath, confirmLib }: { git: any; repo: any; targetPath: string; confirmLib: any }) {
  let live;
  try {
    live = await git.listWorktreesAsync(repo.root, { runAsync: libRunner(git) });
  } catch (err) {
    return { ok: false, text: `refusing to delete ${targetPath}: the live worktree listing could not be read (${(err && (err as { message?: unknown }).message) || err}); nothing was removed.` };
  }
  const listing = Array.isArray(live) ? live : [];
  const liveIds = worktreeCloseFront().liveIdentities(listing, repo.root);
  const identityRead = worktreeCloseFront().warpDeleteIdentity(targetPath, repo.root);
  const identity = identityRead.real !== null ? identityRead.real : identityRead.absolute;
  const isLive = identity !== null && identityRead.exists && identityRead.isDirectory && liveIds.has(identity);
  // The branch git reports for THAT identity, never for another spelling of it.
  let liveBranch = null;
  if (isLive) {
    for (const entry of listing) {
      if (!entry || typeof entry.path !== "string" || entry.path.length === 0) continue;
      const entryState = checkoutState(entry.path, repo.root);
      const entryId = entryState.real !== null ? entryState.real : entryState.absolute;
      if (entryId !== identity) continue;
      if (typeof entry.branch === "string" && entry.branch.length > 0) liveBranch = entry.branch;
      break;
    }
  }
  const evidence = await confirmLib.readWarpDeleteEvidence(targetPath, { git });
  return {
    ok: true,
    identity: identityRead,
    live: { present: isLive, branch: liveBranch },
    evidence,
    evidenceKey: confirmLib.warpDeleteEvidenceKey(evidence),
  };
}

// What moved between the confirmed reading and the one taken before the removal,
// in the human's words. An empty list is the only state in which the deletion
// may proceed; every entry names ONE component, so a message never says
// "something changed" without saying what.
function warpDeleteSnapshotDelta(before: any, after: any) {
  const moved = [];
  // FIRST, because it outranks everything else: when the path stopped naming
  // the approved checkout, no other matching component means anything.
  if (!warpSameIdentity(before.identity, after.identity)) {
    const beforeLink = !!(before.identity && before.identity.link === true);
    const afterLink = !!(after.identity && after.identity.link === true);
    const sameResolution = (before.identity.real ?? null) === (after.identity.real ?? null);
    const sameKind = beforeLink === afterLink
      && (before.identity.linkTarget ?? null) === (after.identity.linkTarget ?? null);
    if (!beforeLink && afterLink) {
      moved.push(`its path was replaced by a symbolic link to the other checkout (it now resolves to ${worktreeCloseFront().warpIdentityWords(after.identity)}, not to the confirmed checkout ${worktreeCloseFront().warpIdentityWords(before.identity)})`);
    } else if (beforeLink && !afterLink) {
      moved.push(`its path stopped being a symbolic link (it now names ${worktreeCloseFront().warpIdentityWords(after.identity)})`);
    } else if (sameResolution && sameKind) {
      // Same spelling, same resolved path, same kind of path — and still a
      // different object: the approved directory was moved aside and another
      // directory put at that path, which only the pinned inode can reveal.
      moved.push("the directory at that path was replaced by a different one (the same path, a different directory: the confirmed checkout is no longer there)");
    } else {
      moved.push(`its resolved checkout changed from ${worktreeCloseFront().warpIdentityWords(before.identity)} to ${worktreeCloseFront().warpIdentityWords(after.identity)}`);
    }
  }
  if (before.live.present !== after.live.present) {
    moved.push(after.live.present
      ? "the checkout became live again"
      : "it is no longer a live checkout");
  }
  if (before.live.branch !== after.live.branch) {
    moved.push(`its live branch changed from '${before.live.branch === null ? "unknown" : before.live.branch}' to '${after.live.branch === null ? "unknown" : after.live.branch}'`);
  }
  if (before.evidenceKey !== after.evidenceKey) {
    const beforeContent = before.evidence && before.evidence.content ? before.evidence.content.fingerprint : null;
    const afterContent = after.evidence && after.evidence.content ? after.evidence.content.fingerprint : null;
    const beforeIgnored = before.evidence && before.evidence.ignored ? before.evidence.ignored.files : null;
    const afterIgnored = after.evidence && after.evidence.ignored ? after.evidence.ignored.files : null;
    if (beforeContent !== afterContent) {
      moved.push("its pending content changed");
    } else if (beforeIgnored !== afterIgnored) {
      moved.push("its ignored files changed");
    } else {
      moved.push("its pending work changed");
    }
    moved.push(`confirmed: ${warpEvidenceSummary(before.evidence)}; now: ${warpEvidenceSummary(after.evidence)}`);
  }
  return moved;
}

// One short phrase per evidence read, used only by the refusal above so the
// human can see WHAT moved between the dialog and the removal.
function warpEvidenceSummary(evidence: any) {
  const read = evidence && typeof evidence === "object" ? evidence : {};
  const changes = read.changes && typeof read.changes === "object" ? read.changes : {};
  let pending;
  if (changes.status === "dirty") {
    const files = Number.isFinite(changes.files) ? changes.files : 0;
    pending = `${files} file${files === 1 ? "" : "s"}, +${changes.added}/-${changes.deleted}`;
  } else if (changes.status === "clean") {
    pending = "no pending changes";
  } else {
    pending = "pending changes unknown";
  }
  const aheadMain = read.aheadMain && typeof read.aheadMain === "object" ? read.aheadMain : {};
  let ahead;
  if (aheadMain.status === "ahead") ahead = `${aheadMain.ahead} ahead of main`;
  else if (aheadMain.status === "none") ahead = "not ahead of main";
  else ahead = "commits ahead of main unknown";
  return `${pending}, ${ahead}`;
}

// Warp selector loop (human selector): the S4 bottom panel and its extended
// list from lib/worktree/warp-selector-view.ts, mounted through `ctx.ui.custom` as a
// bottom-anchored, full-width overlay whose height the view computes from its
// own content (S3). Returns undefined when the interaction resolved (warp,
// create, delete or cancel) and "fallback" when the host custom UI or the
// overlay is unusable, so the caller falls through to the plain select path.
// Each iteration re-reads the registry and the live git listing fresh.
//
// S1/S4: this surface warps, creates and asks to DELETE. The worktree edit
// panel and the issue/ODD association write are gone, so the markers read here
// are `warp`, `create`, `delete` and `null` — and `delete` is only ever an
// explicit question asked by a human (`warpDeleteCheckout` above); nothing
// here reads a permission mode, and a worktree is never modified.
// The caller enters this loop only when the host offered its overlay seam (`ctx.ui.custom`), which the
// type keeps optional because a host without one falls back to the plain menu.
async function runWarpSelectorLoop(ctx: WarpContext, git: any, registry: any, repo: any, fromCwd: any, notify: any) {
  let viewLib = null;
  try {
    viewLib = libRequire("warp-selector-view.js");
  } catch {
    return "fallback";
  }
  if (!viewLib || typeof viewLib.createWarpSelectorView !== "function") return "fallback";
  let factsLib = null;
  try {
    factsLib = libRequire("checkout-facts.js");
  } catch {
    factsLib = null;
  }
  const checkoutFacts = factsLib && typeof factsLib.createCheckoutFacts === "function"
    ? (warpFactsFactory !== null ? warpFactsFactory({ repoRoot: repo.root }) : factsLib.createCheckoutFacts({ repoRoot: repo.root }))
    : null;
  let helpers = null;
  try {
    helpers = await warpTuiLoader();
  } catch {
    helpers = null;
  }
  // S21: every child this loop needs is awaited (`git list`, the create's
  // reads), so the panel keeps repainting and taking keys between them.
  const runAsync = libRunner(git);
  // Duplicate-prompt guard: a create from THIS flow already asked the
  // pending-changes question and applied the answer, so the one warp that
  // follows it — and only when it targets the checkout just created — must not
  // ask the same question again (nor copy a second time, which the destination
  // would refuse as an overlap the human cannot resolve). Any other pick keeps
  // the ordinary gate.
  let createDirtyName = null;
  for (;;) {
    let freshLive;
    try {
      // S21: the selector re-reads the live listing on every iteration, so it
      // is awaited — the panel stays repaintable and keyed between reads.
      freshLive = await git.listWorktreesAsync(repo.root, { runAsync });
    } catch (err) {
      notify?.(`warp: cannot list worktrees: ${(err && (err as { message?: unknown }).message) || err}`, "error");
      return undefined;
    }
    // S3: the rows the selector offers ARE Git's listing; there is no document to
    // read, so nothing can fail here and nothing has to be kept in step with it.
    const freshRead = { ok: true, worktrees: registry.checkoutRows(freshLive) };
    noteWarpDiscovery(repo.root, freshLive);
    const freshPrincipal = worktreeCloseFront().principalForName(git, repo.root, repo, freshLive);
    const freshOffered = warpOfferedCheckouts(git, freshRead, freshPrincipal, freshLive, repo.root);
    const freshActive = warpActiveIdentity(freshLive, repo.root, freshPrincipal, fromCwd);
    const freshCurrent = warpTitleEntry(git, freshOffered, freshLive, repo.root, freshActive, fromCwd);
    const withPrincipalFlag = (principal: any, offered: any) => offered.map((entry: any) => ({
      ...entry,
      isPrincipal: !!(principal && entry.path === principal.path),
    }));
    const reload = async () => {
      try {
        const live = await git.listWorktreesAsync(repo.root, { runAsync });
        const read = { ok: true, worktrees: registry.checkoutRows(live) };
        noteWarpDiscovery(repo.root, live);
        const principal = worktreeCloseFront().principalForName(git, repo.root, repo, live);
        const offered = warpOfferedCheckouts(git, read, principal, live, repo.root);
        return warpCheckoutsWithActivity(checkoutFacts, withPrincipalFlag(principal, offered));
      } catch {
        return null;
      }
    };
    // S12: the rows carry their own activity/creation values, so the view
    // orders them newest-first and the footer names both ages; nothing here
    // re-sorts. S1: only the synchronous peek cache is used at mount, so the
    // overlay paints before any git work; the full reads run afterwards and
    // apply to the still-alive component.
    const mountEntries = withPrincipalFlag(freshPrincipal, freshOffered);
    const mountedCheckouts = warpCheckoutsWithCachedActivity(checkoutFacts, mountEntries);
    let out: any;
    try {
      out = await ctx.ui?.custom?.(
        (hostTui: any, theme: any, _keybindings: unknown, done: (value?: unknown) => void) => {
          const view = viewLib.createWarpSelectorView({
            checkouts: mountedCheckouts,
            current: { name: freshCurrent.name, path: freshCurrent.path },
            // S4b: the exclusion is by checkout IDENTITY, so the panel and the
            // extended list never offer the current checkout under a second
            // spelling (a symlink, a `..` segment). The same realpath-with-
            // absolute-fallback identity every other surface uses.
            canonicalPath: (value: string) => {
              const st = checkoutState(value, repo.root);
              if (st.real !== null) return st.real;
              return st.absolute !== null ? st.absolute : value;
            },
            facts: checkoutFacts ? (checkoutPath: string) => checkoutFacts.facts(checkoutPath).then(warpFactsForView) : undefined,
            reload,
            helpers,
            theme,
            hostTui,
            rowsAvailable: () => warpPanelRows(hostTui),
            requestRender: () => {
              try {
                if (hostTui && typeof hostTui.requestRender === "function") hostTui.requestRender();
              } catch {
                // A repaint failure never breaks navigation.
              }
            },
            done,
          });
          // S1 background enrichment: the activity ages arrive after the
          // first frame and are applied to the still-alive component. The
          // view drops late work once it settles, and a failed read can
          // never reject into the host.
          if (checkoutFacts && typeof view.apply === "function") {
            void warpCheckoutsWithActivity(checkoutFacts, mountEntries).then(
              (enriched) => view.apply(enriched),
              () => {},
            );
          }
          return view;
        },
      );
    } catch {
      return "fallback";
    }
    if (out === null || out === undefined) return undefined;
    if (out && typeof out === "object" && out.warp) {
      // Neither view offers the checkout the session already stands in, so a
      // resolved warp is always a real move; the listing is still re-read here
      // and an unknown path changes nothing.
      const chosen = freshOffered.find((entry) => entry.path === out.warp);
      if (!chosen) {
        notify?.(`warp: unknown checkout selection ${JSON.stringify(out.warp)}; nothing was moved.`, "error");
        return undefined;
      }
      const warpOptions = createDirtyName !== null && createDirtyName === chosen.name
        ? { skipDirtyPrompt: true }
        : undefined;
      createDirtyName = null;
      const warpOut = await executeWorktreeWarp(chosen.name, ctx, warpOptions);
      if (warpOut.isError) notify?.(warpOut.text, "error");
      else notifyWarpCopyRefused(notify, warpOut);
      return undefined;
    }
    if (out && typeof out === "object" && out.create === true) {
      const made = await warpCreateAndEnter(ctx, git, notify);
      // S7: once the creation flow CLOSES — created, refused with the reason
      // shown, or cancelled with `esc` — the SELECTOR comes back with a freshly
      // read listing, so the human picks where the session goes, including the
      // checkout just created, which is never entered automatically. Closing
      // that returned selector is what ends the flow.
      if (made && made.closed === true) {
        // Remembered for the next pick only: if it is the checkout this create
        // made AND the question was already answered, the warp reuses that
        // answer instead of asking the same thing twice.
        createDirtyName = made.created === true && made.dirtyAsked === true && typeof made.worktree === "string"
          ? made.worktree
          : null;
        continue;
      }
      return undefined;
    }
    if (out && typeof out === "object" && typeof out.delete === "string") {
      // S4: the keyboard delete. `warpDeleteCheckout` owns every rule (the
      // disclosure, the always-asked confirmation, the post-answer
      // revalidation and the shared close); this loop only hands it the fresh
      // listing it just read, so the request is resolved against the state on
      // screen. The selector then comes back with a re-read listing — removed,
      // declined or refused — exactly like the create flow, so a deletion never
      // closes the panel silently.
      await warpDeleteCheckout(out.delete, ctx, {
        git,
        registry,
        repo,
        notify,
        offered: freshOffered,
        principal: freshPrincipal,
        active: freshActive,
      });
      continue;
    }
    notify?.(`warp: unknown checkout selection ${JSON.stringify(out)}; nothing was moved.`, "error");
    return undefined;
  }
}

// Registered before any gate on purpose, exactly like the `worktree`
// toggle: the switch belongs to the Pi session, so it must exist even
// while the worktree tools themselves are unregistered. Hosts without
// commands simply skip it.
function registerWarpCommand(pi: WarpHost | null | undefined) {
  if (typeof pi?.registerCommand !== "function") return;
  pi.registerCommand("warp", {
    description: "Move this session to another checkout of the project: pick from a selector, or warp <name>",
    handler: async (args: string | undefined, ctx: WarpContext) => {
      const notify = ctx?.ui?.notify;
      const raw = String(args ?? "").trim();
      // S5: one pending warp per session, refused on EVERY front here — the
      // selector is not even opened for a request that cannot run — except for
      // the pending request's own re-dispatched handoff, which is the move this
      // queue exists to perform.
      const earlyHandoff = raw.startsWith(WARP_HANDOFF_PREFIX) ? decodeWarpHandoff(raw) : null;
      const earlyGate = warpPendingGate(
        ctx,
        toolCwd(ctx),
        earlyHandoff && earlyHandoff.ok === true ? earlyHandoff.request : null,
      );
      if (earlyGate.pending && earlyGate.retry !== true) {
        notify?.(`worktree warp: ${warpPendingRefusalText(earlyGate.pending, raw)}`, "error");
        return;
      }
      // A handoff (this session's own queued warp) travels as ONE
      // `@<token>` argument. It is decoded and re-validated here; a rejected
      // token changes nothing and names no part of what it carried. Everything
      // after this point is the ordinary warpath: the same resolver, the same
      // fork/resume rules, the same records.
      if (raw.startsWith(WARP_HANDOFF_PREFIX)) {
        const decoded = decodeWarpHandoff(raw);
        if (!decoded.ok) {
          notify?.(`worktree warp: ${decoded.error}; nothing was moved.`, "error");
          return;
        }
        const moved = await executeWorktreeWarp(decoded.request?.name, ctx, { handoff: decoded.request });
        if (moved && moved.isError) notify?.(moved.text, "error");
        else notifyWarpCopyRefused(notify, moved);
        return;
      }
      // An explicit name skips the selector: the scripted path, reusing
      // `executeWorktreeWarp` unchanged (its notifications, its cancelled
      // outcome, its OSC-7 behaviour).
      if (raw !== "") {
        const parts = raw.split(/\s+/).filter((part) => part.length > 0);
        if (parts.length !== 1) {
          notify?.("worktree warp needs exactly one name: use /warp <name> (the flattened branch slug, or principal).", "error");
          return;
        }
        const out = await executeWorktreeWarp(parts[0], ctx);
        // S20 + R1: a real move shows exactly ONE visible confirmation — the
        // styled warp card delivered to the switched-to session — so the
        // command stays silent on success. Already-there warps emit NOTHING
        // (R1: the session is already where it was asked to go); refusals
        // and cancellations send no card, so only failures still notify here.
        // S9 (warp-queue-boundary): a move that left the requested copy behind
        // says so once — the result text is the card's compact, not a notice.
        if (out.isError) {
          notify?.(out.text, "error");
        } else {
          notifyWarpCopyRefused(notify, out);
        }
        return;
      }
      // No argument: offer the project's checkouts as a selector. The
      // listing is read fresh here (never cached): a checkout created or
      // closed since the session started still shows up correctly. Any
      // listing failure fails closed with an actionable message and
      // changes nothing — no selector, no switch.
      const git = libRequire("worktree-git.js");
      const registry = libRequire("worktree-registry.js");
      const fromCwd = typeof ctx?.cwd === "string" && ctx.cwd.length > 0 ? ctx.cwd : process.cwd();
      // S21: the command's own fresh scan is awaited too.
      const runAsync = libRunner(git);
      let repo;
      try {
        repo = await git.repoIdentityAsync(fromCwd, { runAsync });
      } catch (err) {
        notify?.(notGitRepositoryLine(fromCwd), "info");
        return;
      }
      let live;
      try {
        live = await git.listWorktreesAsync(repo.root, { runAsync });
      } catch (err) {
        notify?.(`warp: cannot list worktrees: ${(err && (err as { message?: unknown }).message) || err}`, "error");
        return;
      }
      // S3: a checkout is offered because Git lists it, not because a document
      // remembers it.
      const read = { ok: true, worktrees: registry.checkoutRows(live) };
      // S14: this fresh scan is the warp-time discovery refresh.
      noteWarpDiscovery(repo.root, live);
      // The popup: `runWarpSelectorLoop` mounts the redesigned overlay
      // (popup + extended list) when the host offers ctx.ui.custom. S1/S4:
      // the popup warps, creates, and asks to delete with `ctrl+d`; the edit
      // panel is gone, so a cancel/Esc simply reopens.
      const useCustomWarp = ctx && ctx.ui && typeof ctx.ui.custom === "function";
      if (useCustomWarp) {
        const handled = await runWarpSelectorLoop(ctx, git, registry, repo, fromCwd, notify);
        if (handled !== "fallback") return;
        // "fallback": the host custom UI is unusable here — fall through
        // to the plain select path below, unchanged.
      }
      const principal = worktreeCloseFront().principalForName(git, repo.root, repo, live);
      const offered = warpOfferedCheckouts(git, read, principal, live, repo.root);
      const active = warpActiveIdentity(live, repo.root, principal, fromCwd);
      // The active checkout is never an option: it stays out of the list
      // and travels in the title as text instead.
      const others = offered.filter((entry) => entry.path !== active);
      if (others.length === 0) {
        notify?.("warp: no other checkout to move the session to", "info");
        return;
      }
      // The host `select` primitive has no non-selectable rows, so the
      // active checkout travels in the title and `Esc`/undefined is the
      // cancel path. The create entry stays last: it is visually distinct
      // from the checkout rows and never collides with one; it opens the
      // single create panel.
      const current = warpTitleEntry(git, offered, live, repo.root, active, fromCwd);
      const title = `Warp session · current: ${current.name} ${current.path}`;
      const options = [...others.map((entry) => `${entry.name} — ${entry.path}`), WARP_CREATE_ENTRY];
      if (typeof ctx?.ui?.select !== "function") {
        notify?.("warp: the host UI cannot open a checkout selector here; pass a name instead: /warp <name>.", "error");
        return;
      }
      let picked;
      try {
        picked = await ctx.ui.select(title, options);
      } catch {
        picked = undefined;
      }
      // `Esc` cancels silently: no notification, no write, no switch.
      if (picked === undefined) return;
      // The final entry opens the create panel through the existing create
      // path and STOPS there (S7): this host has no custom component to hand
      // back to, so the flow ends after the creation (or its cancellation)
      // instead of moving the session — the next `/warp` lists the
      // checkout just made, and the human picks where to go.
      if (picked === WARP_CREATE_ENTRY) {
        await warpCreateAndEnter(ctx, git, notify);
        return;
      }
      const chosen = others.find((entry) => `${entry.name} — ${entry.path}` === picked);
      if (!chosen) {
        notify?.(`warp: unknown checkout selection ${JSON.stringify(picked)}; nothing was moved.`, "error");
        return;
      }
      const out = await executeWorktreeWarp(chosen.name, ctx);
      // S20 + R1: same single-confirmation rule as the explicit path above:
      // success stays silent (the card is the confirmation), already-there
      // stays silent, only failures notify. S9: a refused carry-copy is
      // disclosed in one line, because the move did happen without it.
      if (out.isError) {
        notify?.(out.text, "error");
      } else {
        notifyWarpCopyRefused(notify, out);
      }
    },
  });
}

// The turn boundary, in the core's own `turn_end` observation and after the issues rail's re-sync. Pi
// delivers a queued input at the end of the current assistant turn, after its tool calls and before
// the next model call; a pending warp takes effect at that SAME boundary. When the run itself is the
// only thing still blocking a pending record AND the turn that just ended executed tools, the module
// ends the run through `ctx.abort()`, ONCE, so the move lands where a queued input would. Nothing is
// ever sent to the agent: an instruction to a model can be ignored — a text-only answer follows it and
// no later boundary exists for a safety net — while the abort is deterministic. A turn that executed no
// tool result is the agent's final answer: the run settles on its own, and the boundary aborts nothing.
// A record with real workload pending aborts nothing either, and the handler never returns a boundary
// proposal (the `entries` and `continue` fields stay exactly as the host proposed them).
//
// The abort must land BETWEEN provider requests, so the module decides SYNCHRONOUSLY here — before it
// awaits anything — from the record's last sampled activity and the event's own tool evidence, and only
// an absent or stale sample falls back to an awaited re-read. Ending the run after a read is what cut
// an assistant message that carried tool calls and repainted every one of them as a failed `Operation
// aborted` result. Nothing on this path may await before that decision: `ctx.abort()` fires inside the
// call below, in the same synchronous stretch as the host's `turn_end`.
async function warpTurnBoundary(event: unknown, ctx: WarpContext | null | undefined): Promise<void> {
  try {
    const lib = libRequire("worktree-warp-busy.js");
    if (!lib || typeof lib.pendingWarpTurnBoundary !== "function") return;
    const abort = ctx && typeof ctx.abort === "function" ? () => { ctx.abort?.(); } : null;
    const toolResults = (event as { toolResults?: unknown } | null | undefined)?.toolResults;
    const sawTools = Array.isArray(toolResults) && toolResults.length > 0;
    await lib.pendingWarpTurnBoundary({ abort, sawTools });
  } catch {
    // A turn boundary must never break the host.
  }
}

// The settle boundary, one tick per pending record: a queued warp starts as soon as Pi settles — the
// counters were already zero while the assistant was thinking, and this is the first moment the host
// accepts the dispatch — instead of on the next poll. The poller stays as the fallback for a workload
// that outlives settle (a background job, an agent task) and for a dispatch the host rejects. The
// record's own `dispatching` guard makes the boundary and a concurrent poll dispatch it at most once,
// and a throwing tick never breaks the host.
async function warpSettleTick() {
  try {
    const lib = libRequire("worktree-warp-busy.js");
    if (!lib || typeof lib.pendingWarpKeys !== "function" || typeof lib.pendingWarpTick !== "function") return;
    for (const key of lib.pendingWarpKeys()) {
      try {
        await lib.pendingWarpTick(key);
      } catch {
        // One record's failure never stops the others from being ticked.
      }
    }
  } catch {
    // A settled handler must never break the host.
  }
}

// The two pieces this entry contributes, and the ids are stable so a `/reload` replaces its own
// instead of doubling them. Neither ends a chain: the boundary and the teardown both mutate state the
// core's own handler owns the position of.
function registerWarpPieces() {
  registerPiece("odd-worktree/warp/turn_end", {
    id: "warp-turn-boundary",
    priority: 10,
    run: (event: unknown, ctx: WarpContext | null | undefined) => warpTurnBoundary(event, ctx),
  });
  registerPiece("odd-worktree/warp/session_shutdown", {
    id: "warp-session-teardown",
    priority: 10,
    run: (event: unknown, ctx: WarpContext | null | undefined) => {
      forgetPendingWarp(ctx);
      forgetInFlightWarpTools();
    },
  });
}

// The group's registration: the load's one lib read, the surfaces the host takes from this entry, the
// two events nobody else answers, and the two pieces of the moments the core owns.
//
// The `libRequire` is HERE, at registration, and not left to an event: it drops this load's lib subtree
// from the require cache on its FIRST call (one load, one fresh read), and a first call made from an
// event purges mid-session — handing the next reader a fresh module and forgetting every seam a suite
// had patched onto the old one.
function registerWarpEntry(pi: WarpHost) {
  libRequire("modules.js");
  if (warpModulesOn !== true) return;
  // A host that refuses a registration keeps what it accepted: a refused surface costs that surface,
  // never the rest of the package. The same posture as the core's own registration.
  try {
    // `/warp` is the ONE entry point of the warp queue: no agent surface moves the session, so the
    // command is where a handoff waits and lands, and the host API the queue re-dispatches it through
    // is the one registered here.
    setWarpHandoffHost(pi);
    registerWarpMessageRenderer(pi);
    // The durable fallback of the queued line needs a renderer for its own entry type, exactly like
    // Pi's `restored N messages` line. A host without the seam simply never shows the fallback.
    registerWarpQueueEntryRenderer(pi);
    registerWarpCommand(pi);
    if (typeof pi.on !== "function") return;
    // The in-flight tool counter. The host emits `tool_execution_start` / `tool_execution_end` for
    // EVERY tool execution of the session — its own `bash`, `read` and the rest, not only this
    // package's tools — so that pair is the "something is executing" fact a warp waits for.
    pi.on("tool_execution_start", (event) => warpNoteToolExecution(event, false));
    pi.on("tool_execution_end", (event) => warpNoteToolExecution(event, true));
    pi.on("agent_settled", () => warpSettleTick());
    registerWarpPieces();
  } catch {
    // Whatever the host refused, every other entry of this package still loads.
  }
}

export default function (pi: WarpHost) {
  // Nothing of this package registers without a compatible published object, and `/warp` is a surface.
  // A slot another plugin filled with an incompatible object first ("first wins") is not one this
  // package may load on, so the command, the card and the queue stay out.
  if (issuesSidebarShellApi() === null) return;
  // `Worktrees+` is read ONCE, here, like every entry reads its own switch: a change made on the
  // `Tools` page lands on the next load.
  try {
    warpModulesOn = libRequire("modules.js").readModules(issuesSidebarShellApi()).worktrees === true;
  } catch {
    warpModulesOn = false;
  }
  registerWarpEntry(pi);
}

// The surface the suites read off the composed package, exactly as the monolith exported it: the move,
// the terminal notice it emits, the TUI seam the panels resolve through, the question and the facts
// seams they are driven by, and the two fork-source readers.
export { executeWorktreeWarp, emitOsc7, setWarpTuiLoader, setWarpDirtyAsker, setWarpFactsFactory, setWorktreeCardHelpers, warpCreatePreflight, warpForkSourceUsable };
