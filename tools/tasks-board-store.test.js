'use strict';
// tasks-board T7 (S1): `lib/tasks-board-store.js` — the shared journal on disk.
//
// Contract under test: one file per clone, one JSON line per record, every
// mutation appended and never rewritten, so two sessions can only add to each
// other's work. Reading folds the lines through the model into a board; a
// missing file is an empty board, a crash tail is ignored, and a damaged record
// refuses the whole read instead of folding into a plausible board.

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../lib/tasks-board.js');
const store = require('../lib/tasks-board-store.js');

const T0 = 1_700_000_000_000;

let dir;
let file;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-board-'));
  file = path.join(dir, store.BOARD_FILE_NAME);
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const add = (title) => (current) => board.createTask(current, { title }, T0);
const raw = () => fs.readFileSync(file, 'utf8');
const records = () => raw().split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
const taskOf = (id) => store.readBoard(file).board.tasks.find((task) => task.id === id);

// A record written by hand: the fold is what a journal read from disk means, so
// a deleted-then-restored task is built out of records, not out of the model.
const recordOf = (value) => `${JSON.stringify(value)}\n`;
const put = (task) => recordOf({ v: 1, op: 'put', task });
const del = (id) => recordOf({ v: 1, op: 'del', id });
const task = (id, title) => ({
  id, title, status: 'backlog', sessionId: null, prNumber: null, createdAt: id, startedAt: null, doneAt: null,
});

describe('the board file', () => {
  test('is the clone\'s journal, named through boardFileIn', () => {
    assert.equal(store.BOARD_FILE_NAME, 'pi-tasks-board.jsonl');
    assert.equal(store.boardFileIn(path.join('/repo', '.git')), path.join('/repo', '.git', 'pi-tasks-board.jsonl'));
  });
});

describe('readBoard', () => {
  test('a missing file is an empty board', () => {
    assert.deepEqual(store.readBoard(file), { ok: true, board: board.emptyBoard() });
  });

  test('a final record with no newline refuses the read instead of being appended onto', () => {
    // A journal that cannot be read whole is never folded into a smaller board the
    // person would take for their tasks: only a BLANK tail is a crash artifact.
    const raw = `${put(task(1, 'A'))}${put(task(2, 'B')).trimEnd()}`;
    fs.writeFileSync(file, raw);
    assert.equal(store.readBoard(file).ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), raw, 'and the file is left byte identical');
  });

  test('an empty or whitespace-only last line is ignored', () => {
    for (const tail of ['\n', '   \n', '\t\r\n']) {
      fs.writeFileSync(file, put(task(1, 'A')) + tail);
      const read = store.readBoard(file);
      assert.equal(read.ok, true, JSON.stringify(tail));
      assert.equal(read.board.tasks.length, 1, JSON.stringify(tail));
    }
  });

  test('a damaged middle line refuses the whole read, never a plausible board', () => {
    fs.writeFileSync(file, put(task(1, 'A')) + '{nope\n' + put(task(2, 'B')));
    const read = store.readBoard(file);
    assert.equal(read.ok, false);
    assert.match(read.error, /JSON|journal/i);
  });

  test('a blank line anywhere carries nothing and is skipped, so a blank tail cannot poison the next append', async () => {
    // A crash can leave a blank tail; accepting it and then appending is what turned
    // it into a blank line in the MIDDLE, which used to refuse the whole journal.
    fs.writeFileSync(file, `${put(task(1, 'A'))}\n`);
    assert.equal((await store.updateBoard(file, (current) => board.createTask(current, { title: 'B' }, 2))).ok, true);
    const read = store.readBoard(file);
    assert.equal(read.ok, true);
    assert.deepEqual(read.board.tasks.map((entry) => entry.title), ['A', 'B']);

    fs.writeFileSync(file, `${put(task(1, 'A'))}\n\n${put(task(2, 'B'))}\n`);
    assert.deepEqual(store.readBoard(file).board.tasks.map((entry) => entry.title), ['A', 'B']);
  });

  test('an unknown version, op or shape refuses the whole read', () => {
    const damaged = [
      recordOf({ v: 2, op: 'put', task: task(1, 'A') }),
      recordOf({ op: 'put', task: task(1, 'A') }),
      recordOf({ v: 1, op: 'move', task: task(1, 'A') }),
      recordOf([]),
      recordOf({ v: 1, op: 'put' }),
      recordOf({ v: 1, op: 'put', task: { ...task(1, 'A'), status: 'archived' } }),
      recordOf({ v: 1, op: 'put', task: { ...task(1, 'A'), id: 0 } }),
      recordOf({ v: 1, op: 'put', task: { ...task(1, 'A'), title: '' } }),
      recordOf({ v: 1, op: 'del' }),
      recordOf({ v: 1, op: 'del', id: '1' }),
      recordOf({ v: 1, op: 'del', id: 0 }),
    ];
    for (const record of damaged) {
      fs.writeFileSync(file, put(task(7, 'Good')) + record);
      assert.equal(store.readBoard(file).ok, false, record.trim());
    }
  });

  test('the fold answers the record count and an id counter that clears the journal', () => {
    fs.writeFileSync(file, put(task(4, 'A')) + put(task(2, 'B')) + put(task(4, 'A again')));
    const read = store.readBoard(file);
    assert.equal(read.ok, true);
    assert.equal(read.board.rev, 3);
    assert.equal(read.board.nextId, 5);
    assert.deepEqual(read.board.tasks.map((entry) => entry.title), ['A again', 'B']);
  });
});

