'use strict';
// tasks-board T3/T10 (S4, S14-S17): what a key of the board DOES.
//
// The view only names an intent (`lib/tasks-view.js`); this module applies it to
// the shared journal through the one update (`lib/tasks-board-store.js`)
// and, for `send`, to the agent. Every seam it touches arrives in `env`, so the
// whole thing runs without Pi: `{ file, sessionId, sessionIds, isIdle(), send(text),
// paste(text), notify(text, level), now() }`.
//
// An answer is `{ board?, close?, intent? }`: `board` is the document as it is on
// disk after the action (so the view repaints from the truth, whether the action
// worked or was refused), `close` asks the overlay to settle, and `intent` hands
// back a key that needs a prompt the overlay cannot hold (new, edit, link-pr).

const board = require('./tasks-board.js');
const store = require('./tasks-board-store.js');

// A task pasted into the input of a BUSY agent moves only when that exact text is
// submitted. One slot per process: the person pastes one task at a time.
let pendingSend = null;

function clearPendingSend() {
  pendingSend = null;
}

function hasPendingSend() {
  return pendingSend !== null;
}

// The first non-empty line is the title and everything after it the description,
// the way a commit message reads. One editor holds both (S11).
function parseTaskText(text) {
  const lines = String(text === undefined || text === null ? '' : text).replace(/\r\n/g, '\n').split('\n');
  const at = lines.findIndex((line) => line.trim() !== '');
  if (at < 0) return { title: '', description: '' };
  return { title: lines[at].trim(), description: lines.slice(at + 1).join('\n').trim() };
}

// The editor's prefill for an existing task: the inverse of `parseTaskText`.
function taskText(task) {
  const description = typeof task.description === 'string' ? task.description.trim() : '';
  return description === '' ? task.title : `${task.title}\n\n${description}`;
}

function tell(env, text, level) {
  try {
    if (typeof env.notify === 'function') env.notify(text, level);
  } catch {
    // A dead UI never turns a refusal into a throw.
  }
}

// Run one transition against the journal and answer with the board as it is on disk. A refusal
// is told once and still answers the board, so the view never keeps a stale one.
async function update(env, mutate) {
  const result = await store.updateBoard(env.file, mutate);
  if (!result.ok) tell(env, result.error, 'error');
  const read = store.readBoard(env.file);
  return { ok: result.ok === true, board: read.ok ? read.board : undefined };
}

// Only a backlog task can be sent or pasted: another session may have taken it
// between the panel's last read and this write, and the fresh document decides.
function takeFromBacklog(id, sessionId, now, expectedText) {
  return (current) => {
    const task = current.tasks.find((entry) => entry.id === id);
    if (!task || task.status !== 'backlog') return { ok: false, error: 'this task is no longer in backlog' };
    // A pasted task carries the text it was pasted with: if it was edited since,
    // the agent would act on instructions the task no longer has.
    // The whole task must still read as it did when it was pasted: a title-only
    // edit changes the task even when the prompt the agent receives is the same.
    if (typeof expectedText === 'string' && taskText(task).trim() !== expectedText) {
      return { ok: false, error: 'this task was edited after it was pasted, so it was not moved' };
    }
    return board.moveTask(current, id, 'in_progress', { sessionId, now });
  };
}

async function send(action, env) {
  const sessionId = typeof env.sessionId === 'string' ? env.sessionId : '';
  if (sessionId === '') {
    tell(env, 'tasks: this session has no id yet, so the task cannot be assigned to it', 'error');
    return {};
  }
  const text = board.agentPrompt(action.task);
  if (!env.isIdle()) {
    const read = store.readBoard(env.file);
    const current = read.ok ? read.board.tasks.find((task) => task.id === action.task.id) : undefined;
    if (!current || current.status !== 'backlog') {
      tell(env, 'this task is no longer in backlog, so it was not pasted', 'error');
      return { board: read.ok ? read.board : undefined };
    }
    const fresh = board.agentPrompt(current);
    pendingSend = { file: env.file, taskId: current.id, text: fresh.trim(), signature: taskText(current).trim() };
    env.paste(fresh);
    tell(env, 'The agent is busy: the task was pasted in the input. It moves to In progress when you send it.', 'info');
    return { close: true };
  }
  const taken = await update(env, takeFromBacklog(action.task.id, sessionId, env.now()));
  if (!taken.ok) return { board: taken.board };
  // The transition read the document, so this is the description as it is NOW: an
  // edit another session saved is what the agent gets, never the card's copy.
  const fresh = taken.board.tasks.find((task) => task.id === action.task.id);
  // The claim applied, but the append and the prompt are not one step: another session
  // may have deleted or reassigned the card in between. Sending then would hand the
  // agent a task nobody owns (or that no longer exists), so the card this session just
  // read is checked before anything is dispatched.
  if (!fresh || fresh.status !== 'in_progress' || fresh.sessionId !== sessionId) {
    tell(env, 'this task was deleted or taken by another session, so nothing was sent', 'error');
    return { board: taken.board };
  }
  try {
    env.send(fresh ? board.agentPrompt(fresh) : text);
  } catch (err) {
    // Only this send's own claim goes back: a task another session took meanwhile
    // keeps its assignment.
    await update(env, (current) => {
      const task = current.tasks.find((entry) => entry.id === action.task.id);
      if (!task || task.status !== 'in_progress' || task.sessionId !== sessionId) {
        return { ok: false, error: 'this task is no longer held by this send' };
      }
      return board.moveTask(current, action.task.id, 'backlog', { sessionId, now: env.now() });
    });
    tell(env, `tasks: the agent did not take the task: ${(err && err.message) || err}`, 'error');
    return { board: store.readBoard(env.file).board };
  }
  return { board: taken.board, close: true };
}

