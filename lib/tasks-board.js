'use strict';
// tasks-board T1 (S1, S4-S9, S10): the pure board model of `/tasks`.
//
// One document per git clone: { version, rev, nextId, tasks }. Every function
// here takes a board and returns a NEW one — nothing is mutated and nothing is
// read or written (the file is `lib/tasks-board-store.js`'s). A transition
// answers `{ ok: true, board, ... }` or `{ ok: false, error }`; it never throws.
//
// Three columns: `backlog`, `in_progress`, `done`. A session is stored by its
// full id; what is SHOWN comes from `sessionLabel`, so a rename shows up without
// rewriting the board.

const BOARD_VERSION = 1;
const STATUSES = ['backlog', 'in_progress', 'done'];
const TITLE_MAX = 200;
const SHORT_ID_LENGTH = 8;

function emptyBoard() {
  return { version: BOARD_VERSION, rev: 0, nextId: 1, tasks: [] };
}

const LABELS = Object.freeze({ backlog: 'backlog', in_progress: 'in progress', done: 'done' });

function labelOf(status) {
  return LABELS[status] || status;
}

function refuse(error, extra) {
  return { ok: false, error, ...(extra || {}) };
}

function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isTaskShape(task) {
  return task !== null && typeof task === 'object' && !Array.isArray(task)
    && isPositiveInteger(task.id)
    && typeof task.title === 'string' && task.title.length > 0
    && STATUSES.includes(task.status)
    && (task.sessionId === null || typeof task.sessionId === 'string')
    && (task.prNumber === null || isPositiveInteger(task.prNumber))
    && (task.description === undefined || typeof task.description === 'string')
    && typeof task.createdAt === 'number'
    && (task.startedAt === null || typeof task.startedAt === 'number')
    && (task.doneAt === null || typeof task.doneAt === 'number');
}

// A document read from disk is trusted only after this: a board that does not
// parse or does not match is REFUSED, never read as empty, because the next
// write would then replace the person's tasks.
function parseBoard(raw) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return refuse('the tasks board is not valid JSON');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return refuse('the tasks board has an unexpected shape');
  }
  if (value.version !== BOARD_VERSION) return refuse('the tasks board has an unknown version');
  if (!Number.isInteger(value.rev) || value.rev < 0 || !isPositiveInteger(value.nextId)
    || !Array.isArray(value.tasks) || !value.tasks.every(isTaskShape)) {
    return refuse('the tasks board has an unexpected shape');
  }
  // Integrity, not a formality: a duplicated id or a nextId that does not clear
  // the highest one would mint a second task with an existing id, and every later
  // key would act on both. Such a document is refused, so it is never rewritten.
  const ids = new Set();
  let highest = 0;
  for (const task of value.tasks) {
    if (ids.has(task.id)) return refuse('the tasks board has a duplicated task id');
    ids.add(task.id);
    highest = Math.max(highest, task.id);
  }
  if (value.nextId <= highest) return refuse('the tasks board has an inconsistent id counter');
  return { ok: true, board: value };
}

function findTask(board, id) {
  return board.tasks.find((task) => task.id === id) || null;
}

function replaceTask(board, id, patch) {
  return { ...board, tasks: board.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)) };
}

// The one reading of a title and a description, shared by create and edit.
function readFields(input) {
  const title = input && typeof input.title === 'string' ? input.title.trim() : '';
  if (title.length === 0) return refuse('a task needs a title');
  if (title.length > TITLE_MAX) return refuse(`a task title is at most ${TITLE_MAX} characters`);
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  return { ok: true, title, description };
}

function createTask(board, input, now) {
  const fields = readFields(input);
  if (!fields.ok) return fields;
  const task = {
    id: board.nextId,
    title: fields.title,
    ...(fields.description.length > 0 ? { description: fields.description } : {}),
    status: 'backlog',
    sessionId: null,
    prNumber: null,
    createdAt: now,
    startedAt: null,
    doneAt: null,
  };
  return { ok: true, task, board: { ...board, nextId: board.nextId + 1, tasks: [...board.tasks, task] } };
}

