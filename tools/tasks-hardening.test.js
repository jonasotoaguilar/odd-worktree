'use strict';
// tasks-board hardening (verifier findings 1-8): races between sessions, a damaged
// board, a false completion and misleading labels. One case per defect the
// independent verification reproduced against the first implementation.

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const board = require('../lib/tasks-board.js');
const store = require('../lib/tasks-board-store.js');
const controller = require('../lib/tasks-controller.js');
const { pullRequestNumberFromResult } = require('../lib/tasks-pr-capture.js');
const { createTasksView } = require('../lib/tasks-view.js');

let dir;
let file;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-hardening-'));
  file = path.join(dir, store.BOARD_FILE_NAME);
  controller.clearPendingSend();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const T0 = 1_700_000_000_000;
const add = (title, description) => (current) => board.createTask(current, { title, description }, T0);
const taskOf = (id, from = file) => store.readBoard(from).board.tasks.find((task) => task.id === id);

// The host seams a key needs, named `e` so no fixture reads like an environment file.
function mkEnv(overrides = {}) {
  const calls = { sent: [], pasted: [], notices: [] };
  const e = {
    file,
    sessionId: 'sess-current',
    sessionIds: ['sess-current'],
    isIdle: () => true,
    send: (text) => { calls.sent.push(text); },
    paste: (text) => { calls.pasted.push(text); },
    notify: (text, level) => { calls.notices.push({ text, level }); },
    now: () => T0 + 50,
    ...overrides,
  };
  return { e, calls };
}

// The other session lands a record right after ours, the way a process suspended
// between two adjacent statements looks from here.
async function withForeignWriteAfterOurAppend(t, record) {
  const original = fs.appendFileSync;
  let injected = false;
  t.mock.method(fs, 'appendFileSync', (target, payload, options) => {
    const wrote = original(target, payload, options);
    if (!injected) {
      injected = true;
      original(target, `${JSON.stringify(record)}\n`, options);
    }
    return wrote;
  });
  return () => t.mock.restoreAll();
}

describe('the shared journal', () => {
  test('two sessions editing different tasks both keep their change', async () => {
    await store.updateBoard(file, add('A'));
    await store.updateBoard(file, add('B'));
    await Promise.all([
      store.updateBoard(file, (current) => board.editTask(current, 1, { title: 'A2' })),
      store.updateBoard(file, (current) => board.moveTask(current, 2, 'in_progress', { sessionId: 's', now: T0 })),
    ]);
    assert.equal(taskOf(1).title, 'A2');
    assert.equal(taskOf(2).status, 'in_progress');
    assert.equal(taskOf(2).sessionId, 's');
    assert.deepEqual(store.readBoard(file).board.tasks.map((task) => task.id), [1, 2]);
  });

  test('a writer whose mutate refuses appends nothing while another writer\'s line still lands', async () => {
    await store.updateBoard(file, add('A'));
    const before = fs.readFileSync(file, 'utf8');
    const [refused, landed] = await Promise.all([
      store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: '', now: T0 })),
      store.updateBoard(file, (current) => board.editTask(current, 1, { title: 'A2' })),
    ]);
    assert.equal(refused.ok, false);
    assert.equal(landed.ok, true);
    const appended = fs.readFileSync(file, 'utf8').slice(before.length);
    const lines = appended.split('\n').filter((line) => line !== '');
    assert.equal(lines.length, 1, 'exactly the one accepted record, and no refusal');
    assert.equal(JSON.parse(lines[0]).op, 'update');
    assert.deepEqual(JSON.parse(lines[0]).set, { title: 'A2' });
    assert.equal(taskOf(1).title, 'A2');
    assert.equal(taskOf(1).status, 'backlog');
  });
});

describe('finding 6: a damaged board is never overwritten', () => {
  test('a nextId that does not clear the highest id, or a duplicate id, is refused', () => {
    const task = (id) => ({ id, title: 't', status: 'backlog', sessionId: null, prNumber: null, createdAt: 1, startedAt: null, doneAt: null });
    const doc = (nextId, tasks) => JSON.stringify({ version: 1, rev: 0, nextId, tasks });
    assert.equal(board.parseBoard(doc(1, [task(1)])).ok, false);
    assert.equal(board.parseBoard(doc(3, [task(1), task(1)])).ok, false);
    assert.equal(board.parseBoard(doc(2, [task(1)])).ok, true);
  });
});

