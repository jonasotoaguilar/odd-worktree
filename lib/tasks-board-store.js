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

const { commonDirFor } = require('./worktree-git.js');
const { BOARD_VERSION, emptyBoard, parseBoard } = require('./tasks-board.js');

const BOARD_FILE_NAME = 'pi-tasks-board.jsonl';
const MAX_REPLAYS = 25;

function boardFileIn(commonDir) {
  return path.join(commonDir, BOARD_FILE_NAME);
}

function boardPathFor(repoRoot) {
  return path.join(commonDirFor(repoRoot), BOARD_FILE_NAME);
}

function refuse(error) {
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

function matchesWhen(task, when) {
  if (when === null || typeof when !== 'object' || Array.isArray(when)) return false;
  for (const [key, value] of Object.entries(when)) {
    if (JSON.stringify(task[key]) !== JSON.stringify(value)) return false;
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
  if (record.op === 'create') {
    if (typeof record.token !== 'string' || record.token.length === 0) {
      return `the tasks board has a create without a token on line ${number}`;
    }
    if (!readsAsTask(record.task, state.highest + 1)) {
      return `the tasks board has a task that cannot be read on line ${number}`;
    }
    // The fold owns the id: it is the only place with a total order of the file.
    state.highest += 1;
    const task = { ...record.task, id: state.highest };
    state.tasks.set(task.id, task);
    state.tokens.set(record.token, task.id);
    return null;
  }
  if (record.op === 'update') {
    if (!Number.isInteger(record.id) || record.id < 1) {
      return `the tasks board has an update without a task id on line ${number}`;
    }
    const task = state.tasks.get(record.id);
    // A task another record removed, or one that moved on since: nothing to apply.
    if (task === undefined || !matchesWhen(task, record.when)) return null;
    const set = record.set === null || typeof record.set !== 'object' || Array.isArray(record.set) ? null : record.set;
    if (set === null) return `the tasks board has an update without fields on line ${number}`;
    const next = { ...task, ...set };
    if (!readsAsTask(next, next.id)) return `the tasks board has a task that cannot be read on line ${number}`;
    state.tasks.set(next.id, next);
    return null;
  }
  if (record.op === 'delete') {
    if (!Number.isInteger(record.id) || record.id < 1) {
      return `the tasks board has a delete without a task id on line ${number}`;
    }
    const task = state.tasks.get(record.id);
    if (task === undefined || !matchesWhen(task, record.when)) return null;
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
function foldJournal(raw) {
  if (raw !== '' && !raw.endsWith('\n')) return refuse('the tasks board does not end with a newline');
  const lines = raw.split('\n');
  const recordsOnly = lines.filter((line) => line.trim() !== '');
  const state = { tasks: new Map(), tokens: new Map(), highest: 0 };
  for (const [index, line] of recordsOnly.entries()) {
    const damaged = foldRecord(state, line, index + 1);
    if (damaged !== null) return refuse(damaged);
  }
  return {
    ok: true,
    // `tokens` never leaves the store: it is how a writer proves its own create
    // landed, and which id the fold gave it.
    tokens: state.tokens,
    board: {
      ...emptyBoard(),
      rev: recordsOnly.length,
      nextId: state.highest + 1,
      tasks: [...state.tasks.values()],
    },
  };
}

function readJournal(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: true, raw: '', board: emptyBoard(), tokens: new Map() };
    }
    return refuse('the tasks board cannot be read');
  }
  const folded = foldJournal(raw);
  if (!folded.ok) return folded;
  return { ...folded, raw, tokens: folded.tokens || new Map() };
}

function readBoard(file) {
  const journal = readJournal(file);
  return journal.ok ? { ok: true, board: journal.board } : refuse(journal.error);
}

// The one update to a task as a record: only the fields that changed, each with the
// value the transition was based on. That `when` is the whole point — the fold
// applies the record only while the task still reads the way this session saw it.
function updateRecord(before, after) {
  const set = {};
  const when = {};
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    set[key] = after[key];
    when[key] = before[key];
  }
  if (Object.keys(set).length === 0) return null;
  return { v: BOARD_VERSION, op: 'update', id: after.id, set, when };
}

function planRecords(before, after, token) {
  const previous = new Map(before.tasks.map((task) => [task.id, task]));
  const later = new Map(after.tasks.map((task) => [task.id, task]));
  const records = [];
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
    const record = updateRecord(was, task);
    if (record === null) continue;
    if (!readsAsTask(task, task.id)) return null;
    records.push(record);
  }
  for (const task of before.tasks) {
    if (later.has(task.id)) continue;
    records.push({ v: BOARD_VERSION, op: 'delete', id: task.id, when: task });
  }
  return records;
}

// Did this write produce the state it built? A create is proved by its own token
// (the fold, not this session, decided the id); an update by the fields it set; a
// delete by the id being gone.
function tookEffect(written, planned) {
  for (const record of planned) {
    if (record.op === 'create') {
      const id = written.tokens.get(record.token);
      if (id === undefined) return false;
      const task = written.board.tasks.find((entry) => entry.id === id);
      const wanted = { ...record.task, id };
      if (task === undefined || JSON.stringify(task) !== JSON.stringify(wanted)) return false;
    } else if (record.op === 'update') {
      const task = written.board.tasks.find((entry) => entry.id === record.id);
      if (task === undefined) return false;
      for (const [key, value] of Object.entries(record.set)) {
        if (JSON.stringify(task[key]) !== JSON.stringify(value)) return false;
      }
    } else if (written.board.tasks.some((task) => task.id === record.id)) return false;
  }
  return true;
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
