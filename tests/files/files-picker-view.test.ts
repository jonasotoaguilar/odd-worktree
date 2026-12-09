'use strict';
// T6 (files-picker S1-S6, S14, S15): `lib/files/files-picker-view.ts` — the `/files`
// panel, as a composition of T1's listing, T4's rows and T5's preview.
//
// Contract under test, as observable output only: the card frame, the `›` search
// row, the two panes and their widths, the rows and their badges/ages/tones, the
// footer's one option per key with the active order, the keys of S4, the mouse
// routes of S5, and the four ways the panel settles (insert, editor, close, and
// the listing that never arrives). The listing and the preview are injected, so
// the whole suite runs without a repository, a theme or a highlighter.
//
// T9 adds the round L9 rules to the same surface: the info row with the counts
// and the order at the list's edge (S22), the folder order named `tree` (S23), the
// full-height preview geometry with the rule under the body (S25) and the Tab mark
// bar in a theme role (S26). Its "a cursor only rests on file rows" rule (S24) is
// superseded by S38's every-row cursor, and the tree round's "shift+space folds the
// other groups" (S34) by S39's one toggle over every group. Whatever a rule change
// retargeted says so where it is asserted.
//
// T2 (code-fragments S2, S3, S4, S5, S6, S9, S11, D3) adds the SECOND focus: `→`
// moves it into the focused file's preview, where the bindings are the preview's own
// — arrows move a line focus, `tab` chooses a fragment, typing edits that
// fragment's comment — and none of the list's. The notes it stores are the view's
// ephemeral state: they paint a mark in the list and in the pane and leave only
// through the send payload, one `{ paths, notes }` object (C-C) that a send holding no
// note keeps today's `@` text with (D3).

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const { createFilesPickerView } = require('../../lib/files/files-picker-view.ts');
const { FRAGMENT_MARK_ROLE } = require('../../lib/files/files-preview.ts');

// Optional real dependency: the host's pi-tui package, which owns the ONE matcher
// this view's keys are written against. CI installs no dependencies, so resolve it
// once here and SKIP only the test that genuinely needs it; every other case runs
// through the fake helpers above or the view's own spelled fallback.
let TUI_AVAILABLE = false;
try {
  require.resolve('@earendil-works/pi-tui');
  TUI_AVAILABLE = true;
} catch {
  TUI_AVAILABLE = false;
}
if (!TUI_AVAILABLE) {
  console.error(
    'files-picker-view: SKIPPING the real-matcher shift+space test (no @earendil-works/pi-tui found)',
  );
}

/**
 * The member of the real pi-tui module this suite drives. The package's own declaration of that
 * module (`lib/extension-support/pi-modules.d.ts`) holds only what an entry calls, so a suite that
 * exercises the host's real matcher names it here.
 */
interface RealTui {
  matchesKey: (data: string, keyId: string) => boolean;
}

const realTui = async (): Promise<RealTui> =>
  (await import('@earendil-works/pi-tui')) as unknown as RealTui;

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;
const HOUR = 3_600_000;
const WIDTH = 120;
// The terminal rows the view is offered; the card takes its share of them (S15).
const ROWS_AVAILABLE = 20;
const CARD_HEIGHT = 17;
// 0-based row of the first body row: the top rule, the search row, the info row.
const BODY_TOP = 3;
// S25: the row the blank separator row used to be is the INFO row — the counts,
// the fill and the order — and the preview's box top border rides it. A
// full-width rule then closes the body under both columns on its own row, so the
// chrome is the top rule, the search row, the info row, that rule, the footer and
// the bottom rule: six rows, and the body keeps CARD_HEIGHT - 6.
const INFO_ROW = 2;
const SEARCH_ROW = 1;
const BODY_ROWS = CARD_HEIGHT - 6;
const RULE_ROW = BODY_TOP + BODY_ROWS;
const CURSOR_MARK = '\u25b8';
const SELECTION_MARK = '\u258f';
const LIST_MAX_WIDTH = 64;

const strip = (value) => String(value).replace(/\x1b\[[0-9;]*m/g, '');

// ANSI-aware stand-ins for the host TUI helpers, injected exactly as the view
// takes them: nothing here is imported statically.
const helpers = {
  visibleWidth: (text) => [...strip(text)].length,
  truncateToWidth: (text, width, ellipsis = '\u2026') => {
    const chars = [...String(text)];
    return chars.length > width
      ? `${chars.slice(0, Math.max(0, width - 1)).join('')}${ellipsis}`
      : String(text);
  },
  wrapTextWithAnsi: (text, width) => {
    const chars = [...String(text)];
    const rows = [];
    for (let at = 0; at < chars.length; at += Math.max(1, width)) {
      rows.push(chars.slice(at, at + Math.max(1, width)).join(''));
    }
    return rows.length > 0 ? rows : [''];
  },
  matchesKey: (data, name) => data === name,
  isKeyRelease: (data) => data === 'release',
};

const plainTheme = {
  fg: (_role, text) => String(text),
  bold: (text) => String(text),
  bg: (_role, text) => String(text),
};

// A theme that records which role painted each string and paints every role with
// its own SGR code, so a rendered line can be read for the ROLE behind a token.
const ROLE_SGR = { accent: 96, customMessageLabel: 33, muted: 90, dim: 2, border: 34, text: 39, error: 91 };

function recordingTheme() {
  const calls = [];
  const code = (role) => ROLE_SGR[role] ?? 95;
  return {
    calls,
    fg(role, text) {
      calls.push({ role, text: String(text) });
      return `\x1b[${code(role)}m${text}\x1b[0m`;
    },
    bold(text) {
      calls.push({ role: 'bold', text: String(text) });
      return `\x1b[1m${text}\x1b[22m`;
    },
    // S13: the style a comment's body wears, recorded like every other paint so a
    // test can tell the italic prose from the code it sits beside.
    italic(text) {
      calls.push({ role: 'italic', text: String(text) });
      return `\x1b[3m${text}\x1b[23m`;
    },
    bg(role, text) {
      calls.push({ role: `bg:${role}`, text: String(text) });
      return `\x1b[48;5;${code(role)}m${text}\x1b[0m`;
    },
  };
}

// S4: Pi's `theme.bg(token, text)` answers only the tokens its token table holds in the
// BACKGROUND slot and throws `Unknown theme color: <token>` for every other one, so a band
// named after the mark's FOREGROUND role paints nothing on a real theme. This theme answers
// the platform's way and paints every band it resolves with one fixed background SGR, so a
// banded row is readable without a per-role table.
const BACKGROUND_ROLES = [
  'selectedBg', 'searchMatchBg', 'userMessageBg', 'customMessageBg',
  'toolPendingBg', 'toolSuccessBg', 'toolErrorBg',
];
const BACKGROUND_SGR = '\x1b[48;5;24m';

function platformTheme() {
  const calls = [];
  const bgCalls = [];
  return {
    calls,
    bgCalls,
    fg(role, text) {
      calls.push({ role, text: String(text) });
      return `\x1b[${ROLE_SGR[role] ?? 95}m${text}\x1b[0m`;
    },
    bold: (text) => String(text),
    italic(text) {
      calls.push({ role: 'italic', text: String(text) });
      return `\x1b[3m${text}\x1b[23m`;
    },
    bg(role, text) {
      bgCalls.push(role);
      if (!BACKGROUND_ROLES.includes(role)) throw new Error(`Unknown theme color: ${role}`);
      calls.push({ role: `bg:${role}`, text: String(text) });
      return `${BACKGROUND_SGR}${text}\x1b[0m`;
    },
  };
}

const SCOPE = { root: '/home/dev/repo-worktrees/files-picker', kind: 'worktree', label: 'files-picker' };

// The listing T1 answers: changed first and newest first, then clean by path.
const FILES = [
  { path: 'brand-new.ts', state: 'new', mtimeMs: NOW - 5_000, age: '5s' },
  { path: 'src/cursor.ts', state: 'modified', mtimeMs: NOW - 2 * HOUR, age: '2h' },
  { path: 'README.md', state: 'clean' },
  { path: 'src/lib/util.ts', state: 'clean' },
];

// A listing with two top-level folders, one nested folder and a root file, so the
// S30/S39 fold rules have something to open and something to leave closed.
const NESTED = [
  { path: 'src/web/test.ts', state: 'clean' },
  { path: 'src/index.ts', state: 'clean' },
  { path: 'web/app.ts', state: 'clean' },
  { path: 'README.md', state: 'clean' },
];

function preview(lines) {
  return { kind: 'text', lines };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function mount(options: any = {}) {
  const calls = { insert: [], open: [], close: 0, render: 0 };
  let renders = 0;
  const view = createFilesPickerView({
    theme: options.theme === undefined ? plainTheme : options.theme,
    helpers: options.helpers === undefined ? helpers : options.helpers,
    rowsAvailable: options.rowsAvailable === undefined ? ROWS_AVAILABLE : options.rowsAvailable,
    scope: options.scope === undefined ? SCOPE : options.scope,
    cwd: '/home/dev/repo/files-picker',
    loadEntries: options.loadEntries === undefined
      ? async () => ({ ok: true, entries: options.entries === undefined ? FILES : options.entries })
      : options.loadEntries,
    loadPreview: options.loadPreview === undefined
      ? async (path) => preview([`preview of ${path}`, 'second line'])
      : options.loadPreview,
    loadAddedRanges: options.loadAddedRanges,
    highlight: options.highlight,
    languageForPath: options.languageForPath,
    now: options.now === undefined ? NOW : options.now,
    // C-C: `onInsert` receives ONE object — the paths and the notes they carry.
    onInsert: (request) => {
      calls.insert.push(request);
      if (typeof options.onInsert === 'function') options.onInsert(request);
    },
    onOpen: (path) => {
      calls.open.push(path);
      if (typeof options.onOpen === 'function') options.onOpen(path);
    },
    onClose: () => {
      calls.close += 1;
      if (typeof options.onClose === 'function') options.onClose();
    },
    requestRender: () => {
      renders += 1;
      calls.render = renders;
      if (typeof options.requestRender === 'function') options.requestRender();
    },
  });
  return { view, calls, renderCount: () => renders };
}

// A mounted panel that already paints its listing and its first preview.
async function open(options: any = {}) {
  const mounted = mount(options);
  const width = options.width === undefined ? WIDTH : options.width;
  mounted.view.render(width);
  await tick();
  mounted.view.render(width);
  await tick();
  mounted.view.render(width);
  return mounted;
}

function rowsOf(view, width = WIDTH) {
  return view.render(width).map(strip);
}

function rowOf(rows, text) {
  const index = rows.findIndex((row) => row.includes(text));
  assert.ok(index >= 0, `missing ${JSON.stringify(text)} in the frame:\n${rows.join('\n')}`);
  return index;
}

// The left pane cell of the row painting `text`, without the card border.
function listCell(rows, text) {
  return (rows[rowOf(rows, text)].split(' │ ')[0] || '').replace(/^│ /, '');
}

function footerOf(rows, _width?: any) {
  return rows[rows.length - 2].replace(/^│ /, '').replace(/ +│$/, '');
}

function bodyText(rows) {
  return rows.slice(BODY_TOP, rows.length - 2).join('\n');
}

// Every body row's list cell, trailing blanks trimmed: the marker column, the
// indent and the label, as the reader sees them (S29's chevrons read from here).
function bodyCells(rows, width = WIDTH) {
  return rows.slice(BODY_TOP, RULE_ROW).map((row) => listLine(row, width).trimEnd());
}

// The group rows only: the cursor mark or a blank, then the chevron (S29).
function groupCells(rows, width = WIDTH) {
  return bodyCells(rows, width).filter((cell) => /^[\u25b8 ][\u25be\u25b8] /.test(cell));
}

function selectedRow(rows) {
  // The cursor mark owns the FIRST cell of the marker column; a collapsed group's
  // chevron paints the second one, so the glyph alone no longer identifies the
  // focused row (S29).
  const line = rows.find((row) => row.slice(2).startsWith(CURSOR_MARK));
  assert.ok(line, 'a selected row must be painted');
  return line;
}

// The list pane's painted width, measured from the frame a click is routed through.
function listWidth(rows) {
  return rows[BODY_TOP].indexOf(' │ ') - 2;
}

function previewStart(rows) {
  return rows[BODY_TOP].indexOf(' │ ') + 3;
}

// The two pane widths the card computes for one width (S15, S25), read here so a
// cell can be sliced even on a row that carries no painted pane rule.
function paneWidths(width = WIDTH) {
  const inner = width - 4;
  const list = Math.max(1, Math.min(LIST_MAX_WIDTH, Math.floor(inner * 0.45)));
  return { inner, list, preview: Math.max(0, inner - list - 3) };
}

// The list column's cell of one row, without the card border.
function listLine(row, width = WIDTH) {
  return [...row].slice(2, 2 + paneWidths(width).list).join('');
}

// The preview pane's cell of the row the box top rides (S25).
function previewTop(rows) {
  const start = previewStart(rows);
  return [...rows[INFO_ROW]].slice(start, [...rows[INFO_ROW]].length - 2).join('');
}

// The list pane's cell of the info row: the counts, the fill and the order (S22).
function infoCell(rows, width = WIDTH) {
  return listLine(rows[INFO_ROW], width);
}

// The selected row's list cell, without the three-cell marker column.
function selectedLabel(rows, width = WIDTH) {
  return listLine(selectedRow(rows), width).slice(3).trim();
}

// The selected row's first label token: a file name, or a group row's name.
function selectedName(rows, width = WIDTH) {
  return selectedLabel(rows, width).split(/\s+/)[0];
}

// The SGR sequence in force at the FIRST `glyph` of a painted row, or '' when the
// cell is unstyled: a theme role always leaves one behind (S26).
function sgrAt(line, glyph) {
  const at = line.indexOf(glyph);
  if (at < 0) return '';
  const found = [...line.slice(0, at).matchAll(/\x1b\[[0-9;]*m/g)];
  return found.length === 0 ? '' : found[found.length - 1][0];
}

function previewPane(rows, offset) {
  const row = [...rows[BODY_TOP + offset]];
  const start = previewStart(rows);
  return row.slice(start, row.length - 2).join('');
}

// Every body row's preview cell: the pane as the reader sees it, without the list
// column beside it (S2, S3).
function previewBody(rows) {
  return Array.from({ length: BODY_ROWS }, (_, offset) => previewPane(rows, offset));
}

// S12: the comment block the pane paints, as the preview cell of a body row: the
// pane's own box around it, for a file of `total` lines — the gutter width is what
// the block's indent to the code column is measured from. Its frame costs two
// columns and one blank cell of padding on each side.
function commentBox(total = 2) {
  const interior = paneWidths().preview - 2;
  // S6 (files-tasks-polish): the pane reserves the `+` cell between the mark column and
  // the number, so the comment block's indent spends it too.
  const indent = 2 + String(total).length + 1;
  const block = interior - indent;
  return { indent: ' '.repeat(indent), block, body: block - 4 };
}

function commentTop(total = 2) {
  const { indent, block } = commentBox(total);
  return `│${indent}\u256d${'\u2500'.repeat(block - 2)}\u256e│`;
}

function commentLine(text, total = 2) {
  const { indent, body } = commentBox(total);
  return `│${indent}\u2502 ${String(text).padEnd(body)} \u2502│`;
}

function commentBottom(total = 2) {
  const { indent, block } = commentBox(total);
  return `│${indent}\u2570${'\u2500'.repeat(block - 2)}\u256f│`;
}

// The cells a render painted with the focus band, as plain text: the line a band
// covers is the one whose content appears there (S2, S3).
function bandedOf(theme) {
  return theme.calls
    .filter((call) => call.role === 'bg:selectedBg')
    .map((call) => strip(call.text).trim());
}

// A mouse event local to the last painted card.
function mouse(overrides = {}) {
  return {
    type: 'click',
    button: 'left',
    x: 3,
    y: BODY_TOP,
    width: WIDTH,
    height: CARD_HEIGHT,
    ...overrides,
  };
}

describe('the card chrome (S1, S15)', () => {
  test('the frame is exact at two widths, with Files at the left and esc at the right', async () => {
    const { view } = await open({ scope: undefined });
    for (const width of [120, 80]) {
      const rows = rowsOf(view, width);
      assert.equal(rows.length, CARD_HEIGHT);
      for (const row of rows) assert.equal(helpers.visibleWidth(row), width, `no row is ragged at ${width}`);
      assert.ok(rows[0].startsWith('╭─ ✿ Files'), rows[0]);
      assert.ok(rows[0].endsWith('esc ╮'), rows[0]);
      assert.ok(rows[rows.length - 1].startsWith('╰─'));
      assert.ok(rows[rows.length - 1].endsWith('╯'));
    }
  });

  test('the listing path rides the title at the left, and esc keeps the far corner alone (S37)', async () => {
    const { view } = await open();
    // The whole row, as painted: the panel's name, ` · `, the path, the filling
    // rule, and `esc` alone at the right corner. The 63-column fill is
    // 120 - 47 (title + path) - 5 (chrome) - 5 (the ` esc ` cell).
    assert.equal(
      rowsOf(view)[0],
      `╭─ ✿ Files · ${SCOPE.root} ${'─'.repeat(63)} esc ╮`,
      'the path rides the panel title, never the right corner',
    );
    // The path is nowhere near the corner: what follows it is only the rule and the
    // `esc` cell.
    const afterPath = rowsOf(view)[0].slice(3 + `✿ Files · ${SCOPE.root}`.length);
    assert.match(afterPath, /^ ─+ esc ╮$/, `only the rule and esc follow the path: ${JSON.stringify(afterPath)}`);
  });

  test('the commits ahead of the base ride the title, and only ahead is named (S44)', async () => {
    const ahead = {
      ...SCOPE,
      detail: { comparison: 'main', ahead: 3, behind: 310, lastCommitSubject: 'fix(warp): the dash' },
    };
    const { view } = await open({ scope: ahead });
    const title = rowsOf(view)[0];
    assert.ok(title.startsWith(`╭─ ✿ Files · ${SCOPE.root} · ↑3 main `),
      `the ahead field is the title's tail, never beside a behind count: ${title}`);
    assert.ok(!title.includes('↓'), 'behind is not painted next to ahead');
    assert.equal(helpers.visibleWidth(title), WIDTH);

    // Already on top of the base, or never measured: no field at all.
    const level = await open({ scope: { ...SCOPE, detail: { comparison: 'main', ahead: 0, behind: 4 } } });
    assert.ok(rowsOf(level.view)[0].startsWith(`╭─ ✿ Files · ${SCOPE.root} `), 'no ahead, no field');
    const unmeasured = await open({ scope: { ...SCOPE, detail: {} } });
    assert.ok(rowsOf(unmeasured.view)[0].startsWith(`╭─ ✿ Files · ${SCOPE.root} `), 'no detail, no field');
  });

  test('a narrow title keeps the ahead field and gives way with the path (S44)', async () => {
    const { view } = await open({
      scope: { ...SCOPE, detail: { comparison: 'main', ahead: 12, behind: 310 } },
    });
    // 52 columns: 30 for the detail, of which the field takes 9, so the path keeps
    // 21 and still shows the identifying tail.
    const narrow = view.render(52).map(strip)[0];
    assert.equal(narrow, '╭─ ✿ Files · …rktrees/files-picker · ↑12 main  esc ╮',
      'the field is never elided; the path gives way to it');
    // Too narrow for a path worth painting: the field keeps the row alone.
    const tiniest = view.render(34).map(strip)[0];
    assert.ok(tiniest.includes('↑12 main'), tiniest);
    assert.ok(!tiniest.includes('…'), `no elided path beside the field at the smallest width: ${tiniest}`);
    assert.ok(!tiniest.includes('files-picker'), 'the path is gone, not truncated into the field');
    for (const width of [52, 34]) {
      assert.equal(helpers.visibleWidth(view.render(width).map(strip)[0]), width, `the row fills ${width}`);
    }
  });

  test('a narrow card elides the path from its left, so the tail that identifies the checkout survives (S37)', async () => {
    const { view } = await open();
    // 50 columns: the title keeps 30 for the path (50 - 7 for `✿ Files` - 3 for
    // ` · ` - 5 for the chrome - 5 for ` esc `), which keeps the last 29 characters.
    assert.equal(
      view.render(50).map(strip)[0],
      '╭─ ✿ Files · …v/repo-worktrees/files-picker  esc ╮',
    );
    // 40 columns leaves 20 for the path: the tail still names the checkout.
    assert.equal(
      view.render(40).map(strip)[0],
      '╭─ ✿ Files · …ktrees/files-picker  esc ╮',
    );
    for (const width of [50, 40]) {
      const row = view.render(width).map(strip)[0];
      assert.equal(helpers.visibleWidth(row), width);
      assert.ok(row.startsWith('╭─ ✿ Files · …'), `the path still follows the title at ${width}: ${row}`);
      assert.ok(!row.includes('/home'), 'the head of the path gives way, never its tail');
      assert.ok(row.includes(SCOPE.root.slice(-10)), `the identifying tail survives at ${width}: ${row}`);
      assert.ok(row.endsWith('esc ╮'), 'esc keeps the far right corner');
    }
  });

  test('the card uses the rows it is offered, grows with them and never exceeds them', async () => {
    let previous = 0;
    for (const rowsAvailable of [20, 40, 60]) {
      const { view } = await open({ rowsAvailable });
      const rows = rowsOf(view);
      for (const row of rows) assert.equal(helpers.visibleWidth(row), WIDTH);
      assert.ok(rows.length > previous, `the card grows with ${rowsAvailable} rows`);
      assert.ok(rows.length <= rowsAvailable, `the card never exceeds the ${rowsAvailable} rows`);
      const painted = footerOf(rows);
      assert.ok(painted.includes('esc') && painted.includes('tab'), `the footer is painted: ${painted}`);
      previous = rows.length;
    }
    assert.equal(mount({ rowsAvailable: () => 40 }).view.render(WIDTH).length, 34);
    assert.deepEqual(mount({ rowsAvailable: () => { throw new Error('no rows'); } }).view.render(WIDTH), []);
    const absent = createFilesPickerView({ loadEntries: async () => ({ ok: true, entries: [] }) });
    assert.deepEqual(absent.render(WIDTH), []);
    assert.deepEqual(absent.render(0), []);
  });

  test('a terminal too narrow or too short paints one fitted line', async () => {
    const { view } = await open({ rowsAvailable: 12 });
    const narrow = view.render(10).map(strip);
    assert.equal(narrow.length, 1);
    assert.equal(helpers.visibleWidth(narrow[0]), 10);
    assert.ok(narrow[0].startsWith('Files'));
    assert.equal(mount({ rowsAvailable: 5 }).view.render(WIDTH).length, 1);
  });

  test('the smallest card keeps the frame, the search row and the footer, and drops the path first', async () => {
    const { view } = await open({ rowsAvailable: 8 });
    for (const width of [20, 24]) {
      const rows = rowsOf(view, width);
      assert.equal(rows.length, 6, 'the smallest card still paints every chrome row');
      for (const row of rows) assert.equal(helpers.visibleWidth(row), width, `no row is ragged at ${width}`);
      assert.ok(rows[0].startsWith('╭─ ✿ Files'), rows[0]);
      assert.ok(rows[0].endsWith('esc ╮'), 'too narrow a card drops the path, never the title or esc');
      assert.ok(rows[SEARCH_ROW].startsWith('│ › '), `the search row keeps its prompt: ${rows[SEARCH_ROW]}`);
      // The rule changed with S25: the search row is now the list pane's width, so
      // the narrowest card elides the placeholder word instead of the query row
      // crossing the whole card.
      assert.ok(infoCell(rows).includes('/'), `the smallest card still counts its files: ${infoCell(rows)}`);
      assert.ok(footerOf(rows).includes('esc'), `the smallest card still names esc: ${footerOf(rows)}`);
    }
  });

  test('the search row sits under the title, narrowed to the list pane (S25)', async () => {
    const { view } = await open();
    const rows = rowsOf(view);
    assert.ok(rows[SEARCH_ROW].startsWith('│ › Search'), rows[SEARCH_ROW]);
    assert.ok(rows[SEARCH_ROW].endsWith('│'));
    // The search row is the list pane's width; the preview column beside it is
    // blank, and the info row sits directly under it in the list column.
    assert.equal((rows[SEARCH_ROW].match(/│/g) || []).length, 2, 'no pane rule crosses the search row');
    assert.equal(rows[SEARCH_ROW].slice(2 + listWidth(rows), -2).trim(), '', 'the search row never spills into the preview');
    assert.match(infoCell(rows), /^4\/4 \(0\) ─+ files$/, 'the info row sits under the search row');
    assert.ok(rows[BODY_TOP].includes('brand-new.ts'), 'the list starts under the info row');
  });

  test('the search row never paints past the list pane, however long the query', async () => {
    const { view } = await open();
    const long = 'a-very-long-query-that-cannot-fit-in-the-list-pane';
    for (const character of long) view.handleInput(character);
    // At 40 columns the list pane is 16 cells: the query is elided there, never
    // painted over the preview's column.
    const narrow = rowsOf(view, 40);
    assert.ok(narrow[SEARCH_ROW].includes('a-very-long'), narrow[SEARCH_ROW]);
    assert.ok(narrow[SEARCH_ROW].includes('\u2026'), 'the query is elided at the pane edge');
    assert.equal(narrow[SEARCH_ROW].slice(2 + paneWidths(40).list, -2).trim(), '');
    for (const row of narrow) assert.equal(helpers.visibleWidth(row), 40);
    const wide = rowsOf(view);
    assert.ok(wide[SEARCH_ROW].includes(long), 'the full query fits the wider list pane');
    assert.equal(wide[SEARCH_ROW].slice(2 + paneWidths().list, -2).trim(), '');
  });

  test('the body is two panes split by one rule, the list at 45% and capped at 64 columns', async () => {
    const { view } = await open();
    for (const [width, expected] of [[72, 30], [120, 52], [200, LIST_MAX_WIDTH]]) {
      const rows = rowsOf(view, width);
      for (const row of rows) assert.equal(helpers.visibleWidth(row), width, `no row is ragged at ${width}`);
      assert.equal(listWidth(rows), expected, `the list takes its share at ${width}`);
      const preview = [...rows[BODY_TOP]].length - 2 - previewStart(rows);
      assert.equal(preview, width - 4 - expected - 3, `the preview keeps the rest at ${width}`);
      assert.equal((rows[BODY_TOP].match(/│/g) || []).length >= 3, true, 'the panes are ruled apart');
    }
  });
});

describe('the footer (S4)', () => {
  test('names one option per key and never advertises the compatible alternates', async () => {
    const { view } = await open();
    // S7: with no mark there is nothing to send, so the insert key is not named.
    const empty = footerOf(rowsOf(view, 200));
    assert.ok(!empty.includes('enter insert'), `nothing to send, so no insert key is named: ${empty}`);
    // One mark gives the send key something to do, and the focus steps off it so the
    // unmarked row still states `tab select`.
    view.handleInput('tab');
    view.handleInput('down');
    // S32: the flat order paints no group, so its footer names no fold key.
    const flat = footerOf(rowsOf(view, 200));
    for (const token of [
      '↑/↓ move', 'tab select', '→ preview', 'ctrl+j/k scroll', 'ctrl+o order',
      'ctrl+u clear', 'ctrl+e edit', 'enter insert', 'esc close',
    ]) {
      assert.ok(flat.includes(token), `the footer names ${token}: ${flat}`);
    }
    for (const hidden of ['space', 'fold', 'ctrl+k', 'ctrl+shift', 'ctrl+c', 'esc/', 'home', 'end', 'enter/']) {
      assert.ok(!flat.includes(hidden), `the flat footer never names ${hidden}: ${flat}`);
    }
    assert.ok(flat.endsWith('esc close'), `the flat footer ends at its last key, not at an order name: ${flat}`);

    // S7/S9: the whole-file note key and the tab word follow the focused row. The
    // row under the cursor is not marked, so neither the note nor a deselect is
    // offered; the Tab mark turns both on.
    assert.ok(!flat.includes('ctrl+n note'), `an unselected row offers no whole-file note: ${flat}`);
    view.handleInput('up');
    const marked = footerOf(rowsOf(view, 200));
    assert.ok(marked.includes('ctrl+n note'), `a fully selected file offers the note key: ${marked}`);
    assert.ok(marked.includes('tab deselect'), `and its tab key states the deselect: ${marked}`);

    // S32, S40: the trees earn the two fold keys, in the same one-key style, and the
    // shift+space one names the action it would perform.
    for (const [order, action] of [['tree', 'shift+space expand all'], ['ext', 'shift+space collapse all']]) {
      view.handleInput('ctrl+o');
      const tree = footerOf(rowsOf(view, 200));
      for (const token of ['space fold', action, 'ctrl+u clear', 'ctrl+e edit', 'enter insert', 'esc close']) {
        assert.ok(tree.includes(token), `the ${order} footer names ${token}: ${tree}`);
      }
      assert.ok(tree.endsWith('esc close'), `the ${order} footer ends at its last key: ${tree}`);
      assert.match(infoCell(rowsOf(view, 200), 200), new RegExp(` ${order}$`), `the info row names the ${order} order`);
    }
  });

  test('paints each key in the key role and its description muted', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme });
    view.render(200);
    for (const [keyText, rest] of [['↑/↓', ' move'], ['ctrl+o', ' order'], ['esc', ' close']]) {
      assert.ok(theme.calls.some((call) => call.role === 'accent' && call.text === keyText), keyText);
      assert.ok(theme.calls.some((call) => call.role === 'muted' && call.text === rest), rest);
    }
  });

  test('the preview focus has its own legend and never names a key that is inert there (S2, S3)', async () => {
    const { view } = await open({ loadPreview: async () => preview(['alpha', 'beta']) });
    view.handleInput('right');
    let footer = footerOf(rowsOf(view, 200));
    for (const token of ['↑/↓ line', 'tab select', 'esc back']) {
      assert.ok(footer.includes(token), `the preview footer names ${token}: ${footer}`);
    }
    for (const absent of ['enter', 'ctrl+o', 'ctrl+u', 'ctrl+e', 'ctrl+j/k', 'esc close', 'space', 'insert']) {
      assert.ok(!footer.includes(absent), `the preview footer never names ${absent}: ${footer}`);
    }

    // The comment being typed is the one state where `enter` saves.
    view.handleInput('tab');
    view.handleInput('tab');
    footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('enter save'), footer);
    assert.ok(footer.includes('esc cancel'), footer);
    assert.ok(!footer.includes('tab select'), 'tab is inert while the comment is being typed');
    assert.ok(!footer.includes('↑/↓'), 'so are the arrows');
  });

  test('a narrow footer compacts onto the one row instead of wrapping', async () => {
    const { view } = await open();
    // At 80 columns the substrate keeps every key and drops its word, so one
    // option per key still fits on one row. The flat order names no fold key (S32).
    const compact = rowsOf(view, 80);
    const footer = footerOf(compact);
    for (const keyName of ['↑/↓', 'tab', 'ctrl+o', 'ctrl+u', 'ctrl+e', 'esc']) {
      assert.ok(footer.includes(keyName), `the footer keeps ${keyName}: ${footer}`);
    }
    // S7: nothing is marked, so there is nothing to send and no insert key to name.
    assert.ok(!footer.includes('enter'), `nothing to send, so no insert key: ${footer}`);
    assert.ok(!footer.includes(' move'), `the words give way first: ${footer}`);
    assert.equal(compact.length, CARD_HEIGHT, 'the footer never adds a row');
    for (const row of compact) assert.equal(helpers.visibleWidth(row), 80);

    // In a tree the two fold keys join the compact legend (S32, S40): at the default
    // width both are named, and at 80 the longer legend still fits one row.
    view.handleInput('ctrl+o');
    const roomy = footerOf(rowsOf(view));
    for (const keyName of ['space', 'shift+space']) {
      assert.ok(roomy.includes(keyName), `the tree footer names ${keyName}: ${roomy}`);
    }
    const treeRows = rowsOf(view, 80);
    assert.ok(footerOf(treeRows).includes('space'), `the tree keeps its fold key: ${footerOf(treeRows)}`);
    assert.equal(treeRows.length, CARD_HEIGHT, 'the longer legend never adds a row');
    for (const row of treeRows) assert.equal(helpers.visibleWidth(row), 80);

    // Narrower still: only the highest-priority keys survive, on the same row.
    const tiny = rowsOf(view, 40);
    const dropped = footerOf(tiny);
    assert.ok(dropped.includes('esc'), `esc never gives way: ${dropped}`);
    assert.ok(!dropped.includes('ctrl+j/k') && !dropped.includes('ctrl+u'), `the least important keys give way: ${dropped}`);
    assert.equal(tiny.length, CARD_HEIGHT);
    for (const row of tiny) assert.equal(helpers.visibleWidth(row), 40);
  });

  test('the active order is named once, on the info row, and never again in the footer', async () => {
    const { view } = await open();
    for (const order of ['files', 'tree', 'ext', 'files']) {
      const rows = rowsOf(view);
      assert.match(infoCell(rows), new RegExp(` ${order}$`), `S33/S23: the info row names the ${order} order`);
      const footer = footerOf(rows);
      assert.match(footer, /esc( close)?$/, `the footer is the legend alone and ends at its last key: ${footer}`);
      assert.doesNotMatch(footer, / {2,}(files|tree|ext)$/, `the footer does not repeat the ${order} order at its right edge: ${footer}`);
      view.handleInput('ctrl+o');
    }
  });
});

