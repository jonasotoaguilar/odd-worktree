'use strict';
// tasks-board T3/T10 (S4, S7, S8, S11, S12): `lib/tasks/tasks-controller.ts` — what a key of
// the board DOES to the shared document and to the agent.
//
// Contract under test: send puts the description in front of the agent and moves
// the task in the same step (and puts it back when the agent refuses it); every prompt
// it dispatches begins with the claim tag (D19) and nothing is written to the input. A
// BUSY agent is not supported at all (D22): `x` says so in one line and changes nothing —
// no claim, no journal write, no queue, no editor — because every mechanism that tried to
// hold a message for a busy agent lost the person's own text or delivered a card twice.
// The idle path keeps its tag, so a consumed text is still verified against the journal
// (D19). A task another session already took is never sent twice; an in-progress task is
// moved or closed only by its owner (or its `/warp` lineage for the FORWARD moves: to done
// and a linked PR, never back to backlog); and every move, delete and save goes through
// the one journal update.

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../../lib/tasks/tasks-board.ts');
const store = require('../../lib/tasks/tasks-board-store.ts');
const controller = require('../../lib/tasks/tasks-controller.ts');
const claims = require('../../lib/tasks/tasks-claim-tag.ts');

let dir;
let file;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-controller-'));
  file = path.join(dir, 'pi-tasks-board.json');
  claims.resetClaims();
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function envOf(overrides: any = {}) {
  // `paste` is the editor seam this design never had: it stays as a spy, so a test can
  // prove the board never writes the input.
  const calls = { sent: [], pasted: [], notices: [] };
  const sessionId = typeof overrides.sessionId === 'string' ? overrides.sessionId : 'sess-current';
  const env = {
    file,
    sessionId,
    sessionIds: sessionId === '' ? [] : [sessionId],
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
// D19/S6: what the board dispatches is the claim tag, a blank line, then the deep brief
// (tasks-brief S3), whose seed is the task's title and -- when it has one -- a blank line and
// its description. The tag is what this file pins; the brief's own words are pinned in
// `tools/tasks-brief.test.js`.
const claimOf = (id, sessionId = 'sess-current', startedAt = 1_700_000_000_000) => `[tasks #${id} - claim ${startedAt}-${sessionId.slice(0, 8)}]`;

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
  test('an idle agent gets the tagged deep brief and the task moves to in progress with this session', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { env, calls } = envOf();
    const result = await controller.apply({ type: 'send', task: taskOf(1) }, env);
    // D19: the text carries the claim it was produced for, so the board can verify it
    // again wherever the host lets it end up (a restored queue, a draft, a resumed send).
    // S3/S6: and its body is the deep brief, which carries both fields of the task — never
    // the description alone, and never the bare seed without the brief.
    assert.equal(calls.sent.length, 1);
    const [tag, blank, ...body] = calls.sent[0].split('\n');
    assert.equal(tag, claimOf(1));
    assert.equal(blank, '');
    // S11: below the tag is the card's OWN text — the title, a blank line and the description —
    // with nothing in front of it, then the separator and the brief.
    assert.ok(body.join('\n').startsWith('T\n\ndo the thing\n\n---\n\n'), calls.sent[0].slice(0, 160));
    assert.doesNotMatch(calls.sent[0], /# Proposal/, 'the task is stated once, under the tag');
    assert.match(calls.sent[0], /---\n\n\S/, 'and the brief follows it');
    assert.equal(result.close, true);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-current');
  });

  test('a task without a description sends its title', async () => {
    await seed({ title: 'Only title' });
    const { env, calls } = envOf();
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.equal(calls.sent[0].split('\n')[0], claimOf(1));
    // S11: the title alone, then the separator and the brief — the card's own text, unframed.
    assert.ok(calls.sent[0].split('\n').slice(2).join('\n').startsWith('Only title\n\n---\n\n'),
      calls.sent[0].slice(0, 160));
  });

  test('a sent card refuses an issue assignment and leaves the journal untouched (S6)', async () => {
    // Why the brief cites the issue in the work instead of pointing at the board: once `x` took
    // the card, the transition that assigns an issue refuses it, and nothing is written.
    await seed({ title: 'Unlinked' });
    const { env, calls } = envOf();
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.equal(taskOf(1).status, 'in_progress');
    const before = fs.readFileSync(file);
    const result = await controller.saveText(1, 'Unlinked', env, 38);
    assert.equal(result.ok, false);
    assert.deepEqual(calls.notices, [{ text: 'only a task in backlog can be edited', level: 'error' }]);
    assert.deepEqual(fs.readFileSync(file), before);
  });

  test('an assigned issue adds nothing to the dispatched text (S6, S11)', async () => {
    // S11: the issue lives in the panel only — no heading, no marker, no clause — so the two
    // bodies differ by their title and by nothing else.
    await seed({ title: 'Linked', issue: 77 }, { title: 'Unlinked' });
    const { env, calls } = envOf();
    await controller.apply({ type: 'send', task: taskOf(1) }, env);
    await controller.apply({ type: 'send', task: taskOf(2) }, env);
    const [linked, unlinked] = calls.sent;
    const below = (text, title) => text.split('\n').slice(2).join('\n').replace(title, 'TITLE');
    assert.equal(below(linked, 'Linked'), below(unlinked, 'Unlinked'), 'the issue changed no byte');
    assert.doesNotMatch(linked, /# Proposal|ISSUE #|## The issue/);
    assert.doesNotMatch(linked, /gh issue (view|create)/);
    assert.doesNotMatch(unlinked, /ISSUE #|## The issue/, 'no marker and no issue half on an unlinked card');
    assert.doesNotMatch(unlinked, /alt\+i/, 'no form is offered for a card that is already in progress');
    assert.match(unlinked, /ODD/, 'the brief it dispatches closes on the ODD');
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

  test('a busy agent gets one notice and nothing else: no claim, no queue, no paste, no journal write (D22)', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const { env, calls } = envOf({ isIdle: () => false });
    const before = fs.readFileSync(file, 'utf8');
    const result = await controller.apply({ type: 'send', task: taskOf(1) }, env);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the journal is byte-identical');
    const task = taskOf(1);
    assert.equal(task.status, 'backlog', 'the card stays in Backlog');
    assert.equal(task.sessionId, null, 'and nobody owns it');
    assert.equal(task.startedAt, null);
    assert.deepEqual(calls.sent, [], 'nothing is dispatched');
    assert.deepEqual(calls.pasted, [], 'the input is never touched');
    assert.deepEqual(calls.notices, [{ text: 'tasks: the agent is busy; press x again when it finishes', level: 'info' }]);
    assert.equal(result.close, undefined, 'the card stays open so the person can retry');
    assert.equal(result.board, undefined, 'and there is nothing to repaint');
  });

  test('once the agent is idle the same card sends, so the notice is a retry and not a refusal (D22)', async () => {
    await seed({ title: 'T', description: 'do the thing' });
    const busy = envOf({ isIdle: () => false });
    await controller.apply({ type: 'send', task: taskOf(1) }, busy.env);
    const idle = envOf();
    const result = await controller.apply({ type: 'send', task: taskOf(1) }, idle.env);
    assert.equal(idle.calls.sent.length, 1, 'the retry dispatches the card exactly once');
    assert.equal(idle.calls.sent[0].split('\n')[0], claimOf(1), 'the same tag, now delivered');
    assert.equal(result.close, true);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-current');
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

  test('another session moves an in-progress task by hand, and the record states the card it saw (S15)', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'owner', now: 5 }));
    const { env } = envOf({ sessionId: 'other', sessionIds: ['other'] });
    const answer = await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, env);
    assert.equal(answer.ok, true, answer.error);
    assert.equal(taskOf(1).status, 'backlog');
    assert.equal(taskOf(1).sessionId, null);
    const record = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1));
    assert.equal(record.op, 'update');
    assert.equal(record.set.status, 'backlog');
    assert.equal(record.when.status, 'in_progress');
    assert.equal(record.when.sessionId, 'owner');
  });

  test('a /warp descendant returns the owner\'s task by hand, and never takes the card over (S15)', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-parent', now: 5 }));
    const { env } = envOf({ sessionId: 'sess-child', sessionIds: ['sess-child', 'sess-parent'] });
    const answer = await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, env);
    assert.equal(answer.ok, true, answer.error);
    assert.equal(taskOf(1).status, 'backlog');
    assert.equal(taskOf(1).sessionId, null, 'the fork never becomes the owner of the card');
  });

  // S15/L2: the three manual moves are ANY session's, and each one is the key the footer
  // offers wherever it works.
  test('the three manual moves are any session\'s: in progress to backlog, in progress to done and backlog to in progress', async () => {
    await seed({ title: 'A' }, { title: 'B' }, { title: 'C' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'owner', now: 5 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 2, 'in_progress', { sessionId: 'owner', now: 6 }));
    const first = envOf({ sessionId: 'sess-one', sessionIds: ['sess-one'], now: () => 10 });
    const second = envOf({ sessionId: 'sess-two', sessionIds: ['sess-two'], now: () => 11 });
    const third = envOf({ sessionId: 'sess-three', sessionIds: ['sess-three'], now: () => 12 });
    assert.equal((await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, first.env)).ok, true);
    assert.equal(taskOf(1).status, 'backlog');
    assert.equal((await controller.apply({ type: 'move', to: 'done', task: taskOf(2) }, second.env)).ok, true);
    assert.equal(taskOf(2).status, 'done');
    assert.equal(taskOf(2).doneAt, 11);
    assert.equal((await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(3) }, third.env)).ok, true);
    assert.equal(taskOf(3).status, 'in_progress');
    assert.equal(taskOf(3).sessionId, 'sess-three');
    for (const { calls } of [first, second, third]) assert.deepEqual(calls.notices, [], 'no refusal is told');
  });

  test('a done task is moved by nobody, not even its owner: its one move is reopen (S16)', async () => {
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

  // S2/L2: in progress NAMES its owner, so a session that has no id yet cannot move a card
  // there: the refusal is the send path's own line, told once, and not one byte is written.
  test('a move to in progress without a session id writes nothing and tells one line', async () => {
    await seed({ title: 'T' });
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf({ sessionId: '' });
    const answer = await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(1) }, env);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the journal is byte-identical');
    assert.deepEqual(calls.notices, [{ text: 'tasks: this session has no id yet, so the task cannot be assigned to it', level: 'error' }]);
    assert.deepEqual(answer.board.tasks.map((task) => [task.id, task.status, task.sessionId, task.startedAt]), [[1, 'backlog', null, null]], 'the board comes back unchanged and nobody owns the card');
  });

  test('a move to backlog or to done needs no session and still applies', async () => {
    await seed({ title: 'A' }, { title: 'B' });
    await store.updateBoard(file, (current) => board.moveTask(current, 2, 'in_progress', { sessionId: 'sess-owner', now: 5 }));
    const { env, calls } = envOf({ sessionId: '' });
    assert.equal((await controller.apply({ type: 'move', to: 'done', task: taskOf(1) }, env)).ok, true);
    assert.equal(taskOf(1).status, 'done');
    assert.equal((await controller.apply({ type: 'move', to: 'backlog', task: taskOf(2) }, env)).ok, true);
    assert.equal(taskOf(2).status, 'backlog');
    assert.equal(taskOf(2).sessionId, null);
    assert.deepEqual(calls.notices, []);
  });
});

