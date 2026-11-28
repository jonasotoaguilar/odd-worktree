'use strict';
// tasks-board T1 (S1, S4-S9): `lib/tasks-board.js` — the pure board model.
//
// Contract under test, as observable output only: the transitions between the
// three columns, which fields each one sets or clears, the refusals, and the
// rule that no transition mutates the board it was given.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const board = require('../lib/tasks-board.js');

const T0 = 1_700_000_000_000;

function withTasks(...titles) {
  let current = board.emptyBoard();
  titles.forEach((title, index) => {
    const made = board.createTask(current, { title }, T0 + index);
    assert.equal(made.ok, true);
    current = made.board;
  });
  return current;
}

describe('createTask', () => {
  test('a new task lands in backlog with the next numeric id and no session or PR', () => {
    const made = board.createTask(board.emptyBoard(), { title: '  Fix login  ', description: 'details' }, T0);
    assert.equal(made.ok, true);
    assert.deepEqual(made.task, {
      id: 1, title: 'Fix login', description: 'details', status: 'backlog',
      sessionId: null, prNumber: null, createdAt: T0, startedAt: null, doneAt: null,
    });
    const second = board.createTask(made.board, { title: 'Second' }, T0 + 1);
    assert.equal(second.task.id, 2);
    assert.equal(second.board.tasks.length, 2);
  });

  test('an empty or non-string title is refused and the board is unchanged', () => {
    const start = board.emptyBoard();
    for (const title of ['', '   ', undefined, 7]) {
      const made = board.createTask(start, { title }, T0);
      assert.equal(made.ok, false);
      assert.match(made.error, /title/i);
    }
    assert.deepEqual(start, board.emptyBoard());
  });

  test('an over-long title is refused', () => {
    const made = board.createTask(board.emptyBoard(), { title: 'x'.repeat(201) }, T0);
    assert.equal(made.ok, false);
  });

  test('the input board is never mutated', () => {
    const start = board.emptyBoard();
    board.createTask(start, { title: 'A' }, T0);
    assert.equal(start.tasks.length, 0);
    assert.equal(start.nextId, 1);
  });
});

describe('moveTask', () => {
  test('backlog to in_progress records the session and startedAt', () => {
    const moved = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 'sess-1', now: T0 + 10 });
    assert.equal(moved.ok, true);
    const task = moved.board.tasks[0];
    assert.equal(task.status, 'in_progress');
    assert.equal(task.sessionId, 'sess-1');
    assert.equal(task.startedAt, T0 + 10);
  });

  test('in_progress without a session is refused', () => {
    const moved = board.moveTask(withTasks('A'), 1, 'in_progress', { now: T0 });
    assert.equal(moved.ok, false);
  });

  test('in_progress back to backlog clears the session and startedAt', () => {
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 's', now: T0 + 1 }).board;
    const back = board.moveTask(started, 1, 'backlog', { now: T0 + 2 });
    assert.equal(back.ok, true);
    assert.equal(back.board.tasks[0].status, 'backlog');
    assert.equal(back.board.tasks[0].sessionId, null);
    assert.equal(back.board.tasks[0].startedAt, null);
  });

  test('done back to in_progress keeps the PR and takes the new session', () => {
    let current = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 's1', now: T0 + 1 }).board;
    current = board.linkPr(current, 1, 42, T0 + 2).board;
    const reopened = board.moveTask(current, 1, 'in_progress', { sessionId: 's2', now: T0 + 3 });
    assert.equal(reopened.ok, true);
    assert.equal(reopened.board.tasks[0].sessionId, 's2');
    assert.equal(reopened.board.tasks[0].prNumber, 42);
    assert.equal(reopened.board.tasks[0].doneAt, null);
  });

  test('to done stamps doneAt and keeps the session', () => {
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 's', now: T0 + 1 }).board;
    const done = board.moveTask(started, 1, 'done', { now: T0 + 5 });
    assert.equal(done.board.tasks[0].status, 'done');
    assert.equal(done.board.tasks[0].doneAt, T0 + 5);
    assert.equal(done.board.tasks[0].sessionId, 's');
  });

  test('an unknown id or an unknown column is refused', () => {
    assert.equal(board.moveTask(withTasks('A'), 9, 'done', { now: T0 }).ok, false);
    assert.equal(board.moveTask(withTasks('A'), 1, 'blocked', { now: T0 }).ok, false);
  });
});

