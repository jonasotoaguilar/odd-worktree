'use strict';
// tasks-board T1 (S1): the shared document on disk.
//
// ONE file per git clone, `<git-common-dir>/pi-tasks-board.json`: every worktree
// and every session of the clone sees the same board. The common dir is the
// same place `pi-warp-sessions.json` lives.
//
// A write is read-modify-write under an exclusive lock file (`wx`), because the
// point of the board is that several sessions edit it at once and a plain
// rename would let the last writer drop the others' tasks. The lock is bounded
// (it gives up with `busy`) and a lock older than `LOCK_STALE_MS` is a crashed
// holder's and is taken over. The document itself is replaced by temp file plus
// rename, so a reader never sees half of it. A damaged document is REFUSED and
// never overwritten: reading it as empty would erase the person's tasks.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { commonDirFor } = require('./worktree-git.js');
const { emptyBoard, parseBoard } = require('./tasks-board.js');

const BOARD_FILE_NAME = 'pi-tasks-board.json';
const LOCK_STALE_MS = 10_000;
const LOCK_RETRIES = 40;
const LOCK_WAIT_MS = 25;

// The board's file inside a git common dir, for a caller that already resolved it
// (the async identity read), so no child process is spawned here.
function boardFileIn(commonDir) {
  return path.join(commonDir, BOARD_FILE_NAME);
}

function boardPathFor(repoRoot) {
  return path.join(commonDirFor(repoRoot), BOARD_FILE_NAME);
}

function readBoard(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: true, board: emptyBoard() };
    return { ok: false, error: 'the tasks board cannot be read' };
  }
  return parseBoard(raw);
}

function writeBoardAtomic(file, doc) {
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Renamed (gone) or never created: nothing to clean.
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function acquireLock(lock, retries, waitMs) {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      return true;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') return false;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.unlinkSync(lock);
      } catch {
        // Released between the check and the stat: the next attempt takes it.
      }
    }
    if (attempt < retries) await sleep(waitMs);
  }
  return false;
}

// `mutate(board)` is one pure transition from `lib/tasks-board.js`. A refusal
// or an unchanged board writes nothing; otherwise `rev` goes up by one. Never
// throws: every failure is `{ ok: false, error }`.
async function updateBoard(file, mutate, options) {
  const retries = options && Number.isInteger(options.retries) ? options.retries : LOCK_RETRIES;
  const waitMs = options && Number.isInteger(options.waitMs) ? options.waitMs : LOCK_WAIT_MS;
  const lock = `${file}.lock`;
  try {
    if (!(await acquireLock(lock, retries, waitMs))) return { ok: false, error: 'the tasks board is busy, try again' };
    try {
      const read = readBoard(file);
      if (!read.ok) return read;
      const result = mutate(read.board);
      if (!result || result.ok !== true) return result || { ok: false, error: 'the transition answered nothing' };
      if (result.board === read.board) return result;
      const next = { ...result.board, rev: read.board.rev + 1 };
      writeBoardAtomic(file, next);
      return { ...result, board: next };
    } finally {
      try {
        fs.unlinkSync(lock);
      } catch {
        // Already gone.
      }
    }
  } catch (err) {
    return { ok: false, error: `the tasks board cannot be written: ${(err && err.code) || 'unknown error'}` };
  }
}

module.exports = { BOARD_FILE_NAME, boardFileIn, boardPathFor, readBoard, updateBoard };
