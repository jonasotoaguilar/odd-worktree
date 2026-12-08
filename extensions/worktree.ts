// The WORKTREE group as its own extension: the two agent tools (`worktree_create`, `worktree_list`)
// with the renderers their cards paint through, and the two refusals that keep a session from taking
// work out of the ODD's own checkout — beside the startup scan that lists the project's live
// checkouts once a session starts.
//
// Pi loads each entry as an INDEPENDENT module instance, in `readdirSync` order, so no two
// entries share in-memory module state and none may rely on having loaded first. That is why every
// top-level name here is unique across the entries, and why the four call-shape readers below are
// this file's own copies of the core's: a name one entry binds cannot be read by another.
//
// The checkout LIFECYCLE has two callers that are not this entry: the `/warp` panel creates and
// deletes checkouts through the same code the two tools run, and a module of one entry cannot reach
// another's scope. So the front both callers run lives in `lib/worktree/` — `worktree-create-front.ts`
// and `worktree-close-front.ts` — and this entry holds what only a host surface needs: the tool
// definitions, the card renderers, the two refusals and the discovery scan. The close front's
// `checkoutSessionGuard` takes `Worktrees+` as `moduleOn`, the reading THIS load made, because a lib
// module cannot see the core's module map, and a caller that omits it fails closed on the guard.
//
// WHERE the refusals SIT is the core's, and that is the contract: Pi loads entries in `readdirSync`
// order, so a `tool_call` observation of this file's own could not promise to refuse before the
// skills rules or the CodeGraph join. The two guards arrive as pieces on
// `odd-worktree/worktree/tool_call` (`lib/extension-support/process-slot.ts`), in the order the
// monolith registered them, and the core keeps ONE observation that asks them first of everything.
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { resolveCardMetrics } from "../lib/extension-support/card-metrics.ts";
import { isLiveGitRecord } from "../lib/extension-support/checkouts.ts";
import { oddChildSession, toolCwd } from "../lib/extension-support/context.ts";
import { libRequire, libRunner } from "../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../lib/extension-support/process-slot.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
import { beginStartupTask, startupTaskLive, trackStartupTask } from "../lib/extension-support/startup-tasks.ts";
import { memoizedDefaultBranch, memoizedRepoIdentity } from "../lib/extension-support/worktree-git-caches.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). Pi's discovery
// is a directory listing, not a sorted walk, so this entry may be the first one loaded and the core's
// own import has not run yet: without this the gate would answer "absent" and the tools would
// silently not register. It publishes the object and does nothing else — the shell surfaces are still
// armed by the core's own factory.
import "../lib/shell-api/api.ts";

const worktreeRequire = createRequire(import.meta.url);

// A `tool_call` / `tool_result` event (the aliases are the shapes older events used) and the context a
// call runs in, narrowed to what the two refusals read.
interface WorktreeToolEvent {
	toolName?: unknown;
	tool?: unknown;
	name?: unknown;
	args?: unknown;
	input?: Record<string, unknown>;
	params?: unknown;
	arguments?: unknown;
	cwd?: unknown;
}

interface WorktreeCallContext {
	cwd?: unknown;
}

// The arguments the two agent tools take, each handed on exactly as it arrived.
interface WorktreeToolParams {
	odd?: unknown;
	branch?: unknown;
	base?: unknown;
	copy_changes?: unknown;
	all?: unknown;
}

// The three PI-TUI measurements a card renders with, and the one factory pair the two tools' cards are
// cached on.
interface WorktreeCardMetrics {
	visibleWidth: (text: string) => number;
	truncateToWidth: (text: string, width: number, ellipsis?: string) => string;
	wrapTextWithAnsi: (text: string, width: number) => string[];
}

interface WorktreeToolCardsCache {
	metrics: any;
	cards: any;
}

// What the two tools ask of the host: the tool registry, and the `session_start` hook the discovery
// scan is dispatched from.
interface WorktreeHost {
	// Called without a presence check: a host that refuses them is the registration's try/catch.
	registerTool: (tool: unknown) => unknown;
	on: (event: string, handler: (event: WorktreeToolEvent, ctx: WorktreeCallContext) => unknown) => unknown;
}

