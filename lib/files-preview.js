'use strict';
// The file picker's preview pane (S11, S12): the pure half of `/files`' right
// pane. It reads no file and paints nothing itself — `lib/files-index.js` already
// bounded the read, and the view paints these cells with the theme — so one
// `readFilePreview` result becomes an exact row/cell list here and can be
// asserted without a repository, a theme or a live highlighter.
//
// What the pane owns:
//   - its own rounded box inside the given width, with the `line/total` position
//     embedded at the right of the TOP border;
//   - a one-cell MARK column between the box's left border and the line-number
//     gutter, always present so marking a line never moves the code (S1): it
//     paints `▏` on every line a stored fragment or the range being chosen covers,
//     in `FRAGMENT_MARK_ROLE` — the role the list paints the mark of a file holding
//     fragments with (S5, S11) — and a space otherwise;
//   - a dim gutter numbering each file line once, its wrapped continuation rows
//     aligned under the same text column;
//   - a left-side wrap instead of an ellipsis: a line wider than the pane
//     continues on the next row, so the numbers show it is the same line;
//   - the optional injected highlighter: it runs ONCE per call on the text the
//     reader returned, and a highlighted row goes through the injected ANSI-aware
//     wrapper so a colour run survives the wrap;
//   - the honest notices: a binary/error message; nothing else.
//
// The pane never truncates (S2): every line the reader returned is painted, and a
// long file is reached by scrolling, exactly as an IDE does. The only bound is
// the reader's per-line width clip, whose `…` cost characters inside one line and
// never the line itself.
//
// Plain text is measured and clipped as PLAIN text; a role is attached afterwards
// (AGENTS.md invariant 17). The measurement helpers are injected (`metrics`), never
// statically imported: `visibleWidth`, `truncateToWidth` and `wrapTextWithAnsi`.
//
// Cell roles are the five the view paints: `dim` is the gutter, `border` is the box
// frame, `text` is every other neutral content cell (a source line, the binary or
// error message, the position label, the mark column's blank), `muted` is a
// fragment's comment and `FRAGMENT_MARK_ROLE`/`ADDED_LINE_ROLE` are the two marks
// named above. A highlighted cell keeps the `text` role and already carries the
// highlighter's own escapes, so the view never re-tones it.
//
// S10: a line the comparison ADDED changes ONLY its line-number cell's role, to
// `ADDED_LINE_ROLE` — the role the `edit` card paints an addition with. No cell of
// the pane carries a background for the diff any more, so the band can never be
// confused with a selected fragment (S8). The one background the pane paints is
// `FOCUS_BG`, on every cell of the focused line and of the range being chosen, the
// same `selectedBg` band every focused row of this repo wears (S2, S3).
//
// S8 (D1): a stored fragment that has a comment paints one or more rows AFTER its
// last line, indented to the code column and shaped `▏ <text>` — the mark in
// `FRAGMENT_MARK_ROLE`, the comment wrapped to the pane's width and painted
// `muted`. The comment being typed paints the same shape after its line, with the
// text in `text` and a trailing `^` caret. A WHOLE-FILE note (S6) carries no range,
// so it marks no line: its comment — and the draft of one — paints that same row
// ABOVE the first line. `maxScroll` counts all of those rows, so the last page of a
// commented preview is still full.
//
// S5: the confirmation that asks before a stored fragment goes is one more of those
// rows — the same chrome after the fragment's last line, stating which fragment it
// is, in `error` and with NO caret because nothing about a confirmation is typed.
// The module only paints what it is handed: the view owns the question and its keys.

