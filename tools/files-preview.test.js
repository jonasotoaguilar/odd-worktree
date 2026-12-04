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

const { previewRows, FRAGMENT_MARK_ROLE, ADDED_LINE_ROLE } = require('../lib/files-preview.js');

// S1/S11: the mark a fragment earns, in the columns of this suite.
const MARK = '\u258f'; // ▏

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
      '│ 1 alpha      │',
      '│ 2 beta       │',
      '│ 3 gamma      │',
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
    // The mark column, then the dim gutter, then the text, one gap between them.
    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '1', role: 'dim' },
      { text: ' alpha'.padEnd(12), role: 'text' },
      { text: '│', role: 'border' },
    ]);
    // A row past the end of the file is an empty boxed row, not a short one.
    assert.deepEqual(out.rows[4].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' ', role: 'dim' },
      { text: ' '.repeat(12), role: 'text' },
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

    const top = render(preview, { width: 12, height: 5 });
    assert.equal(top.boxed, true);
    assert.equal(top.maxScroll, 7);
    assert.deepEqual(plainRows(top), [
      '╭───── 1/10╮',
      '│  1 line1 │',
      '│  2 line2 │',
      '│  3 line3 │',
      '╰──────────╯',
    ]);

    const middle = render(preview, { width: 12, height: 5, scroll: 2 });
    assert.deepEqual(plainRows(middle), [
      '╭───── 3/10╮',
      '│  3 line3 │',
      '│  4 line4 │',
      '│  5 line5 │',
      '╰──────────╯',
    ]);

    const end = render(preview, { width: 12, height: 5, scroll: 999 });
    assert.deepEqual(plainRows(end), [
      '╭───── 8/10╮',
      '│  8 line8 │',
      '│  9 line9 │',
      '│ 10 line10│',
      '╰──────────╯',
    ]);
  });
});

