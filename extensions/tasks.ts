// The TASKS group as its own extension: the per-project kanban board — the `/tasks` command, the
// `alt+t` key that runs it, the two captures that watch a finished `gh` create, and the `input` guard
// that verifies a dispatched card's claim.
//
// Pi loads each entry as an INDEPENDENT module instance, in `readdirSync` order, so no two
// entries share in-memory module state and none may rely on having loaded first. That is also why the
// two small readers below are this file's own copies (`tasksToolNameOf` / `tasksArgsOf`) and why every
// top-level name here is unique across the entries.
//
// The board is TRANSVERSAL, like `/files`: it needs only git — the journal lives in the clone's git
// common dir, shared by every worktree and session — and takes no module switch and no `gh`. The body
// is `lib/tasks/tasks-panel.ts` and the captures are `lib/tasks/`'s; this entry only supplies the host
// seams, so the panel runs without Pi in its own tests.
//
// Where its observations SIT is the core's, and that is the contract: the captures are `tool_result`
// observations that must keep their place after the rail's own refresh, and the claim guard is an
// `input` observation that must run before the skills reminder. A second entry cannot promise a
// position in Pi's discovery order, so the core keeps ONE observation per event and runs the pieces
// registered here in priority order (`lib/extension-support/process-slot.ts`); the first answer ends
// the chain, exactly like a row of Pi handlers.
import { notGitRepositoryLine } from "../lib/extension-support/checkouts.ts";
import { toolCwd } from "../lib/extension-support/context.ts";
import { filesAgentModule, filesCloseOverlay, filesRepaint, filesTerminalRows, filesTuiHelpers } from "../lib/extension-support/files-seams.ts";
import { libRequire, libRunner } from "../lib/extension-support/lib-seam.ts";
import { registerPiece } from "../lib/extension-support/process-slot.ts";
import { issuesSidebarShellApi } from "../lib/extension-support/shell-api.ts";
// The slot the gate at the bottom reads is THIS PACKAGE'S own, and `lib/shell-api/api.ts` publishes
// it at module load (first publish wins; every later copy hands back the same object). Pi's discovery
// is a directory listing, not a sorted walk, so this entry may be the first one loaded and the core's
// own import has not run yet: without this the gate would answer "absent" and the board would
// silently not register. It publishes the object and does nothing else — the shell surfaces are still
// armed by the core's own factory.
import "../lib/shell-api/api.ts";

// What the board asks of the host events, narrowed to what its captures read: a `tool_result`'s tool
// name, arguments and content (the aliases are the shapes older events used), and one user input.
interface TasksToolEvent {
	toolName?: unknown;
	tool?: unknown;
	name?: unknown;
	args?: unknown;
	input?: unknown;
	params?: unknown;
	arguments?: unknown;
	content?: unknown;
	isError?: unknown;
}

interface TasksInputEvent {
	text?: unknown;
}

// The session a board read runs in: its UI, the session manager the claim is verified against, and
// the checkout the whole thing measures.
interface TasksUi {
	notify?: (text: string, level?: string) => void;
}

interface TasksSessionManager {
	getSessionId?: () => unknown;
	getHeader?: () => { parentSession?: unknown } | null;
}

interface TasksContext {
	ui?: TasksUi;
	sessionManager?: TasksSessionManager;
}

// The tool-result context carries the session's UI, which is where a capture's notice goes.
interface TasksCaptureContext extends TasksContext {
	ui: { notify: (message: string, level?: string) => void };
}

// The two lists the board's pickers draw, and the answer shape every read of them uses.
interface TasksPullRequestRow {
	number: unknown;
	title: unknown;
	state?: unknown;
}

interface TasksIssueRow {
	number: unknown;
	title: unknown;
}

type TasksRowsAnswer<Row> = { ok: true; rows: Row[] } | { ok: false; error: string };

type TasksGhAnswer = { ok: true; stdout: string } | { ok: false; error: string };

// The board's snapshot of what was in progress the instant a `bash` result arrived, or why the board
// could not be read.
type TasksArrival =
	| { ok: true; file: string; commonDir: string; cards: unknown[] }
	| { ok: false; file: string | null; commonDir: null; error: unknown };