describe('updateBoard', () => {
  test('appends one put record and the folded board shows it', async () => {
    const result = await store.updateBoard(file, add('A'));
    assert.equal(result.ok, true);
    assert.deepEqual(result.board.tasks.map((entry) => entry.title), ['A']);
    assert.equal(raw().endsWith('\n'), true, 'a record ends its own line');
    const written = records();
    assert.equal(written.length, 1);
    assert.equal(written[0].v, 1);
    assert.equal(written[0].op, 'put');
    assert.deepEqual(written[0].task, { ...task(1, 'A'), createdAt: T0 });
    assert.deepEqual(store.readBoard(file).board, result.board);
  });

  test('a refused transition appends nothing', async () => {
    await store.updateBoard(file, add('A'));
    const before = raw();
    const result = await store.updateBoard(file, (current) => board.deleteTask(current, 99));
    assert.equal(result.ok, false);
    assert.equal(raw(), before);
  });

  test('a mutate that answers the same board appends nothing', async () => {
    await store.updateBoard(file, add('A'));
    const before = raw();
    const result = await store.updateBoard(file, (current) => ({ ok: true, board: current }));
    assert.equal(result.ok, true);
    assert.equal(raw(), before);
    assert.equal(result.board.rev, 1);
  });

  test('only the task that changed is appended', async () => {
    await store.updateBoard(file, add('A'));
    await store.updateBoard(file, add('B'));
    const before = records().length;
    const result = await store.updateBoard(file, (current) => board.editTask(current, 1, { title: 'A2' }));
    assert.equal(result.ok, true);
    const appended = records();
    assert.equal(appended.length, before + 1, 'one record, not one per task');
    assert.equal(appended.at(-1).task.id, 1);
    assert.equal(taskOf(1).title, 'A2');
  });

  test('a damaged journal refuses the update and leaves the file byte identical', async () => {
    const damaged = put(task(1, 'A')) + '{nope\n' + put(task(2, 'B'));
    fs.writeFileSync(file, damaged);
    const result = await store.updateBoard(file, add('C'));
    assert.equal(result.ok, false);
    assert.equal(raw(), damaged);
  });

  test('twenty concurrent updates all land, with distinct ids and no busy', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => store.updateBoard(file, add(`T${index}`))));
    assert.deepEqual(results.map((result) => result.ok), Array(20).fill(true));
    for (const [index, result] of results.entries()) {
      assert.ok(result.board.tasks.some((entry) => entry.title === `T${index}`), `writer ${index} sees its own task`);
    }
    const read = store.readBoard(file);
    assert.equal(read.board.tasks.length, 20);
    assert.equal(new Set(read.board.tasks.map((entry) => entry.id)).size, 20);
    assert.equal(read.board.rev, 20);
  });

  test('living with a deleted task: a del record removes it, a later put re-adds it', async () => {
    await store.updateBoard(file, add('A'));
    const removed = await store.updateBoard(file, (current) => board.deleteTask(current, 1));
    assert.equal(removed.ok, true);
    assert.deepEqual(removed.board.tasks, []);
    assert.equal(raw().endsWith(del(1)), true, 'the delete is one del record');
    assert.equal(taskOf(1), undefined);
    fs.appendFileSync(file, put(task(1, 'Back')));
    assert.equal(taskOf(1).title, 'Back');
    assert.equal(store.readBoard(file).board.rev, 3);
  });

  test('a mutate that would append an unreadable task is refused, so the journal cannot be poisoned', async () => {
    await store.updateBoard(file, add('A'));
    const before = raw();
    const result = await store.updateBoard(file, (current) => ({
      ok: true,
      board: { ...current, tasks: [...current.tasks, { ...task(2, 'No status'), status: 'archived' }] },
    }));
    assert.equal(result.ok, false);
    assert.match(result.error, /cannot be stored/);
    assert.equal(raw(), before);
    assert.equal(store.readBoard(file).ok, true, 'the journal still reads');
  });

  test('a write failure is an error, never a throw', async (t) => {    t.mock.method(fs, 'appendFileSync', () => {
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    });
    const result = await store.updateBoard(file, add('A'));
    t.mock.restoreAll();
    assert.equal(result.ok, false);
    assert.match(result.error, /cannot be written/);
    assert.equal(fs.existsSync(file), false, 'and nothing was left behind');
  });

  test('no lock file and no temporary file is ever created', async () => {
    await store.updateBoard(file, add('A'));
    await store.updateBoard(file, add('B'));
    await store.updateBoard(file, (current) => board.deleteTask(current, 1));
    assert.deepEqual(fs.readdirSync(dir), [store.BOARD_FILE_NAME]);
  });
});
