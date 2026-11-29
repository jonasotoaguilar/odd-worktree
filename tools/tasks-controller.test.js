'use strict';
// tasks-board T3 (S4, S7, S8, S11, S12): `lib/tasks-controller.js` — what a key of
// the board DOES to the shared document and to the agent.
//
// Contract under test: send puts the description in front of the agent and moves
// the task in the same step (and puts it back when the agent refuses it); every prompt
// it dispatches begins with the claim tag (D19) and nothing is written to the input; a
// busy agent gets a FOLLOW-UP queued and the card is claimed BEFORE that queue, exactly
// as the idle path claims before it dispatches, so no turn and no input decide
// ownership; while that follow-up still waits in this process's host queue its card
// cannot go back to Backlog (D20, the marker), while the queued or restored text itself
// is stopped when it is consumed (D19, the tag); a task another
// session already took is never sent or queued twice; an in-progress task is moved or closed only by its owner (or its `/warp`
// lineage for the FORWARD moves: to done and a linked PR, never back to backlog); and
// every move, delete and save goes through the one journal update.

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../lib/tasks-board.js');
const store = require('../lib/tasks-board-store.js');
const controller = require('../lib/tasks-controller.js');
const claims = require('../lib/tasks-claim-tag.js');

let dir;
let file;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-controller-'));
  file = path.join(dir, 'pi-tasks-board.json');
  claims.resetClaims();
  controller.clearQueuedCards();
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function envOf(overrides = {}) {
  // `paste` is the editor seam this design no longer has: it stays as a spy, so a test
  // can prove the board never writes the input again.
  const calls = { sent: [], queued: [], pasted: [], notices: [] };
  const sessionId = typeof overrides.sessionId === 'string' ? overrides.sessionId : 'sess-current';
  const env = {
    file,
    sessionId,
    sessionIds: sessionId === '' ? [] : [sessionId],
    isIdle: () => true,
    send: (text) => { calls.sent.push(text); },
    queue: (text) => { calls.queued.push(text); },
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
// D19: what the board dispatches is the claim tag, a blank line, then the fresh text.
const tagged = (id, body, sessionId = 'sess-current', startedAt = 1_700_000_000_000) => claims.taggedPrompt({ id, startedAt, sessionId, title: body, description: body });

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
  test('an idle agent gets the tagged description and the task moves to in progress with this session', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { env, calls } = envOf();
    const result = await controller.apply({ type: 'send', task: taskOf(1) }, env);
    // D19: the text carries the claim it was produced for, so the board can verify it
    // again wherever the host lets it end up (a restored queue, a draft, a resumed send).
    assert.deepEqual(calls.sent, [tagged(1, 'do the thing')]);
    assert.match(calls.sent[0].split('\n')[0], /^\[tasks #1 - claim 1700000000000-sess-cur\]$/);
    assert.equal(result.close, true);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-current');
  });

  test('a task without a description sends its title', async () => {
    await seed({ title: 'Only title' });
    const { env, calls } = envOf();
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.deepEqual(calls.sent, [tagged(1, 'Only title')]);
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

  test('a busy agent is claimed before the tagged description is queued as a follow-up', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { env, calls } = envOf({ isIdle: () => false });
    const result = await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.deepEqual(calls.queued, [tagged(1, 'do the thing')]);
    assert.deepEqual(calls.sent, [], 'a busy agent is never dispatched to directly');
    assert.deepEqual(calls.pasted, [], 'and nothing is ever written to the input');
    assert.equal(result.close, true);
    // S14: the session uses the card the moment it queues it, so it is bound then.
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-current');
    assert.equal(taskOf(1).startedAt, env.now());
  });

  test('a queued card cannot go back to backlog while its follow-up waits (D20)', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { env, calls } = envOf({ isIdle: () => false });
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.equal(controller.isQueued(1), true, 'the marker is by task id, in process memory');
    const before = fs.readFileSync(file, 'utf8');
    const answer = await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, env);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'a refusal appends nothing');
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-current');
    assert.equal(answer.board.tasks[0].status, 'in_progress', 'the answer is the truth on disk');
    assert.deepEqual(calls.notices.at(-1), {
      text: 'tasks: "T" is queued for the agent: it will run when the current work finishes', level: 'info',
    });
  });

  test('once the queue is proven empty the owner returns the card with `<` again (D20)', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { env, calls } = envOf({ isIdle: () => false });
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    // The host boundary that PROVES the queue empty clears every marker; the extension
    // hooks that read it are pinned in `tools/tasks-command.test.js`.
    controller.clearQueuedCards();
    assert.equal(controller.isQueued(1), false);
    assert.equal(controller.queuedCount(), 0);
    const told = calls.notices.length;
    await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, env);
    assert.equal(taskOf(1).status, 'backlog');
    assert.equal(taskOf(1).sessionId, null);
    assert.equal(taskOf(1).startedAt, null);
    assert.equal(calls.notices.length, told, 'no refusal: the return is the owner\'s');
  });

  test('`>`, `p` and delete stay allowed on a queued card, and delete forgets its marker (D20)', async () => {
    await seed({ title: 'Done', description: 'do it' }, { title: 'Linked', description: 'do it' }, { title: 'Deleted', description: 'do it' });
    const envs = ['sess-done', 'sess-linked', 'sess-deleted'].map((sessionId) => {
      const made = envOf({ sessionId, sessionIds: [sessionId], isIdle: () => false });
      return made;
    });
    for (const [index, made] of envs.entries()) {
      await controller.apply({ type: 'send', task: taskOf(index + 1) }, made.env);
      assert.equal(controller.isQueued(index + 1), true);
    }
    const before = fs.readFileSync(file, 'utf8');
    // `>`: the forward move is not the way back, so the marker does not block it.
    await controller.apply({ type: 'move', to: 'done', task: taskOf(1) }, envs[0].env);
    assert.equal(taskOf(1).status, 'done');
    // `p`: linking a PR closes the card.
    await controller.linkPr(2, 31, envs[1].env);
    assert.equal(taskOf(2).status, 'done');
    assert.equal(taskOf(2).prNumber, 31);
    // `d`: a deleted card takes its marker with it, because the id is never reused.
    await controller.apply({ type: 'delete', task: taskOf(3) }, envs[2].env);
    assert.equal(taskOf(3), undefined);
    assert.equal(controller.isQueued(3), false, 'delete forgets the marker');
    // The already-queued message is the one dispatch: none of the three sent anything.
    for (const made of envs) {
      assert.deepEqual(made.calls.sent, []);
      assert.equal(made.calls.queued.length, 1);
    }
    assert.notEqual(fs.readFileSync(file, 'utf8'), before, 'each forward action landed once');
  });

  test('a busy send of a card taken or deleted before the claim queues nothing', async () => {
    await seed({ title: 'Taken' }, { title: 'Gone' });
    const taken = taskOf(1);
    const gone = taskOf(2);
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'other', now: 5 }));
    await store.updateBoard(file, (current) => board.deleteTask(current, 2));
    const { env, calls } = envOf({ isIdle: () => false });
    await controller.apply({ type: 'send', task: taken }, env);
    await controller.apply({ type: 'send', task: gone }, env);
    assert.deepEqual(calls.queued, [], 'neither the taken nor the deleted card reaches the agent');
    assert.equal(taskOf(1).sessionId, 'other');
    assert.equal(calls.notices.at(-1).level, 'error');
    assert.equal(controller.queuedCount(), 0, 'and neither is marked as queued');
  });

  test('a failed enqueue returns this session\'s own claim to backlog', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { env, calls } = envOf({ isIdle: () => false, queue: () => { throw new Error('the host refused'); } });
    const result = await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.equal(taskOf(1).status, 'backlog');
    assert.equal(taskOf(1).sessionId, null);
    assert.equal(taskOf(1).startedAt, null);
    assert.equal(result.close, undefined);
    assert.equal(controller.queuedCount(), 0, 'a rolled-back claim leaves no marker');
    assert.match(calls.notices.at(-1).text, /the host refused/);
  });
});