describe('the list rows (S6, S15)', () => {
  test('changed files paint their letter and age at the right; a clean row paints neither', async () => {
    const { view } = await open();
    const rows = rowsOf(view);
    assert.match(listCell(rows, 'brand-new.ts'), /^▸\s+brand-new\.ts +U 5s$/);
    assert.match(listCell(rows, 'cursor.ts'), /^\s+src\/cursor\.ts +M 2h$/);
    assert.match(listCell(rows, 'README.md'), /^\s+README\.md *$/, 'a clean row has no badge and no age');
    assert.ok(!bodyText(rows).includes('new '), 'the word badge is never painted');
  });

  test('a file the branch added paints A, and the three letters are the whole vocabulary', async () => {
    const entries = [
      { path: 'arrived.ts', state: 'added' },
      { path: 'edited.ts', state: 'modified' },
      { path: 'brand-new.ts', state: 'new' },
      { path: 'plain.ts', state: 'clean' },
    ];
    const { view } = await open({ entries, now: NOW });
    const rows = rowsOf(view);
    assert.match(listCell(rows, 'arrived.ts'), /A$/, 'a committed addition reads A, never M');
    assert.match(listCell(rows, 'edited.ts'), /M$/);
    assert.match(listCell(rows, 'brand-new.ts'), /U$/);
    assert.match(listCell(rows, 'plain.ts'), /^\s+plain\.ts *$/, 'a clean row still paints no badge');
  });

  test('a changed row without an age keeps its letter and falls back to its mtime once', async () => {
    const entries = [
      { path: 'brand-new.ts', state: 'new' },
      { path: 'edited.ts', state: 'modified', mtimeMs: NOW - 3 * HOUR },
      { path: 'plain.ts', state: 'clean' },
    ];
    const { view } = await open({ entries, now: NOW });
    assert.match(listCell(rowsOf(view), 'brand-new.ts'), /U$/);
    assert.match(listCell(rowsOf(view), 'edited.ts'), /M 3h$/, 'the mtime and the injected clock decide the age');
    // The clock is read once when the panel opens, so no repaint can move the age.
    view.handleInput('tab');
    view.handleInput('tab');
    assert.match(listCell(rowsOf(view), 'edited.ts'), /M 3h$/, 'ages are computed once and never refreshed live');
  });

  test('S2: a row reads directory/file, the directory and its slash in dim and the name in text', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme });
    const rows = rowsOf(view);
    view.render(WIDTH);
    assert.match(listCell(rows, 'cursor.ts'), /^\s+src\/cursor\.ts +M 2h$/, 'the label leads with the directory and its slash');
    assert.ok(bodyText(rows).includes('src/lib/util.ts'), 'a nested path reads as one label');
    assert.ok(theme.calls.some((call) => call.role === 'dim' && call.text === 'src/'), 'the directory and its slash are dim');
    assert.ok(theme.calls.some((call) => call.role === 'dim' && call.text === 'src/lib/'), 'the whole directory is dim');
    assert.ok(theme.calls.some((call) => call.role === 'text' && call.text === 'util.ts'), 'the name is the plain text role');
    assert.ok(!theme.calls.some((call) => call.role === 'dim' && call.text.includes('README')), 'a root file has no directory');
    assert.equal(listCell(rows, 'README.md').trim(), 'README.md', 'a root file paints its name alone');
  });

  test('S2: the ext order paints the same directory/file label', async () => {
    const { view } = await open();
    view.handleInput('ctrl+o');
    view.handleInput('ctrl+o'); // ext, the .ts group holding the highlighted file is open
    const rows = rowsOf(view);
    assert.match(listCell(rows, 'cursor.ts'), /^\s+src\/cursor\.ts +M 2h$/);
    assert.match(listCell(rows, 'util.ts'), /^\s+src\/lib\/util\.ts *$/);
  });

  test('S3: the characters the matcher hit wear the accent key role in the label', async () => {
    const theme = recordingTheme();
    const entries = [
      { path: 'src/lib/util.ts', state: 'clean' },
      { path: 'src/util-extra.ts', state: 'clean' },
    ];
    const { view } = await open({ theme, entries });
    for (const character of 'util') view.handleInput(character);
    view.handleInput('down'); // the focused row keeps its band; the other row shows the roles
    theme.calls.length = 0;
    const rows = rowsOf(view);
    assert.equal(listCell(rows, 'util.ts').trim(), 'src/lib/util.ts', 'the plain label is the whole path');
    assert.ok(theme.calls.some((call) => call.role === 'accent' && call.text === 'util'),
      'the matched characters are painted in the accent role');
    assert.ok(theme.calls.some((call) => call.role === 'dim' && call.text === 'src/lib/'), 'the directory stays dim');
    assert.ok(theme.calls.some((call) => call.role === 'text' && call.text === '.ts'), 'the rest of the name keeps its role');
  });

  test('S3: the focused row paints the same roles inside its focus band', async () => {
    const theme = recordingTheme();
    const entries = [
      { path: 'src/lib/util.ts', state: 'clean' },
      { path: 'src/other.ts', state: 'clean' },
    ];
    const { view } = await open({ theme, entries });
    for (const character of 'util') view.handleInput(character);
    theme.calls.length = 0;
    const rows = rowsOf(view);
    assert.equal(bodyText(rows).includes('src/lib/util.ts'), true, 'the query narrows the list to one row');
    assert.ok(
      theme.calls.some((call) => call.role === 'bg:selectedBg' && call.text.includes('util')),
      'the one row left is the cursor row, and it keeps its focus band',
    );
    assert.ok(theme.calls.some((call) => call.role === 'accent' && call.text === 'util'),
      'the matched characters wear the accent role inside the band');
    assert.ok(theme.calls.some((call) => call.role === 'dim' && call.text === 'src/lib/'),
      'the directory wears the dim role inside the band');
    assert.ok(theme.calls.some((call) => call.role === 'text' && call.text === '.ts'),
      'the rest of the name keeps the text role inside the band');
  });

  test('S3: the accent lands on the character the label paints, past a growing lowercase', async () => {
    const theme = recordingTheme();
    // `İ`.toLowerCase() is two code points, so a folded copy reads one cell wider.
    const entries = [
      { path: 'src/İx.ts', state: 'clean' },
      { path: 'src/ax.ts', state: 'clean' },
    ];
    const { view } = await open({ theme, entries });
    view.handleInput('x');
    const rows = rowsOf(view);
    const line = view.render(WIDTH)[rowOf(rows, 'İx.ts')];
    assert.equal(sgrAt(line, 'x'), `\x1b[${ROLE_SGR.accent}m`, 'the x is the character in the accent role');
    assert.equal(strip(line).includes('src/İx.ts'), true, 'and the label still reads its whole path');
  });

  test('S3: an astral character keeps the offset the label is sliced at', async () => {
    const theme = recordingTheme();
    // The emoji is two code units wide, so the x after it sits at 6 — the cell the
    // label is sliced at, not the fourth code point.
    const entries = [
      { path: 'src/😀/x.ts', state: 'clean' },
      { path: 'src/😀x.ts', state: 'clean' },
    ];
    const { view } = await open({ theme, entries });
    view.handleInput('x');
    const rows = rowsOf(view);
    const line = view.render(WIDTH)[rowOf(rows, 'src/😀x.ts')];
    assert.equal(strip(line).includes('src/😀x.ts'), true, 'the label paints its whole path');
    assert.equal(sgrAt(line, 'x'), `\x1b[${ROLE_SGR.accent}m`,
      'the x the matcher named is the character painted in the accent role');
  });

  test('the tree order paints no trailing directory, because the tree already places it', async () => {
    const { view } = await open();
    // S30: focus a file inside the tree first, so the change opens its folders.
    for (let step = 0; step < 3; step += 1) view.handleInput('down'); // src/lib/util.ts
    view.handleInput('ctrl+o');
    const rows = rowsOf(view);
    assert.ok(!listCell(rows, 'util.ts').includes('src/lib'), listCell(rows, 'util.ts'));
    const painted = rows
      .slice(BODY_TOP, rows.length - 2)
      .map((row) => (row.split(' │ ')[0] || '').replace(/^│ /, '').trim());
    // S29: a group row also carries its chevron, so the cell ends with the name.
    assert.ok(painted.some((cell) => cell.endsWith('src')), 'the folder group paints its own row');
    assert.ok(painted.some((cell) => cell.endsWith('lib')), 'the nested folder paints its own row');
    assert.ok(
      painted.findIndex((cell) => cell.endsWith('src')) < painted.findIndex((cell) => cell.endsWith('util.ts')),
      'the tree places the file under its folder',
    );
  });

  test('a narrow pane costs the name before the badge', async () => {
    const entries = [
      { path: 'a-very-long-file-name-that-will-not-fit.ts', state: 'new', mtimeMs: NOW - 5 * MINUTE, age: '5m' },
      { path: 'b.ts', state: 'clean' },
    ];
    const { view } = await open({ entries });
    const rows = rowsOf(view, 40);
    const changed = listCell(rows, 'U 5m');
    assert.ok(changed.includes('U 5m'), changed);
    assert.ok(changed.includes('\u2026'), `the name is elided: ${changed}`);
    assert.ok(!changed.includes('a-very-long-file-name-that-will-not-fit.ts'));
    for (const row of rows) assert.equal(helpers.visibleWidth(row), 40);
  });

  test('a long list keeps the selection visible with more indicators', async () => {
    const entries = Array.from({ length: 30 }, (_, index) => ({
      path: `file-${String(index).padStart(2, '0')}.ts`,
      state: 'clean',
    }));
    const { view } = await open({ entries });
    for (let step = 0; step < 20; step += 1) view.handleInput('down');
    const rows = rowsOf(view);
    assert.match(selectedRow(rows), /file-20\.ts/);
    assert.match(bodyText(rows), /↑ \d+ more/);
    assert.match(bodyText(rows), /↓ \d+ more/);
    for (const row of rows) assert.equal(helpers.visibleWidth(row), WIDTH);
  });
});

describe('search is always active (S2, S3)', () => {
  test('typing filters immediately, paints the query and resets the highlight to the first file', async () => {
    const entries = [
      { path: 'alpha.ts', state: 'clean' },
      { path: 'alpine.ts', state: 'clean' },
      { path: 'src/beta.ts', state: 'clean' },
    ];
    const { view, calls } = await open({ entries });
    view.handleInput('down');
    assert.match(selectedRow(rowsOf(view)), /alpine\.ts/);
    for (const character of 'al') view.handleInput(character);
    const rows = rowsOf(view);
    assert.ok(rows[SEARCH_ROW].startsWith('│ › al'), rows[SEARCH_ROW]);
    assert.ok(!rows[SEARCH_ROW].includes('Search'), 'the placeholder gives way to the query');
    assert.ok(bodyText(rows).includes('alpha.ts'));
    assert.ok(bodyText(rows).includes('alpine.ts'));
    assert.ok(!bodyText(rows).includes('beta.ts'), 'a non-matching file disappears immediately');
    assert.match(selectedRow(rows), /alpha\.ts/, 'the highlight returns to the first match');
    assert.deepEqual(calls.insert, []);
    assert.deepEqual(calls.open, []);
    assert.equal(calls.close, 0, 'typing never closes the panel');
  });

  test('a query matching nothing paints an explicit empty-state line', async () => {
    const { view } = await open();
    for (const character of 'zzz') view.handleInput(character);
    const rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('No files match "zzz"'), bodyText(rows));
    assert.equal(rows.length, CARD_HEIGHT, 'the card keeps its chrome');
  });

  test('backspace edits one character, ctrl+u clears, and a paste is never a keystroke', async () => {
    const { view } = await open();
    for (const character of 'brand') view.handleInput(character);
    assert.ok(bodyText(rowsOf(view)).includes('brand-new.ts'));
    view.handleInput('x');
    assert.ok(bodyText(rowsOf(view)).includes('No files match "brandx"'));
    view.handleInput('backspace');
    assert.ok(bodyText(rowsOf(view)).includes('brand-new.ts'), 'backspace edits the query');
    view.handleInput('ctrl+u');
    assert.ok(bodyText(rowsOf(view)).includes('README.md'), 'ctrl+u clears the query');
    view.handleInput('brand');
    assert.ok(bodyText(rowsOf(view)).includes('README.md'), 'a multi-character paste never lands in the query');
  });
});

