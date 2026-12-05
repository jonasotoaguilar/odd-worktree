'use strict';
// T5 (S11, S12): the pure preview pane of `/files`. It reads no file and paints
// nothing itself: `previewRows` turns one `readFilePreview` result into the exact
// rows and cells the view draws, at a given pane width and height, with the
// gutter, the `line/total` position, the ANSI-aware wrap of a highlighted line
// and every plain-text degradation of the injected highlighter.
//
// Asserted through the public output only: cell text and role, the row count,
// `boxed` and `maxScroll`. No module-internal state is read.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const {
  previewRows,
  FRAGMENT_MARK_ROLE,
  FRAGMENT_BAND_ROLE,
  ADDED_LINE_ROLE,
} = require('../lib/files-preview.js');

// S1/S11: the mark a fragment earns, in the columns of this suite.
const MARK = '\u258f'; // ▏

// S4: the band a stored fragment covers wears a BACKGROUND-slot role — `customMessageBg`,
// the background sibling of the mark's `customMessageLabel`, so the band and the `▏` read as
// one colour family. Pi's `theme.bg(token, text)` answers only the tokens its table holds in
// that slot and throws `Unknown theme color: <token>` for every other one (the rule
// `lib/diff-design.js` records for the edit card), so nothing else paints on a real theme.
const BAND = FRAGMENT_BAND_ROLE;
const BACKGROUND_ROLES = [
  'selectedBg', 'searchMatchBg', 'userMessageBg', 'customMessageBg',
  'toolPendingBg', 'toolSuccessBg', 'toolErrorBg',
];

const ANSI = /\x1b\[[0-9;]*m/g;
const stripAnsi = (value) => String(value).replace(ANSI, '');
const textOf = (row) => row.cells.map((cell) => cell.text).join('');
const plainOf = (row) => stripAnsi(textOf(row));
const plainRows = (result) => result.rows.map(plainOf);

// The injected measurement seam the host provides. The test copy measures ANSI
// as zero width and counts code points, so an assertion can state the PAINTED
// width without importing the host package (CI installs nothing).
function createMetrics() {
  return {
    visibleWidth(text) {
      return [...stripAnsi(text)].length;
    },
    truncateToWidth(text, width, ellipsis = '…') {
      if (width <= 0) return '';
      const value = String(text);
      if (this.visibleWidth(value) <= width) return value;
      const mark = ellipsis === undefined ? '' : String(ellipsis);
      const room = Math.max(0, width - [...stripAnsi(mark)].length);
      return [...stripAnsi(value)].slice(0, room).join('') + mark;
    },
    wrapTextWithAnsi(text, width) {
      return plainChunks(text, width);
    },
  };
}

const METRICS = createMetrics();

function plainChunks(text, width) {
  if (width <= 0) return [text];
  const characters = [...text];
  const rows = [];
  for (let index = 0; index < characters.length; index += width) {
    rows.push(characters.slice(index, index + width).join(''));
  }
  return rows.length > 0 ? rows : [''];
}

function render(preview, options) {
  return previewRows(preview, {
    width: 16,
    height: 6,
    scroll: 0,
    metrics: METRICS,
    ...options,
  });
}

const TEXT_PREVIEW = { kind: 'text', lines: ['alpha', 'beta', 'gamma'] };

describe('the preview paints its rounded box, gutter and position (S11)', () => {
  test('a text preview fills the pane as a box with one numbered row per line', () => {
    const out = render(TEXT_PREVIEW);

    assert.equal(out.boxed, true);
    assert.equal(out.maxScroll, 0);
    assert.equal(out.rows.length, 6);
    assert.deepEqual(plainRows(out), [
      '╭────────── 1/3╮',
      '│  1 alpha     │',
      '│  2 beta      │',
      '│  3 gamma     │',
      '│              │',
      '╰──────────────╯',
    ]);

    // The position is embedded at the right of the TOP border: one gap after the
    // dashes, then the label, then the closing corner.
    assert.deepEqual(out.rows[0].cells, [
      { text: '╭', role: 'border' },
      { text: '──────────', role: 'border' },
      { text: ' 1/3', role: 'text' },
      { text: '╮', role: 'border' },
    ]);
    // The mark column, then the reserved added cell with the dim number, then the
    // text, one gap between them.
    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' 1', role: 'dim' },
      { text: ' alpha'.padEnd(11), role: 'text' },
      { text: '│', role: 'border' },
    ]);
    // A row past the end of the file is an empty boxed row, not a short one.
    assert.deepEqual(out.rows[4].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '  ', role: 'dim' },
      { text: ' '.repeat(11), role: 'text' },
      { text: '│', role: 'border' },
    ]);
    assert.deepEqual(out.rows[5].cells, [
      { text: '╰', role: 'border' },
      { text: '──────────────', role: 'border' },
      { text: '╯', role: 'border' },
    ]);
  });

  test('the position names the top visible line and follows the scroll', () => {
    const lines = Array.from({ length: 10 }, (_, index) => `line${index + 1}`);
    const preview = { kind: 'text', lines };

    // The reserved added cell costs a column, so the same text column needs one
    // more column of pane.
    const top = render(preview, { width: 14, height: 5 });
    assert.equal(top.boxed, true);
    assert.equal(top.maxScroll, 7);
    assert.deepEqual(plainRows(top), [
      '╭─────── 1/10╮',
      '│   1 line1  │',
      '│   2 line2  │',
      '│   3 line3  │',
      '╰────────────╯',
    ]);

    const middle = render(preview, { width: 14, height: 5, scroll: 2 });
    assert.deepEqual(plainRows(middle), [
      '╭─────── 3/10╮',
      '│   3 line3  │',
      '│   4 line4  │',
      '│   5 line5  │',
      '╰────────────╯',
    ]);

    const end = render(preview, { width: 14, height: 5, scroll: 999 });
    assert.deepEqual(plainRows(end), [
      '╭─────── 8/10╮',
      '│   8 line8  │',
      '│   9 line9  │',
      '│  10 line10 │',
      '╰────────────╯',
    ]);
  });
});

describe('a long line wraps under the same text column (S11)', () => {
  test('a wrapped line is numbered once and its continuation keeps the column', () => {
    // The reserved added cell costs a column, so the same text column needs one
    // more column of pane.
    const out = render({ kind: 'text', lines: ['abcdefghij'] }, { width: 13, height: 5 });

    assert.equal(out.boxed, true);
    assert.equal(out.maxScroll, 0);
    assert.deepEqual(plainRows(out), [
      '╭─────── 1/1╮',
      '│  1 abcdefg│',
      '│    hij    │',
      '│           │',
      '╰───────────╯',
    ]);
    // The continuation row leaves its gutter blank and starts its text in the
    // same column as the first row's text.
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '  ', role: 'dim' },
      { text: ' hij'.padEnd(8), role: 'text' },
      { text: '│', role: 'border' },
    ]);
  });

  test('a scroll that stops inside a wrapped line still reports that line', () => {
    const preview = { kind: 'text', lines: ['abcdefghij', 'second'] };
    const out = render(preview, { width: 13, height: 4, scroll: 1 });

    assert.equal(out.maxScroll, 1);
    assert.equal(plainRows(out)[0], '╭─────── 1/2╮');
    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '  ', role: 'dim' },
      { text: ' hij'.padEnd(8), role: 'text' },
      { text: '│', role: 'border' },
    ]);
  });
});

