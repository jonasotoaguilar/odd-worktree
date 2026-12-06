'use strict';
// tasks-board T7/T8 (S1): `lib/tasks/tasks-board-store.ts` — the shared journal on disk.
//
// Contract under test: one file per clone, one JSON record per line, every change
// appended and never rewritten. The fold — not the writer — allocates ids and decides
// whether a record applies, so two sessions can only add to each other's work and a
// stale record is a no-op instead of an undo. A journal that does not fold refuses,
// and is left byte-identical.

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../../lib/tasks/tasks-board.ts');
const store = require('../../lib/tasks/tasks-board-store.ts');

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
const lines = () => raw().split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
const read = () => store.readBoard(file);
const taskOf = (id) => read().board.tasks.find((task) => task.id === id);

const line = (value) => `${JSON.stringify(value)}\n`;
const create = (title, extra = {}) => line({
  v: 1,
  op: 'create',
  token: `t-${title}`,
  task: { title, status: 'backlog', sessionId: null, prNumber: null, createdAt: 1, startedAt: null, doneAt: null, ...extra },
});
// Every record carries its own token: it is how a writer proves it applied, so a
// record without one is damage.
let nextToken = 0;
const token = () => `t-${(nextToken += 1)}`;
const update = (id, set, when) => line({ v: 1, op: 'update', token: token(), id, set, when });
const remove = (id, when) => line({ v: 1, op: 'delete', token: token(), id, when: when || { id } });

describe('the board file', () => {
  test('is the clone\'s journal, named through boardFileIn', () => {
    assert.equal(store.BOARD_FILE_NAME, 'pi-tasks-board.jsonl');
    assert.equal(store.boardFileIn(path.join('/repo', '.git')), path.join('/repo', '.git', 'pi-tasks-board.jsonl'));
  });
});

describe('readBoard: folding what is on disk', () => {
  test('a missing file is an empty board', () => {
    assert.deepEqual(read(), { ok: true, board: board.emptyBoard() });
  });

  test('the fold allocates the ids, in file order', () => {
    fs.writeFileSync(file, create('A') + create('B'));
    const folded = read();
    assert.equal(folded.ok, true);
    assert.deepEqual(folded.board.tasks.map((entry) => [entry.id, entry.title]), [[1, 'A'], [2, 'B']]);
    assert.equal(folded.board.nextId, 3);
    assert.equal(folded.board.rev, 2);
  });

  test('an update applies only while its own condition still holds', () => {
    fs.writeFileSync(file, create('A'));
    // The condition names what the writer saw: a value that moved on is a no-op.
    fs.writeFileSync(file, create('A') + update(1, { status: 'in_progress' }, { status: 'done' }));
    assert.equal(taskOf(1).status, 'backlog');
    fs.writeFileSync(file, create('A') + update(1, { status: 'in_progress' }, { status: 'backlog' }));
    assert.equal(taskOf(1).status, 'in_progress');
  });

  test('a delete applies only while the task still reads as the writer saw it', () => {
    fs.writeFileSync(file, create('A') + remove(1, { title: 'someone else' }));
    assert.equal(read().board.tasks.length, 1, 'a stale delete is a no-op');
    fs.writeFileSync(file, create('A') + remove(1, { title: 'A' }));
    assert.equal(read().board.tasks.length, 0);
    assert.equal(read().board.nextId, 2, 'and the id is never minted again');
  });

  test('a delete followed by a create gets a fresh id, never the deleted one', () => {
    fs.writeFileSync(file, create('A') + remove(1, { title: 'A' }) + create('B'));
    assert.deepEqual(read().board.tasks.map((entry) => [entry.id, entry.title]), [[2, 'B']]);
  });

  test('a condition that names a field a task does not have refuses the read', () => {
    // An absent field compares equal to null, so `{ nonesuch: null }` used to match
    // every task. A condition names task fields, and nothing else.
    for (const bad of [
      update(1, { title: 'B' }, { nonesuch: null }),
      remove(1, { nonesuch: null }),
    ]) {
      const rawText = create('A') + bad;
      fs.writeFileSync(file, rawText);
      assert.equal(read().ok, false, JSON.stringify(bad));
      assert.equal(raw(), rawText, 'and the file is left byte identical');
    }
  });

  test('a delete condition may still name the task id it saw', () => {
    // A delete states the whole task it read, id included: it is a task field, even
    // though no record may ever SET one.
    fs.writeFileSync(file, create('A') + remove(1, { id: 1, title: 'A' }));
    assert.deepEqual(read().board.tasks, []);
  });

  test('blank lines carry nothing and are skipped wherever they sit', () => {
    fs.writeFileSync(file, `${create('A')}\n\n${create('B')}\n   \n`);
    assert.deepEqual(read().board.tasks.map((entry) => entry.title), ['A', 'B']);
    assert.equal(read().board.rev, 2);
  });

  test('a last line with no newline refuses instead of being appended onto', () => {
    const rawText = `${create('A')}${create('B').trimEnd()}`;
    fs.writeFileSync(file, rawText);
    assert.equal(read().ok, false);
    assert.equal(raw(), rawText, 'and the file is left byte identical');
  });

  test('damage anywhere refuses the whole read, never a smaller board', () => {
    for (const bad of [
      '{"v":1,"op":"cr',                     // an incomplete record
      '{"nope":1}',                          // not a record at all
      line({ v: 2, op: 'create', token: 't', task: { title: 'x' } }),
      line({ v: 1, op: 'move', task: { title: 'x' } }),
      create('A', { status: 'archived' }),   // a task the model refuses
      update(1, { title: '' }, { title: 'Good' }),   // a set the model refuses
    ]) {
      const rawText = create('Good') + bad;
      fs.writeFileSync(file, rawText);
      assert.equal(read().ok, false, JSON.stringify(bad));
      assert.equal(raw(), rawText, 'the bytes are untouched');
    }
  });
});