// S16/L3: `reopen` is the human's own word for the one move a done card has. It puts the
// card back in backlog, takes its session and its associated PR away, KEEPS the original
// date record and adds its own reopen stamp.
describe('reopen (S16)', () => {
  const doneByHand = async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-owner', now: 5 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'done', { sessionId: 'sess-owner', now: 6 }));
  };
  const lastRecord = () => JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1));

  test('reopen returns the card to backlog without its session or PR, and keeps the dates', async () => {
    await doneByHand();
    const { env, calls } = envOf({ now: () => 50 });
    const answer = await controller.apply({ type: 'reopen', task: taskOf(1) }, env);
    assert.equal(answer.ok, true, answer.error);
    const task = taskOf(1);
    assert.equal(task.status, 'backlog');
    assert.equal(task.sessionId, null);
    assert.equal(task.startedAt, null);
    assert.equal(task.prNumber, null);
    assert.equal(task.createdAt, 1, 'the creation is never erased');
    assert.equal(task.doneAt, 6, 'nor the close instant');
    assert.equal(task.reopenedAt, 50);
    assert.deepEqual(calls.notices, []);
    const record = lastRecord();
    assert.equal(record.op, 'update');
    assert.equal(record.set.reopenedAt, 50);
    assert.equal(record.when.status, 'done', 'the record states the done card it read');
  });

  test('a second reopen replaces reopenedAt and keeps both original instants', async () => {
    await doneByHand();
    const first = envOf({ now: () => 50 });
    await controller.apply({ type: 'reopen', task: taskOf(1) }, first.env);
    // Done again, by the manual moves, at a later instant.
    const again = envOf({ now: () => 60 });
    await controller.apply({ type: 'move', to: 'in_progress', task: taskOf(1) }, again.env);
    await controller.apply({ type: 'move', to: 'done', task: taskOf(1) }, again.env);
    assert.equal(taskOf(1).status, 'done');
    const third = envOf({ now: () => 70 });
    const answer = await controller.apply({ type: 'reopen', task: taskOf(1) }, third.env);
    assert.equal(answer.ok, true, answer.error);
    const task = taskOf(1);
    assert.equal(task.reopenedAt, 70, 'the newest instant, never a list');
    assert.equal(task.createdAt, 1);
    assert.equal(task.doneAt, 60);
    assert.equal(task.status, 'backlog');
  });

  // S16/D13: a reopen another session won the race with must refuse, never overwrite. The
  // rival's record lands between this reopen's read of the journal and its append, which is
  // exactly the interleaving the record's own `when` exists for.
  test('a reopen overtaken by another session is refused instead of overwriting it (S16)', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-owner', now: 5 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 31, 6, { sessionId: 'sess-owner' }));
    const rival = `${JSON.stringify({
      v: 1,
      op: 'update',
      token: 'rival-1',
      id: 1,
      set: { status: 'backlog', sessionId: null, startedAt: null, prNumber: null, reopenedAt: 40 },
      when: { status: 'done', sessionId: 'sess-owner', prNumber: 31, startedAt: 5 },
    })}\n`;
    let landed = false;
    const answer = await store.updateBoard(file, (current) => {
      if (!landed) {
        landed = true;
        fs.appendFileSync(file, rival);
      }
      return board.reopen(current, 1, { now: 50 });
    });
    assert.equal(answer.ok, false);
    assert.match(answer.error, /done/i);
    const task = taskOf(1);
    assert.equal(task.status, 'backlog');
    assert.equal(task.reopenedAt, 40, 'the reopen that landed first stands');
    assert.equal(task.doneAt, 6);
    // The losing record is in the append-only journal, and it applied to nothing.
    const attempted = fs.readFileSync(file, 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line))
      .filter((record) => record.op === 'update' && record.id === 1 && record.set !== undefined && record.set.reopenedAt === 50);
    assert.equal(attempted.length, 1);
    assert.equal(attempted[0].when.status, 'done');
    assert.equal(attempted[0].when.reopenedAt, null);
  });
});

