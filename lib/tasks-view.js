'use strict';
// tasks-board T2/T10 (S3, S4, S5, S11, S13, S14, S16): the kanban card of `/tasks`.
//
// Three columns — Backlog, In progress, Done — each with its count, one card per
// task: the title, then one muted line (the session that works it, the PR that
// closed it). `enter` opens the whole task. The footer lists ONLY the keys the
// focused task can use for THIS session (S13, D16), so a key that would do nothing is
// never offered: the return to backlog belongs to the EXACT owner session, the
// forward moves (done, a linked PR) to the owner or its `/warp` lineage, and a done
// card has no move at all.
//
// The view knows the board it was given and nothing else: it never reads the
// board file, the Pi session or `gh`. A key that changes something hands an
// intent to `onAction`; the wiring applies it and answers with `setBoard`.
// `sessionOf(id)` answers what to show for a stored session id: an object
// `{ id, name? }`, `null` when the session no longer exists, `undefined` when
// the wiring cannot tell (the short id is shown).
//
// Painted like the other panels: every cell is measured and padded as PLAIN text
// and painted afterwards (AGENTS.md invariant 17), on the card substrate
// (`lib/shell-card.js`) and the shared palette (`lib/tui-paint.js`).

const { CARD_TONE, cardBottom, cardInnerWidth, cardTop } = require('./shell-card.js');
const { description, highlight, label, legendRow, paint, title, value } = require('./tui-paint.js');
const { measure, scrollWindow } = require('./view-layout.js');
const { columns, sessionLabel } = require('./tasks-board.js');

const TITLE = 'Tasks';
const TONE = CARD_TONE.INFO;
const FRAME_ROLE = 'border';
const FRAME_SIDE = '│';
const COLUMN_SEPARATOR = ' │ ';
const COLUMNS = Object.freeze([
  Object.freeze({ status: 'backlog', name: 'Backlog' }),
  Object.freeze({ status: 'in_progress', name: 'In progress' }),
  Object.freeze({ status: 'done', name: 'Done' }),
]);
// The top rule, the header row, the footer and the bottom rule.
const CHROME_ROWS = 4;
// A card is its title, its muted line and one blank row.
const CARD_ROWS = 3;
const MIN_CARD_HEIGHT = CHROME_ROWS + CARD_ROWS;
const MAX_CARD_HEIGHT = 32;
const MIN_WIDTH = 24;
const MIN_COLUMN_WIDTH = 14;
// 0-based row of the first card: the top rule and the header row precede it.
const BODY_TOP = 2;
const NO_SESSION = '⚠ no session';
const DETAIL_PAD = 9;

function sanitize(text) {
  const raw = typeof text === 'string' ? text : (text == null ? '' : String(text));
  return raw
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ');
}

function guardedTheme(theme) {
  const source = theme !== null && typeof theme === 'object' ? theme : {};
  const call = (name, role, text) => {
    try {
      if (typeof source[name] === 'function') {
        const painted = name === 'bold' ? source[name](text) : source[name](role, text);
        if (typeof painted === 'string') return painted;
      }
    } catch {
      // Fall through to the plain text.
    }
    return String(text);
  };
  return {
    fg: (role, text) => call('fg', role, text),
    bg: (role, text) => call('bg', role, text),
    bold: (text) => call('bold', undefined, text),
  };
}

// S13/D16: the keys one focused task can use, in display order, given what THIS
// session may do with it. `task` is null for an empty column; `owned` says the
// current session is the owner or in its `/warp` lineage (the forward moves), and
// `exactlyOwned` says it is the owner itself (the return to backlog). `queued` says
// the card is waiting on a follow-up this session queued for a busy agent: it cannot
// be withdrawn, so the return to Backlog is not offered while it is queued (D18).
// Pure, so the rule "never offer a key that does nothing" is testable without
// painting.
function footerEntries({ task, status, detail, confirmDelete, canAssign = true, owned = false, exactlyOwned = false, queued = false }) {
  const entry = (shortcut, text, priority) => ({
    key: shortcut, text: `${shortcut} ${text}`, short: `${shortcut} ${text}`, priority,
  });
  if (confirmDelete !== null) return [entry('y', `delete #${confirmDelete}`, 100), entry('esc', 'cancel', 90)];
  if (detail) return [entry('↑/↓', 'scroll', 100), entry('esc', 'back', 90)];
  const entries = [entry('←/→', 'column', 70)];
  if (task !== null) {
    entries.push(entry('enter', 'detail', 80));
    if (status === 'backlog') {
      entries.push(entry('e', 'edit', 85));
      // A key that needs a session is offered only when this session has one.
      if (canAssign) entries.push(entry('x', 'send', 95), entry('>', 'in progress', 60));
    } else if (status === 'in_progress' && owned) {
      // Only the exact owner returns the card; the lineage is the same work for the
      // forward moves, so a `/warp` fork never offers what it cannot do. A queued card
      // offers no return at all: its follow-up still runs, so the card must stay here.
      if (exactlyOwned && !queued) entries.push(entry('<', 'backlog', 60));
      entries.push(entry('>', 'done', 55), entry('p', 'pr', 50));
    }
    // Another session's task in progress, and any done task, offer no move at all:
    // only the delete below, and the PR the card already names.
    if (task.prNumber !== null) entries.push(entry('o', 'open pr', 45));
    entries.push(entry('d', 'delete', 40));
  }
  entries.push(entry('n', 'new', 75), entry('esc', 'close', 30));
  return entries;
}

