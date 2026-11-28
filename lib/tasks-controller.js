'use strict';
// tasks-board T3 (S4, S7, S8, S11, S12): what a key of the board DOES.
//
// The view only names an intent (`lib/tasks-view.js`); this module applies it to
// the shared document through the one locked update (`lib/tasks-board-store.js`)
// and, for `send`, to the agent. Every seam it touches arrives in `env`, so the
// whole thing runs without Pi: `{ file, sessionId, isIdle(), send(text),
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

// Run one transition under the lock and answer with the board on disk. A refusal
// is told once and still answers the board, so the view never keeps a stale one.
async function update(env, mutate) {
  const result = await store.updateBoard(env.file, mutate);
  if (!result.ok) tell(env, result.error, 'error');
  const read = store.readBoard(env.file);
  return { ok: result.ok === true, board: read.ok ? read.board : undefined };
}

// Only a backlog task can be sent or pasted: another session may have taken it
// between the panel's last read and this write, and the fresh document decides.
function takeFromBacklog(id, sessionId, now) {
  return (current) => {
    const task = current.tasks.find((entry) => entry.id === id);
    if (!task || task.status !== 'backlog') return { ok: false, error: 'this task is no longer in backlog' };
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
    pendingSend = { taskId: action.task.id, text: text.trim() };
    env.paste(text);
    tell(env, 'The agent is busy: the task was pasted in the input. It moves to In progress when you send it.', 'info');
    return { close: true };
  }
  const taken = await update(env, takeFromBacklog(action.task.id, sessionId, env.now()));
  if (!taken.ok) return { board: taken.board };
  try {
    env.send(text);
  } catch (err) {
    await update(env, (current) => board.moveTask(current, action.task.id, 'backlog', { now: env.now() }));
    tell(env, `tasks: the agent did not take the task: ${(err && err.message) || err}`, 'error');
    return { board: store.readBoard(env.file).board };
  }
  return { board: taken.board, close: true };
}

// The session hook: a prompt that is exactly the pasted text moves its task.
async function onUserPrompt(prompt, env) {
  if (pendingSend === null || typeof prompt !== 'string' || prompt.trim() !== pendingSend.text) return undefined;
  const { taskId } = pendingSend;
  pendingSend = null;
  const sessionId = typeof env.sessionId === 'string' ? env.sessionId : '';
  if (sessionId === '') return undefined;
  return update(env, takeFromBacklog(taskId, sessionId, env.now()));
}

async function apply(action, env) {
  switch (action.type) {
    case 'send':
      return send(action, env);
    case 'move': {
      const sessionId = typeof env.sessionId === 'string' ? env.sessionId : '';
      return update(env, (current) => board.moveTask(current, action.task.id, action.to, { sessionId, now: env.now() }));
    }
    case 'claim': {
      const sessionId = typeof env.sessionId === 'string' ? env.sessionId : '';
      return update(env, (current) => board.claimTask(current, action.task.id, sessionId));
    }
    case 'delete':
      return update(env, (current) => board.deleteTask(current, action.task.id));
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

module.exports = { apply, clearPendingSend, hasPendingSend, onUserPrompt, parseTaskText, saveText, taskText };