describe('the queue marker is tied to the message (D21)', () => {
  test('it is set BEFORE the host is asked to enqueue, and names that claim', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    let seen = null;
    const { env } = envOf({
      isIdle: () => false,
      queue: (text) => { seen = { marked: controller.isQueued(1), text }; },
    });
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    // The host enqueues asynchronously, so a boundary that reads the queue inside this call
    // must already find the card held: that is what makes the marker a message identity.
    assert.deepEqual(seen, { marked: true, text: claims.taggedPrompt(taskOf(1)) });
  });

  test('delivery clears only the marker of the card whose own prompt it is', async () => {
    await seed({ title: 'One', description: 'do one' }, { title: 'Two', description: 'do two' });
    const { env } = envOf({ isIdle: () => false });
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    await controller.apply({ type: 'send', task: taskOf(2) }, env);
    assert.equal(controller.queuedCount(), 2);
    // An unrelated message, and a tag no marker was set with, clear nothing.
    assert.equal(controller.settleQueuedDelivery('a message of my own'), 0);
    assert.equal(controller.settleQueuedDelivery('[tasks #3 - claim 1-sess-current]\n\nsomething else'), 0);
    assert.equal(controller.queuedCount(), 2);
    // The first card's own tagged prompt reaches the agent: only that marker goes.
    const first = claims.formatClaimTag(taskOf(1));
    assert.equal(controller.settleQueuedDelivery(`${first}\n\ndo one`), 1);
    assert.equal(controller.isQueued(1), false);
    assert.equal(controller.isQueued(2), true, 'the other card keeps its own marker');
  });

  test('the staleness grace is ten seconds and never less', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { env } = envOf({ isIdle: () => false });
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.equal(controller.QUEUED_MARKER_GRACE_MS, 10_000);
    assert.equal(controller.forgetStaleQueued(1_700_000_000_000 + 9_999), 0);
    assert.equal(controller.isQueued(1), true, 'a marker still inside the grace survives');
    assert.equal(controller.forgetStaleQueued(1_700_000_000_000 + 10_000), 1);
    assert.equal(controller.isQueued(1), false);
  });

  test('a card that leaves in progress or is deleted takes its marker with it', async () => {
    await seed({ title: 'Moving', description: 'do it' }, { title: 'Deleted', description: 'do it' });
    const { env } = envOf({ isIdle: () => false });
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    await controller.apply({ type: 'send', task: taskOf(2) }, env);
    assert.equal(controller.isQueued(1), true);
    await controller.apply({ type: 'move', to: 'done', task: taskOf(1) }, env);
    assert.equal(controller.isQueued(1), false, 'the forward move leaves the card in progress');
    assert.equal(controller.isQueued(2), true);
    await controller.apply({ type: 'delete', task: taskOf(2) }, env);
    assert.equal(controller.isQueued(2), false);
    assert.equal(controller.queuedCount(), 0);
  });
});