describe('the listing load (S13)', () => {
  test('the first frame paints the pending state and never blocks, then the listing appears', async () => {
    const mounted = mount();
    mounted.view.render(WIDTH);
    assert.ok(bodyText(rowsOf(mounted.view)).includes('Loading files'), 'the first frame is honest about the read');
    assert.equal(mounted.renderCount(), 0, 'the load blocks nothing and paints nothing by itself');
    await tick();
    mounted.view.render(WIDTH);
    assert.ok(bodyText(rowsOf(mounted.view)).includes('brand-new.ts'));
    assert.equal(mounted.renderCount(), 1, 'the landed listing asks for one repaint');
  });

  test('a failed listing paints its own message in the error role and no loading row', async () => {
    const theme = recordingTheme();
    const { view } = await open({
      theme,
      loadEntries: async () => ({ ok: false, message: 'Not a Git repository: /nowhere.' }),
    });
    const body = bodyText(rowsOf(view));
    assert.ok(body.includes('Not a Git repository: /nowhere.'), body);
    assert.ok(!body.includes('Loading files'));
    assert.ok(theme.calls.some((call) => call.role === 'error' && call.text.includes('Not a Git repository')));
  });

  test('an empty repository says so, and a rejecting reader keeps its own sentence', async () => {
    const empty = await open({ entries: [] });
    assert.ok(bodyText(rowsOf(empty.view)).includes('No files in this repository.'));

    const rejected = await open({ loadEntries: async () => { throw new Error('no listing'); } });
    assert.ok(bodyText(rowsOf(rejected.view)).includes('Cannot list repository files: no listing.'));
  });

  test('the selection and the hover survive a preview landing and an ordinary repaint', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const theme = recordingTheme();
    const mounted = mount({ theme, loadPreview: () => gate });
    mounted.view.render(WIDTH);
    await tick();
    mounted.view.render(WIDTH);
    mounted.view.handleInput('down');
    mounted.view.handleInput('down');
    let rows = rowsOf(mounted.view);
    assert.match(selectedRow(rows), /README\.md/);
    mounted.view.handleMouse(mouse({ type: 'move', button: 'none', y: rowOf(rows, 'cursor.ts') }));
    rows = rowsOf(mounted.view);
    assert.ok(mounted.view.render(WIDTH)[rowOf(rows, 'cursor.ts')].includes('\x1b[96m'), 'the hovered row is painted');

    release(preview(['landed']));
    await tick();
    rows = rowsOf(mounted.view);
    assert.match(selectedRow(rows), /README\.md/, 'the selection survives the repaint');
    assert.ok(mounted.view.render(WIDTH)[rowOf(rows, 'cursor.ts')].includes('\x1b[96m'), 'so does the hover');
    assert.ok(bodyText(rows).includes('landed'), 'the preview landed');
  });
});

describe('keys (S4)', () => {
  test('the arrows move the selection and clamp at both ends', async () => {
    const { view, calls } = await open();
    assert.match(selectedRow(rowsOf(view)), /brand-new\.ts/);
    view.handleInput('down');
    assert.match(selectedRow(rowsOf(view)), /cursor\.ts/);
    view.handleInput('up');
    assert.match(selectedRow(rowsOf(view)), /brand-new\.ts/);
    view.handleInput('up');
    assert.match(selectedRow(rowsOf(view)), /brand-new\.ts/, 'the selection clamps at the top');
    for (let step = 0; step < 6; step += 1) view.handleInput('down');
    assert.match(selectedRow(rowsOf(view)), /util\.ts/, 'the selection clamps at the bottom');
    assert.deepEqual(calls.insert, []);
    assert.equal(calls.close, 0);
  });

  test('ctrl+j/k and the ctrl+shift forms scroll the preview and never move the selection', async () => {
    const long = Array.from({ length: 60 }, (_, index) => `line ${index}`);
    const { view, calls } = await open({ loadPreview: async () => preview(long) });
    assert.match(previewPane(rowsOf(view), 0), /^│   1 line 0/, 'the box starts at line 1');
    view.handleInput('ctrl+j');
    assert.match(previewPane(rowsOf(view), 0), /^│   2 line 1/, 'ctrl+j scrolls one row');
    assert.match(selectedRow(rowsOf(view)), /brand-new\.ts/, 'a scroll never moves the selection');
    view.handleInput('ctrl+k');
    assert.match(previewPane(rowsOf(view), 0), /^│   1 line 0/);
    view.handleInput('ctrl+shift+j');
    assert.match(previewPane(rowsOf(view), 0), /^│   2 line 1/, 'the ctrl+shift form scrolls too');
    view.handleInput('ctrl+shift+k');
    assert.match(previewPane(rowsOf(view), 0), /^│   1 line 0/);
    for (let step = 0; step < 200; step += 1) view.handleInput('ctrl+j');
    const clamped = rowsOf(view);
    assert.match(previewPane(clamped, 0), /^│  51 line 50/, 'scrolling stops at the last full page');
    assert.ok(bodyText(clamped).includes('line 59'), 'the last line is painted on that page');
    const renders = calls.render;
    view.handleInput('ctrl+j');
    assert.equal(calls.render, renders, 'a clamped scroll repaints nothing');
    assert.deepEqual(calls.insert, []);
  });

  test('home/end reach the first and last ROW, group rows included (S38)', async () => {
    const { view } = await open();
    // S30: a file inside the tree stays highlighted across the order change, which
    // is what leaves its folders open under the fully-folded default.
    for (let step = 0; step < 3; step += 1) view.handleInput('down'); // src/lib/util.ts
    view.handleInput('ctrl+o');
    assert.match(selectedRow(rowsOf(view)), /util\.ts/);
    view.handleInput('home');
    assert.equal(selectedName(rowsOf(view)), 'src', 'S38: the first row of the tree is its first folder');
    view.handleInput('end');
    assert.equal(selectedName(rowsOf(view)), 'brand-new.ts', 'the last row');
  });

  test('ctrl+home and ctrl+end reach the preview edges', async () => {
    const long = Array.from({ length: 60 }, (_, index) => `line ${index}`);
    const { view } = await open({ loadPreview: async () => preview(long) });
    for (let step = 0; step < 5; step += 1) view.handleInput('ctrl+j');
    assert.match(previewPane(rowsOf(view), 0), /^│   6 line 5/);
    view.handleInput('ctrl+home');
    assert.match(previewPane(rowsOf(view), 0), /^│   1 line 0/);
    view.handleInput('ctrl+end');
    assert.match(previewPane(rowsOf(view), 0), /^│  51 line 50/, 'ctrl+end lands on the last page');
  });

  test('tab marks the highlighted file in place, in one constant column, and toggles off', async () => {
    const { view } = await open();
    let rows = rowsOf(view);
    assert.equal(listCell(rows, 'brand-new.ts').indexOf('brand-new.ts'), 3, 'the marker column is three cells');
    assert.ok(!bodyText(rows).includes('\u258f'), 'nothing is marked before Tab');
    view.handleInput('tab');
    rows = rowsOf(view);
    assert.match(listCell(rows, 'brand-new.ts'), /^▸▏ brand-new\.ts/, 'the bar lands in its own column');
    assert.match(selectedRow(rows), /▸/, 'the highlight stays');
    assert.equal(listCell(rows, 'README.md').indexOf('README.md'), 3, 'an unmarked row keeps the column');
    assert.ok(!listCell(rows, 'README.md').includes('\u258f'));
    view.handleInput('tab');
    assert.ok(!bodyText(rowsOf(view)).includes('\u258f'), 'Tab twice clears the mark');
  });

  test('enter inserts every selected file, in list order, then closes', async () => {
    const entries = ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map((path) => ({ path, state: 'clean' }));
    const { view, calls } = await open({ entries });
    for (let step = 0; step < 3; step += 1) view.handleInput('down');
    view.handleInput('tab');
    view.handleInput('up');
    view.handleInput('up');
    view.handleInput('tab');
    assert.deepEqual(calls.insert, [], 'Tab never inserts');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{ paths: ['b.ts', 'd.ts'], notes: [] }], 'list order, not marking order');
    assert.equal(calls.close, 1);
    view.handleInput('enter');
    view.handleInput('escape');
    assert.deepEqual(calls.insert, [{ paths: ['b.ts', 'd.ts'], notes: [] }], 'a settled panel cannot fire again');
    assert.equal(calls.close, 1);
  });

  test('enter sends the marks alone: the focused file is never added and never duplicated', async () => {
    const entries = ['a.ts', 'b.ts', 'c.ts'].map((path) => ({ path, state: 'clean' }));
    const once = await open({ entries });
    once.view.handleInput('tab');
    once.view.handleInput('enter');
    assert.deepEqual(once.calls.insert, [{ paths: ['a.ts'], notes: [] }], 'the marked file is sent once');

    const twice = await open({ entries });
    twice.view.handleInput('down');
    twice.view.handleInput('tab');
    twice.view.handleInput('down'); // c.ts holds the focus and is never marked
    twice.view.handleInput('enter');
    assert.deepEqual(
      twice.calls.insert,
      [{ paths: ['b.ts'], notes: [] }],
      'S7: the file that merely holds the focus is not part of the send',
    );
  });

  test('a selection a query hides is inserted after the visible ones', async () => {
    const entries = ['alpha.ts', 'beta.ts', 'gamma.ts'].map((path) => ({ path, state: 'clean' }));
    const { view, calls } = await open({ entries });
    view.handleInput('down');
    view.handleInput('tab');
    for (const character of 'al') view.handleInput(character);
    view.handleInput('tab');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{ paths: ['alpha.ts', 'beta.ts'], notes: [] }], 'the hidden mark keeps its own order');
    assert.equal(calls.close, 1);
  });

  test('a click parks the cursor on a group row and folds it, and space folds the group holding the file', async () => {
    const { view, calls } = await open();
    view.handleInput('ctrl+o'); // tree, opened with every group collapsed (S29)
    let rows = rowsOf(view);
    assert.ok(!bodyText(rows).includes('util.ts'), 'every group starts collapsed');
    assert.match(selectedRow(rows), /brand-new\.ts/);
    // S38 replaces S24's "a click folds it without focusing it": the click parks
    // the cursor on the group row AND folds it, so `space` has the row (S43 leaves
    // `enter` to insert, and only the Tab marks on a group row).
    assert.deepEqual(view.handleMouse(mouse({ y: BODY_TOP })), { handled: true, render: true });
    rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('cursor.ts'), 'the click opened the folder');
    assert.ok(!bodyText(rows).includes('util.ts'), 'its own subfolder stays exactly as it was');
    assert.ok(bodyText(rows).includes('src'), 'the group row stays');
    assert.equal(selectedName(rows), 'src', 'the click parks the cursor on the group row');
    assert.deepEqual(calls.insert, [], 'a group row never inserts');
    assert.equal(calls.close, 0);
    // A second click closes it again.
    assert.deepEqual(view.handleMouse(mouse({ y: BODY_TOP })), { handled: true, render: true });
    assert.ok(!bodyText(rowsOf(view)).includes('cursor.ts'), 'the click collapsed the group');
    // space on a file folds the folder that HOLDS it, never a row of its own.
    view.handleMouse(mouse({ y: BODY_TOP })); // src
    view.handleMouse(mouse({ y: BODY_TOP + 1 })); // src/lib
    rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('util.ts'), 'both folders are open');
    view.handleMouse(mouse({ y: BODY_TOP + 2 })); // src/lib/util.ts
    assert.equal(selectedName(rowsOf(view)), 'util.ts', 'the click selected the file');
    view.handleInput('space');
    rows = rowsOf(view);
    assert.ok(!bodyText(rows).includes('util.ts'), 'space folded the folder holding it');
    assert.ok(bodyText(rows).includes('lib'), 'the folder row stays');
    assert.equal(selectedName(rows), 'lib', 'S38: the cursor parks on the group row that held the file');

    // S30 replaces S10's per-order memory: choosing the tree again re-seeds its
    // folds to the focused file's path, so the folder just folded is open again.
    view.handleInput('space'); // reopen the folder from its own row
    view.handleInput('down'); // and step back onto the file it holds
    assert.equal(selectedName(rowsOf(view)), 'util.ts');
    view.handleInput('ctrl+o'); // ext
    assert.ok(bodyText(rowsOf(view)).includes('.md'), 'the ext order paints its own groups');
    view.handleInput('ctrl+o'); // files
    view.handleInput('ctrl+o'); // tree again
    rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('cursor.ts'), 'the focused file path is open again (S30)');
    assert.ok(bodyText(rows).includes('util.ts'), 'and so is the nested folder that holds it');
    assert.deepEqual(groupCells(rows), [' ▾ src', ' ▾   lib'], 'no fold the reader left behind is remembered');
  });

  test('a non-empty query forces every group open and makes the fold keys inert', async () => {
    const { view } = await open();
    view.handleInput('ctrl+o');
    // S29: the tree is fully collapsed, and the query below is what opens it.
    assert.ok(!bodyText(rowsOf(view)).includes('util.ts'));
    for (const character of 'util') view.handleInput(character);
    assert.ok(bodyText(rowsOf(view)).includes('util.ts'), 'a match is never hidden behind a fold');
    view.handleInput('space');
    assert.ok(bodyText(rowsOf(view)).includes('util.ts'), 'the fold key does nothing while a query is active');
    view.handleInput('shift+space');
    assert.ok(bodyText(rowsOf(view)).includes('util.ts'), 'neither does the fold-all key');
    view.handleInput('ctrl+u');
    assert.ok(!bodyText(rowsOf(view)).includes('util.ts'), 'the fold the query overrode is back once it clears');
  });

  test('ctrl+o keeps the same file highlighted and repaints the order', async () => {
    const { view } = await open();
    view.handleInput('down');
    view.handleInput('ctrl+o');
    assert.match(selectedRow(rowsOf(view)), /cursor\.ts/);
    assert.match(infoCell(rowsOf(view)), / tree$/, 'the repainted order is named on the info row');
  });

  test('ctrl+e opens the highlighted file and closes, with no repaint before the terminal stops', async () => {
    const { view, calls } = await open();
    view.handleInput('down');
    const renders = calls.render;
    view.handleInput('ctrl+e');
    assert.deepEqual(calls.open, ['src/cursor.ts']);
    assert.equal(calls.close, 1);
    assert.equal(calls.render, renders, 'the handoff never repaints first');
    view.handleInput('ctrl+e');
    assert.deepEqual(calls.open, ['src/cursor.ts'], 'the panel is settled');
    assert.deepEqual(calls.insert, []);
  });

  test('escape and ctrl+c close once, and later keys are ignored', async () => {
    const escaped = await open();
    escaped.view.handleInput('escape');
    assert.equal(escaped.calls.close, 1);
    escaped.view.handleInput('escape');
    assert.equal(escaped.calls.close, 1);

    const ctrlC = await open();
    ctrlC.view.handleInput('ctrl+c');
    assert.equal(ctrlC.calls.close, 1);
    ctrlC.view.handleInput('tab');
    ctrlC.view.handleInput('enter');
    assert.deepEqual(ctrlC.calls.insert, []);
  });

  test('a key release is ignored', async () => {
    const { view, calls } = await open();
    view.handleInput('release');
    view.handleInput('release');
    assert.equal(calls.close, 0);
    view.handleInput('escape');
    assert.equal(calls.close, 1);
  });

  test('a throwing insert or editor callback still closes the panel exactly once', async () => {
    const insert = await open({ onInsert() { throw new Error('paste failed'); } });
    insert.view.handleInput('tab'); // S7: only a mark reaches the sender
    assert.throws(() => insert.view.handleInput('enter'), /paste failed/);
    assert.equal(insert.calls.close, 1);
    insert.view.handleInput('enter');
    assert.equal(insert.calls.close, 1);

    const editor = await open({ onOpen() { throw new Error('editor failed'); } });
    assert.throws(() => editor.view.handleInput('ctrl+e'), /editor failed/);
    assert.equal(editor.calls.close, 1);
    editor.view.handleInput('ctrl+e');
    assert.equal(editor.calls.close, 1);
  });

  test('a hostile key matcher still routes the spelled sequences', async () => {
    const { view, calls } = await open({
      helpers: { ...helpers, matchesKey() { throw new Error('no matcher'); } },
    });
    view.handleInput('\x1b[B');
    assert.match(selectedRow(rowsOf(view)), /cursor\.ts/);
    view.handleInput('\t'); // S7: a mark, so `enter` has something to send
    view.handleInput('\r');
    assert.deepEqual(calls.insert, [{ paths: ['src/cursor.ts'], notes: [] }]);
    assert.equal(calls.close, 1);
  });
});

describe('mouse (S5)', () => {
  test('a click selects the row under it, including the list pane\u2019s last column', async () => {
    const entries = ['a.ts', 'b.ts', 'c.ts'].map((path) => ({ path, state: 'clean' }));
    const { view, calls } = await open({ entries });
    let rows = rowsOf(view);
    const target = rowOf(rows, 'b.ts');
    assert.deepEqual(view.handleMouse(mouse({ y: target })), { handled: true, render: true });
    rows = rowsOf(view);
    assert.match(selectedRow(rows), /b\.ts/);
    assert.equal(rowOf(rows, '▸'), target, 'the selection lands on the row that was under the pointer');

    const lastColumn = 2 + listWidth(rows) - 1;
    assert.deepEqual(view.handleMouse(mouse({ x: lastColumn, y: rowOf(rows, 'c.ts') })), { handled: true, render: true });
    assert.match(selectedRow(rowsOf(view)), /c\.ts/);
    assert.deepEqual(calls.insert, []);
    assert.equal(calls.close, 0);
  });

  test('a press claims the gesture and a preview click is absorbed', async () => {
    const { view, calls } = await open();
    let rows = rowsOf(view);
    assert.deepEqual(view.handleMouse(mouse({ type: 'press', y: rowOf(rows, 'README.md') })), { handled: true, render: false });
    assert.match(selectedRow(rowsOf(view)), /brand-new\.ts/, 'a press selects nothing');
    rows = rowsOf(view);
    assert.deepEqual(view.handleMouse(mouse({ x: previewStart(rows) + 1, y: BODY_TOP })), { handled: true, render: false });
    assert.match(selectedRow(rowsOf(view)), /brand-new\.ts/);
    assert.deepEqual(calls.insert, []);
    assert.equal(calls.close, 0);
  });

  test('the wheel over the list moves the selection and never scrolls the preview', async () => {
    const long = Array.from({ length: 60 }, (_, index) => `line ${index}`);
    const entries = [{ path: 'a.ts', state: 'clean' }, { path: 'b.ts', state: 'clean' }];
    const { view } = await open({ entries, loadPreview: async (path) => preview(long.map((line) => `${path} ${line}`)) });
    for (let step = 0; step < 5; step += 1) view.handleInput('ctrl+j');
    assert.ok(bodyText(rowsOf(view)).includes('a.ts line 5'), 'the preview is scrolled before the wheel');

    assert.deepEqual(
      view.handleMouse(mouse({ type: 'wheel', button: 'none', wheelDelta: 1, y: BODY_TOP })),
      { handled: true, render: true },
    );
    let rows = rowsOf(view);
    assert.match(selectedRow(rows), /b\.ts/, 'the list wheel moves the selection');
    await tick();
    rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('b.ts line 0'), 'the preview follows the file, at its own top');
  });

  test('the preview wheel scrolls the preview, never the selection, and clamps', async () => {
    const long = Array.from({ length: 60 }, (_, index) => `line ${index}`);
    const { view } = await open({ entries: [{ path: 'a.ts', state: 'clean' }], loadPreview: async () => preview(long) });
    for (let step = 0; step < 5; step += 1) view.handleInput('ctrl+j');
    let rows = rowsOf(view);
    assert.match(previewPane(rows, 0), /^│   6 line 5/);

    assert.deepEqual(
      view.handleMouse(mouse({ type: 'wheel', button: 'none', wheelDelta: 1, y: BODY_TOP })),
      { handled: true, render: false },
      'a one-file list has nowhere to move',
    );
    rows = rowsOf(view);
    assert.match(previewPane(rows, 0), /^│   6 line 5/, 'the list wheel never scrolls the preview');

    const previewX = previewStart(rows) + 2;
    assert.deepEqual(
      view.handleMouse(mouse({ type: 'wheel', button: 'none', wheelDelta: 1, x: previewX, y: BODY_TOP })),
      { handled: true, render: true },
    );
    rows = rowsOf(view);
    assert.match(previewPane(rows, 0), /^│   7 line 6/, 'the preview wheel scrolls the preview');
    assert.match(selectedRow(rows), /a\.ts/, 'and never moves the selection');

    for (let step = 0; step < 200; step += 1) {
      view.handleMouse(mouse({ type: 'wheel', button: 'none', wheelDelta: 1, x: previewX, y: BODY_TOP }));
    }
    rows = rowsOf(view);
    assert.match(previewPane(rows, 0), /^│  51 line 50/);
    assert.deepEqual(
      view.handleMouse(mouse({ type: 'wheel', button: 'none', wheelDelta: 1, x: previewX, y: BODY_TOP })),
      { handled: true, render: false },
      'a clamped preview wheel repaints nothing',
    );
    assert.equal(
      view.handleMouse(mouse({ type: 'wheel', button: 'none', wheelDelta: 1, x: 1, y: BODY_TOP })),
      undefined,
      'the wheel outside both panes is not handled',
    );
  });

  test('hover paints the row in the key role and clears when the pointer leaves', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme });
    let rows = rowsOf(view);
    assert.deepEqual(view.handleMouse(mouse({ type: 'move', button: 'none', y: rowOf(rows, 'README.md') })), { handled: true, render: true });
    rows = rowsOf(view);
    assert.ok(theme.calls.some((call) => call.role === 'accent' && call.text === 'README.md'), 'the hovered name takes the key role');
    assert.deepEqual(view.handleMouse(mouse({ type: 'move', button: 'none', y: BODY_TOP - 1 })), { handled: true, render: true });
    const callsBefore = theme.calls.length;
    view.render(WIDTH);
    assert.ok(!theme.calls.slice(callsBefore).some((call) => call.role === 'accent' && call.text === 'README.md'));
  });

  test('events from another geometry, or from outside the card, are not handled', async () => {
    const { view } = await open();
    view.render(WIDTH);
    assert.equal(view.handleMouse(mouse({ x: 1, y: BODY_TOP })), undefined);
    assert.equal(view.handleMouse(mouse({ y: 0 })), undefined);
    assert.equal(view.handleMouse(mouse({ y: 200 })), undefined);
    assert.equal(view.handleMouse(mouse({ width: 60 })), undefined);
    assert.equal(view.handleMouse(null), undefined);
    assert.equal(view.handleMouse({ type: 'click', button: 'right', x: 3, y: BODY_TOP, width: WIDTH, height: CARD_HEIGHT }), undefined);

    view.handleMouse(mouse({ type: 'move', button: 'none', y: BODY_TOP }));
    view.invalidate();
    assert.equal(view.handleMouse(mouse({ y: BODY_TOP })), undefined, 'invalidate drops the hit geometry');
    view.render(WIDTH);
    view.handleInput('escape');
    assert.equal(view.handleMouse(mouse({ y: BODY_TOP })), undefined, 'a settled panel takes no mouse');
  });

  test('dispose stops the input and the mouse routes', async () => {
    const { view, calls } = await open();
    view.render(WIDTH);
    view.dispose();
    view.handleInput('down');
    view.handleInput('escape');
    assert.equal(calls.close, 0);
    assert.equal(view.handleMouse(mouse({})), undefined);
  });
});