// The session hook: a prompt that is exactly the pasted text moves its task.
async function onUserPrompt(prompt, env) {
  if (pendingSend === null || typeof prompt !== 'string' || prompt.trim() !== pendingSend.text) return undefined;
  if (pendingSend.file !== env.file) return undefined;
  const { taskId, signature: expected } = pendingSend;
  pendingSend = null;
  const sessionId = typeof env.sessionId === 'string' ? env.sessionId : '';
  if (sessionId === '') return undefined;
  return update(env, takeFromBacklog(taskId, sessionId, env.now(), expected));
}

// The lineage of the session that is acting: the current session first, then its
// ancestors. `env.sessionIds` is what the panel resolved from the session file, so
// a `/warp` fork acts as the owner of its ancestor's task (D12, D15).
function lineageOf(env) {
  return board.sessionIdsOf(env);
}

// `candidates` is the listing's own snapshot of the owners as they stood BEFORE the
// slow call: one `{ id, sessionId, status, startedAt }` per card, read at `at`. Only
// those pairs are released, so a listing that comes back late never clears an owner
// assigned after it, never returns to backlog a card that moved meanwhile, and never
// touches a card the same owner sent AGAIN (a send takes a new `startedAt`). The
// grace is judged on the snapshot's start and instant, not on the moment the listing
// returned, so a slow listing cannot age a brand-new send past it.
async function releaseGone(env, isAlive, candidates) {
  const pairs = new Map();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (candidate && typeof candidate.id === 'number' && typeof candidate.sessionId === 'string'
      && (candidate.status === 'in_progress' || candidate.status === 'done')
      && (candidate.startedAt === null || typeof candidate.startedAt === 'number')
      && typeof candidate.at === 'number') {
      pairs.set(candidate.id, {
        status: candidate.status, sessionId: candidate.sessionId, startedAt: candidate.startedAt, at: candidate.at,
      });
    }
  }
  if (pairs.size === 0) return { ok: true, board: undefined };
  return update(env, (current) => ({ ok: true, board: board.releaseGonePairs(current, isAlive, pairs) }));
}

// D15: a task owned by an ancestor of this session is re-pointed to this session,
// so a `/warp` fork never orphans it. A plain session answers nothing and writes
// nothing.
async function adoptLineage(env) {
  if (lineageOf(env).length < 2) return {};
  return update(env, (current) => ({ ok: true, board: board.adoptByLineage(current, lineageOf(env)) }));
}

// A PR number from what the person typed: `12`, `#12` or a pull request URL.
function parsePrNumber(text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  const match = /^#?(\d+)$/.exec(raw) || /\/pull\/(\d+)(?:[/?#].*)?$/.exec(raw);
  const number = match ? Number(match[1]) : NaN;
  return Number.isInteger(number) && number > 0 ? number : null;
}

// S9: a PR the person picked or typed. Only an in-progress task this session owns
// takes one, and there is no unlink (D13).
async function linkPr(id, prNumber, env) {
  return update(env, (current) => board.linkPr(current, id, prNumber, env.now(), { sessionIds: lineageOf(env) }));
}

// S5: this session (or its lineage, `env.sessionIds`) opened PR `prNumber`. The
// one in-progress task it owns closes with it. A session that owns none is just
// working on something else — silence. One that owns several cannot say which
// the PR closes, so nothing moves and the person is told how to link it.
async function onPullRequestCreated(prNumber, env) {
  const result = await store.updateBoard(env.file, (current) => board.completeBySession(current, env.sessionIds, prNumber, env.now()));
  const read = store.readBoard(env.file);
  const answer = { board: read.ok ? read.board : undefined };
  if (result.ok) tell(env, `Task "${result.task.title}" is done: PR #${prNumber}`, 'info');
  else if (result.reason === 'ambiguous') {
    tell(env, `PR #${prNumber} opened, but this session has several tasks in progress: open /tasks and press p on the right one`, 'info');
  } else if (result.reason !== 'none') tell(env, result.error, 'error');
  return answer;
}

async function apply(action, env) {
  switch (action.type) {
    case 'send':
      return send(action, env);
    case 'move': {
      const sessionId = typeof env.sessionId === 'string' ? env.sessionId : '';
      // The card named a column: a move is refused when another session already
      // took the task somewhere else, instead of undoing what it did. The task in
      // progress is moved only by the session that owns it, or its `/warp` lineage.
      return update(env, (current) => board.moveTask(current, action.task.id, action.to, {
        sessionId, sessionIds: lineageOf(env), now: env.now(), from: action.task.status,
      }));
    }
    case 'delete':
      // S15: any session deletes a task of any column, and nothing else is asked.
      return update(env, (current) => board.deleteTask(current, action.task.id));
    case 'open-pr': {
      const opened = typeof env.openPr === 'function' ? await env.openPr(action.task.prNumber) : { ok: false, error: 'tasks: this host cannot open a pull request' };
      if (!opened.ok) tell(env, opened.error, 'error');
      return {};
    }
    case 'new':
    case 'edit':
    case 'link-pr':
      return { intent: action };
    default:
      return {};
  }
}

// The text the person typed for a new task (`id` null) or an edit.
async function saveText(id, text, env) {
  const fields = parseTaskText(text);
  return update(env, (current) => (id === null
    ? board.createTask(current, fields, env.now())
    : board.editTask(current, id, fields)));
}

module.exports = {
  apply, clearPendingSend, hasPendingSend, linkPr, onPullRequestCreated, releaseGone, adoptLineage, onUserPrompt, parsePrNumber, parseTaskText, saveText, taskText,
};
