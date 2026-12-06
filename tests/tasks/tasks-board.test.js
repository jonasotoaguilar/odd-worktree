'use strict';
// tasks-board T1 (S1, S4-S9): `lib/tasks/tasks-board.ts` — the pure board model.
//
// Contract under test, as observable output only: the transitions between the
// three columns, which fields each one sets or clears, the refusals, and the
// rule that no transition mutates the board it was given.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const board = require('../../lib/tasks/tasks-board.ts');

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
    const back = board.moveTask(started, 1, 'backlog', { sessionId: 's', now: T0 + 2 });
    assert.equal(back.ok, true);
    assert.equal(back.board.tasks[0].status, 'backlog');
    assert.equal(back.board.tasks[0].sessionId, null);
    assert.equal(back.board.tasks[0].startedAt, null);
  });

  test('done is terminal: nobody moves a task out of it (S16, D13)', () => {
    let current = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 's1', now: T0 + 1 }).board;
    current = board.linkPr(current, 1, 42, T0 + 2, { sessionId: 's1' }).board;
    for (const to of ['backlog', 'in_progress', 'done']) {
      const moved = board.moveTask(current, 1, to, { sessionId: 's1', sessionIds: ['s1'], now: T0 + 3 });
      assert.equal(moved.ok, false, `done to ${to}`);
      assert.match(moved.error, /done/i);
    }
    assert.equal(current.tasks[0].prNumber, 42);
    assert.equal(current.tasks[0].doneAt, T0 + 2);
  });

  test('to done stamps doneAt and keeps the session', () => {
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 's', now: T0 + 1 }).board;
    const done = board.moveTask(started, 1, 'done', { sessionId: 's', now: T0 + 5 });
    assert.equal(done.board.tasks[0].status, 'done');
    assert.equal(done.board.tasks[0].doneAt, T0 + 5);
    assert.equal(done.board.tasks[0].sessionId, 's');
  });

  test('an unknown id or an unknown column is refused', () => {
    assert.equal(board.moveTask(withTasks('A'), 9, 'done', { now: T0 }).ok, false);
    assert.equal(board.moveTask(withTasks('A'), 1, 'blocked', { now: T0 }).ok, false);
  });

  test('an in-progress task goes back only to its exact owner, and forward to its lineage (S14, D12)', () => {
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 'owner', now: T0 }).board;
    const stranger = board.moveTask(started, 1, 'backlog', { sessionId: 'other', now: T0 + 1 });
    assert.equal(stranger.ok, false);
    assert.match(stranger.error, /owns/i);
    // Without any session at all, too: nothing is moved by guessing.
    assert.equal(board.moveTask(started, 1, 'backlog', { now: T0 + 1 }).ok, false);
    const mine = board.moveTask(started, 1, 'backlog', { sessionId: 'owner', now: T0 + 2 });
    assert.equal(mine.ok, true);
    assert.equal(mine.board.tasks[0].status, 'backlog');
    assert.equal(mine.board.tasks[0].sessionId, null);
    assert.equal(mine.board.tasks[0].startedAt, null);
    const forked = board.moveTask(started, 1, 'done', { sessionId: 'child', sessionIds: ['child', 'owner'], now: T0 + 3 });
    assert.equal(forked.ok, true, 'a /warp descendant is the same work');
    assert.equal(forked.board.tasks[0].sessionId, 'owner');
  });

  test('a backlog task is moved by any session', () => {
    const moved = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 'anyone', now: T0 });
    assert.equal(moved.ok, true);
    assert.equal(moved.board.tasks[0].sessionId, 'anyone');
  });
});

// S15/L2: the MANUAL moves are the person's keys — in progress to backlog, in progress to
// done, and backlog to in progress — and ANY session may make them. `manual: true` is what
// tells them apart from the automatic paths, which keep their own rules byte for byte: the
// tests above and below call `moveTask` WITHOUT it and still pin the exact-owner and
// lineage readings.
describe('the manual moves (S15)', () => {
  const inProgress = () => board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 'owner', now: T0 }).board;

  test('in progress to backlog is any session\'s manual move, and clears the owner', () => {
    const moved = board.moveTask(inProgress(), 1, 'backlog', { sessionId: 'stranger', manual: true, now: T0 + 1 });
    assert.equal(moved.ok, true, moved.error);
    const task = moved.board.tasks[0];
    assert.equal(task.status, 'backlog');
    assert.equal(task.sessionId, null);
    assert.equal(task.startedAt, null);
    assert.equal(task.createdAt, T0);
    // The automatic reading is untouched: without `manual` the exact owner is the only one.
    const automatic = board.moveTask(inProgress(), 1, 'backlog', { sessionId: 'stranger', now: T0 + 1 });
    assert.equal(automatic.ok, false);
    assert.equal(automatic.error, 'only the session that owns this task can move it back to backlog');
  });

  test('in progress to done is any session\'s manual move, and keeps the owner', () => {
    const moved = board.moveTask(inProgress(), 1, 'done', { sessionId: 'stranger', manual: true, now: T0 + 2 });
    assert.equal(moved.ok, true, moved.error);
    assert.equal(moved.board.tasks[0].status, 'done');
    assert.equal(moved.board.tasks[0].sessionId, 'owner');
    assert.equal(moved.board.tasks[0].doneAt, T0 + 2);
    // The automatic forward move still needs the owner or its `/warp` lineage.
    const automatic = board.moveTask(inProgress(), 1, 'done', { sessionId: 'stranger', now: T0 + 2 });
    assert.equal(automatic.ok, false);
    assert.equal(automatic.error, 'only the session that owns this task can move it');
  });

  test('backlog to in progress is the same manual move from any session', () => {
    for (const options of [{ sessionId: 'a', manual: true }, { sessionId: 'b', sessionIds: ['b'], manual: true }, { sessionId: 'c', manual: true }]) {
      const moved = board.moveTask(withTasks('A'), 1, 'in_progress', { ...options, now: T0 + 3 });
      assert.equal(moved.ok, true, JSON.stringify(options));
      assert.equal(moved.board.tasks[0].sessionId, options.sessionId);
    }
  });

  test('a manual move out of done is refused, and so is one that keeps the column', () => {
    const started = inProgress();
    const done = board.linkPr(started, 1, 7, T0 + 2, { sessionId: 'owner' }).board;
    for (const to of ['backlog', 'in_progress', 'done']) {
      assert.equal(board.moveTask(done, 1, to, { sessionId: 'stranger', manual: true, now: T0 + 3 }).ok, false, to);
    }
    const same = board.moveTask(started, 1, 'in_progress', { sessionId: 'stranger', manual: true, now: T0 + 3 });
    assert.equal(same.ok, false, 'a manual move always changes the column');
    assert.match(same.error, /already in progress/);
  });

  test('the `from` guard still refuses a manual move pressed on a column the card left', () => {
    const stale = board.moveTask(inProgress(), 1, 'done', { sessionId: 'stranger', manual: true, from: 'backlog', now: T0 + 1 });
    assert.equal(stale.ok, false);
    assert.match(stale.error, /no longer in backlog/);
    const moved = board.moveTask(inProgress(), 1, 'backlog', { sessionId: 'stranger', manual: true, from: 'in_progress', now: T0 + 2 });
    assert.equal(moved.ok, true, moved.error);
  });
});