describe('a long line wraps under the same text column (S11)', () => {
  test('a wrapped line is numbered once and its continuation keeps the column', () => {
    const out = render({ kind: 'text', lines: ['abcdefghij'] }, { width: 12, height: 5 });

    assert.equal(out.boxed, true);
    assert.equal(out.maxScroll, 0);
    assert.deepEqual(plainRows(out), [
      '╭────── 1/1╮',
      '│ 1 abcdefg│',
      '│   hij    │',
      '│          │',
      '╰──────────╯',
    ]);
    // The continuation row leaves its gutter blank and starts its text in the
    // same column as the first row's text.
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' ', role: 'dim' },
      { text: ' hij'.padEnd(8), role: 'text' },
      { text: '│', role: 'border' },
    ]);
  });

  test('a scroll that stops inside a wrapped line still reports that line', () => {
    const preview = { kind: 'text', lines: ['abcdefghij', 'second'] };
    const out = render(preview, { width: 12, height: 4, scroll: 1 });

    assert.equal(out.maxScroll, 1);
    assert.equal(plainRows(out)[0], '╭────── 1/2╮');
    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' ', role: 'dim' },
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
      width: 12,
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
      { text: '1', role: 'dim' },
      { text: ' \x1b[31mabcdefg', role: 'text' },
      { text: '│', role: 'border' },
    ]);
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' ', role: 'dim' },
      { text: ' hij\x1b[0m'.padEnd(12), role: 'text' },
      { text: '│', role: 'border' },
    ]);
    // The gutter keeps its dim tone and the colour arrives on the text role only.
    for (const row of out.rows) assert.equal(METRICS.visibleWidth(textOf(row)), 12);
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
      { text: '1', role: 'dim' },
      { text: ' alpha'.padEnd(8), role: 'text' },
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
      '│   Binary file — previ│',
      '│   ew not available.  │',
      '╰──────────────────────╯',
    ]);
    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' ', role: 'dim' },
      { text: ' Binary file — previ', role: 'text' },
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
    assert.deepEqual(out.rows[1].cells[3], { text: ' Cannot read nope.tx', role: 'text' });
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
    const numbers = out.rows.slice(1, 251).map((row) => plainOf(row).slice(2, 5).trim());
    assert.deepEqual(numbers, lines.map((_, index) => String(index + 1)), 'every line is painted, in order');
    assert.equal(plainOf(out.rows[250]).startsWith('│ 250 line 250'), true);
    assert.equal(plainOf(out.rows[0]).endsWith(' 1/250╮'), true, 'a whole file reads 1/250');
    assert.equal(out.rows.some((row) => plainOf(row).includes('+')), false, 'no plus on the label');
    assert.equal(out.rows.some((row) => plainOf(row).includes('truncated')), false, 'no truncation notice');
  });

  test('a short pane reaches the last line by scrolling, with no notice and no plus', () => {
    const out = render({ kind: 'text', lines }, { width: 24, height: 6, scroll: 999 });

    assert.equal(out.maxScroll, 246);
    assert.equal(plainOf(out.rows[0]).endsWith(' 247/250╮'), true);
    assert.equal(plainOf(out.rows[4]).startsWith('│ 250 line 250'), true, 'the file tail is reachable');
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
    const zero = render(preview, { width: 12, height: 5, scroll: 0 });
    assert.deepEqual(render(preview, { width: 12, height: 5, scroll: -4 }), zero);

    const end = render(preview, { width: 12, height: 5, scroll: 999 });
    assert.equal(end.maxScroll, 7);
    assert.equal(plainRows(end)[0], '╭───── 8/10╮');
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
    assert.deepEqual(plainRows(out), [' '.repeat(13) + '1/1', ' 1' + ' alpha'.padEnd(14)]);
    assert.deepEqual(out.rows[1].cells, [
      { text: ' ', role: 'text' },
      { text: '1', role: 'dim' },
      { text: ' alpha'.padEnd(14), role: 'text' },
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

// S10: an added line colours ONLY its line number — in the `edit` card's addition
// role — and no cell of the pane carries a background for the diff any more, so the
// band a focus or a fragment selection wears can never be confused with it. A
// continuation row of an added line, and a line outside the change, keep the dim
// number they always had.
describe('an added line colours only its number (S10)', () => {
  const preview = { kind: 'text', lines: ['alpha', 'beta'] };

  test('the number alone wears the addition role, out to the pane width', () => {
    const out = render(preview, { width: 16, height: 5, addedRanges: [{ start: 1, count: 1 }] });

    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '1', role: ADDED_LINE_ROLE },
      { text: ' alpha'.padEnd(12), role: 'text' },
      { text: '│', role: 'border' },
    ]);
    assert.equal(ADDED_LINE_ROLE, 'toolDiffAdded', 'the role the edit card paints an addition with');
    // The role costs no width, and no cell is banded for the diff.
    assert.equal(plainOf(out.rows[1]).length, 16, 'the number role never changes the row width');
    assert.equal(out.rows.some((row) => row.cells.some((cell) => cell.bg !== undefined)), false);
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: '2', role: 'dim' },
      { text: ' beta'.padEnd(12), role: 'text' },
      { text: '│', role: 'border' },
    ], 'a line outside the change paints exactly as today');
  });

  test('a wrapped continuation row of an added line keeps its dim blank gutter', () => {
    const out = render({ kind: 'text', lines: ['abcdefghij', 'second'] }, {
      width: 12,
      height: 5,
      addedRanges: [{ start: 1, count: 1 }],
    });

    assert.deepEqual(plainRows(out), [
      '╭────── 1/2╮',
      '│ 1 abcdefg│',
      '│   hij    │',
      '│ 2 second │',
      '╰──────────╯',
    ]);
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: ' ', role: 'text' },
      { text: ' ', role: 'dim' },
      { text: ' hij'.padEnd(8), role: 'text' },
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
      '│ 1 alpha      │',
      '│ 2 beta       │',
      '│ 3 gamma      │',
      '│              │',
      '╰──────────────╯',
    ]);
    assert.deepEqual(plainRows(marked), [
      '╭────────── 1/3╮',
      '│ 1 alpha      │',
      '│▏2 beta       │',
      '│ 3 gamma      │',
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
      { text: '1', role: 'dim' },
      { text: ' alpha'.padEnd(12), role: 'text' },
      { text: '│', role: 'border' },
    ]);
    assert.deepEqual(out.rows[2].cells, [
      { text: '│', role: 'border' },
      { text: MARK, role: FRAGMENT_MARK_ROLE },
      { text: '2', role: 'dim' },
      { text: ' beta'.padEnd(12), role: 'text' },
      { text: '│', role: 'border' },
    ], 'the mark sits between the border and the number, in the extra column');
    // S11: the mark is a name, and it is the one the list paints a file holding
    // fragments with — never a colour and never the whole-file mark's role.
    assert.equal(FRAGMENT_MARK_ROLE, 'customMessageLabel');
  });

  test('the range being chosen marks its lines too, in either order', () => {
    const out = render(PREVIEW, { width: 16, height: 6, focus: { line: 1, selection: { from: 3, to: 2 } } });

    assert.deepEqual(plainRows(out), [
      '╭────────── 1/3╮',
      '│ 1 alpha      │',
      '│▏2 beta       │',
      '│▏3 gamma      │',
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
      '│▏1 abcdefg│',
      '│   hij    │',
      '│ 2 second │',
      '╰──────────╯',
    ]);
    assert.deepEqual(out.rows[2].cells[1], { text: ' ', role: 'text' }, 'the continuation has no mark of its own');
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
      { text: '│', role: 'border' },
      { text: MARK, role: FRAGMENT_MARK_ROLE },
      { text: '2', role: ADDED_LINE_ROLE },
      { text: ' beta'.padEnd(12), role: 'text' },
      { text: '│', role: 'border' },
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
      { text: '2', role: 'dim', bg: 'selectedBg' },
      { text: ' beta'.padEnd(12), role: 'text', bg: 'selectedBg' },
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
      '│ 2 line2  │',
      '│ 3 line3  │',
      '│ 4 line4  │',
      '╰──────────╯',
    ]);
    assert.deepEqual(frame({ line: 5, keepVisible: true }), [
      '╭────── 3/8╮',
      '│ 3 line3  │',
      '│ 4 line4  │',
      '│ 5 line5  │',
      '╰──────────╯',
    ]);
    // Both ends clamp: the first line paints the first page, the last the last one.
    assert.deepEqual(frame({ line: 1, keepVisible: true }), [
      '╭────── 1/8╮',
      '│ 1 line1  │',
      '│ 2 line2  │',
      '│ 3 line3  │',
      '╰──────────╯',
    ]);
    assert.deepEqual(frame({ line: 8, keepVisible: true }), [
      '╭────── 6/8╮',
      '│ 6 line6  │',
      '│ 7 line7  │',
      '│ 8 line8  │',
      '╰──────────╯',
    ]);
    // Without keepVisible the scroll the reader asked for stands.
    assert.equal(plainRows(render(long, { width: 12, height: 5, scroll: 0, focus: { line: 4 } }))[0], '╭────── 1/8╮');
  });
});