// Only a backlog task is edited: once it has been sent, the agent holds the
// text that was sent, so changing it here would show something nobody did.
function editTask(board, id, input) {
  const task = findTask(board, id);
  if (task === null) return refuse('no such task');
  if (task.status !== 'backlog') return refuse('only a task in backlog can be edited');
  const fields = readFields(input);
  if (!fields.ok) return fields;
  const { description: _dropped, ...rest } = task;
  const next = { ...rest, title: fields.title, ...(fields.description.length > 0 ? { description: fields.description } : {}) };
  return { ok: true, board: { ...board, tasks: board.tasks.map((entry) => (entry.id === id ? next : entry)) } };
}

// What the agent is sent: the description, or the title when there is none.
function agentPrompt(task) {
  const description = typeof task.description === 'string' ? task.description.trim() : '';
  return description.length > 0 ? description : task.title;
}

// The one manual move. `in_progress` needs the session that will own it;
// `backlog` forgets the session and the start; `done` keeps both. A PR is never
// cleared by a move, so a reopened task still shows the PR that closed it.
function moveTask(board, id, status, options) {
  const task = findTask(board, id);
  if (task === null) return refuse('no such task');
  if (!STATUSES.includes(status)) return refuse('no such column');
  // The card a key was pressed on named a column. When another session moved the
  // task meanwhile, the move is refused instead of undoing what it did.
  const from = options && typeof options.from === 'string' ? options.from : null;
  if (from !== null && task.status !== from) {
    return refuse(`this task is no longer in ${labelOf(from)}, so it was not moved`);
  }
  const now = options && typeof options.now === 'number' ? options.now : Date.now();
  if (status === 'in_progress') {
    const sessionId = options && typeof options.sessionId === 'string' ? options.sessionId : '';
    if (sessionId.length === 0) return refuse('a task in progress needs a session');
    return { ok: true, board: replaceTask(board, id, { status, sessionId, startedAt: now, doneAt: null }) };
  }
  if (status === 'backlog') {
    return { ok: true, board: replaceTask(board, id, { status, sessionId: null, startedAt: null, doneAt: null }) };
  }
  return { ok: true, board: replaceTask(board, id, { status, doneAt: now }) };
}

function claimTask(board, id, sessionId) {
  const task = findTask(board, id);
  if (task === null) return refuse('no such task');
  if (task.status !== 'in_progress') return refuse('only a task in progress can be claimed');
  if (typeof sessionId !== 'string' || sessionId.length === 0) return refuse('a claim needs a session');
  return { ok: true, board: replaceTask(board, id, { sessionId }) };
}

// A PR number closes the task. `null` only unlinks: the column stays.
function linkPr(board, id, prNumber, now) {
  const task = findTask(board, id);
  if (task === null) return refuse('no such task');
  if (prNumber === null) return { ok: true, board: replaceTask(board, id, { prNumber: null }) };
  if (!isPositiveInteger(prNumber)) return refuse('a pull request number is a positive integer');
  return { ok: true, board: replaceTask(board, id, { status: 'done', prNumber, doneAt: now }) };
}

// The PR capture: a session (and its lineage) opened PR `prNumber`. Exactly one
// in-progress task owned by those sessions closes; none or several close
// nothing, and the reason says which, so the caller can tell the person.
function completeBySession(board, sessionIds, prNumber, now) {
  sessionIds = Array.isArray(sessionIds) ? sessionIds : [];
  const ids = new Set(sessionIds);
  const owned = board.tasks.filter((task) => task.status === 'in_progress' && task.sessionId !== null
    && ids.has(task.sessionId));
  if (owned.length === 0) return refuse('no task in progress for this session', { reason: 'none' });
  if (owned.length > 1) return refuse('this session owns several tasks in progress', { reason: 'ambiguous' });
  const linked = linkPr(board, owned[0].id, prNumber, now);
  if (!linked.ok) return linked;
  // The task follows the session that opened the PR: after a `/warp` fork that is
  // the descendant, which is the one the card should name.
  const taker = typeof sessionIds[0] === 'string' && sessionIds[0] !== '' ? sessionIds[0] : owned[0].sessionId;
  const next = replaceTask(linked.board, owned[0].id, { sessionId: taker });
  return { ok: true, board: next, task: findTask(next, owned[0].id) };
}

