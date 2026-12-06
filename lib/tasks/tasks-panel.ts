'use strict';
// tasks-board T3 (S1, S2, S4, S11, S12): the body of `/tasks`.
//
// Resolve the clone, read the one shared board, mount the kanban card
// (`lib/tasks-view.js`) as an overlay and run the loop around it. Creating, editing
// and linking a pull request happen in the card's own POPUP (S1, S12): the view opens
// it on `n`, `e` or `p` and hands the result back as a `save` or a `link-pr` action,
// which is applied here with `controller.saveText` / `controller.linkPr` and repainted
// from the saved board. The PR list is the ONE read the view cannot do, because it is
// synchronous and the read is not: opening the picker hands over `load-prs` with the list it
// shows (`mine` or `all`, S8), this panel asks `seams.listPullRequests` once per scope and
// fills the view's snapshot with `setPullRequests`, and the overlay is never settled for any of
// it — nothing is ever drawn below the board.
// S10/S11: the issue picker follows the same pattern — `load-issues` asks
// `seams.listIssues` once per open and fills `setIssues`, and a pick that BECOMES a task
// hands over `issue-draft`, which asks `seams.issueDetail` for that one issue's body and
// answers with `setIssueDraft`. Both are answers, never throws, so a board without `gh`
// keeps every other key. The other keys act live through `lib/tasks-controller.js`
// and repaint from the board on disk. Every prompt the board dispatches carries the
// claim tag (D19), and the `input` hook in the extension verifies that claim when the
// text is consumed, wherever it comes back from.
// A BUSY agent is not supported at all (D22): `x` only says to retry, so the panel has
// no queue seam, no marker and no editor access.
//
// While the card is open the file is re-read on a short timer, because the board
// is shared: a task another session creates or moves appears without reopening.
// S14: that same timer carries the ONE bounded presence read the live-status circle
// needs — the view is synchronous, so the panel keeps `createSessionLiveness`'s cache
// (one read per 5 s window, never per frame) and hands the view `sessionLive(id)`.
// Every host seam arrives in `seams`, so the loop runs without Pi.

const path = require('node:path');

const store = require('./tasks-board-store.ts');
const controller = require('./tasks-controller.ts');
const { createSessionIndex, sessionLineage } = require('./tasks-sessions.ts');
const { createTasksView, ISSUE_SCOPE_MINE, ISSUE_SCOPE_ALL, PR_SCOPE_MINE, PR_SCOPE_ALL } = require('./tasks-view.ts');
// S14/L4: the presence store this package already consumes for the active-session
// guard is the only liveness seam there is — `readPresenceHeartbeats` reads it with the
// guard's own path, hash, validations and freshness rule, so the panel invents no second
// path, no second hash and no second TTL.
const { hashSessionId, presenceIsFresh, readPresenceHeartbeats } = require('../worktree/worktree-session-guard.ts');

const NO_UI_LINE = 'tasks: the board needs an interactive session with overlay support';
const POLL_MS = 1500;
// S14: how long the panel keeps the presence reading before asking the store again. The
// publisher refreshes a heartbeat every 5 s and the store counts it fresh for 15 s, so one
// read per window is enough to answer "is this session open" at paint time — and it is a
// window of its own, never one read per frame.
const PRESENCE_REFRESH_MS = 5000;

