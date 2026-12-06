'use strict';
// tasks-board T7/T8 (S1): the shared journal on disk.
//
// ONE file per git clone, `<git-common-dir>/pi-tasks-board.jsonl`: every worktree
// and every session of the clone sees the same board. The common dir is the same
// place `pi-warp-sessions.json` lives.
//
// The file is an APPEND-ONLY journal: one JSON record per line, one append per
// change, and the file is never rewritten. That is what makes several sessions safe
// to edit it at once — a read-modify-write replaces the whole document, so the
// writer that lands last drops everyone else's work, and a lock only moves the
// problem into whoever holds it.
//
// What an append can NOT do is decide anything, because the record lands next to
// records this session never saw. So NOTHING is decided by the writer:
//
//   - ids are allocated BY THE FOLD, in file order, so sixteen sessions creating at
//     the same time end up with sixteen different ids and nothing is overwritten;
//   - a record is applied only when its OWN condition still holds (`when`), so a
//     stale "move to in progress" or "drop this deleted session" becomes a no-op
//     instead of undoing what another session already acknowledged.
//
// Records:
//   {"v":1,"op":"create","token":"<per-write>","task":{...without id...}}
//   {"v":1,"op":"update","id":N,"set":{...changed fields...},"when":{...their old values...}}
//   {"v":1,"op":"delete","id":N,"when":{...the whole task as it was...}}
//
// A writer learns what happened by reading the journal back: `tookEffect` checks
// that its own records are the folded state, and a write that lost a precondition is
// replayed against the fresh board (or reported as the refusal the model gives).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { commonDirFor } = require('../worktree/worktree-git.ts');
const { BOARD_VERSION, STATUSES, emptyBoard, parseBoard } = require('./tasks-board.ts');

const BOARD_FILE_NAME = 'pi-tasks-board.jsonl';
const MAX_REPLAYS = 25;

// The board document as the fold builds it. A task is a JSON record whose fields are
// proved by `readsAsTask`, so what a record holds is read here as the validated values
// the fold put in it.
type Board = { version: number; rev: number; nextId: number; tasks: any[] };
// A refused read: the sentence the caller tells the person. `ok` is a literal so a
// caller's `if (!read.ok)` really narrows the union instead of reading past it.
type Refusal = { ok: false; error: string };
type ReadJournal = { ok: true; raw: string; tokens: Map<string, number>; applied: Set<string>; board: Board };
type FoldedJournal = Omit<ReadJournal, 'raw'>;

function boardFileIn(commonDir) {
  return path.join(commonDir, BOARD_FILE_NAME);
}

function boardPathFor(repoRoot) {
  return path.join(commonDirFor(repoRoot), BOARD_FILE_NAME);
}

function refuse(error: string): Refusal {
  return { ok: false, error };
}

// A task value is validated by the model, never by a copy of its shape here. A task
// without an id (what a create record carries) is checked with a placeholder id,
// because the fold assigns the real one.
function readsAsTask(task, fallbackId) {
  if (task === null || typeof task !== 'object' || Array.isArray(task)) return false;
  const id = Number.isInteger(task.id) && task.id > 0 ? task.id : fallbackId;
  if (!Number.isInteger(id) || id < 1) return false;
  return parseBoard(JSON.stringify({ version: BOARD_VERSION, rev: 0, nextId: id + 1, tasks: [{ ...task, id }] })).ok;
}

const TASK_FIELDS = new Set(['title', 'description', 'status', 'sessionId', 'prNumber', 'createdAt', 'startedAt', 'doneAt', 'reopenedAt', 'issue', 'createIssue']);

function isTaskField(key) {
  return TASK_FIELDS.has(key);
}

// A condition names what the record SAW, so it only names task fields. `id` is one of
// those (a delete states the whole task it read, id included), but no record may ever
// SET it. Anything else is damage: an absent field compares equal to null, so a
// `when` naming a field the model does not have used to match every task.
function isConditionField(key) {
  return key === 'id' || isTaskField(key);
}

function hasReadableCondition(when) {
  return Object.keys(when).every(isConditionField);
}