// S16/L3: a done card's ONE move is `reopen`, back to backlog, under the human's own name
// for it. It takes the session and the associated PR away, KEEPS the original date record
// and adds its own reopen stamp.
describe('reopen (S16)', () => {
  const done = () => {
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 'owner', now: T0 + 1 }).board;
    return board.linkPr(started, 1, 42, T0 + 2, { sessionId: 'owner' }).board;
  };
  const reopened = (now = T0 + 3) => board.reopen(done(), 1, { now });

  test('it is named reopen, and puts the card back in backlog without its session or PR', () => {
    assert.equal(typeof board.reopen, 'function');
    const answer = reopened();
    assert.equal(answer.ok, true, answer.error);
    const task = answer.board.tasks[0];
    assert.equal(task.status, 'backlog');
    assert.equal(task.sessionId, null);
    assert.equal(task.startedAt, null);
    assert.equal(task.prNumber, null);
  });

  test('it keeps the original date record and adds reopenedAt', () => {
    const task = reopened().board.tasks[0];
    assert.equal(task.createdAt, T0, 'the creation is never erased');
    assert.equal(task.doneAt, T0 + 2, 'nor the close instant');
    assert.equal(task.reopenedAt, T0 + 3);
  });

  test('a second reopen replaces reopenedAt and still keeps both originals', () => {
    const once = reopened().board;
    let again = board.moveTask(once, 1, 'in_progress', { sessionId: 'owner', manual: true, now: T0 + 4 }).board;
    again = board.moveTask(again, 1, 'done', { sessionId: 'owner', manual: true, now: T0 + 5 }).board;
    const twice = board.reopen(again, 1, { now: T0 + 6 });
    assert.equal(twice.ok, true, twice.error);
    assert.equal(twice.board.tasks[0].reopenedAt, T0 + 6, 'the newest instant, never a list');
    assert.equal(twice.board.tasks[0].createdAt, T0);
    assert.equal(twice.board.tasks[0].doneAt, T0 + 5);
    assert.equal(twice.board.tasks[0].status, 'backlog');
  });

  test('a card that is not done, an unknown id, and a refusal never mutate the board', () => {
    const backlog = withTasks('A');
    assert.equal(board.reopen(backlog, 1, { now: T0 }).ok, false);
    assert.match(board.reopen(backlog, 1, { now: T0 }).error, /done/i);
    const started = board.moveTask(backlog, 1, 'in_progress', { sessionId: 's', now: T0 }).board;
    assert.equal(board.reopen(started, 1, { now: T0 + 1 }).ok, false);
    assert.equal(board.reopen(backlog, 9, { now: T0 }).ok, false);
    assert.deepEqual(backlog, withTasks('A'));
    assert.equal(started.tasks[0].status, 'in_progress');
  });

  test('a reopen the move key cannot do is still refused: moveTask never leaves done', () => {
    for (const to of ['backlog', 'in_progress']) {
      assert.equal(board.moveTask(done(), 1, to, { sessionId: 'owner', manual: true, now: T0 + 3 }).ok, false, to);
    }
    assert.equal(done().tasks[0].status, 'done');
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
    const done = board.linkPr(started, 1, 3, T0, { sessionId: 's' }).board;
    assert.equal(board.editTask(done, 1, { title: 'B' }).ok, false);
  });

  test('an empty title, an unknown id and a non-object input are refused', () => {
    assert.equal(board.editTask(withTasks('A'), 1, { title: '  ' }).ok, false);
    assert.equal(board.editTask(withTasks('A'), 9, { title: 'B' }).ok, false);
    assert.equal(board.editTask(withTasks('A'), 1, null).ok, false);
  });
});

describe('agentPrompt', () => {
  // S6/L1: a task is a title and a description, and the agent is sent BOTH. The title is
  // the first line and the description follows it after a blank line, so a card that has a
  // description never loses its name on the way out.
  test('carries the title and the description, and the title alone when there is none', () => {
    const withDescription = board.createTask(board.emptyBoard(), { title: 'T', description: 'do the thing' }, T0).task;
    const bare = board.createTask(board.emptyBoard(), { title: 'Only title' }, T0).task;
    assert.equal(board.agentPrompt(withDescription), 'T\n\ndo the thing');
    assert.equal(board.agentPrompt(bare), 'Only title');
  });
});