// S14: the panel's own liveness cache, because the view is synchronous and the store is
// not. `read` answers a Map of `sha256(session id) -> heartbeat epoch ms`; `refresh()`
// re-reads at most once per `ttlMs` (whatever calls it, however often) and answers a
// promise so a caller can await it; `sessionLive(id)` judges the cached beat with the
// guard's ONE freshness rule at the instant it is asked, and a session with no beat — a
// closed one, a store that could not be read, a read that has not landed yet — is never
// live. `onChanged` fires only when the set of LIVE sessions really differs, so a stable
// store — and a publisher merely refreshing a heartbeat — causes no repaint.
function createSessionLiveness({
  read, now, ttlMs = PRESENCE_REFRESH_MS, onChanged = null,
}: {
  // The reader answers whatever the presence store returned; `normalize` is what decides
  // whether that is evidence, so the seam is typed as the boundary it is.
  read?: (input: { now: number }) => any;
  now?: () => number;
  ttlMs?: number;
  onChanged?: (() => void) | null;
} = {}) {
  const source = typeof read === 'function' ? read : null;
  const clock = typeof now === 'function' ? now : () => Date.now();
  const window = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : PRESENCE_REFRESH_MS;
  let beats = new Map();
  let readAt = Number.NEGATIVE_INFINITY;
  let reading = false;

  function clockMs() {
    try {
      const value = Number(clock());
      if (Number.isFinite(value)) return value;
    } catch {
      // A throwing clock falls back to this process's own.
    }
    return Date.now();
  }

  function liveSet(source, at) {
    const live = new Set();
    for (const [hash, beat] of source) if (presenceIsFresh(beat, Math.floor(at))) live.add(hash);
    return live;
  }

  // What the circle actually shows is which sessions are LIVE, not which heartbeat
  // numbers the store carries: a publisher refreshing an open session changes its beat
  // every 5 s and decides nothing, so comparing the live sets is what keeps a stable
  // board from repainting itself.
  function differs(next, at) {
    const before = liveSet(beats, at);
    const after = liveSet(next, at);
    if (before.size !== after.size) return true;
    for (const hash of after) if (!before.has(hash)) return true;
    return false;
  }

  // Only a map of `hash -> safe-integer beat` is kept; anything else the reader answers
  // is no evidence, exactly like an unreadable store.
  function normalize(answer) {
    const next = new Map();
    if (answer instanceof Map) {
      for (const [hash, beat] of answer) {
        if (typeof hash === 'string' && Number.isSafeInteger(beat)) next.set(hash, beat);
      }
    }
    return next;
  }

  function settle(next, at) {
    const changed = differs(next, at);
    beats = next;
    if (changed && typeof onChanged === 'function') {
      try {
        onChanged();
      } catch {
        // A hostile host callback never breaks the board.
      }
    }
    return changed;
  }

  function refresh() {
    const at = clockMs();
    if (source === null || reading || at - readAt < window) return Promise.resolve(false);
    readAt = at;
    reading = true;
    return Promise.resolve()
      .then(() => source({ now: Math.floor(at) }))
      // A store that cannot be read is NO evidence: everybody is idle, and the next
      // window tries again.
      .then((answer) => settle(normalize(answer), at), () => settle(new Map(), at))
      .then((changed) => {
        reading = false;
        return changed;
      });
  }

  function sessionLive(id) {
    const hash = hashSessionId(id);
    if (hash === null) return false;
    const beat = beats.get(hash);
    if (beat === undefined) return false;
    return presenceIsFresh(beat, Math.floor(clockMs()));
  }

  return { refresh, sessionLive };
}

// S13: the gray half of the frame title, `Tasks · <project>`. `repoIdentity` already
// names the checkout it resolved (`repoName`), so no extra git read is made here; a
// seam that answers without one falls back to the directory the root ends in. A repo
// that names neither is UNKNOWN: the title is then just `Tasks`, never an invented
// name.
// S13: the gray half of the frame title, `Tasks · <project>`. `repoIdentity` already
// names the checkout it resolved (`repoName`), so no extra git read is made here; a
// seam that answers without one falls back to the directory the root ends in. A repo
// that names neither is UNKNOWN: the title is then just `Tasks`, never an invented
// name.
function projectNameOf(repo) {
  if (repo === null || typeof repo !== 'object') return '';
  if (typeof repo.repoName === 'string' && repo.repoName.trim() !== '') return repo.repoName.trim();
  if (typeof repo.root !== 'string' || repo.root.length === 0) return '';
  return path.basename(repo.root);
}

const OVERLAY = Object.freeze({
  overlay: true,
  overlayOptions: Object.freeze({ anchor: 'center', width: '85%', minWidth: 60, maxHeight: '100%' }),
});
const NO_PRS_LINE = 'tasks: this host cannot list pull requests';
const NO_ISSUES_LINE = 'tasks: this host cannot list issues';

// D12: this session and the sessions it was forked from, nearest first. A card the
// ancestor owns is the same work for the FORWARD actions (done and a linked PR); the
// return to backlog is the exact owner's alone, so nothing is adopted here.
function lineageOf(ctx) {
  let sessionId = '';
  let header = null;
  try {
    sessionId = ctx.sessionManager.getSessionId() || '';
    header = typeof ctx.sessionManager.getHeader === 'function' ? ctx.sessionManager.getHeader() : null;
  } catch {
    // No session id: a move to in progress is refused with its own line.
  }
  if (sessionId === '') return { sessionId: '', sessionIds: [] };
  return { sessionId, sessionIds: sessionLineage(sessionId, header && header.parentSession) };
}