// What the model can hold in each field. A record that states anything else is damage
// and is refused whether or not its condition would have matched.
function isFieldValue(key, value) {
  switch (key) {
    case 'title':
      return typeof value === 'string' && value.length > 0;
    case 'description':
      return typeof value === 'string';
    case 'status':
      return typeof value === 'string' && STATUSES.includes(value);
    case 'sessionId':
      return value === null || (typeof value === 'string' && value.length > 0);
    case 'prNumber':
      return value === null || (Number.isInteger(value) && value > 0);
    case 'issue':
      // S10/S11: a related issue is a positive issue number, and clearing it writes `null`.
      return value === null || (Number.isInteger(value) && value > 0);
    case 'createIssue':
      // S3: a task's mark is held as `true`; a task without it does not carry the field, so a
      // record can set the mark but never write `false` into the model.
      return value === true;
    case 'createdAt':
      return typeof value === 'number' && Number.isFinite(value);
    default:
      // startedAt, doneAt and the reopen stamp (S16) are cleared or replaced when a task
      // changes column again.
      return value === null || (typeof value === 'number' && Number.isFinite(value));
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A record without a condition would apply to whatever the task is now, which is the
// undo this journal exists to prevent: every update and delete states what it saw.
function hasCondition(when) {
  return isPlainObject(when) && Object.keys(when).length > 0;
}

// Absent and null mean the same thing here — "this field has no value" — so a record
// that saw no description still matches a task that has none. Comparing them raw made
// every such condition fail and the record never apply.
function sameValue(actual, expected) {
  const left = actual === undefined ? null : actual;
  const right = expected === undefined ? null : expected;
  return JSON.stringify(left) === JSON.stringify(right);
}

function matchesWhen(task, when) {
  if (when === null || typeof when !== 'object' || Array.isArray(when)) return false;
  for (const [key, value] of Object.entries(when)) {
    if (!sameValue(task[key], value)) return false;
  }
  return true;
}

// Fold one line into the running state. Answers an error string when the journal
// cannot be read; a record whose CONDITION does not hold is not an error, it is a
// no-op: that is what a losing race looks like from here.
function foldRecord(state, line, number) {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return `the tasks board has a record that is not valid JSON on line ${number}`;
  }
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    return `the tasks board has a record with an unexpected shape on line ${number}`;
  }
  if (record.v !== BOARD_VERSION) return 'the tasks board has an unknown record version';
  // Every record is proved by its own token, so a tokenless one can never be shown to
  // have applied — and the shape is checked BEFORE any condition, because a malformed
  // record is damage whether or not it would have applied.
  if (typeof record.token !== 'string' || record.token.length === 0) {
    return `the tasks board has a record without a token on line ${number}`;
  }
  if (record.op === 'create') {
    if (!readsAsTask(record.task, state.highest + 1)) {
      return `the tasks board has a task that cannot be read on line ${number}`;
    }
    // The fold owns the id: it is the only place with a total order of the file.
    state.highest += 1;
    const task = { ...record.task, id: state.highest };
    state.tasks.set(task.id, task);
    state.tokens.set(record.token, task.id);
    state.applied.add(record.token);
    return null;
  }
  if (record.op === 'update') {
    if (!Number.isInteger(record.id) || record.id < 1) {
      return `the tasks board has an update without a task id on line ${number}`;
    }
    if (!hasCondition(record.when)) return `the tasks board has an update without a condition on line ${number}`;
    if (!hasReadableCondition(record.when)) {
      return `the tasks board has an update whose condition names an unknown field on line ${number}`;
    }
    const set = isPlainObject(record.set) ? record.set : null;
    const unset = record.unset === undefined ? [] : record.unset;
    if (set === null || !Array.isArray(unset) || unset.some((key) => typeof key !== 'string')) {
      return `the tasks board has an update without fields on line ${number}`;
    }
    // An id is the fold's, never a field a record may set: accepting one would mint a
    // second task under an id the fold has not handed out.
    if (Object.prototype.hasOwnProperty.call(set, 'id') || unset.includes('id')) {
      return `the tasks board has an update that rewrites an id on line ${number}`;
    }
    // Validated before the condition is even consulted: a malformed field is damage,
    // never a no-op.
    for (const key of [...Object.keys(set), ...unset]) {
      if (!isTaskField(key)) return `the tasks board has an update of an unknown field on line ${number}`;
    }
    for (const [key, value] of Object.entries(set)) {
      if (!isFieldValue(key, value)) {
        return `the tasks board has ${key} with a value the model cannot hold on line ${number}`;
      }
    }
    const task = state.tasks.get(record.id);
    // A task another record removed, or one that moved on since: nothing to apply.
    if (task === undefined || !matchesWhen(task, record.when)) return null;
    const next = { ...task, ...set };
    for (const key of unset) delete next[key];
    if (!readsAsTask(next, next.id)) return `the tasks board has a task that cannot be read on line ${number}`;
    state.tasks.set(next.id, next);
    state.applied.add(record.token);
    return null;
  }
  if (record.op === 'delete') {
    if (!Number.isInteger(record.id) || record.id < 1) {
      return `the tasks board has a delete without a task id on line ${number}`;
    }
    if (!hasCondition(record.when)) return `the tasks board has a delete without a condition on line ${number}`;
    if (!hasReadableCondition(record.when)) {
      return `the tasks board has a delete whose condition names an unknown field on line ${number}`;
    }
    const task = state.tasks.get(record.id);
    if (task === undefined || !matchesWhen(task, record.when)) return null;
    state.applied.add(record.token);
    state.tasks.delete(record.id);
    // A deleted id is still part of the journal, so the counter keeps clearing it.
    state.highest = Math.max(state.highest, record.id);
    return null;
  }
  return `the tasks board has an unknown record operation on line ${number}`;
}