describe('the info row (S22)', () => {
  test('counts the listed files out of the total, the Tab selection, then the order at the list edge', async () => {
    const { view } = await open();
    const rows = rowsOf(view);
    assert.equal(infoCell(rows).length, listWidth(rows), 'the info row fills exactly the list column');
    assert.match(infoCell(rows), /^4\/4 \(0\) ─+ files$/, infoCell(rows));
    view.handleInput('tab');
    assert.match(infoCell(rowsOf(view)), /^4\/4 \(1\) ─+ files$/, 'the Tab mark is counted');
    view.handleInput('down');
    view.handleInput('tab');
    assert.match(infoCell(rowsOf(view)), /^4\/4 \(2\) ─+ files$/);
    view.handleInput('tab');
    assert.match(infoCell(rowsOf(view)), /^4\/4 \(1\) ─+ files$/, 'unmarking counts back down');
  });

  test('the listed count follows the query while the total stays the whole listing', async () => {
    const { view } = await open();
    for (const character of 'util') view.handleInput(character);
    assert.match(infoCell(rowsOf(view)), /^1\/4 \(0\) ─+ files$/);
    for (const character of 'zzz') view.handleInput(character);
    assert.match(infoCell(rowsOf(view)), /^0\/4 \(0\) ─+ files$/, 'a query that matches nothing lists none');
    view.handleInput('ctrl+u');
    assert.match(infoCell(rowsOf(view)), /^4\/4 \(0\) ─+ files$/);
  });

  test('the order is right-aligned at the list edge and follows ctrl+o', async () => {
    const { view } = await open();
    view.handleInput('ctrl+o');
    assert.match(infoCell(rowsOf(view)), /^4\/4 \(0\) ─+ tree$/, 'S23: the folder order is named tree');
    view.handleInput('ctrl+o');
    assert.match(infoCell(rowsOf(view)), /^4\/4 \(0\) ─+ ext$/);
    assert.equal(infoCell(rowsOf(view)).length, listWidth(rowsOf(view)), 'the order sits at the list pane edge');
  });

  test('and the notes the panel holds, every stored fragment and comment (S5, S7)', async () => {
    const entries = [{ path: 'a.ts', state: 'clean' }, { path: 'b.ts', state: 'clean' }];
    const { view } = await open({ entries, loadPreview: async () => preview(['one', 'two']) });
    view.handleInput('tab'); // a.ts is the highlighted file, Tab-marked whole
    assert.match(infoCell(rowsOf(view)), /^2\/2 \(1\) ─+ files$/, 'no note, no note count');
    view.handleInput('ctrl+n'); // the whole-file note the Tab mark allows
    for (const character of 'whole') view.handleInput(character);
    view.handleInput('enter');
    assert.match(infoCell(rowsOf(view)), /^2\/2 \(1\) · 1 note ─+ files$/, 'a whole-file comment counts');
    view.handleInput('left');
    view.handleInput('down'); // b.ts
    rowsOf(view); // ask for its preview
    await tick(); // which lands before a line can be chosen
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter'); // a fragment with an empty comment
    assert.match(
      infoCell(rowsOf(view)),
      /^2\/2 \(2\) · 2 notes ─+ files$/,
      'S2: a fragment counts its file too, and the fragment is the note',
    );
  });

  test('a pending or failed listing counts zero and still paints its own line', async () => {
    const pending = mount({ loadEntries: () => new Promise(() => {}) });
    const rows = pending.view.render(WIDTH).map(strip);
    assert.match(infoCell(rows), /^0\/0 \(0\) ─+ files$/);
    assert.ok(bodyText(rows).includes('Loading files'), 'a pending listing still says so');

    const failed = await open({ loadEntries: async () => ({ ok: false, message: 'Not a Git repository: /nowhere.' }) });
    assert.match(infoCell(rowsOf(failed.view)), /^0\/0 \(0\) ─+ files$/);
    assert.ok(bodyText(rowsOf(failed.view)).includes('Not a Git repository: /nowhere.'), 'a failed listing still says so');
  });

  test('the info row fits the narrowest card without overflowing its column', async () => {
    const { view } = await open();
    for (const width of [20, 24, 40, 72, 200]) {
      const rows = rowsOf(view, width);
      for (const row of rows) assert.equal(helpers.visibleWidth(row), width, `no row is ragged at ${width}`);
      const info = infoCell(rows, width);
      assert.ok(helpers.visibleWidth(info) <= paneWidths(width).list, `the info row stays inside its column at ${width}`);
      assert.ok(info.includes('/'), `the counts survive ${width}: ${info}`);
    }
  });
});

describe('every row of tree and ext takes the cursor (S38)', () => {
  test('the arrows and home/end park the cursor on a group row exactly as on a file row', async () => {
    const { view, calls } = await open();
    view.handleInput('ctrl+o'); // tree, every group collapsed: [src] README.md brand-new.ts
    view.handleInput('home');
    assert.equal(selectedName(rowsOf(view)), 'src', 'home reaches the first row, the folder group');
    const walked = [];
    for (let step = 0; step < 4; step += 1) {
      walked.push(selectedName(rowsOf(view)));
      view.handleInput('down');
    }
    assert.deepEqual(walked, ['src', 'README.md', 'brand-new.ts', 'brand-new.ts'],
      'walking down visits the group row and every file row, and clamps on the last one');
    view.handleInput('home');
    view.handleInput('up');
    assert.equal(selectedName(rowsOf(view)), 'src', 'the cursor clamps on the first row, the group');
    view.handleInput('end');
    assert.equal(selectedName(rowsOf(view)), 'brand-new.ts', 'end is the last row');

    // `ext`: its extension groups are rows the cursor takes too.
    view.handleInput('ctrl+o'); // ext: [.md] [.ts] brand-new.ts cursor.ts util.ts
    view.handleInput('home');
    assert.equal(selectedName(rowsOf(view)), '.md', 'the ext order starts on its first extension row');
    view.handleInput('down');
    assert.equal(selectedName(rowsOf(view)), '.ts', 'the cursor walks the extension rows too');
    view.handleInput('down');
    assert.equal(selectedName(rowsOf(view)), 'brand-new.ts', 'and continues into the files');
    assert.deepEqual(calls.insert, []);
    assert.equal(calls.close, 0);
  });

  test('the wheel and the page moves park the cursor on a group row too', async () => {
    const entries = ['a', 'b', 'c', 'd', 'e']
      .map((name) => ({ path: `src/${name}.ts`, state: 'clean' }))
      .concat([{ path: 'z.ts', state: 'clean' }]);
    const { view } = await open({ entries });
    view.handleInput('ctrl+o'); // tree: S30 opened `src`, the folder holding the focused file
    view.handleInput('home');
    assert.equal(selectedName(rowsOf(view)), 'src', 'the wheel below starts from the folder row');
    assert.equal(bodyCells(rowsOf(view))[0], '▸▾ src', 'the focused folder row paints its cursor and chevron');
    // S10 stands: space on a group row folds it, and S38 says the cursor stays there.
    view.handleInput('space');
    assert.equal(selectedName(rowsOf(view)), 'src', 'the folded folder keeps the cursor');
    assert.equal(bodyCells(rowsOf(view))[0], '▸▸ src', 'and paints its collapsed chevron');
    view.handleInput('space');
    assert.equal(bodyCells(rowsOf(view))[0], '▸▾ src', 'space reopened it from that same row');

    assert.deepEqual(
      view.handleMouse(mouse({ type: 'wheel', button: 'none', wheelDelta: 1, y: BODY_TOP })),
      { handled: true, render: true },
    );
    assert.equal(selectedName(rowsOf(view)), 'a.ts', 'the wheel moves off the group row');
    view.handleMouse(mouse({ type: 'wheel', button: 'none', wheelDelta: -1, y: BODY_TOP }));
    assert.equal(selectedName(rowsOf(view)), 'src', 'and back onto it');

    // The page moves are compatibility bindings S4 never names (like home/end).
    view.handleInput('pagedown');
    assert.equal(selectedName(rowsOf(view)), 'z.ts', 'a page down clamps on the last row');
    view.handleInput('\x1b[5~');
    assert.equal(selectedName(rowsOf(view)), 'src', 'a page up from a raw sequence returns to the first row');
  });

  test('tab and enter on a group row mark and insert nothing, and the panel stays open', async () => {
    const entries = [{ path: 'src/a.ts', state: 'clean' }, { path: 'src/b.ts', state: 'clean' }];
    const { view, calls } = await open({ entries });
    view.handleInput('ctrl+o'); // tree: [src] a.ts b.ts
    view.handleInput('home');
    assert.equal(selectedName(rowsOf(view)), 'src');
    const before = rowsOf(view);
    assert.ok(bodyText(before).includes('a.ts'), 'the folder holding the focused file is open (S30)');
    const renders = calls.render;
    view.handleInput('tab');
    assert.deepEqual(rowsOf(view), before, 'tab changes nothing on a group row');
    assert.equal(calls.render, renders, 'so it repaints nothing');
    assert.ok(!bodyText(rowsOf(view)).includes(SELECTION_MARK), 'and it never marks the group');
    // S43: enter is only the insert key. With no Tab mark it sends nothing, keeps the
    // panel open and leaves the group exactly as it found it — never a fold.
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [], 'enter on a group row inserts nothing');
    assert.equal(calls.close, 0, 'and leaves the panel open');
    const after = rowsOf(view);
    assert.deepEqual(after, before, 'enter folds nothing and repaints nothing else');
    assert.ok(bodyText(after).includes('a.ts'), 'the folder under the cursor is still open');
    // S43: with a Tab mark the same row sends the marks alone, once, and closes.
    view.handleInput('down');
    assert.equal(selectedName(rowsOf(view)), 'a.ts');
    view.handleInput('tab');
    view.handleInput('home');
    assert.equal(selectedName(rowsOf(view)), 'src', 'the cursor is back on the group row');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{ paths: ['src/a.ts'], notes: [] }], 'the Tab selection alone is the payload');
    assert.equal(calls.close, 1, 'and the panel closes');
  });

  test('the preview settles on a group row and the panel stays live', async () => {
    const { view, calls } = await open();
    view.handleInput('ctrl+o'); // tree, every group collapsed
    view.handleInput('home'); // the src group
    assert.equal(selectedName(rowsOf(view)), 'src');
    const rows = rowsOf(view);
    assert.ok(previewTop(rows).startsWith('╭'), `the preview keeps its box: ${previewTop(rows)}`);
    assert.ok(bodyText(rows).includes('No file selected.'), 'the pane says it shows no file');
    assert.ok(!/\d+\/\d+/.test(previewTop(rows)), 'and claims no line position');
    // The panel keeps answering: the group folds, nothing opens, escape still closes.
    view.handleInput('space');
    assert.ok(bodyText(rowsOf(view)).includes('cursor.ts'), 'space opened the focused group');
    view.handleInput('ctrl+e');
    assert.deepEqual(calls.open, [], 'a group row is never opened in the editor');
    assert.equal(calls.close, 0);
    view.handleInput('escape');
    assert.equal(calls.close, 1, 'the panel still closes');
  });

  test('a click folds a group while no query is active, and does nothing during one', async () => {
    const { view } = await open();
    view.handleInput('ctrl+o'); // tree, every group collapsed (S29)
    for (const character of 'src') view.handleInput(character);
    assert.ok(bodyText(rowsOf(view)).includes('cursor.ts'), 'the query holds the groups open');
    assert.deepEqual(view.handleMouse(mouse({ y: BODY_TOP })), { handled: true, render: false });
    assert.ok(bodyText(rowsOf(view)).includes('cursor.ts'), 'a click cannot fold while a query is active');
    view.handleInput('ctrl+u');
    rowsOf(view); // a key invalidates the hit geometry; the host repaints
    view.handleMouse(mouse({ y: BODY_TOP }));
    assert.ok(bodyText(rowsOf(view)).includes('cursor.ts'), 'the cleared query leaves the group as it was, folded under S29');
    assert.ok(!bodyText(rowsOf(view)).includes('util.ts'), 'and a click opened only the row it landed on');
  });

  test('PRESERVE: the flat files order keeps its old arrow and space behaviour', async () => {
    // `files` paints no group row, so the new fold rules and the new cursor rule
    // must change nothing here: the arrows still clamp and `space` still does not
    // move the highlight.
    const { view, calls } = await open();
    view.handleInput('down');
    assert.match(selectedRow(rowsOf(view)), /cursor\.ts/);
    view.handleInput('space');
    assert.match(selectedRow(rowsOf(view)), /cursor\.ts/, 'nothing folds and the cursor stays');
    assert.ok(bodyText(rowsOf(view)).includes('util.ts'), 'every file row is still painted');
    for (let step = 0; step < 9; step += 1) view.handleInput('down');
    assert.match(selectedRow(rowsOf(view)), /util\.ts/);
    for (let step = 0; step < 9; step += 1) view.handleInput('up');
    assert.match(selectedRow(rowsOf(view)), /brand-new\.ts/);
    assert.deepEqual(calls.insert, []);
    assert.equal(calls.close, 0);
  });

  test('a query parks the cursor on the first matching row, group or file', async () => {
    const entries = [
      { path: 'src/a.ts', state: 'clean' },
      { path: 'src/b.ts', state: 'clean' },
      { path: 'z.ts', state: 'clean' },
    ];
    const { view } = await open({ entries });
    view.handleInput('ctrl+o'); // tree: S30 opened `src`
    for (const character of 'src') view.handleInput(character);
    assert.equal(selectedName(rowsOf(view)), 'src', 'a query parks the cursor on the first row it lists');
    // S10 stands: the query holds every group open, so the fold key changes nothing.
    const during = rowsOf(view);
    view.handleInput('space');
    assert.deepEqual(rowsOf(view), during, 'the query holds the folder open');
    view.handleInput('ctrl+u');
    assert.equal(selectedName(rowsOf(view)), 'src', 'and clearing it keeps the first row, the group');
  });

  test('space folds the group holding the focused file and parks the cursor on its row', async () => {
    const entries = [{ path: 'src/a.ts', state: 'clean' }, { path: 'src/b.ts', state: 'clean' }];
    const { view, calls } = await open({ entries });
    view.handleInput('ctrl+o'); // tree: [src] a.ts b.ts
    assert.equal(selectedName(rowsOf(view)), 'a.ts');
    view.handleInput('space'); // folds `src`, the folder holding a.ts
    let rows = rowsOf(view);
    assert.ok(!bodyText(rows).includes('a.ts'), 'the only group is folded, so no file row is left');
    assert.equal(selectedName(rows), 'src', 'S38: the cursor rests on the group row that held the file');
    // A group row is still not a file: nothing marks, opens or inserts it.
    view.handleInput('tab');
    assert.ok(!bodyText(rowsOf(view)).includes(SELECTION_MARK), 'a group row is never marked');
    view.handleInput('ctrl+e');
    assert.deepEqual(calls.open, [], 'a group row is never opened');
    assert.equal(calls.close, 0);
    view.handleInput('space');
    rows = rowsOf(view);
    assert.equal(selectedName(rows), 'src', 'space reopened the tree and the cursor stays on the folder row');
    assert.ok(bodyText(rows).includes('a.ts'), 'the files paint again');
    view.handleInput('down');
    assert.equal(selectedName(rowsOf(view)), 'a.ts', 'and one step down reaches the first file');
    // S43 supersedes S10's "enter also folds": the fold keys are space, shift+space
    // and the click, so enter on this group row changes nothing and stays open.
    view.handleInput('up');
    view.handleInput('enter');
    rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('a.ts'), 'enter leaves the folder under the cursor open');
    assert.equal(selectedName(rows), 'src', 'and the group row keeps the cursor');
    assert.deepEqual(calls.insert, [], 'a group row never inserts');
    assert.equal(calls.close, 0, 'and the panel stays open');
  });
});

describe('the tree orders fold by default with a chevron (S29)', () => {
  test('a chosen tree paints every group collapsed, with the collapsed chevron', async () => {
    const { view } = await open();
    view.handleInput('ctrl+o'); // tree, with the root file brand-new.ts highlighted
    let rows = rowsOf(view);
    assert.deepEqual(groupCells(rows), [' ▸ src'], 'the folder is collapsed, and its chevron paints');
    assert.ok(!bodyText(rows).includes('util.ts'), 'nothing below the folded folder paints');
    // S30 also holds here: the highlighted file has no folder to open, so the tree
    // paints no file row for it at all beyond the repository root.
    view.handleInput('ctrl+o'); // ext
    rows = rowsOf(view);
    assert.deepEqual(groupCells(rows), [' ▸ .md', ' ▾ .ts'], 'only the highlighted file extension is open');
    assert.ok(bodyText(rows).includes('cursor.ts'), 'the ts group paints its files');
    assert.ok(!bodyText(rows).includes('README.md'), 'the md group stays collapsed');
  });

  test('an open group paints the expanded chevron, and the names keep their column', async () => {
    const { view } = await open();
    for (let step = 0; step < 3; step += 1) view.handleInput('down'); // src/lib/util.ts
    view.handleInput('ctrl+o'); // tree: src and src/lib open (S30)
    const cells = bodyCells(rowsOf(view));
    assert.deepEqual(groupCells(rowsOf(view)), [' ▾ src', ' ▾   lib']);
    // The chevron lives in the marker column, so a name starts three cells in (plus
    // one indent level per depth) on a group row AND on a file row.
    assert.equal(cells[0].indexOf('src'), 3);
    assert.equal(cells[1].indexOf('lib'), 5);
    assert.equal(cells[2].indexOf('util.ts'), 7);
    assert.equal(cells[3].indexOf('cursor.ts'), 5);
    assert.equal(cells[4].indexOf('README.md'), 3);
    assert.equal(cells[5].indexOf('brand-new.ts'), 3);
  });

  test('the cursor mark stays readable next to the chevron on a group row', async () => {
    // S38: the cursor rests on the group row it folded, where the marker column holds
    // both glyphs.
    const entries = [{ path: 'src/a.ts', state: 'clean' }];
    const { view } = await open({ entries });
    view.handleInput('ctrl+o'); // tree: [src] a.ts
    view.handleInput('space'); // folds `src`, the folder holding the file
    const cells = bodyCells(rowsOf(view));
    assert.equal(cells[0], '▸▸ src', 'the cursor mark and the collapsed chevron share the three-cell marker column');
    assert.equal(listLine(rowsOf(view)[BODY_TOP]).length, listWidth(rowsOf(view)), 'the row keeps the pane width');
  });

  test('paint and hit-testing still read one geometry with the chevrons in place', async () => {
    const { view } = await open();
    view.handleInput('ctrl+o'); // tree, every group collapsed
    rowsOf(view); // the host paints, which is what the hit map is built from
    // The first body row is the `src` group row; a click on it opens it.
    assert.deepEqual(view.handleMouse(mouse({ y: BODY_TOP })), { handled: true, render: true });
    assert.ok(bodyText(rowsOf(view)).includes('cursor.ts'), 'the click landed on the row it looks like');
  });
});

describe('only the focused file path opens on an order change (S30)', () => {
  test('tree opens the folders holding the highlighted file and collapses the rest', async () => {
    const { view } = await open({ entries: NESTED });
    view.handleInput('down');
    view.handleInput('down'); // src/web/test.ts
    assert.equal(selectedName(rowsOf(view)), 'src/web/test.ts', 'S2: the files row reads directory/file');
    view.handleInput('ctrl+o'); // tree
    const rows = rowsOf(view);
    assert.deepEqual(groupCells(rows), [' ▾ src', ' ▾   web', ' ▸ web'],
      'src and src/web are the only folders open, and the other `web` stays collapsed');
    assert.ok(bodyText(rows).includes('index.ts'), 'the folder holding the file paints its own files');
    assert.ok(!bodyText(rows).includes('app.ts'), 'a group the file is not in stays collapsed');
    assert.equal(selectedName(rows), 'test.ts', 'the highlight follows the same file');
  });

  test('ext opens only the highlighted file extension group', async () => {
    const { view } = await open({ entries: NESTED });
    view.handleInput('down');
    view.handleInput('down'); // src/web/test.ts
    view.handleInput('ctrl+o'); // tree
    view.handleInput('ctrl+o'); // ext
    const rows = rowsOf(view);
    assert.deepEqual(groupCells(rows), [' ▸ .md', ' ▾ .ts'], 'only the `ts` group is open');
    assert.ok(bodyText(rows).includes('app.ts'), 'every ts file paints inside it');
    assert.ok(!bodyText(rows).includes('README.md'), 'the md group stays collapsed');
    assert.equal(selectedName(rows), 'src/web/test.ts', 'S2: the ext row reads directory/file');
  });

  test('a repository-root file opens no folder in tree', async () => {
    const { view } = await open({ entries: NESTED });
    view.handleInput('home'); // README.md, at the repository root
    assert.equal(selectedName(rowsOf(view)), 'README.md');
    view.handleInput('ctrl+o'); // tree
    const rows = rowsOf(view);
    assert.deepEqual(groupCells(rows), [' ▸ src', ' ▸ web'], 'every folder stays collapsed');
    assert.equal(selectedName(rows), 'README.md', 'the root file still paints, and keeps the cursor');
  });

  test('moving the highlight leaves the fold state the reader has', async () => {
    const { view } = await open({ entries: NESTED });
    view.handleInput('down');
    view.handleInput('down'); // src/web/test.ts
    view.handleInput('ctrl+o'); // tree: src and src/web open, the other `web` collapsed
    view.handleInput('down'); // src/index.ts
    view.handleInput('down'); // S38: the next row is the collapsed `web` group
    const rows = rowsOf(view);
    assert.equal(selectedName(rows), 'web');
    assert.ok(bodyText(rows).includes('index.ts'), 'the folder the reader had open stays open');
    assert.ok(!bodyText(rows).includes('app.ts'), 'a group the highlight moved past never opens by itself');
  });

  test('choosing an order again re-seeds it, instead of the old per-order memory', async () => {
    const { view } = await open({ entries: NESTED });
    view.handleInput('down');
    view.handleInput('down'); // src/web/test.ts
    view.handleInput('ctrl+o'); // tree
    view.handleInput('shift+space'); // S39: collapses every group
    view.handleInput('shift+space'); // and the second press expands them all
    assert.ok(bodyText(rowsOf(view)).includes('app.ts'), 'every group is open');
    view.handleInput('home');
    view.handleInput('down');
    view.handleInput('down'); // back onto src/web/test.ts
    assert.equal(selectedName(rowsOf(view)), 'test.ts');
    view.handleInput('ctrl+o'); // ext
    view.handleInput('ctrl+o'); // files
    view.handleInput('ctrl+o'); // tree again
    const rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('test.ts'), 'the focused file path is open');
    assert.ok(!bodyText(rows).includes('app.ts'), 'S30 supersedes S10: the tree re-seeds, it does not remember');
  });
});

describe('group rows read in the grey role (S31)', () => {
  test('a folder row paints in dim, never the file row text tone', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme });
    view.handleInput('ctrl+o'); // tree, every group collapsed and the cursor on a file
    view.render(WIDTH);
    assert.ok(theme.calls.some((call) => call.role === 'dim' && call.text === 'src'), 'the folder name is dim');
    assert.ok(!theme.calls.some((call) => call.role === 'text' && call.text === 'src'), 'never the file text tone');
    assert.ok(theme.calls.some((call) => call.role === 'text' && call.text === 'README.md'), 'a file name keeps the text tone');
  });

  test('a focused group row keeps the grey label inside the focus band', async () => {
    const theme = recordingTheme();
    const entries = [{ path: 'src/a.ts', state: 'clean' }];
    const { view } = await open({ theme, entries });
    view.handleInput('ctrl+o'); // tree: [src] a.ts
    view.handleInput('space'); // folds src; the cursor rests on the group row
    theme.calls.length = 0;
    view.render(WIDTH);
    assert.ok(theme.calls.some((call) => call.role === 'dim' && call.text === 'src'), 'the focused folder is still grey');
    assert.ok(
      theme.calls.some((call) => call.role === 'bg:selectedBg' && call.text.includes('\x1b[2msrc')),
      'and the focus band is wrapped around that grey label',
    );
  });

  test('the chevron, the marker and the row width are unchanged', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme });
    view.handleInput('ctrl+o');
    const rows = rowsOf(view);
    assert.equal(listLine(rows[BODY_TOP]).length, listWidth(rows), 'the group row keeps the pane width');
    assert.ok(!theme.calls.some((call) => call.text === '\u25be' || call.text === '\u25b8'), 'the chevron and the marker stay unpainted');
  });
});