describe('finding 7: a stale key never undoes what another session did', () => {
  test('a move pressed on a backlog card is refused once the task is done', async () => {
    await store.updateBoard(file, add('A'));
    const stale = taskOf(1);
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'owner', now: T0 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 17, T0 + 1, { sessionId: 'owner' }));
    const { e, calls } = mkEnv();
    await controller.apply({ type: 'move', to: 'in_progress', task: stale }, e);
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).prNumber, 17);
    assert.equal(taskOf(1).doneAt, T0 + 1);
    assert.equal(calls.notices.at(-1).level, 'error');
  });

  test('a move pressed on a card whose owner is another session is refused', async () => {
    await store.updateBoard(file, add('A'));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'owner', now: 5 }));
    const stale = taskOf(1);
    await controller.apply({ type: 'move', to: 'done', task: stale }, mkEnv({ sessionId: 'sess-other', sessionIds: ['sess-other'] }).e);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'owner');
  });
});

describe('finding 4: sending', () => {
  test('the agent gets the FRESH description, not the card\'s', async () => {
    await store.updateBoard(file, add('T', 'old text'));
    const stale = taskOf(1);
    await store.updateBoard(file, (current) => board.editTask(current, 1, { title: 'T', description: 'new text' }));
    const { e, calls } = mkEnv();
    await controller.apply({ type: 'send', task: stale }, e);
    assert.deepEqual(calls.sent, ['new text']);
  });

  test('a failed send puts the task back only while it is still the one this send took', async () => {
    await store.updateBoard(file, add('T'));
    const { e } = mkEnv({
      send: () => {
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('sess-current', 'sess-other'));
        throw new Error('boom');
      },
    });
    await controller.apply({ type: 'send', task: taskOf(1) }, e);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-other');
  });

  test('a pasted task belongs to its clone: a busy send claims its own card and never another board\'s', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const other = path.join(dir, 'other-board.json');
    await store.updateBoard(other, add('Unrelated', 'do it'));
    await controller.apply({ type: 'send', task: taskOf(1) }, mkEnv({ isIdle: () => false }).e);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-current');
    assert.equal(taskOf(1, other).status, 'backlog', 'the other clone is untouched');
  });
});

describe('finding 3: a session listing never erases an owner', () => {
  test('only the pairs the listing started from are released', async () => {
    await store.updateBoard(file, add('A'));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'ghost', now: 5 }));
    const candidates = [{ id: 1, sessionId: 'ghost', status: 'in_progress', startedAt: 5, at: 6 }];
    // Its owner closes it with a PR after the listing started: the card that is now
    // done is not the in-progress card the listing read.
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 4, 6, { sessionId: 'ghost' }));
    await controller.releaseGone(mkEnv().e, () => false, candidates);
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).sessionId, 'ghost');
    // The pair it DOES read is released.
    await controller.releaseGone(mkEnv().e, () => false, [{ id: 1, sessionId: 'ghost', status: 'done', startedAt: 5, at: 6 }]);
    assert.equal(taskOf(1).sessionId, null);
    assert.equal(taskOf(1).prNumber, 4);
  });
});

describe('finding 5: PR capture', () => {
  const create = (command, text, isError = false) => pullRequestNumberFromResult({ command, text, isError });

  test('the create must be the LAST command and nothing may follow the URL', () => {
    assert.equal(create('git push && gh pr create --fill', 'Creating...\nhttps://github.com/o/r/pull/7\n'), 7);
    assert.equal(create('false && gh pr create; echo https://github.com/o/r/pull/42', 'https://github.com/o/r/pull/42\n'), null);
    assert.equal(create('gh pr create --fill; gh pr view 5', 'https://github.com/o/r/pull/9\nhttps://github.com/o/r/pull/5\n'), null);
    assert.equal(create('if false; then gh pr create; fi', ''), null);
  });

  test('the number must be a pull request URL ending its own line', () => {
    assert.equal(create('gh pr create', 'see docs/api/pull/12suffix\n'), null);
    assert.equal(create('gh pr create', 'https://github.com/o/r/pull/12suffix\n'), null);
    assert.equal(create('gh pr create', 'https://github.com/o/r/pull/12\n'), 12);
    assert.equal(create('gh pr create', 'https://github.com/o/r/pull/12\r\n'), 12);
  });
});