function envFor(ctx, pi, file, seams, cwd) {
  const ui = ctx.ui;
  const { sessionId, sessionIds } = lineageOf(ctx);
  return {
    file,
    sessionId,
    sessionIds,
    openPr: (number) => (typeof seams.openPullRequest === 'function'
      ? seams.openPullRequest(cwd, number)
      : Promise.resolve({ ok: false, error: 'tasks: this host cannot open a pull request' })),
    // S10: the issue twin of `openPr`, on the same seam and the same terms.
    openIssue: (number) => (typeof seams.openIssue === 'function'
      ? seams.openIssue(cwd, number)
      : Promise.resolve({ ok: false, error: 'tasks: this host cannot open an issue' })),
    isIdle: () => {
      try {
        return typeof ctx.isIdle === 'function' ? ctx.isIdle() === true : true;
      } catch {
        return true;
      }
    },
    // D19/D22: only an idle agent is dispatched to, with the TAGGED description. A busy
    // agent is asked to retry by the controller, so there is no queue seam at all.
    send: (text) => pi.sendUserMessage(text),
    notify: (text, level) => ui.notify(text, level),
    now: () => Date.now(),
  };
}

// What to show for a stored session id. Only this session's own name is known
// here; any other id answers `undefined` and shows as its short id.
function sessionResolver(ctx) {
  return (id) => {
    try {
      if (id === ctx.sessionManager.getSessionId()) {
        const name = ctx.sessionManager.getSessionName();
        return typeof name === 'string' && name.trim() !== '' ? { id, name } : { id };
      }
    } catch {
      // Unknown: the short id is shown.
    }
    return undefined;
  };
}

// S6/S17/S10: read the host's session list in the background, once per command.
// The names then show under the cards, a done task whose session is gone drops it,
// and an in-progress task whose session is gone returns to backlog. A failed or
// EMPTY listing is not trusted: it releases nothing.
function loadSessions({ seams, env, state, sessionOf, getView, remember }) {
  if (typeof seams.listSessions !== 'function') return;
  const apply = async (candidates) => {
    const view = getView();
    if (view === null || state.index === null) return;
    const index = state.index;
    view.setSessionOf((id) => {
      const own = sessionOf(id);
      return own !== undefined ? own : index.sessionOf(id);
    });
    const answer = await controller.releaseGone(env, (id) => id === env.sessionId || index.isAlive(id), candidates);
    if (answer.board && getView() !== null) {
      remember(answer.board.rev);
      getView().setBoard(answer.board);
    }
  };
  if (state.index !== null) {
    void apply([]).catch(() => {});
    return;
  }
  // The candidates are the owners as they are BEFORE the listing returns, each with
  // the `startedAt` it had and the instant it was read: an owner another session
  // assigns while the list is in flight is never a candidate, so a late answer can
  // never clear it; a card that changed column meanwhile, or that its own owner sent
  // again (a new send, a new start), is not the one the listing saw; and the five
  // minute grace is judged against the snapshot's instant, so a listing slower than
  // the grace never ages a send it read fresh (D14).
  const takenAt = env.now();
  const snapshot = store.readBoard(env.file);
  const candidates = snapshot.ok
    ? snapshot.board.tasks
      .filter((task) => (task.status === 'in_progress' || task.status === 'done') && task.sessionId !== null)
      .map((task) => ({
        id: task.id, sessionId: task.sessionId, status: task.status, startedAt: task.startedAt, at: takenAt,
      }))
    : [];
  void seams.listSessions().then((listed) => {
    if (!listed || listed.ok !== true) return undefined;
    const index = createSessionIndex(listed.sessions);
    if (index.size === 0) return undefined;
    state.index = index;
    return apply(candidates);
  }).catch(() => {});
}

