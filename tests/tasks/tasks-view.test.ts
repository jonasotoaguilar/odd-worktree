'use strict';
// tasks-board T2 (S3, S4, S5, S11, S13) and T1a (S1, S2, S12), tasks-panel-polish T2
// (S3, S5, S9, S13, S17, S18), tasks-panel-views T1-T6 (S1-S5, S7-S9):
// `lib/tasks/tasks-view.ts` — the kanban card and the views the panel shows in its body.
//
// Contract under test, as observable output only: the three columns with their
// counts, the `Tasks · <project>` frame title and the blank row under it, the two rows
// of every card (`#<id> · <title>` ending with the live-status circle and the
// age/issue/`ses:`/PR meta row ending with this session's pin), the age measured from
// the stamp its column means (S9), the aliases that scroll without ever being printed,
// the detail that prints exact dates only (S5), the create/edit view with its Title and
// Description fields (S3, S4, S8), the PR view and the issue view (S3, S7), the footer
// that lists only the keys the focused task can use, and the intents the keys hand to the
// wiring. The view never touches the board file or the session.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const board = require('../../lib/tasks/tasks-board.ts');
const controller = require('../../lib/tasks/tasks-controller.ts');
const { createTasksView, createdAge } = require('../../lib/tasks/tasks-view.ts');

// files-tasks-prompts S10: the language the brief is written in lives behind the published shell
// API, so a mount decides what the panel can read and persist.
const SHELL_SLOT = Symbol.for('odd-worktree/shell-api/v1');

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
// tasks-form-corrections S1: a NEW task's Description opens holding these four headings as REAL
// text — the whole description until the person edits or deletes them — so a save that leaves
// them alone persists them verbatim.
const GUIDE_HEADINGS = ['# Problem Statement', '# Proposed Solution', '# Alternatives Considered', '# Additional Context'];
// S9: the four sections are separated by ONE blank line, and the saved description is exactly
// what the field holds, so the prefill and what an untouched form writes are the same text.
const GUIDE = GUIDE_HEADINGS.join('\n\n');

