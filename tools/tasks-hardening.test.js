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
  file = path.join(dir, 'pi-tasks-board.json');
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

describe('finding 1: the lock', () => {
  test('a live lock held by someone else is respected and left untouched', async () => {
    fs.writeFileSync(`${file}.lock`, 'someone-elses-token');
    const result = await store.updateBoard(file, add('A'), { retries: 1, waitMs: 1 });
    assert.equal(result.ok, false);
    assert.match(result.error, /busy/i);
    assert.equal(fs.readFileSync(`${file}.lock`, 'utf8'), 'someone-elses-token');
  });

  test('a release never removes a lock another holder took over', async () => {
    // The transition sees the file change underneath it: refusal, not overwrite.
    await store.updateBoard(file, add('A'));
    const result = await store.updateBoard(file, (current) => {
      fs.writeFileSync(file, `${JSON.stringify({ ...current, rev: current.rev + 1, tasks: [] })}\n`);
      return board.createTask(current, { title: 'B' }, T0);
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /changed/i);
    assert.deepEqual(store.readBoard(file).board.tasks, []);
    assert.equal(fs.existsSync(`${file}.lock`), false, 'and the lock is released');
  });

  test('many writers around a stale lock all land exactly once', async () => {
    fs.writeFileSync(`${file}.lock`, 'dead');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(`${file}.lock`, old, old);
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => store.updateBoard(file, add(`T${i}`))));
    const landed = results.filter((r) => r.ok).length;
    const saved = store.readBoard(file).board.tasks;
    assert.equal(saved.length, landed, 'every success is on disk, and no success is lost');
    assert.equal(new Set(saved.map((task) => task.id)).size, landed, 'with distinct ids');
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
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 17, T0 + 1));
    const { e, calls } = mkEnv();
    await controller.apply({ type: 'move', to: 'in_progress', task: stale }, e);
    assert.equal(taskOf(1).status, 'done');
    assert.equal(taskOf(1).prNumber, 17);
    assert.equal(taskOf(1).doneAt, T0 + 1);
    assert.equal(calls.notices.at(-1).level, 'error');
  });

  test('a claim pressed on a card whose task moved on is refused', async () => {
    await store.updateBoard(file, add('A'));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'old', now: 5 }));
    const stale = taskOf(1);
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 3, 6));
    await controller.apply({ type: 'claim', task: stale }, mkEnv().e);
    assert.equal(taskOf(1).sessionId, 'old');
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

  test('a pasted task belongs to its clone: the same text on another board moves nothing', async () => {
    await store.updateBoard(file, add('T', 'do it'));
    const other = path.join(dir, 'other-board.json');
    await store.updateBoard(other, add('Unrelated', 'do it'));
    await controller.apply({ type: 'send', task: taskOf(1) }, mkEnv({ isIdle: () => false }).e);
    await controller.onUserPrompt('do it', mkEnv({ file: other }).e);
    assert.equal(store.readBoard(other).board.tasks[0].status, 'backlog');
    await controller.onUserPrompt('do it', mkEnv().e);
    assert.equal(taskOf(1).status, 'in_progress');
  });
});

describe('finding 3: a session listing never erases an owner', () => {
  test('only the pairs the listing started from are released', async () => {
    await store.updateBoard(file, add('A'));
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'ghost', now: 5 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 4, 6));
    const candidates = [{ id: 1, sessionId: 'ghost' }];
    // Re-assigned after the listing started: the stale candidate must not clear it.
    await store.updateBoard(file, (current) => board.moveTask(current, 1, 'in_progress', { sessionId: 'new-owner', now: 7 }));
    await store.updateBoard(file, (current) => board.linkPr(current, 1, 4, 8));
    await controller.releaseGone(mkEnv().e, () => false, candidates);
    assert.equal(taskOf(1).sessionId, 'new-owner');
    await controller.releaseGone(mkEnv().e, () => false, [{ id: 1, sessionId: 'new-owner' }]);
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

  test('without a session id the footer does not offer send, claim or a move to in progress', () => {
    let b = sample();
    b = board.moveTask(b, 2, 'in_progress', { sessionId: 's', now: 9 }).board;
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: b, canAssign: false });
    const footer = (v) => {
      const lines = v.render(170).map(strip);
      return lines[lines.length - 2];
    };
    assert.doesNotMatch(footer(view), /x send|> in progress/);
    view.handleInput('right');
    assert.doesNotMatch(footer(view), /c claim/);
  });

  test('a wide-character session name is clamped by width and still shown beside the PR', () => {
    let b = board.createTask(board.emptyBoard(), { title: 'T' }, 1).board;
    b = board.moveTask(b, 1, 'in_progress', { sessionId: 's', now: 2 }).board;
    b = board.linkPr(b, 1, 19, 3).board;
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: b, sessionOf: (id) => ({ id, name: '漢'.repeat(20) }) });
    const text = view.render(110).map(strip).join('\n');
    assert.match(text, /漢+… · PR #19/);
    for (const line of view.render(110)) assert.equal(helpers.visibleWidth(line), 110);
  });
});