function formatDate(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '';
}

/**
 * Mount the kanban card.
 *
 * @param {object} options
 * @param {object} options.board the board to show (`lib/tasks-board.js`).
 * @param {Function} [options.sessionOf] id -> `{ id, name? }` | `null` (gone) | `undefined` (unknown).
 * @param {object} [options.theme] the host theme; a missing or hostile one leaves text plain.
 * @param {number|Function} [options.rowsAvailable] the terminal rows the host offers, or a reader for them.
 * @param {object} [options.helpers] `visibleWidth`/`truncateToWidth`/`matchesKey`/`isKeyRelease`, injected.
 * @param {string[]} [options.sessionIds] this session and its `/warp` ancestors, current first: the lineage of a card.
 * @param {string} [options.sessionId] the exact current session, the only one that returns a card to backlog.
 * @param {Function} [options.queued] `id -> boolean`: the card waits on a follow-up this session queued (D18).
 * @param {Function} [options.onAction] `{ type, task, to? }` for send, edit, new, move, link-pr, open-pr, delete.
 * @param {Function} [options.onClose] called when the card closes.
 * @param {Function} [options.requestRender] called when what is painted changed.
 */
function createTasksView(options = {}) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const theme = guardedTheme(opts.theme);
  const helpers = opts.helpers !== null && typeof opts.helpers === 'object' ? opts.helpers : {};
  const onAction = typeof opts.onAction === 'function' ? opts.onAction : null;
  const onClose = typeof opts.onClose === 'function' ? opts.onClose : null;
  const requestRender = typeof opts.requestRender === 'function' ? opts.requestRender : null;
  let sessionOf = typeof opts.sessionOf === 'function' ? opts.sessionOf : () => undefined;
  const isQueued = typeof opts.queued === 'function' ? opts.queued : () => false;

  let cols = columns(opts.board);
  let col = 0;
  const indexes = [0, 0, 0];
  let detail = false;
  let detailOffset = 0;
  // The ID the confirmation belongs to, never a boolean: a refresh can put another
  // task under the cursor, and the same `y` must not delete that one.
  let confirmDelete = null;
  // Whether a key may take the task for a session: `x`, and the move to in progress,
  // need one. The wiring says so when this session has no id yet; a view mounted
  // with neither an id nor an opinion offers nothing that needs one.
  const declaredSessions = Array.isArray(opts.sessionIds) ? opts.sessionIds : [opts.sessionId];
  const lineageIds = new Set(declaredSessions.filter((id) => typeof id === 'string' && id.length > 0));
  const exactSessionId = typeof opts.sessionId === 'string' ? opts.sessionId : '';
  const canAssign = typeof opts.canAssign === 'boolean' ? opts.canAssign : lineageIds.size > 0;
  let pointerFrame;
  let disposed = false;

  const CARD = Object.freeze({ title: TITLE, tone: TONE });

  function repaint() {
    try {
      if (requestRender !== null) requestRender();
    } catch {
      // A hostile host callback never breaks the card.
    }
  }

  const listOf = (c) => cols[COLUMNS[c].status];
  function columnOf(id, fallback) {
    for (let c = 0; c < 3; c += 1) if (listOf(c).some((task) => task.id === id)) return c;
    return fallback;
  }
  function byId(id) {
    for (let c = 0; c < 3; c += 1) {
      const at = listOf(c).findIndex((task) => task.id === id);
      if (at >= 0) return { task: listOf(c)[at], col: c, index: at };
    }
    return null;
  }
  function clampIndexes() {
    for (let c = 0; c < 3; c += 1) indexes[c] = Math.max(0, Math.min(Math.max(0, listOf(c).length - 1), indexes[c]));
  }
  function focused() {
    return listOf(col)[indexes[col]] || null;
  }

  // D12: the current session (or the sessions its `/warp` fork descends from) is
  // the same work for the forward actions. Nobody else moves or closes that card,
  // and the return to backlog is narrowed to `ownsExactly` alone.
  function owns(task) {
    return task !== null && task.sessionId !== null && lineageIds.has(task.sessionId);
  }

  // The exact owner: the one session that may send the card back to backlog.
  function ownsExactly(task) {
    return task !== null && task.sessionId !== null && exactSessionId !== '' && task.sessionId === exactSessionId;
  }

  // The new board replaces the old one; the focus follows the same task when it
  // is still there and otherwise stays at the same place, clamped.
  function setBoard(next) {
    const before = focused();
    cols = columns(next);
    if (before !== null) {
      for (let c = 0; c < 3; c += 1) {
        const at = listOf(c).findIndex((task) => task.id === before.id);
        if (at >= 0) {
          col = c;
          indexes[c] = at;
          break;
        }
      }
    }
    clampIndexes();
    if (focused() === null) detail = false;
    // The confirmation dies with the task it was asked about.
    if (confirmDelete !== null && !cols.backlog.concat(cols.in_progress, cols.done).some((task) => task.id === confirmDelete)) {
      confirmDelete = null;
    }
    if (confirmDelete !== null) col = columnOf(confirmDelete, col);
    pointerFrame = undefined;
    repaint();
  }

  // The wiring learns more about the sessions after the card is open (the list
  // is read in the background): the new answer repaints what sits under a card.
  function setSessionOf(next) {
    if (typeof next !== 'function') return;
    sessionOf = next;
    pointerFrame = undefined;
    repaint();
  }

  function cardHeight() {
    let available = opts.rowsAvailable;
    if (typeof available === 'function') {
      try {
        available = available();
      } catch {
        return 0;
      }
    }
    const rows = Number(available);
    return Number.isFinite(rows) ? Math.max(0, Math.min(MAX_CARD_HEIGHT, Math.floor(rows))) : 0;
  }

  const metrics = {
    visibleWidth: (text) => measure(helpers, text),
    truncateToWidth(text, width, ellipsis) {
      try {
        if (typeof helpers.truncateToWidth === 'function') {
          const cut = helpers.truncateToWidth(text, width, ellipsis);
          if (typeof cut === 'string') return cut;
        }
      } catch {
        // Fall through to the plain codepoint slice.
      }
      const chars = [...String(text)];
      return chars.length > width
        ? `${chars.slice(0, Math.max(0, width - 1)).join('')}${ellipsis === undefined ? '' : ellipsis}`
        : String(text);
    },
    wrapTextWithAnsi(text, width) {
      try {
        if (typeof helpers.wrapTextWithAnsi === 'function') {
          const rows = helpers.wrapTextWithAnsi(text, width);
          if (Array.isArray(rows)) return rows;
        }
      } catch {
        // Fall through to the plain codepoint split.
      }
      const chars = [...String(text)];
      const rows = [];
      for (let at = 0; at < chars.length; at += Math.max(1, width)) rows.push(chars.slice(at, at + Math.max(1, width)).join(''));
      return rows.length > 0 ? rows : [''];
    },
  };

  function clip(text, room) {
    const plain = sanitize(text);
    if (room <= 0) return '';
    return measure(helpers, plain) <= room ? plain : metrics.truncateToWidth(plain, room, '…');
  }
  const pad = (text, width) => text + ' '.repeat(Math.max(0, width - measure(helpers, text)));

  function frameRow(painted) {
    const side = paint(theme, FRAME_ROLE, FRAME_SIDE);
    return `${side} ${painted} ${side}`;
  }

  // What sits under a card (S4, S5, S10): the session name when it has one, else
  // the short id; an orphaned task in progress says so; a done task adds its PR.
  function metaText(task, room) {
    const pr = task.prNumber === null ? '' : `PR #${task.prNumber}`;
    // Every room is measured on the CELLS, never on a string length: a wide
    // character takes two columns, and counting characters dropped the name.
    const prWidth = measure(helpers, pr);
    let session = '';
    if (task.sessionId !== null) {
      const known = sessionOf(task.sessionId);
      if (known === null) session = task.status === 'in_progress' ? NO_SESSION : '';
      else session = sessionLabel(known || { id: task.sessionId }, Math.max(1, room - (pr === '' ? 0 : prWidth + 3)));
    }
    if (session !== '' && pr !== '' && measure(helpers, session) + 3 + prWidth <= room) return `${session} · ${pr}`;
    // The PR is the closing fact of the card and is never displaced by a name.
    if (pr !== '') return pr;
    if (session !== '') return clip(session, room);
    return `#${task.id}`;
  }

  function cardCells(task, width, isFocus) {
    const first = pad(clip(task.title, width), width);
    const second = pad(clip(metaText(task, width), width), width);
    return isFocus
      ? [highlight(theme, first, true), highlight(theme, second, true), pad('', width)]
      : [value(theme, first), label(theme, second), pad('', width)];
  }

  // One column's body as `rows` painted cells, plus the hit area of its cards.
  function columnBody(c, width, rows, x0, hits) {
    const list = listOf(c);
    if (list.length === 0) return Array.from({ length: rows }, () => pad('', width));
    const out = [];
    const costs = list.map(() => CARD_ROWS);
    let window = scrollWindow(costs, { budget: rows, index: indexes[c] });
    const hidden = window.above || window.below;
    if (hidden && rows > CARD_ROWS) window = scrollWindow(costs, { budget: rows - 1, index: indexes[c] });
    for (let at = window.start; at < window.end; at += 1) {
      const cells = cardCells(list[at], width, c === col && at === indexes[c]);
      for (let r = 0; r < CARD_ROWS; r += 1) {
        hits.push({ y: BODY_TOP + out.length, x0, x1: x0 + width, col: c, index: at });
        out.push(cells[r]);
      }
    }
    while (out.length < rows) out.push(pad('', width));
    if (hidden && rows > CARD_ROWS) {
      const note = `${window.above ? `↑ ${window.start}` : ''}${window.above && window.below ? ' · ' : ''}${window.below ? `↓ ${list.length - window.end}` : ''}`;
      out[rows - 1] = label(theme, pad(clip(note, width), width));
    }
    return out.slice(0, rows);
  }

  function headerCell(c, width, isFocus) {
    const text = pad(clip(`${COLUMNS[c].name} (${listOf(c).length})`, width), width);
    return isFocus ? title(theme, text) : description(theme, text);
  }

  function sessionDetail(task) {
    if (task.sessionId === null) return '';
    const known = sessionOf(task.sessionId);
    if (known === null) return task.status === 'in_progress' ? NO_SESSION : '';
    const shown = sessionLabel(known || { id: task.sessionId }, 60);
    return known && known.name ? `${shown} (${task.sessionId.slice(0, 8)})` : shown;
  }

  function detailRows(task, inner) {
    const rows = [];
    const wrap = (text, role) => {
      for (const part of sanitize(text).split('\n')) {
        for (const line of metrics.wrapTextWithAnsi(part, Math.max(1, inner))) rows.push({ text: line, role });
      }
    };
    wrap(task.title, 'title');
    rows.push({ text: '', role: 'value' });
    const field = (name, text) => {
      if (text !== '') rows.push({ text: `${pad(name, DETAIL_PAD)}${clip(text, Math.max(1, inner - DETAIL_PAD))}`, role: 'value' });
    };
    field('Status', COLUMNS.find((entry) => entry.status === task.status).name);
    field('Session', sessionDetail(task));
    field('PR', task.prNumber === null ? '' : `#${task.prNumber}`);
    field('Created', formatDate(task.createdAt));
    field('Started', formatDate(task.startedAt));
    field('Done', formatDate(task.doneAt));
    rows.push({ text: '', role: 'value' });
    if (typeof task.description === 'string' && task.description.length > 0) wrap(task.description, 'value');
    else rows.push({ text: '(no description)', role: 'label' });
    return rows;
  }

  function paintDetail(row, inner) {
    const text = pad(clip(row.text, inner), inner);
    if (row.role === 'title') return title(theme, text);
    return row.role === 'label' ? label(theme, text) : value(theme, text);
  }

  function footerRow(inner, task) {
    let queued = false;
    try {
      queued = task !== null && isQueued(task.id) === true;
    } catch {
      // A failing reader offers everything: the wiring, not the paint, refuses.
    }
    const entries = footerEntries({
      task, status: COLUMNS[col].status, detail, confirmDelete, canAssign, owned: owns(task), exactlyOwned: ownsExactly(task), queued,
    });
    return frameRow(pad(legendRow(theme, entries, inner, (text) => measure(helpers, text)), inner));
  }

  // The board: the three columns, or only the focused one when they would not
  // each hold MIN_COLUMN_WIDTH cells.
  function boardRows(inner, bodyRows, hits) {
    const narrow = inner < 3 * MIN_COLUMN_WIDTH + 2 * COLUMN_SEPARATOR.length;
    const separator = paint(theme, FRAME_ROLE, COLUMN_SEPARATOR);
    const shown = narrow ? [col] : [0, 1, 2];
    const base = narrow ? inner : Math.floor((inner - 2 * COLUMN_SEPARATOR.length) / 3);
    const widths = shown.map((_, at) => (narrow || at < 2 ? base : inner - 2 * (base + COLUMN_SEPARATOR.length)));
    const starts = widths.map((_, at) => 2 + widths.slice(0, at).reduce((sum, each) => sum + each + COLUMN_SEPARATOR.length, 0));
    const lines = [];
    if (narrow) {
      const text = pad(clip(`‹ ${COLUMNS[col].name} (${listOf(col).length}) ›`, inner), inner);
      lines.push(frameRow(title(theme, text)));
    } else {
      lines.push(frameRow(shown.map((c, at) => headerCell(c, widths[at], c === col)).join(separator)));
    }
    const bodies = shown.map((c, at) => columnBody(c, widths[at], bodyRows, starts[at], hits));
    for (let r = 0; r < bodyRows; r += 1) lines.push(frameRow(bodies.map((body) => body[r]).join(separator)));
    return lines;
  }

  function detailBody(task, inner, bodyRows) {
    const all = detailRows(task, inner);
    detailOffset = Math.max(0, Math.min(Math.max(0, all.length - bodyRows), detailOffset));
    const lines = [frameRow(pad('', inner))];
    for (const row of all.slice(detailOffset, detailOffset + bodyRows)) lines.push(frameRow(paintDetail(row, inner)));
    while (lines.length < bodyRows + 1) lines.push(frameRow(pad('', inner)));
    return lines;
  }

  function render(width) {
    const w = Number.isFinite(Number(width)) ? Math.floor(Number(width)) : 0;
    const height = cardHeight();
    pointerFrame = undefined;
    if (w <= 0 || height <= 0) return [];
    if (w < MIN_WIDTH || height < MIN_CARD_HEIGHT) return [pad(clip(`${TITLE} — enlarge the terminal`, w), w)];
    const inner = cardInnerWidth(w);
    const bodyRows = height - CHROME_ROWS;
    const task = focused();
    const hits = [];
    const lines = [cardTop(CARD, theme, w, undefined, metrics)];
    if (detail && task !== null) lines.push(...detailBody(task, inner, bodyRows));
    else lines.push(...boardRows(inner, bodyRows, hits));
    lines.push(footerRow(inner, task));
    lines.push(cardBottom(TONE, theme, w, undefined, metrics));
    pointerFrame = { width: w, height: lines.length, hits };
    return lines;
  }

  function keyMatches(data, names) {
    for (const name of names) {
      try {
        if (typeof helpers.matchesKey === 'function' && helpers.matchesKey(data, name)) return true;
      } catch {
        // A throwing matcher never matches; the string fallback decides below.
      }
    }
    const text = typeof data === 'string' ? data : '';
    return names.some((name) => text === name || (text === '\n' && name === 'enter'));
  }

  function isRelease(data) {
    try {
      return typeof helpers.isKeyRelease === 'function' && helpers.isKeyRelease(data) === true;
    } catch {
      return false;
    }
  }

  function dispatch(type, task, extra) {
    try {
      if (onAction !== null) onAction({ type, task, ...(extra || {}) });
    } catch {
      // A failing handoff never kills the card.
    }
  }

  function moveFocus(delta) {
    const next = Math.max(0, Math.min(Math.max(0, listOf(col).length - 1), indexes[col] + delta));
    if (next === indexes[col]) return false;
    indexes[col] = next;
    return true;
  }

  function moveColumn(delta) {
    const next = Math.max(0, Math.min(2, col + delta));
    if (next === col) return false;
    col = next;
    clampIndexes();
    return true;
  }

  function close() {
    try {
      if (onClose !== null) onClose();
    } catch {
      // The overlay is closing anyway.
    }
  }

  function handleInput(data) {
    if (disposed || isRelease(data)) return;
    pointerFrame = undefined;
    const task = focused();
    const status = COLUMNS[col].status;
    if (confirmDelete !== null) {
      const target = byId(confirmDelete);
      confirmDelete = null;
      if (keyMatches(data, ['y']) && target !== null) dispatch('delete', target.task);
      repaint();
      return;
    }
    if (detail) {
      if (keyMatches(data, ['down', 'ctrl+j'])) detailOffset += 1;
      else if (keyMatches(data, ['up', 'ctrl+k'])) detailOffset = Math.max(0, detailOffset - 1);
      else if (keyMatches(data, ['escape', 'enter', 'return'])) detail = false;
      else if (keyMatches(data, ['ctrl+c'])) {
        close();
        return;
      }
      repaint();
      return;
    }
    // A bare line feed is both ctrl+j and a synonym for enter: the move keys are
    // checked first so ctrl+j moves instead of opening.
    if (keyMatches(data, ['down', 'ctrl+j'])) { if (moveFocus(1)) repaint(); return; }
    if (keyMatches(data, ['up', 'ctrl+k'])) { if (moveFocus(-1)) repaint(); return; }
    if (keyMatches(data, ['left'])) { if (moveColumn(-1)) repaint(); return; }
    if (keyMatches(data, ['right'])) { if (moveColumn(1)) repaint(); return; }
    if (keyMatches(data, ['escape', 'ctrl+c'])) { close(); return; }
    if (keyMatches(data, ['n'])) { dispatch('new', null); return; }
    if (task === null) return;
    if (keyMatches(data, ['enter', 'return'])) { detail = true; detailOffset = 0; repaint(); return; }
    // Every key below is offered by the footer and does nothing where it is not
    // offered (S13): the forward moves and the PR key need the lineage of an
    // in-progress task, the return to backlog needs its exact owner, and a done task
    // has no move at all (S16).
    const forward = status === 'in_progress' && owns(task);
    const exact = status === 'in_progress' && ownsExactly(task);
    if (keyMatches(data, ['e']) && status === 'backlog') { dispatch('edit', task); return; }
    if (keyMatches(data, ['x']) && status === 'backlog' && canAssign) { dispatch('send', task); return; }
    if (keyMatches(data, ['>'])) {
      if (status === 'backlog' && canAssign) dispatch('move', task, { to: 'in_progress' });
      else if (forward) dispatch('move', task, { to: 'done' });
      return;
    }
    if (keyMatches(data, ['<']) && exact) { dispatch('move', task, { to: 'backlog' }); return; }    if (keyMatches(data, ['p']) && forward) { dispatch('link-pr', task); return; }
    if (keyMatches(data, ['o']) && task.prNumber !== null) { dispatch('open-pr', task); return; }
    if (keyMatches(data, ['d'])) { confirmDelete = task.id; repaint(); }
  }

  // A click selects the card under the pointer; the wheel walks the focused column.
  function handleMouse(event) {
    if (disposed || event === null || typeof event !== 'object') return undefined;
    const frame = pointerFrame;
    if (!frame || event.width !== frame.width || event.height !== frame.height || detail || confirmDelete !== null) return undefined;
    if (event.type === 'wheel' && event.wheelDelta) {
      const changed = moveFocus(Math.sign(Number(event.wheelDelta)));
      if (changed) {
        pointerFrame = undefined;
        repaint();
      }
      return { handled: true, render: changed };
    }
    if (event.button !== 'left') return undefined;
    const hit = frame.hits.find((candidate) => candidate.y === event.y && event.x >= candidate.x0 && event.x < candidate.x1);
    if (hit === undefined) return undefined;
    if (event.type === 'press') return { handled: true, render: false };
    if (event.type !== 'click') return undefined;
    col = hit.col;
    indexes[col] = hit.index;
    pointerFrame = undefined;
    repaint();
    return { handled: true, render: true };
  }

  function invalidate() {
    pointerFrame = undefined;
  }

  function dispose() {
    disposed = true;
    pointerFrame = undefined;
  }

  clampIndexes();
  return { render, handleInput, handleMouse, invalidate, dispose, setBoard, setSessionOf };
}

module.exports = { createTasksView, footerEntries };