const BOX_TOP_LEFT = '╭';
const BOX_TOP_RIGHT = '╮';
const BOX_BOTTOM_LEFT = '╰';
const BOX_BOTTOM_RIGHT = '╯';
const BOX_HORIZONTAL = '─';
const BOX_VERTICAL = '│';
// The box's two vertical border columns and its top and bottom border rows.
const BOX_COLUMNS = 2;
const BOX_ROWS = 2;
// The box paints only when the body can hold its two border rows plus one
// usable content row, and when one cell is left between its border columns.
const BOX_MIN_BODY_ROWS = BOX_ROWS + 1;
const BOX_MIN_WIDTH = BOX_COLUMNS + 1;
// One space between the line-number gutter and its text.
const GUTTER_GAP = ' ';
// S1: the one-cell mark column between the box's left border and the line-number
// gutter, and the glyph a marked line paints there — the same cell the file list
// marks a row with.
const MARK_COLUMN = '\u258f'; // ▏
const MARK_COLUMN_WIDTH = 1;
// S11: the role that glyph wears, here and in the list (S5), so a fragment's mark
// and the mark of a file holding fragments are one tint and a fully marked file's
// mark can stay a different one.
const FRAGMENT_MARK_ROLE = 'customMessageLabel';
// S10: the one role a line the comparison added wears, and only on its number:
// the role the `edit` card paints an addition with (lib/diff-design.js).
const ADDED_LINE_ROLE = 'toolDiffAdded';
// The band the focused line and the range being chosen wear, the same one every
// focused row of this repo wears (lib/tui-paint.js `highlight`).
const FOCUS_BG = 'selectedBg';
// A comment row's own chrome after its indent to the code column: the mark and the
// space before the comment's text.
const COMMENT_CHROME = MARK_COLUMN_WIDTH + GUTTER_GAP.length;
// Stripped from file text before it reaches a cell: a file's own escape
// sequences are data, never paint, and a control character could break the box.
const OSC_ESCAPE_PATTERN = /(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g;
const NON_OSC_ANSI_ESCAPE_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]|\x9b[0-?]*[ -/]*[@-~]/g;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b-\u000d\u000e-\u001f\u007f-\u009f]/g;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
// The draft comment's caret, and the one cell it keeps inside the pane's width.
const COMMENT_CARET = '^';
const CARET_WIDTH = COMMENT_CARET.length;