describe('a fragment comment paints under its last line (S8, D1)', () => {
  const PREVIEW = { kind: 'text', lines: ['alpha', 'beta', 'gamma'] };

  test('the comment is one row at the code column, marked and muted', () => {
    const out = render(PREVIEW, { width: 24, height: 8, fragments: [{ start: 2, end: 2, comment: 'check this' }] });

    assert.deepEqual(plainRows(out), [
      '╭────────────────── 1/3╮',
      '│ 1 alpha              │',
      '│▏2 beta               │',
      '│   ▏ check this       │',
      '│ 3 gamma              │',
      '│                      │',
      '│                      │',
      '╰──────────────────────╯',
    ]);
    assert.deepEqual(out.rows[3].cells, [
      { text: '│', role: 'border' },
      { text: '   ', role: 'text' },
      { text: MARK, role: FRAGMENT_MARK_ROLE },
      { text: ' check this       ', role: 'muted' },
      { text: '│', role: 'border' },
    ]);
  });

  test('the comment row follows the fragment’s last line, and only a commented fragment earns one', () => {
    const out = render(PREVIEW, {
      width: 16,
      height: 8,
      fragments: [{ start: 1, end: 2, comment: 'x' }, { start: 3, end: 3 }],
    });

    assert.deepEqual(plainRows(out), [
      '╭────────── 1/3╮',
      '│▏1 alpha      │',
      '│▏2 beta       │',
      '│   ▏ x        │',
      '│▏3 gamma      │',
      '│              │',
      '│              │',
      '╰──────────────╯',
    ]);
  });

  test('a long comment wraps inside the pane width through the injected wrapper', () => {
    const calls = [];
    const metrics = {
      ...METRICS,
      wrapTextWithAnsi(text, width) {
        calls.push({ text, width });
        return plainChunks(text, width);
      },
    };
    const out = render({ kind: 'text', lines: ['alpha', 'beta'] }, {
      width: 16,
      height: 8,
      fragments: [{ start: 2, end: 2, comment: 'one two three four' }],
      metrics,
    });

    assert.deepEqual(calls, [{ text: 'one two three four', width: 9 }], 'the comment asks for the room left of the pane');
    assert.deepEqual(plainRows(out), [
      '╭────────── 1/2╮',
      '│ 1 alpha      │',
      '│▏2 beta       │',
      '│   ▏ one two t│',
      '│   ▏ hree four│',
      '│              │',
      '│              │',
      '╰──────────────╯',
    ]);
    for (const row of out.rows) assert.equal([...plainOf(row)].length, 16, 'a wrapped comment never overflows the pane');
  });

  test('the comment being typed paints the same shape in the text role with its caret', () => {
    const out = render(PREVIEW, { width: 24, height: 8, draftComment: { after: 2, text: 'draft' } });

    assert.deepEqual(plainRows(out), [
      '╭────────────────── 1/3╮',
      '│ 1 alpha              │',
      '│ 2 beta               │',
      '│   ▏ draft^           │',
      '│ 3 gamma              │',
      '│                      │',
      '│                      │',
      '╰──────────────────────╯',
    ]);
    assert.deepEqual(out.rows[3].cells, [
      { text: '│', role: 'border' },
      { text: '   ', role: 'text' },
      { text: MARK, role: FRAGMENT_MARK_ROLE },
      { text: ' draft^           ', role: 'text' },
      { text: '│', role: 'border' },
    ]);
  });

  test('an empty draft still shows its caret, and a long one keeps it inside the pane', () => {
    const empty = render(PREVIEW, { width: 24, height: 8, draftComment: { after: 1, text: '' } });
    assert.equal(plainRows(empty)[2], '│   ▏ ^                │');

    const long = render(PREVIEW, { width: 16, height: 9, draftComment: { after: 1, text: 'abcdefghijklmnopqrst' } });
    const rows = plainRows(long).filter((row) => row.includes(MARK));
    assert.deepEqual(rows, [
      '│   ▏ abcdefgh │',
      '│   ▏ ijklmnop │',
      '│   ▏ qrst^    │',
    ]);
    for (const row of plainRows(long)) assert.equal([...row].length, 16);
  });
});