async function mount({ ctx, seams, env, current, file, sessionOf, state, cwd, project }) {
  let view = null;
  let timer = null;
  // S8: the PR lists whose read is already on its way, exactly like the issue scopes below:
  // the selector asks for ONE list at a time and each answer is filled back with the scope it
  // belongs to, so a switch to the other list is never dropped by a read of the first one.
  const prsLoading = new Set();
  // S7: the scopes whose read is already on its way. The selector asks for ONE list at a time
  // and each answer is filled back with the scope it belongs to, so a switch to the other list
  // is never dropped by a read of the first one.
  const issuesLoading = new Set();
  // A presence read that lands after the card closed has nothing to repaint.
  let closed = false;
  try {
    return await ctx.ui.custom((tui, theme, _keybindings, done) => {
      const close = seams.closeOverlay(tui, done);
      let lastRev = current.rev;
      // S14: the view is synchronous, so the PANEL owns the read: one bounded presence
      // read per cache window (never one per frame), and the view asks
      // `sessionLive(id) -> boolean` at paint time. A read that changed the answer repaints
      // the board, so a session that opens or closes shows up without a key press.
      // `presenceEnv` names the agent home the store lives under and defaults to this
      // process's environment, so no other path is ever invented.
      const liveness = createSessionLiveness({
        now: env.now,
        onChanged: () => {
          if (closed) return;
          if (view !== null) view.invalidate();
          if (typeof seams.repaint === 'function') seams.repaint(tui);
        },
        read: ({ now }) => readPresenceHeartbeats({
          env: seams.presenceEnv !== null && typeof seams.presenceEnv === 'object' ? seams.presenceEnv : process.env,
          now,
        }),
      });
      // Every action that writes answers with the board as it is on disk: the card
      // repaints from the truth, in place. No popup answer settles this overlay (S1).
      const showBoard = (answer) => {
        if (answer && answer.board && view) {
          lastRev = answer.board.rev;
          view.setBoard(answer.board);
        }
      };
      view = createTasksView({
        theme,
        helpers: seams.helpers,
        rowsAvailable: () => seams.terminalRows(tui),
        board: current,
        // S13: the project half of `Tasks · <project>`, read once from the repository
        // the panel already resolved — the view never reads git.
        project,
        sessionOf,
        sessionId: env.sessionId,
        sessionIds: env.sessionIds,
        sessionLive: liveness.sessionLive,
        canAssign: env.sessionId !== '',
        requestRender: () => seams.repaint(tui),
        onClose: () => close(null),
        onAction: (action) => {
          if (action.type === 'save') {
            // S1/S12: the popup hands its text back here, in the ONE format `saveText`
            // parses; the board is repainted from the saved document and the popup
            // already closed itself. A refusal (an empty text, say) tells why and
            // writes nothing. S10/S11: the related issue the form held rides beside that
            // text, so an assignment or a clear is the same one write as the text. S3: the
            // form's create-only mark rides beside it too, and the model ignores it on an edit.
            void controller.saveText(action.id, action.text, env, action.issue, action.createIssue).then(showBoard);
            return;
          }
          if (action.type === 'load-issues') {
            // S7: the issue picker opened (or asked to widen) and says WHICH list it shows.
            // The answer becomes the snapshot the box lists, carrying that same scope so a
            // late answer for the other list cannot paint it; the box keeps working (esc, and
            // a list it already has) when the read failed, so no `gh` is ever required.
            const scope = action.scope === ISSUE_SCOPE_ALL ? ISSUE_SCOPE_ALL : ISSUE_SCOPE_MINE;
            if (issuesLoading.has(scope)) return;
            issuesLoading.add(scope);
            void loadIssues({ seams, cwd, scope }).then((listed) => {
              issuesLoading.delete(scope);
              if (view) view.setIssues(issueSnapshot(listed), scope);
            });
            return;
          }
          if (action.type === 'issue-draft') {
            // S10: a picked issue is becoming a task, and its body is only in the issue's own
            // read. The answer fills the form; a failure leaves the picker open with its line
            // instead of losing what the person typed.
            void loadIssueDetail({ seams, cwd, number: action.number }).then((answer) => {
              if (view) view.setIssueDraft(answer);
            });
            return;
          }
          if (action.type === 'load-prs') {
            // S1/S8: the picker opened (or asked to widen) and says WHICH list it shows. This
            // is the ONE read it asks for; the answer becomes the snapshot the box lists,
            // carrying that same scope so a late answer for the other list cannot paint it, and
            // the box keeps working (esc, and a typed number) when the read failed.
            const scope = action.scope === PR_SCOPE_ALL ? PR_SCOPE_ALL : PR_SCOPE_MINE;
            if (prsLoading.has(scope)) return;
            prsLoading.add(scope);
            void loadPullRequests({ seams, cwd, scope }).then((listed) => {
              prsLoading.delete(scope);
              if (view) view.setPullRequests(pullRequestSnapshot(listed), scope);
            });
            return;
          }
          if (action.type === 'link-pr') {
            // S1: the picker chose a number (or had one typed) and closed itself; the
            // existing action applies it and the card repaints from the board.
            void controller.linkPr(action.task.id, action.prNumber, env).then(showBoard);
            return;
          }
          void controller.apply(action, env).then((answer) => {
            showBoard(answer);
            if (answer.close) close(null);
          });
        },
      });
      loadSessions({
        seams, env, state, sessionOf, getView: () => view, remember: (rev) => { lastRev = rev; },
      });
      // The first reading is asked for at once, so the circles are right on the first
      // paint that has an answer; the poll below only re-asks when the window expired.
      void liveness.refresh();
      timer = setInterval(() => {
        void liveness.refresh();
        const read = store.readBoard(file);
        if (read.ok && read.board.rev !== lastRev && view) {
          lastRev = read.board.rev;
          view.setBoard(read.board);
        }
      }, Number.isInteger(seams.pollMs) ? seams.pollMs : POLL_MS);
      if (typeof timer.unref === 'function') timer.unref();
      return view;
    }, OVERLAY);
  } finally {
    closed = true;
    if (timer !== null) clearInterval(timer);
    if (view !== null) view.dispose();
  }
}