/** A whole, non-negative number; anything else is nothing. */
function whole(value) {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** File text as terminal-safe plain text: no escape sequence, no control character. */
function sanitize(value) {
  return String(value == null ? '' : value)
    .replace(OSC_ESCAPE_PATTERN, '')
    .replace(NON_OSC_ANSI_ESCAPE_PATTERN, '')
    .replace(CONTROL_CHARACTER_PATTERN, '');
}

/** One preview line: a tab is two plain cells, so the box stays aligned. */
function displayPreviewText(value) {
  return sanitize(value).replace(/\t/g, '  ');
}

/**
 * The rows one plain line wraps into at `width` cells, cut on grapheme
 * boundaries only, so a wide grapheme is never split across two rows. A
 * non-positive width never wraps; a grapheme wider than a whole row still gets
 * its own row (the content cell decides whether it fits the pane).
 */
function wrapByCells(text, width, metrics) {
  if (width <= 0) return [text];
  const rows = [];
  let row = '';
  let used = 0;
  for (const { segment } of graphemes.segment(text)) {
    const cells = metrics.visibleWidth(segment);
    if (used > 0 && used + cells > width) {
      rows.push(row);
      row = '';
      used = 0;
    }
    row += segment;
    used += cells;
  }
  rows.push(row);
  return rows;
}

/**
 * An ANSI-aware wrap that answers nothing usable falls back to the whole text. Used
 * for a highlighted line, whose colour runs must survive the cut, and for a
 * comment, so neither wraps by a rule of its own.
 */
function wrapAnsi(text, width, metrics) {
  if (width <= 0) return [text];
  try {
    const rows = metrics.wrapTextWithAnsi(text, width);
    if (Array.isArray(rows) && rows.length > 0 && rows.every((row) => typeof row === 'string')) return rows;
  } catch {
    // Fall through to the unpainted line.
  }
  return [text];
}

/**
 * The highlighter's lines, or `undefined` for the plain preview. Every failure —
 * no highlighter, no path resolver, an unknown language, a throw from either, a
 * list that does not line up with the file — degrades whole, never per line, so
 * the pane is never blank, never an error and never a partial paint. The
 * highlighter runs ONCE per call, on the text the byte budget already bounded.
 */
function highlightedLines(lines, highlight, languageForPath, path) {
  if (lines.length === 0) return undefined;
  if (typeof highlight !== 'function' || typeof languageForPath !== 'function') return undefined;
  if (typeof path !== 'string' || path.length === 0) return undefined;
  try {
    const language = languageForPath(path);
    if (typeof language !== 'string' || language.length === 0) return undefined;
    const painted = highlight(lines.join('\n'), language);
    if (!Array.isArray(painted) || painted.length !== lines.length) return undefined;
    if (!painted.every((line) => typeof line === 'string')) return undefined;
    return painted;
  } catch {
    return undefined;
  }
}

/**
 * The lines the pane paints, in file order: one per source line with its real
 * number. A binary or error preview is one message line with no number and no
 * position.
 */
function previewLines(preview, highlight, languageForPath, path) {
  const value = preview && typeof preview === 'object' ? preview : { kind: 'error', message: '' };
  if (value.kind === 'binary' || value.kind === 'error') {
    return {
      kind: value.kind,
      total: 0,
      lines: [{ text: displayPreviewText(value.message), number: undefined, highlighted: false }],
    };
  }
  if (value.kind !== 'text' || !Array.isArray(value.lines)) {
    return {
      kind: 'error',
      total: 0,
      lines: [{ text: displayPreviewText(value.message), number: undefined, highlighted: false }],
    };
  }
  const plain = value.lines.map(displayPreviewText);
  const painted = highlightedLines(plain, highlight, languageForPath, path);
  const lines = plain.map((text, index) => {
    const paintedText = painted === undefined ? text : painted[index];
    return { text: paintedText, number: index + 1, highlighted: paintedText !== text };
  });
  return { kind: 'text', total: plain.length, lines };
}

/** The last line that starts at or before `row`; a continuation belongs to its line. */
function lineAtRow(rowStarts, row) {
  let low = 0;
  let high = Math.max(0, rowStarts.length - 1);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (rowStarts[middle] <= row) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** The file line the top painted row belongs to. */
function topLineNumber(built, rowStarts, row) {
  if (built.lines.length === 0) return undefined;
  return built.lines[lineAtRow(rowStarts, row)].number;
}

/** `top/total`; undefined without line numbers, and never a `+` — nothing is cut. */
function positionLabel(built, rowStarts, scroll) {
  if (built.kind !== 'text') return undefined;
  const top = topLineNumber(built, rowStarts, scroll) ?? built.total;
  return `${Math.min(built.total, top)}/${built.total}`;
}

/**
 * S10: whether file line `number` is one the comparison added. `ranges` is the
 * new-side hunk list (`{start, count}`) and a `null` count is the rest of the file —
 * what a file that is new against the comparison gets. No list, no painted number.
 */
function addedLine(ranges, number) {
  if (!Array.isArray(ranges) || !Number.isFinite(number)) return false;
  for (const range of ranges) {
    if (range === null || typeof range !== 'object') continue;
    const start = whole(range.start);
    const count = range.count === null ? Number.POSITIVE_INFINITY : whole(range.count);
    if (count > 0 && number >= start && number < start + count) return true;
  }
  return false;
}

/** Two 1-based inclusive line numbers, either order normalized; nothing when either is not a line. */
function lineSpan(first, second) {
  if (!Number.isFinite(first) || !Number.isFinite(second)) return undefined;
  const start = Math.trunc(first);
  const end = Math.trunc(second);
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

/** Whether 1-based line `number` falls inside one inclusive span. */
function inSpan(span, number) {
  if (span === undefined || !Number.isFinite(number)) return false;
  return number >= span.start && number <= span.end;
}

/** Whether 1-based line `number` falls inside any of the spans. */
function inSpans(spans, number) {
  for (const span of spans) {
    if (inSpan(span, number)) return true;
  }
  return false;
}

/**
 * The stored fragments of one file: the inclusive spans with the comment each one
 * carries, and the whole-file comments, which carry NO range. A fragment that is not
 * two whole lines, or that is not an object at all, is not a fragment: it marks
 * nothing and comments nothing.
 */
function readFragments(fragments) {
  const spans = [];
  const above = [];
  if (!Array.isArray(fragments)) return { spans, above };
  for (const fragment of fragments) {
    if (fragment === null || typeof fragment !== 'object') continue;
    const comment = typeof fragment.comment === 'string' ? fragment.comment : '';
    const span = lineSpan(fragment.start, fragment.end);
    if (span === undefined) {
      // S6: a whole-file note has no range to mark, so its comment is anchored above
      // the first line instead of under one.
      if (fragment.start === undefined && fragment.end === undefined) above.push(comment);
      continue;
    }
    spans.push({ start: span.start, end: span.end, comment });
  }
  return { spans, above };
}

/**
 * The focus the view handed in: the 1-based line it rests on, the range being
 * chosen (either order, normalized here) and whether the window must follow it.
 * Anything else is no focus, which paints no band and scrolls nothing.
 */
function readFocus(focus) {
  if (focus === null || typeof focus !== 'object') return { line: undefined, selection: undefined, keepVisible: false };
  const selection = focus.selection === null || typeof focus.selection !== 'object'
    ? undefined
    : lineSpan(focus.selection.from, focus.selection.to);
  return {
    line: Number.isFinite(focus.line) ? Math.trunc(focus.line) : undefined,
    selection,
    keepVisible: focus.keepVisible === true,
  };
}

/**
 * A row anchored after a 1-based line: the comment being typed, and the confirmation
 * that asks before a stored fragment goes. Both carry the same shape — the line it
 * follows and its plain text — and neither is painted by this module as anything but
 * a plain row with a role.
 */
function readAnchoredRow(value) {
  if (value === null || typeof value !== 'object') return undefined;
  if (!Number.isFinite(value.after)) return undefined;
  return { after: Math.trunc(value.after), text: displayPreviewText(value.text) };
}

/**
 * The rows `text` wraps into at `width` cells, each clipped to it so a grapheme
 * wider than the column still never overflows the pane. `caret` keeps one cell for
 * the draft's `^` and drops it on the last row; without room for a comment, no row
 * at all.
 */
function commentChunks(text, width, metrics, caret) {
  const room = caret ? width - CARET_WIDTH : width;
  if (room <= 0) return [];
  const chunks = wrapAnsi(text, room, metrics).map((chunk) => (
    metrics.visibleWidth(chunk) <= room ? chunk : metrics.truncateToWidth(chunk, room, '')
  ));
  if (!caret) return chunks;
  const last = chunks.length - 1;
  chunks[last] = `${chunks[last]}${COMMENT_CARET}`;
  return chunks;
}

/**
 * One content row's cells at `interiorWidth`: the always-present mark column, the
 * dim gutter (or the added line's role), one gap, the text and the padding that
 * keeps the box square. A grapheme wider than the text column borrows the gap, and
 * one wider than the whole interior paints its own cells alone rather than breaking
 * the frame. A cell of a focused line wears `bg: 'selectedBg'` — the band, never a
 * repaint — so the glyphs keep the role they already had.
 */
function contentCells(mark, markRole, gutter, gutterRole, text, interiorWidth, metrics, bg) {
  if (interiorWidth <= 0) return [];
  const band = bg === undefined ? {} : { bg };
  const cells = [];
  let room = interiorWidth;
  // The mark column comes first and is always painted, so a mark never moves the
  // number or the code.
  const rawMarkWidth = metrics.visibleWidth(mark);
  const markWidth = Math.min(room, rawMarkWidth);
  const shownMark = markWidth === rawMarkWidth ? mark : metrics.truncateToWidth(mark, markWidth, '');
  if (shownMark.length > 0) cells.push({ text: shownMark, role: markRole, ...band });
  room -= markWidth;
  const rawGutterWidth = metrics.visibleWidth(gutter);
  const gutterWidth = Math.min(room, rawGutterWidth);
  const shownGutter = gutterWidth === rawGutterWidth ? gutter : metrics.truncateToWidth(gutter, gutterWidth, '');
  if (shownGutter.length > 0) cells.push({ text: shownGutter, role: gutterRole, ...band });
  room -= gutterWidth;
  const textWidth = metrics.visibleWidth(text);
  let gap = room >= GUTTER_GAP.length ? GUTTER_GAP : '';
  let shown = text;
  if (textWidth > room - metrics.visibleWidth(gap)) {
    // Dropping the gap is enough for a grapheme one cell wider than the column; a
    // wider one paints no text rather than breaking the frame.
    if (textWidth <= room) gap = '';
    else shown = '';
  }
  const used = markWidth + gutterWidth + metrics.visibleWidth(gap) + metrics.visibleWidth(shown);
  const padding = ' '.repeat(Math.max(0, interiorWidth - used));
  const content = `${gap}${shown}${padding}`;
  if (content.length > 0) cells.push({ text: content, role: 'text', ...band });
  return cells;
}

/**
 * A comment row at `interiorWidth`: blank cells out to the code column, the
 * fragment's `▏` in the fragment role, one space and the comment text in `role`,
 * padded to the pane. The text arrives already wrapped to what is left, so the row
 * never overflows it.
 */
function commentCells(indent, text, role, interiorWidth, metrics) {
  const cells = [];
  const leadWidth = Math.min(Math.max(0, interiorWidth), indent);
  if (leadWidth > 0) cells.push({ text: ' '.repeat(leadWidth), role: 'text' });
  const room = interiorWidth - leadWidth;
  if (room < MARK_COLUMN_WIDTH || room - MARK_COLUMN_WIDTH < GUTTER_GAP.length) return cells;
  cells.push({ text: MARK_COLUMN, role: FRAGMENT_MARK_ROLE });
  const rest = room - MARK_COLUMN_WIDTH;
  const body = `${GUTTER_GAP}${text}`;
  const padding = ' '.repeat(Math.max(0, rest - metrics.visibleWidth(body)));
  cells.push({ text: `${body}${padding}`, role });
  return cells;
}

/** The box's top border with the position at its right; without a label it is all dashes. */
function topBorderCells(interiorWidth, label, metrics) {
  const cells = [{ text: BOX_TOP_LEFT, role: 'border' }];
  if (label === undefined) {
    if (interiorWidth > 0) cells.push({ text: BOX_HORIZONTAL.repeat(interiorWidth), role: 'border' });
    cells.push({ text: BOX_TOP_RIGHT, role: 'border' });
    return cells;
  }
  const position = interiorWidth > 0 ? metrics.truncateToWidth(label, interiorWidth, '…') : '';
  const positionWidth = Math.min(interiorWidth, metrics.visibleWidth(position));
  const gap = Math.min(1, Math.max(0, interiorWidth - positionWidth));
  const fill = Math.max(0, interiorWidth - positionWidth - gap);
  if (fill > 0) cells.push({ text: BOX_HORIZONTAL.repeat(fill), role: 'border' });
  const tail = `${' '.repeat(gap)}${position}`;
  if (tail.length > 0) cells.push({ text: tail, role: 'text' });
  cells.push({ text: BOX_TOP_RIGHT, role: 'border' });
  return cells;
}

/** The box's bottom border: one border-tone run between its two corners. */
function bottomBorderCells(interiorWidth) {
  const cells = [{ text: BOX_BOTTOM_LEFT, role: 'border' }];
  if (interiorWidth > 0) cells.push({ text: BOX_HORIZONTAL.repeat(interiorWidth), role: 'border' });
  cells.push({ text: BOX_BOTTOM_RIGHT, role: 'border' });
  return cells;
}

/** One boxed content row: the interior framed by the box's two border cells, both wearing the row's band. */
function boxedCells(interior, bg) {
  const band = bg === undefined ? {} : { bg };
  return [
    { text: BOX_VERTICAL, role: 'border', ...band },
    ...interior,
    { text: BOX_VERTICAL, role: 'border', ...band },
  ];
}

/** The unbordered position row: the label at the pane's right, or a blank row. */
function positionRowCells(width, label, metrics) {
  if (width <= 0) return [];
  if (label === undefined) return [{ text: ' '.repeat(width), role: 'text' }];
  const shown = metrics.visibleWidth(label) <= width ? label : metrics.truncateToWidth(label, width, '…');
  const padding = Math.max(0, width - metrics.visibleWidth(shown));
  return [{ text: `${' '.repeat(padding)}${shown}`, role: 'text' }];
}

/**
 * The preview pane's rows.
 *
 * @param {{kind: string, lines?: string[], message?: string}} preview
 *   the object `lib/files-index.js` `readFilePreview` returns.
 * @param {{width: number, height: number, scroll?: number, highlight?: Function,
 *   languageForPath?: Function, path?: string, addedRanges?: Array<{start: number,
 *   count: number|null}>, fragments?: Array<{start: number, end: number, comment?: string}>,
 *   focus?: {line: number, selection?: {from: number, to: number}, keepVisible?: boolean},
 *   draftComment?: {after: number, text?: string},
 *   confirmComment?: {after: number, text?: string}, metrics: object}} options
 *   `width`/`height` are the pane's cells and rows including the box (when it
 *   paints); `scroll` is the first painted wrapped row; `addedRanges` is the
 *   new-side line list the comparison added, and a line outside it keeps the dim
 *   number it always had; `fragments` are the ranges already stored for this file
 *   with their comments, and an entry with NO range is a whole-file note whose
 *   comment is anchored above the first line (S6); `focus` is the 1-based focused
 *   line, the range being chosen (either order) and whether the window must follow
 *   the focus; and `draftComment` is the comment being typed after a line — after
 *   line 0, or less, it is the draft of a whole-file note, anchored above the first
 *   line with it. `confirmComment` is the confirmation the reader is asked, painted in
 *   the same chrome after the line it follows — the fragment that would go — in the
 *   `error` role and with no caret, because nothing about it is typed. The module owns
 *   the line total, so it is never passed in.
 * @returns {{rows: Array<{cells: Array<{text: string, role: string, bg?: string}>}>, maxScroll: number, boxed: boolean}}
 */
function previewRows(preview, options) {
  const settings = options || {};
  const metrics = settings.metrics;
  const width = whole(settings.width);
  const height = whole(settings.height);
  const boxed = height >= BOX_MIN_BODY_ROWS && width >= BOX_MIN_WIDTH;
  const interiorWidth = boxed ? width - BOX_COLUMNS : width;
  const contentRows = boxed ? Math.max(0, height - BOX_ROWS) : Math.max(0, height - 1);
  const built = previewLines(
    preview,
    settings.highlight,
    settings.languageForPath,
    settings.path
  );
  const gutterWidth = Math.max(1, String(built.total).length);
  const textWidth = Math.max(0, interiorWidth - MARK_COLUMN_WIDTH - gutterWidth - GUTTER_GAP.length);
  // A comment row is indented to the code column and spends its own `▏ ` chrome
  // before the text, so only what is left of the pane is comment.
  const commentIndent = MARK_COLUMN_WIDTH + gutterWidth + GUTTER_GAP.length;
  const commentWidth = Math.max(0, interiorWidth - commentIndent - COMMENT_CHROME);
  const addedRanges = settings.addedRanges;
  const { spans: fragments, above } = readFragments(settings.fragments);
  const focus = readFocus(settings.focus);
  const draft = readAnchoredRow(settings.draftComment);
  const confirmRow = readAnchoredRow(settings.confirmComment);
  // S2/S3: the focused line and every line of the range being chosen wear the one
  // band the focus wears; a line that is neither carries no `bg` at all.
  const focusedOrChosen = (number) => Number.isFinite(number)
    && (focus.line === number || inSpan(focus.selection, number));

  // Flatten the lines, and the comment rows each one earns, into the painted row
  // list once, so the window, the scroll math, the position and `maxScroll` all
  // count the same rows.
  const rowStarts = [];
  const slots = [];
  const lineSpans = new Map();
  // S6: a whole-file note, and the draft of one, anchor above the first line: they
  // mark no line at all and paint the same `▏ ` chrome a fragment comment does.
  const commentSlots = (text, role, caret) => {
    for (const chunk of commentChunks(text, commentWidth, metrics, caret)) {
      slots.push({ comment: true, text: chunk, role });
    }
  };
  for (const comment of above) {
    const text = displayPreviewText(comment);
    if (text.trim().length === 0) continue;
    commentSlots(text, 'muted', false);
  }
  if (draft !== undefined && draft.after <= 0) commentSlots(draft.text, 'text', true);
  for (let index = 0; index < built.lines.length; index += 1) {
    const line = built.lines[index];
    rowStarts.push(slots.length);
    const rows = line.highlighted
      ? wrapAnsi(line.text, textWidth, metrics)
      : wrapByCells(line.text, textWidth, metrics);
    const start = slots.length;
    // S1/S11: a stored fragment and the range being chosen both mark their lines,
    // in the one fragment role.
    const marked = inSpans(fragments, line.number) || inSpan(focus.selection, line.number);
    const added = addedLine(addedRanges, line.number);
    rows.forEach((text, offset) => {
      slots.push({ number: line.number, first: offset === 0, text, marked, added });
    });
    if (line.number !== undefined) lineSpans.set(line.number, { start, end: slots.length - 1 });
    // S8 (D1): the comments a fragment stored for this line ends with, then the one
    // being typed after it, each as the rows it wraps into.
    for (const fragment of fragments) {
      if (fragment.end !== line.number) continue;
      const comment = displayPreviewText(fragment.comment);
      if (comment.trim().length === 0) continue;
      commentSlots(comment, 'muted', false);
    }
    if (draft !== undefined && draft.after === line.number) commentSlots(draft.text, 'text', true);
    // S5: the confirmation follows the fragment's own comment, so the reader reads
    // what goes before the keys that answer it.
    if (confirmRow !== undefined && confirmRow.after === line.number) {
      commentSlots(confirmRow.text, 'error', false);
    }
  }
  const totalRows = slots.length;
  const maxScroll = Math.max(0, totalRows - contentRows);
  const requested = Number.isFinite(settings.scroll) ? Math.trunc(settings.scroll) : 0;
  let scroll = Math.max(0, Math.min(maxScroll, requested));
  // S2: `keepVisible` scrolls the focused line into the painted window, clamped at
  // both ends, so a focus moved one line past the last painted row scrolls by one.
  const focusedSpan = lineSpans.get(focus.line);
  if (focus.keepVisible && focusedSpan !== undefined) {
    if (focusedSpan.start < scroll) scroll = focusedSpan.start;
    else if (focusedSpan.end >= scroll + contentRows) scroll = focusedSpan.end - contentRows + 1;
    scroll = Math.max(0, Math.min(maxScroll, scroll));
  }
  const rows = [];

  if (width <= 0 || height <= 0) return { rows, maxScroll, boxed };

  const label = positionLabel(built, rowStarts, scroll);
  const bandOf = (row) => {
    const slot = slots[row];
    return slot !== undefined && focusedOrChosen(slot.number) ? FOCUS_BG : undefined;
  };
  const contentCellAt = (row, bg) => {
    const slot = slots[row];
    if (slot === undefined) {
      return contentCells(' ', 'text', ' '.repeat(gutterWidth), 'dim', '', interiorWidth, metrics);
    }
    if (slot.comment === true) return commentCells(commentIndent, slot.text, slot.role, interiorWidth, metrics);
    const numbered = slot.first && slot.number !== undefined;
    const gutter = numbered ? String(slot.number).padStart(gutterWidth) : ' '.repeat(gutterWidth);
    // S10: the comparison colours the number alone, and a continuation row and a
    // row with no number keep the dim gutters they always had.
    const gutterRole = numbered && slot.added ? ADDED_LINE_ROLE : 'dim';
    const markedHere = slot.marked && slot.first;
    return contentCells(
      markedHere ? MARK_COLUMN : ' ',
      markedHere ? FRAGMENT_MARK_ROLE : 'text',
      gutter,
      gutterRole,
      slot.text,
      interiorWidth,
      metrics,
      bg,
    );
  };

  if (boxed) {
    rows.push({ cells: topBorderCells(interiorWidth, label, metrics) });
    for (let offset = 0; offset < contentRows; offset += 1) {
      const row = scroll + offset;
      const band = bandOf(row);
      rows.push({ cells: boxedCells(contentCellAt(row, band), band) });
    }
    rows.push({ cells: bottomBorderCells(interiorWidth) });
  } else {
    rows.push({ cells: positionRowCells(width, label, metrics) });
    for (let offset = 0; offset < contentRows; offset += 1) {
      const row = scroll + offset;
      rows.push({ cells: contentCellAt(row, bandOf(row)) });
    }
  }
  return { rows, maxScroll, boxed };
}

module.exports = { previewRows, FRAGMENT_MARK_ROLE, ADDED_LINE_ROLE };