// The runner a lib module hands back: `run(bin, argv, cwd)`, and the answer fields the repository
// check reads off it.
interface TasksRunner {
	(bin: string, args: string[], cwd: string): Promise<unknown>;
}

// What the board asks of the host: the command and key registries, the text dispatch, and one notice.
type TasksCommandHandler = (args: string, ctx: TasksContext) => Promise<void>;

interface TasksHost {
	registerCommand?: (name: string, command: { description: string; handler: TasksCommandHandler }) => void;
	registerShortcut?: (key: string, options: { description: string; handler: (...args: unknown[]) => void }) => void;
	// Called without a guard: a host that cannot dispatch is the try/catch's one reported line.
	sendUserMessage: (text: string) => unknown;
}

const TASKS_KEYMAP_ENV = 'GENTLE_PI_TASKS_KEY';
const TASKS_KEYMAP_DEFAULT = 'alt+t';
const TASKS_SHORTCUT_DESCRIPTION = 'Open the tasks board: backlog, in progress and done, shared by every session of this project';

let tasksCommandHandler: TasksCommandHandler | null = null;

function tasksShortcutKey() {
  const configured = process.env[TASKS_KEYMAP_ENV];
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim();
  return TASKS_KEYMAP_DEFAULT;
}

// One lib module of the board's, or nothing: a module this load cannot read costs the surface that
// asked for it and never the rest.
function tasksLib(name: string) {
  try {
    return libRequire(name);
  } catch {
    return null;
  }
}

async function tasksSeams() {
  const git = libRequire('worktree-git.js');
  const helpers = await filesTuiHelpers();
  return {
    helpers,
    repoIdentity: (cwd: string) => git.repoIdentityAsync(cwd, { runAsync: libRunner(git) }),
    notGitLine: notGitRepositoryLine,
    terminalRows: filesTerminalRows,
    repaint: filesRepaint,
    closeOverlay: filesCloseOverlay,
    // The two `gh` reads of the board (the PR picker and `o`): fixed argv, bounded,
    // and an absent CLI is an answer, never a throw — the board works without gh.
    // S8: `scope` says WHICH list the selector is showing, on the issue seam's own terms.
    // Every read is `--state open` — a closed or merged pull request is never listed — and
    // `mine` is the two bounded reads the `/prs` rail already names, authored by me and with my
    // review requested, merged and deduplicated by number with the authored read first;
    // `all` is every open pull request. The qualifiers come from `lib/issues/gh-prs.ts`, so the board
    // asks the same search vocabulary the rail does.
    listPullRequests: async (cwd: string, scope: string): Promise<TasksRowsAnswer<TasksPullRequestRow>> => {
      if (scope === 'all') return tasksPullRequestList(git, cwd, null);
      const qualifiers = libRequire('gh-prs.js').BUCKET_QUALIFIERS;
      const authored = await tasksPullRequestList(git, cwd, qualifiers.mine);
      if (!authored.ok) return authored;
      const review = await tasksPullRequestList(git, cwd, qualifiers.review);
      if (!review.ok) return review;
      const seen = new Set();
      const rows = [];
      for (const row of [...authored.rows, ...review.rows]) {
        if (seen.has(row.number)) continue;
        seen.add(row.number);
        rows.push(row);
      }
      return { ok: true, rows };
    },
    openPullRequest: (cwd: string, number: number) => tasksGh(git, cwd, ['pr', 'view', String(number), '--web'], 30000),
    // S10: the issue twin of `openPullRequest`, on the same seam: the one `gh` read `o`
    // uses to raise the task's PR in the browser, here for the issue the card carries.
    openIssue: (cwd: string, number: number) => tasksGh(git, cwd, ['issue', 'view', String(number), '--web'], 30000),
    // S10/S7: the issue picker's read, on the same terms as the PR list above — fixed argv,
    // bounded, and an absent CLI is an answer the board works without. `scope` says WHICH list
    // the selector is showing: `mine` is the two open reads the `/issues` panel already names,
    // authored by me and assigned to me, merged and deduplicated by number with the authored
    // read first; `all` is every open issue. The rows are number and title, which is what the box
    // shows; the body is only read when a picked issue BECOMES a task, because `gh issue list`
    // never carries it.
    listIssues: async (cwd: string, scope: string): Promise<TasksRowsAnswer<TasksIssueRow>> => {
      if (scope === 'all') return tasksIssueList(git, cwd, null);
      const qualifiers = libRequire('gh-issues.js').RELATED_ISSUE_QUALIFIERS;
      const authored = await tasksIssueList(git, cwd, qualifiers.mine);
      if (!authored.ok) return authored;
      const assigned = await tasksIssueList(git, cwd, qualifiers.assigned);
      if (!assigned.ok) return assigned;
      const seen = new Set();
      const rows = [];
      for (const row of [...authored.rows, ...assigned.rows]) {
        if (seen.has(row.number)) continue;
        seen.add(row.number);
        rows.push(row);
      }
      return { ok: true, rows };
    },
    issueDetail: (cwd: string, number: number) => tasksGh(git, cwd, ['issue', 'view', String(number), '--json', 'number,title,body'], 20000)
      .then((res) => {
        if (!res.ok) return res;
        try {
          const doc = JSON.parse(res.stdout);
          if (!doc || typeof doc !== 'object' || typeof doc.number !== 'number') {
            return { ok: false, error: `gh answered no issue #${number}` };
          }
          return {
            ok: true,
            issue: {
              number: doc.number,
              title: typeof doc.title === 'string' ? doc.title : '',
              body: typeof doc.body === 'string' ? doc.body : '',
            },
          };
        } catch {
          return { ok: false, error: `gh answered an unreadable issue #${number}` };
        }
      }),
    // The host's own session list (every project directory), so a name shows under
    // a card and a deleted session is noticed. Read in the background by the panel.
    listSessions: async () => {
      try {
        const agent = await filesAgentModule();
        if (!agent || !agent.SessionManager || typeof agent.SessionManager.listAll !== 'function') {
          return { ok: false, error: 'the host cannot list sessions' };
        }
        const infos = await agent.SessionManager.listAll();
        return { ok: true, sessions: infos.map((info: { id?: unknown; name?: unknown; path?: unknown }) => ({ id: info.id, name: info.name, path: info.path })) };
      } catch (err) {
        return { ok: false, error: (err && (err as { message?: unknown }).message) || 'cannot list sessions' };
      }
    },
  };
}

