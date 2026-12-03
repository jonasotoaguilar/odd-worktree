'use strict';
// tasks-board T2 (S3, S4, S5, S11, S13) and T1a (S1, S2, S12), tasks-panel-polish T2
// (S3, S5, S9, S13, S17, S18): `lib/tasks-view.js` — the kanban card.
//
// Contract under test, as observable output only: the three columns with their
// counts, the `Tasks · <project>` frame title and the blank row under it, the two rows
// of every card (`#<id> · <title>` and the created-age/issue/`ses:`/PR meta row), the
// aliases that scroll without ever being printed, the detail view, the create/edit
// popup drawn inside the box, the footer that lists only the keys the focused task can
// use, and the intents the keys hand to the wiring. The view never touches the board
// file or the session.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const board = require('../lib/tasks-board.js');
const controller = require('../lib/tasks-controller.js');
const { createTasksView, createdAge } = require('../lib/tasks-view.js');

const T0 = 1_700_000_000_000;
// The clock every board paints against, so the creation ages are exact: a task created
// at `T0 + n` reads `2h`.
const RENDER_NOW = T0 + 2 * 60 * 60 * 1000 + 60 * 1000;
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
    helpers: options.helpers ?? helpers,
    rowsAvailable: options.rows ?? 24,
    board: options.board ?? sample(),
    project: options.project,
    now: options.now ?? (() => RENDER_NOW),
    pullRequests: options.pullRequests,
    issues: options.issues,
    sessionOf: options.sessionOf ?? sessions,
    sessionId: options.sessionId ?? OWNER,
    sessionIds: options.sessionIds ?? [OWNER],
    sessionLive: options.sessionLive,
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
// One painted row split into its three column cells, left to right (backlog, in
// progress, done), so a test about ONE card never reads another column's cells.
const cellsOf = (line) => strip(line).split('│').slice(1, -1).map((cell) => cell.trim());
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

