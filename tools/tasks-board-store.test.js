'use strict';
// tasks-board T1 (S1): `lib/tasks-board-store.js` — the shared document on disk.
//
// Contract under test: a missing file is an empty board, an update re-reads
// before it writes (so concurrent sessions never lose a task), a refused
// transition writes nothing, a damaged file is refused and left untouched, a
// stale lock is taken over, and no temporary file survives.

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../lib/tasks-board.js');
const store = require('../lib/tasks-board-store.js');

let dir;
let file;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-board-'));
  file = path.join(dir, 'pi-tasks-board.json');
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const add = (title) => (current) => board.createTask(current, { title }, 1);

describe('readBoard', () => {
  test('a missing file is an empty board', () => {
    assert.deepEqual(store.readBoard(file), { ok: true, board: board.emptyBoard() });
  });

  test('a damaged file is refused, never read as empty', () => {
    fs.writeFileSync(file, '{nope');
    assert.equal(store.readBoard(file).ok, false);
  });
});

describe('updateBoard', () => {
  test('persists the transition and bumps rev', async () => {
    const result = await store.updateBoard(file, add('A'));
    assert.equal(result.ok, true);
    const read = store.readBoard(file);
    assert.equal(read.board.rev, 1);
    assert.deepEqual(read.board.tasks.map((task) => task.title), ['A']);
  });

  test('a refused transition writes nothing', async () => {
    await store.updateBoard(file, add('A'));
    const before = fs.readFileSync(file, 'utf8');
    const result = await store.updateBoard(file, (current) => board.deleteTask(current, 99));
    assert.equal(result.ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  });

  test('a damaged file is refused and left byte for byte as it was', async () => {
    fs.writeFileSync(file, '{nope');
    const result = await store.updateBoard(file, add('A'));
    assert.equal(result.ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), '{nope');
  });

  test('concurrent updates all land with distinct ids', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => store.updateBoard(file, add(`T${index}`))));
    assert.ok(results.every((result) => result.ok));
    const tasks = store.readBoard(file).board.tasks;
    assert.equal(tasks.length, 20);
    assert.equal(new Set(tasks.map((task) => task.id)).size, 20);
    assert.equal(store.readBoard(file).board.rev, 20);
  });

  test('a stale lock is taken over', async () => {
    fs.writeFileSync(`${file}.lock`, '');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(`${file}.lock`, old, old);
    const result = await store.updateBoard(file, add('A'));
    assert.equal(result.ok, true);
  });

  test('a live lock that never clears refuses instead of hanging', async () => {
    fs.writeFileSync(`${file}.lock`, '');
    const result = await store.updateBoard(file, add('A'), { retries: 2, waitMs: 1 });
    assert.equal(result.ok, false);
    assert.match(result.error, /busy/i);
  });

  test('no temporary or lock file survives', async () => {
    await store.updateBoard(file, add('A'));
    assert.deepEqual(fs.readdirSync(dir), ['pi-tasks-board.json']);
  });
});