describe('space folds only where the order paints groups (S32)', () => {
  test('in the flat files order space does nothing at all', async () => {
    const { view, calls } = await open();
    const before = rowsOf(view);
    const renders = calls.render;
    view.handleInput('space');
    assert.deepEqual(rowsOf(view), before, 'no fold, no cursor move and no query character');
    assert.equal(calls.render, renders, 'nothing changed, so nothing repaints');
  });

  test('the footer names the fold keys only while the order paints groups', async () => {
    const { view } = await open();
    for (const [order, action] of [
      ['files', undefined],
      ['tree', 'shift+space expand all'],
      ['ext', 'shift+space collapse all'],
      ['files', undefined],
    ]) {
      const footer = footerOf(rowsOf(view, 200));
      if (action === undefined) {
        assert.ok(!footer.includes('space') && !footer.includes('fold'), `the ${order} footer names no fold key: ${footer}`);
      } else {
        assert.ok(footer.includes('space fold'), `the ${order} footer names space fold: ${footer}`);
        assert.ok(footer.includes(action), `the ${order} footer names ${action}: ${footer}`);
      }
      view.handleInput('ctrl+o');
    }
  });
});

describe('shift+space is one toggle over every group (S39)', () => {
  test('it collapses EVERY group, the ones holding the focused file included, and parks the cursor on the group that held it', async () => {
    const { view, calls } = await open({ entries: NESTED });
    view.handleInput('down');
    view.handleInput('down'); // src/web/test.ts
    view.handleInput('ctrl+o'); // tree: src and src/web open, the other `web` collapsed
    assert.equal(selectedName(rowsOf(view)), 'test.ts');
    view.handleInput('shift+space');
    let rows = rowsOf(view);
    assert.ok(!bodyText(rows).includes('test.ts'), 'the folders holding the focused file collapse too');
    assert.ok(!bodyText(rows).includes('app.ts'), 'and so does every other group');
    assert.deepEqual(groupCells(rows), ['▸▸ src', ' ▸ web'], 'every group row paints collapsed, and the cursor rests on src');
    // S39: the group that held the file keeps the cursor. In a nested tree the
    // deepest holder (`src/web`) is hidden by its own collapse, so the cursor rests
    // on the nearest group row above it that still paints — `src`.
    assert.equal(selectedName(rows), 'src', 'the cursor rests on the group row that held the file');
    assert.deepEqual(calls.insert, []);
    assert.equal(calls.close, 0);
    // The same key now expands every group, and the cursor stays on its row.
    view.handleInput('shift+space');
    rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('app.ts'), 'every group is open again');
    assert.ok(bodyText(rows).includes('test.ts'));
    assert.equal(selectedName(rows), 'src', 'the group row under the cursor stays the one the file came from');
  });

  test('a cursor already on a group row keeps that row across both directions', async () => {
    const entries = [{ path: 'src/a.ts', state: 'clean' }, { path: 'src/b.ts', state: 'clean' }];
    const { view } = await open({ entries });
    view.handleInput('ctrl+o'); // tree: src open, a.ts b.ts
    view.handleInput('home'); // the src group row
    view.handleInput('shift+space');
    let rows = rowsOf(view);
    assert.equal(selectedName(rows), 'src', 'the focused group row keeps the cursor');
    assert.ok(!bodyText(rows).includes('a.ts'), 'and every group is collapsed');
    view.handleInput('shift+space');
    rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('a.ts'), 'the second press expands every group');
    assert.equal(selectedName(rows), 'src', 'with the cursor still on its row');
  });

  test('a repository-root file has no group to park on, so the cursor keeps its own row', async () => {
    const entries = [{ path: 'src/a.ts', state: 'clean' }, { path: 'README.md', state: 'clean' }];
    const { view } = await open({ entries });
    view.handleInput('ctrl+o'); // tree with the root file focused: every group collapsed
    assert.equal(selectedName(rowsOf(view)), 'README.md');
    view.handleInput('shift+space'); // every group is collapsed, so this expands them
    const rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('a.ts'), 'every group opened');
    assert.equal(selectedName(rows), 'README.md', 'the row the reader was on stays under the cursor');
  });

  test('in ext it collapses the focused extension group too and parks on it', async () => {
    const { view } = await open({ entries: NESTED });
    view.handleInput('down');
    view.handleInput('down'); // src/web/test.ts
    view.handleInput('ctrl+o'); // tree
    view.handleInput('ctrl+o'); // ext: only .ts open
    assert.equal(selectedName(rowsOf(view)), 'src/web/test.ts', 'S2: the ext row reads directory/file');
    view.handleInput('shift+space');
    let rows = rowsOf(view);
    assert.ok(!bodyText(rows).includes('test.ts'), 'the focused extension group collapses too');
    assert.equal(selectedName(rows), '.ts', 'the cursor rests on the extension group that held the file');
    view.handleInput('shift+space');
    rows = rowsOf(view);
    assert.ok(bodyText(rows).includes('README.md'), 'every extension group opens again');
    assert.equal(selectedName(rows), '.ts', 'with the cursor still on that group row');
  });

  test('in the flat files order it does nothing', async () => {
    const { view, calls } = await open();
    const before = rowsOf(view);
    const renders = calls.render;
    view.handleInput('shift+space');
    assert.deepEqual(rowsOf(view), before);
    assert.equal(calls.render, renders);
  });

  test('the host delivers shift+space as a CSI-u or modifyOtherKeys sequence', { skip: !TUI_AVAILABLE }, async () => {
    const tui = await realTui();
    // Kitty keyboard protocol: codepoint 32 (space) with modifier 2 = shift.
    assert.equal(tui.matchesKey('\x1b[32;2u', 'shift+space'), true);
    // xterm modifyOtherKeys when the Kitty protocol is not enabled.
    assert.equal(tui.matchesKey('\x1b[27;2;32~', 'shift+space'), true);
    // A legacy terminal cannot tell it from a plain space, which stays the fold key.
    assert.equal(tui.matchesKey(' ', 'shift+space'), false);
    assert.equal(tui.matchesKey(' ', 'space'), true);

    const { view } = await open({ entries: NESTED, helpers: { ...helpers, matchesKey: tui.matchesKey } });
    view.handleInput('\x1b[B');
    view.handleInput('\x1b[B'); // raw down arrow to src/web/test.ts
    view.handleInput('\x0f'); // raw ctrl+o
    assert.ok(!bodyText(rowsOf(view)).includes('app.ts'));
    view.handleInput('\x1b[32;2u');
    assert.ok(!bodyText(rowsOf(view)).includes('app.ts'), 'the kitty sequence reaches the fold-all key');
    view.handleInput('\x1b[27;2;32~');
    assert.ok(bodyText(rowsOf(view)).includes('app.ts'), 'so does the modifyOtherKeys one');
  });
});

describe('the fold-all legend states the action it performs (S40)', () => {
  test('it names expand all while every group is collapsed, and collapse all otherwise', async () => {
    const { view } = await open({ entries: NESTED });
    // The flat order names neither fold key (S32 stands).
    let footer = footerOf(rowsOf(view, 200));
    assert.ok(!footer.includes('space') && !footer.includes('fold'), `the flat footer names no fold key: ${footer}`);

    view.handleInput('ctrl+o'); // tree, with a root file focused: every group is collapsed
    footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('space fold'), footer);
    assert.ok(footer.includes('shift+space expand all'), footer);
    assert.ok(!footer.includes('collapse all'), footer);

    view.handleInput('shift+space');
    footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('shift+space collapse all'), footer);
    assert.ok(!footer.includes('expand all'), footer);

    // A hand-folded group makes the tree mixed, so the legend says it would collapse.
    view.handleInput('home');
    view.handleInput('space'); // folds `src` from its own row
    footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('shift+space collapse all'), `a mixed tree would collapse: ${footer}`);

    // ext paints the same two states.
    view.handleInput('ctrl+o'); // ext, every group collapsed (the cursor came from a group row)
    footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('shift+space expand all'), `ext starts collapsed: ${footer}`);
    view.handleInput('shift+space');
    footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('shift+space collapse all'), `ext now shows the other action: ${footer}`);

    // And the flat order drops both tokens again.
    view.handleInput('ctrl+o');
    footer = footerOf(rowsOf(view, 200));
    assert.ok(!footer.includes('space') && !footer.includes('fold'), `the flat footer names no fold key: ${footer}`);
  });

  test('a query holds every group open, so the legend offers to collapse them', async () => {
    const { view } = await open({ entries: NESTED });
    view.handleInput('ctrl+o'); // tree, every group collapsed
    for (const character of 'app') view.handleInput(character);
    const footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('shift+space collapse all'), footer);
  });
});

describe('the body geometry (S25)', () => {
  test('the preview box rides the info row, closes on the list last row and a rule closes the body', async () => {
    const { view } = await open();
    const rows = rowsOf(view);
    assert.equal(rows.length, CARD_HEIGHT, 'the card keeps its height budget');
    const top = previewTop(rows);
    assert.ok(top.startsWith('╭'), top);
    assert.ok(top.endsWith('1/2╮'), `the position rides the box top on the info row: ${top}`);
    assert.match(previewPane(rows, BODY_ROWS - 1), /^╰─+╯$/, 'the box closes on the list last body row');
    assert.equal(listWidth(rows), paneWidths().list, 'the list keeps its share');
    assert.ok(helpers.visibleWidth(previewTop(rows)) === paneWidths().preview, 'the box keeps the preview width');
    assert.equal(strip(rows[RULE_ROW]), `│ ${'─'.repeat(WIDTH - 4)} │`, 'one rule closes the body under both columns');
    assert.ok(footerOf(rows).includes('esc'), 'the footer follows the rule');
    assert.equal(RULE_ROW + 2, rows.length - 1, 'the rule, the footer and the bottom rule are the last three rows');
    // The boxed pane keeps `bodyRows - 1` content rows.
    assert.match(previewPane(rows, 0), /^│  1 preview of brand-new\.ts/, 'the first content row is the file first line');
    assert.match(previewPane(rows, BODY_ROWS - 2), /^│ +│$/, 'the last content row is an empty row inside the box');
    for (const row of rows) assert.equal(helpers.visibleWidth(row), WIDTH, 'every row still one terminal line');
    // Painting and hit-testing read one geometry: the click lands on the row it sees.
    const target = rowOf(rows, 'README.md');
    assert.deepEqual(view.handleMouse(mouse({ y: target })), { handled: true, render: true });
    assert.equal(selectedName(rowsOf(view)), 'README.md');
  });

  test('the unboxed fallback fills the same rows on a body too short for a box', async () => {
    const { view } = await open({ rowsAvailable: 9 });
    const rows = rowsOf(view);
    assert.equal(rows.length, 7, 'the card keeps its height budget');
    const top = previewTop(rows);
    assert.ok(!top.includes('╭'), `no box at this height: ${top}`);
    assert.ok(top.trimEnd().endsWith('1/2'), `the position still rides the info row: ${top}`);
    assert.match(previewPane(rows, 0), /^  1 preview of brand-new\.ts/, 'the one content row is the file first line');
    assert.ok(!previewPane(rows, 0).includes('╭'));
    const bodyRows = rows.length - 6;
    assert.equal(strip(rows[BODY_TOP + bodyRows]).startsWith('│ ─'), true, 'the rule still closes the body');
  });

  test('the info row counts as part of the preview for the wheel and the click', async () => {
    const long = Array.from({ length: 60 }, (_, index) => `line ${index}`);
    const { view } = await open({ loadPreview: async () => preview(long) });
    const rows = rowsOf(view);
    const previewX = previewStart(rows) + 2;
    assert.deepEqual(
      view.handleMouse(mouse({ type: 'wheel', button: 'none', wheelDelta: 1, x: previewX, y: INFO_ROW })),
      { handled: true, render: true },
      'the wheel over the box top scrolls the preview',
    );
    assert.match(previewPane(rowsOf(view), 0), /^│   2 line 1/);
    assert.deepEqual(
      view.handleMouse(mouse({ x: previewX, y: INFO_ROW })),
      { handled: true, render: false },
      'a click on the box top is absorbed and moves nothing',
    );
    assert.match(previewPane(rowsOf(view), 0), /^│   2 line 1/);
  });
});

describe('the Tab mark bar (S26)', () => {
  test('a marked row paints its bar in a theme role whether it is focused or idle', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme });
    view.handleInput('tab'); // the highlighted row is marked AND focused
    let rows = rowsOf(view);
    const focused = view.render(WIDTH)[rowOf(rows, 'brand-new.ts')];
    assert.ok(strip(focused).includes(CURSOR_MARK), 'the marked row is the focused one');
    assert.notEqual(sgrAt(focused, SELECTION_MARK), '', 'the focused marked row paints its bar');
    view.handleInput('down'); // the marked row is idle now
    rows = rowsOf(view);
    const idle = view.render(WIDTH)[rowOf(rows, 'brand-new.ts')];
    assert.ok(!strip(idle).includes(CURSOR_MARK), 'the marked row is no longer focused');
    assert.ok(strip(idle).includes(SELECTION_MARK), 'its bar is still painted');
    assert.notEqual(sgrAt(idle, SELECTION_MARK), '', 'the idle marked row paints its bar too');
    assert.ok(
      theme.calls.some((call) => call.role === 'accent' && call.text === SELECTION_MARK),
      'the idle bar carries the theme key role, never an unstyled cell',
    );
    assert.equal(listCell(rows, 'brand-new.ts').indexOf('brand-new.ts'), 3, 'the marker column never moves');
  });

  test('an unmarked row paints no bar and keeps the marker column', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme });
    view.handleInput('down');
    const rows = rowsOf(view);
    assert.ok(!bodyText(rows).includes(SELECTION_MARK), 'nothing is marked');
    assert.equal(listCell(rows, 'README.md').indexOf('README.md'), 3);
    assert.ok(!theme.calls.some((call) => call.text === SELECTION_MARK), 'no bar is painted at all');
  });
});

describe('the preview pane (S11, S12 as composed)', () => {
  test('the preview sits in its own boxed pane with a gutter and its position', async () => {
    const { view } = await open();
    const rows = rowsOf(view);
    const top = previewTop(rows);
    assert.ok(top.startsWith('╭'), top);
    assert.ok(top.endsWith('1/2╮'), top);
    assert.match(previewPane(rows, 0), /^│  1 preview of brand-new\.ts/, 'the gutter numbers the first line');
    assert.match(previewPane(rows, 1), /^│  2 second line/);
    assert.match(previewPane(rows, BODY_ROWS - 1), /^╰─+╯$/, 'the box closes on the list last body row (S25)');
    for (const row of rows) assert.equal(helpers.visibleWidth(row), WIDTH, 'the box never makes a row ragged');
  });

  test('a pending preview paints its own notice and lands without a second read', async () => {
    let reads = 0;
    const mounted = mount({ loadPreview: async () => { reads += 1; return preview(['landed']); } });
    mounted.view.render(WIDTH);
    await tick();
    mounted.view.render(WIDTH);
    assert.ok(bodyText(rowsOf(mounted.view)).includes('Loading preview'), 'the pending read asks for nothing it does not have');
    await tick();
    const rows = rowsOf(mounted.view);
    assert.ok(bodyText(rows).includes('landed'));
    assert.equal(reads, 1, 'one read per highlighted file');
    mounted.view.render(WIDTH);
    mounted.view.render(WIDTH);
    assert.equal(reads, 1);
  });

  // S3: the frame that asks for a preview is handed back FIRST, so the pane's own
  // loading row is what the reader sees while the read runs — even when the reader
  // behind `loadPreview` is synchronous, which is what /files wires.
  test('S3: the pane paints its loading row before a synchronous read lands', async () => {
    const reads = [];
    const mounted = mount({
      loadPreview: (path) => {
        reads.push(path);
        return preview([`preview of ${path}`, 'second line']);
      },
    });
    mounted.view.render(WIDTH);
    await tick();

    const pending = rowsOf(mounted.view);
    assert.ok(bodyText(pending).includes('Loading preview'), `the pane says it is loading:\n${bodyText(pending)}`);
    assert.ok(previewTop(pending).startsWith('╭'), 'the pane keeps its own box while it loads');
    assert.deepEqual(reads, [], 'the read never runs inside the paint');

    await tick();
    const rows = rowsOf(mounted.view);
    assert.ok(bodyText(rows).includes('preview of brand-new.ts'), bodyText(rows));
    assert.ok(!bodyText(rows).includes('Loading preview'), 'the loading row is gone once the content lands');
    assert.deepEqual(reads, ['brand-new.ts'], 'the focused file was read once, after the paint');
  });

  // S3: opening /files reads the focused path alone, and focusing another file is
  // what asks for that file — one read per path per open, the cache serving the
  // rest.
  test('S3: another focused path is read on focus, and no path is read twice', async () => {
    const reads = [];
    const { view } = await open({
      loadPreview: async (path) => {
        reads.push(path);
        return preview([`preview of ${path}`]);
      },
    });
    assert.deepEqual(reads, ['brand-new.ts'], 'the panel reads the focused file, never every file');

    view.handleInput('down');
    rowsOf(view);
    await tick();
    assert.deepEqual(reads, ['brand-new.ts', 'src/cursor.ts'], 'the newly focused path is read on focus');
    assert.ok(bodyText(rowsOf(view)).includes('preview of src/cursor.ts'));

    view.handleInput('down');
    rowsOf(view);
    await tick();
    assert.deepEqual(reads, ['brand-new.ts', 'src/cursor.ts', 'README.md']);

    view.handleInput('up');
    rowsOf(view);
    await tick();
    assert.equal(reads.length, 3, 'a path already read is served from the cache');
    assert.ok(bodyText(rowsOf(view)).includes('preview of src/cursor.ts'));
  });

  test('the highlighter runs once per preview, never per repaint', async () => {
    let paints = 0;
    const { view } = await open({
      highlight: (code) => {
        paints += 1;
        return code.split('\n').map((line) => `\x1b[33m${line}\x1b[39m`);
      },
      languageForPath: () => 'ts',
    });
    assert.equal(paints, 1, 'the preview is highlighted once when it lands');
    view.render(WIDTH);
    view.render(WIDTH);
    view.handleInput('tab');
    assert.equal(paints, 1, 'a repaint never pays for the highlighter again');
  });

  test('a binary preview and a failed read paint their own sentences', async () => {
    const binary = await open({ loadPreview: async () => ({ kind: 'binary', message: 'Binary file \u2014 preview not available.' }) });
    assert.ok(bodyText(rowsOf(binary.view)).includes('Binary file'), 'the binary notice is painted as it is');
    assert.ok(!bodyText(rowsOf(binary.view)).includes('/2'), 'a binary preview claims no line position');

    const failed = await open({ loadPreview: async () => { throw new Error('denied'); } });
    assert.ok(bodyText(rowsOf(failed.view)).includes('Cannot read brand-new.ts: denied.'), bodyText(rowsOf(failed.view)));
    assert.equal(failed.calls.close, 0, 'a failed preview never closes the panel');
  });
});

// S2/S3/S4: the focus the reader moves into the preview, the line it rests on, the
// range `tab` chooses there and the comment the panel asks for before storing it.
// The focus, the range and the comment are the view's own ephemeral state and reach
// the pane as C-A's `focus` and `draftComment` options; the list's bindings are inert
// in that focus.
describe('the preview focus (S2, S3)', () => {
  const LINES = ['alpha', 'beta', 'gamma'];
  const LONG = Array.from({ length: 30 }, (_, index) => `line ${String(index + 1).padStart(2, '0')}`);

  test('right lands the focus on line 1, paints it, and left brings it back to the list', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme, loadPreview: async () => preview(LINES) });
    theme.calls.length = 0;
    rowsOf(view);
    assert.deepEqual(
      bandedOf(theme).filter((text) => LINES.includes(text)),
      [],
      'the list focus bands no preview line',
    );
    assert.ok(footerOf(rowsOf(view, 200)).includes('↑/↓ move'), 'the list legend is the one painted');

    view.handleInput('right');
    theme.calls.length = 0;
    rowsOf(view);
    const banded = bandedOf(theme);
    assert.ok(banded.includes('alpha'), `the first line is painted as focused: ${banded.join(' | ')}`);
    assert.ok(!banded.includes('beta'), 'and one line only');
    assert.ok(banded.includes('1'), 'the band covers the number of that line');
    assert.ok(banded.includes('│'), 'and the box border beside it');

    const footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('↑/↓ line'), footer);
    assert.ok(footer.includes('tab select'), footer);
    assert.ok(footer.includes('esc back'), footer);
    assert.ok(!footer.includes('enter insert') && !footer.includes('ctrl+o order'), footer);

    view.handleInput('left');
    theme.calls.length = 0;
    rowsOf(view);
    assert.deepEqual(bandedOf(theme).filter((text) => LINES.includes(text)), [], 'left brings the focus back');
    assert.ok(footerOf(rowsOf(view, 200)).includes('↑/↓ move'), 'with the list legend again');
  });

  test('right is inert on a row that holds no file', async () => {
    const { view } = await open();
    view.handleInput('ctrl+o'); // tree, every group collapsed
    view.handleInput('home'); // the src group row
    assert.equal(selectedName(rowsOf(view)), 'src');
    const before = rowsOf(view);
    view.handleInput('right');
    assert.deepEqual(rowsOf(view), before, 'a group row has no preview to focus');
  });

  test('the preview arrows move the line focus by one, clamped, kept visible and never the list', async () => {
    const theme = recordingTheme();
    const { view, calls } = await open({ theme, loadPreview: async () => preview(LONG) });
    view.handleInput('right');
    assert.match(selectedRow(rowsOf(view)), /brand-new\.ts/);
    for (let step = 0; step < 20; step += 1) view.handleInput('down');
    let rows = rowsOf(view);
    assert.match(selectedRow(rows), /brand-new\.ts/, 'the preview arrows never move the list selection');
    theme.calls.length = 0;
    rowsOf(view);
    let banded = bandedOf(theme);
    assert.ok(banded.includes('line 21'), `the line focus moved to line 21: ${banded.join(' | ')}`);
    assert.ok(!banded.includes('line 01'), 'and left the first line');
    assert.ok(bodyText(rows).includes('line 21'), 'the pane kept the focused line visible while it moved');
    assert.ok(!bodyText(rows).includes('line 01'), 'so the window really scrolled');

    for (let step = 0; step < 40; step += 1) view.handleInput('down');
    theme.calls.length = 0;
    rowsOf(view);
    banded = bandedOf(theme);
    assert.ok(banded.includes('line 30'), 'the line focus clamps on the last line');
    const renders = calls.render;
    view.handleInput('down');
    assert.equal(calls.render, renders, 'a clamped line focus repaints nothing');

    for (let step = 0; step < 40; step += 1) view.handleInput('up');
    theme.calls.length = 0;
    rowsOf(view);
    assert.ok(bandedOf(theme).includes('line 01'), 'and on the first line');
    assert.deepEqual(calls.insert, []);
    assert.equal(calls.close, 0);
  });

  test('the list bindings are inert in preview focus, and a character never edits the query', async () => {
    const { view, calls } = await open({ loadPreview: async () => preview(['alpha', 'beta']) });
    view.handleInput('right');
    const before = rowsOf(view);
    for (const key of ['x', 'backspace', 'enter', 'space', 'ctrl+o', 'home', 'end', 'ctrl+u', 'ctrl+j']) {
      view.handleInput(key);
    }
    assert.deepEqual(rowsOf(view), before, 'no list key changes anything here');
    assert.ok(rowsOf(view)[SEARCH_ROW].includes('Search'), 'a character never reaches the query');
    assert.deepEqual(calls.insert, [], 'enter with no draft open sends nothing');
    assert.equal(calls.close, 0, 'and never closes the panel');
  });

  test('the wheel over the preview keeps scrolling the pane and never moves the line focus', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme, loadPreview: async () => preview(LONG) });
    view.handleInput('right');
    const rows = rowsOf(view);
    const wheel = (delta) => view.handleMouse(mouse({
      type: 'wheel', button: 'none', wheelDelta: delta, x: previewStart(rows) + 2, y: BODY_TOP + 2,
    }));
    for (let step = 0; step < 3; step += 1) assert.deepEqual(wheel(1), { handled: true, render: true });
    assert.ok(!previewPane(rowsOf(view), 0).includes('line 01'), 'the pane scrolled under the focus');
    for (let step = 0; step < 3; step += 1) wheel(-1);
    theme.calls.length = 0;
    rowsOf(view);
    const banded = bandedOf(theme);
    assert.ok(banded.includes('line 01'), 'the line focus is still on its own line');
    assert.ok(!banded.includes('line 02'), 'and the wheel never moved it');
    assert.match(selectedRow(rowsOf(view)), /brand-new\.ts/, 'and never moved the list');
  });
});