describe('the injected highlighter colours the preview (S12)', () => {
  const PREVIEW = { kind: 'text', lines: ['abcdefghij'] };

  test('a highlighted line goes through the ANSI-aware wrapper, once per call', () => {
    const highlightCalls = [];
    const wrapperCalls = [];
    const highlight = (code, lang) => {
      highlightCalls.push({ code, lang });
      return ['\x1b[31mabcdefghij\x1b[0m'];
    };
    const metrics = {
      ...METRICS,
      wrapTextWithAnsi(text, width) {
        wrapperCalls.push({ text, width });
        return ['\x1b[31mabcdefg', 'hij\x1b[0m'];
      },
    };

    const out = render(PREVIEW, {
      width: 13,
      height: 5,
      highlight,
      languageForPath: () => 'txt',
      path: 'a.txt',
      metrics,
    });

    assert.deepEqual(highlightCalls, [{ code: 'abcdefghij', lang: 'txt' }]);
    assert.deepEqual(wrapperCalls, [{ text: '\x1b[31mabcdefghij\x1b[0m', width: 7 }]);
    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' 1', role: 'dim' },
      { text: ' \x1b[31mabcdefg', role: 'text' },
      { text: '│', role: 'border' },
    ]);
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '  ', role: 'dim' },
      { text: ' hij\x1b[0m    ', role: 'text' },
      { text: '│', role: 'border' },
    ]);
    // The gutter keeps its dim tone and the colour arrives on the text role only.
    for (const row of out.rows) assert.equal(METRICS.visibleWidth(textOf(row)), 13);
  });

  test('without a highlighter the plain path never touches the ANSI wrapper', () => {
    const metrics = {
      ...METRICS,
      wrapTextWithAnsi() {
        throw new Error('the plain path must not use the ANSI wrapper');
      },
    };
    const out = render({ kind: 'text', lines: ['alpha'] }, { width: 12, height: 5, metrics });

    assert.equal(textOf(out.rows[1]).includes('\x1b'), false);
    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' 1', role: 'dim' },
      { text: ' alpha'.padEnd(7), role: 'text' },
      { text: '│', role: 'border' },
    ]);
  });

  test('a highlighter that paints the text unchanged keeps the plain preview', () => {
    const plain = render({ kind: 'text', lines: ['alpha', 'beta'] }, { width: 20, height: 5 });
    const out = render({ kind: 'text', lines: ['alpha', 'beta'] }, {
      width: 20,
      height: 5,
      highlight: (code) => code.split('\n'),
      languageForPath: () => 'txt',
      path: 'a.txt',
    });
    assert.deepEqual(out, plain);
  });

  test('every highlighter failure degrades to the same plain preview', () => {
    const preview = { kind: 'text', lines: ['alpha', 'beta'] };
    const base = render(preview, { width: 20, height: 5 });
    const failures = [
      {
        name: 'the highlighter throws',
        options: { highlight: () => { throw new Error('no theme'); }, languageForPath: () => 'js', path: 'a.js' },
      },
      {
        name: 'the highlighter answers something that is not a list',
        options: { highlight: () => 'not a list', languageForPath: () => 'js', path: 'a.js' },
      },
      {
        name: 'the highlighter answers fewer lines than the file',
        options: { highlight: () => ['only one'], languageForPath: () => 'js', path: 'a.js' },
      },
      {
        name: 'the highlighter answers a non-string line',
        options: { highlight: () => ['one', undefined], languageForPath: () => 'js', path: 'a.js' },
      },
      {
        name: 'the language is unknown',
        options: { highlight: () => ['one', 'two'], languageForPath: () => undefined, path: 'a.unknown' },
      },
      {
        name: 'the language is empty',
        options: { highlight: () => ['one', 'two'], languageForPath: () => '', path: 'a.unknown' },
      },
      {
        name: 'the language resolver throws',
        options: { highlight: () => ['one', 'two'], languageForPath: () => { throw new Error('no theme'); }, path: 'a.js' },
      },
      {
        name: 'there is no language resolver',
        options: { highlight: () => ['one', 'two'], path: 'a.js' },
      },
      {
        name: 'there is no path to resolve',
        options: { highlight: () => ['one', 'two'], languageForPath: () => 'js' },
      },
    ];
    for (const failure of failures) {
      assert.deepEqual(render(preview, { width: 20, height: 5, ...failure.options }), base, failure.name);
    }
  });

  test('an unknown language never calls the highlighter at all', () => {
    let calls = 0;
    const out = render({ kind: 'text', lines: ['alpha'] }, {
      width: 20,
      height: 5,
      highlight: () => {
        calls += 1;
        return ['painted'];
      },
      languageForPath: () => undefined,
      path: 'a.unknown',
    });
    assert.equal(calls, 0);
    assert.deepEqual(out, render({ kind: 'text', lines: ['alpha'] }, { width: 20, height: 5 }));
  });
});

describe('a binary and an error are notices (S11)', () => {
  test('a binary preview paints its message instead of bytes, with no position label', () => {
    const out = render(
      { kind: 'binary', message: 'Binary file — preview not available.' },
      { width: 24, height: 4 }
    );

    assert.equal(out.boxed, true);
    assert.equal(out.maxScroll, 0);
    assert.deepEqual(plainRows(out), [
      '╭──────────────────────╮',
      '│    Binary file — prev│',
      '│    iew not available.│',
      '╰──────────────────────╯',
    ]);
    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '  ', role: 'dim' },
      { text: ' Binary file — prev', role: 'text' },
      { text: '│', role: 'border' },
    ]);
  });

  test('an error preview paints the reader message, not an empty pane', () => {
    const out = render(
      { kind: 'error', message: 'Cannot read nope.txt (ENOENT).' },
      { width: 24, height: 4 }
    );

    assert.equal(out.boxed, true);
    assert.equal(out.maxScroll, 0);
    assert.equal(plainOf(out.rows[0]).includes('/'), false);
    assert.equal(out.rows[0].cells.some((cell) => cell.role === 'text'), false);
    assert.equal(plainOf(out.rows[1]).includes('Cannot read nope'), true);
    assert.deepEqual(out.rows[1].cells[3], { text: ' Cannot read nope.t', role: 'text' });
  });
});

// S2: the pane is the whole file. The paint bounds it by the box height and the
// scroll alone — never by a line budget, and never by a notice that costs the
// reader the tail. A per-line width clip stays: it costs characters inside one
// line, never the line.
describe('the pane never truncates (S2)', () => {
  const lines = Array.from({ length: 250 }, (_, index) => `line ${index + 1}`);

  test('a 250-line preview paints every line when the pane is tall enough', () => {
    const out = render({ kind: 'text', lines }, { width: 24, height: 252 });

    assert.equal(out.boxed, true);
    assert.equal(out.maxScroll, 0);
    assert.equal(out.rows.length, 252, 'the box plus one row per line');
    const numbers = out.rows.slice(1, 251).map((row) => plainOf(row).slice(3, 6).trim());
    assert.deepEqual(numbers, lines.map((_, index) => String(index + 1)), 'every line is painted, in order');
    assert.equal(plainOf(out.rows[250]).startsWith('│  250 line 250'), true);
    assert.equal(plainOf(out.rows[0]).endsWith(' 1/250╮'), true, 'a whole file reads 1/250');
    assert.equal(out.rows.some((row) => plainOf(row).includes('+')), false, 'no plus on the label');
    assert.equal(out.rows.some((row) => plainOf(row).includes('truncated')), false, 'no truncation notice');
  });

  test('a short pane reaches the last line by scrolling, with no notice and no plus', () => {
    const out = render({ kind: 'text', lines }, { width: 24, height: 6, scroll: 999 });

    assert.equal(out.maxScroll, 246);
    assert.equal(plainOf(out.rows[0]).endsWith(' 247/250╮'), true);
    assert.equal(plainOf(out.rows[4]).startsWith('│  250 line 250'), true, 'the file tail is reachable');
    assert.equal(out.rows.some((row) => plainOf(row).includes('truncated')), false);
    assert.equal(out.rows.some((row) => plainOf(row).includes('+')), false);
  });

  // The reader never sets the old flag any more; a preview that still carries one
  // paints neither the notice nor the `+`, because the pane no longer truncates.
  test('a stale truncation flag paints no notice and no plus', () => {
    const out = render({ kind: 'text', lines: ['alpha', 'beta'], truncated: true });

    assert.equal(out.rows.length, 6);
    assert.equal(plainOf(out.rows[0]).endsWith(' 1/2╮'), true);
    assert.equal(out.rows.some((row) => plainOf(row).includes('truncated')), false);
  });
});