describe('findings 2 and 8: the card', () => {
  const strip = (v) => String(v).replace(/\x1b\[[0-9;]*m/g, '');
  const wide = (text) => [...text].reduce((n, ch) => n + (/[　-鿿]/.test(ch) ? 2 : 1), 0);
  const helpers = {
    visibleWidth: (t) => wide(strip(t)),
    truncateToWidth: (t, w, e = '…') => {
      let out = '';
      let n = 0;
      for (const ch of String(t)) {
        const cost = wide(ch);
        if (n + cost > w - 1) return `${out}${e}`;
        out += ch;
        n += cost;
      }
      return out;
    },
    matchesKey: (d, n) => d === n,
    isKeyRelease: () => false,
  };
  const theme = { fg: (_r, t) => String(t), bg: (_r, t) => String(t), bold: (t) => String(t) };
  const sample = () => {
    let b = board.createTask(board.emptyBoard(), { title: 'One' }, 1).board;
    b = board.createTask(b, { title: 'Two' }, 2).board;
    return b;
  };

  test('a delete confirmation dies with its task: the next card is never deleted by the same y', () => {
    const actions = [];
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: sample(), onAction: (a) => actions.push(a) });
    view.handleInput('d');
    view.setBoard(board.deleteTask(sample(), 1).board);
    view.handleInput('y');
    assert.deepEqual(actions, []);
  });

  test('a delete confirmation still deletes its own task after a refresh that keeps it', () => {
    const actions = [];
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: sample(), onAction: (a) => actions.push(a) });
    view.handleInput('d');
    view.setBoard(board.createTask(sample(), { title: 'Three' }, 3).board);
    view.handleInput('y');
    assert.equal(actions[0].task.id, 1);
  });

  test('without a session id the footer does not offer send or a move to in progress', () => {
    let b = sample();
    b = board.moveTask(b, 2, 'in_progress', { sessionId: 's', now: 9 }).board;
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: b, canAssign: false });
    const footer = (v) => {
      const lines = v.render(170).map(strip);
      return lines[lines.length - 2];
    };
    assert.doesNotMatch(footer(view), /x send|> in progress/);
    view.handleInput('right');
    assert.doesNotMatch(footer(view), /< backlog|> done|p pr/);
  });

  test('a wide-character session name is clamped by width and still shown beside the PR', () => {
    let b = board.createTask(board.emptyBoard(), { title: 'T' }, 1).board;
    b = board.moveTask(b, 1, 'in_progress', { sessionId: 's', now: 2 }).board;
    b = board.linkPr(b, 1, 19, 3, { sessionId: 's' }).board;
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: b, sessionOf: (id) => ({ id, name: '漢'.repeat(20) }) });
    const text = view.render(110).map(strip).join('\n');
    assert.match(text, /漢+… · PR #19/);
    for (const line of view.render(110)) assert.equal(helpers.visibleWidth(line), 110);
  });
});