// S15: only the MANUAL gate was relaxed. Every automatic path keeps its own reading, and
// these are the paths a key or a hook reaches without asking anybody.
describe('the automatic paths keep their rules (S15)', () => {
  const owned = async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-owner', now: 5 }));
  };

  test('a move written without the manual reading still needs the exact owner or its lineage', async () => {
    await owned();
    const before = fs.readFileSync(file, 'utf8');
    const back = await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'sess-stranger', now: 7 }));
    assert.equal(back.ok, false);
    assert.equal(back.error, 'only the session that owns this task can move it back to backlog');
    const forward = await store.updateBoard(file, (current) => board.moveTask(current, 1, 'done', { sessionId: 'sess-stranger', now: 8 }));
    assert.equal(forward.ok, false);
    assert.equal(forward.error, 'only the session that owns this task can move it');
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'a refusal appends nothing');
  });

  test('the PR capture still closes only the lineage\'s card', async () => {
    await owned();
    const bySession = envOf({ sessionIds: ['sess-stranger'] });
    await controller.onPullRequestCreated(31, bySession.env);
    assert.equal(bySession.calls.notices.length, 0, 'a session that owns nothing is silent');
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).prNumber, null);
    const claim = envOf({ sessionIds: ['sess-stranger'] });
    const answer = await controller.onPullRequestCreated(31, claim.env, { cards: [{ id: 1, startedAt: 5 }] });
    assert.equal(answer.board.tasks[0].status, 'in_progress');
    assert.match(claim.calls.notices[0].text, /no task was in progress for this session/);
    assert.equal(taskOf(1).prNumber, null, 'the snapshot of another session closes nothing');
  });

  test('linking a PR to an in-progress card still belongs to the owner or its lineage', async () => {
    await owned();
    const { env } = envOf({ sessionId: 'sess-stranger', sessionIds: ['sess-stranger'] });
    const answer = await controller.linkPr(1, 31, env);
    assert.equal(answer.ok, false);
    assert.equal(taskOf(1).prNumber, null);
    assert.equal(taskOf(1).status, 'in_progress');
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

  // L22: (as of the moment the command's result arrived) only. `observedAt` is captured
  // synchronously when the `gh pr create` result lands, and a card started after it is not
  // a candidate, however long the repository lookup takes.
  async function startAt(sessionId, times) {
    await seed(...times.map(() => ({ title: 'T' })));
    for (const [index, at] of times.entries()) {
      await store.updateBoard(file, (current) => board.moveTask(current, index + 1, 'in_progress', { sessionId, now: at }));
    }
  }

  test('the card that was already in progress when the result arrived still completes', async () => {
    await inProgress('sess-current', 'A');
    const { env, calls } = envOf({ sessionIds: ['sess-current'], now: () => 1_700_000_000_000 });
    await controller.onPullRequestCreated(12, env, { observedAt: 5 });
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).prNumber, 12);
    assert.match(calls.notices.at(-1).text, /PR #12/);
  });

  test('a card started after the result arrived is left alone, and the earlier one closes', async () => {
    await startAt('sess-current', [100, 300]);
    const { env } = envOf({ sessionIds: ['sess-current'], now: () => 400 });
    await controller.onPullRequestCreated(12, env, { observedAt: 200 });
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).prNumber, 12);
    assert.equal(taskOf(2).status, 'in_progress');
    assert.equal(taskOf(2).prNumber, null);
  });

  test('nothing eligible gets the guidance notice; no in-progress card at all stays silent', async () => {
    await startAt('sess-current', [300]);
    const { env, calls } = envOf({ sessionIds: ['sess-current'], now: () => 400 });
    await controller.onPullRequestCreated(12, env, { observedAt: 200 });
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).prNumber, null);
    assert.equal(calls.notices.length, 1);
    assert.equal(calls.notices[0].level, 'info');
    assert.match(calls.notices[0].text, /^PR #12 opened, but .*open \/tasks and press p on the right one$/);
    // A session with nothing in progress has nothing to be told about.
    const other = envOf({ sessionIds: ['sess-other'], now: () => 400 });
    await controller.onPullRequestCreated(13, other.env, { observedAt: 200 });
    assert.deepEqual(other.calls.notices, []);
    assert.equal(taskOf(1).status, 'in_progress');
  });
});