describe('the footer lists only the keys the focused task can use (S13, D16, S15, S16)', () => {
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

  // S15: the manual moves belong to every session, so a backlog card offers `>` and an
  // in-progress one offers `<` and `>` to the owner, to a `/warp` fork and to a stranger.
  test('the move keys are offered to EVERY session (S15)', () => {
    for (const [name, options] of [
      ['the owner', {}],
      ['a /warp fork', { sessionId: 'sess-child', sessionIds: ['sess-child', OWNER] }],
      ['a stranger', { sessionId: 'sess-nobody', sessionIds: ['sess-nobody'] }],
    ]) {
      const inProgress = mount(options);
      inProgress.press('right');
      assert.match(footer(inProgress), /< backlog/, name);
      assert.match(footer(inProgress), /> done/, name);
      assert.match(footer(mount(options)), /> in progress/, name);
    }
  });

  test('a /warp fork moves its ancestor\'s card by hand, after the confirmation (S15)', () => {
    const m = mount({ sessionId: 'sess-child', sessionIds: ['sess-child', OWNER] });
    m.press('right');
    assert.match(footer(m), /< backlog/);
    // Asking first: the key alone writes nothing and hands nothing over.
    m.press('<');
    assert.deepEqual(m.actions, []);
    assert.match(footer(m), /y backlog #3/);
    m.press('y');
    assert.deepEqual(m.actions.map((a) => [a.type, a.to]), [['move', 'backlog']]);
    assert.equal(m.actions[0].task.id, 3, 'the card the confirmation belonged to');
    m.press('p');
    assert.equal(m.actions.at(-1).type, 'load-prs', 'the lineage keeps the PR key');
  });

  test('an in-progress task of ANOTHER session offers the two manual moves and its delete, never the PR key (S15)', () => {
    const m = mount();
    m.press('right', 'down');
    const line = footer(m);
    assert.match(line, /< backlog/);
    assert.match(line, /> done/);
    assert.match(line, /d delete/);
    assert.doesNotMatch(line, /p pr|e edit|x send|c claim/);
    // The PR key is refused too, not merely hidden: linking one is still the owner's.
    m.press('p', 'e', 'x');
    assert.deepEqual(m.actions, []);
  });

  test('an in-progress card the exact session owns offers `<` unconditionally', () => {
    const m = mount();
    m.press('right');
    const line = footer(m);
    assert.match(line, /< backlog/);
    assert.match(line, /> done/);
    assert.match(line, /p pr/);
    // The key asks first, then hands the intent over so the wiring decides and can say
    // why it refused.
    m.press('<');
    assert.deepEqual(m.actions, []);
    assert.match(footer(m), /y backlog #3/);
    m.press('y');
    assert.deepEqual(m.actions.map((a) => [a.type, a.to]), [['move', 'backlog']]);
  });

  test('a done task offers reopen, its delete and its open PR (S16)', () => {
    const m = mount();
    m.press('right', 'right');
    const line = footer(m);
    assert.match(line, /r reopen/);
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
    m.press('left', 'right', '<', 'y');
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

describe('a done card (S7, S8)', () => {
  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  // One done card, closed at `doneAt`: #1, in the Done column alone.
  const closedAt = (doneAt) => {
    let current = board.createTask(board.emptyBoard(), { title: 'Closed by hand' }, T0).board;
    current = board.moveTask(current, 1, 'in_progress', { sessionId: OWNER, now: T0 + 1 }).board;
    return board.moveTask(current, 1, 'done', { sessionId: OWNER, now: doneAt }).board;
  };
  const footer = (m) => footerOf(m.screen(170));
  const doneFocus = (m) => m.press('right', 'right');

  test('its detail says how long ago it closed, in the meta row\'s own vocabulary (S7)', () => {
    for (const [age, ago] of [['2w', 14 * DAY], ['5h', 5 * HOUR], ['now', 0]]) {
      const m = mount({ board: closedAt(RENDER_NOW - ago) });
      doneFocus(m);
      m.press('enter');
      // The absolute timestamp the field already printed stays, and the age follows it.
      assert.match(m.text(), new RegExp(`Done\\s+\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d · ${age}`), age);
    }
  });

  test('without a doneAt it invents no date and no age, and paints the fields it painted before (S7)', () => {
    const current = {
      version: 1,
      rev: 1,
      nextId: 2,
      tasks: [{ id: 1, title: 'No close date', status: 'done', sessionId: null, prNumber: null, createdAt: T0, startedAt: null, doneAt: null }],
    };
    const m = mount({ board: current });
    doneFocus(m);
    m.press('enter');
    assert.match(m.text(), /Status {3}Done/);
    // No `Done` field row at all: the field is skipped, not filled with an invented age.
    assert.doesNotMatch(m.text(), /│ Done /);
    assert.doesNotMatch(m.text(), /· now/);
  });

  test('p is offered only while it has no PR, and opens the one picker that links it (S8)', () => {
    const m = mount({ board: closedAt(RENDER_NOW - DAY) });
    doneFocus(m);
    assert.match(footer(m), /p pr/);
    m.press('p');
    assert.deepEqual(m.actions.map((a) => a.type), ['load-prs']);
    assert.match(m.text(), /Link a PR to #1/);
    m.press('9', 'enter');
    assert.deepEqual(m.actions.map((a) => a.type), ['load-prs', 'link-pr']);
    assert.equal(m.actions.at(-1).task.id, 1);
    assert.equal(m.actions.at(-1).prNumber, 9);
  });

  test('any session may link a PR to it, because it belongs to none (S8)', () => {
    const stranger = mount({ board: closedAt(RENDER_NOW - DAY), sessionId: 'sess-nobody', sessionIds: ['sess-nobody'] });
    doneFocus(stranger);
    assert.match(footer(stranger), /p pr/);
    stranger.press('p');
    assert.deepEqual(stranger.actions.map((a) => a.type), ['load-prs']);
  });

  test('a done card that already has a PR offers no p and refuses it, while o still opens it (S8)', () => {
    const m = mount();
    doneFocus(m);
    assert.doesNotMatch(footer(m), /p pr/);
    assert.match(footer(m), /o open pr/);
    m.press('p');
    assert.deepEqual(m.actions, []);
    assert.doesNotMatch(m.text(), /Link a PR to/);
    m.press('o');
    assert.deepEqual(m.actions.map((a) => a.type), ['open-pr']);
    assert.equal(m.actions.at(-1).task.prNumber, 13);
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
    assert.deepEqual(m.actions, [], 'the move asks first (S15)');
    m.press('y');
    assert.deepEqual(m.actions[0], { type: 'move', to: 'in_progress', task: m.actions[0].task });
    m.press('right', '<', 'y');
    assert.equal(m.actions[1].to, 'backlog');
    m.press('>', 'y');
    assert.equal(m.actions[2].to, 'done');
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

// S15/L2: the three manual moves are any session's — in progress to backlog, in progress to
// done and backlog to in progress — and each one ASKS before it is applied: the same inline
// confirmation the delete already used, generalised. A cancelled confirmation writes nothing.
describe('every manual move asks first, and any session may make it (S15)', () => {
  const footer = (m) => footerOf(m.screen(170));
  const stranger = { sessionId: 'sess-nobody', sessionIds: ['sess-nobody'] };
  const cases = [
    ['backlog to in progress', null, '>', 'y in progress #1', { to: 'in_progress', id: 1 }],
    ['in progress to backlog', 'right', '<', 'y backlog #3', { to: 'backlog', id: 3 }],
    ['in progress to done', 'right', '>', 'y done #3', { to: 'done', id: 3 }],
  ];

  for (const [name, focus, key, confirmation, expected] of cases) {
    test(`${name} succeeds from a different session, and asks first`, () => {
      const m = mount(stranger);
      if (focus !== null) m.press(focus);
      m.press(key);
      assert.deepEqual(m.actions, [], 'nothing is written before the confirmation');
      assert.ok(footer(m).includes(confirmation), footer(m));
      m.press('y');
      assert.equal(m.actions.length, 1, name);
      assert.equal(m.actions[0].type, 'move');
      assert.equal(m.actions[0].to, expected.to);
      assert.equal(m.actions[0].task.id, expected.id);
    });
  }

  test('a cancelled confirmation writes nothing and leaves the board untouched', () => {
    for (const [name, focus, key] of cases) {
      const m = mount(stranger);
      if (focus !== null) m.press(focus);
      const before = m.screen(170);
      m.press(key);
      assert.notDeepEqual(m.screen(170), before, `${name}: the confirmation is shown`);
      m.press('escape');
      assert.deepEqual(m.actions, [], name);
      assert.equal(m.closed(), 0, 'esc cancels the confirmation, it does not close the card');
      assert.deepEqual(m.screen(170), before, `${name}: the board is exactly as it was`);
    }
  });

  test('the confirmation names its own move and card, never another one', () => {
    const back = mount();
    back.press('right', '<');
    assert.match(footer(back), /y backlog #3/);
    assert.match(footer(back), /esc cancel/);
    assert.doesNotMatch(footer(back), /delete|reopen/);
    const forward = mount();
    forward.press('>');
    assert.match(footer(forward), /y in progress #1/);
    const done = mount();
    done.press('right', '>');
    assert.match(footer(done), /y done #3/);
  });

  test('a confirmation dies with its card: the next one is never moved by the same y', () => {
    const m = mount();
    m.press('>');
    m.view.setBoard(board.deleteTask(sample(), 1).board);
    m.press('y');
    assert.deepEqual(m.actions, []);
  });
});

// S16/L3: a done card's ONE move is `reopen`, back to backlog, under the human's own name for
// it: always confirmed, keeping the original date record and adding `reopenedAt`.
describe('a done card reopens (S16)', () => {
  const footer = (m) => footerOf(m.screen(170));
  const DAY = 24 * 60 * 60 * 1000;
  const closedByHand = () => {
    let current = board.createTask(board.emptyBoard(), { title: 'Closed by hand' }, T0).board;
    current = board.moveTask(current, 1, 'in_progress', { sessionId: OWNER, now: T0 + 1 }).board;
    return board.moveTask(current, 1, 'done', { sessionId: OWNER, now: T0 + 2 }).board;
  };
  const reopenedCard = (at) => board.reopen(closedByHand(), 1, { now: at }).board;

  test('r is offered only on a done card, and it asks before anything happens', () => {
    const m = mount();
    assert.doesNotMatch(footer(m), /r reopen/, 'not on a backlog card');
    m.press('right');
    assert.doesNotMatch(footer(m), /r reopen/, 'not on an in-progress card');
    m.press('right');
    assert.match(footer(m), /r reopen/);
    m.press('r');
    assert.deepEqual(m.actions, [], 'a reopen is never silent');
    // The Done column leads with the newest close, which is #6 in this board.
    assert.match(footer(m), /y reopen #6/);
    m.press('y');
    assert.deepEqual(m.actions.map((a) => [a.type, a.task.id]), [['reopen', 6]]);
  });

  test('a cancelled reopen changes nothing', () => {
    const m = mount();
    m.press('right', 'right');
    const before = m.screen(170);
    m.press('r', 'escape');
    assert.deepEqual(m.actions, []);
    assert.equal(m.closed(), 0);
    assert.deepEqual(m.screen(170), before);
  });

  test('reopen coexists with the PR keys a done card already has (S8, S16)', () => {
    const withPr = mount();
    withPr.press('right', 'right');
    assert.match(footer(withPr), /r reopen/);
    assert.match(footer(withPr), /o open pr/);
    const noPr = mount({ board: closedByHand() });
    noPr.press('right', 'right');
    assert.match(footer(noPr), /r reopen/);
    assert.match(footer(noPr), /p pr/);
  });

  test('the detail shows a Reopened row with its age, and nothing without the field', () => {
    const m = mount({ board: reopenedCard(RENDER_NOW - 2 * DAY) });
    m.press('enter');
    assert.match(m.text(), /Reopened\s+\d{4}-\d\d-\d\d \d\d:\d\d · 2d/);
    // The original close the card keeps is still printed beside it.
    assert.match(m.text(), /Done\s+\d{4}-\d\d-\d\d \d\d:\d\d/);
    const plain = mount();
    plain.press('right', 'right', 'enter');
    assert.doesNotMatch(plain.text(), /Reopened/);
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

  test('its own footer lists scroll, save, the issue key and cancel, never a ctrl variant', () => {
    const m = mount();
    m.press('n');
    const footer = modalFooter(m);
    assert.match(footer, /↑\/↓ scroll/);
    assert.match(footer, /enter save/);
    // S10: the create form relates an issue, and its key is an alt chord because the box is a
    // text area — a bare letter stays a letter (S3 keeps every ctrl variant out of a footer).
    assert.match(footer, /alt\+i issue/);
    assert.match(footer, /esc cancel/);
    assert.equal((footer.match(/·/g) || []).length, 3, 'exactly four entries');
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
    m.press('escape', '<', 'y');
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

describe('two rows per card, with no blank gap (S5)', () => {
  test('consecutive cards of a column sit on adjacent rows, told apart by title and meta', () => {
    const lines = mount().screen();
    const first = lines.findIndex((line) => line.includes('#1 · Write docs'));
    const second = lines.findIndex((line) => line.includes('#2 · Second'));
    assert.ok(first > 0, 'the first backlog card is drawn');
    assert.equal(second, first + 2, 'no blank row between two cards');
    // The row between them is the FIRST card's meta row, not an empty gap row.
    assert.match(lines[first + 1], /2h/);
    assert.doesNotMatch(lines[first + 1], /#2/);
  });

  test('the focused card is highlighted on both of its rows', () => {
    const band = { ...plainTheme, bg: (role, text) => (role === 'selectedBg' ? `[${text}]` : String(text)) };
    const lines = mount({ theme: band }).screen();
    const at = lines.findIndex((line) => line.includes('[#1 · Write docs'));
    assert.ok(at >= 0, 'the title row carries the focus band');
    assert.match(lines[at + 1], /^[^[]*\[[^\]]*2h/, 'and so does the meta row');
  });

  test('a column of many cards still paints every row at the requested width', () => {
    for (const rows of [7, 12, 24, 32]) {
      const m = mount({ rows });
      assert.ok(m.view.render(110).length <= rows);
      for (const line of m.view.render(110)) assert.equal(helpers.visibleWidth(line), 110, `rows ${rows}`);
    }
  });
});

describe('the margin under the frame title (S9)', () => {
  test('one blank row sits between the rule that carries Tasks and the header row', () => {
    const lines = mount().screen();
    assert.match(lines[0], /Tasks/);
    assert.equal(lines[1].replace(/[│ ]/g, ''), '', 'the row under the top rule is blank');
    assert.match(lines[2], /Backlog \(2\).*In progress \(2\).*Done \(2\)/);
  });

  test('the narrow single-column card keeps the same margin', () => {
    const lines = mount().screen(40);
    assert.equal(lines[1].replace(/[│ ]/g, ''), '');
    assert.match(lines[2], /Backlog \(2\)/);
  });
});

describe('the frame title names the project (S13)', () => {
  // A theme that marks the role it is asked to paint, so the gray half is observable
  // without depending on a colour.
  const marking = { ...plainTheme, fg: (role, text) => (role === 'muted' ? `«${text}»` : String(text)) };

  test('it reads `Tasks · <project>`, the project half in the gray role', () => {
    const top = mount({ project: 'odd-worktree', theme: marking }).screen()[0];
    assert.match(top, /Tasks «·» «odd-worktree»/);
  });

  test('an unknown project leaves the title as Tasks alone, never a made-up name', () => {
    for (const project of [undefined, '', '   ']) {
      const top = mount({ project }).screen()[0];
      assert.match(top, /Tasks/);
      assert.doesNotMatch(top, /·/, `project ${JSON.stringify(project)}`);
    }
  });
});

describe('the title row carries the id, the meta row the creation age (S17, S18)', () => {
  test('every column shows `#<id> · <title>`', () => {
    const text = mount().text();
    for (const expected of ['#1 · Write docs', '#3 · Ship it', '#5 · Closed']) {
      assert.ok(text.includes(expected), expected);
    }
  });

  test('backlog loses the bare id and shows the creation age on its meta row', () => {
    const lines = mount().screen();
    const at = lines.findIndex((line) => line.includes('#1 · Write docs'));
    const backlog = cellsOf(lines[at + 1])[0];
    assert.match(backlog, /2h/);
    assert.doesNotMatch(backlog, /#/, 'no bare id on the meta row any more');
  });

  test('the meta row keeps its order: creation age, issue, session, PR', () => {
    const withIssue = structuredClone(sample());
    withIssue.tasks.find((task) => task.id === 5).issue = 42;
    const lines = mount({ board: withIssue }).screen(200);
    const at = lines.findIndex((line) => line.includes('#5 · Closed'));
    assert.match(lines[at + 1], /2h · #42 · ses: Odd dedupe · PR #12/);
  });

  test('an issue the card cannot read paints no cell at all', () => {
    const odd = structuredClone(sample());
    odd.tasks.find((task) => task.id === 5).issue = { nonsense: true };
    const lines = mount({ board: odd }).screen(200);
    const at = lines.findIndex((line) => line.includes('#5 · Closed'));
    assert.doesNotMatch(lines[at + 1], /nonsense|undefined|\[object/);
    assert.match(lines[at + 1], /2h · ses: Odd dedupe · PR #12/);
  });

  test('a task with no creation date paints no age, keeping the cells it has', () => {
    const undated = structuredClone(sample());
    delete undated.tasks.find((task) => task.id === 1).createdAt;
    const lines = mount({ board: undated }).screen();
    const at = lines.findIndex((line) => line.includes('#1 · Write docs'));
    const backlog = cellsOf(lines[at + 1])[0];
    assert.equal(backlog, '', 'no age, no session and no PR means no cell at all');
  });

  test('the session cell reads `ses: <name>`, the 8-character id, and nothing without a session', () => {
    assert.match(mount().text(), /ses: Odd dedupe/);
    const unnamed = mount({ sessionOf: (id) => ({ id: `${id}-extra-long-id` }) });
    assert.match(unnamed.text(), /ses: sess-nam/);
    const lines = mount().screen();
    const lost = lines.findIndex((line) => line.includes('#6 · Lost'));
    const done = cellsOf(lines[lost + 1])[2];
    assert.match(done, /PR #13/);
    assert.doesNotMatch(done, /ses:/, 'a done task with no session paints no session cell');
  });

  test('an orphan in progress still says so, and says it as the session cell', () => {
    const lines = mount().screen();
    const orphan = lines.findIndex((line) => line.includes('#4 · Orphan'));
    assert.match(cellsOf(lines[orphan + 1])[1], /ses: ⚠ no session/);
  });

  test('a long session name is clamped and never pushes the PR out of the card', () => {
    const lines = mount({ sessionOf: (id) => ({ id, name: 'n'.repeat(80) }) }).screen();
    const done = lines.findIndex((line) => line.includes('#5 · Closed'));
    assert.match(lines[done + 1], /ses: n+… · PR #12/);
    for (const line of mount({ sessionOf: (id) => ({ id, name: 'n'.repeat(80) }) }).view.render(110)) {
      assert.equal(helpers.visibleWidth(line), 110);
    }
  });

  test('the creation age speaks the one closed-age vocabulary', () => {
    const minute = 60 * 1000;
    assert.equal(createdAge(T0, T0 + 30 * 1000), 'now');
    assert.equal(createdAge(T0, T0 + 5 * minute), '5m');
    assert.equal(createdAge(T0, T0 + 3 * 60 * minute), '3h');
    assert.equal(createdAge(T0, T0 + 2 * 24 * 60 * minute), '2d');
    assert.equal(createdAge(T0, T0 + 14 * 24 * 60 * minute), '2w');
    assert.equal(createdAge(T0 + minute, T0), 'now', 'a clock behind the creation is never a negative age');
    for (const missing of [null, undefined, 'nope', Number.NaN]) {
      assert.equal(createdAge(missing, T0), '', `createdAt ${String(missing)}`);
    }
  });
});

// S4/S14: the marks a card's title row can carry, in the order the row ends with them —
// the pin of THIS session's in-progress card, then its live-status circle. The glyphs are
// spelled out here on purpose: what a reader sees is the contract, not a constant name.
const PIN = '\uf08d';
const CIRCLE = '●';
// A theme whose roles are visible in real escapes, so "painted with the warning role" and
// "painted with the gray one" are observable without depending on a colour, and the width
// measuring stays honest because the marks are ANSI, not extra characters.
const WARNING = '\x1b[33m';
const GRAY = '\x1b[2m';
function roleTheme(map) {
  return {
    fg: (role, text) => (map[role] === undefined ? String(text) : `${map[role]}${text}\x1b[0m`),
    bg: (_role, text) => String(text),
    bold: (text) => String(text),
  };
}

// A board whose `In progress` column is exactly `rows`, in the order the board model gives
// it (started first), each row `{ title, sessionId }`.
function inProgressBoard(rows) {
  let current = board.emptyBoard();
  rows.forEach((row, at) => {
    current = board.createTask(current, { title: row.title }, T0 + at).board;
    current = board.moveTask(current, current.nextId - 1, 'in_progress', {
      sessionId: row.sessionId, now: T0 + 1000 + at,
    }).board;
  });
  return current;
}

// The title rows of one column, top to bottom.
const titleRows = (lines, column) => lines.map((line) => cellsOf(line)[column]).filter((cell) => /^#\d/.test(cell));
const idsOf = (cells) => cells.map((cell) => Number(/^#(\d+)/.exec(cell)[1]));

describe('this session\'s cards come first, with a pin (S4)', () => {
  // Two of this session's cards sandwiched between two another session owns, so neither
  // the board's own order nor the reverse of it can pass for the rule.
  const mixed = () => inProgressBoard([
    { title: 'Older other', sessionId: 'sess-other' },
    { title: 'Mine one', sessionId: OWNER },
    { title: 'Mine two', sessionId: OWNER },
    { title: 'Newer other', sessionId: 'sess-other' },
  ]);

  test('the related cards lead the column, the rest keep the order the board gave them', () => {
    const rows = titleRows(mount({ board: mixed() }).screen(), 1);
    assert.deepEqual(idsOf(rows), [2, 3, 1, 4]);
  });

  test('a related card carries the pin at the far right, before its circle', () => {
    const rows = titleRows(mount({ board: mixed() }).screen(), 1);
    assert.match(rows[0], new RegExp(`Mine one +${PIN}${CIRCLE}$`));
    assert.match(rows[1], new RegExp(`Mine two +${PIN}${CIRCLE}$`));
    for (const other of [rows[2], rows[3]]) {
      assert.ok(!other.includes(PIN), other);
      assert.match(other, new RegExp(`${CIRCLE}$`), 'another session\'s card keeps its circle');
    }
  });

  test('backlog and done keep their order and carry no mark at all', () => {
    const lines = mount().screen();
    const expected = board.columns(sample());
    assert.deepEqual(idsOf(titleRows(lines, 0)), expected.backlog.map((task) => task.id));
    assert.deepEqual(idsOf(titleRows(lines, 2)), expected.done.map((task) => task.id));
    for (const cell of [...titleRows(lines, 0), ...titleRows(lines, 2)]) {
      assert.ok(!cell.includes(PIN) && !cell.includes(CIRCLE), cell);
    }
  });

  test('the focus band covers the whole title row, marks included', () => {
    // A theme whose band is visible as «…», so where the highlight ENDS is observable.
    const banded = {
      ...plainTheme,
      bg: (role, text) => (role === 'selectedBg' ? `«${text}»` : String(text)),
    };
    const m = mount({ board: mixed(), theme: banded });
    m.press('right');
    const focused = m.screen(140).map((line) => cellsOf(line)[1] || '').find((cell) => cell.includes('Mine one'));
    assert.match(focused, /^«#\d+ · .*»$/);
    assert.ok(focused.includes(`${PIN}${CIRCLE}»`), `the band closes after the marks: ${focused}`);
  });
});

describe('the live-status circle (S14)', () => {
  const two = () => inProgressBoard([
    { title: 'Live mine', sessionId: OWNER },
    { title: 'Idle other', sessionId: 'sess-other' },
  ]);
  const painted = (options = {}) => mount({ board: two(), ...options }).view.render(110);
  const rowOf = (lines, needle) => lines.find((line) => line.includes(needle));

  test('an open session draws the warning circle, a closed one the gray circle', () => {
    const lines = painted({ theme: roleTheme({ warning: WARNING, dim: GRAY }), sessionLive: (id) => id === OWNER });
    const live = rowOf(lines, 'Live mine');
    const idle = rowOf(lines, 'Idle other');
    assert.ok(live.includes(`${WARNING}${CIRCLE}\x1b[0m`), live);
    assert.ok(!live.includes(GRAY + CIRCLE), 'the working mark is never the idle one');
    assert.ok(idle.includes(`${GRAY}${CIRCLE}\x1b[0m`), idle);
    assert.ok(!idle.includes(WARNING), idle);
  });

  test('a theme that does not name `warning` paints the gray role instead, never raw text', () => {
    const lines = painted({ theme: roleTheme({ dim: GRAY }), sessionLive: (id) => id === OWNER });
    for (const needle of ['Live mine', 'Idle other']) {
      const row = rowOf(lines, needle);
      assert.ok(row.includes(`${GRAY}${CIRCLE}\x1b[0m`), row);
      assert.ok(!row.includes(WARNING), row);
    }
  });

  test('a card with no session draws no circle: `⚠ no session` already says it', () => {
    const orphan = sample();
    orphan.tasks.find((task) => task.id === 4).sessionId = null;
    const row = titleRows(mount({ board: orphan }).screen(), 1).find((cell) => cell.includes('Orphan'));
    assert.ok(!row.includes(CIRCLE), row);
    assert.ok(!row.includes(PIN), row);
  });

  test('a missing or throwing reader leaves every card idle, never crashed', () => {
    const theme = roleTheme({ warning: WARNING, dim: GRAY });
    for (const sessionLive of [undefined, () => { throw new Error('boom'); }, () => 'yes', () => undefined]) {
      const lines = painted({ theme, sessionLive });
      for (const needle of ['Live mine', 'Idle other']) {
        const row = rowOf(lines, needle);
        assert.ok(row.includes(`${GRAY}${CIRCLE}\x1b[0m`), `${needle}: ${row}`);
      }
    }
  });

  test('the marks never push the title out of a narrow column', () => {
    const long = inProgressBoard([{ title: 'z'.repeat(90), sessionId: OWNER }]);
    const view = mount({ board: long, sessionLive: () => true }).view;
    // A narrow card draws only the focused column; 40 columns have to hold a title that
    // cannot fit AND the two marks.
    view.handleInput('right');
    const lines = view.render(40);
    for (const line of lines) assert.equal(helpers.visibleWidth(line), 40);
    const title = strip(rowOf(lines, '#1 · z'));
    assert.match(title, /^│ #1 · z+.*…/);
    assert.match(title, new RegExp(`${PIN}${CIRCLE} *│$`));
  });
});

describe('the silent scroll aliases (S3)', () => {
  const DOWN = ['ctrl+j', 'ctrl+shift+j', 'shift+ctrl+j', '\x1b[106;5u', '\x1b[106;6u', '\x1b[27;5;106~'];
  const UP = ['ctrl+k', 'ctrl+shift+k', 'shift+ctrl+k', '\x1b[107;5u', '\x1b[107;6u', '\x1b[27;5;107~'];

  test('every alias moves the list exactly as ↓ and ↑ do, and none is printed', () => {
    for (const key of DOWN) {
      const m = mount();
      m.press(key, 'x');
      assert.deepEqual(m.actions.map((action) => action.task.id), [2], JSON.stringify(key));
      assert.doesNotMatch(m.text(), /ctrl/i);
    }
    for (const key of UP) {
      const m = mount();
      m.press('down', key, 'x');
      assert.deepEqual(m.actions.map((action) => action.task.id), [1], JSON.stringify(key));
    }
  });

  test('they scroll the detail instead of opening it', () => {
    // Nine rows leave five detail rows for seven lines, so the offset has room to move.
    const m = mount({ rows: 9 });
    m.press('enter');
    const before = m.text();
    assert.match(before, /Write docs/);
    m.press('ctrl+shift+j');
    const after = m.text();
    assert.doesNotMatch(after, /Backlog \(2\)/, 'still the detail, never the board');
    assert.doesNotMatch(after, /Write docs/, 'the detail scrolled');
    assert.match(after, /Status/);
    m.press('ctrl+k');
    assert.match(m.text(), /Write docs/, 'and ↑ walks back');
  });

  test('a bare LF moves the list instead of opening the detail, because the moves come first', () => {
    // A legacy terminal cannot tell ctrl+j from Enter: this matcher reports the same
    // byte as both, which is exactly the case the ordering exists for.
    const legacy = {
      ...helpers,
      matchesKey: (data, name) => data === name || (data === '\n' && name === 'ctrl+j'),
    };
    const m = mount({ helpers: legacy });
    m.press('\n', 'x');
    assert.deepEqual(m.actions.map((action) => action.task.id), [2], 'LF moved the card');
    assert.doesNotMatch(m.text(), /Status/, 'and never opened the detail');
  });

  test('no footer of any state names a ctrl alias', () => {
    const ready = { loading: false, rows: [{ number: 12, title: 'Add the board', state: 'OPEN' }], error: null };
    const states = [
      ['backlog', () => {}],
      ['in progress', (m) => m.press('right')],
      ['done', (m) => m.press('right', 'right')],
      ['detail', (m) => m.press('enter')],
      ['confirm', (m) => m.press('d')],
      ['new popup', (m) => m.press('n')],
      ['edit popup', (m) => m.press('e')],
      ['picker', (m) => m.press('right', 'p')],
    ];
    for (const [name, run] of states) {
      const m = mount({ pullRequests: ready });
      run(m);
      assert.doesNotMatch(m.text(170), /ctrl/i, name);
    }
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
    m.press('<', 'y');
    assert.equal(m.actions.at(-1).task.id, 3);
  });

  test('key release is ignored', () => {
    const m = mount();
    m.press('release');
    assert.deepEqual(m.actions, []);
  });
});

// S10/S11: the RELATED ISSUE. The create form and the edit popup of a backlog card relate a
// task to an issue through ONE more popup of the same family — never a host prompt, never a
// second modal system. The read is the panel's, so the view only lists the snapshot it is
// given and never touches `gh`.
describe('the issue picker (S10, S11)', () => {
  const ISSUES = [{ number: 12, title: 'Broken pane' }, { number: 7, title: 'Slow board' }];
  const ready = { loading: false, rows: ISSUES, error: null };
  const withIssue = (issue = 42) => board.editTask(sample(), 1, {
    title: 'Write docs', description: 'Document the board in the README.\nSecond line.', issue,
  }).board;
  // The keys the form uses for an issue are ALT CHORDS, because the popup is a text area:
  // a bare `i` or `u` is a letter the person is typing, and must stay one.
  const OPEN = 'alt+i';
  const CLEAR = 'alt+u';

  test('the create form offers the issue key and opens a box inside the board listing number and title', () => {
    const m = mount({ issues: ready });
    m.press('n');
    assert.match(boxFooter(m.screen()), /alt\+i issue/);
    m.press(OPEN);
    const lines = m.screen();
    const top = lines.findIndex((line) => line.includes('Pick an issue'));
    assert.match(lines[top], /╭─ ✿ Pick an issue/);
    assert.ok(top > 0 && top < lines.length - 1, 'drawn inside the board frame');
    assert.match(m.text(), /#12 Broken pane/);
    assert.match(m.text(), /#7 Slow board/);
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues'], 'the box asks for its list, nothing else');
    assert.equal(m.closed(), 0);
    // Its own footer lists scroll, assign and back, and no ctrl variant anywhere (S3).
    const footer = boxFooter(m.screen());
    assert.match(footer, /↑\/↓ scroll/);
    assert.match(footer, /enter assign/);
    assert.match(footer, /esc back/);
    assert.doesNotMatch(m.text(), /ctrl\+/);
  });

  test('picking an issue shows its number in the form, and enter saves the task with it', () => {
    const m = mount({ issues: ready });
    m.press('n');
    m.press('B', 'u', 'y');
    m.press(OPEN, 'down', 'enter');
    assert.doesNotMatch(m.text(), /Pick an issue/, 'the choice is a step of the same popup');
    assert.match(m.text(), /New task/);
    assert.match(m.text(), /issue: #7/);
    m.press('enter');
    const save = m.actions.filter((action) => action.type === 'save');
    assert.equal(save.length, 1);
    assert.equal(save[0].id, null);
    assert.equal(save[0].issue, 7);
    assert.deepEqual(controller.parseTaskText(save[0].text), { title: 'Buy', description: '' });
  });

  test('the issue keys are alt chords, so an ordinary letter is still text', () => {
    const m = mount({ issues: ready });
    m.press('n');
    for (const char of 'issue u i') m.press(char);
    assert.doesNotMatch(m.text(), /Pick an issue/);
    assert.deepEqual(m.actions, []);
    m.press('enter');
    assert.equal(controller.parseTaskText(m.actions[0].text).title, 'issue u i');
    assert.equal(m.actions[0].issue, null);
  });

  test('esc closes the picker back to the form and writes nothing, and the board is untouched', () => {
    const m = mount({ issues: ready });
    const before = m.screen();
    m.press('n', 'X', OPEN, 'escape');
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues']);
    assert.match(m.text(), /New task/);
    assert.doesNotMatch(m.text(), /Pick an issue/);
    m.press('escape');
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues']);
    assert.equal(m.closed(), 0);
    assert.match(m.text(), /Backlog \(2\)/);
    assert.deepEqual(m.screen(), before);
  });

  test('a missing snapshot asks the wiring once per open, says loading, and lists the answer', () => {
    const m = mount();
    m.press('n', OPEN);
    assert.deepEqual(m.actions, [{ type: 'load-issues' }]);
    assert.match(m.text(), /loading…/);
    m.view.setIssues(ready);
    assert.match(m.text(), /#12 Broken pane/);
    assert.doesNotMatch(m.text(), /loading…/);
    m.press('escape', OPEN);
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues', 'load-issues']);
  });

  test('a failed read shows its error line, picks nothing, and still closes with esc', () => {
    const m = mount({ issues: { loading: false, rows: [], error: 'gh CLI not installed' } });
    m.press('n', OPEN);
    assert.match(m.text(), /gh CLI not installed/);
    m.press('enter');
    assert.match(m.text(), /Pick an issue/, 'there is no row to assign');
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues']);
    m.press('escape');
    assert.match(m.text(), /New task/);
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues']);
  });

  test('c converts the picked issue into a task: its title and body become the form text', () => {
    const m = mount({ issues: ready });
    m.press('n', OPEN, 'down', 'c');
    assert.deepEqual(m.actions.filter((action) => action.type !== 'load-issues').map((action) => [action.type, action.number]), [['issue-draft', 7]]);
    assert.match(m.text(), /reading the issue/);
    m.view.setIssueDraft({ ok: true, issue: { number: 7, title: 'Slow board', body: 'It takes 3s.\nEvery key.' } });
    assert.doesNotMatch(m.text(), /Pick an issue/);
    assert.match(m.text(), /#7 Slow board/);
    m.press('enter');
    const action = m.actions.at(-1);
    assert.equal(action.type, 'save');
    assert.equal(action.id, null);
    assert.equal(action.issue, 7);
    assert.deepEqual(controller.parseTaskText(action.text), {
      title: '#7 Slow board', description: 'It takes 3s.\nEvery key.',
    });
  });

  test('a conversion whose read failed leaves the picker open with its error, writing nothing', () => {
    const m = mount({ issues: ready });
    m.press('n', OPEN, 'c');
    m.view.setIssueDraft({ ok: false, error: 'gh CLI not installed' });
    assert.match(m.text(), /Pick an issue/);
    assert.match(m.text(), /gh CLI not installed/);
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues', 'issue-draft']);
    m.press('escape', 'escape');
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues', 'issue-draft']);
    assert.match(m.text(), /Backlog \(2\)/);
  });

  test('a backlog card with no issue is given one inside its edit popup (S10)', () => {
    const m = mount({ issues: ready });
    m.press('e');
    assert.match(m.text(), /Edit task #1/);
    assert.match(boxFooter(m.screen()), /alt\+i issue/);
    m.press(OPEN, 'enter');
    assert.match(m.text(), /issue: #12/);
    m.press('enter');
    const action = m.actions.at(-1);
    assert.equal(action.type, 'save');
    assert.equal(action.id, 1);
    assert.equal(action.issue, 12);
    assert.deepEqual(controller.parseTaskText(action.text), {
      title: 'Write docs', description: 'Document the board in the README.\nSecond line.',
    });
  });

  test('a card that already has an issue is never re-assigned from the card', () => {
    const m = mount({ board: withIssue(42), issues: ready });
    m.press('e');
    assert.match(m.text(), /issue: #42/);
    assert.doesNotMatch(boxFooter(m.screen()), /alt\+i issue/);
    m.press(OPEN);
    assert.doesNotMatch(m.text(), /Pick an issue/);
    assert.deepEqual(m.actions, []);
  });

  test('alt+u clears the related issue of a backlog card, and enter writes null (S11)', () => {
    const m = mount({ board: withIssue(42) });
    m.press('e');
    assert.match(boxFooter(m.screen()), /alt\+u unassign/);
    m.press(CLEAR);
    assert.doesNotMatch(m.text(), /issue: #42/);
    assert.match(m.text(), /Edit task #1/);
    m.press('enter');
    const action = m.actions.at(-1);
    assert.equal(action.type, 'save');
    assert.equal(action.id, 1);
    assert.equal(action.issue, null);
  });

  test('esc after clearing writes nothing at all', () => {
    const m = mount({ board: withIssue(42) });
    const before = m.screen();
    m.press('e', CLEAR, 'escape');
    assert.deepEqual(m.actions, []);
    assert.equal(m.closed(), 0);
    assert.deepEqual(m.screen(), before, 'the board is exactly as it was');
  });

  test('an in-progress or done card never offers the edit popup, so neither offers the issue keys (S11)', () => {
    const m = mount({ board: withIssue(42), issues: ready });
    m.press('right', 'e', 'right', 'e');
    assert.deepEqual(m.actions, []);
    assert.doesNotMatch(m.text(), /Edit task|alt\+i issue|alt\+u unassign/);
  });

  test('no board key and no click reaches the board while the issue box is open', () => {
    const m = mount({ issues: ready });
    m.press('n', OPEN);
    for (const key of ['left', 'right', 'x', '>', '<', 'd', 'y', 'p', 'o', 'n', 'tab', 'home']) m.press(key);
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues'], 'only the box\'s own read left the board');
    const frame = m.screen();
    assert.equal(m.view.handleMouse({ type: 'click', button: 'left', x: 2, y: 3, width: 110, height: frame.length }), undefined);
    m.press('escape', 'escape');
    assert.match(m.text(), /Backlog \(2\)/);
  });

  test('it truncates at 60 or a short terminal like the other boxes, and never throws', () => {
    for (const [width, rows] of [[60, 24], [110, 24], [60, 7], [110, 7], [24, 7]]) {
      const m = mount({ rows, issues: ready });
      m.press('n', OPEN);
      const lines = m.view.render(width);
      assert.ok(lines.length <= rows, `${width}x${rows} paints ${lines.length} rows`);
      for (const line of lines) assert.equal(helpers.visibleWidth(line), width, `${width}x${rows}`);
      const top = lines.map(strip).findIndex((line) => line.includes('Pick an issue'));
      assert.ok(top >= 1 && top < lines.length - 1, `${width}x${rows}`);
    }
    const hostile = createTasksView({
      theme: { fg: () => { throw new Error('boom'); }, bold: () => { throw new Error('boom'); } },
      helpers, rowsAvailable: 24, board: sample(), sessionOf: sessions, sessionId: OWNER, sessionIds: [OWNER],
      issues: ready,
    });
    hostile.handleInput('n');
    hostile.handleInput(OPEN);
    assert.match(hostile.render(110).map(strip).join('\n'), /Pick an issue/);
  });

  test('the meta row paints the issue an assignment now puts on the card (S17)', () => {
    const assigned = board.editTask(sample(), 2, { title: 'Second', issue: 42 }).board;
    const lines = mount({ board: assigned }).screen(200);
    const at = lines.findIndex((line) => line.includes('#2 · Second'));
    assert.match(lines[at + 1], /#42/);
  });
});