describe('updateBoard: appending a change', () => {
  test('a create is appended, and the answer carries the id the fold gave it', async () => {
    const result = await store.updateBoard(file, add('A'));
    assert.equal(result.ok, true);
    assert.equal(result.task.id, 1, 'the caller learns the id');
    assert.equal(result.board.tasks[0].id, 1);
    assert.equal(lines()[0].op, 'create');
    assert.equal(lines()[0].task.id, undefined, 'the record never carries an id');
  });

  test('a refused transition appends nothing', async () => {
    await store.updateBoard(file, add('A'));
    const before = raw();
    assert.equal((await store.updateBoard(file, (current) => board.deleteTask(current, 99))).ok, false);
    assert.equal(raw(), before);
  });

  test('a mutate that answers the same board appends nothing', async () => {
    await store.updateBoard(file, add('A'));
    const before = raw();
    await store.updateBoard(file, (current) => ({ ok: true, board: current }));
    assert.equal(raw(), before);
  });

  test('only the changed task is appended, as an update with its old values', async () => {
    await store.updateBoard(file, add('A'));
    await store.updateBoard(file, add('B'));
    await store.updateBoard(file, (current) => board.editTask(current, 2, { title: 'B2', description: '' }));
    const last = lines().at(-1);
    assert.equal(last.op, 'update');
    assert.equal(last.id, 2);
    assert.deepEqual(last.set, { title: 'B2' });
    // The condition states the changed field AND what the transition decided on, so a
    // record cannot apply after another session claimed or completed the task.
    assert.deepEqual(last.when, { title: 'B', status: 'backlog', sessionId: null, prNumber: null, startedAt: null });
  });

  test('twenty concurrent updates all land, with distinct ids and no busy', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => store.updateBoard(
      file,
      (current) => board.createTask(current, { title: `T${index}` }, T0 + index),
    )));
    assert.ok(results.every((result) => result.ok), 'every create is acknowledged');
    const saved = read().board.tasks;
    assert.equal(saved.length, 20);
    assert.equal(new Set(saved.map((entry) => entry.id)).size, 20);
  });

  test('a damaged journal refuses the update and leaves the file byte identical', async () => {
    const rawText = `${create('A')}{"v":1,"op":"cr`;
    fs.writeFileSync(file, rawText);
    assert.equal((await store.updateBoard(file, add('B'))).ok, false);
    assert.equal(raw(), rawText);
  });

  test('a transition that would store an unreadable task is refused', async () => {
    await store.updateBoard(file, add('A'));
    const before = raw();
    const result = await store.updateBoard(file, (current) => ({
      ok: true,
      board: { ...current, tasks: [...current.tasks, { id: 2, title: '', status: 'backlog', sessionId: null, prNumber: null, createdAt: 1, startedAt: null, doneAt: null }] },
    }));
    assert.equal(result.ok, false);
    assert.equal(raw(), before, 'so the journal cannot be poisoned');
  });

  test('a change naming an unknown field is refused before anything is appended', async () => {
    fs.writeFileSync(file, create('A', { nonesuch: 1 }));
    const before = raw();
    const changed = await store.updateBoard(file, (current) => ({
      ok: true,
      board: { ...current, tasks: current.tasks.map((task) => (task.id === 1 ? { ...task, nonesuch: 2 } : task)) },
    }));
    assert.equal(changed.ok, false);
    assert.equal(raw(), before, 'an unreadable condition would poison the journal, so it is never written');
    assert.equal(read().board.tasks.length, 1, 'and the task is still there');
    // Deleting stays possible: its condition names the model's fields only.
    const deleted = await store.updateBoard(file, (current) => board.deleteTask(current, 1));
    assert.equal(deleted.ok, true);
    assert.equal(read().board.tasks.length, 0);
  });

  test('a write failure is an error, never a throw', async () => {
    const result = await store.updateBoard(path.join(dir, 'no-such-dir', 'board.jsonl'), add('A'));
    assert.equal(result.ok, false);
    assert.match(result.error, /cannot be written|busy/);
  });

  test('no lock file and no temporary file is ever created', async () => {
    await store.updateBoard(file, add('A'));
    assert.deepEqual(fs.readdirSync(dir), [store.BOARD_FILE_NAME]);
  });
});