describe('the scroll is clamped to the preview (S11)', () => {
  const lines = Array.from({ length: 10 }, (_, index) => `line${index + 1}`);
  const preview = { kind: 'text', lines };

  test('a negative scroll paints the first page and an oversized one the last', () => {
    const zero = render(preview, { width: 14, height: 5, scroll: 0 });
    assert.deepEqual(render(preview, { width: 14, height: 5, scroll: -4 }), zero);

    const end = render(preview, { width: 14, height: 5, scroll: 999 });
    assert.equal(end.maxScroll, 7);
    assert.equal(plainRows(end)[0], '╭─────── 8/10╮');
    assert.equal(plainOf(end.rows[1]).includes('line8'), true);
  });

  test('a fractional scroll is truncated and an unknown one falls to the top', () => {
    assert.equal(plainRows(render(preview, { width: 12, height: 5, scroll: 2.9 }))[0], '╭───── 3/10╮');
    assert.deepEqual(
      render(preview, { width: 12, height: 5, scroll: Number.NaN }),
      render(preview, { width: 12, height: 5, scroll: 0 })
    );
  });
});

describe('a short body paints the preview unbordered (S11)', () => {
  test('two rows paint the position row and one content row with no frame', () => {
    const out = render({ kind: 'text', lines: ['alpha'] }, { width: 16, height: 2 });

    assert.equal(out.boxed, false);
    assert.deepEqual(plainRows(out), [' '.repeat(13) + '1/1', '  1' + ' alpha'.padEnd(13)]);
    assert.deepEqual(out.rows[1].cells, [
      { text: ' ', role: 'text' },
      { text: ' 1', role: 'dim' },
      { text: ' alpha'.padEnd(13), role: 'text' },
    ]);
    assert.equal(plainRows(out).some((row) => /[╭╮╰╯│─]/.test(row)), false);
  });

  test('one row paints only the position row', () => {
    const out = render({ kind: 'text', lines: ['alpha'] }, { width: 16, height: 1 });

    assert.equal(out.boxed, false);
    assert.deepEqual(plainRows(out), [' '.repeat(13) + '1/1']);
    assert.equal(out.maxScroll, 1);
  });

  test('a pane narrower than the box frame keeps the content unbordered', () => {
    const out = render({ kind: 'text', lines: ['alpha'] }, { width: 2, height: 4 });

    assert.equal(out.boxed, false);
    assert.equal(out.rows.length, 4);
    assert.equal(plainRows(out).some((row) => /[╭╮╰╯│─]/.test(row)), false);
  });
});

describe('preview text is painted as terminal-safe plain text (S11)', () => {
  test('an escape sequence is stripped and a tab becomes two cells', () => {
    const out = render(
      { kind: 'text', lines: ['\u001b[31mred\u001b[0m\tx'] },
      { width: 20, height: 5 }
    );

    assert.equal(textOf(out.rows[1]).includes('\u001b'), false);
    assert.equal(plainOf(out.rows[1]).includes('red  x'), true);
  });
});

// S10/S6: an added line colours ONLY the reserved cell left of its number and the
// number itself — in the `edit` card's addition role — and no cell of the pane
// carries a background for the diff, so the band a focus or a stored fragment wears
// can never be confused with it. A continuation row of an added line, and a line
// outside the change, keep the dim number they always had.
describe('an added line colours its plus cell and its number (S10, S6)', () => {
  const preview = { kind: 'text', lines: ['alpha', 'beta'] };

  test('the plus cell and the number wear the addition role, out to the pane width', () => {
    const out = render(preview, { width: 16, height: 5, addedRanges: [{ start: 1, count: 1 }] });

    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '+1', role: ADDED_LINE_ROLE },
      { text: ' alpha'.padEnd(11), role: 'text' },
      { text: '│', role: 'border' },
    ]);
    assert.equal(ADDED_LINE_ROLE, 'toolDiffAdded', 'the role the edit card paints an addition with');
    // The role costs no width, and no cell is banded for the diff.
    assert.equal(plainOf(out.rows[1]).length, 16, 'the added role never changes the row width');
    assert.equal(out.rows.some((row) => row.cells.some((cell) => cell.bg !== undefined)), false);
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' 2', role: 'dim' },
      { text: ' beta'.padEnd(11), role: 'text' },
      { text: '│', role: 'border' },
    ], 'a line outside the change keeps a blank reserved cell and its dim number');
  });

  test('a wrapped continuation row of an added line keeps its dim blank gutter', () => {
    const out = render({ kind: 'text', lines: ['abcdefghij', 'second'] }, {
      width: 12,
      height: 5,
      addedRanges: [{ start: 1, count: 1 }],
    });

    assert.deepEqual(plainRows(out), [
      '╭────── 1/2╮',
      '│ +1 abcdef│',
      '│    ghij  │',
      '│  2 second│',
      '╰──────────╯',
    ]);
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '  ', role: 'dim' },
      { text: ' ghij  ', role: 'text' },
      { text: '│', role: 'border' },
    ], 'the continuation of an added line has no number to colour');
    assert.equal(out.rows[1].cells[2].role, ADDED_LINE_ROLE, 'the numbered row is the one that changes');
    assert.equal(out.rows[3].cells.some((cell) => cell.bg !== undefined), false, 'the next line is not banded');
  });

  test('no ranges paints every line exactly as today', () => {
    const plain = render(preview, { width: 16, height: 5 });

    assert.deepEqual(render(preview, { width: 16, height: 5, addedRanges: [] }), plain);
    assert.deepEqual(render(preview, { width: 16, height: 5, addedRanges: undefined }), plain);
    assert.equal(plain.rows.some((row) => row.cells.some((cell) => cell.bg !== undefined)), false);
  });
});

// ---------------------------------------------------------------------------
// T1 (S1, S8, S10, S11): the mark column, the coloured line number, the focus
// band and the fragment comments. The shapes are C-A of
// `odd/tasks/code-fragments.md`.

