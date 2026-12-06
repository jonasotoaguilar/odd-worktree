'use strict';
// tasks-board T1/T10/T3b/T3c (S1, S4-S9, S10, S14-S17): the pure board model of `/tasks`.
//
// One document per git clone: { version, rev, nextId, tasks }. Every function
// here takes a board and returns a NEW one — nothing is mutated and nothing is
// read or written (the file is `lib/tasks-board-store.js`'s). A transition
// answers `{ ok: true, board, ... }` or `{ ok: false, error }`; it never throws.
//
// Three columns: `backlog`, `in_progress`, `done`. A session is stored by its
// full id; what is SHOWN comes from `sessionLabel`, so a rename shows up without
// rewriting the board.
//
// Ownership (D12, S14) reads a card two ways — the EXACT owner session
// (`ownsExactly`) and its `/warp` LINEAGE (`ownsInLineage`) — and both readings are
// still what the AUTOMATIC paths decide on: closing an in-progress card with a PR
// (`linkPr`, `completeBySession`, `completeClaim`), the send's claim and its rollback,
// and the footer's pin and ordering. What they no longer decide is a MANUAL move.
//
// S15/L2 (a deliberate product rule from the human, not a bug): the three manual moves —
// in progress to backlog, in progress to done, and backlog to in progress — are allowed
// from ANY session. `manual: true` is what marks them, so the automatic paths keep their
// own rules byte for byte; asking for confirmation is the view's, one inline confirmation
// shared with the delete, never a silent write.
//
// S16/L3 (the same, in the human's own words): a done card's one move is `reopen`, back to
// backlog. It takes the session and the associated PR away, KEEPS the original date record
// (`createdAt` and `doneAt` are never erased) and adds ONE field of its own, `reopenedAt`,
// replaced by the newest reopen. Any task of any column is deleted by anyone.

const BOARD_VERSION = 1;
const STATUSES = ['backlog', 'in_progress', 'done'];
const TITLE_MAX = 200;
// S2: the ONE sentence a titleless task is refused with. It is exported so the create view can paint
// the same words the board refuses with, and the two can never describe one refusal two ways.
const TITLE_REQUIRED = 'a task needs a title';
const SHORT_ID_LENGTH = 8;
// S17/D14: a session that has not sent a message yet has no session file, so a
// listing cannot see it. A task in progress is only taken for an orphan once this
// grace since `startedAt` has passed, which is what keeps a send in flight safe.
const ORPHAN_GRACE_MS = 5 * 60 * 1000;

function emptyBoard() {
  return { version: BOARD_VERSION, rev: 0, nextId: 1, tasks: [] };
}

const LABELS = Object.freeze({ backlog: 'backlog', in_progress: 'in progress', done: 'done' });

function labelOf(status) {
  return LABELS[status] || status;
}

function refuse(error, extra?) {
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
    && (task.doneAt === null || typeof task.doneAt === 'number')
    // S16: nullable like the other optional instants, and absent on every task written
    // before reopening existed, so an older journal still reads.
    && (task.reopenedAt === undefined || task.reopenedAt === null || typeof task.reopenedAt === 'number')
    // S10: the related issue is a positive issue NUMBER when the card has one, `null` once it
    // is cleared, and ABSENT on every task written before the field existed, so an older
    // journal still reads.
    && (task.issue === undefined || task.issue === null || isPositiveInteger(task.issue))
    // S3: the task that must CREATE its issue holds the mark as `true`, and a task without the
    // instruction does not carry the field at all — one representation, never `false`, so that
    // "does this task create its issue?" has one answer and an older journal still reads.
    && (task.createIssue === undefined || task.createIssue === true);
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
  if (title.length === 0) return refuse(TITLE_REQUIRED);
  if (title.length > TITLE_MAX) return refuse(`a task title is at most ${TITLE_MAX} characters`);
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  return { ok: true, title, description };
}

// S10/S11: the related issue an input names. `undefined` means the form said nothing about it
// (whatever the card has stays), `null` clears it, and a positive integer is the issue to
// relate. It is NOT part of the title-and-description text the popup round-trips: the text
// keeps exactly the format it had, and the issue travels beside it.
function readIssue(input) {
  const value = input !== null && typeof input === 'object' ? input.issue : undefined;
  if (value === undefined) return { ok: true, issue: undefined };
  if (value === null) return { ok: true, issue: null };
  if (isPositiveInteger(value)) return { ok: true, issue: value };
  return refuse('a related issue is a positive integer');
}