describe('a fragment is chosen with tab and saved with its comment (S3, S4)', () => {
  const LINES = ['alpha', 'beta', 'gamma', 'delta'];

  async function previewFocus(options: any = {}) {
    const mounted = await open({ loadPreview: async () => preview(LINES), ...options });
    mounted.view.handleInput('right');
    return mounted;
  }

  test('tab starts the range, the arrows move its end and the whole range wears the band', async () => {
    const theme = recordingTheme();
    const { view } = await previewFocus({ theme });
    view.handleInput('tab');
    view.handleInput('down');
    view.handleInput('down');
    theme.calls.length = 0;
    rowsOf(view);
    const banded = bandedOf(theme);
    for (const text of ['alpha', 'beta', 'gamma']) {
      assert.ok(banded.includes(text), `line ${text} is painted inside the range`);
    }
    assert.ok(!banded.includes('delta'), 'and nothing past its end');
    assert.ok(!listCell(rowsOf(view), 'brand-new.ts').includes(SELECTION_MARK),
      'a chosen range is not a stored note, so the list stays unmarked');
  });

  test('the second tab asks for the comment, and the input paints under the range', async () => {
    const { view, calls } = await previewFocus();
    view.handleInput('tab');
    view.handleInput('down');
    view.handleInput('tab');
    const lines = previewBody(rowsOf(view));
    const betaAt = lines.findIndex((line) => line.includes('beta'));
    const draftAt = lines.findIndex((line) => line.includes(commentTop(LINES.length)));
    assert.ok(draftAt > 0, `the input paints in the pane: ${lines.join('\n')}`);
    assert.equal(draftAt, betaAt + 1, 'directly under the range last line');
    assert.equal(lines[draftAt + 1], commentLine('^', LINES.length), 'inside its own block, with the caret');
    assert.deepEqual(calls.insert, [], 'asking for a comment sends nothing');
    assert.equal(calls.close, 0);

    for (const character of 'needs work') view.handleInput(character);
    const typed = previewBody(rowsOf(view)).join('\n');
    assert.ok(typed.includes(commentLine('needs work^', LINES.length)), typed);
    assert.ok(rowsOf(view)[SEARCH_ROW].includes('Search'), 'the characters never reach the query');
    view.handleInput('backspace');
    assert.ok(
      previewBody(rowsOf(view)).join('\n').includes(commentLine('needs wor^', LINES.length)),
      'backspace edits the draft',
    );
    view.handleInput('k');
    assert.equal(footerOf(rowsOf(view, 200)).includes('enter save'), true, 'the legend offers the save');
  });

  test('enter stores the range with its comment, keeps the panel open and the preview focus', async () => {
    const { view, calls } = await previewFocus();
    view.handleInput('tab');
    view.handleInput('down');
    view.handleInput('tab');
    for (const character of 'needs work') view.handleInput(character);
    view.handleInput('enter');

    const rows = rowsOf(view);
    const body = previewBody(rows).join('\n');
    assert.match(body, /▏ 1 alpha/, 'the stored fragment marks its first line');
    assert.match(body, /▏ 2 beta/, 'and its last');
    assert.ok(body.includes(commentLine('needs work', LINES.length)), 'and its comment paints in its own block under it');
    assert.equal((body.match(/\u256d/g) || []).length, 1, 'exactly one block is painted');
    assert.deepEqual(calls.insert, [], 'nothing is sent when a fragment is stored');
    assert.equal(calls.close, 0, 'the panel stays open');
    assert.ok(footerOf(rows, 200).includes('esc back'), 'and keeps the preview focus');
    assert.ok(bodyText(rows).includes('▏ 2 beta'), 'the reader stays on the fragment last line');
    // Free to select another fragment: the focus leaves the stored fragment first,
    // because `tab` inside one now ASKS to delete it (S3/S5).
    view.handleInput('down');
    view.handleInput('tab');
    view.handleInput('tab');
    assert.ok(
      previewBody(rowsOf(view)).join('\n').includes(commentLine('^', LINES.length)),
      'a second fragment asks for its own comment',
    );
  });

  test('an empty draft saves the range alone, and it still marks the pane and the list', async () => {
    const { view } = await previewFocus();
    view.handleInput('tab');
    view.handleInput('down');
    view.handleInput('tab');
    view.handleInput('enter');
    const body = previewBody(rowsOf(view)).join('\n');
    assert.match(body, /▏ 1 alpha/);
    assert.match(body, /▏ 2 beta/);
    assert.ok(!body.includes('^'), 'the input is closed');
    assert.equal((body.match(/▏/g) || []).length, 2, 'no comment row is painted for an empty comment');

    view.handleInput('left');
    view.handleInput('down');
    assert.match(listCell(rowsOf(view), 'brand-new.ts'), /^\s▏ brand-new\.ts/, 'the list marks the noted file');
  });

  test('esc pops one level: the draft, then the range, then the focus — never the panel', async () => {
    const { view, calls } = await previewFocus();
    view.handleInput('down');
    view.handleInput('tab');
    view.handleInput('down');
    view.handleInput('tab');
    for (const character of 'note') view.handleInput(character);
    assert.ok(previewBody(rowsOf(view)).join('\n').includes(commentLine('note^', LINES.length)));

    view.handleInput('escape');
    assert.equal(calls.close, 0, 'esc never closes the panel from the preview focus');
    let body = previewBody(rowsOf(view)).join('\n');
    assert.ok(!body.includes('note'), 'the first esc cancels the draft');
    assert.match(body, /▏ 3 gamma/, 'and the range is still chosen');

    view.handleInput('escape');
    body = previewBody(rowsOf(view)).join('\n');
    assert.ok(!body.includes('▏'), 'the second esc cancels the range');
    assert.equal(calls.close, 0);

    view.handleInput('escape');
    assert.equal(calls.close, 0, 'the third esc only leaves the focus');
    assert.ok(footerOf(rowsOf(view, 200)).includes('↑/↓ move'), 'the list legend is back');

    view.handleInput('escape');
    assert.equal(calls.close, 1, 'the fourth esc closes it');
  });
});

// S3/S4/S5/S6/S10: the preview focus answers a STORED fragment. `tab` inside one
// asks once before it deletes it — naming the fragment, and offering `enter delete`
// and `esc cancel` — the footer states `tab deselect` there and `tab select`
// everywhere else, `c` edits that fragment's comment, and while the end line of a
// new range is being chosen the focus never enters a stored fragment, so no fragment
// ever lands inside, on top of or across another.
describe('a stored fragment is deselected, edited and never nested (S3, S4, S5, S6, S10)', () => {
  const LINES = Array.from({ length: 12 }, (_, index) => `line ${String(index + 1).padStart(2, '0')}`);

  // A panel holding the fragment `1-2` with the comment `note`, its line focus
  // resting on the fragment's last line — the state S3 asks about.
  async function withStoredFragment(options: any = {}) {
    const mounted = await open({ loadPreview: async () => preview(LINES), ...options });
    mounted.view.handleInput('right');
    mounted.view.handleInput('tab');
    mounted.view.handleInput('down');
    mounted.view.handleInput('tab');
    for (const character of 'note') mounted.view.handleInput(character);
    mounted.view.handleInput('enter');
    return mounted;
  }

  test('S3: the footer reads tab deselect inside a stored fragment and tab select outside it', async () => {
    const { view } = await withStoredFragment();
    let footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('tab deselect'), footer);
    assert.ok(!footer.includes('tab select'), footer);

    view.handleInput('down'); // line 03 is outside the stored fragment
    footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('tab select'), footer);
    assert.ok(!footer.includes('tab deselect'), footer);

    view.handleInput('up');
    assert.ok(footerOf(rowsOf(view, 200)).includes('tab deselect'), 'and back inside it the key states deselection');
  });

  test('S5: tab inside it asks once, naming the fragment, and enter removes the range and its comment', async () => {
    const { view, calls } = await withStoredFragment();
    view.handleInput('tab');

    const asked = rowsOf(view);
    const body = previewBody(asked).join('\n');
    assert.ok(body.includes(commentLine('delete lines 1-2', LINES.length)), `the confirmation names the fragment: ${body}`);
    const footer = footerOf(asked, 200);
    assert.ok(footer.includes('enter delete'), footer);
    assert.ok(footer.includes('esc cancel'), footer);
    assert.ok(!footer.includes('tab select') && !footer.includes('↑/↓'), `the confirmation holds the legend: ${footer}`);
    assert.ok(body.includes(commentLine('note', LINES.length)), 'nothing goes before the reader answers');
    assert.match(infoCell(asked), /1 note/, 'and the count is unchanged');

    view.handleInput('enter');
    const after = rowsOf(view);
    const afterBody = previewBody(after).join('\n');
    assert.ok(!afterBody.includes('▏'), `the range and its comment are gone: ${afterBody}`);
    assert.ok(!infoCell(after).includes('note'), 'the note count is back to none');
    assert.equal(calls.close, 0, 'deleting a fragment never closes the panel');
    assert.deepEqual(calls.insert, [], 'and never sends anything');
    const back = footerOf(after, 200);
    assert.ok(back.includes('↑/↓ line') && back.includes('tab select'), `the preview legend is back: ${back}`);
  });

  test('S5: the confirmation holds the keyboard, so no other key moves or deletes anything', async () => {
    const { view } = await withStoredFragment();
    view.handleInput('tab');
    const asked = rowsOf(view);
    for (const key of ['tab', 'up', 'down', 'c', 'left', 'space', 'ctrl+o', 'backspace', 'x']) view.handleInput(key);
    assert.deepEqual(rowsOf(view), asked, 'one confirmation, and it waits for enter or esc');
  });

  test('S5: a one-line fragment is named as one line, not a range', async () => {
    const { view } = await open({ loadPreview: async () => preview(LINES) });
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab'); // the range 01-01, its comment input
    view.handleInput('enter'); // stored with no comment, the focus staying on line 01
    view.handleInput('tab');
    assert.ok(previewBody(rowsOf(view)).join('\n').includes(commentLine('delete line 1', LINES.length)));
  });

  test('S5: esc keeps the fragment and its comment, and cancels only the confirmation', async () => {
    const { view, calls } = await withStoredFragment();
    view.handleInput('tab');
    assert.match(previewBody(rowsOf(view)).join('\n'), /delete lines 1-2/);

    view.handleInput('escape');
    const rows = rowsOf(view);
    const body = previewBody(rows).join('\n');
    assert.ok(!body.includes('delete lines'), 'the confirmation is gone');
    assert.match(body, /▏  1 line 01/, 'the fragment is still stored');
    assert.ok(body.includes(commentLine('note', LINES.length)), 'with the comment it had');
    assert.match(infoCell(rows), /1 note/);
    assert.equal(calls.close, 0, 'esc cancels the confirmation, never the panel');
    assert.ok(footerOf(rows, 200).includes('tab deselect'), 'and the key names its action again');
  });

  test('S4: while the end line is chosen the focus stops on the line before a stored fragment', async () => {
    const theme = recordingTheme();
    const { view, calls } = await open({ theme, loadPreview: async () => preview(LINES) });
    view.handleInput('right');
    for (let step = 0; step < 6; step += 1) view.handleInput('down'); // line 07
    view.handleInput('tab'); // the range starts on line 07
    for (let step = 0; step < 3; step += 1) view.handleInput('down'); // its end is line 10
    view.handleInput('tab');
    view.handleInput('enter'); // the fragment 7-10 is stored, no comment

    for (let step = 0; step < 4; step += 1) view.handleInput('up'); // back to line 06
    theme.calls.length = 0;
    rowsOf(view);
    assert.ok(bandedOf(theme).includes('line 06'), 'the line focus sits just before the stored fragment');

    view.handleInput('tab'); // a new range starts on line 06
    view.handleInput('down'); // and moving into the stored fragment is refused
    theme.calls.length = 0;
    rowsOf(view);
    const banded = bandedOf(theme);
    assert.ok(banded.includes('line 06'), `the focus stays on line 06: ${banded.join(' | ')}`);
    assert.ok(!banded.includes('line 07'), 'and never enters the stored fragment');

    view.handleInput('tab'); // so the range that is stored is 6-6, before it
    view.handleInput('enter');
    const rows = rowsOf(view);
    const body = previewBody(rows).join('\n');
    assert.match(body, /▏  6 line 06/, body);
    assert.match(body, /▏  7 line 07/, body);
    assert.match(infoCell(rows), /2 notes/);

    // S10: the two stored fragments are disjoint and neither contains the other —
    // read from the payload the send carries, which is the panel's own count.
    view.handleInput('left');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{
      paths: ['brand-new.ts'],
      notes: [
        { path: 'brand-new.ts', start: 6, end: 6 },
        { path: 'brand-new.ts', start: 7, end: 10 },
      ],
    }], 'no fragment was created inside, on top of or across another');
  });

  test('S6: c edits the stored fragment comment, seeded with its text, and enter saves the edit', async () => {
    const { view, calls } = await withStoredFragment();
    view.handleInput('c');

    let footer = footerOf(rowsOf(view, 200));
    assert.ok(footer.includes('enter save'), footer);
    assert.ok(footer.includes('esc cancel'), footer);
    assert.ok(
      previewBody(rowsOf(view)).join('\n').includes(commentLine('note^', LINES.length)),
      'the draft is seeded with the comment it holds',
    );

    view.handleInput('d');
    view.handleInput('enter');
    const body = previewBody(rowsOf(view)).join('\n');
    assert.ok(body.includes(commentLine('noted', LINES.length)), `the edit is stored: ${body}`);
    assert.ok(!body.includes('^'), 'and the draft is closed');
    assert.match(infoCell(rowsOf(view)), /1 note/, 'an edit never stores a second note');

    view.handleInput('left');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{
      paths: ['brand-new.ts'],
      notes: [{ path: 'brand-new.ts', start: 1, end: 2, comment: 'noted' }],
    }]);
  });

  test('S6: a comment that is empty or only spaces is refused, and the fragment keeps the one it had', async () => {
    const { view, calls } = await withStoredFragment();

    view.handleInput('c');
    for (let step = 0; step < 4; step += 1) view.handleInput('backspace'); // now empty
    for (const character of '   ') view.handleInput(character); // and now only spaces
    view.handleInput('enter');
    let body = previewBody(rowsOf(view)).join('\n');
    assert.ok(!body.includes('^'), 'the refused draft closes');
    assert.ok(body.includes(commentLine('note', LINES.length)), `the fragment keeps the comment it had: ${body}`);
    assert.match(infoCell(rowsOf(view)), /1 note/, 'and nothing new is stored');

    view.handleInput('c');
    for (let step = 0; step < 4; step += 1) view.handleInput('backspace'); // empty
    view.handleInput('enter');
    body = previewBody(rowsOf(view)).join('\n');
    assert.ok(body.includes(commentLine('note', LINES.length)), 'an empty comment is refused the same way');

    view.handleInput('left');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{
      paths: ['brand-new.ts'],
      notes: [{ path: 'brand-new.ts', start: 1, end: 2, comment: 'note' }],
    }], 'the stored comment is exactly the one it kept');
  });

  test('S6: c is inert where the line focus is not inside a stored fragment', async () => {
    const { view } = await withStoredFragment();
    view.handleInput('down'); // line 03
    const before = rowsOf(view);
    view.handleInput('c');
    assert.deepEqual(rowsOf(view), before, 'there is no comment to edit there');
    assert.ok(footerOf(rowsOf(view, 200)).includes('↑/↓ line'), 'and no save is offered');
  });

  test('PRESERVE: in the list focus c is still a query character and tab still marks the file', async () => {
    const { view, calls } = await open({ loadPreview: async () => preview(LINES) });
    view.handleInput('c');
    assert.ok(rowsOf(view)[SEARCH_ROW].includes('c'), 'the list focus still types into the query');
    view.handleInput('ctrl+u');
    view.handleInput('tab');
    assert.match(listCell(rowsOf(view), 'brand-new.ts'), /▏/, 'and tab still marks the highlighted file');
    assert.deepEqual(calls.insert, []);
  });
});

// S12/S13: a comment never reads as one more line of code. Its body paints inside a
// rounded box whose whole frame wears the FRAGMENT role — the one the `▏` mark wears,
// never the pane's light `border` and never the accent — the
// whole body italic in the comment's own role, wrapped and capped at ten rows with an
// ellipsis. The draft refuses the character past the 600 a stored comment can hold, and
// a theme that cannot do italic degrades to the role's plain text over a whole row.
describe('a comment paints as a block of prose (S12, S13)', () => {
  const LINES = ['alpha', 'beta', 'gamma', 'delta'];
  const total = LINES.length;

  /** A panel whose focused file holds the fragment 1-2 with `text` as its comment. */
  async function withComment(text, options: any = {}) {
    const mounted = await open({ loadPreview: async () => preview(LINES), ...options });
    mounted.view.handleInput('right');
    mounted.view.handleInput('tab');
    mounted.view.handleInput('down');
    mounted.view.handleInput('tab');
    for (const character of text) mounted.view.handleInput(character);
    mounted.view.handleInput('enter');
    return mounted;
  }

  test('S12: the stored comment paints in a rounded box where its row has always sat', async () => {
    const { view } = await withComment('check this');
    const lines = previewBody(rowsOf(view));
    const last = lines.findIndex((line) => line.includes('beta'));

    assert.equal(lines[last + 1], commentTop(total), 'the block opens right under the fragment last line');
    assert.equal(lines[last + 2], commentLine('check this', total), 'its body wraps inside it');
    assert.equal(lines[last + 3], commentBottom(total), 'and it closes');
    for (const line of lines) assert.equal(line.length, paneWidths().preview, 'every row keeps the pane width');
  });

  test('S12/S13: the frame wears the fragment role and the whole body is italic', async () => {
    const theme = recordingTheme();
    const { view } = await withComment('check this', { theme });
    theme.calls.length = 0;
    rowsOf(view);

    // The comment block's own top rule — one cell, corner to corner, which the pane's
    // box never paints as a single cell — wears the FRAGMENT role, never `border`.
    const rule = theme.calls.find((call) => call.text.startsWith('\u256d') && call.text.endsWith('\u256e'));
    assert.ok(rule, 'the block rule is painted');
    assert.equal(rule.role, FRAGMENT_MARK_ROLE, 'the block frame wears the fragment role');
    assert.notEqual(rule.role, 'border', 'never the pane frame\u2019s light border role');
    assert.notEqual(rule.role, 'accent', 'never the accent a key or a selection owns');
    assert.equal(theme.calls.some((call) => call.role === 'mdCode'), false, 'and never a code role');
    assert.ok(
      theme.calls.some((call) => call.role === 'muted' && strip(call.text).includes('check this')),
      'the body keeps the comment role',
    );
    const italic = theme.calls.find((call) => call.role === 'italic' && strip(call.text).includes('check this'));
    assert.ok(italic, 'and the whole body is italic');
    assert.equal(italic.text.startsWith(' '), true, 'the padding is inside the italic run, so no cell of the body is left plain');
    assert.equal(italic.text.trimEnd().endsWith('this'), true);
  });

  test('S13: a theme that cannot do italic degrades to the role’s plain text, never a broken row', async () => {
    const noItalic = {
      fg: (role, text) => `\x1b[${ROLE_SGR[role] ?? 95}m${text}\x1b[0m`,
      bold: (text) => String(text),
      bg: (_role, text) => String(text),
    };
    const { view } = await withComment('check this', { theme: noItalic });
    const rows = view.render(WIDTH);

    assert.equal(rows.some((row) => row.includes('\x1b[3m')), false, 'no italic sequence is invented');
    const bodyRow = rows[rowOf(rows.map(strip), commentLine('check this', total))];
    assert.equal(
      sgrAt(bodyRow, 'check'),
      `\x1b[${ROLE_SGR.muted}m`,
      'the role still paints the body, exactly as it would a plain text cell',
    );
    for (const row of rows) assert.equal(strip(row).length, WIDTH, 'and every row keeps its exact width');
  });

  test('S12: the draft refuses characters past 600, which is what a comment can hold', async () => {
    const { view, calls } = await open({ loadPreview: async () => preview(LINES) });
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    for (let at = 0; at < 600; at += 1) view.handleInput('a');
    view.handleInput('Z'); // one past the cap: refused, so it never reaches the pane or the note
    const painted = previewBody(rowsOf(view)).join('\n');
    assert.ok(!painted.includes('Z'), `the refused character never reaches the draft: ${painted}`);
    view.handleInput('enter');
    view.handleInput('left');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{
      paths: ['brand-new.ts'],
      notes: [{ path: 'brand-new.ts', start: 1, end: 1, comment: 'a'.repeat(600) }],
    }], 'the stored comment holds exactly the 600 the draft accepts');
  });

  test('S12: a 600-character comment paints past the old four rows and elides only at the cap', async () => {
    const { view } = await withComment('a'.repeat(600));
    const lines = previewBody(rowsOf(view));
    const top = lines.findIndex((line) => line === commentTop(total));

    assert.ok(top > 0, `the block paints: ${lines.join('\n')}`);
    // The card's pane has room for seven body rows here; the point is that the
    // old four-row cap no longer elides them.
    const bodies = lines.slice(top + 1).filter((line) => line.includes('\u2502 aaa'));
    assert.ok(bodies.length > 4, `more than four body rows paint: ${lines.join('\n')}`);
    for (const body of bodies) {
      assert.equal(body.length, paneWidths().preview, 'each exactly the pane width');
      assert.ok(!body.includes('\u2026'), `no row is elided before the pane runs out: ${body}`);
    }
  });

  test('S12: the extra rows keep the pane scroll limit and the last full page', async () => {
    const long = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
    const { view } = await open({ loadPreview: async () => preview(long) });
    view.handleInput('right');
    for (let step = 0; step < 29; step += 1) view.handleInput('down'); // line 30
    view.handleInput('tab');
    view.handleInput('tab');
    for (const character of 'note') view.handleInput(character);
    view.handleInput('enter');
    view.handleInput('left');
    rowsOf(view); // one paint, so the pane knows the scroll limit the block gave it
    view.handleInput('ctrl+end');

    const lines = previewBody(rowsOf(view));
    const bottom = lines.findIndex((line) => line === commentBottom(30));
    assert.ok(bottom > 0, `the last page reaches the block: ${lines.join('\n')}`);
    assert.equal(lines[bottom - 1], commentLine('note', 30), 'with its body above the bottom rule');
    assert.equal(lines[bottom - 2], commentTop(30), 'and the top rule above that');
    assert.equal(lines[BODY_ROWS - 1].startsWith('\u2570'), true, 'and the pane closes under it');
    assert.equal(bottom, BODY_ROWS - 2, 'the block is complete on the last full page');
  });

  test('PRESERVE: a fragment with no comment paints no block, and the pane keeps its lines', async () => {
    const { view } = await open({ loadPreview: async () => preview(LINES) });
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter');

    const body = previewBody(rowsOf(view)).join('\n');
    assert.ok(!body.includes('\u256d'), 'an empty comment paints no block');
    assert.match(body, /▏ 1 alpha/);
  });
});