describe('the pane grows a mark column for the fragment marks (S1, S11)', () => {
  const PREVIEW = { kind: 'text', lines: ['alpha', 'beta', 'gamma'] };

  test('the mark column is always there, so marking a line never moves the code', () => {
    const unmarked = render(PREVIEW, { width: 16, height: 6 });
    const marked = render(PREVIEW, { width: 16, height: 6, fragments: [{ start: 2, end: 2 }] });

    assert.deepEqual(plainRows(unmarked), [
      '╭────────── 1/3╮',
      '│  1 alpha     │',
      '│  2 beta      │',
      '│  3 gamma     │',
      '│              │',
      '╰──────────────╯',
    ]);
    assert.deepEqual(plainRows(marked), [
      '╭────────── 1/3╮',
      '│  1 alpha     │',
      '│▏ 2 beta      │',
      '│  3 gamma     │',
      '│              │',
      '╰──────────────╯',
    ]);
    // The mark costs no column of its own: with it blanked, the two frames are the
    // same row for row.
    assert.deepEqual(plainRows(marked).map((row) => row.replace(MARK, ' ')), plainRows(unmarked));
  });

  test('a marked line paints the mark in the fragment role and an unmarked one a space', () => {
    const out = render({ kind: 'text', lines: ['alpha', 'beta'] }, {
      width: 16,
      height: 5,
      fragments: [{ start: 2, end: 2 }],
    });

    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' 1', role: 'dim' },
      { text: ' alpha'.padEnd(11), role: 'text' },
      { text: '│', role: 'border' },
    ]);
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border', bg: BAND },
      { text: MARK, role: FRAGMENT_MARK_ROLE, bg: BAND },
      { text: ' 2', role: 'dim', bg: BAND },
      { text: ' beta'.padEnd(11), role: 'text', bg: BAND },
      { text: '│', role: 'border', bg: BAND },
    ], 'the mark sits between the border and the number, in the extra column');
    // S11: the mark is a name, and it is the one the list paints a file holding
    // fragments with — never a colour and never the whole-file mark's role.
    assert.equal(FRAGMENT_MARK_ROLE, 'customMessageLabel');
  });

  test('the range being chosen marks its lines too, in either order', () => {
    const out = render(PREVIEW, { width: 16, height: 6, focus: { line: 1, selection: { from: 3, to: 2 } } });

    assert.deepEqual(plainRows(out), [
      '╭────────── 1/3╮',
      '│  1 alpha     │',
      '│▏ 2 beta      │',
      '│▏ 3 gamma     │',
      '│              │',
      '╰──────────────╯',
    ]);
  });

  test('a stored fragment that spans wrapped rows marks the line once, on its number', () => {
    const out = render({ kind: 'text', lines: ['abcdefghij', 'second'] }, {
      width: 12,
      height: 5,
      fragments: [{ start: 1, end: 1 }],
    });

    assert.deepEqual(plainRows(out), [
      '╭────── 1/2╮',
      '│▏ 1 abcdef│',
      '│    ghij  │',
      '│  2 second│',
      '╰──────────╯',
    ]);
    assert.deepEqual(
      out.rows[2].cells[1],
      { text: ' ', role: 'text', bg: BAND },
      'the continuation has no mark of its own, though it stays inside the block',
    );
  });
});

describe('an added line colours its number and never a background (S10)', () => {
  test('an added line that is also a fragment carries the number role and the mark', () => {
    const out = render({ kind: 'text', lines: ['alpha', 'beta'] }, {
      width: 16,
      height: 5,
      addedRanges: [{ start: 2, count: 1 }],
      fragments: [{ start: 2, end: 2 }],
    });

    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border', bg: BAND },
      { text: MARK, role: FRAGMENT_MARK_ROLE, bg: BAND },
      { text: '+2', role: ADDED_LINE_ROLE, bg: BAND },
      { text: ' beta'.padEnd(11), role: 'text', bg: BAND },
      { text: '│', role: 'border', bg: BAND },
    ]);
  });
});

describe('the focused line and the range wear the focus band (S2, S3)', () => {
  const PREVIEW = { kind: 'text', lines: ['alpha', 'beta', 'gamma'] };

  test('the focused line carries the band on all its cells, the others none', () => {
    const out = render(PREVIEW, { width: 16, height: 6, focus: { line: 2 } });

    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border', bg: 'selectedBg' },
      { text: ' ', role: 'text', bg: 'selectedBg' },
      { text: ' 2', role: 'dim', bg: 'selectedBg' },
      { text: ' beta'.padEnd(11), role: 'text', bg: 'selectedBg' },
      { text: '│', role: 'border', bg: 'selectedBg' },
    ]);
    for (const index of [1, 3, 4]) {
      assert.equal(out.rows[index].cells.some((cell) => cell.bg !== undefined), false, `row ${index} is not focused`);
    }
  });

  test('every line of the range being chosen is banded, in either order', () => {
    const out = render(PREVIEW, { width: 16, height: 6, focus: { line: 2, selection: { from: 3, to: 2 } } });

    for (const index of [2, 3]) {
      assert.deepEqual(
        out.rows[index].cells.map((cell) => cell.bg),
        ['selectedBg', 'selectedBg', 'selectedBg', 'selectedBg', 'selectedBg'],
        `row ${index} is inside the range`,
      );
    }
    assert.equal(out.rows[1].cells.some((cell) => cell.bg !== undefined), false, 'the range starts on line 2');
  });

  test('a focused line that wraps bands every row it paints', () => {
    const out = render({ kind: 'text', lines: ['abcdefghij'] }, { width: 12, height: 5, focus: { line: 1 } });

    for (const index of [1, 2]) {
      assert.equal(
        out.rows[index].cells.every((cell) => cell.bg === 'selectedBg'),
        true,
        `row ${index} is part of the focused line`,
      );
    }
  });

  test('keepVisible scrolls the focused line into the window, clamped at both ends', () => {
    const lines = Array.from({ length: 8 }, (_, index) => `line${index + 1}`);
    const long = { kind: 'text', lines };
    const frame = (focus) => plainRows(render(long, { width: 12, height: 5, focus }));

    // The focus moved one line past the last painted row scrolls by exactly one.
    assert.deepEqual(frame({ line: 4, keepVisible: true }), [
      '╭────── 2/8╮',
      '│  2 line2 │',
      '│  3 line3 │',
      '│  4 line4 │',
      '╰──────────╯',
    ]);
    assert.deepEqual(frame({ line: 5, keepVisible: true }), [
      '╭────── 3/8╮',
      '│  3 line3 │',
      '│  4 line4 │',
      '│  5 line5 │',
      '╰──────────╯',
    ]);
    // Both ends clamp: the first line paints the first page, the last the last one.
    assert.deepEqual(frame({ line: 1, keepVisible: true }), [
      '╭────── 1/8╮',
      '│  1 line1 │',
      '│  2 line2 │',
      '│  3 line3 │',
      '╰──────────╯',
    ]);
    assert.deepEqual(frame({ line: 8, keepVisible: true }), [
      '╭────── 6/8╮',
      '│  6 line6 │',
      '│  7 line7 │',
      '│  8 line8 │',
      '╰──────────╯',
    ]);
    // Without keepVisible the scroll the reader asked for stands.
    assert.equal(plainRows(render(long, { width: 12, height: 5, scroll: 0, focus: { line: 4 } }))[0], '╭────── 1/8╮');
  });
});

// S12/S13/S4: a fragment's comment is a BLOCK of its own, never one more code row. Its
// body sits inside a rounded box, indented to the code column where the comment row
// has always sat, so the pane's window and its scroll math are unchanged; the whole
// frame wears the fragment role (S4), the body wraps inside the box, takes at most
// four rows and elides the rest with `…`, and the whole body is italic prose. A pane
// with no room for the corners and one body column brackets the same rows with `|`
// instead of drawing a second kind of block.
const BOX_BORDER_ROLE = FRAGMENT_MARK_ROLE;
// The block's shapes, derived from the geometry the pane answers with: the body is
// what the box leaves inside its frame and its one blank cell of padding.
const boxTop = (width) => `╭${'─'.repeat(Math.max(0, width - 2))}╮`;
const boxBottom = (width) => `╰${'─'.repeat(Math.max(0, width - 2))}╯`;
const boxBody = (text, width) => `│ ${String(text).padEnd(Math.max(0, width - 4))} │`;
// A pane row carrying a block: the comment's indent to the code column — the mark
// column, the reserved added cell, the number and the gap — and then the block, out
// to the pane's border.
const blockRow = (block) => `│    ${block}│`;