describe('ownership has no claim (D13)', () => {
  test('there is no claim transition at all: taking an in-progress task over is gone', () => {
    assert.equal(board.claimTask, undefined, 'the claim key and its transition are removed');
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 'old', now: T0 }).board;
    const taken = board.moveTask(started, 1, 'in_progress', { sessionId: 'new', now: T0 + 1 });
    assert.equal(taken.ok, false);
    assert.equal(started.tasks[0].sessionId, 'old');
  });

  test('there is no adoption at all: a fork never takes an ancestor\'s card over (D15 retired)', () => {
    assert.equal(board.adoptByLineage, undefined, 'the adopt-on-open mechanism is gone');
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 'parent', now: T0 }).board;
    const fork = board.moveTask(started, 1, 'done', { sessionId: 'child', sessionIds: ['child', 'parent'], now: T0 + 1 });
    assert.equal(fork.ok, true, 'a forward action needs no adoption');
    assert.equal(fork.board.tasks[0].sessionId, 'parent', 'and it never re-points the owner');
  });

  test('only the EXACT owner returns an in-progress task to backlog (S14, D12)', () => {
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 'parent', now: T0 }).board;
    const fork = board.moveTask(started, 1, 'backlog', { sessionId: 'child', sessionIds: ['child', 'parent'], now: T0 + 1 });
    assert.equal(fork.ok, false, 'the lineage does not return a card to backlog');
    assert.match(fork.error, /backlog/i);
    // The order of the lineage is not a loophole either: the acting session is
    // `sessionId`, never whoever happens to sit in the list.
    const listed = board.moveTask(started, 1, 'backlog', { sessionId: 'child', sessionIds: ['parent', 'child'], now: T0 + 1 });
    assert.equal(listed.ok, false);
    const owner = board.moveTask(started, 1, 'backlog', { sessionId: 'parent', sessionIds: ['parent', 'grandparent'], now: T0 + 2 });
    assert.equal(owner.ok, true);
    assert.equal(owner.board.tasks[0].status, 'backlog');
    assert.equal(owner.board.tasks[0].sessionId, null);
    assert.equal(started.tasks[0].status, 'in_progress', 'and no refusal mutates the board it was given');
  });

  test('the two ownership readings have names: the exact owner and the lineage', () => {
    const started = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 'parent', now: T0 }).board;
    const task = started.tasks[0];
    assert.equal(board.ownsExactly(task, { sessionId: 'parent' }), true);
    assert.equal(board.ownsExactly(task, { sessionId: 'child', sessionIds: ['child', 'parent'] }), false);
    assert.equal(board.ownsInLineage(task, { sessionId: 'child', sessionIds: ['child', 'parent'] }), true);
    assert.equal(board.ownsInLineage(task, { sessionId: 'other' }), false);
    assert.equal(board.ownsExactly(task, { sessionId: 'parent', sessionIds: ['parent'] }), true);
  });
});

describe('linkPr', () => {
  const started = () => board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 's1', now: T0 }).board;

  test('records the PR number and moves the task to done', () => {
    const linked = board.linkPr(started(), 1, 7, T0 + 4, { sessionId: 's1' });
    assert.equal(linked.ok, true);
    assert.equal(linked.board.tasks[0].status, 'done');
    assert.equal(linked.board.tasks[0].prNumber, 7);
    assert.equal(linked.board.tasks[0].doneAt, T0 + 4);
  });

  test('only the owner closes a task with a PR, and there is no unlink any more', () => {
    assert.equal(board.linkPr(started(), 1, 7, T0, { sessionId: 'other' }).ok, false);
    assert.match(board.linkPr(started(), 1, 7, T0, { sessionId: 'other' }).error, /owns/i);
    assert.equal(board.linkPr(started(), 1, null, T0, { sessionId: 's1' }).ok, false);
    const linked = board.linkPr(started(), 1, 7, T0, { sessionId: 's1' }).board;
    const relinked = board.linkPr(linked, 1, 8, T0 + 1, { sessionId: 's1' });
    assert.equal(relinked.ok, false, 'a done task is never reopened or relinked');
    assert.equal(board.linkPr(linked, 1, null, T0 + 1, { sessionId: 's1' }).ok, false);
    assert.equal(linked.tasks[0].prNumber, 7);
  });

  // S8: a done card that has NO PR takes one from ANY session — no owner and no
  // lineage, because a card finished by hand is nobody's work in particular — and the
  // close instant it already carries is kept: linking a PR does not re-close it (S7).
  test('a done task with no PR takes one from any session, without being re-closed (S8)', () => {
    const byHand = board.moveTask(started(), 1, 'done', { sessionId: 's1', now: T0 + 3 }).board;
    assert.equal(byHand.tasks[0].prNumber, null, 'a done card with no PR');
    const options = [{ sessionId: 'stranger' }, { sessionId: 'other', sessionIds: ['other'] }, {}, undefined];
    for (const each of options) {
      const linked = board.linkPr(byHand, 1, 9, T0 + 9, each);
      assert.equal(linked.ok, true, JSON.stringify(each));
      assert.deepEqual(linked.board.tasks[0], { ...byHand.tasks[0], prNumber: 9 });
    }
    assert.equal(byHand.tasks[0].doneAt, T0 + 3);
    assert.equal(byHand.tasks[0].status, 'done');
  });

  // S8: the one thing a done card still refuses is a SECOND PR — relinking would
  // rewrite what closed it — and a refusal leaves the board it was given untouched.
  test('a done task that already has a PR is refused with a sentence and changes nothing (S8)', () => {
    const linked = board.linkPr(started(), 1, 7, T0 + 4, { sessionId: 's1' }).board;
    const before = JSON.parse(JSON.stringify(linked));
    for (const [number, options] of [[8, { sessionId: 's1' }], [9, { sessionId: 'stranger' }], [null, undefined]]) {
      const refused = board.linkPr(linked, 1, number, T0 + 5, options);
      assert.equal(refused.ok, false, String(number));
      assert.equal(refused.error, 'this task is done and already has a pull request, so no other one is linked');
    }
    assert.deepEqual(linked, before);
    assert.equal(linked.tasks[0].prNumber, 7);
    assert.equal(linked.tasks[0].doneAt, T0 + 4);
  });

  test('a backlog task takes no PR: it is not the work of this session', () => {
    const refused = board.linkPr(withTasks('A'), 1, 7, T0, { sessionId: 's1' });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.length > 0, true);
  });

  test('a non-positive or non-integer number is refused', () => {
    for (const number of [0, -1, 1.5, '7', NaN]) {
      assert.equal(board.linkPr(started(), 1, number, T0, { sessionId: 's1' }).ok, false);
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
    let two = owned();
    // Two sends by the same session: an in-progress card is never taken over, so the
    // second one comes from backlog like the first.
    two = board.moveTask(two, 2, 'backlog', { sessionId: 's2', now: T0 + 4 }).board;
    two = board.moveTask(two, 2, 'in_progress', { sessionId: 's1', now: T0 + 5 }).board;
    const done = board.completeBySession(two, ['s1'], 9, T0 + 6);
    assert.equal(done.ok, false);
    assert.equal(done.reason, 'ambiguous');
  });

  test('any session id of the lineage matches', () => {
    const done = board.completeBySession(owned(), ['child', 's2'], 9, T0 + 3);
    assert.equal(done.ok, true);
    assert.equal(done.task.id, 2);
  });

  // L22: a PR can only close a card that was ALREADY in progress when the command's
  // result arrived. `notAfter` is that instant on the board's own clock, so a card
  // started later is not a candidate at all — exactly as if it did not exist.
  const started = (sessionId, id, at) => {
    const moved = board.moveTask(withTasks('A', 'B'), id, 'in_progress', { sessionId, now: at });
    assert.equal(moved.ok, true, `start ${id} at ${at}`);
    return moved.board;
  };

  test('a card started after the result arrived is not a candidate', () => {
    const current = started('s1', 1, T0 + 10);
    const late = board.completeBySession(current, ['s1'], 9, T0 + 40, { notAfter: T0 + 9 });
    assert.equal(late.ok, false);
    assert.equal(late.reason, 'late');
    assert.equal(late.board, undefined, 'nothing is closed');
  });

  test('a card started at or before that instant is completed', () => {
    for (const start of [T0 + 10, T0 + 9]) {
      const current = started('s1', 1, start);
      assert.equal(current.tasks[0].startedAt, start);
      // An equal timestamp counts as already in progress: the board's clock has one
      // millisecond of resolution and both readings are on it.
      const done = board.completeBySession(current, ['s1'], 9, T0 + 40, { notAfter: T0 + 10 });
      assert.equal(done.ok, true, `start ${start}`);
      assert.equal(done.task.id, 1);
      assert.equal(done.board.tasks[0].status, 'done');
      assert.equal(done.board.tasks[0].prNumber, 9);
    }
  });

  test('an excluded card among two leaves the other one eligible, never ambiguous', () => {
    let current = started('s1', 1, T0 + 10);
    current = board.moveTask(current, 2, 'in_progress', { sessionId: 's1', now: T0 + 30 }).board;
    const done = board.completeBySession(current, ['s1'], 9, T0 + 40, { notAfter: T0 + 20 });
    assert.equal(done.ok, true);
    assert.equal(done.task.id, 1);
    assert.equal(done.board.tasks[0].status, 'done');
    assert.equal(done.board.tasks[1].status, 'in_progress');
    assert.equal(done.board.tasks[1].prNumber, null);
  });

  test('nothing eligible is its own reason, distinct from a session with no card at all', () => {
    const current = started('s1', 1, T0 + 30);
    const late = board.completeBySession(current, ['s1'], 9, T0 + 40, { notAfter: T0 + 20 });
    assert.equal(late.ok, false);
    assert.equal(late.reason, 'late');
    assert.notEqual(late.reason, 'ambiguous');
    const none = board.completeBySession(current, ['other'], 9, T0 + 40, { notAfter: T0 + 20 });
    assert.equal(none.reason, 'none');
  });

  test('the comparison is in milliseconds, the clock startedAt is written with', () => {
    // One millisecond apart: a seconds reading (or a rounded instant) would make these
    // two equal and complete a card that had not started yet.
    const base = Date.now();
    const current = started('s1', 1, base + 1);
    assert.equal(board.completeBySession(current, ['s1'], 9, base + 2, { notAfter: base }).reason, 'late');
    const earlier = started('s1', 1, base);
    assert.equal(board.completeBySession(earlier, ['s1'], 9, base + 2, { notAfter: base }).ok, true);
  });
});