describe('delete works for every readable task, whatever extra fields it carries', () => {
  test('a hand-written task with an unknown field can still be deleted', async () => {
    fs.writeFileSync(file, create('A', { legacyNote: 'from an older tool' }));
    assert.equal(read().ok, true, 'it is readable and shown');
    const result = await store.updateBoard(file, (current) => board.deleteTask(current, 1));
    assert.equal(result.ok, true, result.error);
    assert.equal(read().board.tasks.length, 0);
    // The condition the record carries names the model's fields only.
    const last = lines().at(-1);
    assert.equal(last.op, 'delete');
    assert.equal('legacyNote' in last.when, false);
  });
});

// S16: `reopenedAt` is a field the model holds, so a record may SET it and a condition may
// name it; a reopen is then an ordinary update whose `when` states the done card it read.
describe('reopenedAt in the journal (S16)', () => {
  const doneTask = { status: 'done', sessionId: 'sess-owner', startedAt: 5, doneAt: 6 };

  test('a record may set it and a condition may name it', () => {
    fs.writeFileSync(file, create('A', { ...doneTask, prNumber: 7 })
      + update(1, { reopenedAt: 900 }, { status: 'done', reopenedAt: null }));
    assert.equal(read().ok, true, read().error);
    assert.equal(taskOf(1).reopenedAt, 900);
    assert.equal(taskOf(1).doneAt, 6, 'and the close instant is untouched');
  });

  test('a value the model cannot hold poisons nothing but refuses the read', () => {
    const rawText = create('A', doneTask) + update(1, { reopenedAt: 'yesterday' }, { status: 'done' });
    fs.writeFileSync(file, rawText);
    assert.equal(read().ok, false);
    assert.equal(raw(), rawText, 'left byte identical');
  });

  test('a reopen written through updateBoard appends the record it decided on', async () => {
    await store.updateBoard(file, (current) => board.createTask(current, { title: 'A' }, T0));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-owner', now: T0 + 1 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 42, T0 + 2, { sessionId: 'sess-owner' }));
    const result = await store.updateBoard(file, (current) => board.reopen(current, 1, { now: T0 + 3 }));
    assert.equal(result.ok, true, result.error);
    const task = taskOf(1);
    assert.equal(task.status, 'backlog');
    assert.equal(task.reopenedAt, T0 + 3);
    assert.equal(task.doneAt, T0 + 2);
    const record = lines().at(-1);
    assert.equal(record.op, 'update');
    assert.equal(record.id, 1);
    assert.equal(record.set.reopenedAt, T0 + 3);
    // The journal's own condition states the done card it read, `reopenedAt` included, so
    // an overtaken reopen is a no-op instead of an overwrite.
    assert.equal(record.when.status, 'done');
    assert.equal(record.when.prNumber, 42);
    assert.equal(record.when.reopenedAt, null);
  });
});