describe('a whole-file note anchors its comment above the first line (S6)', () => {
  const PREVIEW = { kind: 'text', lines: ['alpha', 'beta'] };

  test('the note marks no line and its comment paints above line 1 with the same chrome', () => {
    const out = render(PREVIEW, { width: 24, height: 8, fragments: [{ comment: 'the whole file' }] });

    assert.deepEqual(plainRows(out), [
      '╭────────────────── 1/2╮',
      '│   ▏ the whole file   │',
      '│ 1 alpha              │',
      '│ 2 beta               │',
      '│                      │',
      '│                      │',
      '│                      │',
      '╰──────────────────────╯',
    ]);
    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: '   ', role: 'text' },
      { text: MARK, role: FRAGMENT_MARK_ROLE },
      { text: ' the whole file   ', role: 'muted' },
      { text: '│', role: 'border' },
    ], 'a whole-file comment is the same row a fragment comment paints');
    assert.deepEqual(out.rows[2].cells[1], { text: ' ', role: 'text' }, 'and it marks no line at all');
    assert.deepEqual(out.rows[3].cells[1], { text: ' ', role: 'text' });
  });

  test('the draft for a whole-file note paints in the same place, in the text role with its caret', () => {
    const out = render(PREVIEW, { width: 24, height: 8, draftComment: { after: 0, text: 'draft' } });

    assert.equal(plainRows(out)[1], '│   ▏ draft^           │');
    assert.deepEqual(out.rows[1].cells, [
      { text: '│', role: 'border' },
      { text: '   ', role: 'text' },
      { text: MARK, role: FRAGMENT_MARK_ROLE },
      { text: ' draft^           ', role: 'text' },
      { text: '│', role: 'border' },
    ]);
    assert.equal(plainRows(out)[2], '│ 1 alpha              │', 'the file still starts on its own line');
  });

  test('a long whole-file comment wraps inside the pane and counts as preview rows', () => {
    const out = render({ kind: 'text', lines: ['a', 'b', 'c'] }, {
      width: 16,
      height: 5,
      fragments: [{ comment: 'one two three four' }],
    });

    assert.deepEqual(plainRows(out), [
      '╭────────── 1/3╮',
      '│   ▏ one two t│',
      '│   ▏ hree four│',
      '│ 1 a          │',
      '╰──────────────╯',
    ]);
    assert.equal(out.maxScroll, 2, 'the anchored rows are rows of the preview');
    for (const row of out.rows) assert.equal([...plainOf(row)].length, 16);
  });
});