describe('editTask', () => {
  test('a backlog task takes a new title and description', () => {
    const edited = board.editTask(withTasks('A'), 1, { title: ' B ', description: ' more ' });
    assert.equal(edited.ok, true);
    assert.equal(edited.board.tasks[0].title, 'B');
    assert.equal(edited.board.tasks[0].description, 'more');
  });

  test('an empty description removes the field', () => {
    const made = board.createTask(board.emptyBoard(), { title: 'A', description: 'x' }, T0).board;
    const edited = board.editTask(made, 1, { title: 'A', description: '' });
    assert.equal('description' in edited.board.tasks[0], false);
  });

  test('an in_progress or done task cannot be edited and nothing changes', () => {
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 's', now: T0 }).board;
    assert.equal(board.editTask(started, 1, { title: 'B' }).ok, false);
    const done = board.linkPr(withTasks('A'), 1, 3, T0).board;
    assert.equal(board.editTask(done, 1, { title: 'B' }).ok, false);
  });

  test('an empty title, an unknown id and a non-object input are refused', () => {
    assert.equal(board.editTask(withTasks('A'), 1, { title: '  ' }).ok, false);
    assert.equal(board.editTask(withTasks('A'), 9, { title: 'B' }).ok, false);
    assert.equal(board.editTask(withTasks('A'), 1, null).ok, false);
  });
});

describe('agentPrompt', () => {
  test('is the description, or the title when there is none', () => {
    const withDescription = board.createTask(board.emptyBoard(), { title: 'T', description: 'do the thing' }, T0).task;
    const bare = board.createTask(board.emptyBoard(), { title: 'Only title' }, T0).task;
    assert.equal(board.agentPrompt(withDescription), 'do the thing');
    assert.equal(board.agentPrompt(bare), 'Only title');
  });
});

describe('claimTask', () => {
  test('re-assigns an in_progress task to the given session', () => {
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 'old', now: T0 }).board;
    const claimed = board.claimTask(started, 1, 'new');
    assert.equal(claimed.ok, true);
    assert.equal(claimed.board.tasks[0].sessionId, 'new');
  });

  test('a backlog or done task cannot be claimed', () => {
    assert.equal(board.claimTask(withTasks('A'), 1, 'new').ok, false);
  });
});

describe('linkPr', () => {
  test('records the PR number and moves the task to done', () => {
    const linked = board.linkPr(withTasks('A'), 1, 7, T0 + 4);
    assert.equal(linked.ok, true);
    assert.equal(linked.board.tasks[0].status, 'done');
    assert.equal(linked.board.tasks[0].prNumber, 7);
    assert.equal(linked.board.tasks[0].doneAt, T0 + 4);
  });

  test('null unlinks the PR and leaves the column alone', () => {
    const linked = board.linkPr(withTasks('A'), 1, 7, T0).board;
    const unlinked = board.linkPr(linked, 1, null, T0 + 1);
    assert.equal(unlinked.board.tasks[0].prNumber, null);
    assert.equal(unlinked.board.tasks[0].status, 'done');
  });

  test('a non-positive or non-integer number is refused', () => {
    for (const number of [0, -1, 1.5, '7', NaN]) {
      assert.equal(board.linkPr(withTasks('A'), 1, number, T0).ok, false);
    }
  });
});

describe('completeBySession', () => {
  const owned = () => {
    let current = withTasks('A', 'B');
    current = board.moveTask(current, 1, 'in_progress', { sessionId: 's1', now: T0 + 1 }).board;
    current = board.moveTask(current, 2, 'in_progress', { sessionId: 's2', now: T0 + 2 }).board;
    return current;
  };

  test('closes the one in_progress task of the session with the PR', () => {
    const done = board.completeBySession(owned(), ['s1'], 9, T0 + 3);
    assert.equal(done.ok, true);
    assert.equal(done.task.id, 1);
    assert.equal(done.board.tasks[0].status, 'done');
    assert.equal(done.board.tasks[0].prNumber, 9);
    assert.equal(done.board.tasks[1].status, 'in_progress');
  });

  test('a session that owns nothing closes nothing', () => {
    const done = board.completeBySession(owned(), ['other'], 9, T0);
    assert.equal(done.ok, false);
    assert.equal(done.reason, 'none');
  });

  test('a session that owns two in_progress tasks is ambiguous and closes nothing', () => {
    const two = board.moveTask(owned(), 2, 'in_progress', { sessionId: 's1', now: T0 + 5 }).board;
    const done = board.completeBySession(two, ['s1'], 9, T0 + 6);
    assert.equal(done.ok, false);
    assert.equal(done.reason, 'ambiguous');
  });

  test('any session id of the lineage matches', () => {
    const done = board.completeBySession(owned(), ['child', 's2'], 9, T0 + 3);
    assert.equal(done.ok, true);
    assert.equal(done.task.id, 2);
  });
});