describe('moves and delete (S14, S15, S16)', () => {
  test('moving a backlog task to in progress takes the current session; making it done keeps it', async () => {
    await seed({ title: 'T' });
    const { env } = envOf();
    await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(1) }, env);
    assert.equal(taskOf(1).sessionId, 'sess-current');
    await controller.apply({ type: 'move', to: 'done', task: taskOf(1) }, env);
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).sessionId, 'sess-current');
  });

  test('the owner returns its in-progress task to backlog and loses the session', async () => {
    await seed({ title: 'T' });
    const { env } = envOf();
    await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(1) }, env);
    await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, env);
    assert.equal(taskOf(1).status, 'backlog');
    assert.equal(taskOf(1).sessionId, null);
  });

  test('another session cannot move an in-progress task, and the journal gains no record', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'owner', now: 5 }));
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf({ sessionId: 'other' });
    await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, env);
    await controller.apply({ type: 'move', to: 'done', task: taskOf(1) }, env);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'a refusal appends nothing');
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'owner');
    assert.equal(calls.notices.at(-1).level, 'error');
  });

  test('a /warp descendant cannot return the owner\'s task to backlog, and appends nothing (S14, D12)', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-parent', now: 5 }));
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf({ sessionId: 'sess-child', sessionIds: ['sess-child', 'sess-parent'] });
    await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, env);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-parent', 'the card still belongs to the ancestor');
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the refusal is not even a record');
    assert.equal(calls.notices.at(-1).level, 'error');
  });

  test('a done task is moved by nobody, not even its owner', async () => {
    await seed({ title: 'T' });
    const { env } = envOf();
    await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(1) }, env);
    await controller.apply({ type: 'move', to: 'done', task: taskOf(1) }, env);
    for (const to of ['backlog', 'in_progress', 'done']) {
      await controller.apply({ type: 'move', to, task: taskOf(1) }, env);
      assert.equal(taskOf(1).status, 'done', to);
    }
    assert.equal(taskOf(1).sessionId, 'sess-current');
  });

  test('delete removes the task from any column and a refusal is told once', async () => {
    await seed({ title: 'T' }, { title: 'U' }, { title: 'V' });
    const { env, calls } = envOf();
    await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(1) }, env);
    await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(2) }, env);
    await controller.apply({ type: 'move', to: 'done', task: taskOf(2) }, env);
    for (const id of [1, 2, 3]) {
      const deleted = await controller.apply({ type: 'delete', task: taskOf(id) }, env);
      assert.equal(deleted.board.tasks.some((task) => task.id === id), false, `delete ${id}`);
    }
    const again = await controller.apply({ type: 'delete', task: { id: 1 } }, env);
    assert.deepEqual(again.board.tasks, []);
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