// S5/S11: a file that holds a stored fragment is marked in the LIST, in the cell a
// Tab mark uses, painted in the FRAGMENT_MARK_ROLE the preview paints its margin
// with — a different role, never a different glyph.
describe('a file holding a fragment is marked in the list (S5, S11)', () => {
  test('its idle marker cell wears the fragment role, and the Tab mark keeps the accent', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme, loadPreview: async (path) => preview([path, 'second']) });
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter');
    view.handleInput('left');
    view.handleInput('down');
    let rows = rowsOf(view);
    let idle = view.render(WIDTH)[rowOf(rows, 'brand-new.ts')];
    assert.ok(strip(idle).includes(SELECTION_MARK), 'the noted file is marked in the list');
    assert.equal(
      sgrAt(idle, SELECTION_MARK),
      `\x1b[${ROLE_SGR[FRAGMENT_MARK_ROLE]}m`,
      `the note mark wears FRAGMENT_MARK_ROLE (${FRAGMENT_MARK_ROLE})`,
    );

    view.handleInput('tab'); // the Tab mark on the row under the cursor
    view.handleInput('down');
    rows = rowsOf(view);
    idle = view.render(WIDTH)[rowOf(rows, 'cursor.ts')];
    assert.equal(
      sgrAt(idle, SELECTION_MARK),
      `\x1b[${ROLE_SGR.accent}m`,
      'S26: a Tab-marked file keeps the accent role',
    );
    assert.notEqual(ROLE_SGR[FRAGMENT_MARK_ROLE], ROLE_SGR.accent, 'the two marks are two roles');
  });

  // S11 supersedes the earlier reading of S8 that a whole-file comment survives a
  // file's first fragment: a file holds ONE selection mode, so the fragment takes
  // the whole-file note — and the comment it carried — with it.
  test('S11: the first fragment replaces the whole-file mark and drops the whole-file note with its comment', async () => {
    const { view, calls } = await open({ loadPreview: async (path) => preview([path, 'second']) });
    view.handleInput('tab'); // Tab marks the highlighted file whole
    view.handleInput('ctrl+n'); // the whole-file comment the mark allows
    for (const character of 'noted') view.handleInput(character);
    view.handleInput('enter');
    assert.match(infoCell(rowsOf(view)), /\(1\) · 1 note/, 'the whole-file note is the only note stored');

    view.handleInput('tab'); // line 1 starts a fragment
    view.handleInput('tab'); // and asks for its comment
    view.handleInput('enter'); // the range alone is stored
    view.handleInput('left');

    const rows = rowsOf(view);
    assert.match(
      infoCell(rows),
      /\(1\) · 1 note/,
      'S2: the whole-file note is gone, and the fragment is the file the send carries',
    );
    const body = previewBody(rows).join('\n');
    assert.ok(!body.includes('noted'), `the whole-file comment went with its note: ${body}`);
    assert.match(body, /▏ 1 brand-new\.ts/, 'the fragment is what the pane marks');

    // S3/S11: taking the fragments away leaves the file with neither a fragment nor
    // a comment, so it stops being marked — the list row asks before it drops them.
    view.handleInput('tab');
    view.handleInput('enter');
    const after = rowsOf(view);
    assert.ok(!infoCell(after).includes('note'), `no note is left to count: ${infoCell(after)}`);
    assert.ok(!listCell(after, 'brand-new.ts').includes(SELECTION_MARK), 'and the row is no longer marked');
    assert.ok(!previewBody(after).join('\n').includes('▏'), 'the pane holds nothing either');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [], 'S7: with nothing marked there is nothing to send');
  });

  test('the note belongs to its file: another focused file paints neither the mark nor the comment', async () => {
    const { view } = await open({ loadPreview: async (path) => preview([`first ${path}`, 'second']) });
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    for (const character of 'only here') view.handleInput(character);
    view.handleInput('enter');
    view.handleInput('left');
    view.handleInput('down');
    rowsOf(view);
    await tick();
    const body = previewBody(rowsOf(view)).join('\n');
    assert.ok(!body.includes('▏'), 'another file paints no fragment mark');
    assert.ok(!body.includes('only here'), 'and no comment');
    assert.ok(!bodyText(rowsOf(view)).includes('only here'));
  });
});

// S11: a file holds ONE selection mode at a time — the whole file, with at most
// its own one comment, or fragments with their comments. Neither direction can
// leave a file in both, and the whole-file note key belongs to the whole-file mode
// alone.
describe('one selection mode per file (S11)', () => {
  const panel = (options: any = {}) => open({
    ...options,
    loadPreview: options.loadPreview === undefined
      ? async (path) => preview([`${path} one`, `${path} two`])
      : options.loadPreview,
  });

  test('S11: a fragments-only file is neither offered nor given a whole-file note', async () => {
    const { view, calls } = await panel({ theme: recordingTheme() });
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter'); // the fragment on line 1, with no comment
    view.handleInput('left');

    const before = rowsOf(view);
    const renders = calls.render;
    view.handleInput('ctrl+n');
    assert.deepEqual(rowsOf(view), before, 'the whole-file key stores nothing on a fragments-only file');
    assert.equal(calls.render, renders, 'and nothing repaints, because there is no note to open');
    assert.ok(!previewBody(rowsOf(view)).join('\n').includes('^'), 'no whole-file input is painted');
    assert.ok(footerOf(rowsOf(view, 200)).includes('tab deselect'), 'its tab key still states the action it has');

    // S3/S11: taking the whole file is the way back to the whole-file mode, and it
    // clears the fragments it held — after the row asks.
    view.handleInput('tab'); // the row asks
    view.handleInput('enter'); // the fragments go
    view.handleInput('tab'); // and the file is marked whole
    assert.match(infoCell(rowsOf(view)), /\(1\)/, 'the file is a whole-file mark again');
    view.handleInput('down'); // the marked row is idle now, so no focus band covers it
    assert.equal(
      sgrAt(view.render(WIDTH)[rowOf(rowsOf(view), 'brand-new.ts')], 'brand-new.ts'),
      `\x1b[${ROLE_SGR.accent}m`,
      'the row reads in the key role, not the fragment one',
    );
    view.handleInput('up');
    view.handleInput('ctrl+n');
    assert.ok(footerOf(rowsOf(view, 200)).includes('enter save'), 'and the whole-file note is offered again');
  });

  test('S11: deleting the last fragment of a file that held a whole-file note leaves no note at all', async () => {
    const { view, calls } = await panel();
    view.handleInput('tab'); // the whole-file mark
    view.handleInput('ctrl+n');
    for (const character of 'global') view.handleInput(character);
    view.handleInput('enter');
    view.handleInput('tab'); // line 1 starts a fragment
    view.handleInput('tab'); // and asks for its comment
    view.handleInput('enter'); // stored with no comment, dropping the note above it
    assert.match(previewBody(rowsOf(view)).join('\n'), /▏ 1 brand-new\.ts/, 'the fragment is stored');

    view.handleInput('tab'); // the line focus rests inside that fragment
    assert.ok(previewBody(rowsOf(view)).join('\n').includes(commentLine('delete line 1', 2)), 'so tab asks for it');
    view.handleInput('enter');
    const rows = rowsOf(view);
    assert.ok(!previewBody(rows).join('\n').includes('▏'), 'the file holds neither a comment nor a fragment');
    assert.ok(!infoCell(rows).includes('note'), `so nothing is counted: ${infoCell(rows)}`);
    view.handleInput('left');
    assert.ok(!listCell(rowsOf(view), 'brand-new.ts').includes(SELECTION_MARK), 'and the row stops being marked');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [], 'S7: with nothing left to carry there is nothing to send');
  });
});

// S1/S2/S7/S8/S9: the LIST answers a fragments-only row. It paints the whole row
// — marker, name and path — in the fragment role, its first fragment replaces a
// whole-file mark, `tab` on it drops every fragment it holds, and the footer states
// what the focused row allows.
describe('the fragments-only row in the list (S1, S2, S7, S8, S9)', () => {
  const panel = (options: any = {}) => open({
    ...options,
    loadPreview: options.loadPreview === undefined
      ? async (path) => preview([`${path} one`, `${path} two`])
      : options.loadPreview,
  });

  test('S1: a file whose only marks are fragments paints its marker, name and path in the fragment role', async () => {
    const theme = recordingTheme();
    const entries = [
      { path: 'aaa/only.ts', state: 'clean' },
      { path: 'other.ts', state: 'clean' },
    ];
    const { view } = await panel({ theme, entries });
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter');
    view.handleInput('left');
    view.handleInput('down'); // the noted row is idle now

    const rows = rowsOf(view);
    const row = view.render(WIDTH)[rowOf(rows, 'only.ts')];
    assert.ok(!strip(row).includes(CURSOR_MARK), 'the row under test is not the focused one');
    const role = `\x1b[${ROLE_SGR[FRAGMENT_MARK_ROLE]}m`;
    assert.equal(sgrAt(row, SELECTION_MARK), role, 'the marker keeps its fragment role');
    assert.equal(sgrAt(row, 'only.ts'), role, 'the name wears the fragment role');
    assert.equal(sgrAt(row, 'aaa'), role, 'and so does the trailing path');
  });

  test('S2: the first fragment swaps the whole-file row to the fragment role, and the send carries the fragment alone', async () => {
    const theme = recordingTheme();
    const { view, calls } = await panel({ theme });
    view.handleInput('tab'); // the whole-file mark
    view.handleInput('down'); // the marked row is idle now
    assert.equal(
      sgrAt(view.render(WIDTH)[rowOf(rowsOf(view), 'brand-new.ts')], 'brand-new.ts'),
      `\x1b[${ROLE_SGR.accent}m`,
      'a fully selected row reads in the key role',
    );
    view.handleInput('up');
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    for (const character of 'frag') view.handleInput(character);
    view.handleInput('enter');
    view.handleInput('left');
    view.handleInput('down'); // the fragments-only row is idle now

    const rows = rowsOf(view);
    assert.match(
      infoCell(rows),
      /\(1\) · 1 note/,
      'S2: the whole-file mark is replaced on that same paint, and the fragment keeps its file counted',
    );
    assert.equal(
      sgrAt(view.render(WIDTH)[rowOf(rows, 'brand-new.ts')], 'brand-new.ts'),
      `\x1b[${ROLE_SGR[FRAGMENT_MARK_ROLE]}m`,
      'the row switched to the fragment role',
    );
    view.handleInput('up');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{
      paths: ['brand-new.ts'],
      notes: [{ path: 'brand-new.ts', start: 1, end: 1, comment: 'frag' }],
    }], 'the payload carries the fragment alone');
  });

  test('S9: the tab legend reads deselect on a marked row and select on an unmarked one', async () => {
    const { view } = await open();
    assert.ok(footerOf(rowsOf(view, 200)).includes('tab select'), 'the highlighted file is unmarked');
    view.handleInput('tab');
    assert.ok(footerOf(rowsOf(view, 200)).includes('tab deselect'), 'the file is marked');
    view.handleInput('tab');
    assert.ok(footerOf(rowsOf(view, 200)).includes('tab select'), 'and unmarked again');
  });

  test('S7/S9: a fragments-only row offers no ctrl+n note and still reads tab deselect', async () => {
    const { view } = await panel();
    assert.ok(!footerOf(rowsOf(view, 200)).includes('ctrl+n note'), 'an unselected file offers no whole-file note');
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter');
    view.handleInput('left');
    const footer = footerOf(rowsOf(view, 200));
    assert.ok(!footer.includes('ctrl+n note'), `a fragments-only file never offers the whole-file note: ${footer}`);
    assert.ok(footer.includes('tab deselect'), `its tab key states the action it has: ${footer}`);
  });

  test('S7: ctrl+n note is named only while the focused row is a fully selected file', async () => {
    const { view } = await open();
    assert.ok(!footerOf(rowsOf(view, 200)).includes('ctrl+n note'), 'the unselected highlighted file offers no note');
    view.handleInput('tab');
    assert.ok(footerOf(rowsOf(view, 200)).includes('ctrl+n note'), 'the fully selected file does');
    view.handleInput('down'); // an unselected file
    assert.ok(!footerOf(rowsOf(view, 200)).includes('ctrl+n note'), 'an unselected file does not');
    view.handleInput('ctrl+o'); // tree, every group collapsed
    view.handleInput('home'); // the first group row
    assert.ok(!footerOf(rowsOf(view, 200)).includes('ctrl+n note'), 'a group row does not');
  });
});

// S9: everything the reader marks is ephemeral. It lives in the view's own closure,
// so a panel closed without sending loses it and a fresh panel starts clean.
describe('the notes are ephemeral (S9)', () => {
  test('closing without sending drops every note, and a fresh view paints none', async () => {
    const { view, calls } = await open({ loadPreview: async () => preview(['alpha', 'beta']) });
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    for (const character of 'gone') view.handleInput(character);
    view.handleInput('enter');
    assert.ok(previewBody(rowsOf(view)).join('\n').includes(commentLine('gone', 2)), 'the note is stored while the panel is open');
    view.handleInput('left');
    view.handleInput('escape');
    assert.equal(calls.close, 1);
    assert.deepEqual(calls.insert, [], 'a panel closed without sending carries nothing out');

    const fresh = await open({ loadPreview: async () => preview(['alpha', 'beta']) });
    const body = previewBody(rowsOf(fresh.view)).join('\n');
    assert.ok(!body.includes('▏'), 'no fragment survives in the pane');
    assert.ok(!body.includes('gone'), 'and no comment either');
    assert.ok(!bodyText(rowsOf(fresh.view)).includes(SELECTION_MARK), 'the list paints no note mark');
    fresh.view.handleInput('tab'); // S7: only a mark reaches the sender
    fresh.view.handleInput('enter');
    assert.deepEqual(fresh.calls.insert, [{ paths: ['brand-new.ts'], notes: [] }], 'and the send carries the plain selection');
  });
});

// S6: `ctrl+n` comments the whole-file mark under the cursor — and only that, because
// a fragment is the only way to comment part of a file.
describe('a whole-file note comments the marked file (S6)', () => {
  const panel = () => open({ loadPreview: async () => preview(['alpha', 'beta']) });

  test('ctrl+n is inert on a group row and on a file no Tab mark covers', async () => {
    const { view, calls } = await panel();
    const renders = calls.render;
    const before = rowsOf(view);
    view.handleInput('ctrl+n');
    assert.deepEqual(rowsOf(view), before, 'an unmarked file takes no whole-file comment');
    assert.equal(calls.render, renders, 'and nothing repaints');

    view.handleInput('ctrl+o'); // tree, every group collapsed
    view.handleInput('home'); // the src group row
    assert.equal(selectedName(rowsOf(view)), 'src');
    const group = rowsOf(view);
    view.handleInput('ctrl+n');
    assert.deepEqual(rowsOf(view), group, 'a group row holds no file to comment');
  });

  test('it opens the input above line 1, moves the focus into it, and enter stores the note', async () => {
    const { view, calls } = await panel();
    view.handleInput('tab'); // the highlighted file is Tab-marked whole
    view.handleInput('ctrl+n');
    const opened = previewBody(rowsOf(view));
    assert.equal(opened[0], commentTop(2), 'the block opens above the first line');
    assert.equal(opened[1], commentLine('^', 2), 'and the input paints inside it');
    assert.ok(footerOf(rowsOf(view, 200)).includes('enter save'), 'the focus moved into the input');

    for (const character of 'whole file') view.handleInput(character);
    assert.ok(previewBody(rowsOf(view)).join('\n').includes(commentLine('whole file^', 2)));
    assert.ok(rowsOf(view)[SEARCH_ROW].includes('Search'), 'the characters never reach the query');
    view.handleInput('enter');

    const rows = rowsOf(view);
    const body = previewBody(rows).join('\n');
    assert.ok(body.includes(commentLine('whole file', 2)), 'the stored note paints above line 1');
    assert.ok(!body.includes('^'), 'the input is closed');
    assert.match(body, /│  1 alpha/, 'and the file still starts on its own line');
    assert.deepEqual(calls.insert, [], 'storing a note sends nothing');
    assert.equal(calls.close, 0);
    assert.match(listCell(rows, 'brand-new.ts'), /^▸▏ brand-new\.ts/, 'the file keeps its Tab mark in that cell');
    assert.match(infoCell(rows), /· 1 note/, 'the info row counts the note in the singular');
  });

  test('an empty draft saves nothing at all — no note, no count — and just closes', async () => {
    const { view } = await panel();
    view.handleInput('tab');
    view.handleInput('ctrl+n');
    view.handleInput('enter');
    const rows = rowsOf(view);
    assert.ok(!previewBody(rows).join('\n').includes('▏'), 'no comment is stored');
    assert.ok(footerOf(rows, 200).includes('esc back'), 'the draft closed and the preview focus stayed');
    assert.ok(!infoCell(rows).includes('notes'), infoCell(rows));
    view.handleInput('left');
    view.handleInput('tab'); // the Tab mark was the only mark to begin with
    assert.ok(!listCell(rowsOf(view), 'brand-new.ts').includes(SELECTION_MARK));
  });

  test('esc cancels the whole-file draft without storing it', async () => {
    const { view, calls } = await panel();
    view.handleInput('tab');
    view.handleInput('ctrl+n');
    for (const character of 'never mind') view.handleInput(character);
    view.handleInput('escape');
    assert.ok(!previewBody(rowsOf(view)).join('\n').includes('never mind'), 'the draft is cancelled');
    assert.ok(footerOf(rowsOf(view, 200)).includes('esc back'), 'and the empty range level below it');
    assert.equal(calls.close, 0);
  });
});

// S7/C-C/D3: ONE object leaves the panel — the paths in the list order today's send
// uses plus every path that holds a note, and the notes ascending by that order and
// then by their start line. A send with no note at all carries an empty list, which is
// what keeps today's `formatFileInsertion` text exactly.
describe('the send payload carries the notes (S7, C-C, D3)', () => {
  const ENTRIES = ['a.ts', 'b.ts', 'c.ts'].map((path) => ({ path, state: 'clean' }));
  const LINES = ['one', 'two', 'three', 'four'];
  const notedPanel = () => open({ entries: ENTRIES, loadPreview: async () => preview(LINES) });

  test('a noted file with no Tab mark is listed, not selected, and carries its note', async () => {
    const { view, calls } = await notedPanel();
    view.handleInput('down'); // b.ts, never Tab-marked
    rowsOf(view);
    await tick();
    view.handleInput('right');
    view.handleInput('down'); // line 2
    view.handleInput('tab');
    view.handleInput('down'); // line 3
    view.handleInput('tab'); // the comment input for 2-3
    for (const character of 'second') view.handleInput(character);
    view.handleInput('enter');
    view.handleInput('left');
    assert.match(infoCell(rowsOf(view)), /\(1\)/, 'S2: choosing a fragment never marks the file whole, and it is counted all the same');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{
      paths: ['b.ts'],
      notes: [{ path: 'b.ts', start: 2, end: 3, comment: 'second' }],
    }], 'the file is listed for its note alone');
    assert.equal(calls.close, 1);
  });

  test('the payload keeps list order, and a file fragments ascending by start line', async () => {
    const { view, calls } = await notedPanel();
    view.handleInput('down');
    view.handleInput('down'); // c.ts
    rowsOf(view);
    await tick();
    view.handleInput('tab'); // Tab mark: the whole-file note requires it
    view.handleInput('ctrl+n');
    for (const character of 'all of it') view.handleInput(character);
    view.handleInput('enter');
    // S11: a file holds ONE mode, so the fragments go on another file — `b.ts`,
    // listed before `c.ts`, which is what the payload order below reads.
    view.handleInput('left'); // ctrl+n left the focus in the note's input
    view.handleInput('up'); // b.ts
    rowsOf(view);
    await tick();
    view.handleInput('right');
    view.handleInput('down');
    view.handleInput('down'); // line 3
    view.handleInput('tab');
    view.handleInput('down'); // line 4, the range 3-4
    view.handleInput('tab');
    for (const character of 'later') view.handleInput(character);
    view.handleInput('enter');
    // S10: a second fragment never lands on the first one's lines — `tab` there asks
    // to delete it (S3/S5) — so the ascending pair is taken ABOVE it instead.
    for (let step = 0; step < 3; step += 1) view.handleInput('up'); // line 1
    view.handleInput('tab');
    view.handleInput('tab'); // a second fragment, 1-1
    for (const character of 'first') view.handleInput(character);
    view.handleInput('enter');
    view.handleInput('left');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{
      paths: ['b.ts', 'c.ts'],
      notes: [
        { path: 'b.ts', start: 1, end: 1, comment: 'first' },
        { path: 'b.ts', start: 3, end: 4, comment: 'later' },
        { path: 'c.ts', comment: 'all of it' },
      ],
    }], 'the paths in list order, then each file\u2019s notes with its fragments by start line');
    assert.equal(calls.close, 1);
  });

  test('an empty fragment comment still lists the range, with no comment key', async () => {
    const { view, calls } = await notedPanel();
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter'); // nothing was typed
    view.handleInput('left');
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [{
      paths: ['a.ts'],
      notes: [{ path: 'a.ts', start: 1, end: 1 }],
    }]);
  });
});

