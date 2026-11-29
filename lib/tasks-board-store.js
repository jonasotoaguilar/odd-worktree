'use strict';
// tasks-board T7 (S1): the shared journal on disk.
//
// ONE file per git clone, `<git-common-dir>/pi-tasks-board.jsonl`: every worktree
// and every session of the clone sees the same board. The common dir is the same
// place `pi-warp-sessions.json` lives.
//
// The file is an APPEND-ONLY journal: one JSON record per line, one line per
// mutation, and the file is never rewritten. That is what makes several sessions
// safe to edit it at once — the old read-modify-write replaced the whole document,
// so the writer that held the lock last dropped the tasks of everyone who wrote
// while it waited, and reclaiming a lock lost writes that had already been
// acknowledged. `appendFileSync` opens with O_APPEND, so each small record lands in
// one write at the end of the file and there is nothing to lock, reclaim or clean.
//
// The board is not stored: it is FOLDED from the records through the model, so the
// model remains the only place that knows what a task or a transition is. A record
// is just a value to place — a `put` upserts one task by id, a `del` removes one —
// which keeps the fold free of the model's rules and the model free of the journal.

const fs = require('node:fs');
const path = require('node:path');

const { commonDirFor } = require('./worktree-git.js');
const { BOARD_VERSION, emptyBoard, parseBoard } = require('./tasks-board.js');

const BOARD_FILE_NAME = 'pi-tasks-board.jsonl';

// The board's file inside a git common dir, for a caller that already resolved it
// (the async identity read), so no child process is spawned here.
function boardFileIn(commonDir) {
  return path.join(commonDir, BOARD_FILE_NAME);
}

function boardPathFor(repoRoot) {
  return path.join(commonDirFor(repoRoot), BOARD_FILE_NAME);
}

function refuse(error) {
  return { ok: false, error };
}

// The model owns what a task looks like, so a record's value is validated by
// handing the model a one-task document instead of restating its shape here. The
// counter is derived from the task's own id, so that check can only confirm an id
// the model already accepted. A task that does not pass is never appended either:
// one unreadable line would make every later read refuse the whole journal.
function readsAsTask(task) {
  if (task === null || typeof task !== 'object' || Array.isArray(task)) return false;
  if (!Number.isInteger(task.id) || task.id < 1) return false;
  return parseBoard(JSON.stringify({ version: BOARD_VERSION, rev: 0, nextId: task.id + 1, tasks: [task] })).ok;
}

// Fold one line into the running state, or answer why the journal cannot be read.
function foldRecord(state, line, number) {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return refuse(`the tasks board has a record that is not valid JSON on line ${number}`);
  }
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    return refuse(`the tasks board has a record with an unexpected shape on line ${number}`);
  }
  if (record.v !== BOARD_VERSION) return refuse('the tasks board has an unknown record version');
  if (record.op === 'put') {
    if (!readsAsTask(record.task)) return refuse(`the tasks board has a task that cannot be read on line ${number}`);
    state.tasks.set(record.task.id, record.task);
    state.highest = Math.max(state.highest, record.task.id);
    return null;
  }
  if (record.op === 'del') {
    if (!Number.isInteger(record.id) || record.id < 1) {
      return refuse(`the tasks board has a delete without a task id on line ${number}`);
    }
    state.tasks.delete(record.id);
    // A deleted id is still part of the journal, so the counter passes it: minting
    // it again would put two tasks under one key the moment the delete is folded.
    state.highest = Math.max(state.highest, record.id);
    return null;
  }
  return refuse(`the tasks board has an unknown record operation on line ${number}`);
}

// Read whole. Trailing blank lines are a write a crash cut short and are ignored.
// Anything else that does not fold — an unterminated fragment with content, a blank
// line in the middle, a record of another version — REFUSES the whole read: a
// journal nobody can read is never folded into a plausible, silently smaller board,
// which would then be presented as the person's tasks.
function foldJournal(raw) {
  const lines = raw.split('\n');
  // A file that ends with a newline has an empty final part, which is the
  // terminator and not a line. Trailing blank lines are a crash tail too.
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  const state = { tasks: new Map(), highest: 0 };
  for (const [index, line] of lines.entries()) {
    const damaged = foldRecord(state, line, index + 1);
    if (damaged !== null) return damaged;
  }
  return {
    ok: true,
    board: {
      ...emptyBoard(),
      // `rev` is the number of records, never a value inside one: the panel polls
      // it to notice another session's write, and appending is what makes it grow.
      rev: lines.length,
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
    if (err && err.code === 'ENOENT') return { ok: true, raw: '', board: emptyBoard() };
    return refuse('the tasks board cannot be read');
  }
  const folded = foldJournal(raw);
  return folded.ok ? { ok: true, raw, board: folded.board } : folded;
}

function readBoard(file) {
  const journal = readJournal(file);
  return journal.ok ? { ok: true, board: journal.board } : refuse(journal.error);
}

// The records that take `before` to `after`: one `put` for a task that is new or no
// longer reads the same, one `del` for an id that disappeared. Comparing each task
// by its JSON is enough for values the model builds out of plain fields. Answers
// null when the transition produced a task the board could not read back.
function recordsFor(before, after) {
  const previous = new Map(before.tasks.map((task) => [task.id, task]));
  const later = new Map(after.tasks.map((task) => [task.id, task]));
  const records = [];
  for (const task of after.tasks) {
    const was = previous.get(task.id);
    if (was !== undefined && JSON.stringify(was) === JSON.stringify(task)) continue;
    if (!readsAsTask(task)) return null;
    records.push(JSON.stringify({ v: BOARD_VERSION, op: 'put', task }));
  }
  for (const task of before.tasks) {
    if (!later.has(task.id)) records.push(JSON.stringify({ v: BOARD_VERSION, op: 'del', id: task.id }));
  }
  return records;
}

// `mutate(board)` is one pure transition from `lib/tasks-board.js`. A refusal or an
// unchanged board appends nothing; otherwise every change it made is ONE append of
// one record per change, so a session can never overwrite another session's work.
// `options` is accepted and ignored — it used to carry the lock's retries, and no
// caller has to change now that there is no lock. Never throws: every failure is
// `{ ok: false, error }`.
async function updateBoard(file, mutate, _options) {
  try {
    const journal = readJournal(file);
    if (!journal.ok) return journal;
    const result = mutate(journal.board);
    if (!result || result.ok !== true) return result || refuse('the transition answered nothing');
    if (result.board === journal.board) return result;
    const records = recordsFor(journal.board, result.board);
    if (records === null) return refuse('the transition answered a task that cannot be stored');
    if (records.length === 0) return { ...result, board: journal.board };
    const appended = records.map((record) => `${record}\n`).join('');
    try {
      fs.appendFileSync(file, appended, { flag: 'a' });
    } catch (err) {
      return refuse(`the tasks board cannot be written: ${(err && err.code) || 'unknown error'}`);
    }
    // The answer is the state the file holds now: another session may have appended
    // between this read and this append, and the panel notices a change by `rev`, so
    // the count must be the file's, not this session's arithmetic.
    const written = readJournal(file);
    return { ...result, board: written.ok ? written.board : foldJournal(journal.raw + appended).board };
  } catch (err) {
    return refuse(`the tasks board cannot be written: ${(err && err.code) || 'unknown error'}`);
  }
}

module.exports = { BOARD_FILE_NAME, boardFileIn, boardPathFor, readBoard, updateBoard };