describe('onPullRequestCreated (S5)', () => {
  async function inProgress(sessionId, ...titles) {
    await seed(...titles.map((title) => ({ title })));
    for (const task of store.readBoard(file).board.tasks) {
      await store.updateBoard(file, (current) => board.moveTask(current, task.id, 'in_progress', { sessionId, now: 5 }));
    }
  }

  test('the one task this session works moves to done with the PR', async () => {
    await inProgress('sess-current', 'A');
    const { env, calls } = envOf({ sessionIds: ['sess-current'] });
    const result = await controller.onPullRequestCreated(12, env);
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).prNumber, 12);
    assert.equal(taskOf(1).sessionId, 'sess-current');
    assert.equal(result.board.tasks[0].status, 'done');
    assert.match(calls.notices.at(-1).text, /PR #12/);
  });

  test('a descendant session of the owner closes the task and takes it over', async () => {
    await inProgress('sess-parent', 'A');
    const { env } = envOf({ sessionIds: ['sess-child', 'sess-parent'] });
    await controller.onPullRequestCreated(12, env);
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).sessionId, 'sess-child');
  });

  test('a PR from a session that owns nothing changes nothing and says nothing', async () => {
    await inProgress('someone-else', 'A');
    const { env, calls } = envOf({ sessionIds: ['sess-current'] });
    await controller.onPullRequestCreated(12, env);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.deepEqual(calls.notices, []);
  });

  test('a session that owns two tasks in progress closes neither and says how to link', async () => {
    await inProgress('sess-current', 'A', 'B');
    const { env, calls } = envOf({ sessionIds: ['sess-current'] });
    await controller.onPullRequestCreated(12, env);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(2).status, 'in_progress');
    assert.match(calls.notices.at(-1).text, /several/i);
  });
});

describe('linkPr and parsePrNumber (S9)', () => {
  test('parsePrNumber reads a number, #number or a pull request URL, and nothing else', () => {
    assert.equal(controller.parsePrNumber('12'), 12);
    assert.equal(controller.parsePrNumber(' #12 '), 12);
    assert.equal(controller.parsePrNumber('https://github.com/o/r/pull/12'), 12);
    for (const text of ['', 'abc', '0', '-3', '1.5', '12 13', undefined]) assert.equal(controller.parsePrNumber(text), null, String(text));
  });

  test('a claim key no longer exists, so an unknown action changes nothing', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'old', now: 5 }));
    const { env } = envOf();
    const before = fs.readFileSync(file, 'utf8');
    await controller.apply({ type: 'claim', task: taskOf(1) }, env);
    assert.equal(taskOf(1).sessionId, 'old');
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  });

  test('linking a PR closes the task; there is no unlink and no relink after done', async () => {
    await seed({ title: 'T' });
    const { env } = envOf();
    await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(1) }, env);
    await controller.linkPr(1, 31, env);
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).prNumber, 31);
    await controller.linkPr(1, null, env);
    assert.equal(taskOf(1).prNumber, 31);
    await controller.linkPr(1, 32, env);
    assert.equal(taskOf(1).prNumber, 31);
    assert.equal(taskOf(1).status, 'done');
  });
});