describe('re-verification round 2', () => {
  // A missing capture is recoverable with `p`; a FALSE one marks a task done for a
  // PR nobody opened. So every ambiguous shape answers null, deliberately.
  test('2>&1 is accepted; a piped create, a skipped create and a continued || are not', () => {
    const url = 'https://github.com/o/r/pull/51\n';
    const create = (command, text = url) => pullRequestNumberFromResult({ command, text, isError: false });
    assert.equal(create('gh pr create --fill 2>&1'), 51);
    assert.equal(create('gh pr create --fill | tee capture.txt'), null, 'a piped create is a miss, not a false close');
    assert.equal(create("printf '%s\\n' https://github.com/o/r/pull/53 || gh pr create --fill"), null);
    assert.equal(create('true || gh pr create --fill'), null);
    assert.equal(create('gh pr view 41 --json url --jq .url > existing-url; false && gh pr create --fill; tee pr.log < existing-url', 'https://github.com/o/r/pull/41\n'), null, 'an old URL proves nothing');
    assert.equal(create('gh pr view 41 --json url --jq .url && true |\\\n| gh pr create --fill', 'https://github.com/o/r/pull/41\n'), null, 'a continued || is still ||');
  });

  test('usage and a failed background create cannot capture an earlier URL', () => {
    const url = 'https://github.com/demo/repo/pull/41\n';
    for (const [command, suffix] of [
      ['cat existing-url; gh pr create --fill --help', 'Usage: gh pr create [flags]\n'],
      ['cat existing-url; gh pr create --fill 2>&1 &', 'Please run: gh auth login\n'],
      ['gh pr create --fill -h', 'Usage\n'],
    ]) {
      assert.equal(pullRequestNumberFromResult({ command, text: url + suffix, isError: false }), null, command);
    }
    assert.equal(pullRequestNumberFromResult({ command: 'gh pr create --fill', text: url, isError: false }), 41);
  });

  test('a busy send claims the card, so an edit after the paste is refused and the pasted text stands', async () => {
    await store.updateBoard(file, add('Before', 'same instructions'));
    const { e, calls } = mkEnv({ isIdle: () => false });
    await controller.apply({ type: 'send', task: taskOf(1) }, e);
    assert.deepEqual(calls.pasted, ['same instructions']);
    await controller.saveText(1, 'After\n\nsame instructions', e);
    assert.equal(taskOf(1).title, 'Before', 'the card is in progress now, so it cannot be edited');
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, e.sessionId);
    assert.equal(calls.notices.at(-1).level, 'error');
  });

  test('a busy send pastes the FRESH description and claims the card before it does', async () => {
    await store.updateBoard(file, add('T', 'old text'));
    const stale = taskOf(1);
    await store.updateBoard(file, (current) => board.editTask(current, 1, { title: 'T', description: 'new text' }));
    const { e, calls } = mkEnv({ isIdle: () => false });
    await controller.apply({ type: 'send', task: stale }, e);
    assert.deepEqual(calls.pasted, ['new text']);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, e.sessionId);
  });
});

describe('re-verification round 2: the card', () => {
  const strip = (v) => String(v).replace(/\x1b\[[0-9;]*m/g, '');
  const isWide = (ch) => /[⚡　-鿿]/.test(ch);
  const helpers = {
    visibleWidth: (t) => [...strip(t)].reduce((n, ch) => n + (isWide(ch) ? 2 : 1), 0),
    truncateToWidth: (t, w, e = '…') => {
      let out = '';
      let n = 0;
      for (const ch of String(t)) {
        const cost = isWide(ch) ? 2 : 1;
        if (n + cost > w - 1) return `${out}${e}`;
        out += ch;
        n += cost;
      }
      return out;
    },
    matchesKey: (d, n) => d === n,
    isKeyRelease: () => false,
  };
  const theme = { fg: (_r, t) => String(t), bg: (_r, t) => String(t), bold: (t) => String(t) };
  const footer = (view) => {
    const lines = view.render(170).map(strip);
    return lines[lines.length - 2];
  };

  test('without a session id: in progress keeps no move at all, done offers no "< in progress"', () => {
    let b = board.createTask(board.emptyBoard(), { title: 'A' }, 1).board;
    b = board.createTask(b, { title: 'B' }, 2).board;
    b = board.moveTask(b, 1, 'in_progress', { sessionId: 's', now: 3 }).board;
    b = board.moveTask(b, 2, 'in_progress', { sessionId: 's', now: 4 }).board;
    b = board.linkPr(b, 2, 5, 5, { sessionId: 's' }).board;
    const actions = [];
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: b, canAssign: false, onAction: (a) => actions.push(a) });
    view.handleInput('right');
    assert.doesNotMatch(footer(view), /> done|< backlog|p pr/);
    view.handleInput('right');
    assert.doesNotMatch(footer(view), /< in progress/);
    view.handleInput('left');
    view.handleInput('>');
    view.handleInput('<');
    view.handleInput('p');
    assert.deepEqual(actions, []);
  });

  test('the owner of an in-progress card keeps every ownership key', () => {
    let b = board.createTask(board.emptyBoard(), { title: 'A' }, 1).board;
    b = board.moveTask(b, 1, 'in_progress', { sessionId: 's', now: 3 }).board;
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: b, sessionId: 's', sessionIds: ['s'] });
    view.handleInput('right');
    assert.match(footer(view), /< backlog/);
    assert.match(footer(view), /> done/);
    assert.match(footer(view), /p pr/);
    assert.doesNotMatch(footer(view), /c claim/);
  });

  test('a long emoji name measured as two cells still leaves room for the PR', () => {
    let b = board.createTask(board.emptyBoard(), { title: 'T' }, 1).board;
    b = board.moveTask(b, 1, 'in_progress', { sessionId: 's', now: 2 }).board;
    b = board.linkPr(b, 1, 19, 3, { sessionId: 's' }).board;
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: b, sessionOf: (id) => ({ id, name: '⚡'.repeat(30) }) });
    const text = view.render(110).map(strip).join('\n');
    assert.match(text, /PR #19/);
    for (const line of view.render(110)) assert.equal(helpers.visibleWidth(line), 110);
  });
});