// Read whole. A record only exists once its line is TERMINATED, so a file whose last
// line has no newline is damage: accepting it would let the next append concatenate
// onto it. Blank lines carry nothing and are skipped wherever they sit. Anything else
// that does not fold REFUSES the whole read: a journal nobody can read is never
// folded into a plausible, silently smaller board.
function foldJournal(raw: string): FoldedJournal | Refusal {
  if (raw !== '' && !raw.endsWith('\n')) return refuse('the tasks board does not end with a newline');
  const lines = raw.split('\n');
  const recordsOnly = lines.filter((line) => line.trim() !== '');
  const state = {
    tasks: new Map<number, any>(),
    tokens: new Map<string, number>(),
    applied: new Set<string>(),
    highest: 0,
  };
  for (const [index, line] of recordsOnly.entries()) {
    const damaged = foldRecord(state, line, index + 1);
    if (damaged !== null) return refuse(damaged);
  }
  return {
    ok: true,
    // `tokens` never leaves the store: it is how a writer proves its own create
    // landed, and which id the fold gave it.
    tokens: state.tokens,
    applied: state.applied,
    board: {
      ...emptyBoard(),
      rev: recordsOnly.length,
      nextId: state.highest + 1,
      tasks: [...state.tasks.values()],
    },
  };
}

function readJournal(file: string): ReadJournal | Refusal {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: true, raw: '', board: emptyBoard(), tokens: new Map(), applied: new Set() };
    }
    return refuse('the tasks board cannot be read');
  }
  const folded = foldJournal(raw);
  // `ok !== true`, not `!ok`: the migration check runs without `strictNullChecks`, where
  // truthiness alone does not narrow a boolean discriminant.
  if (folded.ok !== true) return folded;
  return { ...folded, raw, tokens: folded.tokens || new Map(), applied: folded.applied || new Set() };
}

function readBoard(file: string): { ok: true; board: Board } | Refusal {
  const journal = readJournal(file);
  return journal.ok === true ? { ok: true, board: journal.board } : refuse(journal.error);
}

// The one update to a task as a record: only the fields that changed, each with the
// value the transition was based on. That `when` is the whole point — the fold
// applies the record only while the task still reads the way this session saw it.
function updateRecord(before, after, token) {
  const set = {};
  const unset = [];
  const when = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'id') continue;
    const was = before[key];
    const now = after[key];
    if (JSON.stringify(was) === JSON.stringify(now)) continue;
    if (now === undefined) unset.push(key);
    else set[key] = now;
    // A field that was ABSENT has no value to compare, so it is stated as absent.
    when[key] = was === undefined ? null : was;
  }
  // Ownership, column and CLAIM are what a transition decided on, so they hold the
  // record even when this transition did not change them: a record applied after another
  // session claimed, re-sent or completed the task must NOT apply. `startedAt` is the
  // claim's identity: a card returned and sent again is a different claim.
  for (const key of ['status', 'sessionId', 'prNumber', 'startedAt']) {
    if (!(key in when) && before[key] !== undefined && key !== 'id') when[key] = before[key];
  }
  if (Object.keys(set).length === 0 && unset.length === 0) return null;
  return {
    v: BOARD_VERSION, op: 'update', token, id: after.id, set, when, ...(unset.length > 0 ? { unset } : {}),
  };
}