// S10/S11: `issue` is a field the model holds, so a record may SET it — a number when the
// card is related to one, `null` once it is cleared — and a condition may name it. A
// journal written before the field existed does not carry it anywhere, and folds anyway.
describe('issue in the journal (S10, S11)', () => {
  test('an older creation without it still reads, and a record may set and clear one', () => {
    fs.writeFileSync(file, create('A') + update(1, { issue: 12 }, { issue: null }));
    assert.equal(read().ok, true, read().error);
    assert.equal(taskOf(1).issue, 12);
    fs.appendFileSync(file, update(1, { issue: null }, { issue: 12 }));
    assert.equal(read().ok, true, read().error);
    assert.equal(taskOf(1).issue, null);
  });

  test('a record whose condition names the issue applies only while it still holds', async () => {
    // A condition naming a field the model does not have used to match every task; the issue
    // is one of the model's fields, so an assignment another session lost the race for is a
    // no-op instead of an overwrite.
    fs.writeFileSync(file, create('A', { issue: 12 }) + update(1, { title: 'B' }, { issue: 12 }));
    assert.equal(taskOf(1).title, 'B');
    fs.appendFileSync(file, update(1, { title: 'C' }, { issue: 99 }));
    assert.equal(taskOf(1).title, 'B', 'the record that named another issue did not apply');
  });

  test('a value the model cannot hold poisons nothing but refuses the read', () => {
    for (const value of [0, -2, 'x', 1.5]) {
      const rawText = create('A', { issue: value });
      fs.writeFileSync(file, rawText);
      assert.equal(read().ok, false, JSON.stringify(value));
      assert.equal(raw(), rawText, 'left byte identical');
    }
  });

  test('assigning through updateBoard appends the record it decided on', async () => {
    await store.updateBoard(file, (current) => board.createTask(current, { title: 'A' }, T0));
    const result = await store.updateBoard(file, (current) => board.editTask(current, 1, { title: 'A', issue: 12 }));
    assert.equal(result.ok, true, result.error);
    assert.equal(taskOf(1).issue, 12);
    const record = lines().at(-1);
    assert.equal(record.op, 'update');
    assert.equal(record.id, 1);
    assert.deepEqual(record.set, { issue: 12 });
    // The condition states the card it read had NONE, so an issue another session assigned
    // meanwhile is never overwritten.
    assert.equal(record.when.issue, null);
  });

  test('clearing through updateBoard writes `issue: null` and states the one it read', async () => {
    await store.updateBoard(file, (current) => board.createTask(current, { title: 'A', issue: 12 }, T0));
    const result = await store.updateBoard(file, (current) => board.editTask(current, 1, { title: 'A', issue: null }));
    assert.equal(result.ok, true, result.error);
    assert.equal(taskOf(1).issue, null);
    const record = lines().at(-1);
    assert.deepEqual(record.set, { issue: null });
    assert.equal(record.when.issue, 12);
  });
});

// S3: `createIssue` is a field the model holds as `true`, and ABSENT on a task without the
// instruction. A journal written before it existed folds anyway; a create may carry it; a record
// may set it and a condition may name it, because the model, not the record, decides the value.
describe('createIssue in the journal (S3)', () => {
  test('a creation may carry the mark, and a journal without it still reads', () => {
    fs.writeFileSync(file, create('A', { createIssue: true }));
    assert.equal(read().ok, true, read().error);
    assert.equal(taskOf(1).createIssue, true);
    fs.writeFileSync(file, create('A'));
    assert.equal(read().ok, true, read().error);
    assert.equal('createIssue' in taskOf(1), false);
  });

  test('a value the model cannot hold refuses the read, and the journal stays byte-identical', () => {
    for (const value of [false, null, 0, 1, 'true']) {
      const rawText = create('A', { createIssue: value });
      fs.writeFileSync(file, rawText);
      assert.equal(read().ok, false, JSON.stringify(value));
      assert.equal(raw(), rawText, 'left byte identical');
    }
  });

  test('a record may set the mark, and a condition may name it', () => {
    fs.writeFileSync(file, create('A') + update(1, { createIssue: true }, { createIssue: null }));
    assert.equal(read().ok, true, read().error);
    assert.equal(taskOf(1).createIssue, true);
    // The condition holds while the task still carries the mark, and stops applying after it.
    fs.appendFileSync(file, update(1, { title: 'B' }, { createIssue: true }));
    assert.equal(taskOf(1).title, 'B');
    fs.appendFileSync(file, update(1, { title: 'C' }, { createIssue: null }));
    assert.equal(taskOf(1).title, 'B', 'a condition naming a mark the task does not have is a no-op');
  });

  test('a create through updateBoard appends the mark the board decided on', async () => {
    const result = await store.updateBoard(file, (current) => board.createTask(current, { title: 'A', createIssue: true }, T0));
    assert.equal(result.ok, true, result.error);
    const record = lines().at(-1);
    assert.equal(record.op, 'create');
    assert.equal(record.task.createIssue, true);
    // A create that does not name it writes no field at all.
    await store.updateBoard(file, (current) => board.createTask(current, { title: 'B' }, T0));
    assert.equal('createIssue' in lines().at(-1).task, false);
    // A delete states the whole task it read, the mark included: it is a condition field only
    // because it is a field of the model, so a marked card is deletable at all.
    const removed = await store.updateBoard(file, (current) => board.deleteTask(current, 1));
    assert.equal(removed.ok, true, removed.error);
    assert.equal(taskOf(1), undefined);
    assert.equal(lines().at(-1).when.createIssue, true);
  });
});
