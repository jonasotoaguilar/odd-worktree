'use strict';
// tasks-board T2 (S3, S4, S5, S11, S13): `lib/tasks-view.js` — the kanban card.
//
// Contract under test, as observable output only: the three columns with their
// counts, what sits under each card, the detail view, the footer that lists only
// the keys the focused task can use, and the intents the keys hand to the
// wiring. The view never touches the board file or the session.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const board = require('../lib/tasks-board.js');
const { createTasksView } = require('../lib/tasks-view.js');

const T0 = 1_700_000_000_000;
const strip = (value) => String(value).replace(/\x1b\[[0-9;]*m/g, '');

const helpers = {
  visibleWidth: (text) => [...strip(text)].length,
  truncateToWidth: (text, width, ellipsis = '…') => {
    const chars = [...String(text)];
    return chars.length > width ? `${chars.slice(0, Math.max(0, width - 1)).join('')}${ellipsis}` : String(text);
  },
  matchesKey: (data, name) => data === name,
  isKeyRelease: (data) => data === 'release',
};
const plainTheme = { fg: (_role, text) => String(text), bg: (_role, text) => String(text), bold: (text) => String(text) };

// backlog: #1 "Write docs" (with description), #2 "Second"
// in_progress: #3 "Ship it" (named session), #4 "Orphan" (session gone)
// done: #5 "Closed" (PR 12, named session), #6 "Lost" (no session, PR 13)
function sample() {
  let current = board.emptyBoard();
  const add = (title, description) => {
    current = board.createTask(current, { title, description }, T0 + current.nextId).board;
  };
  add('Write docs', 'Document the board in the README.\nSecond line.');
  add('Second');
  add('Ship it');
  add('Orphan');
  add('Closed');
  add('Lost');
  current = board.moveTask(current, 3, 'in_progress', { sessionId: 'sess-named-0001', now: T0 + 100 }).board;
  current = board.moveTask(current, 4, 'in_progress', { sessionId: 'sess-gone-0002', now: T0 + 101 }).board;
  current = board.moveTask(current, 5, 'in_progress', { sessionId: 'sess-named-0001', now: T0 + 102 }).board;
  current = board.moveTask(current, 6, 'in_progress', { sessionId: 'sess-dropped-0003', now: T0 + 103 }).board;
  current = board.linkPr(current, 5, 12, T0 + 200, { sessionId: 'sess-named-0001' }).board;
  current = board.linkPr(current, 6, 13, T0 + 201, { sessionId: 'sess-dropped-0003' }).board;
  // #6 is a done task whose session was deleted: it keeps its PR and loses the label.
  current = board.releaseGoneSessions(current, (id) => id !== 'sess-dropped-0003', { now: T0 + 500 });
  return current;
}

const sessions = (id) => {
  if (id === 'sess-named-0001') return { id, name: 'Odd dedupe' };
  if (id === 'sess-gone-0002') return null;
  return undefined;
};
// The session the card belongs to in these tests: the owner of #3 and #5.
const OWNER = 'sess-named-0001';

function mount(options = {}) {
  const actions = [];
  let closed = 0;
  let renders = 0;
  const view = createTasksView({
    theme: plainTheme,
    helpers,
    rowsAvailable: options.rows ?? 24,
    board: options.board ?? sample(),
    sessionOf: options.sessionOf ?? sessions,
    sessionId: options.sessionId ?? OWNER,
    sessionIds: options.sessionIds ?? [OWNER],
    queued: options.queued,
    onAction: (action) => actions.push(action),
    onClose: () => { closed += 1; },
    requestRender: () => { renders += 1; },
  });
  return {
    view,
    actions,
    closed: () => closed,
    renders: () => renders,
    screen: (width = 110) => view.render(width).map(strip),
    text: (width = 110) => view.render(width).map(strip).join('\n'),
    press: (...keys) => keys.forEach((data) => view.handleInput(data)),
  };
}

const footerOf = (screen) => screen[screen.length - 2];

describe('the three columns', () => {
  test('headers carry the counts, left to right', () => {
    const header = mount().screen().find((line) => line.includes('Backlog'));
    assert.match(header, /Backlog \(2\).*In progress \(2\).*Done \(2\)/);
  });

  test('cards sit in their own column, left to right', () => {
    const lines = mount().screen();
    const at = (needle) => lines.find((line) => line.includes(needle)).indexOf(needle);
    assert.ok(at('Write docs') < at('Ship it'));
    assert.ok(at('Ship it') < at('Closed'));
  });

  test('every painted row is exactly the requested width', () => {
    for (const width of [60, 80, 110, 160]) {
      for (const line of mount().view.render(width)) assert.equal(helpers.visibleWidth(line), width, `width ${width}`);
    }
  });
});

describe('what sits under each card', () => {
  test('in progress shows the session name, an orphan says so, done shows the PR', () => {
    const text = mount().text();
    assert.match(text, /Odd dedupe/);
    assert.match(text, /no session/);
    assert.match(text, /PR #12/);
    assert.match(text, /PR #13/);
  });

  test('a done task whose session is gone shows only the PR', () => {
    const lines = mount().screen();
    const lost = lines.findIndex((line) => line.includes('Lost'));
    assert.match(lines[lost + 1], /PR #13/);
    assert.doesNotMatch(lines[lost + 1], /no session/);
  });

  test('an unnamed session shows the first 8 characters of its id, never a message', () => {
    const view = mount({ sessionOf: (id) => ({ id: `${id}-extra-long-id` }) });
    assert.match(view.text(), /sess-nam/);
  });

  test('a long session name is clamped to its column', () => {
    const long = mount({ sessionOf: (id) => ({ id, name: 'x'.repeat(80) }) });
    assert.match(long.text(), /x{3,}…/);
    for (const line of long.view.render(110)) assert.equal(helpers.visibleWidth(line), 110);
  });
});

describe('the footer lists only the keys the focused task can use (S13, D16)', () => {
  const footer = (m) => footerOf(m.screen(170));

  test('a backlog task offers edit, send and the move to in progress, never a claim', () => {
    const line = footer(mount());
    assert.match(line, /e edit/);
    assert.match(line, /x send/);
    assert.match(line, /> in progress/);
    assert.doesNotMatch(line, /c claim|< backlog/);
  });

  test('an in-progress task this session owns offers back-to-backlog, done and a PR link', () => {
    const m = mount();
    m.press('right');
    const line = footer(m);
    assert.match(line, /< backlog/);
    assert.match(line, /> done/);
    assert.match(line, /p pr/);
    assert.doesNotMatch(line, /e edit|x send|c claim/);
  });

  test('a /warp fork gets the forward keys on its ancestor\'s card, never the return to backlog (S14, D12)', () => {
    const m = mount({ sessionId: 'sess-child', sessionIds: ['sess-child', OWNER] });
    m.press('right');
    const line = footer(m);
    assert.match(line, /> done/);
    assert.match(line, /p pr/);
    assert.doesNotMatch(line, /< backlog/);
    // Its `<` is refused, not merely hidden, and its forward keys still act.
    m.press('<');
    assert.deepEqual(m.actions, []);
    m.press('>');
    assert.deepEqual(m.actions.map((a) => [a.type, a.to]), [['move', 'done']]);
    m.press('p');
    assert.equal(m.actions.at(-1).type, 'link-pr');
  });

  test('the return to backlog is the EXACT owner\'s, even when the owner sits in the lineage', () => {
    const m = mount({ sessionId: 'sess-child', sessionIds: [OWNER, 'sess-child'] });
    m.press('right');
    assert.doesNotMatch(footer(m), /< backlog/);
    m.press('<');
    assert.deepEqual(m.actions, []);
  });

  test('an in-progress task of ANOTHER session offers only delete (S14)', () => {
    const m = mount();
    m.press('right', 'down');
    const line = footer(m);
    assert.match(line, /d delete/);
    assert.doesNotMatch(line, /< backlog|> done|p pr|e edit|x send|c claim/);
    // Its keys are refused too, not merely hidden.
    m.press('<', '>', 'p', 'e', 'x');
    assert.deepEqual(m.actions, []);
  });

  test('an in-progress card the exact session owns offers `<` while nothing waits for it', () => {
    const m = mount();
    m.press('right');
    const line = footer(m);
    assert.match(line, /< backlog/);
    assert.match(line, /> done/);
    assert.match(line, /p pr/);
    // The key hands the intent over, so the wiring decides and can say why it refused.
    m.press('<');
    assert.deepEqual(m.actions.map((a) => [a.type, a.to]), [['move', 'backlog']]);
  });

  test('a queued in-progress card stops offering `<`: its follow-up cannot be withdrawn (D20)', () => {
    const m = mount({ queued: (id) => id === 3 });
    m.press('right');
    const line = footer(m);
    assert.doesNotMatch(line, /< backlog/, 'nothing is offered that cannot happen');
    assert.match(line, /> done/, 'the forward move and the PR link still work');
    assert.match(line, /p pr/);
    // The key still hands the intent over, so the wiring can say WHY it was refused: a
    // silent key would leave the person guessing.
    m.press('<');
    assert.deepEqual(m.actions.map((a) => [a.type, a.to]), [['move', 'backlog']]);
  });

  test('a done task offers only delete and its open PR: done is terminal (S16)', () => {
    const m = mount();
    m.press('right', 'right');
    const line = footer(m);
    assert.match(line, /d delete/);
    assert.match(line, /o open pr/);
    assert.doesNotMatch(line, /< in progress|> done|p pr|e edit|x send|c claim/);
  });

  test('open PR appears only when the focused task has one', () => {
    const m = mount();
    assert.doesNotMatch(footer(m), /o open pr/);
    m.press('right', 'right');
    assert.match(footer(m), /o open pr/);
  });

  test('an empty column offers no task key at all', () => {
    let current = sample();
    for (const id of [1, 2]) current = board.deleteTask(current, id).board;
    const line = footer(mount({ board: current }));
    assert.match(line, /n new/);
    assert.doesNotMatch(line, /e edit|x send|d delete|enter detail/);
  });
});

describe('navigation and detail', () => {
  test('left and right change the column, up and down the card, and stop at the ends', () => {
    const m = mount();
    m.press('down');
    m.press('x');
    assert.deepEqual(m.actions.map((a) => a.task.id), [2]);
    m.press('left', 'right', 'p');
    assert.equal(m.actions.at(-1).task.id, 3);
    m.press('right', 'right', 'right', 'o');
    assert.equal(m.actions.at(-1).task.id, 6);
  });

  test('enter opens the detail with the description, esc returns to the board, esc again closes', () => {
    const m = mount();
    m.press('enter');
    const detail = m.text();
    assert.match(detail, /Write docs/);
    assert.match(detail, /Document the board in the README\./);
    assert.match(detail, /Second line\./);
    m.press('escape');
    assert.equal(m.closed(), 0);
    assert.match(m.text(), /Backlog \(2\)/);
    m.press('escape');
    assert.equal(m.closed(), 1);
  });

  test('the detail shows the session and the PR of the task', () => {
    const m = mount();
    m.press('right', 'right', 'down', 'enter');
    assert.match(m.text(), /PR\s+#12/);
    assert.match(m.text(), /Odd dedupe/);
  });
});

describe('intents', () => {
  test('x on backlog asks to send it', () => {
    const m = mount();
    m.press('x');
    assert.deepEqual(m.actions, [{ type: 'send', task: m.actions[0].task }]);
    assert.equal(m.actions[0].task.id, 1);
  });

  test('edit and send are ignored outside backlog', () => {
    const m = mount();
    m.press('right', 'e', 'x');
    assert.deepEqual(m.actions, []);
    m.press('right', 'e');
    assert.deepEqual(m.actions, []);
  });

  test('e edits a backlog task, n asks for a new one', () => {
    const m = mount();
    m.press('e', 'n');
    assert.deepEqual(m.actions.map((a) => a.type), ['edit', 'new']);
  });

  test('> moves a backlog task to in progress; < returns an owned one to backlog; > makes it done', () => {
    const m = mount();
    m.press('>');
    assert.deepEqual(m.actions[0], { type: 'move', to: 'in_progress', task: m.actions[0].task });
    m.press('right', '<');
    assert.equal(m.actions[1].to, 'backlog');
    m.press('>');
    assert.equal(m.actions[2].to, 'done');
  });

  test('another session\'s in-progress task moves nowhere, and a done one neither (S14, S16)', () => {
    const m = mount();
    m.press('right', 'down', '<', '>', 'p');
    assert.deepEqual(m.actions, []);
    m.press('right', '<', '>', 'p');
    assert.deepEqual(m.actions, []);
    m.press('right', 'right', '<', '>', 'p', 'e', 'x');
    assert.deepEqual(m.actions, []);
  });

  test('p links a PR on an owned in-progress task, o opens one wherever it is', () => {
    const m = mount();
    m.press('right', 'p');
    assert.deepEqual(m.actions.map((a) => a.type), ['link-pr']);
    m.press('right', 'o');
    assert.equal(m.actions.at(-1).type, 'open-pr');
  });

  test('d asks first; y deletes from any column, anything else cancels', () => {
    const m = mount();
    m.press('d');
    assert.deepEqual(m.actions, []);
    assert.match(footerOf(m.screen(170)), /y delete/);
    m.press('escape');
    assert.deepEqual(m.actions, []);
    assert.equal(m.closed(), 0);
    m.press('d', 'y');
    assert.deepEqual(m.actions.map((a) => a.type), ['delete']);
    // A stranger deletes another session's in-progress task the same way.
    const stranger = mount({ sessionIds: ['sess-nobody'] });
    stranger.press('right', 'd', 'y');
    assert.deepEqual(stranger.actions.map((a) => a.type), ['delete']);
    assert.equal(stranger.actions[0].task.id, 3);
  });
});

describe('setBoard', () => {
  test('keeps the focus on the same task when the board changes', () => {
    const m = mount();
    m.press('down');
    const next = board.createTask(sample(), { title: 'Zed' }, T0 + 999).board;
    m.view.setBoard(next);
    m.press('x');
    assert.equal(m.actions[0].task.id, 2);
  });

  test('clamps the focus when its task disappears', () => {
    const m = mount();
    m.press('down');
    m.view.setBoard(board.deleteTask(sample(), 2).board);
    m.press('x');
    assert.equal(m.actions[0].task.id, 1);
  });
});

describe('degradation and mouse', () => {
  test('a narrow card shows the focused column only', () => {
    const m = mount();
    const text = m.text(40);
    assert.match(text, /Backlog/);
    assert.doesNotMatch(text, /Ship it/);
    for (const line of m.view.render(40)) assert.equal(helpers.visibleWidth(line), 40);
    m.press('right');
    assert.match(m.text(40), /Ship it/);
  });

  test('a card too small to draw says so on one row', () => {
    assert.equal(mount({ rows: 3 }).view.render(80).length, 1);
    assert.deepEqual(mount().view.render(0), []);
  });

  test('a hostile theme leaves the text plain', () => {
    const view = createTasksView({
      theme: { fg: () => { throw new Error('boom'); }, bold: () => { throw new Error('boom'); } },
      helpers, rowsAvailable: 24, board: sample(), sessionOf: sessions,
    });
    assert.match(view.render(110).map(strip).join('\n'), /Backlog \(2\)/);
  });

  test('a click selects the card under the pointer', () => {
    const m = mount();
    const lines = m.screen();
    const y = lines.findIndex((line) => line.includes('Ship it'));
    const x = lines[y].indexOf('Ship it');
    const frame = { type: 'click', button: 'left', x, y, width: 110, height: lines.length };
    m.view.handleMouse(frame);
    m.press('p');
    assert.equal(m.actions.at(-1).task.id, 3);
  });

  test('key release is ignored', () => {
    const m = mount();
    m.press('release');
    assert.deepEqual(m.actions, []);
  });
});