// The `Worktrees+` switch THIS load read, kept for the one fact that outlives the gate below: the
// close front's active-session guard answers `module-off` for a load whose switch was off, and a
// module of `lib/` cannot read the document an entry read. Set before the gate, always from the same
// document the core reads.
let worktreeModulesOn = false;

// The tool name, the arguments and the touched paths across the `tool_call` / `tool_result` shapes,
// read HERE because the core's own readers are module-scoped there and Pi gives each entry its own
// module. A `tool_result` carries `toolName` and `input`; the aliases cover the shapes older events
// used. The two guards below judge a call with them, exactly as the monolith's did.
function worktreeToolNameOf(event: WorktreeToolEvent) {
  if (!event || typeof event !== "object") return undefined;
  const name = event.toolName ?? event.tool ?? event.name;
  return typeof name === "string" ? name : undefined;
}

function worktreeArgsOf(event: WorktreeToolEvent): unknown {
  if (!event || typeof event !== "object") return undefined;
  return event.args ?? event.input ?? event.params ?? event.arguments;
}

// Path arguments across the tool_call / tool_result shapes: the file tools
// carry the document under `path` (accepted aliases cover older shapes).
function worktreeTouchedPaths(args: unknown): string[] {
  const out: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === "string" && value.length > 0) out.push(value);
  };
  if (typeof args === "string") {
    push(args);
    return out;
  }
  if (!args || typeof args !== "object") return out;
  const shape = args as { path?: unknown; file?: unknown; filePath?: unknown; filename?: unknown; target?: unknown; paths?: unknown; files?: unknown };
  const direct = shape.path ?? shape.file ?? shape.filePath ?? shape.filename ?? shape.target;
  if (Array.isArray(direct)) direct.forEach(push);
  else push(direct);
  const plural = shape.paths ?? shape.files;
  if (Array.isArray(plural)) plural.forEach(push);
  return out;
}

function worktreeEventCwd(event: WorktreeToolEvent | null | undefined, ctx: WorktreeCallContext | null | undefined): string {
  if (ctx && typeof ctx.cwd === "string" && ctx.cwd.length > 0) return ctx.cwd;
  if (event && typeof event.cwd === "string" && event.cwd.length > 0) return event.cwd;
  return process.cwd();
}

// The visible text of a TOOL result — the shape `textResult`/`errorResult` build:
// `{ content: [{ type: "text", text }] }`. A warp failure is a DIFFERENT shape (`{ text }`), so a
// refusal forwarded from a tool call must be flattened here: reading `.text` off a tool result yields
// undefined, and the reason then never reaches the human at all. Both shapes are accepted exactly as
// they are; nothing is invented. This entry's own copy, like the call-shape readers above: the core
// keeps its own for the text it forwards.
function worktreeResultText(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const shape = result as { text?: unknown; content?: unknown };
  if (typeof shape.text === "string" && shape.text.length > 0) return shape.text;
  const parts = Array.isArray(shape.content) ? shape.content : [];
  return parts
    .map((part: { text?: unknown }) => (part && typeof part.text === "string" ? part.text : ""))
    .filter((text) => text.length > 0)
    .join("\n");
}

// Marks a TypeBox property optional. Production `Type` is the full TypeBox
// export, but older test doubles stub only the constructors the tools
// needed; falling back to the bare schema keeps the module loadable there
// while production still gets true optionals. (The string-or-array `Union`
// helper went with the `worktree_warp` tool's `changes` option, T6/S3.)
function opt(schema: unknown): unknown {
  if (Type && typeof Type.Optional === "function") return Type.Optional(schema);
  return schema;
}

// Bash and write guards reuse the repository identity for a checkout. The memo is the
// process-wide one in `lib/extension-support/worktree-git-caches.ts`, so an entry that judges the
// same checkout never asks git for an identity another entry already knows.
function cachedRepoIdentity(git: any, cwd: unknown) {
  const key = String(cwd);
  return memoizedRepoIdentity(key, () => git.repoIdentity(key));
}