// S7: ONE bounded issue read of the picker's list — fixed argv, number and title, and a search
// qualifier the caller supplies from the vocabulary `lib/issues/gh-issues.ts` already speaks for the
// `/issues` panel's own buckets, so no second query language is invented here. `--state open`
// shapes the search too (gh keeps the two together), so neither list can carry a closed issue. A
// body that is not a list of rows is an answer the box shows, never a throw.
async function tasksIssueList(git: any, cwd: string, qualifier: string | null): Promise<TasksRowsAnswer<TasksIssueRow>> {
  const argv = ['issue', 'list', '--state', 'open', '--limit', '50', '--json', 'number,title'];
  if (typeof qualifier === 'string' && qualifier !== '') argv.push('--search', qualifier);
  const res = await tasksGh(git, cwd, argv, 20000);
  // The failed read is the answer that carries the error; its shape is the rows answer's failure.
  if ('error' in res) return res;
  try {
    const rows = JSON.parse(res.stdout);
    return Array.isArray(rows)
      ? { ok: true, rows: rows.filter((row) => row && typeof row === 'object').map((row) => ({ number: row.number, title: row.title })) }
      : { ok: false, error: 'gh answered an unexpected list' };
  } catch {
    return { ok: false, error: 'gh answered an unreadable list' };
  }
}