// L23: the capture decides from the board as it stood when the command's result ARRIVED,
// before the asynchronous repository lookup. The hook hands the controller that snapshot as
// `{ cards }`: the lineage's in-progress cards as `{ id, startedAt }` pairs.
describe('the arrival snapshot (L23)', () => {
  const startedAt = 5;
  async function inProgress(sessionId, ...titles) {
    await seed(...titles.map((title) => ({ title })));
    for (const task of store.readBoard(file).board.tasks) {
      await store.updateBoard(file, (current) => board.moveTask(current, task.id, 'in_progress', { sessionId, now: startedAt }));
    }
  }
  const lastRecord = () => JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1));

  test('pullRequestSnapshot reads the lineage\'s in-progress cards and nothing else', async () => {
    await inProgress('sess-current', 'A', 'B');
    await store.updateBoard(file, (current) => board.createTask(current, { title: 'Backlog' }, 1));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'done', { sessionId: 'sess-current', now: 6 }));
    const snapshot = controller.pullRequestSnapshot(file, ['sess-child', 'sess-current']);
    assert.equal(snapshot.ok, true);
    assert.deepEqual(snapshot.cards, [{ id: 2, startedAt }], 'the done card and a later backlog card are not in progress');
    const other = controller.pullRequestSnapshot(file, ['someone-else']);
    assert.deepEqual(other.cards, []);
  });

  test('an unreadable journal is an error the capture never guesses around', async () => {
    fs.writeFileSync(file, '{not a record}\n');
    const snapshot = controller.pullRequestSnapshot(file, ['sess-current']);
    assert.equal(snapshot.ok, false);
    assert.match(snapshot.error, /JSON|record|board/i);
  });

  test('two cards at arrival are ambiguous and close nothing, whatever the board looks like now', async () => {
    await inProgress('sess-current', 'A', 'B');
    // The owner returned the card the PR belongs to while the lookup ran: only #2 is left.
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'sess-current', now: 7 }));
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf({ sessionIds: ['sess-current'], now: () => 8 });
    await controller.onPullRequestCreated(12, env, { cards: [{ id: 1, startedAt }, { id: 2, startedAt }] });
    assert.deepEqual(calls.notices, [{
      text: 'PR #12 opened, but this session has several tasks in progress: open /tasks and press p on the right one',
      level: 'info',
    }]);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the capture appended nothing');
    assert.equal(taskOf(2).status, 'in_progress');
    assert.equal(taskOf(2).prNumber, null);
  });

  test('one claim still in progress closes and its journal record carries the exact claim', async () => {
    await inProgress('sess-current', 'A');
    const { env, calls } = envOf({ sessionIds: ['sess-current'], now: () => 8 });
    await controller.onPullRequestCreated(12, env, { cards: [{ id: 1, startedAt }] });
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).prNumber, 12);
    assert.match(calls.notices.at(-1).text, /PR #12/);
    const record = lastRecord();
    assert.equal(record.op, 'update');
    // The journal's own condition states what the capture closed: a record that loses the
    // race against a re-send (a new `startedAt`) is a no-op, not the next card's PR.
    assert.equal(record.when.startedAt, startedAt);
    assert.equal(record.when.status, 'in_progress');
    assert.equal(record.when.sessionId, 'sess-current');
    assert.equal(record.when.prNumber, null);
    assert.equal('startedAt' in record.set, false, 'the claim is the condition, not something the completion rewrites');
  });

  test('a claim re-sent while the lookup ran is refused with the guidance, and nothing appends', async () => {
    await inProgress('sess-current', 'A');
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'sess-current', now: 7 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-current', now: 8 }));
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf({ sessionIds: ['sess-current'], now: () => 9 });
    await controller.onPullRequestCreated(12, env, { cards: [{ id: 1, startedAt }] });
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the stale claim appends nothing');
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).prNumber, null);
    assert.equal(calls.notices.length, 1);
    assert.equal(calls.notices[0].level, 'info');
    assert.equal(calls.notices[0].text, 'PR #12 opened, but no task was in progress for this session when its result arrived: open /tasks and press p on the right one');
  });

  test('an empty snapshot is silent and writes nothing', async () => {
    await inProgress('someone-else', 'A');
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf({ sessionIds: ['sess-current'], now: () => 8 });
    await controller.onPullRequestCreated(12, env, { cards: [] });
    assert.deepEqual(calls.notices, []);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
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

  // S8: a done card that has NO PR takes one from ANY session — the owner, a stranger
  // and a session with no lineage at all are the same — and the record replaces ONLY
  // `prNumber`: the close instant and the session stay exactly as they were.
  test('a done card with no PR takes one from another session, without re-closing it (S8)', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-owner', now: 5 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'done', { sessionId: 'sess-owner', now: 6 }));
    const { env, calls } = envOf({ sessionId: 'sess-stranger', sessionIds: ['sess-stranger'] });
    const answer = await controller.linkPr(1, 41, env);
    assert.equal(answer.ok, true);
    const task = taskOf(1);
    assert.equal(task.status, 'done');
    assert.equal(task.prNumber, 41);
    assert.equal(task.doneAt, 6, 'the close instant is not rewritten');
    assert.equal(task.sessionId, 'sess-owner', 'and no session is re-pointed');
    assert.deepEqual(calls.notices, []);
    const record = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1));
    assert.equal(record.op, 'update');
    assert.equal(record.id, 1);
    assert.deepEqual(record.set, { prNumber: 41 });
    // The record states what it replaced, so an overtaken link is a no-op.
    assert.deepEqual(record.when, { status: 'done', sessionId: 'sess-owner', prNumber: null, startedAt: 5 });
  });

  test('a done card that already has a PR is refused with a sentence and appends nothing (S8)', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-owner', now: 5 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 31, 6, { sessionId: 'sess-owner' }));
    const before = fs.readFileSync(file, 'utf8');
    const { env, calls } = envOf({ sessionId: 'sess-stranger', sessionIds: ['sess-stranger'] });
    const answer = await controller.linkPr(1, 32, env);
    assert.equal(answer.ok, false);
    assert.deepEqual(calls.notices, [{ text: 'this task is done and already has a pull request, so no other one is linked', level: 'error' }]);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the stored board is unchanged');
    assert.equal(taskOf(1).prNumber, 31);
    assert.equal(taskOf(1).status, 'done');
  });

  // S8/D13: a link another session won the race with must refuse, never overwrite.
  // The rival's record lands between this link's read of the journal and its append,
  // which is exactly the interleaving the record's own `when` exists for.
  test('a link overtaken by another session is refused instead of overwriting it (S8)', async () => {
    await seed({ title: 'T' });
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'sess-owner', now: 5 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'done', { sessionId: 'sess-owner', now: 6 }));
    const rival = `${JSON.stringify({ v: 1, op: 'update', token: 'rival-1', id: 1, set: { prNumber: 99 }, when: { status: 'done', prNumber: null } })}\n`;
    let landed = false;
    const answer = await store.updateBoard(file, (current) => {
      if (!landed) {
        landed = true;
        fs.appendFileSync(file, rival);
      }
      return board.linkPr(current, 1, 41, 1_700_000_000_000, { sessionIds: ['sess-stranger'] });
    });
    assert.equal(answer.ok, false);
    assert.equal(answer.error, 'this task is done and already has a pull request, so no other one is linked');
    const task = taskOf(1);
    assert.equal(task.prNumber, 99, 'the link that landed first stands');
    assert.equal(task.doneAt, 6);
    // The journal is append-only, so the losing record is there — and it applied to
    // nothing, because its own condition states the `prNumber: null` it wanted to replace.
    const attempted = fs.readFileSync(file, 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line))
      .filter((record) => record.op === 'update' && record.id === 1 && record.set !== undefined && record.set.prNumber === 41);
    assert.equal(attempted.length, 1);
    assert.equal(attempted[0].when.prNumber, null);
    assert.equal(attempted[0].when.status, 'done');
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