// One git text read: a fixed argv with a bounded timeout (invariant 9), or undefined
// for any answer that is not a value. Never throws.
function readGitTextSync(git: any, cwd: unknown, args: string[]): string | undefined {
  try {
    if (!git || typeof git.runArgv !== "function") return undefined;
    const result = git.runArgv("git", args, { cwd, timeoutMs: 5000 });
    if (!result || result.status !== 0) return undefined;
    const text = String(result.stdout || "").trim();
    return text.length > 0 ? text : undefined;
  } catch {
    return undefined;
  }
}

// S5: the repository's own default branch, resolved exactly like the create's base
// (`lib/worktree/worktree-create.ts`): a local `main`, else the branch `origin/HEAD` names,
// else `init.defaultBranch`. A candidate whose ref does not resolve is passed over, so
// there is no `main`/`master` allowlist. Undefined when nothing resolves — the guard
// then refuses no switch (S8), because the real default must stay reachable.
function resolveDefaultBranch(git: any, root: unknown): string | undefined {
  const candidates: Array<{ branch: string; ref: string }> = [{ branch: "main", ref: "refs/heads/main" }];
  const originHead = readGitTextSync(git, root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (typeof originHead === "string") {
    const remoteBranch = originHead.replace(/^origin\//, "");
    if (remoteBranch.length > 0) candidates.push({ branch: remoteBranch, ref: `refs/remotes/origin/${remoteBranch}` });
  }
  const configured = readGitTextSync(git, root, ["config", "--get", "init.defaultBranch"]);
  if (typeof configured === "string") candidates.push({ branch: configured, ref: `refs/heads/${configured}` });
  for (const candidate of candidates) {
    if (readGitTextSync(git, root, ["rev-parse", "--verify", "--quiet", candidate.ref])) return candidate.branch;
  }
  return undefined;
}

// The default branch memo is the process-wide one in
// `lib/extension-support/worktree-git-caches.ts`, bounded and most-recently-used exactly like the
// repository identity above: a session switches branches in a handful of checkouts, and a `bash`
// call must never pay a spawn per call. The answer is a random-access fact of the checkout, so it is
// resolved once per root per process, and "no resolvable default" is itself an answer worth caching.
function cachedDefaultBranch(git: any, root: unknown): string | undefined {
  const key = String(root);
  return memoizedDefaultBranch(key, () => resolveDefaultBranch(git, key));
}

// S4: the branch that checkout is on RIGHT NOW, read fresh at each judgement and
// NEVER memoized the way `cachedDefaultBranch` is. The branch a checkout points at is
// the one fact a process must not remember: it changes outside this process — a switch
// in another session, a `worktree_create`, a rebase — so a remembered answer would
// judge the next call against a branch that checkout left long ago. A detached HEAD
// and a read that fails both answer undefined, and the guard refuses no switch then.
function readCurrentBranch(git: any, root: unknown): string | undefined {
  return readGitTextSync(git, root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
}

// The two refusals (S1–S6, S8–S10): the `bash` commands which would take work out of the ODD's own
// checkout, and the `edit`/`write` into the principal checkout while it sits on the default branch.
// The decisions are `lib/worktree/worktree-guard.ts`'s — text and paths only — and this file is the
// wiring that hands them the git answers they need, which is the only part that touches git.
// Nothing is registered here but the two pieces: the guards add no command, no tool, no option and no
// setting (S7).
//
// S8: a handler never throws, because a thrown `tool_call` handler blocks the tool fail-safe. It
// returns `{block: true, reason}` to refuse the call and `undefined` to let the host run it, exactly
// like a handler that has nothing to say.

// The registered `tool_call` handler: the guard's one host surface. A non-`bash` call
// returns before any module is read, and the git answers ride in as the guard's seams:
// the identity and the default branch memoized per checkout, the current branch read
// on demand, so the hot path costs one `Map` hit per call plus one git read for a
// switch.
// Worktree creation and the principal checkout's branch are the ORCHESTRATOR's actions: a subagent child is
// handed the worktree it works in and never creates one or leaves the default branch, so neither worktree
// guard judges a child (`GENTLE_PI_AGENTS_CHILD`, the signal the prompt blocks use).
function guardWorktreeBashCall(event: WorktreeToolEvent, ctx: WorktreeCallContext) {
  try {
    // `ODD_WORKTREE_GUARD=0` turns the guards off for this process, the way
    // `ODD_WORKTREE_PROMPT=0` turns off the prompt blocks. Read per call: a guard is
    // cheap, and an escape hatch that needs a restart is not one.
    if (process.env.ODD_WORKTREE_GUARD === "0") return undefined;
    if (oddChildSession()) return undefined;
    if (!event || event.toolName !== "bash") return undefined;
    const guard = libRequire("worktree-guard.js");
    if (!guard || typeof guard.decideBashGuard !== "function") return undefined;
    const git = libRequire("worktree-git.js");
    const input = event.input || {};
    const decision = guard.decideBashGuard({
      toolName: event.toolName,
      command: input.command,
      cwd: worktreeEventCwd(event, ctx),
      repoIdentity: (cwd: string) => cachedRepoIdentity(git, cwd),
      defaultBranch: (root: string) => cachedDefaultBranch(git, root),
      currentBranch: (root: string) => readCurrentBranch(git, root),
      pathExists: (cwd: string, value: string) => fs.existsSync(path.resolve(cwd, value)),
    });
    if (decision && decision.block === true && typeof decision.reason === "string") {
      return { block: true, reason: decision.reason };
    }
    return undefined;
  } catch {
    // S8: the guard never throws into the host, and a command it cannot judge passes.
    return undefined;
  }
}

// S4 (T3): the WRITE guard's `tool_call` handler, a sibling of the bash one on the same
// hook. An `edit` or `write` whose path lies inside the primary checkout, while that
// checkout is on the repository's default branch, is refused with one sentence (L1:
// the human chose a block, not a warning). Every other tool, and every path outside the
// session's own repository — tmp, another repository, a linked worktree (L2) — passes,
// and the same `ODD_WORKTREE_GUARD=0` switch turns it off with the bash guards.
//
// It reads the touched paths the naming handler already reads (`oddTouchedPaths` over
// the call's own arguments) and its cwd the same way (`oddEventCwd`), and hands the
// guard the SAME memoized identity/default-branch seams, so the two guards can never
// disagree about which checkout the session stands in. The current branch is read
// fresh for every judgement: the checkout's own answer, never a remembered one.

const WRITE_GUARD_TOOLS = new Set(["edit", "write"]);

function guardWorktreeWriteCall(event: WorktreeToolEvent, ctx: WorktreeCallContext) {
  try {
    if (process.env.ODD_WORKTREE_GUARD === "0") return undefined;
    if (oddChildSession()) return undefined;
    const toolName = worktreeToolNameOf(event);
    if (toolName === undefined || !WRITE_GUARD_TOOLS.has(toolName)) return undefined;
    const paths = worktreeTouchedPaths(worktreeArgsOf(event));
    if (paths.length === 0) return undefined;
    const guard = libRequire("worktree-guard.js");
    if (!guard || typeof guard.decideWriteGuard !== "function") return undefined;
    const git = libRequire("worktree-git.js");
    const decision = guard.decideWriteGuard({
      toolName,
      paths,
      cwd: worktreeEventCwd(event, ctx),
      repoIdentity: (cwd: string) => cachedRepoIdentity(git, cwd),
      // The owner of a written path's directory is read live (only for a path already
      // inside the principal), because a nested worktree can appear during the session.
      ownerIdentity: (dir: unknown) => git.repoIdentity(String(dir)),
      defaultBranch: (root: string) => cachedDefaultBranch(git, root),
      currentBranch: (root: string) => readCurrentBranch(git, root),
    });
    if (decision && decision.block === true && typeof decision.reason === "string") {
      return { block: true, reason: decision.reason };
    }
    return undefined;
  } catch {
    // S8: the guard never throws into the host, and a call it cannot judge passes.
    return undefined;
  }
}


// ---- the two tools' own cards ----
//
// Both tool definitions render their call and result through `lib/worktree/worktree-cards.ts`, the
// renderer that draws on the substrate of `lib/cards/shell-card.ts`. The host seam is `renderCall` /
// `renderResult` on a ToolDefinition registered through `defineTool` + `pi.registerTool`
// (@earendil-works/pi-coding-agent `dist/core/extensions/types.d.ts`), and the measurement those
// cards need sits on the process-wide slot `lib/extension-support/card-metrics.ts`: the file card,
// the message cards, the jobs, image and CodeGraph cards ask for the SAME measurement from entries of
// their own, and a module variable here would be one measurement per entry.
let worktreeToolCardsCache: WorktreeToolCardsCache | undefined;

function loadRuntimeWorktreeEntryCardMetrics(): WorktreeCardMetrics | null {
  try {
    const tui = worktreeRequire("@earendil-works/pi-tui");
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

// The measurement the two cards render with: the injected one if a suite set one, otherwise this
// entry's own runtime lookup, which runs once per process. A host without the host package draws both
// cards as plain text instead of failing the load.
function resolveWorktreeEntryCardMetrics() {
  return resolveCardMetrics(loadRuntimeWorktreeEntryCardMetrics);
}

// One factory per metrics identity, so a render never rebuilds the cards. The
// cards need no host handle: expansion is each card's own choice, kept in the
// render context's row state, and the host's `ctrl+o` flag arrives on that same
// context.
function worktreeCardRenderer(toolName: string, metrics: any) {
  const cached = worktreeToolCardsCache;
  if (cached !== undefined && cached.metrics === metrics) return cached.cards.renderer(toolName);
  const cards = libRequire("worktree-cards.js").createWorktreeCards({ metrics });
  const created = { metrics, cards };
  worktreeToolCardsCache = created;
  return created.cards.renderer(toolName);
}

function plainTextComponent(text: unknown) {
  const lines = String(text).split("\n");
  return {
    render() { return lines; },
    invalidate() {},
  };
}

// The heading the plain fallback shows: the tool's own name plus the one
// argument that changes what it does, in the same words the card's detail uses.
function worktreeCallPlainText(toolName: string, args: unknown) {
  const value = (args !== null && typeof args === "object" ? args : {}) as { branch?: unknown; all?: unknown };
  const detail = toolName === "worktree_create"
    ? (typeof value.branch === "string" && value.branch.length > 0 ? ` ${value.branch}` : "")
    : (value.all === true ? " all" : "");
  return `${toolName.replace("_", " ")}${detail}`;
}

/** The two render hooks one tool definition carries, bound to that tool's card. */
function worktreeToolRenderers(toolName: string) {
  return {
    // The card frames itself in both styles; without this the host wraps every tool in its own filled box, and a neon
    // frame drawn inside it is two designs at once.
    renderShell: "self",
    renderCall(args: unknown, theme: unknown, context: unknown) {
      const metrics = resolveWorktreeEntryCardMetrics();
      if (metrics !== null) {
        try {
          return worktreeCardRenderer(toolName, metrics).renderCall(args, theme, context);
        } catch {
          // The card is presentation; the call is never lost to it.
        }
      }
      return plainTextComponent(worktreeCallPlainText(toolName, args));
    },
    renderResult(result: unknown, options: unknown, theme: unknown, context: unknown) {
      const metrics = resolveWorktreeEntryCardMetrics();
      if (metrics !== null) {
        try {
          return worktreeCardRenderer(toolName, metrics).renderResult(result, options, theme, context);
        } catch {
          // The card is presentation; the tool's own answer is never lost to it.
        }
      }
      return plainTextComponent(worktreeResultText(result));
    },
  };
}

/** S1: the `worktree_create` tool's own front — the ported request and nothing else. */
async function executePortedWorktreeCreate(params: WorktreeToolParams | null | undefined, ctx: unknown) {
  const { runPortedWorktreeCreate } = libRequire("worktree-create-front.js");
  return runPortedWorktreeCreate({
    request: {
      odd: params ? params.odd : undefined,
      branch: params ? params.branch : undefined,
      copy_changes: params ? params.copy_changes === true : false,
      // Only the agent tool carries a base; the panel's create never does.
      base: params ? params.base : undefined,
    },
  }, ctx);
}

const worktreeCreateTool = defineTool({
  name: "worktree_create",
  label: "Worktree Create",
  // S1: no `exposure`, so the host's `direct` stands and a bare call resolves.
  // `codemode` put the tool behind `tools.worktree_create(...)` inside a script
  // while its sibling `worktree_list` stayed direct, and the prompt names both
  // bare: the asymmetry is what a bare call reported as "Tool not found".
  description: "Create a Git worktree for this clone at <repo-parent>/<repo-name>-worktrees/<odd>, starting from the base branch (main when it exists, or the branch `base` names). `odd` names the ODD this worktree serves and is REQUIRED: it IS the checkout's directory name. The branch is created with the worktree when it does not exist and checked out when it is free; no command ever passes --force. `copy_changes` carries the uncommitted changes of the checkout the call was made from — not necessarily the canonical main checkout — and that source checkout keeps them.",
  parameters: Type.Object({
    odd: Type.String({ description: "The ODD this worktree serves, and the name of its directory under <repo-name>-worktrees. One path segment (letters, digits, dash, underscore, dot). It need not exist as a file." }),
    branch: Type.String({ description: "The branch this worktree works on. It is created with the worktree when it does not exist and checked out when it is free." }),
    base: opt(Type.String({ description: "The branch the new branch starts from, instead of main: for example `dev` in a git-flow repository, or a feature branch to resume from. A local branch is used first, then `origin/<base>`. Omitted, the base is main as always. It only applies when the branch is created: with an existing branch it is refused." })),
    copy_changes: opt(Type.Boolean({ description: "Omitted or false copies nothing. true carries the uncommitted changes of the checkout the call was made from — the one the session stands in, not necessarily the main checkout — staged and unstaged plus untracked non-ignored files, into the new worktree; the source checkout keeps them." })),
  }),
  ...worktreeToolRenderers("worktree_create"),
  async execute(toolCallId: unknown, params: WorktreeToolParams | undefined, signal: unknown, onUpdate: unknown, ctx: unknown) {
    return executePortedWorktreeCreate(params || {}, ctx);
  },
});

// ---- worktree_list (S2, S3) ----
//
// Git's own listing is the whole answer: which checkouts exist and which branch each
// one holds. lib/worktree/worktree-registry.ts adds the one rule Git does not carry — which of
// them this package created, by the canonical
// `<repo-parent>/<repo-name>-worktrees/<odd>` directory — and lib/worktree/worktree-list.ts
// decides what a reader sees. This front only feeds them. The listing is READ-ONLY:
// it reads no document (there is none), writes nothing and prunes nothing.

async function executePortedWorktreeList(params: WorktreeToolParams | undefined, ctx: unknown) {
  const { textResult, errorResult } = libRequire("worktree-create-front.js");
  const git = libRequire("worktree-git.js");
  const list = libRequire("worktree-list.js");
  const cwd = toolCwd(ctx);
  const runAsync = libRunner(git);

  let repo;
  try {
    repo = await git.repoIdentityAsync(cwd, { runAsync });
  } catch {
    return errorResult(`not a git repository: ${cwd}`, { tool: "worktree_list" });
  }
  let entries;
  try {
    entries = await git.listWorktreesAsync(repo.root, { runAsync });
  } catch (err) {
    return errorResult(`could not list the worktrees of ${repo.root}: ${(err && (err as { message?: unknown }).message) || err}`, { tool: "worktree_list" });
  }
  const main = entries[0];
  if (main === undefined) return errorResult(`could not list the worktrees of ${repo.root}`, { tool: "worktree_list" });
  // The canonical main root decides the directory a checkout must live in to be one
  // of ours, so a session standing in a linked worktree still lists the same set.
  let mainRoot = main.path;
  try {
    mainRoot = fs.realpathSync(main.path);
  } catch {
    // Git's own spelling is all it answered.
  }
  // Git keeps the administrative record of a checkout deleted outside Pi and marks
  // it prunable, so the record and the directory disagree and the row would name a
  // checkout nothing sits at. Invariant 11 settles it: one that does not exist is
  // simply not listed. The same `isLiveGitRecord` predicate the create and the close
  // pre-check already trust decides it, so the listing keeps no second opinion.
  const listed = [main, ...entries.slice(1).filter((entry: unknown) => isLiveGitRecord(entry, repo.root))];
  const view = list.worktreeListView({
    entries: listed,
    mainRoot,
    project: path.basename(mainRoot),
    all: params && params.all === true,
  });
  return textResult(view.text, view.details, false);
}


// Rank registry entries by common-prefix score against the query so an
// unregistered close target can name the closest registered candidates.

const worktreeListTool = defineTool({
  name: "worktree_list",
  label: "Worktree List",
  description: "List this clone's Git worktrees: the main worktree first, then the checkouts this package created under <repo-name>-worktrees (each row is the checkout's absolute path, whose last segment is the ODD, and its branch). Use it to see whether an ODD already has a worktree. Read-only; it writes nothing.",
  parameters: Type.Object({
    all: opt(Type.Boolean({ description: "Omit it: the default lists the ODD checkouts, which is what finds an ODD's worktree. true also lists the worktrees Git knows outside <repo-name>-worktrees, which belong to no ODD; use it only to look for one of those." })),
  }),
  ...worktreeToolRenderers("worktree_list"),
  async execute(toolCallId: unknown, params: WorktreeToolParams | undefined, signal: unknown, onUpdate: unknown, ctx: unknown) {
    return executePortedWorktreeList(params, ctx);
  },
});

// Startup discovery (S14): the project's live checkouts, refreshed once per session start, so the
// warp selector meets checkouts created or closed since the session began — including live checkouts
// the registry does not own. Read-only by construction: the scan never writes the registry, adopts
// anything or throws. The last successful scan is kept here for inspection; every warp still lists
// fresh before acting, so a stale cache can never move the session somewhere stale, and this cache is
// this entry's own — the warp's own reads keep theirs.
let worktreeDiscoveryCache: { repoRoot: unknown; live: unknown; at: number } | null = null;

function noteWorktreeDiscovery(repoRoot: unknown, live: unknown) {
  worktreeDiscoveryCache = { repoRoot, live, at: Date.now() };
  return worktreeDiscoveryCache;
}

// Best-effort live scan for `session_start`: `{repo, live}` or null when
// the session is outside a repository or git cannot list. Never throws,
// never touches the registry.
//
// It reads through the async runner: the sync readers resolve via
// `spawnSync`, which froze the host event loop for the whole scan. Resolves to
// the identical `{repo, live}` shape, or null for the same reasons; never
// rejects. Falls back to the sync readers only when an older installed lib copy
// does not carry the async twins.
async function scanLiveCheckouts(cwd: string | undefined) {
  try {
    const git = libRequire("worktree-git.js");
    const from = typeof cwd === "string" && cwd.length > 0 ? cwd : process.cwd();
    const repo = typeof git.repoIdentityAsync === "function"
      ? await git.repoIdentityAsync(from)
      : git.repoIdentity(from);
    const live = typeof git.listWorktreesAsync === "function"
      ? await git.listWorktreesAsync(repo.root)
      : git.listWorktrees(repo.root);
    return { repo, live };
  } catch {
    return null;
  }
}

// Startup work that must not sit on the host's AWAITED `session_start` path
// (the host awaits every handler it is handed, one at a time, so any awaited
// probe delays the first prompt by its own duration) still has to stay honest
// about which session it belongs to: a verdict or a registration that lands
// after `session_shutdown` must not notify a dead UI or write into the session
// that replaced it. Every dispatch captures the epoch `lib/extension-support/startup-tasks.ts`
// holds; shutdown advances it there, so late work drops instead of leaking across sessions — and
// the gate, the preload and the discovery scan all capture and advance the ONE epoch, whatever
// entry dispatches them.
// No startup task is awaited by `session_start` any more: the one that was — the
// discovery scan — produced a cache nothing reads, so it is dispatched and
// tracked like every other, and the host never waits for a git probe.

// The discovery body the deferred startup task runs: scan and refresh the warp cache.
// S3/S4: there is nothing to register — a checkout this package created is already
// identified by its directory — so startup writes nothing at all. Never throws, and a
// task whose session ended before git answered drops instead of writing into the
// session that replaced it. Returns the scan for tests and in-process callers.
async function runStartupDiscovery(cwd: string | undefined, epoch: number) {
  try {
    const scanned = await scanLiveCheckouts(cwd);
    if (scanned === null) return null;
    if (!startupTaskLive(epoch)) return null;
    noteWorktreeDiscovery(scanned.repo.root, scanned.live);
    return scanned;
  } catch {
    return null;
  }
}

// The two refusals as the core's ONE `tool_call` observation runs them: the command refusal first, so
// a call that would break both shows the command sentence, exactly like the two registrations the
// monolith handed the host in that order. The ids are stable, so a `/reload` replaces its own pieces
// instead of doubling them.
function registerWorktreePieces() {
  registerPiece('odd-worktree/worktree/tool_call', {
    id: 'worktree-bash-guard',
    priority: 10,
    run: (event: WorktreeToolEvent, ctx: WorktreeCallContext) => guardWorktreeBashCall(event, ctx),
  });
  registerPiece('odd-worktree/worktree/tool_call', {
    id: 'worktree-write-guard',
    priority: 20,
    run: (event: WorktreeToolEvent, ctx: WorktreeCallContext) => guardWorktreeWriteCall(event, ctx),
  });
}

// The two fronts in `lib/worktree/`, as the module surface reaches them: a suite reads these off the
// composed package exactly as it read them off the monolith, and the panel's own create and delete
// call the same modules. The close is handed the switch THIS load read, which is the fact its guard
// answers `module-off` with.
async function executeWorktreeCreate(params: unknown, ctx: unknown, opts: unknown) {
  return libRequire("worktree-create-front.js").executeWorktreeCreate(params, ctx, opts);
}

async function executeWorktreeClose(params: unknown, ctx: unknown, opts: unknown) {
  // The close is handed the switch THIS load read. `opts` is spread as given — an absent one
  // contributes nothing — so the value stays exactly what the caller passed.
  const options = (opts || {}) as Record<string, unknown>;
  return libRequire("worktree-close-front.js").executeWorktreeClose(params, ctx, { ...options, moduleOn: worktreeModulesOn });
}

// The group's registration: the load's one lib read, the two tools, the two refusals and the scan
// whose only product is a cache. The `libRequire` is HERE, at registration, and not left to an event:
// it drops this load's lib subtree from the require cache on its FIRST call (one load, one fresh
// read), and a first call made from an event purges mid-session — handing the next reader a fresh
// module and forgetting every seam a suite had patched onto the old one.
function registerWorktreeEntry(pi: WorktreeHost) {
  libRequire("modules.js");
  if (worktreeModulesOn !== true) return;
  // A host that refuses a registration keeps what it accepted: a refused tool costs the tools, never
  // the rest of the package — the core's own surface has the same posture.
  try {
    pi.registerTool(worktreeCreateTool);
    pi.registerTool(worktreeListTool);
    registerWorktreePieces();
    // The live-checkout scan is DISPATCHED and never awaited: its only product is a cache nothing
    // reads — every warp lists fresh before acting — so the host's `session_start` must not pay a git
    // read for it. The task is still TRACKED on the startup-tasks slot, so a shutdown drops its answer
    // and a suite can wait for it with `awaitPendingStartupTasks`, and a failure still cannot break a
    // session. Nobody else's answer depends on the scan, which is why this entry owns the observation.
    pi.on("session_start", (event, ctx) => {
      try {
        const cwd = ctx && typeof ctx.cwd === "string" && ctx.cwd.length > 0 ? ctx.cwd
          : event && typeof event.cwd === "string" && event.cwd.length > 0 ? event.cwd
          : process.cwd();
        trackStartupTask(runStartupDiscovery(cwd, beginStartupTask()));
      } catch {
        // Discovery must never break startup.
      }
    });
  } catch {
    // Whatever the host refused, every other entry of this package still loads.
  }
}

export default function (pi: WorktreeHost) {
  // Nothing of this package registers without a compatible published object, and these are surfaces.
  // A slot another plugin filled with an incompatible object first ("first wins") is not one this
  // package may load on, so the tools, the refusals and the scan stay out and the shell API records
  // the notice.
  if (issuesSidebarShellApi() === null) return;
  // `Worktrees+` is read ONCE, here, like every entry reads its own switch: a change made on the
  // `Tools` page lands on the next load.
  try {
    worktreeModulesOn = libRequire("modules.js").readModules(issuesSidebarShellApi()).worktrees === true;
  } catch {
    worktreeModulesOn = false;
  }
  registerWorktreeEntry(pi);
}

export { executeWorktreeCreate, executePortedWorktreeCreate, executePortedWorktreeList, executeWorktreeClose, scanLiveCheckouts, runStartupDiscovery };