// backlog: #1 "Write docs" (with description), #2 "Second"
// in_progress: #3 "Ship it" (named session), #4 "Orphan" (session gone)
// done: #5 "Closed" (PR 12, named session), #6 "Lost" (no session, PR 13)
function sample() {
  let current = board.emptyBoard();
  const add = (title, description?) => {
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

// S10: the same board with a related issue on `id`, so the issue key has a card to open.
function issuedBoard(issue, id = 1) {
  const current = sample();
  const task = current.tasks.find((entry) => entry.id === id);
  return board.editTask(current, id, { title: task.title, description: task.description, issue }).board;
}

const sessions = (id) => {
  if (id === 'sess-named-0001') return { id, name: 'Odd dedupe' };
  if (id === 'sess-gone-0002') return null;
  return undefined;
};
// The session the card belongs to in these tests: the owner of #3 and #5.
const OWNER = 'sess-named-0001';

// S10: a shell API whose `createStore` keeps ONE in-memory document per plugin id, with the same
// `get`/`set` shape the published store has — so a test reads exactly what the panel persisted.
function languageStore(initial = {}) {
  const documents = new Map(Object.entries(initial));
  const writes = [];
  const api = {
    schema: 'odd-worktree/shell-api',
    version: 1,
    createStore: () => ({
      get: (key, fallback) => (documents.has(key) ? documents.get(key) : fallback),
      set: (key, value) => { documents.set(key, value); writes.push([key, value]); },
    }),
  };
  return { api, documents, writes };
}

function mount(options: any = {}) {
  // S10: the language document, published the way the shell API publishes it. A mount that names
  // none is a session with no shell API at all: the panel reads `es` and persists nothing.
  if (options.shellApi === undefined) delete globalThis[SHELL_SLOT];
  else globalThis[SHELL_SLOT] = options.shellApi;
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
    canAssign: options.canAssign,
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
// The same cells UNTRIMMED: each is exactly its column's width, so where a mark ends and
// how much room the text leaves are observable where trimming would hide them (S1).
const rawCells = (line) => strip(line).split('│').slice(1, -1).map((cell) => cell.slice(1, -1));
// The two rows of one card of one column, untrimmed: `[titleRow, metaRow]`.
const cardRows = (lines, column, id) => {
  const at = lines.findIndex((line) => new RegExp(`^#${id} · `).test(rawCells(line)[column] || ''));
  return at < 0 ? [] : [rawCells(lines[at])[column], rawCells(lines[at + 1])[column]];
};
// The footer row of the panel: the row above its bottom rule. A view of this panel puts
// its own keys there, in the SAME row the board lists its own (S3).
const boxFooter = (screen) => {
  const bottom = screen.findIndex((line) => line.includes('╰'));
  return bottom < 0 ? '' : screen[bottom - 1];
};
// The rows of the create/edit view's Description, top to bottom, as plain text: the frame side,
// the field's own indent and the padding dropped, so a caret's exact COLUMN is what a test reads.
// The padding rows under the text are dropped, so the list is the field's own rows.
const formDescription = (screen) => {
  const at = screen.findIndex((line) => /^│ [› ] Description/.test(line));
  if (at < 0) return [];
  const rows = screen.slice(at + 1, screen.length - 2).map((line) => strip(line).replace(/^│ {3}/, '').replace(/ *│$/, ''));
  while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();
  return rows;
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

  // tasks-form-corrections S6/S7: the move into `In progress` is `s started` — a related letter,
  // and neither `<` nor `>` is printed any more.
  // tasks-form-corrections S6/S7: the move into `In progress` is `s started` — a related letter,
  // and neither `<` nor `>` is printed any more. S8: the move back out is `s cancel`.
  test('a backlog task offers edit, send and s started, never a claim', () => {
    const line = footer(mount());
    assert.match(line, /e edit/);
    assert.match(line, /x send/);
    assert.match(line, /s started/);
    assert.doesNotMatch(line, /c claim|> in progress/);
    assert.doesNotMatch(line, /[<>]/, `no footer prints the old move glyph: ${line}`);
  });

  test('an in-progress task this session owns offers s cancel, f done and a PR link', () => {
    const m = mount();
    m.press('right');
    const line = footer(m);
    assert.match(line, /s cancel/);
    assert.match(line, /f done/);
    assert.match(line, /p pr/);
    assert.doesNotMatch(line, /[<>]|e edit|x send|c claim/);
  });

  // S15: the manual moves belong to every session, so a backlog card offers `s started` and an
  // in-progress one offers `s cancel` and `f done` to the owner, to a `/warp` fork and to a
  // stranger.
  test('the move keys are offered to EVERY session (S15)', () => {
    for (const [name, options] of [
      ['the owner', {}],
      ['a /warp fork', { sessionId: 'sess-child', sessionIds: ['sess-child', OWNER] }],
      ['a stranger', { sessionId: 'sess-nobody', sessionIds: ['sess-nobody'] }],
    ]) {
      const inProgress = mount(options);
      inProgress.press('right');
      assert.match(footer(inProgress), /s cancel/, name);
      assert.match(footer(inProgress), /f done/, name);
      assert.match(footer(mount(options)), /s started/, name);
    }
  });

  test('a /warp fork moves its ancestor\'s card by hand, after the confirmation (S15)', () => {
    const m = mount({ sessionId: 'sess-child', sessionIds: ['sess-child', OWNER] });
    m.press('right');
    assert.match(footer(m), /s cancel/);
    // Asking first: the key alone writes nothing and hands nothing over.
    m.press('s');
    assert.deepEqual(m.actions, []);
    assert.match(footer(m), /enter cancel #3/);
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
    assert.match(line, /s cancel/);
    assert.match(line, /f done/);
    assert.match(line, /d delete/);
    assert.doesNotMatch(line, /p pr|e edit|x send|c claim/);
    // The PR key is refused too, not merely hidden: linking one is still the owner's.
    m.press('p', 'e', 'x');
    assert.deepEqual(m.actions, []);
  });

  test('an in-progress card the exact session owns offers `s cancel` unconditionally', () => {
    const m = mount();
    m.press('right');
    const line = footer(m);
    assert.match(line, /s cancel/);
    assert.match(line, /f done/);
    assert.match(line, /p pr/);
    // The key asks first, then hands the intent over so the wiring decides and can say
    // why it refused.
    m.press('s');
    assert.deepEqual(m.actions, []);
    assert.match(footer(m), /enter cancel #3/);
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
    assert.doesNotMatch(line, /s started|s cancel|f done|[<>]|p pr|e edit|x send|c claim/);
  });

  test('open PR appears only when the focused task has one', () => {
    const m = mount();
    assert.doesNotMatch(footer(m), /o open pr/);
    m.press('right', 'right');
    assert.match(footer(m), /o open pr/);
  });

  test('open issue appears only when the focused task carries one, and i opens it there (S10)', () => {
    const m = mount();
    assert.doesNotMatch(footer(m), /i open issue/);
    // The key is refused too, not merely hidden: no card, no `open-issue`.
    m.press('i');
    assert.deepEqual(m.actions, []);
    assert.equal(m.closed(), 0);
    const withIssue = mount({ board: issuedBoard(77) });
    assert.match(footer(withIssue), /i open issue/);
    withIssue.press('i');
    assert.deepEqual(withIssue.actions.map((a) => [a.type, a.task.issue]), [['open-issue', 77]]);
    assert.equal(withIssue.closed(), 0, 'opening a browser leaves the card open');
  });

  test('a card with a PR and an issue offers both, and o still opens the PR', () => {
    let current = board.createTask(board.emptyBoard(), { title: 'Both', issue: 77 }, T0).board;
    current = board.moveTask(current, 1, 'in_progress', { sessionId: OWNER, now: T0 + 1 }).board;
    current = board.linkPr(current, 1, 21, T0 + 2, { sessionId: OWNER }).board;
    const m = mount({ board: current });
    m.press('right', 'right');
    const line = footer(m);
    assert.match(line, /o open pr/);
    assert.match(line, /i open issue/);
    assert.ok(line.indexOf('o open pr') < line.indexOf('i open issue'));
    m.press('o');
    assert.deepEqual(m.actions.map((a) => [a.type, a.task.prNumber]), [['open-pr', 21]]);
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

  // S13/S14 and tasks-brief S1: the detail leads with the card's own identity, ONE row, and the description gets its own
  // coloured heading. The heading wears the same role the panel paints its headings with and
  // the description body stays in the value role; both are made visible here, so which role a
  // row was painted with is observable without depending on a colour.
  const HEADING = '\x1b[35m';
  const BODY = '\x1b[97m';
  const roleRows = () => mount({ theme: roleTheme({ customMessageLabel: HEADING, text: BODY, dim: GRAY }) });
  // A detail row as plain text: the frame's sides and the padding dropped.
  const bare = (line) => strip(line).replace(/│/g, '').trim();

  test('its first row is the card\'s own `#<id> · <title>`, and the stamps follow it (S13, S1)', () => {
    const first = mount();
    first.press('enter');
    const lines = first.screen();
    // The row under the top rule is the detail's own blank margin, so the identity is the
    // next one: the number and the title share it, exactly as the card prints them, and the
    // title never gets a row of its own.
    assert.equal(bare(lines[2]), '#1 · Write docs', `the identity row: |${lines[2]}|`);
    assert.equal(bare(lines[3]), '', `one blank row under it: |${lines[3]}|`);
    // The number is the task's own, never a fixed `#1`: the next card leads with its own.
    const second = mount();
    second.press('down', 'enter');
    assert.equal(bare(second.screen()[2]), '#2 · Second', `|${second.screen()[2]}|`);
    // The stamps keep their order under the identity, and the description stays last.
    const rows = lines.slice(2, -2);
    const at = (needle) => rows.findIndex((line) => bare(line).startsWith(needle));
    assert.ok(at('Status') > 1, `the stamps come after the identity: |${rows[at('Status')]}|`);
    assert.ok(at('Status') < at('Created'), 'Status before Created');
    assert.ok(at('Created') < at('Description'), 'every stamp before the description');
    assert.ok(at('Description') < at('Document the board'), 'and the body after its heading');
  });

  test('the identity row paints the number dim and the title in the title role (S1)', () => {
    const m = roleRows();
    m.press('enter');
    const row = m.view.render(110).find((line) => strip(line).includes('#1 · Write docs'));
    assert.ok(row !== undefined, 'no identity row');
    // The number and its separator are one dim run, the title another in the panel's title
    // role: the two halves of the card's own line, told apart by colour and never by a row.
    assert.ok(row.includes(`${GRAY}#1 · \x1b[0m`), row);
    assert.ok(row.includes(`${HEADING}Write docs`), row);
  });

  test('the description has its own coloured `Description` heading, one blank row under the stamps (S14)', () => {
    const m = roleRows();
    m.press('enter');
    const painted = m.view.render(110);
    const lines = painted.map(strip);
    const at = lines.findIndex((line) => bare(line) === 'Description');
    assert.ok(at > 0, `no Description heading:\n${lines.join('\n')}`);
    // ONE blank row separates the stamps from the heading, so the description is never
    // visually joined to them.
    assert.equal(bare(lines[at - 1]), '', `|${lines[at - 1]}|`);
    assert.notEqual(bare(lines[at - 2]), '', 'exactly one blank row, not two');
    // The heading wears the panel's heading role and never the body one.
    assert.ok(painted[at].includes(`${HEADING}Description`), painted[at]);
    assert.ok(!painted[at].includes(BODY), painted[at]);
    // The description lines follow it, wrapped as before, in the body role.
    assert.match(lines[at + 1], /Document the board in the README\./);
    assert.match(lines[at + 2], /Second line\./);
    for (const row of [painted[at + 1], painted[at + 2]]) {
      assert.ok(row.includes(BODY), row);
      assert.ok(!row.includes(HEADING), row);
    }
  });

  test('a task with no description keeps the heading over its placeholder (S14)', () => {
    const m = roleRows();
    m.press('down', 'enter');
    const painted = m.view.render(110);
    const lines = painted.map(strip);
    const at = lines.findIndex((line) => bare(line) === 'Description');
    assert.ok(at > 0, `no Description heading:\n${lines.join('\n')}`);
    assert.ok(painted[at].includes(`${HEADING}Description`), painted[at]);
    // The empty section keeps the row it always printed, in its own dim role.
    assert.match(lines[at + 1], /\(no description\)/);
    assert.ok(painted[at + 1].includes(GRAY), painted[at + 1]);
  });

  test('the detail offers i open issue for a card that has one, and opens it there (S10)', () => {
    const withIssue = mount({ board: issuedBoard(77) });
    withIssue.press('enter');
    assert.match(footerOf(withIssue.screen(170)), /i open issue/);
    withIssue.press('i');
    assert.deepEqual(withIssue.actions.map((a) => [a.type, a.task.issue]), [['open-issue', 77]]);
    assert.equal(withIssue.closed(), 0, 'the detail stays up and the card with it');
    assert.match(withIssue.text(), /Write docs/);
    withIssue.press('escape');
    assert.match(withIssue.text(), /Backlog \(2\)/, 'esc still returns to the board');
    // A card with no issue offers neither the entry nor the key in its detail.
    const plain = mount();
    plain.press('enter');
    assert.doesNotMatch(footerOf(plain.screen(170)), /i open issue/);
    plain.press('i');
    assert.deepEqual(plain.actions, []);
    assert.match(plain.text(), /Write docs/, 'and i does not close the detail');
  });
  test('the detail says which issue the task relates, or that it creates its own (S5)', () => {
    const linked = mount({ board: issuedBoard(15) });
    linked.press('enter');
    const rows = linked.screen().map(bare);
    assert.ok(rows.some((row) => /^Issue\s+#15$/.test(row)), `the issue row: ${rows.join(' | ')}`);
    assert.ok(!rows.some((row) => /creates the issue/.test(row)), 'a related issue is not a mark');
    assert.match(footerOf(linked.screen(170)), /i open issue/);

    // The mark a card carries is THE thing this row exists for: the detail says so when no issue
    // can, and the card's number shape is not invented for it.
    const marked = mount({ board: board.createTask(board.emptyBoard(), {
      title: 'Write docs', description: 'Document the board in the README.\nSecond line.', createIssue: true,
    }, T0).board });
    marked.press('enter');
    const markedRows = marked.screen().map(bare);
    assert.ok(markedRows.some((row) => /^Issue\s+creates the issue$/.test(row)), `the mark row: ${markedRows.join(' | ')}`);
    assert.doesNotMatch(footerOf(marked.screen(170)), /i open issue/, 'a mark is no issue to open');

    // Neither: no Issue row at all, exactly as the card paints no cell.
    const plain = mount();
    plain.press('enter');
    assert.ok(!plain.screen().map(bare).some((row) => /^Issue\b/.test(row)), 'no issue and no mark says nothing');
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

  test('its detail prints the exact date and time and no relative age or duration (S5)', () => {
    const stamp = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
    for (const ago of [14 * DAY, 5 * HOUR, 0]) {
      const doneAt = RENDER_NOW - ago;
      const m = mount({ board: closedAt(doneAt) });
      doneFocus(m);
      m.press('enter');
      assert.match(m.text(), new RegExp(`Done\\s+${stamp(doneAt)}`), `Done for ${ago}`);
      // The kanban's own age cell stays where it belongs: this is the detail, and every
      // date field here ends with the date.
      for (const line of m.screen()) {
        if (/^│\s+(Created|Started|Done|Reopened)\b/.test(line)) assert.doesNotMatch(line, /·/, line);
      }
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

  test('a done card offers no PR key at all, and p asks for no read and opens nothing (S9)', () => {
    const m = mount({ board: closedAt(RENDER_NOW - DAY) });
    doneFocus(m);
    assert.match(footer(m), /r reopen/);
    assert.doesNotMatch(footer(m), /p pr/);
    m.press('p');
    assert.deepEqual(m.actions, [], 'the PR read is never requested for a closed task');
    assert.doesNotMatch(m.text(), /Link a PR to/);
  });

  test('no session can link a PR to a closed task: the key is offered to none of them (S9)', () => {
    for (const [name, options] of [
      ['its old owner', {}],
      ['a /warp fork', { sessionId: 'sess-child', sessionIds: ['sess-child', OWNER] }],
      ['a stranger', { sessionId: 'sess-nobody', sessionIds: ['sess-nobody'] }],
    ] as any) {
      const m = mount({ board: closedAt(RENDER_NOW - DAY), ...options });
      doneFocus(m);
      assert.doesNotMatch(footer(m), /p pr/, name);
      m.press('p');
      assert.deepEqual(m.actions, [], name);
    }
  });

  test('a done card that already has a PR offers no p and refuses it, while o still opens it (S9)', () => {
    const m = mount();
    doneFocus(m);
    assert.doesNotMatch(footer(m), /p pr/);
    assert.match(footer(m), /o open pr/);
    m.press('p');
    assert.deepEqual(m.actions, [], 'no selector and no read');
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

  test('e opens the edit view and n the new one, instead of handing an intent out', () => {
    const m = mount();
    m.press('e');
    assert.deepEqual(m.actions, []);
    assert.match(m.text(), /Edit task #1/);
    m.press('escape', 'n');
    assert.match(m.text(), /New task/);
    assert.deepEqual(m.actions, []);
  });

  // tasks-form-corrections S4/S7: `<` and `>` are SILENT compatibility alternates — they still
  // make the same three manual moves, and no footer, plain or confirming, prints either glyph.
  test('the silent < and > make the same moves, and no footer prints either glyph (S4, S7)', () => {
    const m = mount();
    assert.doesNotMatch(footerOf(m.screen(170)), /[<>]/);
    m.press('>');
    assert.deepEqual(m.actions, [], 'the move asks first (S15)');
    assert.match(footerOf(m.screen(170)), /enter started #1/, 'the confirmation names the move');
    assert.doesNotMatch(footerOf(m.screen(170)), /[<>]/, 'and never a glyph');
    m.press('y');
    assert.deepEqual(m.actions[0], { type: 'move', to: 'in_progress', task: m.actions[0].task });
    m.press('right', '<', 'y');
    assert.equal(m.actions[1].to, 'backlog');
    m.press('>', 'y');
    assert.equal(m.actions[2].to, 'done');
    assert.doesNotMatch(footerOf(m.screen(170)), /[<>]/);
  });

  // tasks-form-corrections S6/S7: the advertised keys are RELATED LETTERS — `s` starts a backlog
  // card, `s` cancels an in-progress one (S8) and `f` finishes it — and each one still asks first.
  test('s starts a backlog card, and s and f cancel and finish an in-progress one (S6, S7, S8)', () => {
    const m = mount();
    assert.match(footerOf(m.screen(170)), /s started/);
    m.press('s');
    assert.deepEqual(m.actions, [], 'starting asks first');
    assert.match(footerOf(m.screen(170)), /enter started #1/);
    m.press('y');
    assert.deepEqual(m.actions[0], { type: 'move', to: 'in_progress', task: m.actions[0].task });
    m.press('right');
    assert.match(footerOf(m.screen(170)), /s cancel/);
    assert.match(footerOf(m.screen(170)), /f done/);
    m.press('s');
    assert.equal(m.actions.length, 1, 'cancelling asks first too');
    assert.match(footerOf(m.screen(170)), /enter cancel #3/);
    m.press('escape');
    m.press('f');
    assert.equal(m.actions.length, 1, 'finishing asks first as well');
    assert.match(footerOf(m.screen(170)), /enter done #3/);
    m.press('enter');
    assert.deepEqual(m.actions.map((a) => [a.type, a.to]), [['move', 'in_progress'], ['move', 'done']]);
  });

  test('p opens the PR picker on an owned in-progress task, for MY open pull requests, and o opens one wherever it is', () => {
    const m = mount();
    m.press('right', 'p');
    assert.deepEqual(m.actions.map((a) => [a.type, a.scope]), [['load-prs', 'mine']]);
    assert.match(m.text(), /Link a PR to #3/);
    m.press('escape');
    m.press('right', 'o');
    assert.equal(m.actions.at(-1).type, 'open-pr');
  });

  test('d asks first; enter or y deletes from any column, anything else cancels', () => {
    const m = mount();
    m.press('d');
    assert.deepEqual(m.actions, []);
    // S3: the footer offers `enter` alone, and never prints `y`.
    assert.match(footerOf(m.screen(170)), /enter delete #1/);
    assert.doesNotMatch(footerOf(m.screen(170)), /\by\b/);
    m.press('escape');
    assert.deepEqual(m.actions, []);
    assert.equal(m.closed(), 0);
    m.press('d', 'enter');
    assert.deepEqual(m.actions.map((a) => a.type), ['delete']);
    // `y` is still the same confirmation.
    m.press('d', 'y');
    assert.deepEqual(m.actions.map((a) => a.type), ['delete', 'delete']);
    // A stranger deletes another session's in-progress task the same way.
    const stranger = mount({ sessionIds: ['sess-nobody'] });
    stranger.press('right', 'd', 'enter');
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
  const cases: any = [
    ['backlog to in progress', null, 's', 'enter started #1', { to: 'in_progress', id: 1 }],
    ['in progress to backlog', 'right', 's', 'enter cancel #3', { to: 'backlog', id: 3 }],
    ['in progress to done', 'right', 'f', 'enter done #3', { to: 'done', id: 3 }],
  ];

  for (const [name, focus, key, confirmation, expected] of cases) {
    test(`${name} succeeds from a different session, and asks first`, () => {
      const m = mount(stranger);
      if (focus !== null) m.press(focus);
      m.press(key);
      assert.deepEqual(m.actions, [], 'nothing is written before the confirmation');
      assert.ok(footer(m).includes(confirmation), footer(m));
      assert.doesNotMatch(footer(m), /\by\b/, 'y is never printed (S3)');
      m.press('enter');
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
    back.press('right', 's');
    assert.match(footer(back), /enter cancel #3/);
    assert.match(footer(back), /esc cancel/);
    assert.doesNotMatch(footer(back), /delete|reopen/);
    const forward = mount();
    forward.press('s');
    assert.match(footer(forward), /enter started #1/);
    const done = mount();
    done.press('right', 'f');
    assert.match(footer(done), /enter done #3/);
  });

  test('a confirmation dies with its card: the next one is never moved by the same y', () => {
    const m = mount();
    m.press('s');
    m.view.setBoard(board.deleteTask(sample(), 1).board);
    m.press('y');
    assert.deepEqual(m.actions, []);
  });
});

// S3: ONE confirmation key for every ask of the panel — `enter`. `y` still confirms, and the
// footer never prints it: the entry names the key the person is offered and what it will do
// (`enter delete #3`, `enter started #3`, `enter save #3`).
describe('enter is the confirmation key of every ask (S3)', () => {
  const footer = (m) => footerOf(m.screen(170));
  const cases: any = [
    ['delete', (m) => m.press('d'), 'enter delete #1', ['delete', 1]],
    ['backlog to in progress', (m) => m.press('s'), 'enter started #1', ['move', 1]],
    ['in progress to backlog', (m) => m.press('right', 's'), 'enter cancel #3', ['move', 3]],
    ['in progress to done', (m) => m.press('right', 'f'), 'enter done #3', ['move', 3]],
    ['reopen', (m) => m.press('right', 'right', 'r'), 'enter reopen #6', ['reopen', 6]],
  ];

  for (const [name, ask, entry, expected] of cases) {
    test(`${name}: the footer offers enter and never y, and enter confirms it`, () => {
      const m = mount();
      ask(m);
      const line = footer(m);
      assert.ok(line.includes(entry), `${name}: ${line}`);
      assert.doesNotMatch(line, /\by\b/, `${name}: y is never printed: ${line}`);
      assert.match(line, /esc cancel/);
      assert.deepEqual(m.actions, [], `${name}: nothing is written before the confirmation`);
      m.press('enter');
      assert.deepEqual(m.actions.map((a) => [a.type, a.task.id]), [expected], name);
    });

    test(`${name}: y confirms exactly as enter does`, () => {
      const m = mount();
      ask(m);
      m.press('y');
      assert.deepEqual(m.actions.map((a) => [a.type, a.task.id]), [expected], name);
    });
  }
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
    assert.match(footer(m), /enter reopen #6/);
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

  test('reopen coexists with the PR key a done card already has, and a done card takes no new PR (S9, S16)', () => {
    const withPr = mount();
    withPr.press('right', 'right');
    assert.match(footer(withPr), /r reopen/);
    assert.match(footer(withPr), /o open pr/);
    assert.doesNotMatch(footer(withPr), /p pr/);
    const noPr = mount({ board: closedByHand() });
    noPr.press('right', 'right');
    assert.match(footer(noPr), /r reopen/);
    assert.doesNotMatch(footer(noPr), /p pr/);
  });

  test('the detail shows a Reopened row with its exact date, and nothing without the field', () => {
    const reopenedAt = RENDER_NOW - 2 * DAY;
    const stamp = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
    const m = mount({ board: reopenedCard(reopenedAt) });
    m.press('enter');
    assert.match(m.text(), new RegExp(`Reopened\\s+${stamp(reopenedAt)}`));
    assert.doesNotMatch(m.text(), /· 2d/, 'no relative age follows a date (S5)');
    // The original close the card keeps is still printed beside it.
    assert.match(m.text(), /Done\s+\d{4}-\d\d-\d\d \d\d:\d\d/);
    const plain = mount();
    plain.press('right', 'right', 'enter');
    assert.doesNotMatch(plain.text(), /Reopened/);
  });
});

describe('the create/edit view (S3, S4, S8)', () => {
  // S3: a VIEW of this panel, exactly like the detail. The panel's body is replaced, the
  // frame stays — so its screen has ONE top rule, ONE bottom rule, nothing indented into a
  // box and its keys in the frame's OWN footer row.
  const oneFrame = (lines, label) => {
    assert.equal(lines.filter((line) => line.includes('╭')).length, 1, `${label}: one top rule`);
    assert.equal(lines.filter((line) => line.includes('╰')).length, 1, `${label}: one bottom rule`);
  };

  test('n opens it as the panel body — no second box, its own keys in the frame footer', () => {
    const m = mount();
    m.press('n');
    const lines = m.screen();
    oneFrame(lines, 'new task');
    assert.match(lines[0], /╭─ ✿ Tasks/);
    assert.match(lines[1], /New task/, 'the view starts on the row under the title rule');
    assert.equal(lines[1].indexOf('New task'), 2, 'and it is not indented into a box');
    assert.match(footerOf(lines), /esc cancel/);
    assert.equal(m.closed(), 0);
  });

  test('its rows fill the body region the columns fill, at every width and height', () => {
    for (const [width, rows] of [[60, 24], [110, 24], [60, 7], [110, 7], [24, 7]]) {
      const m = mount({ rows });
      m.press('n');
      const lines = m.view.render(width);
      assert.ok(lines.length <= rows, `${width}x${rows} paints ${lines.length} rows`);
      for (const line of lines) assert.equal(helpers.visibleWidth(line), width, `${width}x${rows}`);
      const plain = lines.map(strip);
      oneFrame(plain, `${width}x${rows}`);
      assert.equal(plain[1].indexOf('New task'), 2, `${width}x${rows}: the heading is not centered`);
      // Every body row spans the panel: the frame's rail is the only thing left of it.
      for (const line of plain.slice(1, -1)) assert.ok(line.startsWith('│ '), line);
    }
  });

  test('the Title and the Description are two fields, with the marker and the caret on the focused one', () => {
    const m = mount();
    m.press('e');
    const row = (needle) => m.screen().find((line) => line.includes(needle));
    assert.match(row('Title'), /^│ › Title +Write docs▏/, 'the marker and the caret are on the title');
    assert.match(row('Description'), /^│ {3}Description/);
    m.press('tab');
    assert.match(row('Title'), /^│ {3}Title +Write docs +│$/);
    assert.doesNotMatch(row('Title'), /▏/, 'the caret left the title with the focus');
    assert.match(row('Description'), /^│ › Description/);
    assert.match(row('Second line.'), /Second line\.▏/, 'the caret is at the end of the description');
    m.press('shift+tab');
    assert.match(row('Title'), /^│ › Title/);
    assert.match(row('Description'), /^│ {3}Description/);
  });

  // tasks-form-corrections S4: one footer entry names ONE key — the base one. The alternate keeps
  // working, because other operating systems send it, but no row anywhere prints it.
  test('the field entry names tab alone, and shift+tab still switches the field (S4)', () => {
    const m = mount();
    const boardFooter = footerOf(m.screen(170));
    m.press('n');
    const footer = footerOf(m.screen(170));
    assert.match(footer, /tab field/);
    assert.doesNotMatch(footer, /shift\+tab/, `one key per entry: ${footer}`);
    assert.doesNotMatch(m.text(170), /shift\+tab/, 'and no other row of the view prints it');
    m.press('shift+tab');
    assert.match(m.screen().find((line) => line.includes('Description')), /^│ › Description/, 'the alternate still works');
    assert.match(m.screen().find((line) => line.includes('Title')), /^│ {3}Title/, 'and it moved the focus back');
    // The board's own footer is untouched by the rule and still lists the keys it always did.
    m.press('escape');
    assert.equal(footerOf(m.screen(170)), boardFooter);
  });

  test('enter breaks a line inside the description, and the title takes it as nothing at all (S5)', () => {
    const typed = mount();
    typed.press('n');
    typed.press('B', 'u', 'y');
    typed.press('tab');
    // S1: the prefill ends on a blank line, so the first keystroke starts a line of its own under
    // the last heading — the text is the field's own and no keystroke replaces it.
    typed.press('I', 't');
    typed.press('enter');
    assert.deepEqual(typed.actions, [], 'a line, never a save');
    const rows = typed.screen();
    assert.ok(rows.some((line) => /^│ {3}It +│$/.test(line)), 'the description kept the break');
    typed.press('b', 'r');
    typed.press('ctrl+s');
    assert.deepEqual(typed.actions, [], 'the save asks first (S6)');
    typed.press('enter');
    const saved = typed.actions.at(-1);
    assert.equal(saved.type, 'save');
    assert.equal(saved.id, null);
    assert.deepEqual(controller.parseTaskText(saved.text), {
      title: 'Buy',
      description: '# Problem Statement\n\n# Proposed Solution\n\n# Alternatives Considered\n\n# Additional Context\nIt\nbr',
    });

    // S6: `ctrl+s` from either field asks first, and the confirmed save writes it.
    const fromTitle = mount();
    fromTitle.press('n', 'T', 'ctrl+s', 'enter');
    assert.equal(fromTitle.actions.at(-1).type, 'save');
    assert.deepEqual(controller.parseTaskText(fromTitle.actions.at(-1).text), { title: 'T', description: GUIDE });

    const fromDescription = mount();
    fromDescription.press('n', 'T', 'tab', 'D', 'ctrl+s', 'enter');
    assert.deepEqual(controller.parseTaskText(fromDescription.actions.at(-1).text), {
      title: 'T',
      description: '# Problem Statement\n\n# Proposed Solution\n\n# Alternatives Considered\n\n# Additional Context\nD',
    });
  });

  // tasks-form-corrections S1: the headings are REAL text in the field, never a placeholder
  // painted in its place.
  test('a new task\'s Description opens holding the four headings as real text (S1)', () => {
    const TEXT = '\x1b[97m';
    const DIM = '\x1b[2m';
    const m = mount({ theme: roleTheme({ dim: DIM, text: TEXT }) });
    m.press('n');
    const painted = m.view.render(110);
    const lines = painted.map(strip);
    let previous = -1;
    for (const heading of GUIDE_HEADINGS) {
      const at = lines.findIndex((line) => line.includes(heading));
      assert.ok(at > previous, `the description is missing ${heading}, in order:\n${lines.join('\n')}`);
      // A value like any other, never the dim placeholder role: the field HOLDS it.
      assert.ok(painted[at].includes(TEXT), `${heading} is not painted as text: ${painted[at]}`);
      assert.ok(!painted[at].includes(DIM), `${heading} is painted dim, as a placeholder: ${painted[at]}`);
      previous = at;
    }
    // The caret belongs to the field that has the focus and sits on the blank line the prefill
    // ends with, so it never leads a heading the way a placeholder's caret did.
    assert.equal(painted.some((line) => line.includes('▏# Problem')), false, 'no caret stands in front of a heading');
    m.press('tab');
    const after = m.screen();
    const at = after.findIndex((line) => line.includes('# Additional Context'));
    assert.match(after[at], /# Additional Context +│$/, 'the last heading holds no caret of its own');
    assert.match(after[at + 1], /^│ {3}▏ +│$/, 'the caret sits on a line of its own under it');
  });

  test('an untouched new task saves the four headings verbatim, the trailing blank line trimmed (S1)', () => {
    const untouched = mount();
    untouched.press('n', 'T', 'ctrl+s', 'enter');
    const saved = untouched.actions.at(-1);
    assert.equal(saved.type, 'save');
    // What the field held is what is written: no keystroke was needed to "keep" it. The blank
    // line the prefill ends with is dropped on the way out — the form's own text format trims
    // both fields (`controller.taskText`), so the saved description is the four headings.
    assert.deepEqual(controller.parseTaskText(saved.text), { title: 'T', description: GUIDE });
    // The prefill belongs to the CREATE flow: an existing card with an EMPTY description keeps the
    // empty field it always had, so nothing is ever prefilled onto somebody else's task. Card #2 is
    // the one with no description at all (#1 has one), which is the case the rule is about.
    const editing = mount();
    editing.press('down', 'e', 'tab');
    assert.match(editing.text(), /Edit task #2/);
    assert.doesNotMatch(editing.text(), new RegExp(GUIDE_HEADINGS.join('|')), 'an edit is never prefilled');
  });

  test('the prefilled text follows its caret like typed text (S1, S9)', () => {
    // A short card leaves room for less than the prefill, and there is no placeholder path left to
    // pin a window: the field follows its CARET, so it opens on the end of its text and `↑` walks
    // the caret — and the window with it — back through the headings.
    const m = mount({ rows: 10 });
    m.press('n', 'tab');
    const head = m.text(60);
    assert.ok(m.screen(60).some((line) => /^│ {3}▏ +│$/.test(line)), 'the caret and the end of the text are on screen');
    assert.doesNotMatch(head, /# Problem Statement/, 'the first heading is behind the scroll, as at the end of any long text');
    assert.match(footerOf(m.screen(60)), /↑\/↓ caret/, 'the description has a caret to walk, so the key is offered');
    const frame = m.screen(60);
    assert.equal(frame.length, 10, 'the card keeps its height');
    for (const row of frame) assert.equal(helpers.visibleWidth(row), 60, `|${row}|`);
    m.press('up', 'up', 'up', 'up', 'up', 'up', 'up');
    assert.match(m.text(60), /# Problem Statement/, 'the arrows walk the caret back through the text');
    m.press('down', 'down', 'down', 'down', 'down', 'down', 'down', 'z');
    assert.ok(m.screen(60).some((line) => /^│ {3}z▏/.test(line)), 'a keystroke lands where the caret was left, on its own line');
  });

  test('the footer lists exactly the view\'s keys, and the arrow key only while there is a caret to walk', () => {
    const m = mount();
    m.press('n');
    const footer = footerOf(m.screen(170));
    assert.match(footer, /tab field/);
    assert.match(footer, /ctrl\+s save/);
    assert.match(footer, /alt\+c clear/);
    assert.match(footer, /alt\+i issue/);
    assert.match(footer, /esc cancel/);
    assert.doesNotMatch(footer, /enter/, `the title offers no enter (S5): ${footer}`);
    assert.doesNotMatch(footer, /↑\/↓/, 'the prefilled description still fits, so there is nothing to walk');
    assert.equal(footer.split(' · ').length, 5, `exactly five entries: ${footer}`);
    m.press('tab');
    assert.match(footerOf(m.screen(170)), /enter newline/, 'enter says what it does on the focused field');
    m.press(Array.from({ length: 40 }, (_, at) => `line ${at}`).join('\n'));
    assert.match(footerOf(m.screen(170)), /↑\/↓ caret/, 'the description really has a caret to walk now');
  });

  // tasks-form-corrections S2: ONE chord empties BOTH fields of the form, and only them.
  test('alt+c empties both fields, and the issue it holds survives (S2)', () => {
    const issues = { loading: false, rows: [{ number: 12, title: 'Broken pane' }], error: null };
    const m = mount({ issues });
    const before = m.screen();
    m.press('n', 'B', 'u', 'y');
    m.press('alt+i', 'enter');
    m.press('tab', 'n', 'o', 't', 'e');
    assert.ok(m.screen().some((line) => /^│ {3}note▏/.test(line)), 'the typed text starts on its own line');
    assert.match(m.text(), /issue: #12/);
    m.press('alt+c');
    assert.match(m.screen().find((line) => line.includes('Title')), /^│ {3}Title +│$/, 'the title is empty');
    assert.ok(m.screen().some((line) => /^│ {3}▏ +│$/.test(line)), 'the description is empty, with its caret alone');
    assert.doesNotMatch(m.text(), /Buy|note|# Problem Statement|# Additional Context/, 'the description is empty too');
    assert.match(m.text(), /issue: #12/, 'the related issue is not a field and is never cleared');
    assert.doesNotMatch(boxFooter(m.screen(170)), /alt\+c clear/, 'nothing left to clear, so no key');
    // A bare `c` is still a letter: the clear is an ALT chord, for the same reason `alt+i` is.
    m.press('tab', 'c');
    assert.match(m.screen().find((line) => line.includes('Title')), /^│ › Title +c▏/);
    m.press('ctrl+s', 'enter');
    const saved = m.actions.at(-1);
    assert.equal(saved.type, 'save');
    assert.equal(saved.id, null);
    assert.equal(saved.issue, 12, 'the pick alt+i made survives the chord and the save');
    assert.deepEqual(controller.parseTaskText(saved.text), { title: 'c', description: '' });
    // The card is not touched either: the same chord plus a discard writes nothing at all.
    const cancelling = mount({ issues });
    cancelling.press('n', 'a', 'alt+c', 'escape');
    assert.deepEqual(cancelling.actions, []);
    assert.deepEqual(cancelling.screen(), before);
  });

  test('the clear key is offered only while there is something to clear (S2)', () => {
    const m = mount();
    m.press('n');
    assert.match(boxFooter(m.screen(170)), /alt\+c clear/, 'the prefilled description is something to clear');
    m.press('alt+c');
    assert.doesNotMatch(boxFooter(m.screen(170)), /alt\+c clear/);
    m.press('x');
    assert.match(boxFooter(m.screen(170)), /alt\+c clear/, 'one letter and there is something again');
  });

  test('a long description keeps the caret in view, and the arrows walk the window', () => {
    const m = mount({ rows: 14 });
    m.press('n', 'T', 'tab');
    m.press(Array.from({ length: 40 }, (_, at) => `line ${at}`).join('\n'));
    // The end of the text is what the caret shows, and `↑` walks it back — taking the window with
    // it once the caret leaves the rows on screen.
    assert.match(m.text(), /line 39/);
    m.press('up', 'up', 'up', 'up', 'up');
    assert.match(m.text(), /line 34▏/, 'the caret is five lines up, and still on screen');
    m.press('up', 'up', 'up', 'up', 'up', 'up', 'up', 'up');
    assert.doesNotMatch(m.text(), /line 39/, 'walking the caret far enough scrolls the end of the text away');
    assert.match(m.text(), /line 26▏/);
    m.press('down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'down', 'down');
    assert.match(m.text(), /line 39/, 'and walking back returns to the end');
  });

  test('e prefills the two fields from the ONE text format, and a confirmed save writes it back', () => {
    const m = mount();
    m.press('e');
    const lines = m.screen();
    assert.match(lines.find((line) => line.includes('Title')), /Write docs/);
    assert.match(m.text(), /Document the board in the README\./);
    assert.match(m.text(), /Second line\./);
    m.press('ctrl+s');
    assert.deepEqual(m.actions, [], 'an edit asks first (S6)');
    m.press('enter');
    const action = m.actions[0];
    assert.equal(action.type, 'save');
    assert.equal(action.id, 1);
    assert.equal(action.text, controller.taskText({ title: 'Write docs', description: 'Document the board in the README.\nSecond line.' }));
    assert.deepEqual(controller.parseTaskText(action.text), { title: 'Write docs', description: 'Document the board in the README.\nSecond line.' });
    // Saved: the view is gone and the board is back.
    assert.doesNotMatch(m.text(), /Edit task #/);
    assert.match(m.text(), /Backlog \(2\)/);
  });

  // S2: the VIEW refuses a titleless save now, so the description is never promoted into the
  // title by a round trip and nothing at all is handed over.
  test('a blank title hands over nothing, so the description never becomes the title', () => {
    const m = mount();
    m.press('n', 'tab', 'body', 'ctrl+s', 'enter');
    assert.deepEqual(m.actions, [], 'nothing is handed over, so no round trip could promote the body');
    assert.match(m.text(), /a task needs a title/);
  });

  test('a title with a carried break stays ONE line, and the description keeps its own', () => {
    const m = mount();
    m.press('n');
    m.press('Buy\n\nIt breaks on Safari.');
    assert.equal(m.screen().filter((line) => line.includes('Title')).length, 1);
    assert.match(m.screen().find((line) => line.includes('Title')), /Buy It breaks on Safari\./);
  });

  test('esc discards the view and returns to the board with nothing handed out', () => {
    const m = mount();
    m.press('n', 't', 'y', 'p', 'e', 'd', 'escape');
    assert.deepEqual(m.actions, []);
    assert.equal(m.closed(), 0);
    assert.doesNotMatch(m.text(), /New task/);
    assert.match(m.text(), /Backlog \(2\)/);
  });

  test('no board key acts while the view is up', () => {
    const m = mount();
    // A printable board key is consumed by the focused field instead of the board.
    m.press('n', 'right', 'right', 'left', 'x', '>', 'p', 'o', 'd', 'y', '<', 'e');
    assert.deepEqual(m.actions, [], 'nothing reaches the board');
    assert.equal(m.closed(), 0);
    m.press('escape');
    assert.deepEqual(m.actions, []);
    // The focus never moved and no confirmation was left behind: x still sends card 1.
    m.press('x');
    assert.deepEqual(m.actions.map((a) => [a.type, a.task.id]), [['send', 1]]);
  });

  test('a click on a card does nothing while the view is up', () => {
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

  test('the view never throws on a hostile theme', () => {
    const view = createTasksView({
      theme: { fg: () => { throw new Error('boom'); }, bold: () => { throw new Error('boom'); } },
      helpers, rowsAvailable: 24, board: sample(), sessionOf: sessions, sessionId: OWNER, sessionIds: [OWNER],
      onAction: () => {},
    });
    view.handleInput('n');
    assert.match(view.render(110).map(strip).join('\n'), /New task/);
  });
});

// S5/S6: the create/edit view's keys. `enter` on the title does NOTHING — it is not a save,
// not a newline and not a dismissal, and the footer does not offer it there; `ctrl+s` is the
// one save key from either field and it ASKS first, with the same inline confirmation the
// board uses and under the action's own name (`create`, `save #<id>`).
describe('saving asks first, and the title ignores enter (S5, S6)', () => {
  const footer = (m) => footerOf(m.screen(170));

  test('enter on the title saves nothing, breaks nothing and is not offered (S5)', () => {
    const m = mount();
    m.press('n', 'T', 'i', 't', 'l', 'e');
    const before = m.screen(170);
    assert.doesNotMatch(footer(m), /enter/, `the title offers no enter: ${footer(m)}`);
    m.press('enter');
    assert.deepEqual(m.actions, [], 'enter on the title writes nothing');
    assert.match(m.text(), /New task/, 'and never dismisses the view');
    assert.deepEqual(m.screen(170), before, 'the frame is exactly as it was, so no line was added');
  });

  test('a legacy LF is the same enter, and it saves nothing either (S5)', () => {
    const m = mount();
    m.press('n', 'T', '\n');
    assert.deepEqual(m.actions, []);
    assert.match(m.text(), /New task/);
  });

  test('ctrl+s asks before it writes, and the confirmation names the action (S6)', () => {
    const m = mount();
    m.press('n', 'B', 'u', 'y');
    m.press('ctrl+s');
    assert.deepEqual(m.actions, [], 'asking first');
    assert.match(footer(m), /enter create/, `the create confirmation: ${footer(m)}`);
    assert.doesNotMatch(footer(m), /\by\b/, 'y is never printed');
    assert.match(m.text(), /Buy/, 'the typed title is still there');
    m.press('enter');
    assert.equal(m.actions.at(-1).type, 'save');
    assert.equal(m.actions.at(-1).id, null);
    assert.deepEqual(controller.parseTaskText(m.actions.at(-1).text), { title: 'Buy', description: GUIDE });
  });

  test('editing asks exactly like creating, under `save #<id>` (S6)', () => {
    const m = mount();
    m.press('e');
    m.press('ctrl+s');
    assert.deepEqual(m.actions, [], 'an edit asks too');
    assert.match(footer(m), /enter save #1/, `the edit confirmation: ${footer(m)}`);
    m.press('y');
    assert.deepEqual(m.actions.map((a) => [a.type, a.id]), [['save', 1]], 'y still confirms it (S3)');
  });

  test('esc cancels the save, writes nothing and keeps the typed fields (S6)', () => {
    const m = mount();
    m.press('n', 'K', 'e', 'e', 'p');
    m.press('tab', 'm', 'e');
    m.press('ctrl+s');
    m.press('escape');
    assert.deepEqual(m.actions, [], 'nothing was written');
    assert.equal(m.closed(), 0, 'the view stays up');
    assert.match(m.text(), /New task/);
    const lines = m.screen();
    assert.match(lines.find((line) => line.includes('Title')), /Keep/, 'the title survived');
    assert.ok(lines.some((line) => /^│ {3}me/.test(line)), 'and so did the description');
    assert.match(footer(m), /ctrl\+s save/, 'the form footer is back');
  });

  test('any other key cancels the confirmation without writing (S6)', () => {
    const m = mount();
    m.press('n', 'X', 'ctrl+s');
    assert.match(footer(m), /enter create/);
    m.press('tab');
    assert.deepEqual(m.actions, []);
    assert.match(m.text(), /New task/, 'the form is still up');
    assert.match(footer(m), /ctrl\+s save/, 'and the keys are the form\'s again');
    assert.doesNotMatch(footer(m), /enter/, 'the cancelling key is consumed, exactly as on the board');
  });
});

// S8: the human's own name for the move back to Backlog is `cancel` — the work is not finished,
// so the card is not `done` — and every row that names that move says the same word.
describe('the board says cancel, never stop (S8)', () => {
  test('the action key and the confirmation it opens both read cancel', () => {
    const m = mount();
    m.press('right');
    assert.match(footerOf(m.screen(170)), /s cancel/);
    assert.match(footerOf(m.screen(170)), /f done/, 'the other move keeps its own name');
    m.press('s');
    assert.deepEqual(m.actions, [], 'it asks first, exactly as it always did');
    assert.match(footerOf(m.screen(170)), /enter cancel #3/);
    m.press('enter');
    assert.deepEqual(m.actions.map((action) => [action.type, action.to]), [['move', 'backlog']], 'the move itself is unchanged');
    assert.doesNotMatch(m.text(170), /stop/, 'the word reaches no row of the board');
  });
});

// S9b: the four sections a new task opens with are separated by one blank line, so the template
// reads as four sections instead of four consecutive rows.
describe('the four template sections are separated by a blank line (S9)', () => {
  test('a new task\'s Description paints one blank line between the headings', () => {
    const m = mount();
    m.press('n');
    assert.deepEqual(formDescription(m.screen()), [
      '# Problem Statement', '',
      '# Proposed Solution', '',
      '# Alternatives Considered', '',
      '# Additional Context',
    ]);
    // The caret belongs to the field with the focus, on the blank line the prefill ends with, so
    // the first keystroke starts a section of its own under the last heading.
    m.press('tab');
    const focused = formDescription(m.screen());
    assert.equal(focused.at(-1), '▏', `the caret sits on its own line: ${JSON.stringify(focused)}`);
    assert.equal(focused.at(-2), '# Additional Context');
  });

  test('an untouched new task saves the sections with their blank lines', () => {
    const m = mount();
    m.press('n', 'T', 'ctrl+s', 'enter');
    const saved = m.actions.at(-1);
    assert.equal(saved.type, 'save');
    assert.deepEqual(controller.parseTaskText(saved.text), { title: 'T', description: GUIDE });
    assert.equal(GUIDE_HEADINGS.join('\n\n'), GUIDE, 'one blank line, never two');
  });
});

// S9a: the Description is a text an EDITOR holds. The caret is ONE index into it, the arrows walk
// that index instead of scrolling a window, and every keystroke lands where it points — so the
// middle of a line, and the middle of the text, is editable.
describe('the description is a text the caret walks (S9)', () => {
  // A create form whose Description holds exactly `text`, with the caret at its end: the template
  // is cleared first, so every painted row of the field is the test's own.
  const formWith = (text, options = {}) => {
    const m = mount(options);
    m.press('n', 'alt+c', 'T', 'tab');
    if (text !== '') m.press(text);
    return m;
  };
  const savedDescription = (m) => controller.parseTaskText(m.actions.at(-1).text).description;

  test('↑ and ↓ walk the caret line by line, keeping the column the line is long enough for', () => {
    const m = formWith('abc\nde');
    assert.deepEqual(formDescription(m.screen()), ['abc', 'de▏'], 'the caret starts at the end of the text');
    m.press('up');
    assert.deepEqual(formDescription(m.screen()), ['ab▏c', 'de'], 'up moves the caret to the line above, same column');
    m.press('X');
    assert.deepEqual(formDescription(m.screen()), ['abX▏c', 'de'], 'and typing lands where the caret points');
    m.press('down');
    assert.deepEqual(formDescription(m.screen()), ['abXc', 'de▏'], 'down keeps the column the shorter line can hold');
    m.press('ctrl+s', 'enter');
    assert.equal(savedDescription(m), 'abXc\nde', 'the text really was edited in the middle');
  });

  test('← and → walk the caret inside the line, and stop at its ends', () => {
    const m = formWith('abcd');
    m.press('left', 'left');
    assert.deepEqual(formDescription(m.screen()), ['ab▏cd']);
    m.press('left', 'left', 'left');
    assert.deepEqual(formDescription(m.screen()), ['▏abcd'], 'the caret stops at the start of its line');
    m.press('right', 'right');
    assert.deepEqual(formDescription(m.screen()), ['ab▏cd']);
    m.press('Z');
    assert.deepEqual(formDescription(m.screen()), ['abZ▏cd']);
    m.press('ctrl+s', 'enter');
    assert.equal(savedDescription(m), 'abZcd');
  });

  test('enter splits the line at the caret', () => {
    const m = formWith('abcd');
    m.press('left', 'left', 'enter');
    assert.deepEqual(formDescription(m.screen()), ['ab', '▏cd'], 'the caret opens the line it just split off');
    m.press('ctrl+s', 'enter');
    assert.equal(savedDescription(m), 'ab\ncd');
  });

  test('backspace deletes the character before the caret, never the last one', () => {
    const m = formWith('abcd');
    m.press('left', 'backspace');
    assert.deepEqual(formDescription(m.screen()), ['ab▏d']);
    m.press('ctrl+s', 'enter');
    assert.equal(savedDescription(m), 'abd');
  });

  test('the window scrolls to keep the caret on screen', () => {
    const m = formWith(Array.from({ length: 12 }, (_, at) => `line ${at}`).join('\n'), { rows: 12 });
    assert.match(m.text(), /line 11▏/, 'the caret opens at the end of the text, and the window shows it');
    assert.doesNotMatch(m.text(), /line 0\b/, 'the first lines are behind the scroll');
    m.press('up', 'up', 'up', 'up', 'up', 'up');
    assert.match(m.text(), /line 5▏/, 'walking the caret up takes the window with it');
    assert.doesNotMatch(m.text(), /line 11/, 'the end of the text is out of view now');
    m.press('up', 'up', 'up', 'up', 'up');
    assert.match(m.text(), /line 0▏/, 'and the caret walks the whole text back to its first line');
  });

  test('the footer names what the arrows do now, and only where they can walk a caret', () => {
    const m = formWith(Array.from({ length: 12 }, (_, at) => `line ${at}`).join('\n'), { rows: 12 });
    assert.match(footerOf(m.screen(170)), /↑\/↓ caret/);
    assert.doesNotMatch(footerOf(m.screen(170)), /↑\/↓ scroll/);
    m.press('tab');
    assert.doesNotMatch(footerOf(m.screen(170)), /↑\/↓/, 'the title has no caret to walk, so no key is named for it');
  });

  test('tab and shift+tab still switch the field, and the caret waits where it was left', () => {
    const m = formWith('abc');
    m.press('left');
    m.press('tab');
    assert.match(m.screen().find((line) => line.includes('Title')), /^│ › Title/, 'tab leaves the description');
    m.press('shift+tab');
    assert.match(m.screen().find((line) => line.includes('Description')), /^│ › Description/, 'and shift+tab comes back');
    assert.deepEqual(formDescription(m.screen()), ['ab▏c'], 'the description keeps its own caret across the switch');
  });

  test('the title keeps taking text at its end and its arrows edit nothing', () => {
    const m = mount();
    m.press('e', 'left', 'left', 'right');
    const title = () => m.screen().find((line) => line.includes('Title'));
    assert.match(title(), /^│ › Title +Write docs▏/, 'the arrows do not walk inside the title');
    m.press('X', 'backspace');
    assert.match(title(), /^│ › Title +Write docs▏/, 'typing appends and backspace removes the last character');
  });
});

describe('the PR view (S3, S8)', () => {
  // S8: the list is OPEN pull requests only. The snapshot below is a read that carried
  // more than that, so the merged and the closed row are the ones the view must never
  // paint; the mine list is the order the read answered in.
  const ROWS = [
    { number: 14, title: 'Fix the card', state: 'OPEN' },
    { number: 12, title: 'Add the board', state: 'MERGED' },
    { number: 16, title: 'Ship the docs', state: 'CLOSED' },
    { number: 18, title: 'Keep it green', state: 'OPEN' },
  ];
  // The other list `g` switches to: every open pull request, mine first and the rest after.
  const ALL_ROWS = [...ROWS, { number: 21, title: 'Somebody else\'s fix', state: 'OPEN' }];
  const ready = { loading: false, rows: ROWS, error: null };
  const readyAll = { loading: false, rows: ALL_ROWS, error: null };
  // The selection is a background band: a theme that marks it makes it observable
  // without depending on a colour.
  const bandTheme = {
    ...plainTheme,
    bg: (role, text) => (role === 'selectedBg' ? `[${text}]` : String(text)),
  };
  // The one intent this view hands over by itself is the read of the list it shows (S8);
  // every other key stays here, which is what the assertions below check.
  const beyondTheRead = (m) => m.actions.filter((action) => action.type !== 'load-prs');

  test('p opens the PR view in the panel body, never a host prompt and never a second box', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p');
    assert.deepEqual(beyondTheRead(m), [], 'no other intent leaves the board');
    const lines = m.screen();
    assert.equal(lines.filter((line) => line.includes('╭')).length, 1, 'one frame, the panel\'s');
    assert.equal(lines.filter((line) => line.includes('╰')).length, 1, 'one bottom rule');
    assert.match(lines[1], /Link a PR to #3/, 'the view starts right under the title rule');
    assert.equal(lines[1].indexOf('Link a PR to #3'), 2, 'and is not indented into a box');
    assert.match(footerOf(lines), /enter link/, 'its keys sit in the frame\'s own footer row');
    for (const line of m.view.render(110)) assert.equal(helpers.visibleWidth(line), 110);
    assert.equal(m.closed(), 0);
  });

  test('its rows are the pull requests the board read, one per line, and its own footer lists scroll, link, the list switch and cancel', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p');
    const text = m.text();
    assert.match(text, /#14 \[open\] Fix the card/);
    assert.match(text, /#18 \[open\] Keep it green/);
    const footer = boxFooter(m.screen());
    assert.match(footer, /↑\/↓ scroll/);
    assert.match(footer, /enter link/);
    assert.match(footer, /esc back/);
    assert.equal((footer.match(/·/g) || []).length, 3, 'exactly four entries');
    assert.doesNotMatch(text, /ctrl\+/);
  });

  test('it lists only open pull requests: a merged or a closed one is never a row (S8)', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p');
    const text = m.text();
    assert.doesNotMatch(text, /#12/, 'a merged pull request is never listed');
    assert.doesNotMatch(text, /#16/, 'a closed one is never listed');
    assert.doesNotMatch(text, /\[merged\]|\[closed\]/);
    // The rows that ARE open are all there, in the order the read answered them.
    assert.ok(text.indexOf('#14') < text.indexOf('#18'));
    // And the highlight walks only the rows on screen: down from the first open one
    // reaches the second open one, not the merged row in between.
    m.press('down');
    assert.match(boxFooter(m.screen()), /enter link/);
  });

  test('its heading names the list on screen, and g asks for the other one (S8)', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p');
    assert.match(m.text(), /Link a PR to #3 · my open prs/, 'it opens on MY open pull requests');
    assert.match(boxFooter(m.screen()), /g all open prs/, 'and the key names the list it would switch to');
    m.press('g');
    assert.deepEqual(m.actions, [
      { type: 'load-prs', scope: 'mine' },
      { type: 'load-prs', scope: 'all' },
    ], 'the switch is a read of that list');
    assert.match(m.text(), /Link a PR to #3 · all open prs/, 'the heading follows the list');
    assert.match(m.text(), /loading…/);
    assert.doesNotMatch(m.text(), /#14/, 'the rows of the other list are dropped, not painted under this heading');
    assert.match(boxFooter(m.screen()), /g my open prs/);
    m.view.setPullRequests(readyAll, 'all');
    assert.match(m.text(), /#21 \[open\] Somebody else's fix/);
    m.press('g');
    assert.deepEqual(m.actions, [
      { type: 'load-prs', scope: 'mine' },
      { type: 'load-prs', scope: 'all' },
      { type: 'load-prs', scope: 'mine' },
    ]);
    assert.match(m.text(), /Link a PR to #3 · my open prs/);
    m.view.setPullRequests(ready, 'mine');
    assert.doesNotMatch(m.text(), /#21/, 'the mine list is exactly what its own read answered');
  });

  test('an answer for the list that is no longer on screen changes nothing (S8)', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p', 'g');
    m.view.setPullRequests(ready, 'mine');
    assert.match(m.text(), /Link a PR to #3 · all open prs/, 'the late mine answer never repaints the all list');
    assert.doesNotMatch(m.text(), /#14/);
    assert.match(m.text(), /loading…/);
  });

  test('the highlighted row is the selection, and ↑/↓ (and ctrl+j/k, silently) move it', () => {
    const m = mount({ pullRequests: ready, theme: bandTheme });
    m.press('right', 'p');
    assert.match(m.text(), /\[#14 \[open\] Fix the card/);
    m.press('down');
    assert.match(m.text(), /\[#18 \[open\] Keep it green/);
    m.press('ctrl+k');
    assert.match(m.text(), /\[#14 \[open\] Fix the card/);
    m.press('ctrl+j');
    assert.match(m.text(), /\[#18 \[open\] Keep it green/);
    assert.doesNotMatch(m.text(), /ctrl\+/);
  });

  test('enter hands over the highlighted number, and the picker closes', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p', 'enter');
    assert.deepEqual(beyondTheRead(m).map((a) => [a.type, a.task.id, a.prNumber]), [['link-pr', 3, 14]]);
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
    assert.deepEqual(beyondTheRead(m), []);
    assert.match(m.text(), /Link a PR to #3/);
  });

  test('esc closes the picker and writes nothing', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p', 'escape');
    assert.deepEqual(beyondTheRead(m), []);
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
    assert.deepEqual(beyondTheRead(m), [], 'enter links nothing over a failed read');
    m.press('escape');
    assert.deepEqual(beyondTheRead(m), []);
    assert.doesNotMatch(m.text(), /Link a PR to/);
    assert.equal(m.closed(), 0);
  });

  test('a missing snapshot asks the wiring for the list it shows, shows loading, and lists the answer', () => {
    const m = mount();
    m.press('right', 'p');
    assert.deepEqual(m.actions, [{ type: 'load-prs', scope: 'mine' }], 'mine is the list it opens on');
    assert.match(m.text(), /loading…/);
    m.view.setPullRequests(ready);
    assert.match(m.text(), /#14 \[open\] Fix the card/);
    assert.doesNotMatch(m.text(), /loading…/);
    m.press('escape', 'p');
    assert.deepEqual(m.actions, [
      { type: 'load-prs', scope: 'mine' },
      { type: 'load-prs', scope: 'mine' },
    ], 'every open asks for the list it shows once, as the issue view does');
  });

  test('no board key and no click reaches the board while the picker is open', () => {
    const m = mount({ pullRequests: ready });
    m.press('right', 'p');
    for (const key of ['left', 'x', '>', '<', 'd', 'y', 'o', 'e', 'n', 'tab', 'home']) m.press(key);
    assert.deepEqual(beyondTheRead(m), []);
    const frame = m.screen();
    assert.equal(m.view.handleMouse({ type: 'click', button: 'left', x: 2, y: 3, width: 110, height: frame.length }), undefined);
    m.press('escape', '<', 'y');
    assert.deepEqual(beyondTheRead(m).map((a) => [a.type, a.task.id, a.to]), [['move', 3, 'backlog']], 'the focus never moved');
  });

  test('it truncates at 60 or a short terminal like the create/edit view, and never throws', () => {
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

describe('the frame title names the project and the language (S13, S10)', () => {
  // A theme that marks the role it is asked to paint, so the gray half is observable
  // without depending on a colour.
  const marking = { ...plainTheme, fg: (role, text) => (role === 'muted' ? `«${text}»` : String(text)) };

  test('it reads `Tasks · <project> · <language>`, every half in the gray role', () => {
    const top = mount({ project: 'odd-worktree', theme: marking }).screen()[0];
    assert.match(top, /Tasks «·» «odd-worktree»« · »«es»/);
  });

  test('an unknown project leaves no made-up name, and the language still follows the title', () => {
    for (const project of [undefined, '', '   ']) {
      const top = mount({ project, theme: marking }).screen()[0];
      assert.match(top, /Tasks «·» «es»/, `project ${JSON.stringify(project)}`);
    }
  });
});

// files-tasks-prompts S10: the language the brief is written in — visible in the header, swapped
// with `alt+l`, persisted, and never touched while a task's text is being edited.
describe('the language the brief is written in (S10)', () => {
  test('the header states it as a third segment of the ONE title line', () => {
    const m = mount({ project: 'odd-worktree' });
    assert.match(m.screen()[0], /✿ Tasks · odd-worktree · es/);
  });

  test('a stored English choice is the language the header shows', () => {
    const store = languageStore({ language: { schema: 1, language: 'en' } });
    const m = mount({ project: 'odd-worktree', shellApi: store.api });
    assert.match(m.screen()[0], /Tasks · odd-worktree · en/);
  });

  test('`alt+l` flips it, persists the choice and repaints the header', () => {
    const store = languageStore();
    const m = mount({ project: 'odd-worktree', shellApi: store.api });
    assert.match(m.screen()[0], /Tasks · odd-worktree · es/);
    assert.deepEqual(store.writes, [], 'nothing is written until the key is pressed');
    const before = m.renders();
    m.press('alt+l');
    assert.match(m.screen()[0], /Tasks · odd-worktree · en/, 'the header states the new language at once');
    assert.equal(m.renders(), before + 1, 'the panel repaints under it');
    assert.deepEqual(store.documents.get('language'), { schema: 1, language: 'en' }, 'the choice is persisted');
    m.press('alt+l');
    assert.match(m.screen()[0], /Tasks · odd-worktree · es/);
    assert.deepEqual(store.documents.get('language'), { schema: 1, language: 'es' });
  });

  test('the language is stated once — on the title line, never in the body and never as a row', () => {
    const lines = mount({ project: 'odd-worktree' }).screen(140);
    assert.equal(lines.filter((line) => /· es\b/.test(line)).length, 1, lines.join('\n'));
  });

  test('the footer offers `alt+l lang` on the board, where the key can persist it', () => {
    const store = languageStore();
    const m = mount({ project: 'odd-worktree', shellApi: store.api });
    assert.match(footerOf(m.screen(170)), /alt\+l lang/);
  });

  // S5/S10: the entry exists only while the key would act. A session with no published shell API
  // store reads `es` and can write nothing, so the board advertises neither the entry nor the effect,
  // and the key itself is refused instead of leaving the same `es` behind.
  test('with no published store the key is offered nowhere and does nothing (S10)', () => {
    const m = mount({ project: 'odd-worktree' });
    assert.match(m.screen()[0], /Tasks · odd-worktree · es/, 'the header still states the default');
    assert.doesNotMatch(footerOf(m.screen(170)), /alt\+l/, 'a key that cannot persist is not advertised');
    const before = m.renders();
    m.press('alt+l');
    assert.match(m.screen()[0], /Tasks · odd-worktree · es/, 'and pressing it changes nothing');
    assert.equal(m.renders(), before, 'not even a repaint for a key it does not offer');
    // A store published after the first paint is offered at once: the question is asked on every
    // paint, never cached at mount.
    const store = languageStore();
    globalThis[SHELL_SLOT] = store.api;
    assert.match(footerOf(m.screen(170)), /alt\+l lang/);
  });

  // S10: a native store can answer "a document can be set" and then refuse the write itself — the
  // verifier's `EISDIR`. That is only discoverable at the first write, so the key is offered until
  // then and the person may press it: the language stays where it was, the failure is remembered,
  // and the next paint stops advertising a key that cannot act.
  test('a store whose write fails keeps the language and its entry disappears on the next paint (S10)', () => {
    const api = {
      schema: 'odd-worktree/shell-api',
      version: 1,
      createStore: () => ({
        get: (_key, fallback) => fallback,
        set: () => { throw Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' }); },
      }),
    };
    const m = mount({ project: 'odd-worktree', shellApi: api });
    assert.match(footerOf(m.screen(170)), /alt\+l lang/, 'nothing has failed yet, so the key is offered');
    m.press('alt+l');
    assert.match(m.screen()[0], /Tasks · odd-worktree · es/, 'the language stays where it was');
    assert.doesNotMatch(footerOf(m.screen(170)), /alt\+l/, 'and the paint after it offers no key that cannot act');
    const before = m.renders();
    m.press('alt+l');
    assert.match(m.screen()[0], /Tasks · odd-worktree · es/);
    assert.equal(m.renders(), before, 'the key it no longer offers does nothing and repaints nothing');
  });

  test('no other view offers it, and the chord writes nothing there', () => {
    const store = languageStore();
    const m = mount({ project: 'odd-worktree', shellApi: store.api });
    m.press('enter');
    assert.match(m.text(), /Description/, 'the detail is up');
    assert.doesNotMatch(footerOf(m.screen(170)), /alt\+l lang/);
    m.press('alt+l');
    assert.deepEqual(store.writes, [], 'a key the view does not offer does nothing');
    assert.match(m.screen()[0], /Tasks · odd-worktree · es/);
  });

  test('`alt+l` changes nothing while a task text is being edited in a field', () => {
    const store = languageStore();
    const m = mount({ project: 'odd-worktree', shellApi: store.api });
    m.press('e');
    assert.match(m.text(), /Edit task #1/);
    m.press('alt+l');
    assert.deepEqual(store.writes, [], 'the fields own the keys while they are up');
    assert.match(m.screen()[0], /Tasks · odd-worktree · es/);
    assert.match(m.text(), /Edit task #1/, 'and the form stays exactly where it was');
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

// S2: a panel mounted with no session at all — Pi opened on an empty chat, before one
// exists — offers neither `x` nor `s started` on a backlog card, and the keys themselves do
// nothing (`>` is the silent alternate of that same move, and needs a session too), so a card
// can never reach `In progress` without a session and `⚠ no session` can never first appear
// there.
describe('a panel with no session (S2)', () => {
  const noSession = () => mount({ sessionId: '', sessionIds: [] });

  test('a backlog card offers neither x nor s, and the keys change nothing', () => {
    const m = noSession();
    const footer = footerOf(m.screen(170));
    assert.match(footer, /e edit/, 'the keys that need no session stay');
    assert.doesNotMatch(footer, /x send/);
    assert.doesNotMatch(footer, /s started/);
    m.press('x');
    m.press('>');
    m.press('s');
    assert.deepEqual(m.actions, [], 'neither a send nor a move');
    assert.doesNotMatch(m.text(), /started/, 'and no confirmation was even asked');
  });

  test('the canAssign seam cannot grant it: no session means no key that needs one', () => {
    const m = mount({ sessionId: '', sessionIds: [], canAssign: true });
    assert.doesNotMatch(footerOf(m.screen(170)), /x send|s started/);
    m.press('x', '>', 's');
    assert.deepEqual(m.actions, []);
  });

  test('a session with an id keeps both keys, so the session is the whole gate', () => {
    const footer = footerOf(mount().screen(170));
    assert.match(footer, /x send/);
    assert.match(footer, /s started/);
  });
});

// S9: the card's age cell follows its COLUMN — Backlog counts from `createdAt`, In progress
// from `startedAt` and Done from `doneAt` — and a card that lacks that stamp paints no age
// at all, never another column's, in the same cell and the same vocabulary as before. The
// detail keeps exact dates only (S5).
describe('the card age follows its column (S9)', () => {
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const CREATED = RENDER_NOW - 14 * DAY;
  const STARTED = RENDER_NOW - 3 * HOUR;
  const CLOSED = RENDER_NOW - 5 * 60 * 1000;
  const created = () => board.createTask(board.emptyBoard(), { title: 'Stamped' }, CREATED).board;
  const started = () => board.moveTask(created(), 1, 'in_progress', { sessionId: OWNER, now: STARTED }).board;
  const closed = () => board.moveTask(started(), 1, 'done', { sessionId: OWNER, now: CLOSED }).board;
  // The first meta cell of the card `id` in `column`, as a reader sees it.
  const ageCell = (current, id, column) => {
    const lines = mount({ board: current }).screen(220);
    const at = lines.findIndex((line) => new RegExp(`^#${id} · `).test(cellsOf(line)[column] || ''));
    return at < 0 ? '' : cellsOf(lines[at + 1])[column];
  };
  // A card whose stamp for its own column is missing while every other stamp is present, so
  // an age painted there could only have come from another column's date.
  const stamped = (fields) => ({
    version: 1,
    rev: 1,
    nextId: 2,
    tasks: [{
      id: 1,
      title: 'Handmade',
      status: 'in_progress',
      sessionId: OWNER,
      prNumber: null,
      createdAt: CREATED,
      startedAt: STARTED,
      doneAt: CLOSED,
      ...fields,
    }],
  });

  test('backlog counts from createdAt, in progress from startedAt, done from doneAt', () => {
    assert.match(ageCell(created(), 1, 0), /^2w(?: ·|$)/);
    assert.match(ageCell(started(), 1, 1), /^3h(?: ·|$)/);
    assert.match(ageCell(closed(), 1, 2), /^5m(?: ·|$)/);
  });

  test('a card that lacks its column\'s stamp paints no age cell, never another column\'s', () => {
    // The session cell is still there, in the first cell the age would have taken. These
    // assertions read the TRIMMED cell, so they end at the pin and cannot see the S2 margin;
    // the untrimmed frame tests below are where the margin and the glyph are asserted.
    assert.match(ageCell(stamped({ startedAt: null }), 1, 1), new RegExp(`^ses: Odd dedupe +${PIN}$`),
      'the in-progress card paints its session and no age');
    assert.match(ageCell(stamped({ startedAt: null, createdAt: null }), 1, 1), new RegExp(`^ses: Odd dedupe +${PIN}$`));
    const noClose = ageCell(stamped({ status: 'done', doneAt: null }), 1, 2);
    assert.doesNotMatch(noClose, /2w|3h|5m|now/, `no createdAt and no startedAt either: ${noClose}`);
  });

  test('the age stays the first meta cell, in front of the issue, the session and the PR', () => {
    const cell = ageCell(stamped({ issue: 42, prNumber: 12 }), 1, 1);
    assert.match(cell, new RegExp(`^3h · #42 · ses: Odd dedupe · PR #12 +${PIN}$`));
  });
});

// S1/S4/S14: the two marks a card can carry, ONE PER ROW — the live-status circle ends the
// TITLE row and the pin of this session's own card ends the META row, so the two are never
// adjacent and never share a line. The glyphs are spelled out here on purpose: what a reader
// sees is the contract, not a constant name. tasks-form-corrections S5: the pin is the Nerd
// Fonts/Font Awesome thumbtack `\uF08D` again — the size complaint was answered by changing the
// SHAPE to a white bullet, which was never asked for — and it is still ONE column of ink, so
// the row never pays for two. S2: both marks keep ONE blank column between themselves and the
// card's right edge, so neither stands against the focused card's border.
const PIN = '\uF08D';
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

  test('the circle ends the title row and the pin ends the meta row, each on its own line (S1)', () => {
    const lines = mount({ board: mixed() }).screen();
    for (const id of [2, 3]) {
      const [title, meta] = cardRows(lines, 1, id);
      assert.match(title, new RegExp(`^#${id} · .* ● $`), `#${id} title row: ${title}`);
      assert.doesNotMatch(title, new RegExp(PIN), `#${id}: the pin never shares the title row`);
      assert.match(meta, new RegExp(`${PIN} $`), `#${id} meta row: ${meta}`);
      assert.doesNotMatch(meta, new RegExp(CIRCLE), `#${id}: the circle never shares the meta row`);
    }
    for (const id of [1, 4]) {
      const [title, meta] = cardRows(lines, 1, id);
      assert.match(title, new RegExp(`${CIRCLE} $`), `#${id} is another session\'s and keeps its circle`);
      assert.doesNotMatch(meta, new RegExp(PIN), `#${id} is not this session\'s and wears no pin`);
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
    // Neither of their two rows carries a mark: the circle and the pin are `In progress`'s.
    for (const line of lines) {
      const cells = rawCells(line);
      for (const column of [0, 2]) assert.ok(!/[●\uF08D]/.test(cells[column] || ''), line);
    }
  });

  test('the focus band covers both rows of the focused card, marks included', () => {
    // A theme whose band is visible as «…», so where the highlight ENDS is observable.
    const banded = {
      ...plainTheme,
      bg: (role, text) => (role === 'selectedBg' ? `«${text}»` : String(text)),
    };
    const m = mount({ board: mixed(), theme: banded });
    m.press('right');
    const lines = m.screen(140);
    // The focused card is the first of the column, which the ordering puts at #2; its band
    // sits left of the title, so the row is found by its text and not by `#<id>`.
    const at = lines.findIndex((line) => (rawCells(line)[1] || '').includes('Mine one'));
    const title = rawCells(lines[at])[1];
    const meta = rawCells(lines[at + 1])[1];
    assert.match(title, /^«#\d+ · .*● »$/, `the band closes after the circle: ${title}`);
    assert.match(meta, /^«.*\uF08D »$/, `and the meta row's band after the pin: ${meta}`);
  });
});

// S1/S2 (tasks-panel-refine) and S5 (tasks-form-corrections): the rendered frame of the focused
// `In progress` card of THIS session — the one card that carries both marks. Its TITLE row still
// ends with the live circle and its META row still ends with the pin (the meaning and the row are
// untouched), the pin is ONE column of ink — the thumbtack again, not the white bullet the size
// complaint was answered with — and each mark is followed by exactly ONE blank column before the
// card's right edge.
describe('the two marks and the card\'s right edge (S1, S2)', () => {
  // This session's card first (the ordering puts it there), another session's after it, so the
  // focused card carries BOTH marks and a mark-less row sits right below it to compare.
  const two = () => inProgressBoard([
    { title: 'Mine one', sessionId: OWNER },
    { title: 'Other one', sessionId: 'sess-other' },
  ]);
  // The two rows of the focused card, untrimmed, plus the whole frame.
  const focusedCard = () => {
    const m = mount({ board: two(), sessionLive: () => true });
    m.press('right');
    const lines = m.screen(110);
    return { lines, rows: cardRows(lines, 1, 1) };
  };
  const cellOf = (lines, needle) => rawCells(lines.find((line) => line.includes(needle)))[1];

  // tasks-form-corrections S5: the mark is the pin again — the thumbtack the size complaint never
  // asked to have replaced — and everything about where it sits stays as it was.
  test('the own-session mark is the pin again, one column wide (S5)', () => {
    const [, meta] = focusedCard().rows;
    assert.equal(PIN, '\uF08D', 'the mark is U+F08D, the Nerd Fonts thumbtack');
    assert.ok(meta.endsWith(`${PIN} `), `the pin ends the meta row of this session's card: |${meta}|`);
    assert.equal(helpers.visibleWidth(PIN), 1, 'the pin is ONE column, so the row never pays for two');
    assert.notEqual(PIN, CIRCLE, 'the pin is not the status circle');
    assert.notEqual(PIN, '\u25e6', 'and it is not the white bullet the size complaint was answered with');
    assert.doesNotMatch(PIN, /[●◉⏺⦿•⊙◍⬤]/u, `the pin is no filled disc of the status circle's family: ${PIN}`);
  });

  test('both marks keep one blank column from the card\'s right edge (S2)', () => {
    const { lines, rows } = focusedCard();
    const [title, meta] = rows;
    assert.ok(title.endsWith(`${CIRCLE} `), `one blank column after the circle: |${title}|`);
    assert.ok(!title.endsWith(`${CIRCLE}  `), `exactly one, never two: |${title}|`);
    assert.ok(meta.endsWith(`${PIN} `), `one blank column after the pin: |${meta}|`);
    assert.ok(!meta.endsWith(`${PIN}  `), `exactly one, never two: |${meta}|`);
    // The margin comes out of the row's own text room, never out of the columns: both rows are
    // still exactly the column's width and every frame row is still the width asked for.
    const width = helpers.visibleWidth(cellOf(lines, 'Mine one'));
    for (const row of rows) assert.equal(helpers.visibleWidth(row), width);
    for (const line of lines) assert.equal(helpers.visibleWidth(line), 110);
  });

  test('the text room is the room the marks leave, on both rows (S2)', () => {
    // A title that cannot fit is clipped to the room the circle AND its blank column leave, so
    // the mark is painted in its own column and never over the text.
    const long = inProgressBoard([{ title: 'z'.repeat(90), sessionId: OWNER }]);
    const view = mount({ board: long, sessionLive: () => true }).view;
    view.handleInput('right');
    const [title, meta] = cardRows(view.render(40).map(strip), 0, 1);
    assert.match(title, new RegExp(`^#1 · z+…${CIRCLE} $`), `|${title}|`);
    assert.match(meta, new RegExp(`^2h · ses: Odd dedupe +${PIN} $`), `|${meta}|`);
  });

  test('a row with no mark keeps the wider text room, so only a marked row pays (S2)', () => {
    // The same long session name on both cards of the column: this session's card spends one
    // column on the pin and one on its margin, the other session's spends neither.
    const m = mount({ board: two(), sessionOf: (id) => ({ id, name: 'n'.repeat(80) }) });
    m.press('right');
    const lines = m.screen(110);
    const pinned = cardRows(lines, 1, 1)[1];
    const plain = cardRows(lines, 1, 2)[1];
    assert.doesNotMatch(plain, new RegExp(PIN), `another session's card wears no pin: |${plain}|`);
    const runs = (row) => (/n+/.exec(row) || [''])[0].length;
    assert.equal(runs(plain) - runs(pinned), 2,
      `the pin costs its own column plus its margin: |${pinned}| vs |${plain}|`);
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

  test('the marks never push the text out of a narrow column, and each keeps its own row', () => {
    const long = inProgressBoard([{ title: 'z'.repeat(90), sessionId: OWNER }]);
    const view = mount({ board: long, sessionLive: () => true }).view;
    // A narrow card draws only the focused column; 40 columns have to hold a title that
    // cannot fit AND the two marks.
    view.handleInput('right');
    const lines = view.render(40).map(strip);
    for (const line of lines) assert.equal(helpers.visibleWidth(line), 40);
    const [title, meta] = cardRows(lines, 0, 1);
    assert.match(title, new RegExp(`^#1 · z+…${CIRCLE} $`), title);
    assert.match(meta, new RegExp(`${PIN} $`), meta);
    assert.match(meta, /2h · ses: /, 'the meta cells survive the pin');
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
    // Nine rows leave a five-row window for a detail whose head is `#1 · Write docs`, so the
    // offset has room to move and that head falls out of it.
    const m = mount({ rows: 9 });
    m.press('enter');
    const before = m.text();
    assert.match(before, /Write docs/);
    m.press('ctrl+shift+j', 'ctrl+shift+j');
    const after = m.text();
    assert.doesNotMatch(after, /Backlog \(2\)/, 'still the detail, never the board');
    assert.doesNotMatch(after, /Write docs/, 'the detail scrolled');
    assert.match(after, /Status/);
    // Two rows up: the identity is ONE row now (S1), so walking back to it takes one press
    // per row the window moved, exactly as `↑` does.
    m.press('ctrl+k', 'ctrl+k');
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

  test('no footer names a ctrl alias of a move or a scroll — only the form\'s own ctrl+s (S8)', () => {
    const ready = { loading: false, rows: [{ number: 12, title: 'Add the board', state: 'OPEN' }], error: null };
    const states: any = [
      ['backlog', () => {}],
      ['in progress', (m) => m.press('right')],
      ['done', (m) => m.press('right', 'right')],
      ['detail', (m) => m.press('enter')],
      ['confirm', (m) => m.press('d')],
      ['create view', (m) => m.press('n')],
      ['edit view', (m) => m.press('e')],
      ['pr view', (m) => m.press('right', 'p')],
      ['issue view', (m) => m.press('n', 'alt+i')],
      ['save confirm', (m) => m.press('n', 'ctrl+s')],
    ];
    for (const [name, run] of states) {
      const m = mount({ pullRequests: ready, issues: ready });
      run(m);
      const footer = footerOf(m.screen(170));
      assert.doesNotMatch(footer.replace(/ctrl\+s save/g, ''), /ctrl/i, `${name}: ${footer}`);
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

// S7/S3: the RELATED ISSUE. The create/edit view and the edit view of a backlog card relate
// a task to an issue through ONE more VIEW of the same panel — never a host prompt, never a
// second surface. `enter` assigns alone and `c` assigns AND copies the issue's own title and
// body over the two fields. The read is the panel's, so the view only lists the snapshot it
// is given and never touches `gh`.
describe('the issue view (S7)', () => {
  const ISSUES = [{ number: 12, title: 'Broken pane' }, { number: 7, title: 'Slow board' }];
  const ready = { loading: false, rows: ISSUES, error: null };
  const withIssue = (issue = 42) => board.editTask(sample(), 1, {
    title: 'Write docs', description: 'Document the board in the README.\nSecond line.', issue,
  }).board;
  // The keys the form uses for an issue are ALT CHORDS, because the fields take letters:
  // a bare `i` or `u` is a letter the person is typing, and must stay one.
  const OPEN = 'alt+i';
  const CLEAR = 'alt+u';

  test('the create view offers the issue key and opens the issue view in the panel body', () => {
    const m = mount({ issues: ready });
    m.press('n');
    assert.match(boxFooter(m.screen()), /alt\+i issue/);
    m.press(OPEN);
    const lines = m.screen();
    const top = lines.findIndex((line) => line.includes('Pick an issue'));
    assert.equal(top, 1, 'the view takes the body, right under the title rule');
    assert.equal(lines[top].indexOf('Pick an issue'), 2, 'and is not indented into a box');
    assert.equal(lines.filter((line) => line.includes('╭')).length, 1, 'no second frame');
    assert.equal(lines.filter((line) => line.includes('╰')).length, 1, 'no second bottom rule');
    assert.match(footerOf(lines), /esc back/, 'its keys sit in the frame\'s own footer row');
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

  test('picking an issue shows its number in the form, and a confirmed save writes the task with it', () => {
    const m = mount({ issues: ready });
    m.press('n');
    m.press('B', 'u', 'y');
    m.press(OPEN, 'down', 'enter');
    assert.doesNotMatch(m.text(), /Pick an issue/, 'the choice is a step of the same view');
    assert.match(m.text(), /New task/);
    assert.match(m.text(), /issue: #7/);
    m.press('ctrl+s');
    assert.equal(m.actions.filter((action) => action.type === 'save').length, 0, 'the save asks first (S6)');
    m.press('enter');
    const save = m.actions.filter((action) => action.type === 'save');
    assert.equal(save.length, 1);
    assert.equal(save[0].id, null);
    assert.equal(save[0].issue, 7);
    assert.deepEqual(controller.parseTaskText(save[0].text), { title: 'Buy', description: GUIDE });
  });

  test('the issue keys are alt chords, so an ordinary letter is still text', () => {
    const m = mount({ issues: ready });
    m.press('n');
    for (const char of 'issue u i') m.press(char);
    assert.doesNotMatch(m.text(), /Pick an issue/);
    assert.deepEqual(m.actions, []);
    m.press('ctrl+s', 'enter');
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
    assert.deepEqual(m.actions, [{ type: 'load-issues', scope: 'mine' }]);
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

  test('enter ASSIGNS the highlighted issue and leaves the two fields untouched (S7)', () => {
    const m = mount({ issues: ready });
    m.press('n', 'K', 'e', 'e', 'p');
    m.press('tab', 'b', 'o', 'd', 'y');
    m.press(OPEN, 'down', 'enter');
    assert.doesNotMatch(m.text(), /Pick an issue/, 'the pick returns to the form view');
    assert.match(m.text(), /issue: #7/);
    const lines = m.screen();
    assert.match(lines.find((line) => line.includes('Title')), /Keep/);
    assert.match(lines.find((line) => line.includes('body')), /body/);
    m.press('ctrl+s', 'enter');
    const action = m.actions.at(-1);
    assert.equal(action.type, 'save');
    assert.equal(action.id, null);
    assert.equal(action.issue, 7);
    assert.deepEqual(controller.parseTaskText(action.text), { title: 'Keep', description: `${GUIDE}\nbody` });
  });

  test('c ASSIGNS it and copies its own title and body over the fields, then returns to the form (S7)', () => {
    const m = mount({ issues: ready });
    m.press('n', 'w', 'i', 'p', 'e', 'm', 'e');
    m.press('tab', 'o', 'l', 'd', 'b', 'o', 'd', 'y');
    m.press(OPEN, 'down', 'c');
    assert.deepEqual(m.actions.filter((action) => action.type !== 'load-issues').map((action) => [action.type, action.number]), [['issue-draft', 7]]);
    assert.match(m.text(), /reading the issue/);
    m.view.setIssueDraft({ ok: true, issue: { number: 7, title: 'Slow board', body: 'It takes 3s.\nEvery key.' } });
    assert.doesNotMatch(m.text(), /Pick an issue/, 'back in the form view, to review and confirm');
    const lines = m.screen();
    assert.match(lines.find((line) => line.includes('Title')), /Slow board/, 'the issue title, verbatim');
    assert.doesNotMatch(m.text(), /wipeme|oldbody/, 'what the two fields held was replaced');
    assert.match(m.text(), /It takes 3s\./);
    assert.match(m.text(), /Every key\./);
    assert.match(m.text(), /issue: #7/);
    m.press('ctrl+s', 'enter');
    const action = m.actions.at(-1);
    assert.equal(action.type, 'save');
    assert.equal(action.id, null);
    assert.equal(action.issue, 7);
    assert.deepEqual(controller.parseTaskText(action.text), { title: 'Slow board', description: 'It takes 3s.\nEvery key.' });
    assert.doesNotMatch(action.text, /#7/, 'the number is related, never composed into the title');
    assert.doesNotMatch(action.text, /#<n>/, 'no prefix is composed into the text');
  });

  test('esc after a copy discards the whole thing, and c is offered in the create view alone (S7)', () => {
    const copied = mount({ issues: ready });
    copied.press('n', OPEN, 'c');
    copied.view.setIssueDraft({ ok: true, issue: { number: 7, title: 'Slow board', body: 'It takes 3s.' } });
    assert.match(copied.text(), /Slow board/);
    copied.press('escape');
    assert.deepEqual(copied.actions.map((action) => action.type), ['load-issues', 'issue-draft']);
    assert.match(copied.text(), /Backlog \(2\)/, 'the board is back and nothing was written');

    const edit = mount({ issues: ready });
    edit.press('e', OPEN);
    assert.match(edit.text(), /Pick an issue for #1/);
    assert.doesNotMatch(footerOf(edit.screen()), /c copy/, 'c stays create-only');
    edit.press('c');
    assert.deepEqual(edit.actions.map((action) => action.type), ['load-issues'], 'an edit never copies an issue');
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

  test('a backlog card with no issue is given one inside its edit view (S7)', () => {
    const m = mount({ issues: ready });
    m.press('e');
    assert.match(m.text(), /Edit task #1/);
    assert.match(boxFooter(m.screen()), /alt\+i issue/);
    m.press(OPEN, 'enter');
    assert.match(m.text(), /issue: #12/);
    m.press('ctrl+s', 'enter');
    const action = m.actions.at(-1);
    assert.equal(action.type, 'save');
    assert.equal(action.id, 1);
    assert.equal(action.issue, 12);
    assert.deepEqual(controller.parseTaskText(action.text), {
      title: 'Write docs', description: 'Document the board in the README.\nSecond line.',
    });
  });

  test('alt+u clears the related issue of a backlog card, and a confirmed save writes null (S11)', () => {
    const m = mount({ board: withIssue(42) });
    m.press('e');
    assert.match(boxFooter(m.screen()), /alt\+u unassign/);
    m.press(CLEAR);
    assert.doesNotMatch(m.text(), /issue: #42/);
    assert.match(m.text(), /Edit task #1/);
    m.press('ctrl+s', 'enter');
    const action = m.actions.at(-1);
    assert.equal(action.type, 'save');
    assert.equal(action.id, 1);
    assert.equal(action.issue, null);
  });

  // tasks-form-corrections S3: the CREATE flow offers the same unassign, so a pick `alt+i` made
  // wrongly is undone there — offered only while the form holds an issue, and it touches nothing
  // but that issue.
  test('alt+u undoes an issue picked while creating, exactly as on a backlog card (S3)', () => {
    const m = mount({ issues: ready });
    m.press('n', 'B', 'u', 'y');
    assert.doesNotMatch(boxFooter(m.screen()), /unassign/, 'a create form with no issue offers no unassign');
    m.press(OPEN, 'enter');
    assert.match(m.text(), /issue: #12/);
    assert.match(boxFooter(m.screen()), /alt\+u unassign/);
    m.press(CLEAR);
    assert.doesNotMatch(m.text(), /issue: #12/);
    assert.match(m.text(), /New task/, 'the create view is still the view on screen');
    assert.doesNotMatch(boxFooter(m.screen()), /alt\+u unassign/, 'nothing left to unassign, so no key');
    m.press('ctrl+s', 'enter');
    const save = m.actions.at(-1);
    assert.equal(save.type, 'save');
    assert.equal(save.id, null);
    assert.equal(save.issue, null, 'the undone pick is written as no issue');
    assert.deepEqual(controller.parseTaskText(save.text), { title: 'Buy', description: GUIDE });
  });

  test('esc after clearing writes nothing at all', () => {
    const m = mount({ board: withIssue(42) });
    const before = m.screen();
    m.press('e', CLEAR, 'escape');
    assert.deepEqual(m.actions, []);
    assert.equal(m.closed(), 0);
    assert.deepEqual(m.screen(), before, 'the board is exactly as it was');
  });

  test('an in-progress or done card never offers the edit view, so neither offers the issue keys (S7)', () => {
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

  test('it truncates at 60 or a short terminal like the other views, and never throws', () => {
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

  // S4: the second key of the issue selector copies the issue into the two fields, and it
  // says so with the one word that already means it.
  test('the copy key reads `c copy`, and c still copies the issue into the fields (S4)', () => {
    const m = mount({ issues: ready });
    m.press('n', OPEN);
    const footer = boxFooter(m.screen());
    assert.match(footer, /c copy/);
    assert.doesNotMatch(m.text(), /from issue/, 'the old wording is gone');
    m.press('c');
    assert.deepEqual(m.actions.at(-1), { type: 'issue-draft', number: 12 }, 'the same key still copies it');
  });

  // S7: the selector opens on MY open issues, and `g` — the key the /issues panel already
  // uses for the same switch — widens it to every open issue. The heading says which list is
  // shown and the footer entry names the one the key would switch TO.
  test('the list the selector shows first is my issues, and g widens it to every open issue (S7)', () => {
    const m = mount({ issues: ready });
    m.press('n', OPEN);
    assert.deepEqual(m.actions, [{ type: 'load-issues', scope: 'mine' }]);
    assert.match(m.screen()[1], /Pick an issue.*my issues/);
    assert.match(boxFooter(m.screen()), /g all issues/);
    m.press('g');
    assert.deepEqual(m.actions.at(-1), { type: 'load-issues', scope: 'all' }, 'the same read, the other list');
    assert.match(m.screen()[1], /Pick an issue.*all issues/, 'the heading follows the list');
    assert.match(boxFooter(m.screen()), /g related issues/, 'and the key names the way back');
    m.view.setIssues({ loading: false, rows: [{ number: 99, title: 'Everything' }], error: null }, 'all');
    assert.match(m.text(), /#99 Everything/);
    m.press('g');
    assert.deepEqual(m.actions.at(-1), { type: 'load-issues', scope: 'mine' });
    assert.match(m.screen()[1], /Pick an issue.*my issues/);
    assert.match(boxFooter(m.screen()), /g all issues/);
  });

  test('every open starts from my issues again, and an answer for a list no longer shown changes nothing (S7)', () => {
    const m = mount({ issues: ready });
    m.press('n', OPEN, 'g');
    // The answer of the list it switched away from arrives late and paints nothing.
    m.view.setIssues(ready, 'mine');
    assert.doesNotMatch(m.text(), /#12 Broken pane/);
    assert.match(m.text(), /loading…/);
    m.press('escape', OPEN);
    assert.deepEqual(
      m.actions.filter((action) => action.type === 'load-issues').map((action) => action.scope),
      ['mine', 'all', 'mine'],
    );
    assert.match(m.screen()[1], /Pick an issue.*my issues/);
    assert.match(boxFooter(m.screen()), /g all issues/);
  });

  test('g is the toggle alone, so it never becomes text in the fields (S7)', () => {
    const m = mount({ issues: ready });
    m.press('n', 'K');
    m.press(OPEN, 'g', 'escape');
    const title = m.screen().find((line) => line.includes('Title'));
    assert.match(title, /K▏/, 'the title still holds the one letter that was typed');
    assert.doesNotMatch(title, /g/);
    m.press('g');
    assert.match(m.screen().find((line) => line.includes('Title')), /Kg▏/, 'out of the picker it is ordinary text');
  });

  // S11: an issue a card of this board already holds is offered nowhere, whatever column that
  // card sits in. One holder per column: #1 backlog holds 12, #2 in progress holds 13, #7 done
  // holds 14.
  function holdingBoard() {
    let current = sample();
    current = board.editTask(current, 1, { title: 'Write docs', issue: 12 }).board;
    current = board.editTask(current, 2, { title: 'Second', issue: 13 }).board;
    current = board.moveTask(current, 2, 'in_progress', { sessionId: 'sess-other-0004', now: T0 + 300 }).board;
    current = board.createTask(current, { title: 'Finished' }, T0 + 400).board;
    const added = current.tasks[current.tasks.length - 1].id;
    current = board.editTask(current, added, { title: 'Finished', issue: 14 }).board;
    return board.moveTask(current, added, 'done', { now: T0 + 401 }).board;
  }

  test('an issue another task of this board holds is offered in neither scope, whatever its column (S11)', () => {
    const rows = [
      { number: 12, title: 'Held by backlog' },
      { number: 13, title: 'Held in progress' },
      { number: 14, title: 'Held by done' },
      { number: 15, title: 'Free' },
    ];
    const m = mount({ board: holdingBoard(), issues: { loading: false, rows, error: null } });
    m.press('n', OPEN);
    assert.match(m.text(), /#15 Free/, 'the one issue nobody holds is offered');
    assert.doesNotMatch(m.text(), /#12 |#13 |#14 /, 'no held issue is offered');
    m.press('enter');
    assert.match(m.text(), /issue: #15/, 'and only the free one can be assigned');
    m.press(OPEN, 'g');
    m.view.setIssues({ loading: false, rows, error: null }, 'all');
    assert.match(m.text(), /#15 Free/);
    assert.doesNotMatch(m.text(), /#12 |#13 |#14 /, 'widening the list never widens it to a held issue');
  });

  // S12: in the EDIT view's issue selector the issue the task already holds is the FIRST row,
  // marked as its current one, in both scopes; `enter` on it — or one advertised key — UNASSIGNS
  // it, and choosing any other row replaces it. A task with no current issue offers neither the
  // key nor the unassign behaviour, and `enter` on a normal row keeps assigning.
  const pickerRows = (lines) => lines.map(strip).filter((line) => /^│ #/.test(line)).map((line) => line.slice(2, -1).trim());

  test('the edit view pins the issue the task holds first in both scopes, marked as its current one (S12)', () => {
    const m = mount({ board: withIssue(7), issues: ready });
    m.press('e', OPEN);
    assert.match(m.screen()[1], /Pick an issue for #1/);
    assert.match(m.screen()[1], /my issues/);
    const mine = pickerRows(m.screen());
    assert.match(m.screen()[2], /#7 Slow board · current/, 'the first row of the list is the one it holds');
    assert.equal(mine[0], '#7 Slow board · current', 'and it says it is the current one');
    assert.equal(mine.length, 2, 'the list never repeats it');
    assert.match(mine[1], /^#12 Broken pane$/);
    // `g` shows the other list and the held issue still leads it — even when that read does not
    // carry it at all, because leading the list is the edit view's own rule, not the answer's.
    m.press('g');
    assert.match(m.screen()[1], /Pick an issue for #1.*all issues/);
    m.view.setIssues({ loading: false, rows: [{ number: 99, title: 'Everything' }], error: null }, 'all');
    const all = pickerRows(m.screen());
    assert.equal(all[0], '#7 · current', 'the current issue leads every scope');
    assert.match(all[1], /^#99 Everything$/);
    assert.doesNotMatch(m.text(), /#12 Broken pane/, 'the list it switched away from is gone');
  });

  test('enter on the current issue unassigns it, and the save writes no issue (S12)', () => {
    const m = mount({ board: withIssue(7), issues: ready });
    m.press('e', OPEN, 'enter');
    assert.doesNotMatch(m.text(), /Pick an issue/, 'the selector closes back into the edit view');
    assert.match(m.text(), /Edit task #1/);
    assert.doesNotMatch(m.text(), /issue: #7/, 'the issue it held is cleared');
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues'], 'nothing is written yet');
    m.press('ctrl+s', 'enter');
    const save = m.actions.at(-1);
    assert.equal(save.type, 'save');
    assert.equal(save.id, 1);
    assert.equal(save.issue, null);
    assert.deepEqual(controller.parseTaskText(save.text), {
      title: 'Write docs', description: 'Document the board in the README.\nSecond line.',
    });
  });

  test('one advertised key unassigns it, and only while there is something to unassign (S12)', () => {
    const m = mount({ board: withIssue(7), issues: ready });
    m.press('e', OPEN);
    const footer = boxFooter(m.screen());
    assert.match(footer, /alt\+u unassign/);
    assert.match(footer, /enter assign/, 'assigning another one stays on offer');
    m.press(CLEAR);
    assert.doesNotMatch(m.text(), /Pick an issue/, 'the key closes the selector');
    assert.doesNotMatch(m.text(), /issue: #7/);
    assert.doesNotMatch(boxFooter(m.screen()), /alt\+u unassign/, 'nothing left to unassign, so no key');
    m.press('ctrl+s', 'enter');
    assert.equal(m.actions.at(-1).issue, null);
  });

  test('a task with no current issue offers no unassign entry and nothing to unassign (S12)', () => {
    const m = mount({ board: sample(), issues: ready });
    m.press('e', OPEN);
    assert.doesNotMatch(boxFooter(m.screen()), /unassign/);
    m.press(CLEAR);
    assert.match(m.text(), /Pick an issue/, 'the key is not offered, and it does nothing');
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues']);
    m.press('enter');
    assert.match(m.text(), /issue: #12/, 'enter on a normal row keeps assigning');
    assert.equal(m.actions.some((action) => action.type === 'save'), false, 'and nothing was written');
  });

  test('choosing another row replaces the issue the task holds, and its number is what is saved (S12)', () => {
    const m = mount({ board: withIssue(7), issues: ready });
    m.press('e', OPEN, 'down', 'enter');
    assert.doesNotMatch(m.text(), /Pick an issue/);
    assert.match(m.text(), /issue: #12/);
    assert.doesNotMatch(m.text(), /issue: #7/);
    m.press('ctrl+s', 'enter');
    const save = m.actions.at(-1);
    assert.equal(save.type, 'save');
    assert.equal(save.id, 1);
    assert.equal(save.issue, 12);
  });
});

// S1: the create/edit view's WRITER accepts text only. A keystroke carrying a control character —
// the ESC of a terminal sequence, the \x03 of ctrl+c, any C0/C1 byte — a named key, a modified key
// or a function key is never written, in the Title and in the Description alike. On the Title the
// arrows do nothing but `↓`, which hands the focus to the Description.
describe('the form writes text and nothing else (S1)', () => {
  const titleRow = (m) => m.screen().find((line) => line.includes('Title'));

  test('a terminal sequence and the ctrl+c byte never reach either field', () => {
    const m = mount();
    m.press('n', 'T');
    m.press('\x1b[1;1;1B', '\x03');
    assert.match(titleRow(m), /^│ › Title +T▏ +│$/, 'the title is byte-identical');
    m.press('tab');
    const before = formDescription(m.screen());
    m.press('\x1b[1;1;1B', '\x03');
    assert.deepEqual(formDescription(m.screen()), before, 'the description is byte-identical');
    m.press('ctrl+s', 'enter');
    const saved = m.actions.at(-1);
    assert.equal(saved.type, 'save');
    assert.deepEqual(controller.parseTaskText(saved.text), { title: 'T', description: GUIDE });
  });

  test('↓ on the title hands the focus to the description and writes nothing', () => {
    const m = mount();
    m.press('e');
    assert.match(titleRow(m), /^│ › Title +Write docs▏/, 'the title starts focused');
    m.press('down');
    assert.match(titleRow(m), /^│ {3}Title +Write docs +│$/, 'the title is untouched, and lost the focus');
    assert.match(m.screen().find((line) => line.includes('Description')), /^│ › Description/);
    assert.deepEqual(formDescription(m.screen()), ['Document the board in the README.', 'Second line.▏'],
      'the description kept its own caret, so `↓` wrote nothing into either field');
    m.press('ctrl+s', 'enter');
    const saved = m.actions.at(-1);
    assert.equal(saved.id, 1);
    assert.deepEqual(controller.parseTaskText(saved.text), {
      title: 'Write docs', description: 'Document the board in the README.\nSecond line.',
    });
  });

  test('↑, ←, →, home and end on the title do nothing at all', () => {
    const m = mount();
    m.press('e');
    const before = m.screen();
    m.press('up', 'left', 'right', 'home', 'end');
    assert.deepEqual(m.screen(), before, 'nothing was typed and nothing moved');
    assert.deepEqual(m.actions, [], 'and nothing was handed to the board');
    m.press('tab');
    assert.match(m.screen().find((line) => line.includes('Description')), /^│ › Description/,
      'the focus was still on the title, so tab is what moved it');
  });

  test('a pasted block still lands, folded in the title and whole in the description', () => {
    const m = mount();
    m.press('n');
    m.press('Buy\nNow');
    m.press('tab');
    m.press('one\ntwo');
    m.press('ctrl+s', 'enter');
    assert.deepEqual(controller.parseTaskText(m.actions.at(-1).text), {
      title: 'Buy Now',
      description: `${GUIDE}\none\ntwo`,
    });
  });
});

// S2: a confirmed save whose title is empty writes NOTHING, keeps the view and everything typed in
// it, puts the focus back on the Title and says why in the board's own words, as ONE line inside
// the view. The line goes away by itself once the title has text.
describe('a titleless save is refused, in the board\'s own words (S2)', () => {
  const titleRow = (m) => m.screen().find((line) => line.includes('Title'));
  const noticeRows = (m) => m.screen().filter((line) => line.includes('a task needs a title'));

  test('confirming a save with no title hands nothing over and keeps the form', () => {
    const m = mount();
    m.press('n', 'tab');
    m.press('body');
    m.press('ctrl+s', 'enter');
    assert.deepEqual(m.actions, [], 'the refusal is the view\'s, so nothing is handed over');
    assert.match(m.text(), /New task/, 'the view never closes');
    assert.equal(m.closed(), 0);
    assert.equal(noticeRows(m).length, 1, `the board's sentence, once: ${m.text()}`);
    assert.match(noticeRows(m)[0], /^│ a task needs a title +│$/);
    assert.match(titleRow(m), /^│ › Title +▏ +│$/, 'the focus is back on the Title');
    assert.ok(m.screen().some((line) => /^│ {3}body +│$/.test(line)),
      'and the description is as it was, without its caret: the Title has the focus');
    assert.doesNotMatch(footerOf(m.screen(170)), /enter create/, 'the confirmation is gone');
    assert.match(footerOf(m.screen(170)), /ctrl\+s save/, 'and the form\'s own keys are back');
    // The line goes away by itself once the title has text, and the next save writes.
    m.press('B');
    assert.equal(noticeRows(m).length, 0, 'the line went away with the first letter');
    assert.match(titleRow(m), /^│ › Title +B▏/);
    m.press('ctrl+s', 'enter');
    const saved = m.actions.at(-1);
    assert.equal(saved.type, 'save');
    assert.deepEqual(controller.parseTaskText(saved.text), { title: 'B', description: `${GUIDE}\nbody` });
  });

  test('a whitespace-only title is the same refusal, and an edit that cleared its title too', () => {
    const spaces = mount();
    spaces.press('n', '   ', 'ctrl+s', 'enter');
    assert.deepEqual(spaces.actions, []);
    assert.match(spaces.text(), /New task/);
    assert.equal(noticeRows(spaces).length, 1);

    const editing = mount();
    editing.press('e', 'alt+c', 'ctrl+s', 'enter');
    assert.deepEqual(editing.actions, [], 'an edit is refused the same way');
    assert.match(editing.text(), /Edit task #1/, 'and keeps its view');
    assert.equal(noticeRows(editing).length, 1);
    assert.match(titleRow(editing), /^│ › Title +▏ +│$/);
  });
});

// S3/S5: the issue view's `alt+c create` names the task as one that must CREATE its issue. The mark
// lives in the form, a marked NEW task's heading wears it, and any issue the form held is cleared: a
// task relates an existing issue or creates its own, never both. S5: the same key, in the edit view
// of a backlog card, SETS or TAKES the mark of the card the form opened, so the mark a card carries
// is never one the panel cannot take away again.
describe('the create flow marks a task that creates its issue (S3)', () => {
  const ISSUES = [{ number: 12, title: 'Broken pane' }, { number: 7, title: 'Slow board' }];
  const ready = { loading: false, rows: ISSUES, error: null };
  const OPEN = 'alt+i';
  const CREATE = 'alt+c';
  const CLEAR = 'alt+u';
  const heading = (m) => m.screen()[1];
  // S5: the backlog card that must create its own issue — the one an edit can unassign.
  const markedBoard = () => board.createTask(board.emptyBoard(), {
    title: 'Write docs', description: 'Document the board in the README.\nSecond line.', createIssue: true,
  }, T0).board;
  // S7: the backlog card related to an issue, which the edit view can clear and mark instead.
  const withIssue = (issue = 7) => board.editTask(sample(), 1, {
    title: 'Write docs', description: 'Document the board in the README.\nSecond line.', issue,
  }).board;

  test('alt+c create marks the form, clears the issue and returns to the tagged create view', () => {
    const m = mount({ issues: ready });
    m.press('n', 'B', 'u', 'y');
    m.press(OPEN, 'enter');
    assert.match(m.text(), /issue: #12/, 'the create view holds an issue first');
    m.press(OPEN);
    assert.match(boxFooter(m.screen()), /alt\+c create/, 'the key is offered, under its own words');
    m.press(CREATE);
    assert.doesNotMatch(m.text(), /Pick an issue/, 'the choice is a step of the same view, and it is done');
    assert.match(heading(m), /^│ New task \(creates the issue\) +│$/);
    assert.doesNotMatch(m.text(), /issue: #12/, 'the issue it held is cleared: it creates its own');
    assert.match(m.screen().find((line) => line.includes('Title')), /^│ › Title +Buy▏/,
      'both fields are exactly as they were');
    assert.deepEqual(m.actions.map((action) => action.type), ['load-issues', 'load-issues'],
      'nothing is written by the mark');
    m.press('ctrl+s', 'enter');
    const save = m.actions.at(-1);
    assert.equal(save.type, 'save');
    assert.equal(save.id, null);
    assert.equal(save.issue, null);
    assert.equal(save.createIssue, true);
  });

  test('the mark alone is what hands createIssue over, and the plain create view does not', () => {
    const plain = mount({ issues: ready });
    plain.press('n');
    assert.match(heading(plain), /^│ New task +│$/, 'the plain create heading carries no tag');
    plain.press('B', 'ctrl+s', 'enter');
    assert.equal(plain.actions.at(-1).createIssue, false, 'no mark, no instruction');

    const marked = mount({ issues: ready });
    marked.press('n', 'B', OPEN, CREATE, 'ctrl+s', 'enter');
    const save = marked.actions.at(-1);
    assert.equal(save.type, 'save');
    assert.equal(save.createIssue, true);
    assert.equal(save.issue, null);
  });

  test('alt+u clears the mark, and its entry is offered while the mark is set', () => {
    const m = mount({ issues: ready });
    m.press('n', 'B', OPEN, CREATE);
    assert.match(heading(m), /New task \(creates the issue\)/);
    assert.match(boxFooter(m.screen()), /alt\+u unassign/, 'the mark is something to unassign');
    m.press('alt+u');
    assert.doesNotMatch(m.text(), /creates the issue/);
    assert.match(heading(m), /^│ New task +│$/);
    assert.doesNotMatch(boxFooter(m.screen()), /alt\+u unassign/, 'nothing left to unassign, so no key');
    m.press('ctrl+s', 'enter');
    assert.equal(m.actions.at(-1).createIssue, false);
  });

  test('alt+u inside the issue view clears the mark as it clears an issue', () => {
    const m = mount({ issues: ready });
    m.press('n', 'B', OPEN, CREATE);
    m.press(OPEN);
    assert.match(boxFooter(m.screen()), /alt\+u unassign/);
    m.press('alt+u');
    assert.doesNotMatch(m.text(), /Pick an issue/, 'the key closes the issue view back into the form');
    assert.doesNotMatch(m.text(), /creates the issue/);
    assert.match(heading(m), /^│ New task +│$/);
  });

  // S5: the mark has to come off again with the key that put it there, and not with `ctrl+c` —
  // which closes the panel. `alt+c` is a TOGGLE, and the entry names the action it would take.
  test('alt+c is a toggle: the key that made the mark takes it away again (S5)', () => {
    const m = mount({ issues: ready });
    m.press('n', 'B', OPEN, CREATE);
    assert.match(heading(m), /New task \(creates the issue\)/);
    m.press(OPEN);
    assert.match(boxFooter(m.screen()), /alt\+c unmark/, 'the entry names what the key would do now');
    assert.doesNotMatch(boxFooter(m.screen()), /alt\+c create/);
    m.press(CREATE);
    assert.doesNotMatch(m.text(), /Pick an issue/, 'the toggle closes back into the form');
    assert.match(heading(m), /^│ New task +│$/);
    // The same key puts it back, so the pair of states is one key away in either direction.
    m.press(OPEN);
    assert.match(boxFooter(m.screen()), /alt\+c create/);
    m.press(CREATE);
    assert.match(heading(m), /New task \(creates the issue\)/);
    m.press('ctrl+s', 'enter');
    assert.equal(m.actions.at(-1).createIssue, true);
    assert.equal(m.actions.at(-1).issue, null, 'the mark and an issue are never handed over together');
  });

  test('nothing of the mark answers to ctrl+c, which closes the panel (S5)', () => {
    const m = mount({ issues: ready });
    m.press('n', 'B', OPEN, CREATE);
    m.press(OPEN);
    m.press('ctrl+c');
    assert.equal(m.closed(), 0, 'the issue view owns every key while it is up');
    assert.match(m.text(), /Pick an issue/, 'ctrl+c changed nothing and stays in the view');
    m.press('escape');
    m.press('ctrl+c');
    assert.equal(m.closed(), 0, 'the form owns them too');
    assert.doesNotMatch(m.text(), /Issue\s+creates/, 'and the mark is untouched');
    // What the panel prints are the chords: `alt+c` toggles, `alt+u` unassigns.
    assert.match(boxFooter(m.screen()), /alt\+u unassign/);
    assert.match(boxFooter(m.screen()), /alt\+c clear/);
    assert.doesNotMatch(boxFooter(m.screen()), /ctrl\+c/);
  });

  test('assigning an issue clears the mark, with enter and with c copy', () => {
    const assigned = mount({ issues: ready });
    assigned.press('n', 'B', OPEN, CREATE);
    assigned.press(OPEN, 'enter');
    assert.match(assigned.text(), /issue: #12/);
    assert.doesNotMatch(assigned.text(), /creates the issue/, 'a related issue and the mark never coexist');
    assigned.press('ctrl+s', 'enter');
    assert.equal(assigned.actions.at(-1).issue, 12);
    assert.equal(assigned.actions.at(-1).createIssue, false);

    const copied = mount({ issues: ready });
    copied.press('n', OPEN, CREATE);
    copied.press(OPEN, 'c');
    copied.view.setIssueDraft({ ok: true, issue: { number: 7, title: 'Slow board', body: 'It takes 3s.' } });
    assert.doesNotMatch(copied.text(), /creates the issue/);
    copied.press('ctrl+s', 'enter');
    assert.equal(copied.actions.at(-1).issue, 7);
    assert.equal(copied.actions.at(-1).createIssue, false);
  });

  // S5/S7: the edit view of a MARKED card carries the mark, so the footer offers the key that
  // takes it away and a save that leaves it alone writes the mark exactly as it found it. The
  // human asked for that in their own words: «edit deberia dejar sacarla si ya no la quiero,
  // unasignar».
  test('the edit view carries the card\'s mark, offers the unassign and saves it back (S5)', () => {
    const m = mount({ board: markedBoard(), issues: ready });
    m.press('e');
    assert.match(heading(m), /^│ Edit task #1 \(creates the issue\) +│$/, 'the edit heading wears the mark it shows');
    assert.match(boxFooter(m.screen()), /alt\+u unassign/, 'a mark is something to unassign');
    m.press('ctrl+s', 'enter');
    const kept = m.actions.at(-1);
    assert.equal(kept.type, 'save');
    assert.equal(kept.id, 1);
    assert.equal(kept.createIssue, true, 'the form hands back the mark it opened with');

    // And the key it offered is what takes the mark away: the same save then says so.
    const cleared = mount({ board: markedBoard(), issues: ready });
    cleared.press('e', CLEAR);
    assert.match(cleared.text(), /Edit task #1/, 'the key stays in the edit view');
    assert.match(heading(cleared), /^│ Edit task #1 +│$/, 'and the heading drops the mark with it');
    assert.doesNotMatch(cleared.text(), /creates the issue/);
    assert.doesNotMatch(cleared.text(), /issue: #/, 'a mark is no issue to paint');
    assert.doesNotMatch(boxFooter(cleared.screen()), /alt\+u unassign/, 'nothing left to unassign, so no key');
    cleared.press('ctrl+s', 'enter');
    assert.equal(cleared.actions.at(-1).createIssue, false, 'the save clears the mark');
  });

  // S7: the pair is ONE decision, so its other direction is written by an edit as well — a card
  // that holds an issue is edited to clear it and create its own, and the two never go out
  // together.
  test('editing an assigned card clears the issue and sets the mark, and the pair decides (S7)', () => {
    const m = mount({ board: withIssue(7), issues: ready });
    m.press('e', OPEN);
    assert.match(boxFooter(m.screen()), /alt\+c create/, 'the mark is on offer where it can act');
    m.press(CREATE);
    assert.doesNotMatch(m.text(), /Pick an issue/, 'the toggle closes back into the form');
    assert.doesNotMatch(m.text(), /issue: #7/, 'the issue it held is cleared: it creates its own');
    assert.match(heading(m), /^│ Edit task #1 \(creates the issue\) +│$/, 'and the form says so in its heading');
    m.press('ctrl+s', 'enter');
    const save = m.actions.at(-1);
    assert.equal(save.type, 'save');
    assert.equal(save.id, 1);
    assert.equal(save.issue, null);
    assert.equal(save.createIssue, true);
  });
});