describe('a deleted session (S17, D14)', () => {
  const GRACE = board.ORPHAN_GRACE_MS;
  const NOW = 1_700_000_000_000;

  async function orphanInProgress(startedAt) {
    await seed({ title: 'Working' }, { title: 'Closed' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'ghost-0001', now: startedAt }));
    await store.updateBoard(file, (current) => board.moveTask(current, 2, 'in_progress', { sessionId: 'ghost-0002', now: startedAt }));
    await store.updateBoard(file, (current) => board.linkPr(current, 2, 9, startedAt + 1, { sessionId: 'ghost-0002' }));
  }
  // The listing's own snapshot: `startedAt` is the start each card had when the
  // board was read, and `at` is the instant it was read.
  const candidates = (startedAt, at = NOW) => [
    { id: 1, sessionId: 'ghost-0001', status: 'in_progress', startedAt, at },
    { id: 2, sessionId: 'ghost-0002', status: 'done', startedAt, at },
  ];

  test('an untouched card past the grace when the snapshot was read is released, and the record states what it saw', async () => {
    const startedAt = NOW - GRACE - 1;
    await orphanInProgress(startedAt);
    const { env } = envOf();
    const answer = await controller.releaseGone(env, () => false, candidates(startedAt));
    const [working, closed] = answer.board.tasks;
    assert.equal(working.status, 'backlog');
    assert.equal(working.sessionId, null);
    assert.equal(working.startedAt, null);
    assert.equal(closed.status, 'done');
    assert.equal(closed.sessionId, null);
    assert.equal(closed.prNumber, 9);
    // The journal rule: the record a release appends carries the column, the owner
    // and the old start it was based on, so it can never clear a later send.
    const released = fs.readFileSync(file, 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line))
      .find((record) => record.op === 'update' && record.id === 1 && record.set.status === 'backlog');
    assert.deepEqual(released.when, { status: 'in_progress', sessionId: 'ghost-0001', startedAt, prNumber: null });
    assert.equal(released.set.startedAt, null);
  });

  test('inside the grace nothing is released yet, because the session file may not exist', async () => {
    await orphanInProgress(NOW - 1000);
    const { env } = envOf();
    const answer = await controller.releaseGone(env, () => false, candidates(NOW - 1000));
    assert.equal(answer.board.tasks[0].status, 'in_progress');
    assert.equal(answer.board.tasks[0].sessionId, 'ghost-0001');
  });

  test('a listing slower than the grace never ages a card it read young', async () => {
    const startedAt = NOW - 1000;
    await orphanInProgress(startedAt);
    // The answer arrives well past the grace, but the snapshot saw a fresh send.
    const { env } = envOf({ now: () => NOW + GRACE + 10 });
    const answer = await controller.releaseGone(env, () => false, candidates(startedAt));
    assert.equal(answer.board.tasks[0].status, 'in_progress');
    assert.equal(answer.board.tasks[0].sessionId, 'ghost-0001');
    assert.equal(answer.board.tasks[0].startedAt, startedAt);
    // The grace guards a send in flight; a done card whose session is gone just drops
    // it, whatever the clock says.
    assert.equal(answer.board.tasks[1].status, 'done');
    assert.equal(answer.board.tasks[1].sessionId, null);
    assert.equal(answer.board.tasks[1].prNumber, 9);
  });

  test('the same owner returning the card to backlog and sending it again during the listing is never released', async () => {
    const startedAt = NOW - GRACE - 1;
    await orphanInProgress(startedAt);
    // The owner sends it again while the listing runs: same id, same session, a NEW
    // start. The snapshot the listing read is an older send, however slow it was.
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'ghost-0001', now: NOW + 1 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'ghost-0001', now: NOW + 2 }));
    const { env } = envOf({ now: () => NOW + GRACE + 10 });
    const answer = await controller.releaseGone(env, () => false, candidates(startedAt));
    assert.equal(answer.board.tasks[0].status, 'in_progress');
    assert.equal(answer.board.tasks[0].sessionId, 'ghost-0001');
    assert.equal(answer.board.tasks[0].startedAt, NOW + 2, 'the new send keeps its own start');
  });

  test('nothing is released without a candidate, and a snapshot that went stale touches nothing', async () => {
    await orphanInProgress(NOW - GRACE - 1);
    const { env } = envOf();
    const before = fs.readFileSync(file, 'utf8');
    await controller.releaseGone(env, () => false, []);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'no candidate, no write');
    // Another session re-sent card 1 while the listing was in flight.
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'ghost-0001', now: NOW }));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'live-owner', now: NOW + 1 }));
    const answer = await controller.releaseGone(env, () => false, candidates(NOW - GRACE - 1));
    assert.equal(answer.board.tasks[0].status, 'in_progress');
    assert.equal(answer.board.tasks[0].sessionId, 'live-owner');
  });

  test('a live session is never released, whatever the column', async () => {
    await orphanInProgress(NOW - GRACE - 1);
    const { env } = envOf();
    const answer = await controller.releaseGone(env, () => true, candidates(NOW - GRACE - 1));
    assert.equal(answer.board.tasks[0].status, 'in_progress');
    assert.equal(answer.board.tasks[0].sessionId, 'ghost-0001');
    assert.equal(answer.board.tasks[1].sessionId, 'ghost-0002');
  });
});