// L23: the PR capture decides from a SNAPSHOT of the board taken the instant the command's
// result arrived (the lineage's in-progress cards as `{ id, startedAt }`). Two or more there
// are ambiguous and close nothing; exactly one names a CLAIM, and it is applied only while the
// card is still that same claim — in progress, still owned by the lineage, same `startedAt`.
describe('completeClaim', () => {
  const claimed = () => {
    let current = withTasks('A', 'B');
    current = board.moveTask(current, 1, 'in_progress', { sessionId: 's1', now: T0 + 10 }).board;
    current = board.moveTask(current, 2, 'in_progress', { sessionId: 's2', now: T0 + 20 }).board;
    return current;
  };
  const taskOf = (current, id) => current.tasks.find((task) => task.id === id);

  test('the snapshot claim is the card that closes, and only it', () => {
    const done = board.completeClaim(claimed(), { id: 1, startedAt: T0 + 10 }, 9, T0 + 30, { sessionIds: ['s1'] });
    assert.equal(done.ok, true);
    assert.equal(done.task.id, 1);
    assert.equal(done.task.status, 'done');
    assert.equal(done.task.prNumber, 9);
    assert.equal(done.board.tasks[1].status, 'in_progress', 'another session\'s card is untouched');
    assert.equal(done.board.tasks[1].prNumber, null);
    // The start is cleared with the completion, so the record's journal `when` carries the
    // exact claim it applied to and a replay against a re-sent card is a no-op.
    assert.equal(done.task.startedAt, T0 + 10, 'the card keeps when it was started: the detail view shows it');
  });

  test('a card sent again under the same owner is a different claim and is not closed', () => {
    let current = claimed();
    current = board.moveTask(current, 1, 'backlog', { sessionId: 's1', now: T0 + 40 }).board;
    current = board.moveTask(current, 1, 'in_progress', { sessionId: 's1', now: T0 + 50 }).board;
    const stale = board.completeClaim(current, { id: 1, startedAt: T0 + 10 }, 9, T0 + 60, { sessionIds: ['s1'] });
    assert.equal(stale.ok, false);
    assert.equal(stale.reason, 'stale');
    assert.equal(stale.board, undefined, 'nothing is closed');
    assert.equal(taskOf(current, 1).status, 'in_progress');
    assert.equal(taskOf(current, 1).startedAt, T0 + 50);
  });

  test('a claim that left progress, was deleted or is done is refused', () => {
    let returned = board.moveTask(claimed(), 1, 'backlog', { sessionId: 's1', now: T0 + 40 }).board;
    assert.equal(board.completeClaim(returned, { id: 1, startedAt: T0 + 10 }, 9, T0 + 50, { sessionIds: ['s1'] }).reason, 'stale');
    const deleted = board.deleteTask(claimed(), 1).board;
    assert.equal(board.completeClaim(deleted, { id: 1, startedAt: T0 + 10 }, 9, T0 + 50, { sessionIds: ['s1'] }).reason, 'stale');
    const done = board.completeClaim(claimed(), { id: 1, startedAt: T0 + 10 }, 9, T0 + 30, { sessionIds: ['s1'] }).board;
    assert.equal(board.completeClaim(done, { id: 1, startedAt: T0 + 10 }, 10, T0 + 50, { sessionIds: ['s1'] }).reason, 'stale');
  });

  test('a card now owned outside the lineage is refused, and the lineage is what authorizes it', () => {
    const other = board.moveTask(claimed(), 1, 'backlog', { sessionId: 's1', now: T0 + 40 }).board;
    const owned = board.moveTask(other, 1, 'in_progress', { sessionId: 'stranger', now: T0 + 50 }).board;
    assert.equal(board.completeClaim(owned, { id: 1, startedAt: T0 + 10 }, 9, T0 + 60, { sessionIds: ['s1'] }).reason, 'stale');
    const done = board.completeClaim(claimed(), { id: 1, startedAt: T0 + 10 }, 9, T0 + 30, { sessionIds: ['child', 's1'] });
    assert.equal(done.ok, true, 'a /warp descendant closes the same work');
    assert.equal(done.task.sessionId, 'child', 'and the card follows the session that opened the PR');
  });

  test('a claim needs a whole card: no id, a non-positive number or a bad PR is refused', () => {
    const current = claimed();
    for (const claim of [null, { id: 99, startedAt: T0 + 10 }, { id: 1 }]) {
      const refused = board.completeClaim(current, claim, 9, T0 + 30, { sessionIds: ['s1'] });
      assert.equal(refused.ok, false, JSON.stringify(claim));
    }
    assert.equal(board.completeClaim(current, { id: 1, startedAt: T0 + 10 }, 0, T0 + 30, { sessionIds: ['s1'] }).ok, false);
    assert.equal(taskOf(current, 1).status, 'in_progress', 'and no refusal mutates the board');
  });
});