describe('final gate: the journal never lets two sessions claim one change', () => {
  test('sixteen simultaneous creates all keep their own task, with distinct ids', async () => {
    const results = await Promise.all(Array.from({ length: 16 }, (_, index) => store.updateBoard(
      file,
      (current) => board.createTask(current, { title: `T${index}` }, T0 + index),
    )));
    assert.ok(results.every((result) => result.ok), 'every create is acknowledged');
    const saved = store.readBoard(file).board.tasks;
    assert.equal(saved.length, 16, 'and every task is in the folded board');
    assert.equal(new Set(saved.map((task) => task.id)).size, 16, 'under a distinct id');
    assert.equal(new Set(saved.map((task) => task.title)).size, 16);
  });

  test('an update that APPLIED stays applied when a later write wins, and nothing is lost', async (t) => {
    await store.updateBoard(file, add('A'));
    const original = fs.appendFileSync;
    let injected = false;
    // The other session lands its own edit right after ours. Both records applied, so
    // the last one is the state — and ours must still be in the journal, not replayed
    // away as if it had never happened.
    t.mock.method(fs, 'appendFileSync', (target, payload, options) => {
      const wrote = original(target, payload, options);
      if (!injected) {
        injected = true;
        const shadow = { v: 1, op: 'update', token: 'other:1', id: 1, set: { title: 'Other session' }, when: { title: 'Mine' } };
        original(target, `${JSON.stringify(shadow)}\n`, options);
      }
      return wrote;
    });
    const result = await store.updateBoard(file, (current) => board.editTask(current, 1, { title: 'Mine', description: '' }));
    t.mock.restoreAll();
    assert.equal(result.ok, true);
    assert.equal(taskOf(1).title, 'Other session', 'the later edit is the state');
    assert.equal(store.readBoard(file).board.rev, 3, 'and both records are in the journal');
  });

  test('an update that never applied is replayed against the fresh board', async () => {
    await store.updateBoard(file, add('A'));
    const stale = taskOf(1);
    // Another session completes the task between the card and the key.
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'owner', now: T0 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 5, T0 + 1, { sessionId: 'owner' }));
    const result = await controller.apply({ type: 'move', to: 'in_progress', task: stale }, mkEnv().e);
    assert.equal(result.board.tasks[0].status, 'done', 'the fresh board is what answers');
    assert.equal(taskOf(1).prNumber, 5);
  });

  test('two sessions sending the same card reach the agent exactly once', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const card = taskOf(1);
    const first = mkEnv({ sessionId: 'sess-a', sessionIds: ['sess-a'] });
    const second = mkEnv({ sessionId: 'sess-b', sessionIds: ['sess-b'] });
    await Promise.all([
      controller.apply({ type: 'send', task: card }, first.e),
      controller.apply({ type: 'send', task: card }, second.e),
    ]);
    assert.equal(first.calls.sent.length + second.calls.sent.length, 1, 'one prompt, one owner');
    assert.equal(taskOf(1).status, 'in_progress');
  });

  test('a paused move cannot undo a completion another session already acknowledged', async () => {
    await store.updateBoard(file, add('A'));
    const stale = taskOf(1);
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'owner', now: T0 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 17, T0 + 1, { sessionId: 'owner' }));
    await controller.apply({ type: 'move', to: 'in_progress', task: stale }, mkEnv().e);
    const task = taskOf(1);
    assert.equal(task.status, 'done');
    assert.equal(task.prNumber, 17);
    assert.equal(task.doneAt, T0 + 1);
  });

  test('a paused deleted-session release cannot clear a newer owner and its PR', async () => {
    await store.updateBoard(file, add('A'));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'ghost', now: 5 }));
    const candidates = [{ id: 1, sessionId: 'ghost', status: 'in_progress', startedAt: 5, at: 6 }];
    // The owner returns it to backlog and another session sends it again while the
    // release is on its way: a newer owner, under a card the listing never saw.
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'backlog', { sessionId: 'ghost', now: 7 }));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'live', now: 8 }));
    await controller.releaseGone(mkEnv().e, () => false, candidates);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'live');
  });
});

