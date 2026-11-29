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

function readRaw(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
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

// Take the lock for THIS holder. The file carries the holder's own token, so a
// holder can only ever remove its own lock: the old takeover unlinked a lock that
// had already been replaced, and two "holders" then wrote over each other.
// A stale lock is taken over by RENAMING it — one rename wins the race, the
// losers retry — and the renamed file is then removed; the live path is never
// unlinked by someone who does not hold it.
// The holder's pid, from the token it wrote. A lock whose pid is still ALIVE is
// never taken over, however old it looks: a paused process is alive, and taking
// its lock away is what let a resumed writer erase an acknowledged update.
function lockOwnerPid(lock) {
  let token;
  try {
    token = fs.readFileSync(lock, 'utf8');
  } catch (err) {
    // A lock that vanished is not stale, it is gone. A lock this process cannot
    // read (EACCES and the like) still has an owner to guess from age alone.
    return err && err.code === 'ENOENT' ? undefined : 'unknown';
  }
  const pid = Number(String(token).split(':')[0]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists and belongs to someone else, so it is alive.
    return err && err.code === 'EPERM';
  }
}

function takeOverStale(lock) {
  let age;
  try {
    age = Date.now() - fs.statSync(lock).mtimeMs;
  } catch {
    return false;
  }
  const pid = lockOwnerPid(lock);
  if (pid === undefined) return false;
  // Without a readable owner token there is only age to go on; a known owner is
  // judged by whether its process is still alive.
  if (pid === null || pid === 'unknown') {
    if (age <= LOCK_STALE_MS) return false;
  } else if (pidAlive(pid)) {
    return false;
  }
  const aside = `${lock}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.renameSync(lock, aside);
  } catch {
    return false;
  }
  try {
    fs.unlinkSync(aside);
  } catch {
    // Best effort: a leftover aside file is inert.
  }
  return true;
}

async function acquireLock(lock, retries, waitMs, token) {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let fd;
    try {
      fd = fs.openSync(lock, 'wx');
    } catch (err) {
      if (!err || err.code !== 'EEXIST') return false;
      takeOverStale(lock);
      if (attempt < retries) await sleep(waitMs);
      continue;
    }
    // The lock exists the moment it is created, so a failure to write the token
    // must give it back: leaving an empty lock blocked every writer until it went
    // stale.
    try {
      fs.writeSync(fd, token);
      fs.closeSync(fd);
      return true;
    } catch {
      try {
        fs.closeSync(fd);
      } catch {
        // Already closed.
      }
      try {
        fs.unlinkSync(lock);
      } catch {
        // Already gone.
      }
      return false;
    }
  }
  return false;
}

function readLockToken(lock) {
  try {
    return fs.readFileSync(lock, 'utf8');
  } catch {
    return null;
  }
}

function releaseLock(lock, token) {
  if (readLockToken(lock) !== token) return;
  try {
    fs.unlinkSync(lock);
  } catch {
    // Already gone.
  }
}

// `mutate(board)` is one pure transition from `lib/tasks-board.js`. A refusal
// or an unchanged board writes nothing; otherwise `rev` goes up by one. Never
// throws: every failure is `{ ok: false, error }`.
async function updateBoard(file, mutate, options) {
  const retries = options && Number.isInteger(options.retries) ? options.retries : LOCK_RETRIES;
  const waitMs = options && Number.isInteger(options.waitMs) ? options.waitMs : LOCK_WAIT_MS;
  const lock = `${file}.lock`;
  const token = `${process.pid}:${crypto.randomBytes(8).toString('hex')}`;
  try {
    if (!(await acquireLock(lock, retries, waitMs, token))) return { ok: false, error: 'the tasks board is busy, try again' };
    try {
      const before = readRaw(file);
      const read = readBoard(file);
      if (!read.ok) return read;
      const result = mutate(read.board);
      if (!result || result.ok !== true) return result || { ok: false, error: 'the transition answered nothing' };
      if (result.board === read.board) return result;
      // The lock is ours, but the file may still have changed underneath it (a
      // holder whose lock was taken over, or a write by something else). The
      // document is written only when it is still the one the transition read.
      if (readRaw(file) !== before) {
        return { ok: false, error: 'the tasks board changed while this update ran; try again' };
      }
      // Last look before the commit: if the lock was taken over while this update
      // ran, the successor owns the file now and this write must not land.
      if (readLockToken(lock) !== token) {
        return { ok: false, error: 'the tasks board lock was lost while this update ran; try again' };
      }
      const next = { ...result.board, rev: read.board.rev + 1 };
      writeBoardAtomic(file, next);
      return { ...result, board: next };
    } finally {
      releaseLock(lock, token);
    }
  } catch (err) {
    return { ok: false, error: `the tasks board cannot be written: ${(err && err.code) || 'unknown error'}` };
  }
}

module.exports = { BOARD_FILE_NAME, boardFileIn, boardPathFor, readBoard, updateBoard };