// A done task whose session no longer exists drops the session and keeps the
// rest. An in-progress one is left alone on purpose: the work may live on in a
// worktree, so the person decides (claim it, or send it back to backlog).
function releaseGoneSessions(board, isAlive) {
  let changed = false;
  const tasks = board.tasks.map((task) => {
    if (task.status !== 'done' || task.sessionId === null || isAlive(task.sessionId)) return task;
    changed = true;
    return { ...task, sessionId: null };
  });
  return changed ? { ...board, tasks } : board;
}

// `pairs` is a Map of the exact `{ id -> sessionId }` an owner listing started
// from: only those pairs are released, so a listing read earlier never clears an
// owner another session assigned after it.
function releaseGonePairs(board, isAlive, pairs) {
  let changed = false;
  const tasks = board.tasks.map((task) => {
    if (task.status !== 'done' || task.sessionId === null) return task;
    if (pairs.get(task.id) !== task.sessionId) return task;
    if (isAlive(task.sessionId)) return task;
    changed = true;
    return { ...task, sessionId: null };
  });
  return changed ? { ...board, tasks } : board;
}

function deleteTask(board, id) {
  if (findTask(board, id) === null) return refuse('no such task');
  return { ok: true, board: { ...board, tasks: board.tasks.filter((task) => task.id !== id) } };
}

function columns(board) {
  const by = (status) => board.tasks.filter((task) => task.status === status);
  return {
    backlog: by('backlog').sort((a, b) => a.createdAt - b.createdAt || a.id - b.id),
    in_progress: by('in_progress').sort((a, b) => a.startedAt - b.startedAt || a.id - b.id),
    done: by('done').sort((a, b) => b.doneAt - a.doneAt || b.id - a.id),
  };
}

// What shows under a card: the session's name when it has one, else the first
// eight characters of its id — never the first message, which is what makes an
// unnamed session long. Clamped to `width` with an ellipsis; '' without a
// session.
// The COLUMNS one character takes in a terminal. A CJK or emoji character takes
// two, so clamping by character count let a name overrun its card and pushed the
// PR out of it.
function charColumns(ch) {
  const code = ch.codePointAt(0);
  if (code < 0x1100) return 1;
  // Emoji and the pictographs around it are double width, and so are the two
  // emoji presentation blocks.
  // Every pictograph block — including 🟢 and the other geometric shapes — is
  // double width, so the whole supplementary emoji plane counts as two.
  if (code >= 0x1f000) return 2;
  if (code >= 0x2600 && code <= 0x27bf) return 2;
  return /[\u1100-\u115f\u2e80-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/u.test(ch) ? 2 : 1;
}

function columnsOf(text) {
  let total = 0;
  for (const ch of text) total += charColumns(ch);
  return total;
}

function sessionLabel(session, width) {
  if (!session || typeof session.id !== 'string' || session.id.length === 0) return '';
  const name = typeof session.name === 'string' ? session.name.trim().replace(/\s+/g, ' ') : '';
  const text = name.length > 0 ? name : session.id.slice(0, SHORT_ID_LENGTH);
  if (!Number.isInteger(width) || width < 1) return '';
  if (columnsOf(text) <= width) return text;
  // One column is kept for the ellipsis itself.
  const room = Math.max(0, width - 1);
  let out = '';
  let used = 0;
  for (const ch of text) {
    const cost = charColumns(ch);
    if (used + cost > room) break;
    out += ch;
    used += cost;
  }
  return `${out}…`;
}

module.exports = {
  BOARD_VERSION,
  STATUSES,
  emptyBoard,
  parseBoard,
  createTask,
  editTask,
  agentPrompt,
  moveTask,
  claimTask,
  linkPr,
  completeBySession,
  releaseGoneSessions,
  releaseGonePairs,
  deleteTask,
  columns,
  sessionLabel,
};