// S4/S5/S10: the preview marks what the focused file ADDS against the comparison
// the footer names — the same read the badges are measured from — by painting that
// line's WHOLE row in the addition role (S1): its `+` cell, its number and its code,
// the line painted as plain text — and asks for those ranges beside the preview it
// caches them with. No cell of the pane wears an addition background.
describe('the preview paints the added lines by their number (S4, S5, S10)', () => {
  const ADDED = 'toolDiffAdded';
  const addedNumbers = (theme) => theme.calls
    .filter((call) => call.role === ADDED)
    .map((call) => strip(call.text))
    .filter((text) => text.startsWith('+'))
    .join('');

  test('a changed focused file asks for its ranges and paints them as a band', async () => {
    const theme = recordingTheme();
    const reads = [];
    const { view } = await open({
      theme,
      scope: { ...SCOPE, detail: { comparison: 'main', ahead: 0, behind: 0 } },
      loadPreview: async (path) => preview([`first ${path}`, 'second']),
      loadAddedRanges: async (path) => {
        reads.push(path);
        return { ok: true, ranges: [{ start: 1, count: 1 }] };
      },
    });

    // The focused row is `new` against main, so every line it holds is added and
    // no patch is read for it at all (an untracked file has no diff to read).
    assert.deepEqual(reads, [], 'a new file is added whole, so nothing is diffed for it');
    theme.calls.length = 0;
    let rows = rowsOf(view);
    assert.equal(
      addedNumbers(theme),
      '+1+2',
      'every line of a new file paints the `+` beside its number in the addition role',
    );
    assert.deepEqual(
      theme.calls.filter((call) => call.role === `bg:${ADDED}`),
      [],
      'and no cell wears the addition as a background',
    );

    view.handleInput('down'); // the modified file
    rowsOf(view);
    await tick();
    assert.deepEqual(reads, ['src/cursor.ts'], 'the changed file asks for its own ranges, once per open');

    theme.calls.length = 0;
    rows = rowsOf(view);
    assert.equal(
      addedNumbers(theme),
      '+1',
      'only the line the comparison added paints its `+` and its number',
    );
    assert.deepEqual(
      theme.calls
        .filter((call) => strip(call.text).startsWith(' first src/cursor.ts'))
        .map((call) => call.role),
      [ADDED],
      'and the line\'s own body wears the addition role too, never its neutral text paint',
    );
  });

  test('a clean focused file asks for no ranges and paints no band', async () => {
    const theme = recordingTheme();
    const reads = [];
    const { view } = await open({
      theme,
      scope: { ...SCOPE, detail: { comparison: 'main' } },
      loadAddedRanges: async (path) => {
        reads.push(path);
        return { ok: true, ranges: [{ start: 1, count: 1 }] };
      },
    });

    view.handleInput('down'); // the modified file
    rowsOf(view);
    await tick();
    view.handleInput('down'); // the clean file
    rowsOf(view);
    await tick();

    assert.deepEqual(reads, ['src/cursor.ts'], 'a clean file adds nothing, so it is never diffed');
    theme.calls.length = 0;
    const rows = rowsOf(view);
    assert.equal(addedNumbers(theme), '', 'a clean file paints no number in the addition role');
    assert.ok(bodyText(rows).includes('preview of README.md'), 'its preview still lands');
  });

  test('no comparison to read means no band and no error row', async () => {
    const theme = recordingTheme();
    const reads = [];
    const { view } = await open({
      theme,
      // No `detail.comparison`: the panel has nothing to measure the change against.
      loadAddedRanges: async (path) => {
        reads.push(path);
        return { ok: true, ranges: [{ start: 1, count: 1 }] };
      },
    });

    view.handleInput('down'); // the modified file
    rowsOf(view);
    await tick();

    assert.deepEqual(reads, [], 'with no comparison there is nothing to read');
    theme.calls.length = 0;
    const rows = rowsOf(view);
    assert.equal(addedNumbers(theme), '', 'no comparison paints no number in the addition role');
    assert.ok(bodyText(rows).includes('preview of src/cursor.ts'), 'the preview still lands');
    assert.ok(!bodyText(rows).includes('Cannot'), 'and no error row is painted for it');
    assert.equal(rows.length, CARD_HEIGHT, 'the card keeps its height');
  });
});

// S4: a stored fragment paints NO band. The pane's only background is the focus band, so a
// covered row is a `▏` in the mark's FOREGROUND role and nothing else, and the pane asks
// `theme.bg` for no fragment token at all — there is no band for a theme to refuse.
describe('a stored fragment marks its row and paints no band (S4)', () => {
  const LINES = ['alpha', 'beta', 'gamma', 'delta'];

  /** A panel whose focused file holds one stored fragment on line 1, the list focused. */
  async function withFragment(options: any = {}) {
    const mounted = await open({ loadPreview: async () => preview(LINES), ...options });
    mounted.view.handleInput('right');
    mounted.view.handleInput('tab'); // line 1 starts a fragment
    mounted.view.handleInput('tab'); // and asks for its comment
    mounted.view.handleInput('enter'); // stored with no comment
    mounted.view.handleInput('left'); // the list focus, so no focus band shadows the fragment
    return mounted;
  }

  test('S4: a covered row asks no background role at all', async () => {
    const theme = platformTheme();
    const { view } = await withFragment({ theme });

    theme.calls.length = 0;
    theme.bgCalls.length = 0;
    const painted = view.render(WIDTH);

    assert.deepEqual(
      theme.bgCalls.filter((role) => role !== 'selectedBg'),
      [],
      'a stored fragment asks the platform for no background beyond the focus band',
    );
    assert.deepEqual(
      theme.calls.filter((call) => call.role.startsWith('bg:') && strip(call.text).includes('alpha')),
      [],
      'so no cell of the covered row is painted over anything',
    );
    assert.equal(
      previewBody(painted.map(strip)).filter((row) => row.includes('▏')).length,
      1,
      'and its mark is all the covered row adds',
    );
    for (const row of painted) assert.equal(helpers.visibleWidth(row), WIDTH, 'and every row keeps its width');
  });

  test('S4/S13: a theme whose band would throw is never asked, so the row paints plain', async () => {
    const theme = {
      fg: (role, text) => `\x1b[${ROLE_SGR[role] ?? 95}m${text}\x1b[0m`,
      bold: (text) => String(text),
      italic: (text) => String(text),
      bg() {
        throw new Error('Unknown theme color: customMessageBg');
      },
    };
    const { view } = await withFragment({ theme });

    let rows = [];
    assert.doesNotThrow(() => {
      rows = view.render(WIDTH);
    }, 'a stored fragment never asks a band, so nothing throws');
    const covered = rows[rowOf(rows.map(strip), 'alpha')];
    assert.ok(covered.includes('alpha'), 'the row keeps its text');
    assert.ok(covered.includes('▏'), 'and its mark');
    assert.equal(rows.some((row) => row.includes('\x1b[48;5;')), false, 'no band is invented');
    for (const row of rows) assert.equal(helpers.visibleWidth(row), WIDTH, 'and every row keeps its exact width');
  });
});

// S4, PRESERVE: the focus band is the pane's ONLY background. The focused line and the range
// being chosen keep `selectedBg`, the band every focused row of this repo wears (the range is
// asserted beside it in `tests/files/files-preview.test.ts`), a comment row is never banded, nothing
// else carries a background, and the mark and the comment box keep `customMessageLabel` as
// their FOREGROUND role.
describe('the focus band is the pane’s only background (S4, PRESERVE)', () => {
  const LINES = ['alpha', 'beta', 'gamma', 'delta'];

  test('PRESERVE: the focused line still bands with selectedBg', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme, loadPreview: async () => preview(LINES) });
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter'); // stored on line 1, where the line focus still rests

    theme.calls.length = 0;
    rowsOf(view);
    assert.ok(bandedOf(theme).includes('alpha'), 'the focused covered line wears the focus band');
    assert.deepEqual(
      theme.calls.filter((call) => call.role.startsWith('bg:') && call.role !== 'bg:selectedBg'),
      [],
      'and no other background competes with it',
    );
  });

  test('PRESERVE: a comment row is never banded, and the mark and the frame keep the fragment role', async () => {
    const theme = recordingTheme();
    const { view } = await open({ theme, loadPreview: async () => preview(LINES) });
    view.handleInput('right');
    view.handleInput('tab'); // line 1 starts a fragment
    view.handleInput('down'); // line 2 ends it
    view.handleInput('tab'); // and asks for its comment
    for (const character of 'check this') view.handleInput(character);
    view.handleInput('enter');
    view.handleInput('left'); // the list focus, so nothing but the mark covers the two rows

    theme.calls.length = 0;
    rowsOf(view);
    assert.deepEqual(
      theme.calls.filter((call) => call.role.startsWith('bg:') && call.role !== 'bg:selectedBg'),
      [],
      'no covered row and no comment block asks a second background role',
    );
    assert.deepEqual(
      bandedOf(theme).filter((text) => ['alpha', 'beta', 'check this'].includes(text)),
      [],
      'and the focus does not band them from the list',
    );

    assert.ok(
      theme.calls.some((call) => call.role === FRAGMENT_MARK_ROLE && strip(call.text) === '▏'),
      'the mark keeps the fragment role',
    );
    const rule = theme.calls.find((call) => strip(call.text).startsWith('\u256d') && strip(call.text).endsWith('\u256e'));
    assert.ok(rule, 'the comment frame is painted');
    assert.equal(rule.role, FRAGMENT_MARK_ROLE, 'and keeps the fragment role, never a background');
  });
});

describe('degradations (S1, S15)', () => {
  test('a hostile theme and an absent theme still paint every row at the requested width', async () => {
    const hostile = {
      fg() { throw new Error('no colour'); },
      bold() { throw new Error('no bold'); },
      bg() { throw new Error('no band'); },
    };
    const painted = await open({ theme: hostile });
    const rows = rowsOf(painted.view);
    assert.equal(rows.length, CARD_HEIGHT);
    for (const row of rows) assert.equal(helpers.visibleWidth(row), WIDTH);
    assert.ok(rows[BODY_TOP].includes('brand-new.ts'));

    const absent = await open({ theme: null });
    assert.ok(rowsOf(absent.view)[BODY_TOP].includes('brand-new.ts'));
    assert.ok(footerOf(rowsOf(absent.view)).includes('esc'));
  });

  test('an unwritable terminal sequence in the scope path never reaches the frame', async () => {
    const { view } = await open({ scope: { root: '/repo/evil\x1b[31mred\x07/x', kind: 'main', label: 'main' } });
    const top = view.render(WIDTH)[0];
    assert.ok(!top.includes('\x1b'), 'no escape sequence is painted');
    assert.ok(!top.includes('\x07'));
    assert.ok(strip(top).includes('evilred'), strip(top));
    assert.equal(helpers.visibleWidth(top), WIDTH);
  });

  test('a missing listing reader and a missing preview reader keep the panel alive', async () => {
    const noListing = createFilesPickerView({
      theme: plainTheme,
      helpers,
      rowsAvailable: ROWS_AVAILABLE,
      loadEntries: null,
      loadPreview: async () => preview(['x']),
    });
    await tick();
    assert.ok(bodyText(rowsOf(noListing)).includes('no listing reader'));

    const noPreview = await open({ loadPreview: null });
    assert.ok(bodyText(rowsOf(noPreview.view)).includes('Cannot read brand-new'));
    assert.equal(noPreview.calls.close, 0);
  });
});

// T1 (files-tasks-polish S1, S2, S3, S5, S7): the LIST side of the panel's polish —
// the order the footer names its keys in, a counter that counts every file the send
// carries, the question a fragments-only `tab` asks before it drops what the file
// holds, the `c comment` hint that belongs to the preview focus alone, and an
// `enter` that carries the selection alone.
describe('the list polish (S1, S2, S3, S5, S7)', () => {
  const panel = (options: any = {}) => open({
    ...options,
    loadPreview: options.loadPreview === undefined
      ? async (path) => preview([`${path} one`, `${path} two`])
      : options.loadPreview,
  });

  // A panel whose focused file holds the two fragments 1-1 and 2-2, each with its own
  // comment, the list focus back on that row: the state S3 asks about.
  async function fragmentsOnly(options: any = {}) {
    const mounted = await panel(options);
    mounted.view.handleInput('right');
    mounted.view.handleInput('tab');
    mounted.view.handleInput('tab');
    for (const character of 'alpha') mounted.view.handleInput(character);
    mounted.view.handleInput('enter');
    mounted.view.handleInput('down'); // line 2, outside the stored fragment
    mounted.view.handleInput('tab');
    mounted.view.handleInput('tab');
    for (const character of 'beta') mounted.view.handleInput(character);
    mounted.view.handleInput('enter');
    mounted.view.handleInput('left');
    return mounted;
  }

  test('S1: → preview is the second hint, and the rest reads navigation, view, row, send, exit', async () => {
    const { view } = await panel();
    view.handleInput('tab'); // one whole-file mark, so the send key has something to do
    const hints = footerOf(rowsOf(view, 200)).split(' · ');
    assert.deepEqual(hints, [
      '↑/↓ move',
      '→ preview',
      'ctrl+j/k scroll',
      'ctrl+o order',
      'ctrl+u clear',
      'tab deselect',
      'ctrl+n note',
      'ctrl+e edit',
      'enter insert',
      'esc close',
    ], 'the preview key is second, then how the list is shown, then the row keys, then the send and the exit');

    // S32/S40: the tree's two fold keys are "how the list is shown" too, so they join
    // the order key and stay ahead of the row keys.
    view.handleInput('ctrl+o');
    const tree = footerOf(rowsOf(view, 200)).split(' · ');
    assert.deepEqual(tree.slice(3, 8), [
      'ctrl+o order',
      'space fold',
      'shift+space expand all',
      'ctrl+u clear',
      'tab deselect',
    ], 'the fold keys sit beside the key that changes what the list shows');
    assert.equal(tree[1], '→ preview', 'and the preview key keeps its place');

    // The per-state substitutions keep working inside the new order: back in the flat
    // order, an unmarked row states the select and offers no whole-file note.
    view.handleInput('ctrl+o'); // ext
    view.handleInput('ctrl+o'); // files
    view.handleInput('down'); // an unmarked row
    const idle = footerOf(rowsOf(view, 200)).split(' · ');
    assert.ok(idle.includes('tab select'), `an unmarked row states the select: ${idle.join(' · ')}`);
    assert.ok(!idle.includes('ctrl+n note'), 'and offers no whole-file note');
    assert.ok(idle.includes('enter insert'), 'while the whole-file mark still has something to send');
    assert.ok(
      idle.indexOf('ctrl+u clear') < idle.indexOf('tab select'),
      'the key that changes what the list shows stays ahead of the row keys',
    );
  });

  test('S2: the counter is every file the send carries, wholly marked or holding a fragment, once each', async () => {
    const entries = [{ path: 'a.ts', state: 'clean' }, { path: 'b.ts', state: 'clean' }];
    const { view } = await open({ entries, loadPreview: async () => preview(['one', 'two']) });
    assert.match(infoCell(rowsOf(view)), /^2\/2 \(0\) ─+ files$/, 'nothing marked, nothing to send');
    view.handleInput('tab'); // a.ts, marked whole
    assert.match(infoCell(rowsOf(view)), /^2\/2 \(1\) ─+ files$/, 'a whole-file mark is one file to send');

    view.handleInput('down'); // b.ts
    rowsOf(view); // ask for its preview
    await tick();
    view.handleInput('right');
    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter'); // the fragment 1-1, with no comment
    view.handleInput('left');
    assert.match(
      infoCell(rowsOf(view)),
      /^2\/2 \(2\) · 1 note ─+ files$/,
      'a file holding a fragment is a second file to send, and the fragment is the note',
    );

    view.handleInput('right');
    view.handleInput('down'); // line 2, outside the stored fragment
    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter'); // a second fragment of the SAME file
    view.handleInput('left');
    assert.match(
      infoCell(rowsOf(view)),
      /^2\/2 \(2\) · 2 notes ─+ files$/,
      'two fragments of one file count that file once, and both fragments are notes',
    );
  });

  test('S2: a whole-file comment keeps its file in the send and in the counter after the mark goes', async () => {
    const entries = [{ path: 'a.ts', state: 'clean' }, { path: 'b.ts', state: 'clean' }];
    const { view, calls } = await open({ entries, loadPreview: async () => preview(['one', 'two']) });
    view.handleInput('tab'); // a.ts, marked whole
    view.handleInput('ctrl+n'); // the whole-file comment the mark allows
    for (const character of 'why') view.handleInput(character);
    view.handleInput('enter'); // the note is stored and the preview focus stays
    view.handleInput('left');
    assert.match(infoCell(rowsOf(view)), /^2\/2 \(1\) · 1 note ─+ files$/, 'the mark and its note are one file');

    view.handleInput('tab'); // a whole-file mark alone goes at once, with no question
    const rows = rowsOf(view);
    assert.ok(
      footerOf(rowsOf(view, 200)).includes('tab select'),
      'no Tab mark is left: the row reads as unmarked again',
    );
    assert.match(
      infoCell(rows),
      /^2\/2 \(1\) · 1 note ─+ files$/,
      'S2: the send still carries the file for its whole-file comment, so the counter counts it',
    );

    view.handleInput('enter');
    assert.deepEqual(
      calls.insert,
      [{ paths: ['a.ts'], notes: [{ path: 'a.ts', comment: 'why' }] }],
      'the file travels for its note alone',
    );
    assert.equal(calls.close, 1);
  });

  test('S3: tab on a fragments-only row asks before it drops every fragment, and esc keeps them all', async () => {
    const theme = recordingTheme();
    const { view, calls } = await fragmentsOnly({ theme });
    assert.match(listCell(rowsOf(view), 'brand-new.ts'), /▏/, 'the row holds its fragments');
    assert.match(infoCell(rowsOf(view)), /\(1\) · 2 notes/, 'two fragments of one file to send');

    const renders = calls.render;
    theme.calls.length = 0;
    view.handleInput('tab');
    const asked = rowsOf(view);
    assert.ok(calls.render > renders, 'the question repaints the panel');
    const footer = footerOf(asked);
    assert.deepEqual(
      footer.split(' · '),
      ['enter deselect', 'esc cancel'],
      `the confirmation holds the footer: ${footer}`,
    );
    // S5: the question is the pane's fixed first block, never a row under the file's
    // last comment: it opens under the pane's top border, its body says what it drops,
    // and the code — with the comments it would take — starts below it.
    const body = previewBody(asked);
    assert.equal(body[0], commentTop(2), `the question is the pane’s first body row: ${body[0]}`);
    assert.equal(
      body[1],
      commentLine('deselect all 2 fragments of brand-new.ts', 2),
      `its body says what it drops: ${body[1]}`,
    );
    assert.equal(body[2], commentBottom(2), 'and its box closes before the first code row');
    assert.ok(body[3].includes('brand-new.ts one'), `the code starts under it: ${body[3]}`);
    assert.ok(
      theme.calls.some((call) => call.role === 'error' && strip(call.text).includes('deselect all 2 fragments')),
      'the question keeps the destructive role',
    );
    const plainBody = body.join('\n');
    assert.ok(plainBody.includes('alpha'), 'nothing goes before the reader answers');
    assert.ok(plainBody.includes('beta'));
    assert.match(infoCell(asked), /\(1\) · 2 notes/, 'and the count is unchanged');

    // The question holds the keyboard, exactly as the preview's own confirmation does.
    for (const key of ['up', 'down', 'c', 'space', 'ctrl+o', 'right', 'x']) view.handleInput(key);
    assert.deepEqual(rowsOf(view), asked, 'one question, and it waits for enter or esc');
    // It holds the pointer too, so the row it names is still the focused one.
    view.handleMouse(mouse({ y: BODY_TOP + 1 }));
    assert.deepEqual(rowsOf(view), asked, 'a click changes nothing while the question waits');

    view.handleInput('escape');
    const kept = rowsOf(view);
    const keptBody = previewBody(kept).join('\n');
    assert.ok(!keptBody.includes('deselect all'), 'esc drops the question alone');
    assert.match(keptBody, /▏.*brand-new\.ts one/, 'every fragment is still stored');
    assert.ok(keptBody.includes('alpha'), 'with the comment it carried');
    assert.ok(keptBody.includes('beta'));
    assert.match(infoCell(kept), /\(1\) · 2 notes/, 'and the notes still count');
    assert.equal(calls.close, 0, 'esc cancels the question, never the panel');
    assert.deepEqual(calls.insert, [], 'and nothing is sent');

    // A second `tab` asks again, and `enter` is what drops them.
    view.handleInput('tab');
    view.handleInput('enter');
    const after = rowsOf(view);
    assert.ok(!listCell(after, 'brand-new.ts').includes(SELECTION_MARK), 'every fragment of that file went');
    assert.ok(!infoCell(after).includes('note'), `no note is left to count: ${infoCell(after)}`);
    assert.ok(!previewBody(after).join('\n').includes('▏'), 'the pane drops them too');
    assert.equal(calls.close, 0, 'deselecting never closes the panel');
    assert.deepEqual(calls.insert, [], 'and never sends anything');
    assert.ok(footerOf(after).includes('tab select'), 'the key names what it does now');
  });

  test('S3 PRESERVE: tab on a fully selected row deselects it at once, with no question', async () => {
    const { view, calls } = await panel();
    view.handleInput('tab');
    assert.match(listCell(rowsOf(view), 'brand-new.ts'), /▏/, 'the file is marked whole');
    view.handleInput('tab');
    const rows = rowsOf(view);
    assert.ok(!listCell(rows, 'brand-new.ts').includes(SELECTION_MARK), 'the mark goes on the same press');
    assert.ok(!footerOf(rows).includes('enter deselect'), `no question is asked: ${footerOf(rows)}`);
    assert.equal(calls.close, 0);
  });

  test('S5: the preview footer names c comment only with the focus inside a stored fragment', async () => {
    const { view } = await panel();
    view.handleInput('right'); // line 1, outside any fragment
    let footer = footerOf(rowsOf(view, 200));
    assert.ok(!footer.includes('c comment'), `a plain line has no comment to edit: ${footer}`);
    assert.deepEqual(footer.split(' · '), ['↑/↓ line', 'tab select', 'esc back'], footer);

    view.handleInput('tab');
    view.handleInput('tab');
    view.handleInput('enter'); // the fragment 1-1 is stored
    footer = footerOf(rowsOf(view, 200));
    assert.deepEqual(
      footer.split(' · '),
      ['↑/↓ line', 'tab deselect', 'c comment', 'esc back'],
      `inside the stored fragment the key that edits its comment is named: ${footer}`,
    );

    view.handleInput('down'); // line 2, outside it
    footer = footerOf(rowsOf(view, 200));
    assert.deepEqual(footer.split(' · '), ['↑/↓ line', 'tab select', 'esc back'],
      'outside it the key is inert and never named');

    view.handleInput('tab'); // a range starts on line 2, so `c` is inert again
    footer = footerOf(rowsOf(view, 200));
    assert.ok(!footer.includes('c comment'), `a range being chosen has no comment to edit: ${footer}`);

    view.handleInput('escape'); // the range goes...
    view.handleInput('up'); // ...and the focus returns to line 1, inside the fragment
    assert.ok(footerOf(rowsOf(view, 200)).includes('c comment'), 'and inside it the key is named again');
    view.handleInput('c'); // where pressing it opens the draft
    footer = footerOf(rowsOf(view, 200));
    assert.deepEqual(footer.split(' · '), ['enter save', 'esc cancel'], 'the draft legend names its own keys');
  });

  test('S7: enter sends the selected files alone, and names no insert key while there is nothing to send', async () => {
    const entries = ['a.ts', 'b.ts', 'c.ts'].map((path) => ({ path, state: 'clean' }));
    const { view, calls } = await open({ entries });
    const idle = footerOf(rowsOf(view, 200));
    assert.ok(!idle.includes('enter'), `nothing is selected, so no insert key is named: ${idle}`);
    const renders = calls.render;
    view.handleInput('enter');
    assert.deepEqual(calls.insert, [], 'enter pastes nothing when nothing is selected');
    assert.equal(calls.close, 0, 'and leaves the panel open');
    assert.equal(calls.render, renders, 'a key that did nothing repaints nothing');

    view.handleInput('down'); // b.ts
    view.handleInput('tab');
    view.handleInput('down'); // c.ts, holding the focus but never marked
    assert.ok(footerOf(rowsOf(view, 200)).includes('enter insert'), 'the mark gives the key something to send');
    view.handleInput('enter');
    assert.deepEqual(
      calls.insert,
      [{ paths: ['b.ts'], notes: [] }],
      'the selected file alone: the one holding the focus is never added',
    );
    assert.equal(calls.close, 1);
  });
});