// S12/S13: the comment block itself.
describe('a fragment comment paints as its own block (S12, S13)', () => {
  const PREVIEW = { kind: 'text', lines: ['alpha', 'beta', 'gamma'] };
  // At this pane the block spans 18 columns and its body wraps at 14.
  const BLOCK = 18;

  test('the comment is a rounded box at the code column, its body in the comment role', () => {
    const out = render(PREVIEW, { width: 24, height: 8, fragments: [{ start: 2, end: 2, comment: 'check this' }] });

    assert.deepEqual(plainRows(out), [
      '╭────────────────── 1/3╮',
      '│  1 alpha             │',
      '│▏ 2 beta              │',
      blockRow(boxTop(BLOCK)),
      blockRow(boxBody('check this', BLOCK)),
      blockRow(boxBottom(BLOCK)),
      '│  3 gamma             │',
      '╰──────────────────────╯',
    ]);
    assert.deepEqual(out.rows[3].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: boxTop(BLOCK), role: BOX_BORDER_ROLE },
      { text: '│', role: 'border' },
    ], 'the top rule is one run, in the fragment role (S4)');
    assert.deepEqual(out.rows[4].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: '│', role: BOX_BORDER_ROLE },
      { text: boxBody('check this', BLOCK).slice(1, -1), role: 'muted', italic: true },
      { text: '│', role: BOX_BORDER_ROLE },
      { text: '│', role: 'border' },
    ], 'one frame cell, the body in the comment role, and the frame again');
    assert.deepEqual(out.rows[5].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: boxBottom(BLOCK), role: BOX_BORDER_ROLE },
      { text: '│', role: 'border' },
    ]);
    // The frame is the FRAGMENT role, the one the `▏` mark wears — never the light
    // border role, and never the accent a key or a selection owns.
    assert.equal(BOX_BORDER_ROLE, FRAGMENT_MARK_ROLE);
    assert.notEqual(BOX_BORDER_ROLE, 'border');
    assert.notEqual(BOX_BORDER_ROLE, 'accent');
  });

  test('the whole body is italic, and the frame around it is not', () => {
    const out = render(PREVIEW, {
      width: 24,
      height: 9,
      fragments: [{ start: 1, end: 1, comment: 'one two three four' }],
    });

    const bodies = out.rows.filter((row) => row.cells[3] !== undefined && row.cells[3].italic === true);
    assert.equal(bodies.length, 2, 'a two-row body wraps into two painted rows');
    for (const row of bodies) {
      assert.equal(row.cells[2].italic, undefined, 'the frame is a rule, not prose');
      assert.equal(row.cells[3].italic, true, 'the whole body carries the italic style');
      assert.equal(row.cells[4].italic, undefined);
    }
    assert.equal(out.rows.some((row) => row.cells.some((cell) => cell.italic === true)), true);
  });

  test('the block follows the fragment’s last line, and only a commented fragment earns one', () => {
    const out = render(PREVIEW, {
      width: 16,
      height: 8,
      fragments: [{ start: 1, end: 2, comment: 'x' }, { start: 3, end: 3 }],
    });

    // At this pane the block spans 10 columns and its body wraps at 6.
    const block = 10;
    assert.deepEqual(plainRows(out), [
      '╭────────── 1/3╮',
      '│▏ 1 alpha     │',
      '│▏ 2 beta      │',
      blockRow(boxTop(block)),
      blockRow(boxBody('x', block)),
      blockRow(boxBottom(block)),
      '│▏ 3 gamma     │',
      '╰──────────────╯',
    ], 'the block sits where the comment row always sat, and a fragment with no comment earns nothing');
  });

  test('the body wraps inside the box, and four rows is all a long comment takes', () => {
    const out = render({ kind: 'text', lines: ['a'] }, {
      width: 24,
      height: 12,
      fragments: [{ start: 1, end: 1, comment: 'the quick brown fox jumps over the lazy dog and keeps running far away' }],
    });

    const block = 18;
    const bodyOf = (row) => row.slice(7, 7 + 14).trimEnd();
    assert.deepEqual(plainRows(out).slice(2, 8), [
      blockRow(boxTop(block)),
      blockRow(boxBody('the quick brow', block)),
      blockRow(boxBody('n fox jumps ov', block)),
      blockRow(boxBody('er the lazy do', block)),
      blockRow(boxBody('g and keeps r…', block)),
      blockRow(boxBottom(block)),
    ], 'four painted body rows, the fourth elided');
    assert.deepEqual(plainRows(out).slice(3, 7).map(bodyOf), [
      'the quick brow',
      'n fox jumps ov',
      'er the lazy do',
      'g and keeps r…',
    ], 'every row is exactly the body width, and the overflow is one ellipsis');
    assert.equal(plainRows(out).join('\n').includes('far away'), false, 'what does not fit is not painted');
    assert.equal(out.maxScroll, 0, 'one line and a five-row block still fit this pane');
  });

  test('a pane with no room for the box brackets the same rows with |', () => {
    // The reserved added cell costs one column, so the cheap frame needs it too.
    const out = render({ kind: 'text', lines: ['a', 'b'] }, {
      width: 10,
      height: 7,
      fragments: [{ start: 1, end: 1, comment: 'abcdef' }],
    });

    assert.equal(out.boxed, true, 'the pane keeps its own box; only the comment falls back');
    assert.deepEqual(plainRows(out).slice(2, 5).map((row) => row.slice(5, 9)), ['|ab|', '|cd|', '|ef|']);
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: '|', role: BOX_BORDER_ROLE },
      { text: 'ab', role: 'muted', italic: true },
      { text: '|', role: BOX_BORDER_ROLE },
      { text: '│', role: 'border' },
    ], 'the same text, roles and italic; only the frame is the cheap one');
    assert.equal(
      plainRows(out).slice(2, 5).every((row) => !/[╭╮╰╯│─]/.test(row.slice(5, 9))),
      true,
      'no corner is painted in a block that has none',
    );
  });

  test('the | frame caps and elides at four rows exactly as the box does', () => {
    const out = render({ kind: 'text', lines: ['a', 'b'] }, {
      width: 10,
      height: 7,
      fragments: [{ start: 1, end: 1, comment: 'abcdefghij' }],
    });

    const rows = plainRows(out).map((row) => row.slice(5, 9)).filter((cell) => cell.startsWith('|'));
    assert.deepEqual(rows, ['|ab|', '|cd|', '|ef|', '|g…|'], 'ten characters at two a row is four rows and an ellipsis');
  });

  test('the comment being typed paints the same block in the text role, its caret inside it', () => {
    const out = render(PREVIEW, { width: 24, height: 8, draftComment: { after: 2, text: 'draft' } });

    const block = 18;
    assert.deepEqual(plainRows(out), [
      '╭────────────────── 1/3╮',
      '│  1 alpha             │',
      '│  2 beta              │',
      blockRow(boxTop(block)),
      blockRow(boxBody('draft^', block)),
      blockRow(boxBottom(block)),
      '│  3 gamma             │',
      '╰──────────────────────╯',
    ]);
    assert.deepEqual(out.rows[4].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: '│', role: BOX_BORDER_ROLE },
      { text: boxBody('draft^', block).slice(1, -1), role: 'text', italic: true },
      { text: '│', role: BOX_BORDER_ROLE },
      { text: '│', role: 'border' },
    ], 'only the role differs from a stored comment');
  });

  test('an empty draft still shows its caret, and a long one keeps it inside the box', () => {
    const block = 18;
    const empty = render(PREVIEW, { width: 24, height: 8, draftComment: { after: 1, text: '' } });
    assert.equal(plainRows(empty)[3], blockRow(boxBody('^', block)), 'a bare box still says where typing goes');

    // At this pane the body wraps at 6 and the caret keeps its own cell.
    const narrow = 10;
    const long = render({ kind: 'text', lines: ['alpha', 'beta'] }, {
      width: 16,
      height: 10,
      draftComment: { after: 1, text: 'abcdefghijklmnopqrst' },
    });
    const rows = plainRows(long).filter((row) => row.startsWith('│    │') || row.startsWith('│    ╭') || row.startsWith('│    ╰'));
    assert.deepEqual(rows, [
      blockRow(boxTop(narrow)),
      blockRow(boxBody('abcde', narrow)),
      blockRow(boxBody('fghij', narrow)),
      blockRow(boxBody('klmno', narrow)),
      blockRow(boxBody('pqrst^', narrow)),
      blockRow(boxBottom(narrow)),
    ], 'the caret keeps its cell on every row, so the body wraps one column short');
    for (const row of plainRows(long)) assert.equal([...row].length, 16);
  });
});