describe('round 7: the prompt follows the card that is actually ours', () => {
  test('a card deleted between the claim and the prompt sends nothing', async (t) => {
    await store.updateBoard(file, add('T', 'do it'));
    const restore = await withForeignWriteAfterOurAppend(t, { v: 1, op: 'delete', token: 'other:1', id: 1, when: { title: 'T' } });
    const { e, calls } = mkEnv();
    await controller.apply({ type: 'send', task: taskOf(1) }, e);
    restore();
    assert.deepEqual(calls.sent, [], 'the agent receives no ghost task');
    assert.equal(calls.notices.at(-1).level, 'error');
    assert.equal(store.readBoard(file).board.tasks.length, 0);
  });

  test('a card reassigned between the claim and the prompt sends nothing', async (t) => {
    await store.updateBoard(file, add('T', 'do it'));
    const restore = await withForeignWriteAfterOurAppend(t, {
      v: 1,
      op: 'update',
      token: 'other:1',
      id: 1,
      set: { sessionId: 'sess-other' },
      when: { status: 'in_progress' },
    });
    const { e, calls } = mkEnv();
    await controller.apply({ type: 'send', task: taskOf(1) }, e);
    restore();
    assert.deepEqual(calls.sent, []);
    assert.equal(taskOf(1).sessionId, 'sess-other', 'and the other owner keeps the task');
  });
});

describe('round 8: the send window is closed by the exact owner, not by adoption', () => {
  test('a fork cannot adopt, return or re-send a card whose sending session is paused before its prompt', async (t) => {
    await store.updateBoard(file, add('T', 'do it'));
    const ancestor = mkEnv({ sessionId: 'sess-parent', sessionIds: ['sess-parent'] });
    const fork = mkEnv({ sessionId: 'sess-child', sessionIds: ['sess-child', 'sess-parent'] });
    const realUpdate = store.updateBoard;
    let paused = false;
    // The ancestor is paused right after its claim landed and before its `env.send`:
    // that is the only window this test needs, and it is one statement wide.
    t.mock.method(store, 'updateBoard', async (target, mutate) => {
      const result = await realUpdate(target, mutate);
      if (!paused) {
        paused = true;
        assert.equal(store.readBoard(file).board.tasks[0].sessionId, 'sess-parent', 'the ancestor holds the card');
        // The fork opens the board: there is no adoption mechanism to take it over.
        assert.equal(controller.adoptLineage, undefined);
        assert.equal(board.adoptByLineage, undefined);
        // It cannot return the card to backlog, so it can never send it again.
        await controller.apply({ type: 'move', to: 'backlog', task: store.readBoard(file).board.tasks[0] }, fork.e);
        await controller.apply({ type: 'send', task: store.readBoard(file).board.tasks[0] }, fork.e);
        assert.equal(store.readBoard(file).board.tasks[0].status, 'in_progress');
        assert.equal(store.readBoard(file).board.tasks[0].sessionId, 'sess-parent');
      }
      return result;
    });
    await controller.apply({ type: 'send', task: taskOf(1) }, ancestor.e);
    t.mock.restoreAll();
    assert.deepEqual(ancestor.calls.sent, ['do it'], 'the resumed ancestor is the only dispatch');
    assert.deepEqual(fork.calls.sent, [], 'and the fork never dispatched it');
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-parent');
  });
});

