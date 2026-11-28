'use strict';
// tasks-board T3 (S4, S7, S8, S11, S12): `lib/tasks-controller.js` — what a key of
// the board DOES to the shared document and to the agent.
//
// Contract under test: send puts the description in front of the agent and moves
// the task in the same step (and puts it back when the agent refuses it); a busy
// agent gets the text pasted instead and the task moves only when that exact text
// is submitted; a task another session already took is never sent twice; and
// every move, claim, delete and save goes through the one locked update.

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../lib/tasks-board.js');
const store = require('../lib/tasks-board-store.js');
const controller = require('../lib/tasks-controller.js');

let dir;
let file;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-controller-'));
  file = path.join(dir, 'pi-tasks-board.json');
  controller.clearPendingSend();
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function envOf(overrides = {}) {
  const calls = { sent: [], pasted: [], notices: [] };
  const env = {
    file,
    sessionId: 'sess-current',
    isIdle: () => true,
    send: (text) => { calls.sent.push(text); },
    paste: (text) => { calls.pasted.push(text); },
    notify: (text, level) => { calls.notices.push({ text, level }); },
    now: () => 1_700_000_000_000,
    ...overrides,
  };
  return { env, calls };
}

async function seed(...fields) {
  for (const input of fields) {
    const result = await store.updateBoard(file, (current) => board.createTask(current, input, 1));
    assert.equal(result.ok, true);
  }
  return store.readBoard(file).board;
}
const taskOf = (id) => store.readBoard(file).board.tasks.find((task) => task.id === id);

describe('parseTaskText and taskText', () => {
  test('the first non-empty line is the title and the rest the description', () => {
    assert.deepEqual(controller.parseTaskText('\n  Fix login \n\nIt fails on Safari.\nSecond line.\n'), {
      title: 'Fix login', description: 'It fails on Safari.\nSecond line.',
    });
    assert.deepEqual(controller.parseTaskText('Only a title'), { title: 'Only a title', description: '' });
    assert.deepEqual(controller.parseTaskText('   \n  '), { title: '', description: '' });
  });

  test('taskText round-trips through parseTaskText', () => {
    const task = { title: 'A', description: 'body' };
    assert.deepEqual(controller.parseTaskText(controller.taskText(task)), { title: 'A', description: 'body' });
    assert.equal(controller.taskText({ title: 'A' }), 'A');
  });
});

describe('send', () => {
  test('an idle agent gets the description and the task moves to in progress with this session', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { env, calls } = envOf();
    const result = await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.deepEqual(calls.sent, ['do the thing']);
    assert.equal(result.close, true);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-current');
  });

  test('a task without a description sends its title', async () => {
    await seed({ title: 'Only title' });
    const { env, calls } = envOf();
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.deepEqual(calls.sent, ['Only title']);
  });

  test('when the agent refuses the message the task goes back to backlog', async () => {
    await seed({ title: 'T' });
    const { env, calls } = envOf({ send: () => { throw new Error('boom'); } });
    const result = await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.equal(taskOf(1).status, 'backlog');
    assert.equal(taskOf(1).sessionId, null);
    assert.equal(result.close, undefined);
    assert.equal(calls.notices.at(-1).level, 'error');
  });

  test('a task another session already took is never sent', async () => {
    await seed({ title: 'T' });
    const stale = taskOf(1);
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'other', now: 5 }));
    const { env, calls } = envOf();
    await controller.apply({ type: 'send', task: stale }, env);
    assert.deepEqual(calls.sent, []);
    assert.equal(taskOf(1).sessionId, 'other');
    assert.match(calls.notices.at(-1).text, /backlog/i);
  });

  test('a busy agent gets the text pasted; the task stays until that exact text is submitted', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { env, calls } = envOf({ isIdle: () => false });
    const result = await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.deepEqual(calls.pasted, ['do the thing']);
    assert.deepEqual(calls.sent, []);
    assert.equal(result.close, true);
    assert.equal(taskOf(1).status, 'backlog');

    await controller.onUserPrompt('something else', env);
    assert.equal(taskOf(1).status, 'backlog');
    await controller.onUserPrompt('  do the thing \n', env);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-current');
    await controller.onUserPrompt('do the thing', env);
    assert.equal(taskOf(1).startedAt, 1_700_000_000_000);
  });
});

describe('moves, claim and delete', () => {
  test('moving to in progress takes the current session; back to backlog forgets it', async () => {
    await seed({ title: 'T' });
    const { env } = envOf();
    await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(1) }, env);
    assert.equal(taskOf(1).sessionId, 'sess-current');
    await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, env);
    assert.equal(taskOf(1).sessionId, null);
  });

  test('claim re-assigns a task in progress to this session', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'old', now: 5 }));
    const { env } = envOf();
    await controller.apply({ type: 'claim', task: taskOf(1) }, env);
    assert.equal(taskOf(1).sessionId, 'sess-current');
  });

  test('delete removes the task; a refusal is told and the answer carries the board on disk', async () => {
    await seed({ title: 'T' });
    const { env, calls } = envOf();
    const deleted = await controller.apply({ type: 'delete', task: taskOf(1) }, env);
    assert.equal(deleted.board.tasks.length, 0);
    const again = await controller.apply({ type: 'delete', task: { id: 1 } }, env);
    assert.equal(again.board.tasks.length, 0);
    assert.equal(calls.notices.at(-1).level, 'error');
  });

  test('without a session a move to in progress is refused', async () => {
    await seed({ title: 'T' });
    const { env, calls } = envOf({ sessionId: '' });
    await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(1) }, env);
    assert.equal(taskOf(1).status, 'backlog');
    assert.equal(calls.notices.at(-1).level, 'error');
  });
});

describe('intents and saved text', () => {
  test('new, edit and link-pr hand back an intent and change nothing', async () => {
    await seed({ title: 'T' });
    const { env } = envOf();
    for (const type of ['new', 'edit', 'link-pr']) {
      const result = await controller.apply({ type, task: taskOf(1) }, env);
      assert.equal(result.intent.type, type);
    }
    assert.equal(store.readBoard(file).board.rev, 1);
  });

  test('saveText creates a task from the first line and the rest', async () => {
    const { env } = envOf();
    const result = await controller.saveText(null, 'New one\n\nwith body', env);
    assert.equal(result.board.tasks[0].title, 'New one');
    assert.equal(result.board.tasks[0].description, 'with body');
  });

  test('saveText edits a backlog task, and refuses an empty title or a task already sent', async () => {
    await seed({ title: 'T' });
    const { env, calls } = envOf();
    await controller.saveText(1, 'Renamed\n\nnew body', env);
    assert.equal(taskOf(1).title, 'Renamed');
    await controller.saveText(1, '   ', env);
    assert.equal(taskOf(1).title, 'Renamed');
    assert.equal(calls.notices.at(-1).level, 'error');
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 's', now: 5 }));
    await controller.saveText(1, 'Too late', env);
    assert.equal(taskOf(1).title, 'Renamed');
  });
});