describe('a deleted session (S17, D14)', () => {
  const GRACE = board.ORPHAN_GRACE_MS;
  const mixed = () => {
    let current = withTasks('A', 'B');
    current = board.moveTask(current, 1, 'in_progress', { sessionId: 'gone', now: T0 + 1 }).board;
    current = board.moveTask(current, 2, 'in_progress', { sessionId: 'gone', now: T0 + 2 }).board;
    return board.linkPr(current, 2, 5, T0 + 3, { sessionId: 'gone' }).board;
  };

  test('an in-progress task returns to backlog, but only once the grace since startedAt passed', () => {
    const start = mixed();
    const early = board.releaseGoneSessions(start, () => false, { now: T0 + 1 + GRACE - 1 });
    assert.equal(early.tasks[0].status, 'in_progress');
    assert.equal(early.tasks[0].sessionId, 'gone');
    const late = board.releaseGoneSessions(start, () => false, { now: T0 + 1 + GRACE });
    assert.equal(late.tasks[0].status, 'backlog');
    assert.equal(late.tasks[0].sessionId, null);
    assert.equal(late.tasks[0].startedAt, null);
    assert.equal(late.tasks[0].doneAt, null);
  });

  test('a done task still only drops the session, and keeps its PR', () => {
    const late = board.releaseGoneSessions(mixed(), () => false, { now: T0 + GRACE + 1 });
    assert.equal(late.tasks[1].status, 'done');
    assert.equal(late.tasks[1].sessionId, null);
    assert.equal(late.tasks[1].prNumber, 5);
    assert.equal(late.tasks[1].doneAt, T0 + 3);
  });

  test('returns the very same board when nothing changes', () => {
    const start = mixed();
    assert.equal(board.releaseGoneSessions(start, () => true, { now: T0 + GRACE + 1 }), start);
  });

  test('the paired release touches only the exact {id, sessionId, status, startedAt} it was given', () => {
    const start = mixed();
    const pairs = new Map([
      [1, { status: 'in_progress', sessionId: 'gone', startedAt: T0 + 1, at: T0 + 1 + GRACE }],
      [2, { status: 'done', sessionId: 'gone', startedAt: T0 + 2, at: T0 + 2 + GRACE }],
    ]);
    // Card 1 was re-sent to a live session between the snapshot and the answer.
    let moved = board.moveTask(start, 1, 'backlog', { sessionId: 'gone', now: T0 + 4 }).board;
    moved = board.moveTask(moved, 1, 'in_progress', { sessionId: 'live', now: T0 + 5 }).board;
    const released = board.releaseGonePairs(moved, () => false, pairs);
    assert.equal(released.tasks[0].status, 'in_progress');
    assert.equal(released.tasks[0].sessionId, 'live', 'a newer owner is never released');
    assert.equal(released.tasks[1].sessionId, null, 'and the done pair it did read is released');
  });

  test('a pair whose column changed releases nothing', () => {
    const start = mixed();
    // Card 2 was in progress when the listing started and its owner closed it with
    // a PR while the answer was on its way: the done card is not the one it saw.
    const pairs = new Map([[2, { status: 'in_progress', sessionId: 'gone', startedAt: T0 + 2, at: T0 + 2 + GRACE }]]);
    const released = board.releaseGonePairs(start, () => false, pairs);
    assert.equal(released, start);
    assert.equal(start.tasks[1].status, 'done');
    assert.equal(start.tasks[1].sessionId, 'gone');
  });

  test('a pair untouched and past the grace when it was read is released', () => {
    const start = mixed();
    const pairs = new Map([
      [1, { status: 'in_progress', sessionId: 'gone', startedAt: T0 + 1, at: T0 + 1 + GRACE }],
      [2, { status: 'done', sessionId: 'gone', startedAt: T0 + 2, at: T0 + 2 + GRACE }],
    ]);
    const released = board.releaseGonePairs(start, () => false, pairs);
    assert.equal(released.tasks[0].status, 'backlog');
    assert.equal(released.tasks[0].startedAt, null);
    assert.equal(released.tasks[1].sessionId, null);
  });

  test('a pair read before the card was sent again releases nothing, even for the same owner', () => {
    const start = mixed();
    // Same id, same owner, a NEW start: the card went back to backlog and was sent
    // again while the listing ran, so it is not the send the snapshot read.
    let again = board.moveTask(start, 1, 'backlog', { sessionId: 'gone', now: T0 + 4 }).board;
    again = board.moveTask(again, 1, 'in_progress', { sessionId: 'gone', now: T0 + 5 }).board;
    const pairs = new Map([[1, { status: 'in_progress', sessionId: 'gone', startedAt: T0 + 1, at: T0 + 1 + GRACE }]]);
    const released = board.releaseGonePairs(again, () => false, pairs);
    assert.equal(released, again, 'the old snapshot is not this send');
    assert.equal(again.tasks[0].startedAt, T0 + 5);
  });

  test('the grace is judged when the pair was read, not when the answer came back', () => {
    const start = mixed();
    // Younger than the grace when the listing started, and the listing itself took
    // longer than the grace: waiting never ages a send the snapshot saw young.
    const pairs = new Map([[1, { status: 'in_progress', sessionId: 'gone', startedAt: T0 + 1, at: T0 + 1 + GRACE - 1 }]]);
    const released = board.releaseGonePairs(start, () => false, pairs, { now: T0 + 1 + GRACE + 12 });
    assert.equal(released, start);
    assert.equal(start.tasks[0].status, 'in_progress');
  });
});