describe('open-issue', () => {
  test('opens the task\'s issue through the seam, and tells a failure', async () => {
    await seed({ title: 'T', issue: 44 });
    const opened = [];
    const { env, calls } = envOf({ openIssue: async (number) => { opened.push(number); return { ok: true }; } });
    const answer = await controller.apply({ type: 'open-issue', task: taskOf(1) }, env);
    assert.deepEqual(answer, {}, 'opening a browser changes the board not at all');
    assert.deepEqual(opened, [44]);
    const failing = envOf({ openIssue: async () => ({ ok: false, error: 'gh is not installed' }) });
    await controller.apply({ type: 'open-issue', task: taskOf(1) }, failing.env);
    assert.deepEqual(failing.calls.notices.at(-1), { text: 'gh is not installed', level: 'error' });
    assert.deepEqual(calls.notices, []);
    assert.equal(store.readBoard(file).board.tasks[0].issue, 44, 'and the card keeps its issue');
  });

  test('a host with no browser seam reports the refusal instead of throwing', async () => {
    await seed({ title: 'T', issue: 44 });
    const { env, calls } = envOf();
    const answer = await controller.apply({ type: 'open-issue', task: taskOf(1) }, env);
    assert.deepEqual(answer, {});
    assert.deepEqual(calls.notices, [{ text: 'tasks: this host cannot open an issue', level: 'error' }]);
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

// S10/S11: the RELATED ISSUE travels BESIDE the one title-and-description text, never
// inside it. `saveText` takes it as its own argument: a number assigns, `null` clears, and
// no argument leaves whatever the card has alone.
describe('the related issue (S10, S11)', () => {
  test('the text format carries no issue: a title and a description, nothing more', () => {
    assert.deepEqual(controller.parseTaskText('#6 Broken pane\n\nSteps to reproduce'), {
      title: '#6 Broken pane', description: 'Steps to reproduce',
    });
    assert.equal(controller.taskText({ title: 'A', description: 'body', issue: 6 }), 'A\n\nbody');
  });

  test('saveText creates a task that records the issue it was given', async () => {
    const { env } = envOf();
    const result = await controller.saveText(null, 'Fix login\n\nbody', env, 12);
    assert.equal(result.ok, true);
    assert.equal(result.board.tasks[0].issue, 12);
    assert.equal(result.board.tasks[0].title, 'Fix login');
    assert.equal(result.board.tasks[0].description, 'body');
  });

  test('saveText creates no issue field when the form named none', async () => {
    const { env } = envOf();
    await controller.saveText(null, 'Fix login', env, null);
    assert.equal('issue' in taskOf(1), false);
  });

  test('saveText assigns on backlog, clears with null, and leaves it alone when it says nothing', async () => {
    await seed({ title: 'T' });
    const { env } = envOf();
    await controller.saveText(1, 'T', env, 9);
    assert.equal(taskOf(1).issue, 9);
    // An edit that does not speak about the issue keeps it.
    await controller.saveText(1, 'T renamed', env);
    assert.equal(taskOf(1).issue, 9);
    assert.equal(taskOf(1).title, 'T renamed');
    await controller.saveText(1, 'T renamed', env, null);
    assert.equal(taskOf(1).issue, null);
  });

  test('an assignment is refused once the card left backlog, and nothing is written', async () => {
    await seed({ title: 'T' });
    const { env, calls } = envOf();
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 's', now: 5 }));
    const before = fs.readFileSync(file, 'utf8');
    const result = await controller.saveText(1, 'T', env, 9);
    assert.equal(result.ok, false);
    assert.match(calls.notices.at(-1).text, /backlog/);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the journal is byte-identical');
    assert.equal('issue' in taskOf(1), false);
  });
});

// S3/S5: `saveText` takes the mark as its own fifth argument beside the text and the related
// issue. A create stores it, and so does an edit — which is also the one transition that takes it
// away again, because the card's edit view is where the human unassigns it.
describe('a task that must create its issue (S3)', () => {
  test('saveText creates a task that carries the mark', async () => {
    const { env } = envOf();
    const result = await controller.saveText(null, 'Fix login\n\nbody', env, undefined, true);
    assert.equal(result.ok, true);
    assert.equal(result.board.tasks[0].createIssue, true);
    assert.equal(result.board.tasks[0].title, 'Fix login');
    assert.equal('issue' in result.board.tasks[0], false);
  });

  test('a create that does not name the mark carries no createIssue field', async () => {
    const { env } = envOf();
    await controller.saveText(null, 'Fix login', env, null, false);
    assert.equal('createIssue' in taskOf(1), false);
    await controller.saveText(null, 'Second', env);
    assert.equal('createIssue' in taskOf(2), false);
  });

  test('a create that names an issue AND the mark never stores both (S7)', async () => {
    const { env } = envOf();
    const result = await controller.saveText(null, 'Fix login', env, 15, true);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.board.tasks[0].issue, 15);
    assert.equal('createIssue' in result.board.tasks[0], false, 'the model decides the pair, once');
  });

  test('an edit sets the mark or takes it away, and one that says nothing leaves it alone (S5)', async () => {
    const { env } = envOf();
    await controller.saveText(null, 'Fix login', env, undefined, true);
    // S5: the human's ask — editing a marked card takes the mark away ("unasignar").
    await controller.saveText(1, 'Renamed', env, undefined, false);
    assert.equal(taskOf(1).title, 'Renamed');
    assert.equal('createIssue' in taskOf(1), false, 'the mark is gone, not `false`');
    await controller.saveText(1, 'Renamed again', env, undefined, true);
    assert.equal(taskOf(1).createIssue, true);
    // No argument at all speaks about nothing, exactly as the issue argument already did.
    await controller.saveText(1, 'Renamed twice', env);
    assert.equal(taskOf(1).createIssue, true, 'an edit that says nothing keeps the mark');
    assert.equal(taskOf(1).title, 'Renamed twice');
  });

  // S5/S7: the pair's other direction, and the one the verifier saw refused: a card that holds an
  // issue is edited to clear it and create its own, and what the journal gives back is a card that
  // creates its issue. The controller only writes; the board decides the pair.
  test('an edit clears the issue and sets the mark, so the card creates its issue (S5, S7)', async () => {
    const { env } = envOf();
    await controller.saveText(null, 'Fix login', env, 15);
    assert.equal(taskOf(1).issue, 15);
    const result = await controller.saveText(1, 'Fix login again', env, null, true);
    assert.equal(result.ok, true, result.error);
    assert.equal(taskOf(1).createIssue, true);
    assert.equal(taskOf(1).issue, null, 'a card that creates its own relates none');
    assert.equal(taskOf(1).title, 'Fix login again');
  });
});