describe('a whole-file note anchors its block above the first line (S6, S12)', () => {
  const PREVIEW = { kind: 'text', lines: ['alpha', 'beta'] };
  const BLOCK = 18;

  test('the note marks no line and its block paints above line 1 with the same chrome', () => {
    const out = render(PREVIEW, { width: 24, height: 8, fragments: [{ comment: 'the whole file' }] });

    assert.deepEqual(plainRows(out), [
      '╭────────────────── 1/2╮',
      blockRow(boxTop(BLOCK)),
      blockRow(boxBody('the whole file', BLOCK)),
      blockRow(boxBottom(BLOCK)),
      '│  1 alpha             │',
      '│  2 beta              │',
      '│                      │',
      '╰──────────────────────╯',
    ]);
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: '│', role: BOX_BORDER_ROLE },
      { text: boxBody('the whole file', BLOCK).slice(1, -1), role: 'muted', italic: true },
      { text: '│', role: BOX_BORDER_ROLE },
      { text: '│', role: 'border' },
    ], 'a whole-file comment is the same block a fragment comment paints');
    assert.deepEqual(out.rows[4].cells[1], { text: ' ', role: 'text' }, 'and it marks no line at all');
    assert.deepEqual(out.rows[5].cells[1], { text: ' ', role: 'text' });
  });

  test('the draft for a whole-file note paints in the same place, in the text role with its caret', () => {
    const out = render(PREVIEW, { width: 24, height: 9, draftComment: { after: 0, text: 'draft' } });

    assert.deepEqual(plainRows(out).slice(1, 4), [
      blockRow(boxTop(BLOCK)),
      blockRow(boxBody('draft^', BLOCK)),
      blockRow(boxBottom(BLOCK)),
    ]);
    assert.deepEqual(out.rows[2].cells[3], {
      text: boxBody('draft^', BLOCK).slice(1, -1),
      role: 'text',
      italic: true,
    });
    assert.equal(plainRows(out)[4], '│  1 alpha             │', 'the file still starts on its own line');
  });

  test('a long whole-file comment wraps inside its box and counts as preview rows', () => {
    const out = render({ kind: 'text', lines: ['a', 'b', 'c'] }, {
      width: 16,
      height: 5,
      fragments: [{ comment: 'one two three four' }],
    });

    // At this pane the block spans 10 columns and its body wraps at 6.
    const block = 10;
    assert.deepEqual(plainRows(out), [
      '╭────────── 1/3╮',
      blockRow(boxTop(block)),
      blockRow(boxBody('one tw', block)),
      blockRow(boxBody('o thre', block)),
      '╰──────────────╯',
    ]);
    assert.equal(out.maxScroll, 5, 'the anchored block rows are rows of the preview');
    for (const row of out.rows) assert.equal([...plainOf(row)].length, 16);
  });
});

describe('maxScroll counts the comment block rows (S12)', () => {
  const lines = Array.from({ length: 8 }, (_, index) => `line${index + 1}`);
  const PREVIEW = { kind: 'text', lines };
  const BLOCK = 10;

  test('the block rows are rows of the preview, so the last page is still full', () => {
    assert.equal(render(PREVIEW, { width: 12, height: 5 }).maxScroll, 5);

    const noted = render(PREVIEW, {
      width: 16,
      height: 5,
      fragments: [{ start: 1, end: 1, comment: 'note' }, { start: 8, end: 8, comment: 'last' }],
      draftComment: { after: 5, text: 'draft' },
    });
    assert.equal(noted.maxScroll, 14, 'three three-row blocks are nine more rows under eight lines');

    const end = render(PREVIEW, {
      width: 16,
      height: 5,
      scroll: 999,
      fragments: [{ start: 8, end: 8, comment: 'note' }],
    });
    assert.equal(end.maxScroll, 8, 'the last page starts on the block the last line earns');
    assert.deepEqual(plainRows(end), [
      '╭────────── 8/8╮',
      blockRow(boxTop(BLOCK)),
      blockRow(boxBody('note', BLOCK)),
      blockRow(boxBottom(BLOCK)),
      '╰──────────────╯',
    ], 'the last page reaches the bottom of the block under the last line');
  });

  test('the pane line total, the gutter and the mark column never move for the block', () => {
    const small = Array.from({ length: 8 }, (_, index) => `line${index + 1}`);
    const plain = render({ kind: 'text', lines: small }, { width: 16, height: 9 });
    const noted = render({ kind: 'text', lines: small }, {
      width: 16,
      height: 9,
      fragments: [{ start: 2, end: 2, comment: 'note' }],
    });

    const before = plainRows(plain);
    const after = plainRows(noted);
    assert.equal(after[0], before[0], 'the position label and the pane total are unchanged');
    assert.equal(after[1], before[1], 'line 1 paints exactly as before');
    assert.equal(after[2], '│▏ 2 line2     │', 'line 2 keeps its gutter, the mark in its own cell');
    assert.equal(after[6], before[3], 'line 3 still starts in the same column after the block');
  });
});