describe('maxScroll counts the comment rows (S8)', () => {
  const lines = Array.from({ length: 8 }, (_, index) => `line${index + 1}`);
  const PREVIEW = { kind: 'text', lines };

  test('the comment rows are rows of the preview, so the last page is still full', () => {
    assert.equal(render(PREVIEW, { width: 12, height: 5 }).maxScroll, 5);

    const noted = render(PREVIEW, {
      width: 16,
      height: 5,
      fragments: [{ start: 1, end: 1, comment: 'note' }, { start: 8, end: 8, comment: 'last' }],
      draftComment: { after: 5, text: 'draft' },
    });
    assert.equal(noted.maxScroll, 8, 'three comment rows are three more rows');

    const end = render(PREVIEW, {
      width: 16,
      height: 5,
      scroll: 999,
      fragments: [{ start: 8, end: 8, comment: 'note' }],
    });
    assert.equal(end.maxScroll, 6);
    assert.deepEqual(plainRows(end), [
      '╭────────── 7/8╮',
      '│ 7 line7      │',
      '│▏8 line8      │',
      '│   ▏ note     │',
      '╰──────────────╯',
    ], 'the last page reaches the comment under the last line');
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
      height: 8,
      fragments: [{ start: 1, end: 2, comment: 'check this' }],
      confirmComment: { after: 2, text: 'delete lines 1-2' },
    });

    assert.deepEqual(plainRows(out), [
      '╭────────────────── 1/3╮',
      '│▏1 alpha              │',
      '│▏2 beta               │',
      '│   ▏ check this       │',
      '│   ▏ delete lines 1-2 │',
      '│ 3 gamma              │',
      '│                      │',
      '╰──────────────────────╯',
    ]);
    assert.deepEqual(out.rows[4].cells, [
      { text: '│', role: 'border' },
      { text: '   ', role: 'text' },
      { text: MARK, role: FRAGMENT_MARK_ROLE },
      { text: ' delete lines 1-2 ', role: 'error' },
      { text: '│', role: 'border' },
    ]);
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

    assert.equal(out.maxScroll, 6, 'eight lines and the confirmation are nine rows by three');
    assert.deepEqual(plainRows(out), [
      '╭────────────────── 7/8╮',
      '│ 7 line7              │',
      '│ 8 line8              │',
      '│   ▏ delete line 8    │',
      '╰──────────────────────╯',
    ], 'the last page reaches the confirmation under the last line');
  });

  test('PRESERVE: without a confirmation the pane paints exactly as before', () => {
    const withNone = render(PREVIEW, { width: 16, height: 6, confirmComment: undefined });

    assert.deepEqual(withNone, render(PREVIEW, { width: 16, height: 6 }));
    assert.deepEqual(plainRows(withNone), [
      '╭────────── 1/3╮',
      '│ 1 alpha      │',
      '│ 2 beta       │',
      '│ 3 gamma      │',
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
    assert.equal(out.rows.some((row) => row.cells.some((cell) => cell.role === ADDED_LINE_ROLE)), true, 'the number role is painted');
    for (const row of out.rows) {
      assert.equal([...plainOf(row)].length, 40, `the row is the pane's width: ${plainOf(row)}`);
      for (const cell of row.cells) {
        assert.equal(typeof cell.text, 'string');
        assert.equal(typeof cell.role, 'string');
        assert.equal(
          Object.keys(cell).every((key) => ['text', 'role', 'bg'].includes(key)),
          true,
          `the cell keeps its { text, role, bg? } shape: ${JSON.stringify(cell)}`,
        );
        if (cell.bg !== undefined) assert.equal(typeof cell.bg, 'string');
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