describe('re-verification round 2', () => {
  test('a failed token write releases the lock instead of stranding it', async (t) => {
    t.mock.method(fs, 'writeSync', () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); });
    const failed = await store.updateBoard(file, add('A'), { retries: 1, waitMs: 1 });
    assert.equal(failed.ok, false);
    t.mock.restoreAll();
    assert.equal(fs.existsSync(`${file}.lock`), false, 'no lock is left behind');
    assert.equal((await store.updateBoard(file, add('A'))).ok, true);
  });

  test('a write is refused when the lock is no longer this holder\'s', async () => {
    await store.updateBoard(file, add('A'));
    const before = fs.readFileSync(file, 'utf8');
    const result = await store.updateBoard(file, (current) => {
      fs.writeFileSync(`${file}.lock`, 'a-successor');
      return board.createTask(current, { title: 'B' }, T0);
    });
    assert.equal(result.ok, false);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal(fs.readFileSync(`${file}.lock`, 'utf8'), 'a-successor', 'and the successor\'s lock stays');
  });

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

  test('a title-only edit invalidates a busy paste, and repasting still works', async () => {
    await store.updateBoard(file, add('Before', 'same instructions'));
    const { e, calls } = mkEnv({ isIdle: () => false });
    const send = () => controller.apply({ type: 'send', task: taskOf(1) }, e);
    await send();
    await controller.saveText(1, 'After\n\nsame instructions', e);
    await controller.onUserPrompt(calls.pasted.at(-1), e);
    assert.equal(taskOf(1).status, 'backlog', 'the edited task was not moved');
    await send();
    await controller.onUserPrompt(calls.pasted.at(-1), e);
    assert.equal(taskOf(1).status, 'in_progress');
    assert.equal(taskOf(1).sessionId, e.sessionId);
  });

  test('an old lock falls back to age when its token cannot be read', async (t) => {
    const lock = `${file}.lock`;
    fs.writeFileSync(lock, 'old token');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    const read = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', (target, ...args) => {
      // Only the OLD lock is unreadable: once it is replaced, the new token reads.
      if (target === lock && read(target, 'utf8') === 'old token') {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      }
      return read(target, ...args);
    });
    const result = await store.updateBoard(file, add('Recovered'), { retries: 3, waitMs: 1 });
    assert.equal(result.ok, true);
    assert.equal(taskOf(1).title, 'Recovered');
  });

  test('a lock whose owner is still alive is never taken over, however old it looks', async () => {
    fs.writeFileSync(`${file}.lock`, `${process.pid}:still-here`);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(`${file}.lock`, old, old);
    const refused = await store.updateBoard(file, add('A'), { retries: 1, waitMs: 1 });
    assert.equal(refused.ok, false);
    assert.equal(fs.readFileSync(`${file}.lock`, 'utf8'), `${process.pid}:still-here`);
    assert.equal(store.readBoard(file).board.tasks.length, 0, 'and nothing was written');
  });

  test('a lock whose owner is dead is taken over at once, without waiting for age', async () => {
    fs.writeFileSync(`${file}.lock`, '999999:dead');
    assert.equal((await store.updateBoard(file, add('A'), { retries: 2, waitMs: 1 })).ok, true);
    assert.equal(fs.existsSync(`${file}.lock`), false);
  });

  test('a busy send pastes the FRESH text, and a paste edited meanwhile moves nothing', async () => {
    await store.updateBoard(file, add('T', 'old text'));
    const stale = taskOf(1);
    await store.updateBoard(file, (current) => board.editTask(current, 1, { title: 'T', description: 'new text' }));
    const { e, calls } = mkEnv({ isIdle: () => false });
    await controller.apply({ type: 'send', task: stale }, e);
    assert.deepEqual(calls.pasted, ['new text']);
    await store.updateBoard(file, (current) => board.editTask(current, 1, { title: 'T', description: 'even newer' }));
    await controller.onUserPrompt('new text', mkEnv().e);
    assert.equal(taskOf(1).status, 'backlog');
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

  test('without a session id: in progress keeps "> done", done offers no "< in progress"', () => {
    let b = board.createTask(board.emptyBoard(), { title: 'A' }, 1).board;
    b = board.createTask(b, { title: 'B' }, 2).board;
    b = board.moveTask(b, 1, 'in_progress', { sessionId: 's', now: 3 }).board;
    b = board.linkPr(b, 2, 5, 4).board;
    const actions = [];
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: b, canAssign: false, onAction: (a) => actions.push(a) });
    view.handleInput('right');
    assert.match(footer(view), /> done/);
    view.handleInput('right');
    assert.doesNotMatch(footer(view), /< in progress/);
    view.handleInput('<');
    assert.deepEqual(actions, []);
  });

  test('a long emoji name measured as two cells still leaves room for the PR', () => {
    let b = board.createTask(board.emptyBoard(), { title: 'T' }, 1).board;
    b = board.moveTask(b, 1, 'in_progress', { sessionId: 's', now: 2 }).board;
    b = board.linkPr(b, 1, 19, 3).board;
    const view = createTasksView({ theme, helpers, rowsAvailable: 24, board: b, sessionOf: (id) => ({ id, name: '⚡'.repeat(30) }) });
    const text = view.render(110).map(strip).join('\n');
    assert.match(text, /PR #19/);
    for (const line of view.render(110)) assert.equal(helpers.visibleWidth(line), 110);
  });
});