// S1: the snapshot the PR picker lists. A failed read (no gh, an unreadable list) is
// an ANSWER too: the box shows its text and still closes with `esc`, and a typed
// number links without it, so the board never depends on gh.
function pullRequestSnapshot(listed) {
  if (listed && listed.ok === true) {
    return { loading: false, rows: Array.isArray(listed.rows) ? listed.rows : [], error: null };
  }
  return { loading: false, rows: [], error: (listed && listed.error) || NO_PRS_LINE };
}

// The ONE read the view cannot do itself: it is asynchronous and the view is not.
// An absent seam or a throw is the same answer the box shows, never a crash. `scope` is the
// list the selector is showing (`mine` first, `all` once widened, S8), and it travels to the
// seam and back beside the rows so the view can tell which list it is holding.
async function loadPullRequests({ seams, cwd, scope }) {
  if (typeof seams.listPullRequests !== 'function') return { ok: false, error: NO_PRS_LINE };
  try {
    return await seams.listPullRequests(cwd, scope);
  } catch (err) {
    return { ok: false, error: `tasks: ${(err && err.message) || err}` };
  }
}

// S10/S7: the issue picker's list, on the PR picker's own pattern — bounded, on demand, and an
// absent CLI is an answer. A failed read (no gh, an unreadable list) is an ANSWER too: the box
// shows its text and still closes with `esc`, so the board never depends on gh. `scope` is the
// list the selector is showing (`mine` first, `all` once widened), and it travels to the seam
// and back beside the rows so the view can tell which list it is holding.
function issueSnapshot(listed) {
  if (listed && listed.ok === true) {
    return { loading: false, rows: Array.isArray(listed.rows) ? listed.rows : [], error: null };
  }
  return { loading: false, rows: [], error: (listed && listed.error) || NO_ISSUES_LINE };
}

async function loadIssues({ seams, cwd, scope }) {
  if (typeof seams.listIssues !== 'function') return { ok: false, error: NO_ISSUES_LINE };
  try {
    return await seams.listIssues(cwd, scope);
  } catch (err) {
    return { ok: false, error: `tasks: ${(err && err.message) || err}` };
  }
}

// S10: the body of ONE picked issue, read only when that issue is becoming a task.
async function loadIssueDetail({ seams, cwd, number }) {
  if (typeof seams.issueDetail !== 'function') return { ok: false, error: NO_ISSUES_LINE };
  try {
    return await seams.issueDetail(cwd, number);
  } catch (err) {
    return { ok: false, error: `tasks: ${(err && err.message) || err}` };
  }
}

async function openTasksPanel({ ctx, pi, seams }) {
  const ui = ctx && ctx.ui;
  const notify = (text, level) => {
    try {
      if (ui && typeof ui.notify === 'function') ui.notify(text, level);
    } catch {
      // A dead UI never fails the command.
    }
  };
  if (!ui || typeof ui.custom !== 'function') {
    notify(NO_UI_LINE, 'info');
    return;
  }
  const cwd = typeof ctx.cwd === 'string' && ctx.cwd.length > 0 ? ctx.cwd : process.cwd();
  let repo;
  try {
    repo = await seams.repoIdentity(cwd);
  } catch (err) {
    const message = (err && err.message) || String(err);
    notify(/not a git repository/i.test(message) ? seams.notGitLine(cwd) : `tasks: ${message}`, 'info');
    return;
  }
  const file = store.boardFileIn(repo.commonDir);
  const env = envFor(ctx, pi, file, seams, cwd);
  const sessionOf = sessionResolver(ctx);
  const state = { index: null };
  const read = store.readBoard(file);
  if (!read.ok) {
    notify(`tasks: ${read.error}`, 'error');
    return;
  }
  await mount({ ctx, seams, env, cwd, current: read.board, file, sessionOf, state, project: projectNameOf(repo) });
}

module.exports = { NO_UI_LINE, PRESENCE_REFRESH_MS, createSessionLiveness, openTasksPanel };
