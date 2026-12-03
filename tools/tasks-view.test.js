'use strict';
// tasks-board T2 (S3, S4, S5, S11, S13) and T1a (S1, S2, S12):
// `lib/tasks-view.js` — the kanban card.
//
// Contract under test, as observable output only: the three columns with their
// counts, what sits under each card, the detail view, the create/edit popup drawn
// inside the box, the footer that lists only the keys the focused task can use,
// and the intents the keys hand to the wiring. The view never touches the board
// file or the session.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const board = require('../lib/tasks-board.js');
const controller = require('../lib/tasks-controller.js');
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
    theme: options.theme ?? plainTheme,
    helpers,
    rowsAvailable: options.rows ?? 24,
    board: options.board ?? sample(),
    pullRequests: options.pullRequests,
    sessionOf: options.sessionOf ?? sessions,
    sessionId: options.sessionId ?? OWNER,
    sessionIds: options.sessionIds ?? [OWNER],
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
// The footer row INSIDE the topmost box: the row above its bottom rule.
const boxFooter = (screen) => {
  const bottom = screen.findIndex((line) => line.includes('╰'));
  return bottom < 0 ? '' : screen[bottom - 1];
};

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
    assert.equal(m.actions.at(-1).type, 'load-prs');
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

  test('an in-progress card the exact session owns offers `<` unconditionally', () => {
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
    m.press('left', 'right', '<');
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

  test('n new is offered on backlog focus alone, and does nothing elsewhere (S2)', () => {
    const m = mount();
    assert.match(footerOf(m.screen(170)), /n new/);
    // In progress and done never offer it, and the key is refused there too.
    for (const column of ['in progress', 'done']) {
      const other = mount();
      other.press('right', 'right');
      assert.doesNotMatch(footerOf(other.screen(170)), /n new/, column);
    }
    m.press('right', 'n');
    m.press('right', 'n');
    assert.deepEqual(m.actions, []);
    assert.doesNotMatch(m.text(), /New task/);
  });

  test('e opens the edit popup and n the new one, instead of handing an intent out', () => {
    const m = mount();
    m.press('e');
    assert.deepEqual(m.actions, []);
    assert.match(m.text(), /Edit task #1/);
    m.press('escape', 'n');
    assert.match(m.text(), /New task/);
    assert.deepEqual(m.actions, []);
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

  test('p opens the PR picker on an owned in-progress task, o opens one wherever it is', () => {
    const m = mount();
    m.press('right', 'p');
    assert.deepEqual(m.actions.map((a) => a.type), ['load-prs']);
    assert.match(m.text(), /Link a PR to #3/);
    m.press('escape');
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

describe('the create/edit popup (S1, S2, S12)', () => {
  // The popup's own footer: the row inside its box, directly above its bottom rule.
  const modalFooter = (m, width = 110) => {
    const lines = m.screen(width);
    const bottom = lines.findIndex((line, at) => at > 0 && line.includes('╰'));
    return bottom < 0 ? '' : lines[bottom - 1];
  };

  test('n on a backlog card opens a boxed popup titled New task, drawn inside the board', () => {
    const m = mount();
    m.press('n');
    const lines = m.screen();
    const top = lines.findIndex((line) => line.includes('New task'));
    assert.match(lines[top], /╭─ ✿ New task/);
    // Inside the board's own frame: not on the first or the last row, and every row
    // keeps the requested width.
    assert.ok(top > 0 && top < lines.length - 1, 'drawn inside the board frame');
    assert.match(lines.join('\n'), /Tasks/);
    for (const line of m.view.render(110)) assert.equal(helpers.visibleWidth(line), 110);
    assert.equal(m.closed(), 0);
  });

  test('the popup is centered, never wider than the board, and truncates at 60 or a short terminal', () => {
    for (const [width, rows] of [[60, 24], [110, 24], [60, 7], [110, 7], [24, 7]]) {
      const m = mount({ rows });
      m.press('n');
      const lines = m.view.render(width);
      assert.ok(lines.length <= rows, `${width}x${rows} paints ${lines.length} rows`);
      for (const line of lines) assert.equal(helpers.visibleWidth(line), width, `${width}x${rows}`);
      // The box stays inside the frame it is drawn in: its rules never reach the edges.
      const top = lines.map(strip).findIndex((line) => line.includes('╭─ ✿ New task'));
      assert.ok(top >= 1 && top < lines.length - 1, `${width}x${rows}`);
    }
  });

  test('its own footer lists exactly scroll, save and cancel, never a ctrl variant', () => {
    const m = mount();
    m.press('n');
    const footer = modalFooter(m);
    assert.match(footer, /↑\/↓ scroll/);
    assert.match(footer, /enter save/);
    assert.match(footer, /esc cancel/);
    assert.equal((footer.match(/·/g) || []).length, 2, 'exactly three entries');
    assert.doesNotMatch(m.text(), /ctrl\+/);
  });

  test('e on a backlog card prefills the popup with the text saveText parses', () => {
    const m = mount();
    m.press('e');
    const text = m.text();
    assert.match(text, /Edit task #1/);
    assert.match(text, /Write docs/);
    assert.match(text, /Document the board in the README\./);
    assert.match(text, /Second line\./);
    m.press('enter');
    const action = m.actions[0];
    assert.equal(action.type, 'save');
    assert.equal(action.id, 1);
    assert.equal(action.text, controller.taskText({ title: 'Write docs', description: 'Document the board in the README.\nSecond line.' }));
    assert.deepEqual(controller.parseTaskText(action.text), { title: 'Write docs', description: 'Document the board in the README.\nSecond line.' });
    // Saved: the popup is gone and the board is back.
    assert.doesNotMatch(m.text(), /Edit task #/);
    assert.match(m.text(), /Backlog \(2\)/);
  });

  test('typing lands at the end of the text area and enter hands the save back', () => {
    const m = mount();
    m.press('n');
    m.press('B', 'u', 'y');
    m.press('Buy\n\nIt breaks on Safari.');
    m.press('enter');
    assert.equal(m.actions.length, 1);
    const action = m.actions[0];
    assert.equal(action.type, 'save');
    assert.equal(action.id, null);
    assert.deepEqual(controller.parseTaskText(action.text), { title: 'BuyBuy', description: 'It breaks on Safari.' });
  });

  test('esc closes the popup and returns to the board with nothing handed out', () => {
    const m = mount();
    m.press('n', 't', 'y', 'p', 'e', 'd', 'escape');
    assert.deepEqual(m.actions, []);
    assert.equal(m.closed(), 0);
    assert.doesNotMatch(m.text(), /New task/);
    assert.match(m.text(), /Backlog \(2\)/);
  });

  test('no board key acts while the popup is open', () => {
    const m = mount();
    // A printable board key is consumed by the text area instead of the board.
    m.press('n', 'right', 'right', 'left', 'x', '>', 'p', 'o', 'd', 'y', '<', 'e');
    assert.deepEqual(m.actions, [], 'nothing reaches the board');
    assert.equal(m.closed(), 0);
    m.press('escape');
    assert.deepEqual(m.actions, []);
    // The focus never moved and no confirmation was left behind: x still sends card 1.
    m.press('x');
    assert.deepEqual(m.actions.map((a) => [a.type, a.task.id]), [['send', 1]]);
  });

  test('a click on a card does nothing while the popup is open', () => {
    const m = mount();
    const before = m.screen();
    const y = before.findIndex((line) => line.includes('Ship it'));
    if (y >= 0) m.view.handleMouse({ type: 'click', button: 'left', x: before[y].indexOf('Ship it'), y, width: 110, height: before.length });
    m.press('n');
    const frame = m.screen();
    m.view.handleMouse({ type: 'click', button: 'left', x: 2, y: 3, width: 110, height: frame.length });
    m.press('escape', 'x');
    assert.equal(m.actions[0].task.id, 1, 'the click did not move the focus');
  });

  test('a multi-line text longer than the area scrolls with the arrows', () => {
    const m = mount({ rows: 14 });
    m.press('n');
    const text = Array.from({ length: 40 }, (_, at) => `line ${at}`).join('\n');
    m.press(text);
    // The end of the text is what the caret shows, and `↑` walks back through it.
    assert.match(m.text(), /line 39/);
    m.press('up', 'up', 'up', 'up', 'up');
    assert.doesNotMatch(m.text(), /line 39/);
    m.press('down', 'down', 'down', 'down', 'down');
    assert.match(m.text(), /line 39/);
  });

  test('the popup never throws on a hostile theme', () => {
    const view = createTasksView({
      theme: { fg: () => { throw new Error('boom'); }, bold: () => { throw new Error('boom'); } },
      helpers, rowsAvailable: 24, board: sample(), sessionOf: sessions, sessionId: OWNER, sessionIds: [OWNER],
      onAction: () => {},
    });
    view.handleInput('n');
    assert.match(view.render(110).map(strip).join('\n'), /New task/);
  });
});

describe('the PR picker (S1)', () => {
  const ROWS = [
    { number: 12, title: 'Add the board', state: 'MERGED' },
    { number: 14, title: 'Fix the card', state: 'OPEN' },
  ];
  const ready = { loading: false, rows: ROWS, error: null };
  // The selection is a background band: a theme that marks it makes it observable
  // without depending on a colour.
  const bandTheme = {
    ...plainTheme,
    bg: (role, text) => (role === 'selectedBg' ? `[${text}]` : String(text)),
  };

  test('p opens the picker as a box inside the board, not a host prompt', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p');
    assert.deepEqual(m.actions, [], 'no intent leaves the board');
    const lines = m.screen();
    const top = lines.findIndex((line) => line.includes('Link a PR to #3'));
    assert.match(lines[top], /╭─ ✿ Link a PR to #3/);
    assert.ok(top > 0 && top < lines.length - 1, 'drawn inside the board frame');
    for (const line of m.view.render(110)) assert.equal(helpers.visibleWidth(line), 110);
    assert.equal(m.closed(), 0);
  });

  test('its rows are the pull requests the board read, one per line, and its own footer lists scroll, link and cancel', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p');
    const text = m.text();
    assert.match(text, /#12 \[merged\] Add the board/);
    assert.match(text, /#14 \[open\] Fix the card/);
    const footer = boxFooter(m.screen());
    assert.match(footer, /↑\/↓ scroll/);
    assert.match(footer, /enter link/);
    assert.match(footer, /esc cancel/);
    assert.equal((footer.match(/·/g) || []).length, 2, 'exactly three entries');
    assert.doesNotMatch(text, /ctrl\+/);
  });

  test('the highlighted row is the selection, and ↑/↓ (and ctrl+j/k, silently) move it', () => {
    const m = mount({ pullRequests: ready, theme: bandTheme });
    m.press('right', 'p');
    assert.match(m.text(), /\[#12 \[merged\] Add the board/);
    m.press('down');
    assert.match(m.text(), /\[#14 \[open\] Fix the card/);
    m.press('ctrl+k');
    assert.match(m.text(), /\[#12 \[merged\] Add the board/);
    m.press('ctrl+j');
    assert.match(m.text(), /\[#14 \[open\] Fix the card/);
    assert.doesNotMatch(m.text(), /ctrl\+/);
  });

  test('enter hands over the highlighted number, and the picker closes', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p', 'down', 'enter');
    assert.deepEqual(m.actions.map((a) => [a.type, a.task.id, a.prNumber]), [['link-pr', 3, 14]]);
    assert.doesNotMatch(m.text(), /Link a PR to/);
    assert.match(m.text(), /In progress \(2\)/);
  });

  test('typed digits win over the highlighted row, and backspace edits them', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p', '9', '9');
    assert.match(m.text(), /number: 99/);
    m.press('backspace');
    assert.match(m.text(), /number: 9/);
    m.press('enter');
    assert.equal(m.actions.at(-1).prNumber, 9, 'the highlighted 12 did not win');
  });

  test('a typed URL goes through the one parser', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p');
    for (const char of 'https://github.com/o/r/pull/77') m.press(char);
    m.press('enter');
    assert.equal(m.actions.at(-1).prNumber, 77);
  });

  test('enter over text that is no pull request links nothing and stays open', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p', 'b', 'a', 'n', 'enter');
    assert.deepEqual(m.actions, []);
    assert.match(m.text(), /Link a PR to #3/);
  });

  test('esc closes the picker and writes nothing', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p', 'escape');
    assert.deepEqual(m.actions, []);
    assert.equal(m.closed(), 0);
    assert.doesNotMatch(m.text(), /Link a PR to/);
    assert.match(m.text(), /In progress \(2\)/);
  });

  test('a failed read shows its error and still closes with esc', () => {
    const m = mount({ pullRequests: { loading: false, rows: [], error: 'gh CLI not installed' } });
    m.press('right', 'p');
    assert.match(m.text(), /Link a PR to #3/);
    assert.match(m.text(), /gh CLI not installed/);
    m.press('enter');
    assert.deepEqual(m.actions, [], 'enter links nothing over a failed read');
    m.press('escape');
    assert.deepEqual(m.actions, []);
    assert.doesNotMatch(m.text(), /Link a PR to/);
    assert.equal(m.closed(), 0);
  });

  test('a missing snapshot asks the wiring once, shows loading, and lists the answer', () => {
    const m = mount();
    m.press('right', 'p');
    assert.deepEqual(m.actions, [{ type: 'load-prs' }]);
    assert.match(m.text(), /loading…/);
    m.view.setPullRequests(ready);
    assert.match(m.text(), /#14 \[open\] Fix the card/);
    assert.doesNotMatch(m.text(), /loading…/);
    m.press('escape', 'p');
    assert.deepEqual(m.actions, [{ type: 'load-prs' }], 'the snapshot is read once');
  });

  test('no board key and no click reaches the board while the picker is open', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p');
    for (const key of ['left', 'x', '>', '<', 'd', 'y', 'o', 'e', 'n', 'tab', 'home']) m.press(key);
    assert.deepEqual(m.actions, []);
    const frame = m.screen();
    assert.equal(m.view.handleMouse({ type: 'click', button: 'left', x: 2, y: 3, width: 110, height: frame.length }), undefined);
    m.press('escape', '<');
    assert.deepEqual(m.actions.map((a) => [a.type, a.task.id, a.to]), [['move', 3, 'backlog']], 'the focus never moved');
  });

  test('it truncates at 60 or a short terminal like the form popup, and never throws', () => {
    for (const [width, rows] of [[60, 24], [110, 24], [60, 7], [110, 7], [24, 7]]) {
      const m = mount({ rows, pullRequests: ready });
      m.press('right', 'p');
      const lines = m.view.render(width);
      assert.ok(lines.length <= rows, `${width}x${rows} paints ${lines.length} rows`);
      for (const line of lines) assert.equal(helpers.visibleWidth(line), width, `${width}x${rows}`);
      const top = lines.map(strip).findIndex((line) => line.includes('Link a PR to'));
      assert.ok(top >= 1 && top < lines.length - 1, `${width}x${rows}`);
    }
    const hostile = createTasksView({
      theme: { fg: () => { throw new Error('boom'); }, bold: () => { throw new Error('boom'); } },
      helpers, rowsAvailable: 24, board: sample(), sessionOf: sessions, sessionId: OWNER, sessionIds: [OWNER],
    });
    hostile.handleInput('right');
    hostile.handleInput('p');
    assert.match(hostile.render(110).map(strip).join('\n'), /Link a PR to #3/);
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
    m.press('<');
    assert.equal(m.actions.at(-1).task.id, 3);
  });

  test('key release is ignored', () => {
    const m = mount();
    m.press('release');
    assert.deepEqual(m.actions, []);
  });
});