function planRecords(before, after, token) {
  const previous = new Map(before.tasks.map((task) => [task.id, task]));
  const later = new Map(after.tasks.map((task) => [task.id, task]));
  const records = [];
  // A condition the fold cannot read would be appended and then refuse every later
  // read, so such a write is refused BEFORE anything is appended.
  const readable = (when) => when !== null && typeof when === 'object' && hasReadableCondition(when);
  let created = 0;
  for (const task of after.tasks) {
    const was = previous.get(task.id);
    if (was === undefined) {
      const { id: _assignedByTheFold, ...rest } = task;
      if (!readsAsTask(rest, 1)) return null;
      created += 1;
      records.push({ v: BOARD_VERSION, op: 'create', token: `${token}:${created}`, task: rest });
      continue;
    }
    if (JSON.stringify(was) === JSON.stringify(task)) continue;
    const record = updateRecord(was, task, `${token}:${++created}`);
    if (record === null) continue;
    if (!readable(record.when) || !readsAsTask(task, task.id)) return null;
    records.push(record);
  }
  for (const task of before.tasks) {
    if (later.has(task.id)) continue;
    // The condition names the model's own fields: a task read from a hand-written or
    // older record may carry others, and those must not make it undeletable.
    const when = Object.fromEntries(Object.entries(task).filter(([key]) => isTaskField(key)));
    if (!readable(when)) return null;
    records.push({ v: BOARD_VERSION, op: 'delete', token: `${token}:${++created}`, id: task.id, when });
  }
  return records;
}

// Did this write take effect? A create is proved by its own token: the fold, not this
// session, decided the id.
function tookEffect(written, planned) {
  // Did each record APPLY? A record that applied did what it said, even when a later
  // record changed the same field again or removed the task; asking instead whether
  // its value is still current made a create replay and resurrect an acknowledged
  // delete. A record that did NOT apply lost its condition, which is what a replay is
  // for.
  return planned.every((record) => written.applied.has(record.token));
}

// `mutate(board)` is one pure transition from `lib/tasks-board.js`. The append is not
// the answer: the journal is read back, and an update whose own records are not the
// folded state is REPLAYED against the fresh board — which is how a session that lost
// a precondition learns it, and why sixteen simultaneous creates end up as sixteen
// tasks. `options` carries nothing and is kept so no caller has to change.
async function updateBoard(file, mutate, _options) {
  try {
    for (let attempt = 0; attempt < MAX_REPLAYS; attempt += 1) {
      const journal = readJournal(file);
      if (!journal.ok) return journal;
      const result = mutate(journal.board);
      if (!result || result.ok !== true) return result || refuse('the transition answered nothing');
      if (result.board === journal.board) return result;
      const token = `${process.pid}:${crypto.randomBytes(6).toString('hex')}`;
      const planned = planRecords(journal.board, result.board, token);
      if (planned === null) return refuse('the transition answered a task that cannot be stored');
      if (planned.length === 0) return { ...result, board: journal.board };
      const appended = planned.map((record) => `${JSON.stringify(record)}\n`).join('');
      try {
        fs.appendFileSync(file, appended, { flag: 'a' });
      } catch (err) {
        return refuse(`the tasks board cannot be written: ${(err && err.code) || 'unknown error'}`);
      }
      const written = readJournal(file);
      if (!written.ok) return written;
      if (!tookEffect(written, planned)) continue;
      // `result.task` follows the fold too, so a caller reading the created task sees
      // the id the fold gave it.
      const ownToken = planned.find((record) => record.op === 'create');
      const answer = { ...result, board: written.board };
      if (ownToken !== undefined && result.task && typeof result.task === 'object') {
        const id = written.tokens.get(ownToken.token);
        const folded = written.board.tasks.find((task) => task.id === id);
        if (folded !== undefined) answer.task = folded;
      }
      return answer;
    }
    return refuse('the tasks board kept changing while this update ran; try again');
  } catch (err) {
    return refuse(`the tasks board cannot be written: ${(err && err.code) || 'unknown error'}`);
  }
}

module.exports = { BOARD_FILE_NAME, boardFileIn, boardPathFor, readBoard, updateBoard };
