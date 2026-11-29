'use strict';
// tasks-board T3 (S1, S2, S4, S11, S12): the body of `/tasks`.
//
// Resolve the clone, read the one shared board, mount the kanban card
// (`lib/tasks-view.js`) as an overlay and run the loop around it. The overlay
// cannot hold a text prompt, so `new` and `edit` settle it with an intent, the
// loop asks ONE editor (first line the title, the rest the description), saves,
// and mounts the card again on the board as it is then. The other keys act live
// through `lib/tasks-controller.js` and repaint from the board on disk. A busy
// agent is handed a QUEUED follow-up, so the board never writes the input (D18); every
// prompt it dispatches carries the claim tag (D19), and the `input` hook in the
// extension verifies that claim when the text is consumed, wherever it comes back from.
// A queued card cannot go back to Backlog until the host proves the queue empty (D20),
// so the panel marks the cards it queued and the footer stops offering that one key.
//
// While the card is open the file is re-read on a short timer, because the board
// is shared: a task another session creates or moves appears without reopening.
// Every host seam arrives in `seams`, so the loop runs without Pi.

const store = require('./tasks-board-store.js');
const controller = require('./tasks-controller.js');
const { createSessionIndex, sessionLineage } = require('./tasks-sessions.js');
const { createTasksView } = require('./tasks-view.js');

const NO_UI_LINE = 'tasks: the board needs an interactive session with overlay support';
const NEW_TITLE = 'New task: first line is the title, the rest the description';
const EDIT_TITLE = 'Edit task: first line is the title, the rest the description';
const POLL_MS = 1500;
const OVERLAY = Object.freeze({
  overlay: true,
  overlayOptions: Object.freeze({ anchor: 'center', width: '85%', minWidth: 60, maxHeight: '100%' }),
});
const INTENT_TYPES = new Set(['new', 'edit', 'link-pr']);
const TYPE_NUMBER = 'Type a PR number or URL…';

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
    isIdle: () => {
      try {
        return typeof ctx.isIdle === 'function' ? ctx.isIdle() === true : true;
      } catch {
        return true;
      }
    },
    send: (text) => pi.sendUserMessage(text),
    // D18/D19: a BUSY agent is handed the fresh, TAGGED description as the host's
    // follow-up, never as a draft in the input: the message waits for the current work to
    // finish and nothing here has to chase, compare or clear a text. A host without the
    // route refuses here, so the claim is rolled back instead of being held.
    queue: (text) => {
      if (!pi || typeof pi.sendUserMessage !== 'function') throw new Error('this host cannot queue a follow-up message');
      pi.sendUserMessage(text, { deliverAs: 'followUp' });
    },
    notify: (text, level) => ui.notify(text, level),
    now: () => Date.now(),
  };
}

// D20/D21: the marker of a queued follow-up never outlives the queue, but the host enqueues
// asynchronously, so "nothing pending" alone proves nothing about a marker produced a moment
// ago. The host boundary clears it (a user message that delivers THIS card's prompt, a run
// ending with nothing pending), and opening the board while this session is idle with
// nothing pending is the same positive reading — restricted to markers past the staleness
// grace, so a card can never stay stuck while a message still on its way keeps it held.
// Both halves must be observed: a missing seam clears nothing.
function forgetSettledQueue(ctx) {
  try {
    if (!(typeof ctx.isIdle === 'function' && ctx.isIdle() === true)) return;
    if (!(typeof ctx.hasPendingMessages === 'function' && ctx.hasPendingMessages() === false)) return;
    controller.forgetStaleQueued(Date.now());
  } catch {
    // Bookkeeping: a failure here never fails the command.
  }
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

async function mount({ ctx, seams, env, current, file, sessionOf, state }) {
  let view = null;
  let timer = null;
  try {
    return await ctx.ui.custom((tui, theme, _keybindings, done) => {
      const close = seams.closeOverlay(tui, done);
      let lastRev = current.rev;
      view = createTasksView({
        theme,
        helpers: seams.helpers,
        rowsAvailable: () => seams.terminalRows(tui),
        board: current,
        sessionOf,
        sessionId: env.sessionId,
        sessionIds: env.sessionIds,
        queued: (id) => controller.isQueued(id),
        canAssign: env.sessionId !== '',
        requestRender: () => seams.repaint(tui),
        onClose: () => close(null),
        onAction: (action) => {
          if (INTENT_TYPES.has(action.type)) {
            close(action);
            return;
          }
          void controller.apply(action, env).then((answer) => {
            if (answer.board && view) {
              lastRev = answer.board.rev;
              view.setBoard(answer.board);
            }
            if (answer.close) close(null);
          });
        },
      });
      loadSessions({
        seams, env, state, sessionOf, getView: () => view, remember: (rev) => { lastRev = rev; },
      });
      timer = setInterval(() => {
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
    if (timer !== null) clearInterval(timer);
    if (view !== null) view.dispose();
  }
}

// S9: pick a pull request of the project (open or closed) for a task, or type
// its number. Without gh (or when its read fails) the number is asked directly:
// the board never depends on gh.
async function linkPullRequest({ ctx, seams, env, task, cwd }) {
  const ui = ctx.ui;
  const tell = (text, level) => {
    try {
      ui.notify(text, level);
    } catch {
      // A dead UI never fails the flow.
    }
  };
  const listed = typeof seams.listPullRequests === 'function'
    ? await seams.listPullRequests(cwd)
    : { ok: false, error: 'tasks: this host cannot list pull requests' };
  let number = null;
  let typed = !listed.ok;
  if (!listed.ok) tell(`tasks: ${listed.error}; type the number instead`, 'info');
  else {
    const labels = [
      TYPE_NUMBER,
      ...listed.rows.map((row) => `#${row.number} [${String(row.state || '').toLowerCase()}] ${row.title}`),
    ];
    const choice = await ui.select(`Pull request for "${task.title}"`, labels);
    if (typeof choice !== 'string') return;
    if (choice === TYPE_NUMBER) typed = true;
    else number = controller.parsePrNumber(choice.split(' ')[0]);
  }
  if (typed) {
    const text = await ui.input('Pull request number or URL');
    if (typeof text !== 'string') return;
    number = controller.parsePrNumber(text);
    if (number === null) {
      tell(`tasks: "${text.trim()}" is not a pull request number or URL`, 'error');
      return;
    }
  }
  if (number !== null) await controller.linkPr(task.id, number, env);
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
  forgetSettledQueue(ctx);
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
  for (;;) {
    const read = store.readBoard(file);
    if (!read.ok) {
      notify(`tasks: ${read.error}`, 'error');
      return;
    }
    const intent = await mount({ ctx, seams, env, current: read.board, file, sessionOf, state });
    if (!intent) return;
    if (intent.type === 'new' || intent.type === 'edit') {
      const editing = intent.type === 'edit';
      const text = await ui.editor(editing ? EDIT_TITLE : NEW_TITLE, editing ? controller.taskText(intent.task) : '');
      if (typeof text === 'string') await controller.saveText(editing ? intent.task.id : null, text, env);
    } else if (intent.type === 'link-pr') {
      await linkPullRequest({ ctx, seams, env, task: intent.task, cwd });
    }
  }
}

module.exports = { NO_UI_LINE, openTasksPanel };