// S5/S7: the create-issue mark an input names, read beside its issue. `undefined` — no argument at
// all — says the form said nothing about it, so the card keeps whatever mark it holds; `true` sets
// it and `false` takes it away, which is the edit view's own unassign. Any other value says nothing
// either, exactly as a creation reads the field: the mark is `true` or absent, never a third truth.
function readMark(input) {
  const value = input !== null && typeof input === 'object' ? input.createIssue : undefined;
  if (value === true) return true;
  if (value === false) return false;
  return undefined;
}

// files-tasks-prompts S7: an assigned issue and the create-issue mark never sit on one card, and
// this is the ONE place the pair is decided — `createTask` and `editTask` both read it here, and
// so does the issue capture's association, so no caller can store both. `issue` is the number the
// card ends up related to (a positive integer, or null for none) and `mark` says it must create
// its own issue; the ISSUE wins when both are named, and a card that carries the mark relates
// none, so the mark survives only where there is no issue to relate.
function issuePair(issue, mark) {
  if (isPositiveInteger(issue)) return { issue, createIssue: undefined };
  return { issue: null, createIssue: mark === true ? true : undefined };
}

function createTask(board, input, now) {
  const fields = readFields(input);
  if (!fields.ok) return fields;
  const issue = readIssue(input);
  if (!issue.ok) return issue;
  // S7: the pair the card is allowed to hold, decided by the one rule.
  const pair = issuePair(issue.issue, input !== null && typeof input === 'object' && input.createIssue === true);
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
    // A creation that related an issue records it; one that named none keeps the exact shape
    // it had before the field existed, so nothing a task did not say is invented.
    ...(pair.issue === null ? {} : { issue: pair.issue }),
    // S3: the mark is stored only when the form said so, so a creation that named nothing keeps
    // the exact shape it has today.
    ...(pair.createIssue === true ? { createIssue: true } : {}),
  };
  return { ok: true, task, board: { ...board, nextId: board.nextId + 1, tasks: [...board.tasks, task] } };
}

// Only a backlog task is edited: once it has been sent, the agent holds the
// text that was sent, so changing it here would show something nobody did.
//
// S10/S11/S12: the related issue travels with the same edit, and this is the ONLY transition
// that changes it — a backlog card that has none may be GIVEN one, one it already holds may be
// REPLACED by another (S12: the edit view's selector pins the held issue first and choosing
// another row replaces it), and it may be CLEARED (`null`). `undefined` speaks about nothing,
// so the card keeps exactly the issue it had.
function editTask(board, id, input) {
  const task = findTask(board, id);
  if (task === null) return refuse('no such task');
  if (task.status !== 'backlog') return refuse('only a task in backlog can be edited');
  const fields = readFields(input);
  if (!fields.ok) return fields;
  const issue = readIssue(input);
  if (!issue.ok) return issue;
  const current = task.issue === undefined ? null : task.issue;
  // `undefined` says the form did not speak about the issue, so whatever the card has stays.
  const wanted = issue.issue === undefined ? current : issue.issue;
  // S7: the card's mark as this edit leaves it — the form's own answer when it gave one (`true`
  // sets it, `false` is the unassign the edit view offers) and the card's when it said nothing —
  // reconciled with the issue it ends up related to by the same rule a creation reads: naming an
  // issue takes the mark away, so the card never holds both.
  const named = readMark(input);
  const pair = issuePair(wanted, named === undefined ? task.createIssue === true : named);
  const { description: _droppedDescription, issue: _droppedIssue, createIssue: _droppedMark, ...rest } = task;
  const next = {
    ...rest,
    title: fields.title,
    ...(fields.description.length > 0 ? { description: fields.description } : {}),
    // Clearing writes the value the model holds for "none", and a field the task never had is
    // not invented by an edit that only renamed it.
    ...(pair.issue === null ? (current === null ? {} : { issue: null }) : { issue: pair.issue }),
    ...(pair.createIssue === true ? { createIssue: true } : {}),
  };
  return { ok: true, board: { ...board, tasks: board.tasks.map((entry) => (entry.id === id ? next : entry)) } };
}

// S6/L1: what the agent is sent is the task's title AND its description. The title is the
// first line and the description follows it after a blank line, so a card that has a
// description never loses its name on the way out; a task with no description sends its
// title alone, exactly as before.
function agentPrompt(task) {
  const description = typeof task.description === 'string' ? task.description.trim() : '';
  return description.length > 0 ? `${task.title}\n\n${description}` : task.title;
}