// S5: the confirmation that asks before a stored fragment goes. It paints in the
// same chrome a comment row uses — indented to the code column, behind the
// fragment's `▏` — states which fragment it is, and carries no caret because
// nothing about it is typed.
describe('a confirmation row states which fragment goes (S5)', () => {
  const PREVIEW = { kind: 'text', lines: ['alpha', 'beta', 'gamma'] };

  test('it paints after the fragment it names, in the error role and with no caret', () => {
    const out = render(PREVIEW, {
      width: 24,
      height: 12,
      fragments: [{ start: 1, end: 2, comment: 'check this' }],
      confirmComment: { after: 2, text: 'delete lines 1-2' },
    });

    assert.deepEqual(plainRows(out), [
      '╭────────────────── 1/3╮',
      '│▏ 1 alpha             │',
      '│▏ 2 beta              │',
      blockRow(boxTop(18)),
      blockRow(boxBody('check this', 18)),
      blockRow(boxBottom(18)),
      blockRow(boxTop(18)),
      blockRow(boxBody('delete lines 1', 18)),
      blockRow(boxBody('-2', 18)),
      blockRow(boxBottom(18)),
      '│  3 gamma             │',
      '╰──────────────────────╯',
    ], 'the confirmation is the same block, under the comment it would take with it');
    assert.deepEqual(out.rows[7].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: '│', role: BOX_BORDER_ROLE },
      { text: boxBody('delete lines 1', 18).slice(1, -1), role: 'error', italic: true },
      { text: '│', role: BOX_BORDER_ROLE },
      { text: '│', role: 'border' },
    ], 'only the role differs: the confirmation keeps the destructive one');
    assert.equal(out.rows.some((row) => plainOf(row).includes('^')), false, 'a confirmation is never typed');
  });

  test('its row is a row of the preview, so a scroll reaches it and maxScroll counts it', () => {
    const lines = Array.from({ length: 8 }, (_, index) => `line${index + 1}`);
    const out = render({ kind: 'text', lines }, {
      width: 24,
      height: 5,
      scroll: 999,
      confirmComment: { after: 8, text: 'delete line 8' },
    });

    assert.equal(out.maxScroll, 8, 'eight lines and the confirmation block are eleven rows by three');
    assert.deepEqual(plainRows(out), [
      '╭────────────────── 8/8╮',
      blockRow(boxTop(18)),
      blockRow(boxBody('delete line 8', 18)),
      blockRow(boxBottom(18)),
      '╰──────────────────────╯',
    ], 'the last page reaches the confirmation under the last line');
  });

  test('PRESERVE: without a confirmation the pane paints exactly as before', () => {
    const withNone = render(PREVIEW, { width: 16, height: 6, confirmComment: undefined });

    assert.deepEqual(withNone, render(PREVIEW, { width: 16, height: 6 }));
    assert.deepEqual(plainRows(withNone), [
      '╭────────── 1/3╮',
      '│  1 alpha     │',
      '│  2 beta      │',
      '│  3 gamma     │',
      '│              │',
      '╰──────────────╯',
    ]);
  });
});

describe('every row keeps the pane width and the painted cell shape (S1, S8, S10)', () => {
  const LINES = Array.from({ length: 12 }, (_, index) => `const value${index + 1} = compute(${index + 1});`);

  test('a marked, focused, commented and diffed frame is still exactly `width` wide', () => {
    const out = render({ kind: 'text', lines: LINES }, {
      width: 40,
      height: 12,
      addedRanges: [{ start: 1, count: 2 }],
      fragments: [{ start: 2, end: 4, comment: 'this needs a boundary check' }],
      focus: { line: 3, selection: { from: 5, to: 3 }, keepVisible: true },
      draftComment: { after: 4, text: 'and a test' },
    });

    assert.equal(out.rows.length, 12);
    // The frame really holds all four: the fragment mark, the focus band, a
    // comment and the added line's number role.
    assert.equal(out.rows.some((row) => plainOf(row).includes(MARK)), true, 'the mark is painted');
    assert.equal(out.rows.some((row) => row.cells.some((cell) => cell.bg === 'selectedBg')), true, 'the band is painted');
    assert.equal(out.rows.some((row) => plainOf(row).includes('boundary')), true, 'the comment is painted');
    assert.equal(out.rows.some((row) => plainOf(row).includes('╰')), true, 'inside the block it earns (S12)');
    assert.equal(out.rows.some((row) => row.cells.some((cell) => cell.role === ADDED_LINE_ROLE)), true, 'the number role is painted');
    for (const row of out.rows) {
      assert.equal([...plainOf(row)].length, 40, `the row is the pane's width: ${plainOf(row)}`);
      for (const cell of row.cells) {
        assert.equal(typeof cell.text, 'string');
        assert.equal(typeof cell.role, 'string');
        assert.equal(
          Object.keys(cell).every((key) => ['text', 'role', 'bg', 'italic'].includes(key)),
          true,
          `the cell keeps its { text, role, bg?, italic? } shape: ${JSON.stringify(cell)}`,
        );
        if (cell.bg !== undefined) assert.equal(typeof cell.bg, 'string');
        if (cell.italic !== undefined) assert.equal(cell.italic, true, 'a cell is italic prose or it is not');
      }
    }
  });

  test('a comment is painted as terminal-safe plain text, never its own escapes', () => {
    const out = render({ kind: 'text', lines: ['alpha'] }, {
      width: 24,
      height: 6,
      fragments: [{ start: 1, end: 1, comment: '\u001b[31mred\u001b[0m' }],
      draftComment: { after: 1, text: '\u001b[1mbold' },
    });

    assert.equal(out.rows.some((row) => textOf(row).includes('\u001b')), false, 'the pane paints no ANSI itself');
    assert.equal(plainRows(out).some((row) => row.includes('red')), true);
  });

  test('the pane requires nothing, so it reads no file and spawns no process', () => {
    const source = readFileSync(join(__dirname, '..', 'lib', 'files-preview.js'), 'utf8');
    assert.equal(/require\s*\(/.test(source), false, 'the pane composes from what it is handed');
  });
});

// ---------------------------------------------------------------------------
// T2 (S4, S6): a fragment is painted as a BLOCK — the comment box around its
// comment wears the fragment role on its whole border, every row a stored
// fragment covers carries that role as a background (the way an edit's diff
// row is painted), and a line the comparison added wears a `+` cell immediately
// left of its number, reserved on every numbered row so the code never moves.

describe('a fragment’s comment box wears the fragment role (S4)', () => {
  const PREVIEW = { kind: 'text', lines: ['alpha', 'beta', 'gamma'] };

  test('every border cell of the box is the fragment role, never the light border', () => {
    const out = render(PREVIEW, { width: 24, height: 9, fragments: [{ start: 1, end: 1, comment: 'note' }] });

    // The block starts at the code column — the mark column, the reserved added
    // cell, the number and the gap — and spends the rest of the interior.
    const block = 18;
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: boxTop(block), role: FRAGMENT_MARK_ROLE },
      { text: '│', role: 'border' },
    ], 'the top rule is one run in the fragment role, at the code column');
    assert.deepEqual(out.rows[3].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: '│', role: FRAGMENT_MARK_ROLE },
      { text: boxBody('note', block).slice(1, -1), role: 'muted', italic: true },
      { text: '│', role: FRAGMENT_MARK_ROLE },
      { text: '│', role: 'border' },
    ], 'both sides of the box wear the fragment role; the body keeps its own');
    assert.deepEqual(out.rows[4].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: boxBottom(block), role: FRAGMENT_MARK_ROLE },
      { text: '│', role: 'border' },
    ]);
    // The pane's own box keeps the light border role: only the comment's frame is
    // the fragment's.
    assert.deepEqual(out.rows[0].cells[0], { text: '╭', role: 'border' });
    assert.deepEqual(out.rows[2].cells[0], { text: '│', role: 'border' });
  });

  test('the | frame wears the same fragment role as the box', () => {
    const out = render({ kind: 'text', lines: ['a', 'b'] }, {
      width: 10,
      height: 7,
      fragments: [{ start: 1, end: 1, comment: 'abcdef' }],
    });

    assert.equal(out.boxed, true, 'the pane keeps its own box; only the comment falls back');
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: '    ', role: 'text' },
      { text: '|', role: FRAGMENT_MARK_ROLE },
      { text: 'ab', role: 'muted', italic: true },
      { text: '|', role: FRAGMENT_MARK_ROLE },
      { text: '│', role: 'border' },
    ], 'the cheap frame is never the light border either');
    assert.equal(
      out.rows.filter((row) => row.cells.some((cell) => cell.text === '|')).length > 0,
      true,
      'the fallback is really painted',
    );
  });
});