describe('deleteTask and columns', () => {
  test('deleteTask removes the task and refuses an unknown id', () => {
    const start = withTasks('A', 'B');
    assert.deepEqual(board.deleteTask(start, 1).board.tasks.map((task) => task.id), [2]);
    assert.equal(board.deleteTask(start, 9).ok, false);
  });

  test('any session deletes a task from any of the three columns (S15)', () => {
    let current = withTasks('A', 'B', 'C');
    current = board.moveTask(current, 1, 'in_progress', { sessionId: 'owner', now: T0 }).board;
    current = board.moveTask(current, 2, 'in_progress', { sessionId: 'owner', now: T0 }).board;
    current = board.linkPr(current, 2, 9, T0 + 1, { sessionId: 'owner' }).board;
    for (const id of [1, 2, 3]) {
      const deleted = board.deleteTask(current, id);
      assert.equal(deleted.ok, true, `delete ${id}`);
      assert.equal(deleted.board.tasks.some((task) => task.id === id), false);
    }
  });

  test('columns: backlog oldest first, in_progress by start, done newest first', () => {
    let current = withTasks('A', 'B', 'C', 'D');
    current = board.moveTask(current, 3, 'in_progress', { sessionId: 's', now: T0 + 20 }).board;
    current = board.moveTask(current, 2, 'in_progress', { sessionId: 's', now: T0 + 30 }).board;
    current = board.moveTask(current, 1, 'in_progress', { sessionId: 's', now: T0 + 35 }).board;
    current = board.linkPr(current, 1, 1, T0 + 40, { sessionId: 's' }).board;
    current = board.moveTask(current, 4, 'in_progress', { sessionId: 's', now: T0 + 45 }).board;
    current = board.linkPr(current, 4, 2, T0 + 50, { sessionId: 's' }).board;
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

// S16: `reopenedAt` is part of the task shape the board accepts — nullable like the other
// optional instants — so a reopened card survives the journal round trip and a value the
// model cannot hold is refused instead of stored.
describe('parseBoard and reopenedAt (S16)', () => {
  const doc = (extra) => JSON.stringify({
    version: 1,
    rev: 0,
    nextId: 2,
    tasks: [{ id: 1, title: 't', status: 'backlog', sessionId: null, prNumber: null, createdAt: 1, startedAt: null, doneAt: null, ...extra }],
  });

  test('a numeric or a null reopenedAt is accepted, and so is a task without the field', () => {
    for (const value of [1_700_000_000_000, 0, null, undefined]) {
      const parsed = board.parseBoard(doc(value === undefined ? {} : { reopenedAt: value }));
      assert.equal(parsed.ok, true, String(value));
      assert.equal(parsed.board.tasks[0].reopenedAt, value);
    }
  });

  test('a reopenedAt the model cannot hold is refused', () => {
    for (const value of ['yesterday', '0', {}, [], true]) {
      assert.equal(board.parseBoard(doc({ reopenedAt: value })).ok, false, JSON.stringify(value));
    }
  });

  test('a reopened card round-trips through the document', () => {
    let current = board.moveTask(withTasks('A'), 1, 'in_progress', { sessionId: 's', now: T0 }).board;
    current = board.linkPr(current, 1, 5, T0 + 1, { sessionId: 's' }).board;
    const folded = board.reopen(current, 1, { now: T0 + 2 }).board;
    assert.deepEqual(board.parseBoard(JSON.stringify(folded)).board, folded);
    assert.equal(folded.tasks[0].reopenedAt, T0 + 2);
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

// S10/S11: a task's RELATED ISSUE. It is a positive issue number when the card is related
// to one, `null` once it is cleared, and ABSENT on every task written before the field
// existed, so an older journal still reads. It is never carried by the title-and-
// description text the popup already round-trips: it moves through its own transition.
describe('a task\'s related issue (S10, S11)', () => {
  const base = {
    id: 1, title: 'A', status: 'backlog', sessionId: null, prNumber: null,
    createdAt: T0, startedAt: null, doneAt: null,
  };
  const doc = (extra) => JSON.stringify({ version: 1, rev: 0, nextId: 2, tasks: [{ ...base, ...extra }] });
  const startedTask = () => board.moveTask(board.createTask(board.emptyBoard(), { title: 'A' }, T0).board, 1, 'in_progress', { sessionId: 's', now: T0 + 1 }).board;
  const doneTask = () => board.moveTask(startedTask(), 1, 'done', { sessionId: 's', now: T0 + 2 }).board;

  test('a creation may relate an issue, and a task that named none carries no such field', () => {
    const made = board.createTask(board.emptyBoard(), { title: 'A', issue: 12 }, T0);
    assert.equal(made.ok, true);
    assert.equal(made.task.issue, 12);
    // Nothing a task did not say is invented: a creation with no issue keeps the exact
    // shape it had before the field existed.
    assert.equal('issue' in board.createTask(board.emptyBoard(), { title: 'A' }, T0).task, false);
    assert.equal('issue' in board.createTask(board.emptyBoard(), { title: 'A', issue: null }, T0).task, false);
  });

  test('a related issue that is not a positive integer is refused and the board is unchanged', () => {
    const start = board.emptyBoard();
    for (const issue of [0, -3, 1.5, '12', {}, [], true]) {
      const made = board.createTask(start, { title: 'A', issue }, T0);
      assert.equal(made.ok, false, JSON.stringify(issue));
      assert.match(made.error, /issue/);
    }
    assert.deepEqual(start, board.emptyBoard());
  });

  test('an edit gives a backlog task with no issue one, and keeps everything else', () => {
    const current = board.createTask(board.emptyBoard(), { title: 'A', description: 'body' }, T0).board;
    const edited = board.editTask(current, 1, { title: 'A2', description: 'body2', issue: 7 });
    assert.equal(edited.ok, true, edited.error);
    const task = edited.board.tasks[0];
    assert.equal(task.issue, 7);
    assert.equal(task.title, 'A2');
    assert.equal(task.description, 'body2');
    assert.equal(task.createdAt, T0);
    assert.equal(task.status, 'backlog');
  });

  test('an edit that says nothing about the issue leaves the one it has untouched', () => {
    const withIssue = board.createTask(board.emptyBoard(), { title: 'A', issue: 7 }, T0).board;
    const edited = board.editTask(withIssue, 1, { title: 'A2' });
    assert.equal(edited.ok, true, edited.error);
    assert.equal(edited.board.tasks[0].issue, 7);
    assert.equal(edited.board.tasks[0].title, 'A2');
  });

  // S12: an edit REPLACES the issue the card holds, CLEARS it to null, or KEEPS it when it says
  // nothing about it — the three cases the edit view's selector can hand over.
  test('an edit replaces the issue it holds, clears it to null, or keeps it (S12)', () => {
    const withIssue = board.createTask(board.emptyBoard(), { title: 'A', issue: 7 }, T0).board;
    // REPLACE: choosing another issue in the selector writes the new number.
    const replaced = board.editTask(withIssue, 1, { title: 'A', issue: 8 });
    assert.equal(replaced.ok, true, replaced.error);
    assert.equal(replaced.board.tasks[0].issue, 8);
    assert.equal(withIssue.tasks[0].issue, 7, 'the board it was given is never mutated');
    // CLEAR: `null` takes the number away.
    const cleared = board.editTask(withIssue, 1, { title: 'A', issue: null });
    assert.equal(cleared.ok, true, cleared.error);
    assert.equal(cleared.board.tasks[0].issue, null);
    assert.equal(withIssue.tasks[0].issue, 7, 'still never mutated');
    // KEEP: naming nothing leaves it alone, and naming the very same issue is not a rewrite.
    const kept = board.editTask(withIssue, 1, { title: 'A2' });
    assert.equal(kept.ok, true, kept.error);
    assert.equal(kept.board.tasks[0].issue, 7);
    assert.equal(kept.board.tasks[0].title, 'A2');
    assert.equal(board.editTask(withIssue, 1, { title: 'A', issue: 7 }).board.tasks[0].issue, 7);
  });

  test('only backlog takes, clears or keeps an issue: in progress and done refuse the edit', () => {
    for (const [name, current] of [['in progress', startedTask()], ['done', doneTask()]]) {
      for (const issue of [8, null]) {
        const edited = board.editTask(current, 1, { title: 'A', issue });
        assert.equal(edited.ok, false, `${name} / ${String(issue)}`);
        assert.match(edited.error, /backlog/, name);
      }
      assert.equal('issue' in current.tasks[0], false, `${name}: nothing was written`);
    }
  });

  test('an older journal without the field still reads, and the field parses when it is there', () => {
    assert.equal(board.parseBoard(doc({})).ok, true);
    assert.equal(board.parseBoard(doc({ issue: 12 })).board.tasks[0].issue, 12);
    assert.equal(board.parseBoard(doc({ issue: null })).board.tasks[0].issue, null);
    for (const value of [0, -1, 1.5, '12', {}, []]) {
      assert.equal(board.parseBoard(doc({ issue: value })).ok, false, JSON.stringify(value));
    }
  });

  test('an assigned issue round-trips through the document', () => {
    let current = board.createTask(board.emptyBoard(), { title: 'A' }, T0).board;
    current = board.editTask(current, 1, { title: 'A', issue: 42 }).board;
    assert.deepEqual(board.parseBoard(JSON.stringify(current)).board, current);
    const cleared = board.editTask(current, 1, { title: 'A', issue: null }).board;
    assert.deepEqual(board.parseBoard(JSON.stringify(cleared)).board, cleared);
  });
});

// S3: a task that must CREATE its issue carries the mark as `createIssue: true`, and a task
// without the instruction carries no such field at all — one representation, never `false`.
// S5: the mark of a card in backlog can be taken away again by an edit — the human's own
// «edit deberia dejar sacarla si ya no la quiero, unasignar» — and setting it is the same key's
// other direction, so an edit reads the mark the form hands it.
describe('a task that must create its issue (S3)', () => {
  const base = {
    id: 1, title: 'A', status: 'backlog', sessionId: null, prNumber: null,
    createdAt: T0, startedAt: null, doneAt: null,
  };
  const doc = (extra) => JSON.stringify({ version: 1, rev: 0, nextId: 2, tasks: [{ ...base, ...extra }] });

  test('a creation marked createIssue stores `true`, and changes nothing else', () => {
    const marked = board.createTask(board.emptyBoard(), { title: 'A', createIssue: true }, T0);
    assert.equal(marked.ok, true, marked.error);
    assert.equal(marked.task.createIssue, true);
    assert.deepEqual(marked.task, { ...board.createTask(board.emptyBoard(), { title: 'A' }, T0).task, createIssue: true });
  });

  test('a creation that does not carry the mark keeps the exact shape it has today', () => {
    for (const createIssue of [undefined, false, null, 0, 'true', {}, 1]) {
      const made = board.createTask(board.emptyBoard(), { title: 'A', createIssue }, T0);
      assert.equal(made.ok, true, JSON.stringify(createIssue));
      assert.equal('createIssue' in made.task, false, JSON.stringify(createIssue));
    }
  });

  test('the shape accepts the mark and no other value for it', () => {
    assert.equal(board.parseBoard(doc({ createIssue: true })).ok, true);
    assert.equal(board.parseBoard(doc({})).ok, true);
    assert.equal(board.parseBoard(doc({ createIssue: true })).board.tasks[0].createIssue, true);
    for (const value of [false, null, 0, 1, 'true', {}]) {
      assert.equal(board.parseBoard(doc({ createIssue: value })).ok, false, JSON.stringify(value));
    }
  });

  test('an edit sets the mark or takes it away, and one that says nothing leaves it alone (S5)', () => {
    const marked = board.createTask(board.emptyBoard(), { title: 'A', createIssue: true }, T0).board;
    const renamed = board.editTask(marked, 1, { title: 'A2' });
    assert.equal(renamed.ok, true, renamed.error);
    assert.equal(renamed.board.tasks[0].createIssue, true, 'an edit that says nothing keeps the mark');
    assert.equal(renamed.board.tasks[0].title, 'A2');
    // S5: the mark comes off again with the save that says so, and it comes off completely.
    const cleared = board.editTask(marked, 1, { title: 'A2', createIssue: false });
    assert.equal(cleared.ok, true, cleared.error);
    assert.equal('createIssue' in cleared.board.tasks[0], false, 'the field the task never names is absent');
    assert.equal(cleared.board.tasks[0].title, 'A2');
    assert.equal(marked.tasks[0].createIssue, true, 'the board it was given is never mutated');
    const unmarked = board.createTask(board.emptyBoard(), { title: 'A' }, T0).board;
    assert.equal('createIssue' in unmarked.tasks[0], false);
    const named = board.editTask(unmarked, 1, { title: 'A', createIssue: true });
    assert.equal(named.ok, true, named.error);
    assert.equal(named.board.tasks[0].createIssue, true, 'and an edit can set it again');
  });
});

// S7: an assigned issue and the create-issue mark never sit on one card, and the ONE place that
// decides the pair is the model: `createTask` and `editTask` both read it there, so a caller that
// names both still gets a card with one of them.
describe('an issue and the create-issue mark never sit on one card (S7)', () => {
  const base = {
    id: 1, title: 'A', status: 'backlog', sessionId: null, prNumber: null,
    createdAt: T0, startedAt: null, doneAt: null,
  };
  const doc = (extra) => JSON.stringify({ version: 1, rev: 0, nextId: 2, tasks: [{ ...base, ...extra }] });

  test('a creation that names both stores ONE of them: the issue wins, and no mark survives it', () => {
    const both = board.createTask(board.emptyBoard(), { title: 'A', issue: 15, createIssue: true }, T0);
    assert.equal(both.ok, true, both.error);
    assert.equal(both.task.issue, 15);
    assert.equal('createIssue' in both.task, false, 'the card never stores both');
  });

  test('a creation with the mark alone relates no issue, so a card that creates its own has none', () => {
    const marked = board.createTask(board.emptyBoard(), { title: 'A', issue: null, createIssue: true }, T0);
    assert.equal(marked.ok, true, marked.error);
    assert.equal(marked.task.createIssue, true);
    assert.equal('issue' in marked.task, false);
  });

  test('a creation that relates an issue carries no mark', () => {
    const related = board.createTask(board.emptyBoard(), { title: 'A', issue: 15 }, T0);
    assert.equal(related.task.issue, 15);
    assert.equal('createIssue' in related.task, false);
  });

  test('assigning an issue to a marked card takes the mark away, the way create does', () => {
    const marked = board.createTask(board.emptyBoard(), { title: 'A', createIssue: true }, T0).board;
    assert.equal(marked.tasks[0].createIssue, true);
    const assigned = board.editTask(marked, 1, { title: 'A', issue: 15 });
    assert.equal(assigned.ok, true, assigned.error);
    assert.equal(assigned.board.tasks[0].issue, 15);
    assert.equal('createIssue' in assigned.board.tasks[0], false, 'the issue took the mark away');
    assert.equal(marked.tasks[0].createIssue, true, 'the board it was given is never mutated');
    // Clearing the issue does not bring the mark back by itself: an edit that says nothing about
    // the mark leaves the card without one, exactly as the issue's own assignment left it.
    const cleared = board.editTask(assigned.board, 1, { title: 'A', issue: null });
    assert.equal(cleared.board.tasks[0].issue, null);
    assert.equal('createIssue' in cleared.board.tasks[0], false);
  });

  // S5/S7: the other direction of the pair, which is the one an edit carries now: a card that
  // holds an issue is edited to clear it and create its own, and the model decides which of the
  // two the card keeps.
  test('an edit clears the issue and sets the mark, so the card creates its issue (S5, S7)', () => {
    const assigned = board.createTask(board.emptyBoard(), { title: 'A', issue: 15 }, T0).board;
    const flipped = board.editTask(assigned, 1, { title: 'A2', issue: null, createIssue: true });
    assert.equal(flipped.ok, true, flipped.error);
    assert.equal(flipped.board.tasks[0].createIssue, true);
    assert.equal(flipped.board.tasks[0].issue, null, 'a card that creates its own relates none');
    // What it wrote is a journal the next read accepts, so the transition survives the file.
    const read = board.parseBoard(JSON.stringify(flipped.board));
    assert.equal(read.ok, true, read.error);
    assert.equal(read.board.tasks[0].createIssue, true);
    assert.equal(read.board.tasks[0].issue, null);
    // Both named at once is still the one pair, decided here: the issue wins.
    const both = board.editTask(assigned, 1, { title: 'A', issue: 15, createIssue: true });
    assert.equal(both.ok, true, both.error);
    assert.equal(both.board.tasks[0].issue, 15);
    assert.equal('createIssue' in both.board.tasks[0], false);
  });

  test('a card an older journal left holding both is normalized by the next edit', () => {
    const parsed = board.parseBoard(doc({ issue: 15, createIssue: true }));
    assert.equal(parsed.ok, true, parsed.error);
    const edited = board.editTask(parsed.board, 1, { title: 'A2' });
    assert.equal(edited.ok, true, edited.error);
    assert.equal(edited.board.tasks[0].issue, 15);
    assert.equal('createIssue' in edited.board.tasks[0], false);
  });

  test('the mark alone survives an edit that says nothing about the issue', () => {
    const marked = board.createTask(board.emptyBoard(), { title: 'A', createIssue: true }, T0).board;
    const renamed = board.editTask(marked, 1, { title: 'A2' });
    assert.equal(renamed.board.tasks[0].createIssue, true);
    assert.equal('issue' in renamed.board.tasks[0], false);
  });
});