// D12: who may act on an in-progress task. Two readings, deliberately kept apart:
// the EXACT owner session (only it may return the card to backlog) and the LINEAGE
// (the owner and the sessions a `/warp` fork descended from it), which authorizes
// the forward actions only.
function sessionIdsOf(options) {
  if (options === null || typeof options !== 'object') return [];
  const ids = [];
  if (typeof options.sessionId === 'string' && options.sessionId.length > 0) ids.push(options.sessionId);
  for (const id of Array.isArray(options.sessionIds) ? options.sessionIds : []) {
    if (typeof id === 'string' && id.length > 0 && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// The session that sent the task, and nobody else. `sessionIds` is not consulted, so
// a `/warp` fork can never return an ancestor's card to backlog (S14).
function ownsExactly(task, options) {
  if (task === null || typeof task !== 'object' || typeof task.sessionId !== 'string') return false;
  return options !== null && typeof options === 'object' && options.sessionId === task.sessionId;
}

// The owner and its descendants by `/warp`: the same work, for the forward actions.
function ownsInLineage(task, options) {
  if (task === null || typeof task !== 'object' || typeof task.sessionId !== 'string') return false;
  return sessionIdsOf(options).includes(task.sessionId);
}

// The manual moves (S8, S15, D12). A backlog task is moved by any session, and a move to
// `in_progress` needs the session that will own it. Without `manual`, an in-progress task
// goes BACK to backlog only by its exact owner and FORWARD to done by its owner or its
// `/warp` lineage — the automatic readings, unchanged. WITH `manual: true` those three
// moves are any session's (S15): the person's own keys, confirmed in the view before
// anything is written. A done card has no move at all in either reading, because a fix or
// a detail is a NEW task (S16); its one move is `reopen`, below. A PR is never cleared by
// a move.
function moveTask(board, id, status, options) {
  const task = findTask(board, id);
  if (task === null) return refuse('no such task');
  if (!STATUSES.includes(status)) return refuse('no such column');
  if (task.status === 'done') {
    return refuse('this task is done, and a done task is finished: a fix or a detail is a new task');
  }
  // The card a key was pressed on named a column. When another session moved the
  // task meanwhile, the move is refused instead of undoing what it did.
  const from = options && typeof options.from === 'string' ? options.from : null;
  if (from !== null && task.status !== from) {
    return refuse(`this task is no longer in ${labelOf(from)}, so it was not moved`);
  }
  // A manual move is one of exactly three, and each of them changes the column: a key
  // that would keep it is not a move the person's own keys can ask for.
  const manual = options !== null && typeof options === 'object' && options.manual === true;
  if (manual && task.status === status) {
    return refuse(`this task is already in ${status === 'in_progress' ? 'progress' : labelOf(status)}`);
  }
  if (task.status === 'in_progress' && !manual) {
    // The way BACK is the one action a paused sender must be protected from, so it
    // names the exact owner. Everything past that is the same work and needs only
    // the lineage.
    if (status === 'backlog') {
      if (!ownsExactly(task, options)) return refuse('only the session that owns this task can move it back to backlog');
    } else if (!ownsInLineage(task, options)) {
      return refuse('only the session that owns this task can move it');
    }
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

// S16/L3: the ONE move a done card has, under the human's own word for it. `reopen` puts
// the card back in backlog with its session, its start and its associated PR cleared — a
// reopened card is nobody's and links nothing — and it KEEPS the original date record:
// `createdAt` and `doneAt` are never erased. Its own instant is `reopenedAt`, replaced by
// the newest reopen, so a card reopened twice keeps one reopen date, not a list.
function reopen(board, id, options) {
  const task = findTask(board, id);
  if (task === null) return refuse('no such task');
  if (task.status !== 'done') return refuse('only a done task can be reopened');
  const now = options && typeof options.now === 'number' ? options.now : Date.now();
  return {
    ok: true,
    board: replaceTask(board, id, {
      status: 'backlog', sessionId: null, startedAt: null, prNumber: null, reopenedAt: now,
    }),
  };
}

// S9/D12: a PR number closes the task the session works. An in-progress task takes one
// only from the session that owns it or its `/warp` lineage, and there is no unlink:
// clearing a PR would be a way out of a finished card.
//
// S8: a DONE card that has NO pull request yet may be given one, from ANY session — no
// owner and no lineage, because a card finished by hand is nobody's work in particular —
// and that is the same manual, cross-session flow the move back to backlog is. It only
// replaces `prNumber`, so the close instant the card already carries (S7) and the session
// that did the work both stay. A done card that ALREADY has a PR is refused: relinking
// would rewrite what closed it, which is the one thing done never allows.
function linkPr(board, id, prNumber, now, options) {
  const task = findTask(board, id);
  if (task === null) return refuse('no such task');
  if (task.status === 'done') {
    if (task.prNumber !== null) {
      return refuse('this task is done and already has a pull request, so no other one is linked');
    }
    if (!isPositiveInteger(prNumber)) return refuse('a pull request number is a positive integer');
    return { ok: true, board: replaceTask(board, id, { prNumber }) };
  }
  if (task.status !== 'in_progress') return refuse('only a task in progress can take a pull request');
  if (!ownsInLineage(task, options)) return refuse('only the session that owns this task can close it with a pull request');
  if (!isPositiveInteger(prNumber)) return refuse('a pull request number is a positive integer');
  return { ok: true, board: replaceTask(board, id, { status: 'done', prNumber, doneAt: now }) };
}

// The PR capture: a session (and its lineage) opened PR `prNumber`. Exactly one
// in-progress task owned by those sessions closes; none or several close
// nothing, and the reason says which, so the caller can tell the person.
//
// `options.notAfter` is the instant the command's result ARRIVED (L22). The caller's
// repository lookup is asynchronous, so between the result and this read the owner may have
// returned its card and taken another; only a card that was ALREADY in progress then is a
// candidate, and one whose `startedAt` is greater than that instant is treated exactly as if
// it did not exist. An equal timestamp counts as already in progress: both readings are on the
// board's own millisecond clock. Without `notAfter` there is no such filter.
function completeBySession(board, sessionIds, prNumber, now, options) {
  const lineage = Array.isArray(sessionIds) ? sessionIds.filter((id) => typeof id === 'string' && id.length > 0) : [];
  const ids = new Set(lineage);
  const owned = board.tasks.filter((task) => task.status === 'in_progress' && task.sessionId !== null
    && ids.has(task.sessionId));
  if (owned.length === 0) return refuse('no task in progress for this session', { reason: 'none' });
  const notAfter = options !== null && typeof options === 'object' && typeof options.notAfter === 'number'
    ? options.notAfter
    : null;
  // A card with no numeric start has no start this can prove later than the result, so it is
  // left as a candidate; only a start the board itself wrote can be judged.
  const eligible = notAfter === null
    ? owned
    : owned.filter((task) => typeof task.startedAt !== 'number' || task.startedAt <= notAfter);
  if (eligible.length === 0) {
    return refuse('no task was in progress for this session when this pull request was opened', { reason: 'late' });
  }
  if (eligible.length > 1) return refuse('this session owns several tasks in progress', { reason: 'ambiguous' });
  const linked = linkPr(board, eligible[0].id, prNumber, now, { sessionIds: lineage });
  if (!linked.ok) return linked;
  // The task follows the session that opened the PR: after a `/warp` fork that is
  // the descendant, which is the one the card should name.
  const taker = lineage.length > 0 ? lineage[0] : eligible[0].sessionId;
  const next = replaceTask(linked.board, eligible[0].id, { sessionId: taker });
  return { ok: true, board: next, task: findTask(next, eligible[0].id) };
}

// The PR capture from the ARRIVAL SNAPSHOT (L23): the caller read the board the instant the
// command's result arrived and saw exactly one in-progress card of the lineage, `{ id, startedAt }`.
// That card is a CLAIM, and it closes only while it is still the same claim — in progress, still
// owned by the lineage and with the same `startedAt`. A card returned and sent again inside the
// caller's lookup keeps its id and owner but takes a new start, so it is refused, exactly like one
// that left progress, was deleted or belongs to another session. The start is cleared with the
// completion so the journal record's own `when` states the claim it closed and a stale record is
// a no-op against a re-send.
function completeClaim(board, claim, prNumber, now, options) {
  const id = claim !== null && typeof claim === 'object' ? claim.id : null;
  const startedAt = claim !== null && typeof claim === 'object' ? claim.startedAt : undefined;
  if (!isPositiveInteger(id)) return refuse('no such task', { reason: 'stale' });
  const task = findTask(board, id);
  if (task === null) return refuse('this task is no longer on the board', { reason: 'stale' });
  if (task.status !== 'in_progress') return refuse('this task is no longer in progress', { reason: 'stale' });
  if (!ownsInLineage(task, options)) {
    return refuse('only the session that owns this task can close it with a pull request', { reason: 'stale' });
  }
  if (task.startedAt !== startedAt) return refuse('this task was sent again, so this pull request does not close it', { reason: 'stale' });
  const linked = linkPr(board, id, prNumber, now, options);
  if (!linked.ok) return linked;
  const lineage = sessionIdsOf(options);
  const taker = lineage.length > 0 ? lineage[0] : task.sessionId;
  const next = replaceTask(linked.board, id, { sessionId: taker });
  return { ok: true, board: next, task: findTask(next, id) };
}

// S17/D14: an in-progress task whose session is gone returns to BACKLOG once the
// grace since `startedAt` passed, so it never sits orphaned. A done task only
// drops the session and keeps its PR (S6): done is terminal.
function releaseWindow(options) {
  const now = options && typeof options.now === 'number' ? options.now : Date.now();
  const graceMs = options && typeof options.graceMs === 'number' ? options.graceMs : ORPHAN_GRACE_MS;
  return { now, graceMs };
}

function orphaned(task, isAlive, now, graceMs) {
  if (task.status !== 'in_progress' || task.sessionId === null) return false;
  if (isAlive(task.sessionId)) return false;
  // A task with no start has nothing in flight to protect.
  if (typeof task.startedAt !== 'number') return true;
  return now - task.startedAt >= graceMs;
}

function releasedTask(task, options) {
  const { now, graceMs } = releaseWindow(options);
  const alive = options && typeof options.isAlive === 'function' ? options.isAlive : () => true;
  if (task.status === 'done') {
    if (task.sessionId === null || alive(task.sessionId)) return task;
    return { ...task, sessionId: null };
  }
  if (!orphaned(task, alive, now, graceMs)) return task;
  return { ...task, status: 'backlog', sessionId: null, startedAt: null, doneAt: null };
}

function releaseGoneSessions(board, isAlive, options) {
  const alive = typeof isAlive === 'function' ? isAlive : () => true;
  const settings = { ...(options || {}), isAlive: alive };
  let changed = false;
  const tasks = board.tasks.map((task) => {
    const next = releasedTask(task, settings);
    if (next !== task) changed = true;
    return next;
  });
  return changed ? { ...board, tasks } : board;
}

// `pairs` is a Map of the exact `{ status, sessionId, startedAt }` an owner listing
// started from, keyed by task id, together with `at` — the instant that snapshot was
// read: only those pairs are released, so a listing read earlier never clears an
// owner (or returns to backlog a card) another session assigned after it. A card
// that changed column since is not the one the listing saw, and neither is a card
// that kept its id and its owner but was sent again, because a send always takes a
// new `startedAt`. The grace is measured on the snapshot's own start and instant, so
// a listing that takes longer than the grace never ages a send it read young. A pair
// that does not say when it was read is not judged at all.
function releaseGonePairs(board, isAlive, pairs, options) {
  if (!(pairs instanceof Map)) return board;
  const alive = typeof isAlive === 'function' ? isAlive : () => true;
  const settings = { ...(options || {}), isAlive: alive };
  let changed = false;
  const tasks = board.tasks.map((task) => {
    const seen = pairs.get(task.id);
    if (seen === undefined || seen === null || seen.sessionId !== task.sessionId || seen.status !== task.status) {
      return task;
    }
    // The same send, not just the same owner: a card returned to backlog and sent
    // again keeps its id and its session but carries a different start.
    if (seen.startedAt !== task.startedAt) return task;
    // Read the clock the snapshot read, never a later one: the age of the send is
    // what the listing saw, not how long the listing took.
    if (typeof seen.at !== 'number') return task;
    const next = releasedTask(task, { ...settings, now: seen.at });
    if (next !== task) changed = true;
    return next;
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
  TITLE_REQUIRED,
  ORPHAN_GRACE_MS,
  emptyBoard,
  parseBoard,
  createTask,
  editTask,
  issuePair,
  agentPrompt,
  moveTask,
  reopen,
  sessionIdsOf,
  ownsExactly,
  ownsInLineage,
  linkPr,
  completeBySession,
  completeClaim,
  releaseGoneSessions,
  releaseGonePairs,
  deleteTask,
  columns,
  sessionLabel,
};