describe('releaseGoneSessions', () => {
  const mixed = () => {
    let current = withTasks('A', 'B');
    current = board.moveTask(current, 1, 'in_progress', { sessionId: 'gone', now: T0 + 1 }).board;
    current = board.moveTask(current, 2, 'in_progress', { sessionId: 'gone', now: T0 + 2 }).board;
    return board.linkPr(current, 2, 5, T0 + 3).board;
  };

  test('a done task loses a session that no longer exists; in_progress keeps it', () => {
    const released = board.releaseGoneSessions(mixed(), () => false);
    assert.equal(released.tasks[0].status, 'in_progress');
    assert.equal(released.tasks[0].sessionId, 'gone');
    assert.equal(released.tasks[1].status, 'done');
    assert.equal(released.tasks[1].sessionId, null);
    assert.equal(released.tasks[1].prNumber, 5);
  });

  test('returns the very same board when nothing changes', () => {
    const start = mixed();
    assert.equal(board.releaseGoneSessions(start, () => true), start);
  });
});

describe('deleteTask and columns', () => {
  test('deleteTask removes the task and refuses an unknown id', () => {
    const start = withTasks('A', 'B');
    assert.deepEqual(board.deleteTask(start, 1).board.tasks.map((task) => task.id), [2]);
    assert.equal(board.deleteTask(start, 9).ok, false);
  });

  test('columns: backlog oldest first, in_progress by start, done newest first', () => {
    let current = withTasks('A', 'B', 'C', 'D');
    current = board.moveTask(current, 3, 'in_progress', { sessionId: 's', now: T0 + 20 }).board;
    current = board.moveTask(current, 2, 'in_progress', { sessionId: 's', now: T0 + 30 }).board;
    current = board.linkPr(current, 1, 1, T0 + 40).board;
    current = board.linkPr(current, 4, 2, T0 + 50).board;
    const cols = board.columns(current);
    assert.deepEqual(cols.backlog.map((task) => task.id), []);
    assert.deepEqual(cols.in_progress.map((task) => task.id), [3, 2]);
    assert.deepEqual(cols.done.map((task) => task.id), [4, 1]);
  });
});

describe('parseBoard', () => {
  test('accepts a document it wrote', () => {
    const start = withTasks('A');
    assert.deepEqual(board.parseBoard(JSON.stringify(start)).board, start);
  });

  test('refuses malformed JSON, an unknown version and a bad task shape', () => {
    assert.equal(board.parseBoard('{nope').ok, false);
    assert.equal(board.parseBoard(JSON.stringify({ version: 99, rev: 0, nextId: 1, tasks: [] })).ok, false);
    assert.equal(board.parseBoard(JSON.stringify({ version: 1, rev: 0, nextId: 1, tasks: [{ id: 1 }] })).ok, false);
  });
});

describe('shortSessionLabel', () => {
  test('name when set, clamped; else the first 8 characters of the id; never empty', () => {
    assert.equal(board.sessionLabel({ id: 'abcdef0123456789', name: 'Odd dedupe' }, 20), 'Odd dedupe');
    assert.equal(board.sessionLabel({ id: 'abcdef0123456789', name: 'x'.repeat(40) }, 10), `${'x'.repeat(9)}…`);
    assert.equal(board.sessionLabel({ id: 'abcdef0123456789' }, 20), 'abcdef01');
    assert.equal(board.sessionLabel({ id: 'abcdef0123456789', name: '   ' }, 20), 'abcdef01');
    assert.equal(board.sessionLabel(null, 20), '');
  });
});