describe('round 9: a busy card is claimed before it is pasted', () => {
  test('two busy sessions on one card: exactly one pastes, the other is refused and pastes nothing', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const card = taskOf(1);
    const first = mkEnv({ sessionId: 'sess-a', sessionIds: ['sess-a'], isIdle: () => false });
    const second = mkEnv({ sessionId: 'sess-b', sessionIds: ['sess-b'], isIdle: () => false });
    await Promise.all([
      controller.apply({ type: 'send', task: card }, first.e),
      controller.apply({ type: 'send', task: card }, second.e),
    ]);
    assert.deepEqual(first.calls.pasted, ['do it'], 'the one claim that won is the one paste');
    assert.deepEqual(second.calls.pasted, [], 'the refused session never reaches the input');
    assert.equal(second.calls.notices.at(-1).level, 'error');
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-a');
  });

  test('a busy sender paused between its claim and its paste still owns the card: the second pastes nothing', async (t) => {
    await store.updateBoard(file, add('T', 'do it'));
    const first = mkEnv({ sessionId: 'sess-a', sessionIds: ['sess-a'], isIdle: () => false });
    const second = mkEnv({ sessionId: 'sess-b', sessionIds: ['sess-b'], isIdle: () => false });
    const realUpdate = store.updateBoard;
    let paused = false;
    // The sender is suspended right after its claim landed and before its `env.paste`:
    // that window is what the round reproduced, and the claim, not the turn, decides it.
    t.mock.method(store, 'updateBoard', async (target, mutate) => {
      const result = await realUpdate(target, mutate);
      if (!paused) {
        paused = true;
        assert.equal(store.readBoard(file).board.tasks[0].sessionId, 'sess-a', 'the claim landed before the paste');
        await controller.apply({ type: 'send', task: store.readBoard(file).board.tasks[0] }, second.e);
      }
      return result;
    });
    await controller.apply({ type: 'send', task: taskOf(1) }, first.e);
    t.mock.restoreAll();
    assert.deepEqual(first.calls.pasted, ['do it'], 'the paused sender still pastes once it resumes');
    assert.deepEqual(second.calls.pasted, []);
    assert.equal(second.calls.notices.at(-1).level, 'error');
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-a');
  });

  test('a card deleted between the claim and the paste pastes nothing', async (t) => {
    await store.updateBoard(file, add('T', 'do it'));
    const restore = await withForeignWriteAfterOurAppend(t, { v: 1, op: 'delete', token: 'other:1', id: 1, when: { title: 'T' } });
    const { e, calls } = mkEnv({ isIdle: () => false });
    await controller.apply({ type: 'send', task: taskOf(1) }, e);
    restore();
    assert.deepEqual(calls.pasted, [], 'the agent is never handed a card nobody owns');
    assert.equal(calls.notices.at(-1).level, 'error');
    assert.equal(store.readBoard(file).board.tasks.length, 0);
  });

  test('a failed paste rolls the claim back, and a card another session owns meanwhile is untouched', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const { e, calls } = mkEnv({
      isIdle: () => false,
      paste: () => {
        // The claim landed, then another session re-pointed it while the paste failed.
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('sess-current', 'sess-other'));
        throw new Error('boom');
      },
    });
    await controller.apply({ type: 'send', task: taskOf(1) }, e);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-other', 'only this send\'s own claim would go back');
    assert.match(calls.notices.at(-1).text, /boom/);
  });
});