// S8: one bounded read of OPEN pull requests. `--state open` is the WHOLE open-only rule — a
// closed or merged pull request is never in these rows — and `qualifier` is the one search
// qualifier a scope adds (none for every open pull request). The rows are the three fields the
// selector draws, so a broader `gh` answer can never widen what reaches the board.
async function tasksPullRequestList(git: any, cwd: string, qualifier: string | null): Promise<TasksRowsAnswer<TasksPullRequestRow>> {
  const argv = ['pr', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,state'];
  if (typeof qualifier === 'string' && qualifier !== '') argv.push('--search', qualifier);
  const res = await tasksGh(git, cwd, argv, 20000);
  // The failed read is the answer that carries the error; its shape is the rows answer's failure.
  if ('error' in res) return res;
  try {
    const rows = JSON.parse(res.stdout);
    return Array.isArray(rows)
      ? { ok: true, rows: rows.filter((row) => row && typeof row === 'object').map((row) => ({ number: row.number, title: row.title, state: row.state })) }
      : { ok: false, error: 'gh answered an unexpected list' };
  } catch {
    return { ok: false, error: 'gh answered an unreadable list' };
  }
}

async function tasksGh(git: any, cwd: string, argv: string[], timeoutMs: number): Promise<TasksGhAnswer> {
  const gh = libRequire('gh-issues.js');
  if (typeof gh.ghCliPresent === 'function' && !gh.ghCliPresent()) return { ok: false, error: 'gh CLI not installed' };
  const res = await git.runArgvAsync(typeof gh.ghBinary === 'function' ? gh.ghBinary({}) : 'gh', argv, { cwd, timeoutMs });
  if (!res || res.error) return { ok: false, error: (res && res.error) || 'gh could not run' };
  if (typeof res.status === 'number' && res.status !== 0) {
    return { ok: false, error: String(res.stderr || '').trim().split('\n')[0] || `gh exited with status ${res.status}` };
  }
  return { ok: true, stdout: String(res.stdout || '') };
}

function registerTasksCommand(pi: TasksHost | null | undefined) {
  if (typeof pi?.registerCommand !== 'function') return;
  const handler = async (args: string | undefined, ctx: TasksContext) => {
    const notify = ctx && ctx.ui && typeof ctx.ui.notify === 'function' ? ctx.ui.notify : undefined;
    const raw = String(args ?? '').trim();
    // S9/L4: TWO forms. `/tasks <text>` dispatches that text plus the brief and NOTHING of the
    // board — no task, no claim tag, no number, no issue mark, no journal write — because the
    // person asked for a plain optimized prompt ("texto plano optimizado en ese caso, directo").
    // The transport is the panel's own seam (`envFor`'s `send` is this same call), so the host
    // treats a command dispatch exactly like a panel one; only the bookkeeping is skipped. The
    // brief reads the stored language at this instant, so it speaks what the header shows.
    if (raw !== '') {
      try {
        pi.sendUserMessage(libRequire('tasks-brief.js').textPrompt(raw));
      } catch (err) {
        if (typeof notify !== 'function') return;
        const message = String((err && (err as { message?: unknown }).message) || err).split('\n')[0];
        try {
          notify(`tasks: the text could not be sent: ${message}`, 'error');
        } catch {
          // A dead UI never turns a failed dispatch into a throw.
        }
      }
      return;
    }
    try {
      await libRequire('tasks-panel.js').openTasksPanel({ ctx, pi, seams: await tasksSeams() });
    } catch (err) {
      if (typeof notify !== 'function') return;
      try {
        notify(`tasks: the board could not open: ${String((err && (err as { message?: unknown }).message) || err).split('\n')[0]}`, 'error');
      } catch {
        // A dead UI never turns a failed open into a throw.
      }
    }
  };
  pi.registerCommand('tasks', {
    description: 'Open the tasks board: backlog, in progress and done, shared by every session of this project; x sends a task to the agent. With text, dispatch that text and the brief without creating a task',
    handler,
  });
  tasksCommandHandler = handler;
}

// Bound ONCE, at load, after the command exists: the default is a convenience and `/tasks` stays a
// command with no key at all.
function bindTasksShortcut(pi: TasksHost | null | undefined) {
  try {
    if (typeof pi?.registerShortcut !== 'function' || typeof tasksCommandHandler !== 'function') return;
    pi.registerShortcut(tasksShortcutKey(), {
      description: TASKS_SHORTCUT_DESCRIPTION,
      handler: (...args: unknown[]) => {
        const ctx = (args.length > 0 ? args[args.length - 1] : undefined) as TasksContext;
        try {
          void tasksCommandHandler?.('', ctx);
        } catch {
          // A key never breaks the host.
        }
      },
    });
  } catch {
    // The key is a convenience: a host that refuses it never breaks this extension.
  }
}

// The tool name and arguments across the `tool_call` / `tool_result` shapes, read HERE because the
// core's own readers are module-scoped there and Pi gives each entry its own module. A `tool_result`
// carries `toolName` and `input`; the aliases cover the shapes older events used.
function tasksToolNameOf(event: TasksToolEvent) {
  if (!event || typeof event !== 'object') return undefined;
  const name = event.toolName ?? event.tool ?? event.name;
  return typeof name === 'string' ? name : undefined;
}

function tasksArgsOf(event: TasksToolEvent): unknown {
  if (!event || typeof event !== 'object') return undefined;
  return event.args ?? event.input ?? event.params ?? event.arguments;
}

// tasks-board (D19/D22): the claim is verified where the text is CONSUMED, not where it is
// produced. Any prompt the board dispatches starts with ONE claim-tag line, and that text
// can come back as editable person text — a restored draft, a resumed sender. Nothing the
// board does on the way out can prevent that, so this hook, at the host's `input` event, is
// the one decider: the tag names a claim, the journal is read again, and the text passes
// only while that claim is still the card's — in progress, under THIS exact session, with
// the tag's own start — and only once.
//
// It is deliberately MINIMAL (D22): it acts ONLY on a text that STARTS with a claim tag.
// Text whose first characters are anything else is not the board's and is returned byte
// for byte; text that does start with the tag is decided WHOLE — allowed through, or
// `{ action: "handled" }` with one notice naming the card. It never returns `transform`,
// never splits a message into blocks, never drops a line and never trims a blank one, so a
// stale tag quoted inside a code fence or after prose cannot swallow the person's text. The
// host runs `input` handlers for every path that starts a message and awaits them, so
// `handled` really stops the turn. It writes nothing to the journal.
function tasksClaimNotice(ctx: TasksContext | null | undefined, text: string, level?: string) {
  try {
    if (ctx && ctx.ui && typeof ctx.ui.notify === 'function') ctx.ui.notify(text, level);
  } catch {
    // A dead UI never turns a refusal into a throw.
  }
}

function tasksSessionId(ctx: TasksContext | null | undefined): string {
  try {
    const id = ctx && ctx.sessionManager && typeof ctx.sessionManager.getSessionId === 'function'
      ? ctx.sessionManager.getSessionId()
      : '';
    return typeof id === 'string' ? id : '';
  } catch {
    return '';
  }
}

async function guardTasksClaimedInput(event: TasksInputEvent, ctx: TasksContext | null | undefined) {
  const text = event && typeof event.text === 'string' ? event.text : '';
  const claims = libRequire('tasks-claim-tag.js');
  // Cheap and side-effect free: only the very first characters decide, so a tag quoted in
  // prose, in a code fence or in the middle of a line is never read further, and an
  // unreadable journal cannot touch that text either.
  if (typeof claims.startsWithClaimTag !== 'function' || claims.startsWithClaimTag(text) !== true) return undefined;
  let journal = null;
  let cause = '';
  try {
    const git = libRequire('worktree-git.js');
    const repo = await git.repoIdentityAsync(toolCwd(ctx), { runAsync: libRunner(git) });
    const read = libRequire('tasks-board-store.js').readBoard(libRequire('tasks-board-store.js').boardFileIn(repo.commonDir));
    if (read.ok) journal = read.board;
    else cause = read.error;
  } catch (err) {
    cause = String((err && (err as { message?: unknown }).message) || err);
  }
  const verdict = claims.claimVerdict({ text, board: journal, sessionId: tasksSessionId(ctx), cause });
  if (verdict.action === 'deliver' || verdict.action === 'ignore') return undefined;
  if (verdict.notice) tasksClaimNotice(ctx, verdict.notice.text, verdict.notice.level);
  return { action: 'handled' };
}

// L23/L24: the guidance line for a capture that could not locate or confirm its board.
const tasksBoardUnreadableLine = (number: number) => `PR #${number} opened, but this session could not read the tasks board: open /tasks and press p on the right one`;
// S8: the issue capture's own line. Nothing is completed by a created issue, so it names no key.
const tasksIssueBoardUnreadableLine = (number: number) => `Issue #${number} created, but this session could not read the tasks board`;

// S5/L23: the captures' snapshot, taken the instant a `bash` result arrives. Both the
// pull-request and the issue capture decide from it, so there is one reading of the board.
//
// The repository lookup below is asynchronous, so between the result and the board write the
// exact owner can return its card and take another. Reading the clock was not enough: a card
// that was ALREADY in progress then survived that reading and closed the wrong one. So the board
// is read HERE, synchronously and before any await, and the snapshot decides everything: none
// means silence, one names the exact `{ id, startedAt }` claim, and two or more are ambiguous and
// close NOTHING, whatever the board looks like when the lookup answers. `commonDirFromFs` walks
// the checkout with pure `fs` reads; `spawnSync('git')` here would freeze the host's event loop.
// The `commonDir` it returns is the SECOND half of that snapshot (L24): the directory the journal
// was read from, which git still has to confirm before anything is written there.
function tasksArrivalSnapshot(ctx: TasksContext | null | undefined, sessionIds: unknown): TasksArrival {
  try {
    const git = libRequire('worktree-git.js');
    const store = libRequire('tasks-board-store.js');
    const commonDir = git.commonDirFromFs(toolCwd(ctx));
    const file = store.boardFileIn(commonDir);
    const snapshot = libRequire('tasks-controller.js').pullRequestSnapshot(file, sessionIds);
    if (snapshot.ok !== true) return { ok: false, file, commonDir: null, error: snapshot.error };
    return { ok: true, file, commonDir, cards: snapshot.cards };
  } catch (err) {
    return { ok: false, file: null, commonDir: null, error: String((err && (err as { message?: unknown }).message) || err) };
  }
}

// S8 verification: the repository THIS session's checkout belongs to, as the origin reference
// git prints — host included, because two hosts may both carry `owner/local`. The captures refuse
// a create that names another repository, and neither of them may run git itself, so the
// extension resolves it here — `git remote get-url origin`, through the same async runner the
// identity check awaits — and hands over the reference the ONE reader both captures compare
// through. A checkout with no origin answers null: there is nothing to compare, so the captures
// keep the reading they had before the repository was known instead of inventing a match. Best
// effort, like the rest of this bookkeeping: a read that fails names nothing.
async function tasksCheckoutRepository(run: TasksRunner, cwd: string): Promise<string | null> {
  try {
    const read = (await run('git', ['remote', 'get-url', 'origin'], cwd)) as { status?: unknown; stdout?: unknown } | null | undefined;
    if (!read || read.status !== 0) return null;
    const reference = String(read.stdout || '').trim();
    return reference === '' ? null : reference;
  } catch {
    return null;
  }
}

// S5: a finished `bash` call that ran `gh pr create` and printed the new pull
// request closes the one task this session has in progress. Text only, behind a
// cheap check, and fire-and-forget like the rest of the board's bookkeeping.
function observeTasksPullRequest(event: TasksToolEvent, ctx: TasksCaptureContext) {
  // L22/L23: the instant this result ARRIVED, on the board's own clock, read synchronously
  // before anything awaits.
  const observedAt = Date.now();
  try {
    if (tasksToolNameOf(event) !== 'bash') return;
    const args = tasksArgsOf(event);
    const command = args && typeof args === 'object' ? (args as { command?: unknown }).command : undefined;
    if (typeof command !== 'string' || !command.includes('pr')) return;
    // The pure gate the capture itself reads: the call ENDED with `gh pr create`. Nothing else
    // can close a card, so nothing else reads the board or runs git.
    if (libRequire('issues-bash-mutation.js').bashEndsWithPullRequestCreate(command) !== true) return;
    const text = Array.isArray(event.content)
      ? event.content.map((part: { text?: unknown }) => (part && typeof part.text === 'string' ? part.text : '')).join('\n')
      : '';
    const sessionManager = ctx && ctx.sessionManager ? ctx.sessionManager : null;
    const header = sessionManager && typeof sessionManager.getHeader === 'function' ? sessionManager.getHeader() : null;
    // D5: a session forked by `/warp` is the same work as the one it forked from.
    const sessionIds = libRequire('tasks-sessions.js').sessionLineage(tasksSessionId(ctx), header && header.parentSession);
    // L23: the board as it stood AT ARRIVAL, before any await. A board this session cannot read
    // is never guessed: the capture is skipped and the person is told once.
    const arrival = tasksArrivalSnapshot(ctx, sessionIds);
    // L24(d): nothing was in progress at arrival, so there is nothing to decide and nothing to
    // say — not even when the directory is one git rejects.
    if (arrival.ok === true && arrival.cards.length === 0) return;
    void (async () => {
      try {
        // L24: the snapshot only decides WHAT the target is; the repository itself must still be
        // CONFIRMED by git before anything is written. A directory git rejects (a real checkout
        // whose `.git/HEAD` was moved aside, which the synchronous `fs` walk above still reads as
        // a repository), a lookup that throws, or a confirmed identity whose common dir resolves
        // to a DIFFERENT directory is not this session's board: nothing closes, nothing is
        // written, and the person is told once. There is no fallback to the snapshot's path.
        const git = libRequire('worktree-git.js');
        const run = libRunner(git);
        const cwd = toolCwd(ctx);
        // The identity that confirms the checkout and the repository this session works in are
        // read together, so a create of another repository costs no extra round trip.
        const [known, repository] = await Promise.all([
          (async () => {
            try {
              return await git.repoIdentityAsync(cwd, { runAsync: run });
            } catch {
              return null;
            }
          })(),
          tasksCheckoutRepository(run, cwd),
        ]);
        const number = libRequire('tasks-pr-capture.js').pullRequestNumberFromResult({
          command, text, isError: event.isError === true, repository,
        });
        // A create that names another repository (`-R owner/other`) or printed another
        // repository's URL is not this checkout's pull request: no board write and no notice.
        if (number === null) return;
        if (arrival.ok !== true) {
          tasksClaimNotice(ctx, tasksBoardUnreadableLine(number), 'info');
          return;
        }
        const confirmed = known !== null && git.sameCommonDir(known.commonDir, arrival.commonDir) === true;
        if (confirmed !== true) {
          tasksClaimNotice(ctx, tasksBoardUnreadableLine(number), 'info');
          return;
        }
        await libRequire('tasks-controller.js').onPullRequestCreated(number, {
          file: arrival.file,
          sessionIds,
          now: () => Date.now(),
          notify: (message: string, level?: string) => ctx.ui.notify(message, level),
        }, { cards: arrival.cards, observedAt });
      } catch {
        // Bookkeeping: a failure here never touches the result it rides on.
      }
    })();
  } catch {
    // Same: the call's result is untouched.
  }
}

// S8: a finished `bash` call that ran `gh issue create` and printed the new issue associates it
// with the ONE task this session has in progress, on the pull-request capture's own terms: text
// only behind a cheap check, the arrival snapshot read synchronously before any await, the
// checkout confirmed by git before anything is written, and fire-and-forget bookkeeping that
// never touches the result it rides on.
function observeTasksIssue(event: TasksToolEvent, ctx: TasksCaptureContext) {
  try {
    if (tasksToolNameOf(event) !== 'bash') return;
    const args = tasksArgsOf(event);
    const command = args && typeof args === 'object' ? (args as { command?: unknown }).command : undefined;
    if (typeof command !== 'string' || !command.includes('issue')) return;
    // The pure gate the capture itself reads: the call ENDED with `gh issue create`.
    if (libRequire('issues-bash-mutation.js').bashEndsWithIssueCreate(command) !== true) return;
    const text = Array.isArray(event.content)
      ? event.content.map((part: { text?: unknown }) => (part && typeof part.text === 'string' ? part.text : '')).join('\n')
      : '';
    const sessionManager = ctx && ctx.sessionManager ? ctx.sessionManager : null;
    const header = sessionManager && typeof sessionManager.getHeader === 'function' ? sessionManager.getHeader() : null;
    // D5: a session forked by `/warp` is the same work as the one it forked from.
    const sessionIds = libRequire('tasks-sessions.js').sessionLineage(tasksSessionId(ctx), header && header.parentSession);
    // L23: the board as it stood AT ARRIVAL, before any await. A board this session cannot read
    // is never guessed: the capture is skipped and the person is told once.
    const arrival = tasksArrivalSnapshot(ctx, sessionIds);
    // L24(d): nothing was in progress at arrival, so there is nothing to associate.
    if (arrival.ok === true && arrival.cards.length === 0) return;
    void (async () => {
      try {
        // L24: the snapshot only decides WHAT the target is; the repository itself must still be
        // CONFIRMED by git before anything is written, exactly as the pull-request capture does.
        // The repository this session works in is read beside it, so a create of ANOTHER
        // repository is refused before anything is written or said.
        const git = libRequire('worktree-git.js');
        const run = libRunner(git);
        const cwd = toolCwd(ctx);
        const [known, repository] = await Promise.all([
          (async () => {
            try {
              return await git.repoIdentityAsync(cwd, { runAsync: run });
            } catch {
              return null;
            }
          })(),
          tasksCheckoutRepository(run, cwd),
        ]);
        const number = libRequire('tasks-issue-capture.js').issueNumberFromResult({
          command, text, isError: event.isError === true, repository,
        });
        // A create that names another repository (`-R owner/other`) or printed another
        // repository's URL is not this checkout's issue: no board write and no notice.
        if (number === null) return;
        if (arrival.ok !== true) {
          tasksClaimNotice(ctx, tasksIssueBoardUnreadableLine(number), 'info');
          return;
        }
        const confirmed = known !== null && git.sameCommonDir(known.commonDir, arrival.commonDir) === true;
        if (confirmed !== true) {
          tasksClaimNotice(ctx, tasksIssueBoardUnreadableLine(number), 'info');
          return;
        }
        await libRequire('tasks-controller.js').onIssueCreated(number, {
          file: arrival.file,
          sessionIds,
          notify: (message: string, level?: string) => ctx.ui.notify(message, level),
        }, { cards: arrival.cards });
      } catch {
        // Bookkeeping: a failure here never touches the result it rides on.
      }
    })();
  } catch {
    // Same: the call's result is untouched.
  }
}

// The group's registration, and everything this entry does to the host: the load's one lib read, the
// command, the key that runs it, and one piece per shared event. The captures are ordered so the pull
// request's stays ahead of the issue's, the order the core registered them in; neither answers, so
// both run. The ids are stable, so a `/reload` replaces its own pieces instead of doubling them.
function registerTasksPieces(pi: TasksHost) {
  // The `libRequire` is HERE, at registration, and not left to an event: it drops this load's lib
  // subtree from the require cache on its FIRST call (one load, one fresh read), and a first call made
  // from an event purges mid-session — handing the next reader a fresh module and forgetting every
  // seam a suite had patched onto the old one. The journal is the module the board's own code reaches
  // first on both shared events, so that is the read, and it is the cheap one: the panel and its view
  // wait for `/tasks`.
  tasksLib('tasks-board-store.js');
  registerTasksCommand(pi);
  bindTasksShortcut(pi);
  registerPiece('odd-worktree/tasks/tool_result', {
    id: 'tasks-pull-request-capture',
    priority: 10,
    run: (event: TasksToolEvent, ctx: TasksCaptureContext) => observeTasksPullRequest(event, ctx),
  });
  registerPiece('odd-worktree/tasks/tool_result', {
    id: 'tasks-issue-capture',
    priority: 20,
    run: (event: TasksToolEvent, ctx: TasksCaptureContext) => observeTasksIssue(event, ctx),
  });
  registerPiece('odd-worktree/tasks/input', {
    id: 'tasks-claim-guard',
    priority: 10,
    run: (event: TasksInputEvent, ctx: TasksContext | null | undefined) => guardTasksClaimedInput(event, ctx),
  });
}

export default function (pi: TasksHost) {
  // Nothing of this package registers without a compatible published object, and the board is a
  // surface. A slot another plugin filled with an incompatible object first ("first wins") is not one
  // this package may load on, so the command, its key and its pieces stay out and the shell API
  // records the notice.
  if (issuesSidebarShellApi() === null) return;
  registerTasksPieces(pi);
}