describe('a stored fragment paints its whole row as a block (S4)', () => {
  const PREVIEW = { kind: 'text', lines: ['alpha', 'beta', 'gamma'] };

  test('every cell of a covered line carries the fragment role as its background', () => {
    const out = render(PREVIEW, { width: 16, height: 6, fragments: [{ start: 2, end: 2 }] });

    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border', bg: BAND },
      { text: MARK, role: FRAGMENT_MARK_ROLE, bg: BAND },
      { text: ' 2', role: 'dim', bg: BAND },
      { text: ' beta'.padEnd(11), role: 'text', bg: BAND },
      { text: '│', role: 'border', bg: BAND },
    ], 'the whole row is banded in the fragment role, not merely the mark cell');
    for (const index of [1, 3, 4]) {
      assert.equal(
        out.rows[index].cells.some((cell) => cell.bg !== undefined),
        false,
        `row ${index} is outside the fragment and carries no band`,
      );
    }
  });

  test('the band is a background-slot role, and it is customMessageBg', () => {
    const out = render(PREVIEW, { width: 16, height: 6, fragments: [{ start: 2, end: 2 }] });

    assert.equal(BAND, 'customMessageBg', 'the background sibling of the mark role');
    assert.equal(
      BACKGROUND_ROLES.includes(BAND),
      true,
      'the only tokens `theme.bg` resolves: anything else throws Unknown theme color',
    );
    assert.equal(
      out.rows[2].cells.every((cell) => cell.bg === 'customMessageBg'),
      true,
      'so the pane asks a token a real theme answers',
    );
    // The mark column and the comment frame keep the FOREGROUND role, which is why the
    // band is a second name and not a repaint of the cell.
    assert.equal(FRAGMENT_MARK_ROLE, 'customMessageLabel');
    assert.notEqual(BAND, FRAGMENT_MARK_ROLE);
  });

  test('a covered line that wraps bands every row it paints', () => {
    const out = render({ kind: 'text', lines: ['abcdefghij', 'second'] }, {
      width: 12,
      height: 6,
      fragments: [{ start: 1, end: 1 }],
    });

    for (const index of [1, 2]) {
      assert.equal(
        out.rows[index].cells.every((cell) => cell.bg === BAND),
        true,
        `row ${index} belongs to the covered line`,
      );
    }
  });

  test('PRESERVE: the comment row under a fragment stays outside the band', () => {
    const out = render(PREVIEW, { width: 24, height: 10, fragments: [{ start: 1, end: 1, comment: 'note' }] });

    assert.equal(
      out.rows[1].cells.every((cell) => cell.bg === BAND),
      true,
      'the covered line is banded',
    );
    for (const index of [2, 3, 4]) {
      assert.equal(
        out.rows[index].cells.some((cell) => cell.bg !== undefined),
        false,
        `block row ${index} carries no band`,
      );
    }
  });

  test('PRESERVE: the focus always wins over the fragment background', () => {
    const focused = render(PREVIEW, { width: 16, height: 6, focus: { line: 2 }, fragments: [{ start: 2, end: 2 }] });
    assert.deepEqual(
      focused.rows[2].cells.map((cell) => cell.bg),
      ['selectedBg', 'selectedBg', 'selectedBg', 'selectedBg', 'selectedBg'],
      'the focused row keeps the band every focused row of this repo wears',
    );

    const choosing = render(PREVIEW, {
      width: 16,
      height: 6,
      focus: { line: 1, selection: { from: 2, to: 2 } },
      fragments: [{ start: 2, end: 2 }],
    });
    assert.deepEqual(
      choosing.rows[2].cells.map((cell) => cell.bg),
      ['selectedBg', 'selectedBg', 'selectedBg', 'selectedBg', 'selectedBg'],
      'the range being chosen keeps the same band',
    );
  });

  test('PRESERVE: conjoining fragments still paint three rows in one role', () => {
    const out = render(PREVIEW, {
      width: 16,
      height: 6,
      fragments: [{ start: 1, end: 2 }, { start: 2, end: 3 }],
    });

    for (const index of [1, 2, 3]) {
      assert.equal(
        out.rows[index].cells.every((cell) => cell.bg === BAND),
        true,
        `row ${index} is covered`,
      );
    }
    assert.equal(out.rows[4].cells.some((cell) => cell.bg !== undefined), false, 'the empty row below is not');
  });

  test('PRESERVE: a line the range marks but nothing stored does not band', () => {
    const out = render(PREVIEW, { width: 16, height: 6, focus: { line: 3, selection: { from: 2, to: 2 } } });

    assert.equal(
      out.rows[2].cells.map((cell) => cell.bg).every((bg) => bg === 'selectedBg'),
      true,
      'the range keeps the focus band',
    );
    assert.equal(out.rows[1].cells.some((cell) => cell.bg !== undefined), false);
  });
});

describe('an added line wears a + cell left of its number (S6)', () => {
  const PREVIEW = { kind: 'text', lines: ['alpha', 'beta'] };

  test('the + sits immediately left of the number, in the added role with it', () => {
    const out = render(PREVIEW, { width: 16, height: 5, addedRanges: [{ start: 1, count: 1 }] });

    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '+1', role: ADDED_LINE_ROLE },
      { text: ' alpha'.padEnd(11), role: 'text' },
      { text: '│', role: 'border' },
    ], 'the icon is glued to the number, in the role the number wears');
    assert.equal(ADDED_LINE_ROLE, 'toolDiffAdded', 'the role the edit card paints an addition with');
  });

  test('PRESERVE: a line outside the change reserves the cell blank, keeping the code column', () => {
    const added = render(PREVIEW, { width: 16, height: 5, addedRanges: [{ start: 1, count: 1 }] });
    const plain = render(PREVIEW, { width: 16, height: 5 });

    assert.deepEqual(added.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' 2', role: 'dim' },
      { text: ' beta'.padEnd(11), role: 'text' },
      { text: '│', role: 'border' },
    ], 'the reserved cell is blank and the number keeps its dim role');
    // The reserved cell costs one column on EVERY numbered row, so the code never
    // shifts between an added line and the line under it.
    assert.equal(plainOf(added.rows[1]).indexOf('alpha'), plainOf(added.rows[2]).indexOf('beta'));
    assert.equal(plainOf(added.rows[1]).length, 16);
    assert.equal(plainOf(added.rows[2]).length, 16);
    assert.deepEqual(plain.rows[2].cells, added.rows[2].cells, 'a line outside the change paints the same either way');
  });

  test('PRESERVE: a marked added line paints the mark, then the + and the number', () => {
    const out = render(PREVIEW, {
      width: 16,
      height: 5,
      addedRanges: [{ start: 2, count: 1 }],
      fragments: [{ start: 2, end: 2 }],
    });

    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border', bg: BAND },
      { text: MARK, role: FRAGMENT_MARK_ROLE, bg: BAND },
      { text: '+2', role: ADDED_LINE_ROLE, bg: BAND },
      { text: ' beta'.padEnd(11), role: 'text', bg: BAND },
      { text: '│', role: 'border', bg: BAND },
    ], 'the selection mark, the addition icon and the number stand in different cells');
  });

  test('PRESERVE: a continuation row reserves the cell blank too', () => {
    const out = render({ kind: 'text', lines: ['abcdefghij', 'second'] }, {
      width: 12,
      height: 5,
      addedRanges: [{ start: 1, count: 1 }],
    });

    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '  ', role: 'dim' },
      { text: ' ghij  ', role: 'text' },
      { text: '│', role: 'border' },
    ], 'the continuation has no number, so its reserved cell is blank with the gutter');
  });
});