describe('round 10: a returned card takes its own pasted draft with it', () => {
  // A busy session with the input in the test's hands: the paste writes it, and the
  // board reads and clears it through the same seams the host has.
  function busyEnv(sessionId) {
    const calls = { sent: [], pasted: [], notices: [] };
    const editor = { text: '' };
    const e = {
      file,
      sessionId,
      sessionIds: [sessionId],
      isIdle: () => false,
      send: (text) => { calls.sent.push(text); },
      paste: (text) => { editor.text = text; calls.pasted.push(text); },
      editorText: () => editor.text,
      clearEditor: () => { editor.text = ''; },
      notify: (text, level) => { calls.notices.push({ text, level }); },
      now: () => T0 + 50,
    };
    return { e, calls, editor };
  }

  test('A returns the card with `<`, B sends it, and A\'s unchanged draft never reaches an agent', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const a = busyEnv('sess-a');
    await controller.apply({ type: 'send', task: taskOf(1) }, a.e);
    assert.equal(a.editor.text, 'do it', 'the busy paste lands in the input');
    assert.equal(controller.hasPendingSend(), true);
    // A returns the card it never sent: that is a release this session knows about.
    await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, a.e);
    assert.equal(taskOf(1).status, 'backlog');
    assert.equal(a.editor.text, '', 'the draft goes with the card it was pasted for');
    assert.equal(controller.hasPendingSend(), false, 'and the pending slot is forgotten');
    // B, idle, sends the same card.
    const b = mkEnv({ sessionId: 'sess-b', sessionIds: ['sess-b'] });
    await controller.apply({ type: 'send', task: taskOf(1) }, b.e);
    assert.deepEqual(b.calls.sent, ['do it']);
    assert.equal(taskOf(1).sessionId, 'sess-b');
    // A presses Enter on whatever its input holds now: the task is not there any more.
    await controller.onUserPrompt(a.editor.text, () => a.e);
    assert.deepEqual(a.calls.sent, [], 'one task, one agent');
  });

  test('the unsubmitted paste still stays owned, and `<` still returns it', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const a = busyEnv('sess-a');
    await controller.apply({ type: 'send', task: taskOf(1) }, a.e);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, 'sess-a');
    await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, a.e);
    const task = taskOf(1);
    assert.equal(task.status, 'backlog');
    assert.equal(task.sessionId, null);
    assert.equal(task.startedAt, null);
  });

  test('a draft the person edited is never cut, and a warning names the card', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const a = busyEnv('sess-a');
    await controller.apply({ type: 'send', task: taskOf(1) }, a.e);
    a.editor.text = 'do it, and add tests';
    await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, a.e);
    assert.equal(a.editor.text, 'do it, and add tests', 'unrelated text is never removed');
    const notice = a.calls.notices.at(-1);
    assert.match(notice.text, /"T"/);
    assert.match(notice.text, /must not be sent/);
    assert.equal(notice.level, 'warning');
    assert.equal(controller.hasPendingSend(), false);
  });

  test('a paste surrounded by other text is left alone and warned about', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const a = busyEnv('sess-a');
    await controller.apply({ type: 'send', task: taskOf(1) }, a.e);
    a.editor.text = 'before\n\ndo it\n\nafter';
    await controller.apply({ type: 'move', to: 'backlog', task: taskOf(1) }, a.e);
    assert.equal(a.editor.text, 'before\n\ndo it\n\nafter', 'only the whole editor is ever cleared');
    assert.match(a.calls.notices.at(-1).text, /must not be sent/);
  });

  test('a submitted paste for a card this session no longer owns warns and writes nothing', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const a = busyEnv('sess-a');
    await controller.apply({ type: 'send', task: taskOf(1) }, a.e);
    // The card moves forward by another hand: this process's slot knows nothing.
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 9, T0 + 1, { sessionId: 'sess-a' }));
    const before = fs.readFileSync(file, 'utf8');
    await controller.onUserPrompt('do it', () => a.e);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'the hook changes no card');
    assert.equal(taskOf(1).status, 'done');
    assert.equal(a.calls.notices.at(-1).level, 'warning');
    assert.match(a.calls.notices.at(-1).text, /"T"/);
    assert.equal(controller.hasPendingSend(), false);
  });

  test('a card this session deletes takes its own draft too', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const a = busyEnv('sess-a');
    await controller.apply({ type: 'send', task: taskOf(1) }, a.e);
    await controller.apply({ type: 'delete', task: taskOf(1) }, a.e);
    assert.equal(a.editor.text, '', 'a card this session deleted is a release it knows about');
    assert.equal(controller.hasPendingSend(), false);
    assert.equal(store.readBoard(file).board.tasks.length, 0);
  });
});

describe('round 7: malformed records are refused even when they would not apply', () => {
  const rawDoc = (record) => `${JSON.stringify({ v: 1, op: 'create', token: 't-1', task: { title: 'A', status: 'backlog', sessionId: null, prNumber: null, createdAt: 1, startedAt: null, doneAt: null } })}\n${JSON.stringify(record)}\n`;

  test('a tokenless update or delete, and an empty token, refuse the read', () => {
    for (const record of [
      { v: 1, op: 'update', id: 1, set: { title: 'B' }, when: { title: 'A' } },
      { v: 1, op: 'delete', id: 1, token: '', when: { title: 'A' } },
    ]) {
      fs.writeFileSync(file, rawDoc(record));
      assert.equal(store.readBoard(file).ok, false, JSON.stringify(record));
    }
  });

  test('a malformed field is damage even when its condition cannot match', () => {
    fs.writeFileSync(file, rawDoc({ v: 1, op: 'update', token: 't-2', id: 1, set: { title: 4 }, when: { title: 'nobody' } }));
    assert.equal(store.readBoard(file).ok, false);
    fs.writeFileSync(file, rawDoc({ v: 1, op: 'update', token: 't-3', id: 1, set: { description: 7 }, when: { title: 'nobody' } }));
    assert.equal(store.readBoard(file).ok, false);
  });
});