describe('a /warp fork (D12)', () => {
  test('there is no adoption: opening the board changes nothing and the ancestor keeps the card', async () => {
    await seed({ title: 'A' }, { title: 'B' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-parent', now: 5 }));
    const { env } = envOf({ sessionId: 'sess-child', sessionIds: ['sess-child', 'sess-parent'] });
    assert.equal(controller.adoptLineage, undefined, 'the adopt-on-open mechanism is gone');
    const before = fs.readFileSync(file, 'utf8');
    // A fork that merely works the board writes nothing about a card it does not own.
    const answer = await controller.releaseGone(env, () => true, []);
    assert.deepEqual(answer, { ok: true, board: undefined });
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal(taskOf(1).sessionId, 'sess-parent');
    assert.equal(taskOf(2).sessionId, null);
  });

  test('the lineage still authorizes the FORWARD actions: done and a linked PR', async () => {
    await seed({ title: 'A' }, { title: 'B' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-parent', now: 5 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 2, 'in_progress', { sessionId: 'sess-parent', now: 6 }));
    const { env } = envOf({ sessionId: 'sess-child', sessionIds: ['sess-child', 'sess-parent'] });
    await controller.apply({ type: 'move', to: 'done', task: taskOf(1) }, env);
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).sessionId, 'sess-parent', 'a forward action never re-points the owner');
    await controller.linkPr(2, 33, env);
    assert.equal(taskOf(2).status, 'done');
    assert.equal(taskOf(2).prNumber, 33);
    assert.equal(taskOf(2).sessionId, 'sess-parent');
  });
});

describe('open-pr', () => {
  test('opens the task\'s PR through the seam, and tells a failure', async () => {
    await seed({ title: 'T' });
    const opened = [];
    const { env, calls } = envOf({ openPr: async (number) => { opened.push(number); return { ok: true }; } });
    await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(1) }, env);
    await controller.linkPr(1, 31, env);
    await controller.apply({ type: 'open-pr', task: taskOf(1) }, env);
    assert.deepEqual(opened, [31]);
    const failing = envOf({ openPr: async () => ({ ok: false, error: 'gh is not installed' }) });
    await controller.apply({ type: 'open-pr', task: taskOf(1) }, failing.env);
    assert.deepEqual(failing.calls.notices.at(-1), { text: 'gh is not installed', level: 'error' });
    assert.deepEqual(calls.notices, []);
  });
});

describe('intents and saved text', () => {  test('new, edit and link-pr hand back an intent and change nothing', async () => {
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
