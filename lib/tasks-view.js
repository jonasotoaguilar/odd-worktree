'use strict';
// tasks-board T2/T10 (S3, S4, S5, S11, S13, S14, S16): the kanban card of `/tasks`.
//
// Three columns — Backlog, In progress, Done — each with its count, one card per
// task in TWO rows: the title row `#<id> · <title>` and one muted meta row (how long
// ago it was created, the issue it is related to, its session as `ses: …`, and the PR
// that closed it). Anything missing is skipped, so no column pays for a cell it has
// nothing to say in (S17, S18). Two rows and no blank row between cards is the whole
// card: consecutive cards of a column sit next to each other and are told apart by
// the brighter title row against the dimmer meta row (S5). One blank row separates the
// rule that carries the frame title from the column headers (S9), and that title reads
// `Tasks · <project>` — the project half in the gray role — when the panel knows it
// (S13). `enter` opens the whole task. The footer lists ONLY the keys the focused task
// can use (S13, D16), so a key that would do nothing is never offered. S15/L2 is the
// human's own product rule, not a bug: the three MANUAL moves — in progress to backlog, in
// progress to done, backlog to in progress — are offered to EVERY session, and each one ASKS
// first with the same inline confirmation the delete already used, never a silent write.
// S16/L3 names a done card's one move `reopen`: `r`, confirmed the same way, back to backlog.
// What a session still decides is everything that is not a manual move: linking a PR to an
// in-progress card belongs to its owner or its `/warp` lineage, and the footer's pin and the
// `In progress` ordering read that same lineage (S4, D12). A done card that has no PR yet
// takes one from any session (S8).
//
// S4/S14: `In progress` leads with the cards related to the session the panel opened
// from (its own, and its `/warp` ancestors'), in the board's own order, and the rest
// follow in that same order. A related card ends its title row with ONE nerd-font pin
// (`PIN_GLYPH`); every in-progress card that has a session ends it with ONE filled
// circle — warm (`warning`) while that session is OPEN and gray (`dim`) while it is not,
// resolved through the shared palette so a theme without `warning` still draws the gray
// one. A card with no session draws no circle (its meta row already says `⚠ no session`),
// the marks are measured before the title is clipped, and Backlog and Done carry
// nothing. The view stays synchronous and pure: the PANEL owns the presence read and
// hands it in as `sessionLive(id) -> boolean`.
//
// S3: `ctrl+j`/`ctrl+k` and the shifted pair are the same move as `↓`/`↑` on the board
// list and in the detail, resolved through the one scroll normaliser the full-screen
// readers already share (`lib/preview-scroll-keys.js`), which also reads the raw
// CSI-u and modifyOtherKeys bytes. They are compatibility only: no footer ever names
// one. Every move key is checked BEFORE `enter`, because a legacy terminal sends the
// same LF byte for `ctrl+j` and `enter`, and there the move wins.
//
// S1/S12: creating, editing and the PR selector happen in a POPUP drawn INSIDE
// this box, the way the detail is, never in the host's editor or its `select` at the
// bottom of the screen. `n` on backlog focus and `e` on a backlog card open one
// centered modal box with one multi-line text area, held in the ONE format
// `saveText` parses (title, blank line, description) through
// `controller.taskText`, and `enter` hands that text back as a `save` intent so the
// wiring writes it with the existing action. `p` on an owned in-progress card opens
// the same box as a pull-request picker: the rows are the snapshot the board read
// (`pullRequests`, filled by `setPullRequests` after the `load-prs` intent), the
// selection scrolls, and a typed number or URL wins over it before `enter` hands a
// `link-pr` intent over. While either popup is open NO board key reaches the board:
// it consumes every key, its footer lists only its own keys, and a click does
// nothing.
//
// S10/S11: the RELATED ISSUE is the third popup of that family and a STEP of the form:
// `alt+i` inside the create/edit popup opens the issue picker — the open issues, number and
// title, the highlight moved by `↑/↓` — where `enter` relates the highlighted one and `c`
// turns it into a task whose title reads `#<n> <issue title>` and whose description is the
// issue's body. Both keys are ALT CHORDS because the form is a text area: a bare `i` or `u`
// is a letter the person is typing. `alt+u`, in the edit popup of a backlog card that has an
// issue, clears it. The issue LIST and that one body are the PANEL's reads, on the same
// snapshot pattern as the PR list (`{ loading, rows, error }`); a failed read shows its line
// in the box and the board keeps working without `gh`. A card that already has an issue is
// never re-assigned here, and the issue never travels inside the text format.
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
// S3: the one key normaliser the preview readers share, so the aliases (and the raw
// extended-keyboard bytes) are decided in ONE place and never duplicated here.
const { ACTIONS: SCROLL_ACTIONS, resolveScrollAction } = require('./preview-scroll-keys.js');
const { description, highlight, label, legendRow, paint, title, value } = require('./tui-paint.js');
const { measure, scrollWindow } = require('./view-layout.js');
const { columns, sessionLabel } = require('./tasks-board.js');
// The one text format a task is written in (`taskText`) and read back with
// (`parseTaskText`): the popup prefills and saves through it, never a copy.
const controller = require('./tasks-controller.js');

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
// S9: the top rule, the blank margin row under it, the header row, the footer and
// the bottom rule.
const CHROME_ROWS = 5;
// S5: a card is its title row and its muted meta row — no blank row between cards.
const CARD_ROWS = 2;
const MIN_CARD_HEIGHT = CHROME_ROWS + CARD_ROWS;
const MAX_CARD_HEIGHT = 32;
const MIN_WIDTH = 24;
const MIN_COLUMN_WIDTH = 14;
// 0-based row of the first card: the top rule, the margin row and the header precede it.
const BODY_TOP = 3;
const NO_SESSION = '⚠ no session';
// S18: the session cell's own prefix, so a cell always reads as a session.
const SES_PREFIX = 'ses: ';
// S4: the one nerd-font pin THIS session's own in-progress cards wear, at the far right
// of their title row. U+F08D is Font Awesome's `thumbtack`, which Nerd Fonts maps in the
// same private-use block the board's pull-request mark (`\ue726`) already uses, so it is
// one column wide and needs no patch of its own.
const PIN_GLYPH = '\uf08d';
// S14: the live-status mark — ONE filled circle, the same glyph in both states, and the
// role is the whole difference. U+25CF is one column wide.
const STATUS_GLYPH = '●';
// S14: the warm role an OPEN session wears. The idle state wears the palette's gray
// (`label`, the `dim` role); a theme that does not name `warning` falls back to it.
const LIVE_ROLE = 'warning';
// S4: the role the pin wears, the palette's primary accent — it says "mine", which is
// neither the live state nor the idle one.
const PIN_ROLE = 'accent';
// The sentinel one role probe paints, to learn whether a theme really resolves a role or
// simply hands the text back unpainted.
const ROLE_PROBE = 'probe';
// The one separator of the meta row (S17).
const META_SEPARATOR = ' · ';
// S17: the creation age, in the vocabulary the closed age (S7) uses too.
const AGE_MINUTE = 60 * 1000;
const AGE_HOUR = 60 * AGE_MINUTE;
const AGE_DAY = 24 * AGE_HOUR;
const AGE_WEEK = 7 * AGE_DAY;
const DETAIL_PAD = 9;
// S1/S12: the create/edit popup. It is drawn with the same card helpers as the
// board frame, inside it, and never wider than the box it sits in.
const MODAL_NEW_TITLE = 'New task';
const MODAL_EDIT_TITLE = 'Edit task';
const MODAL_MAX_WIDTH = 72;
const MODAL_MAX_HEIGHT = 10;
// The modal box's top rule, footer row and bottom rule: what it spends besides text.
const MODAL_CHROME_ROWS = 3;
// S1: the popup's own footer, exactly these three and no ctrl variant (S3 adds
// those as silent aliases elsewhere).
const MODAL_FOOTER = Object.freeze([
  Object.freeze({ key: '↑/↓', text: '↑/↓ scroll', short: '↑/↓ scroll', priority: 100 }),
  Object.freeze({ key: 'enter', text: 'enter save', short: 'enter save', priority: 90 }),
  Object.freeze({ key: 'esc', text: 'esc cancel', short: 'esc cancel', priority: 80 }),
]);
// S1: the PR picker's own footer. `ctrl+j`/`ctrl+k` scroll too but are never
// printed (S3: compatibility only, never an advertised shortcut).
const PICKER_FOOTER = Object.freeze([
  Object.freeze({ key: '↑/↓', text: '↑/↓ scroll', short: '↑/↓ scroll', priority: 100 }),
  Object.freeze({ key: 'enter', text: 'enter link', short: 'enter link', priority: 90 }),
  Object.freeze({ key: 'esc', text: 'esc cancel', short: 'esc cancel', priority: 80 }),
]);
const PICKER_LOADING_TEXT = 'loading…';
const PICKER_EMPTY_TEXT = 'no pull requests';
const PICKER_NUMBER_PREFIX = 'number: ';
// S10/S11: the issue picker — the third popup of the same family. Its rows are the issues the
// panel read (`issues`, filled by `setIssues` after the `load-issues` intent), and the form
// shows the number it picked as `issue: #<n>`.
const ISSUE_EMPTY_TEXT = 'no issues';
// What the box says while a pick that BECOMES a task is reading the issue's own body: the list
// never carries it, so that one read is asynchronous and the box waits for it.
const ISSUE_CONVERTING_TEXT = 'reading the issue…';
const ISSUE_DRAFT_FAILED = 'the issue could not be read';
const ISSUE_PREFIX = 'issue: ';
// The two keys of the form. They are ALT CHORDS because the popup IS a text area: a bare `i` or
// `u` is a letter the person is typing, and it stays one.
const ISSUE_KEY = 'alt+i';
const UNASSIGN_KEY = 'alt+u';
const ISSUE_FOOTER_ENTRY = Object.freeze({ key: ISSUE_KEY, text: `${ISSUE_KEY} issue`, short: `${ISSUE_KEY} issue`, priority: 85 });
const UNASSIGN_FOOTER_ENTRY = Object.freeze({ key: UNASSIGN_KEY, text: `${UNASSIGN_KEY} unassign`, short: `${UNASSIGN_KEY} unassign`, priority: 84 });
// S10: the issue picker's own footer. `c make task` converts the pick into a task and exists
// only in the create flow, where there is no task yet to adapt.
const ISSUE_PICKER_FOOTER = Object.freeze([
  Object.freeze({ key: '↑/↓', text: '↑/↓ scroll', short: '↑/↓ scroll', priority: 100 }),
  Object.freeze({ key: 'enter', text: 'enter assign', short: 'enter assign', priority: 90 }),
  Object.freeze({ key: 'c', text: 'c make task', short: 'c make task', priority: 85 }),
  Object.freeze({ key: 'esc', text: 'esc back', short: 'esc back', priority: 80 }),
]);
// Every key that is NOT typed into the text area while the popup is open. A board
// key is listed here so it is consumed silently instead of reaching the board.
const NON_TEXT_KEYS = Object.freeze([
  'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'tab', 'insert', 'space',
]);
// S3: the silent scroll aliases, the same move as `↓`/`↑` on the list and in the
// detail. Hosts spell the modifier order both ways, so both are listed; nothing here
// is ever printed in a footer.
const MOVE_DOWN_KEYS = Object.freeze(['down', 'ctrl+j', 'ctrl+shift+j', 'shift+ctrl+j']);
const MOVE_UP_KEYS = Object.freeze(['up', 'ctrl+k', 'ctrl+shift+k', 'shift+ctrl+k']);

function sanitize(text) {
  const raw = typeof text === 'string' ? text : (text == null ? '' : String(text));
  return raw
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ');
}

// S1: the pull-request snapshot the picker lists, or null when the board has not
// read it yet. Only rows with a usable number are kept, so a malformed answer can
// never paint a row nobody could link. The view is synchronous, so this is a plain
// snapshot: the panel fills it through `setPullRequests`.
function normalizePullRequests(value) {
  if (value === null || typeof value !== 'object') return null;
  const rows = Array.isArray(value.rows)
    ? value.rows.filter((row) => row !== null && typeof row === 'object'
      && Number.isInteger(row.number) && row.number > 0)
    : [];
  return {
    loading: value.loading === true,
    rows,
    error: typeof value.error === 'string' && value.error !== '' ? value.error : null,
  };
}

// One picker row, in the shape the board has always listed a pull request.
function pullRequestLabel(row) {
  const state = row.state === undefined || row.state === null ? '' : String(row.state).toLowerCase();
  return `#${row.number} [${state}] ${row.title}`;
}

// S10: the issue snapshot the picker lists, or null when the board has not read it yet. Only
// rows with a usable number are kept, so a malformed answer can never paint a row nobody could
// relate to; the view is synchronous, so the panel fills it through `setIssues`.
function normalizeIssues(value) {
  if (value === null || typeof value !== 'object') return null;
  const rows = Array.isArray(value.rows)
    ? value.rows.filter((row) => row !== null && typeof row === 'object'
      && Number.isInteger(row.number) && row.number > 0)
    : [];
  return {
    loading: value.loading === true,
    rows,
    error: typeof value.error === 'string' && value.error !== '' ? value.error : null,
  };
}

// S10: one issue row — its NUMBER and its TITLE, so a related issue is visible where the choice
// is made.
function issueLabel(row) {
  const title = typeof row.title === 'string' ? row.title : '';
  return title === '' ? `#${row.number}` : `#${row.number} ${title}`;
}

// S10: the text a converted issue becomes. `#<n> <issue title>` keeps the card readable where
// the task came from, and the issue's body is the description — the one format `saveText`
// already parses, never a second one.
function issueTaskText(issue) {
  const title = typeof issue.title === 'string' ? issue.title.trim().replace(/\s+/g, ' ') : '';
  const body = typeof issue.body === 'string' ? issue.body.trim() : '';
  const head = title === '' ? `#${issue.number}` : `#${issue.number} ${title}`;
  return body === '' ? head : `${head}\n\n${body}`;
}

// S14: whether the theme actually PAINTS `role`. A theme that throws, that has no `fg`,
// or that answers the text unchanged does not resolve it, and a caller that needs a
// fallback (the idle circle's gray) must use it instead of pretending the two states
// differ. Nothing here invents a colour or an escape: the probe is the palette's own
// `paint`.
function roleIsPainted(theme, role) {
  const painted = paint(theme, role, ROLE_PROBE);
  return painted !== ROLE_PROBE && painted.includes(ROLE_PROBE);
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

// D16/S15: the keys one focused task can use, in display order, given what it is. `task` is
// null for an empty column; `confirm` is the open confirmation (`{ id, text }`) or null, and
// it takes the whole footer while it is up; `owned` says the current session is the card's
// owner or in its `/warp` lineage, which is what the PR link and the marks still need (S4,
// D12) — the MANUAL moves are offered to every session (S15), so nothing else is gated. A
// busy agent gets no card of its own (D22), so there is nothing that could keep a card here.
// Pure, so the rule "never offer a key that does nothing" is testable without painting.
function footerEntries({ task, status, detail, confirm, canAssign = true, owned = false }) {
  const entry = (shortcut, text, priority) => ({
    key: shortcut, text: `${shortcut} ${text}`, short: `${shortcut} ${text}`, priority,
  });
  if (confirm !== null && confirm !== undefined) {
    return [entry('y', confirm.text, 100), entry('esc', 'cancel', 90)];
  }
  if (detail) return [entry('↑/↓', 'scroll', 100), entry('esc', 'back', 90)];
  const entries = [entry('←/→', 'column', 70)];
  if (task !== null) {
    entries.push(entry('enter', 'detail', 80));
    if (status === 'backlog') {
      entries.push(entry('e', 'edit', 85));
      // A key that needs a session is offered only when this session has one.
      if (canAssign) entries.push(entry('x', 'send', 95), entry('>', 'in progress', 60));
    } else if (status === 'in_progress') {
      // S15: the two manual moves are every session's. The PR key is not: closing the
      // card with a PR is the work of the session that owns it, or of its `/warp` fork.
      entries.push(entry('<', 'backlog', 60), entry('>', 'done', 55));
      if (owned) entries.push(entry('p', 'pr', 50));
    } else if (status === 'done') {
      // S16: one move, under the human's own name for it, plus the PR the card may still
      // take while it has none (S8).
      entries.push(entry('r', 'reopen', 65));
      if (task.prNumber === null) entries.push(entry('p', 'pr', 50));
    }
    if (task.prNumber !== null) entries.push(entry('o', 'open pr', 45));
    entries.push(entry('d', 'delete', 40));
  }
  // S2: a task is created from backlog focus only, so `n` is offered nowhere else.
  if (status === 'backlog') entries.push(entry('n', 'new', 75));
  entries.push(entry('esc', 'close', 30));
  return entries;
}

function formatDate(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '';
}

/**
 * S17: how long ago a task was created, in the SAME vocabulary the closed age of a
 * done card uses (S7) — `now`, `3m`, `5h`, `1d`, `2w` — so two surfaces never describe an
 * elapsed span two different ways. Pure: `nowMs` is the caller's clock.
 *
 * A date the board does not have, or one that is not a number, paints nothing (`''`);
 * a clock reading before the creation is `now`, never a negative age.
 *
 * @param {number} createdAt epoch ms of the creation.
 * @param {number} nowMs epoch ms to measure against, read once per render.
 * @returns {string} the age label, or `''` when there is no date to describe.
 */
function createdAge(createdAt, nowMs) {
  if (createdAt === null || createdAt === undefined) return '';
  const created = Number(createdAt);
  const now = Number(nowMs);
  if (!Number.isFinite(created) || !Number.isFinite(now)) return '';
  const elapsed = now - created;
  if (!(elapsed >= AGE_MINUTE)) return 'now';
  if (elapsed < AGE_HOUR) return `${Math.floor(elapsed / AGE_MINUTE)}m`;
  if (elapsed < AGE_DAY) return `${Math.floor(elapsed / AGE_HOUR)}h`;
  if (elapsed < AGE_WEEK) return `${Math.floor(elapsed / AGE_DAY)}d`;
  return `${Math.floor(elapsed / AGE_WEEK)}w`;
}

/**
 * S17: the related issue as one cell, or `''` when the task has none. The field
 * arrives with a later task, so it is read defensively: a number (or an object
 * naming one) paints `#<n>`, a string of digits does too, and anything else paints
 * nothing rather than a cell nobody can read.
 */
function issueCell(task) {
  const field = task !== null && typeof task === 'object' ? task.issue : undefined;
  const value = field !== null && typeof field === 'object' ? field.number : field;
  if (Number.isInteger(value) && value > 0) return `#${value}`;
  const digits = typeof value === 'string' ? value.trim() : '';
  return /^\d+$/.test(digits) ? `#${digits}` : '';
}

/**
 * Mount the kanban card.
 *
 * @param {object} options
 * @param {object} [options.board] the board to show (`lib/tasks-board.js`).
 * @param {string} [options.project] the project name shown after `Tasks` in the frame
 *   title (S13); omitted or blank leaves the title as `Tasks` alone.
 * @param {number|Function} [options.now] the clock the creation age is measured
 *   against (S17); `Date.now` when absent.
 * @param {Function} [options.sessionOf] id -> `{ id, name? }` | `null` (gone) | `undefined` (unknown).
 * @param {object} [options.theme] the host theme; a missing or hostile one leaves text plain.
 * @param {number|Function} [options.rowsAvailable] the terminal rows the host offers, or a reader for them.
 * @param {object} [options.helpers] `visibleWidth`/`truncateToWidth`/`matchesKey`/`isKeyRelease`, injected.
 * @param {string[]} [options.sessionIds] this session and its `/warp` ancestors, current first: the lineage of a card.
 * @param {string} [options.sessionId] the exact current session, the only one that returns a card to backlog.
 * @param {Function} [options.sessionLive] id -> whether that session is OPEN right now
 *   (S14). The panel owns the read; a missing reader, an answer that is not `true` and a
 *   reader that throws all mean "not live" (the idle circle) and never a crash.
 * @param {object} [options.pullRequests] the PR snapshot the picker lists (`{ loading, rows, error }`); a missing one asks the wiring for it.
 * @param {object} [options.issues] the issue snapshot the ISSUE picker lists (`{ loading, rows, error }`,
 *   rows being `{ number, title }`); a missing one asks the wiring for it each time the box opens (S10).
 * @param {Function} [options.onAction] `{ type, task, to?, prNumber?, number?, id?, text?, issue? }` for send, edit,
 *   new, move, load-prs, load-issues, issue-draft, link-pr, open-pr, delete, save.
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

  // S4: assigned once the lineage below is known, because the `In progress` order it
  // shows depends on it.
  let cols;
  let col = 0;
  const indexes = [0, 0, 0];
  let detail = false;
  let detailOffset = 0;
  // S1/S12: the open create/edit popup, or null. `text` is the whole task in the
  // format `saveText` parses, `offset` its first visible text row, and `follow`
  // keeps the caret — the end of the text — in view while typing. S10/S11: `issue` is the
  // related issue the form holds BESIDE that text (`null` when it has none), saved with it,
  // and `status` is the column the card was in when the box opened.
  let modal = null;
  // S1: the pull-request snapshot the picker lists (`null` until the board reads it)
  // and the open picker: the task it belongs to, the highlighted row and the number
  // the person typed, which wins over the highlight.
  let pullRequests = normalizePullRequests(opts.pullRequests);
  let picker = null;
  // S10: the issue snapshot the issue picker lists (`null` until the board reads it) and
  // the open issue picker — the highlighted row, whether a conversion is reading the picked
  // issue, and the line a failed read leaves in the box. It is a STEP of the form popup, not
  // a second modal system: `esc` returns to the form, never to the board.
  let issues = normalizeIssues(opts.issues);
  let issuePicker = null;
  // The ID the confirmation belongs to, never a boolean: a refresh can put another
  // task under the cursor, and the same `y` must not act on that one. `kind` is what the
  // `y` will do — `delete`, a `move` to `confirm.to`, or `reopen` (S15, S16).
  let confirm = null;
  // Whether a key may take the task for a session: `x`, and the move to in progress,
  // need one. The wiring says so when this session has no id yet; a view mounted
  // with neither an id nor an opinion offers nothing that needs one.
  const declaredSessions = Array.isArray(opts.sessionIds) ? opts.sessionIds : [opts.sessionId];
  const lineageIds = new Set(declaredSessions.filter((id) => typeof id === 'string' && id.length > 0));
  const canAssign = typeof opts.canAssign === 'boolean' ? opts.canAssign : lineageIds.size > 0;
  // S14: the circle's two states, resolved ONCE per mount through the shared palette. A
  // live session wears the warm `warning` role; a theme that does not name it falls back
  // to the gray role the idle circle already wears, so the pair stays one warm and one
  // gray and never an unpainted glyph a reader cannot tell apart.
  const liveMark = roleIsPainted(theme, LIVE_ROLE)
    ? (text) => paint(theme, LIVE_ROLE, text)
    : (text) => label(theme, text);
  const idleMark = (text) => label(theme, text);
  const pinMark = (text) => paint(theme, PIN_ROLE, text);
  const sessionLive = typeof opts.sessionLive === 'function' ? opts.sessionLive : null;
  let pointerFrame;
  let disposed = false;
  // S17: one clock read per painted frame, so every card of a board describes the same
  // instant. The reader is the panel's own seam when it has one (`Date.now` otherwise).
  const clock = typeof opts.now === 'function' ? opts.now : null;
  let paintedAt = 0;

  function nowMs() {
    if (clock !== null) {
      try {
        const value = Number(clock());
        if (Number.isFinite(value)) return value;
      } catch {
        // A throwing clock falls back to this process's own.
      }
    }
    return Date.now();
  }

  // S13: `Tasks · <project>`, the project half in the muted role the substrate paints
  // a subtitle with. The panel passes the name — the view never reads git — and an
  // unknown project leaves the title alone instead of inventing one.
  const project = typeof opts.project === 'string' ? sanitize(opts.project).replace(/\s+/g, ' ').trim() : '';
  const CARD = Object.freeze({
    title: TITLE,
    tone: TONE,
    ...(project === '' ? {} : { subtitle: project }),
  });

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

  // D12/S4: the current session (or the sessions its `/warp` fork descends from) is the
  // same work: the pin, the `In progress` ordering and the PR key of a card all read that,
  // and the automatic paths decide on it. Since S15 it no longer gates a MANUAL move, which
  // every session makes by hand and confirms first.
  function owns(task) {
    return task !== null && task.sessionId !== null && lineageIds.has(task.sessionId);
  }

  // S4: `In progress` lists THIS session's cards first — the ones whose owner is in the
  // panel's lineage, the same reading the pin and the forward keys use — and after them
  // the rest, each group in the order `columns()` gave it, so nothing is re-sorted by
  // anything else. Backlog and Done keep the order the board gave them.
  function ordered(next) {
    const shaped = columns(next);
    const related = shaped.in_progress.filter((task) => owns(task));
    if (related.length === 0) return shaped;
    const rest = shaped.in_progress.filter((task) => !owns(task));
    return { ...shaped, in_progress: [...related, ...rest] };
  }

  // S14: is the card's session OPEN right now? The view is synchronous, so the PANEL owns
  // the bounded presence read and hands the answer in through `sessionLive`. A missing
  // reader, an answer that is not `true`, a reader that throws and a card with no session
  // are all "not live" — the idle circle, never a crash and never a working state nobody
  // observed.
  function isLive(task) {
    if (sessionLive === null) return false;
    if (task.sessionId === null || task.sessionId === undefined || task.sessionId === '') return false;
    try {
      return sessionLive(task.sessionId) === true;
    } catch {
      return false;
    }
  }

  // S4/S14: the marks at the far RIGHT of an in-progress title row, in this order: the pin
  // of THIS session's card (S4), then its live-status circle (S14). Another session's
  // card carries the circle alone; a card with no session carries neither, because
  // `⚠ no session` already says it. Backlog and Done carry no mark at all.
  function titleMarks(task) {
    if (task.status !== 'in_progress') return [];
    const marks = [];
    if (owns(task)) marks.push({ glyph: PIN_GLYPH, paint: pinMark });
    if (task.sessionId !== null && task.sessionId !== undefined && task.sessionId !== '') {
      marks.push({ glyph: STATUS_GLYPH, paint: isLive(task) ? liveMark : idleMark });
    }
    return marks;
  }

  // The new board replaces the old one; the focus follows the same task when it
  // is still there and otherwise stays at the same place, clamped.
  function setBoard(next) {
    const before = focused();
    cols = ordered(next);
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
    if (confirm !== null && !cols.backlog.concat(cols.in_progress, cols.done).some((task) => task.id === confirm.id)) {
      confirm = null;
    }
    if (confirm !== null) col = columnOf(confirm.id, col);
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

  // S1: the PR read is the panel's, because this view is synchronous. The answer
  // replaces the snapshot the picker lists and the box repaints with it; a picker
  // already open keeps a highlight that is still inside the new list.
  function setPullRequests(next) {
    pullRequests = normalizePullRequests(next);
    if (picker !== null && pullRequests !== null) {
      picker.index = Math.max(0, Math.min(Math.max(0, pullRequests.rows.length - 1), picker.index));
    }
    pointerFrame = undefined;
    repaint();
  }

  // S10: the issue read is the panel's too, on the same pattern. A box already open keeps a
  // highlight that is still inside the new list.
  function setIssues(next) {
    issues = normalizeIssues(next);
    if (issuePicker !== null && issues !== null) {
      issuePicker.index = Math.max(0, Math.min(Math.max(0, issues.rows.length - 1), issuePicker.index));
    }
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

  // S18: the session cell, and it ALWAYS reads as a session. Its label is the name
  // when the session has one, else the existing 8-character id (S17); an in-progress
  // task whose session is gone keeps the `⚠ no session` orphan word, now labelled. It
  // is clamped to `budget`, the room the rest of the row leaves it, so a long name is
  // never the reason a PR disappears from the card.
  function sessionCell(task, budget) {
    if (task.sessionId === null || task.sessionId === undefined || task.sessionId === '') return '';
    const known = sessionOf(task.sessionId);
    if (known === null) return task.status === 'in_progress' ? `${SES_PREFIX}${NO_SESSION}` : '';
    const width = Math.floor(budget) - measure(helpers, SES_PREFIX);
    if (!(width >= 1)) return '';
    const shown = sessionLabel(known || { id: task.sessionId }, width);
    return shown === '' ? '' : `${SES_PREFIX}${shown}`;
  }

  // S17/S18: the meta row, in this order and skipping what is missing — how long ago
  // the task was created, the issue it is related to, its session (`ses: …`) and the
  // PR. The cells before and after the session decide its budget, and the whole row is
  // then clipped to the column by `cardCells`, so the row is one painted line whatever
  // the column width is.
  function metaText(task, room) {
    const head = [];
    const age = createdAge(task.createdAt, paintedAt);
    if (age !== '') head.push(age);
    const issue = issueCell(task);
    if (issue !== '') head.push(issue);
    const separator = measure(helpers, META_SEPARATOR);
    let used = head.reduce((sum, cell, at) => sum + (at === 0 ? 0 : separator) + measure(helpers, cell), 0);
    const pr = task.prNumber === null || task.prNumber === undefined ? '' : `PR #${task.prNumber}`;
    const tail = pr === '' ? 0 : separator + measure(helpers, pr);
    const session = sessionCell(task, room - used - (head.length === 0 ? 0 : separator) - tail);
    const cells = [...head];
    if (session !== '') cells.push(session);
    if (pr !== '') cells.push(pr);
    return cells.join(META_SEPARATOR);
  }

  // S5/S17: the two rows of one card — `#<id> · <title>` with its marks at the far right,
  // then the meta row — each exactly the column's width, and the focused card highlighted
  // on BOTH of them, marks included: the band is painted over the whole title row so the
  // focus never stops before the pin and the circle (S4). The marks are measured BEFORE
  // the title is clipped, so they can never push it out of the column; a column too narrow
  // to hold both gives the room to the title and drops the marks, because the title is what
  // the card is for (S4, S14).
  function cardCells(task, width, isFocus) {
    const marks = titleMarks(task);
    const marksWidth = marks.reduce((sum, mark) => sum + measure(helpers, mark.glyph), 0);
    let titleRoom = width - marksWidth;
    if (!(titleRoom >= 1)) {
      marks.length = 0;
      titleRoom = width;
    }
    const titleText = pad(clip(`#${task.id} · ${task.title}`, titleRoom), titleRoom);
    const paintedMarks = marks.map((mark) => mark.paint(mark.glyph)).join('');
    const first = isFocus
      ? highlight(theme, `${titleText}${paintedMarks}`, true)
      : `${value(theme, titleText)}${paintedMarks}`;
    const second = pad(clip(metaText(task, width), width), width);
    return isFocus
      ? [first, highlight(theme, second, true)]
      : [first, label(theme, second)];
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

  // S7/S16: a date field of the detail is the absolute timestamp it already printed, PLUS
  // how long ago that was, in the SAME vocabulary the meta row's creation age uses — through
  // `createdAge`, never a second formatter. A card the board has no date for prints nothing
  // at all and invents neither a date nor an age.
  function stampAgeCell(at) {
    const stamp = formatDate(at);
    if (stamp === '') return '';
    const age = createdAge(at, paintedAt);
    return age === '' ? stamp : `${stamp}${META_SEPARATOR}${age}`;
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
    field('Done', stampAgeCell(task.doneAt));
    // S16: its own row, with its age, only when the card carries the field — a card that was
    // never reopened says nothing rather than inventing a reopen date.
    field('Reopened', stampAgeCell(task.reopenedAt));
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

  // S15/S16: what the open confirmation's `y` will do, in the footer's own words — the move
  // it names, or `delete` / `reopen`, always with the card it belongs to.
  function confirmText(pending) {
    if (pending.kind === 'delete') return `delete #${pending.id}`;
    if (pending.kind === 'reopen') return `reopen #${pending.id}`;
    const column = COLUMNS.find((entry) => entry.status === pending.to);
    return `${(column === undefined ? String(pending.to) : column.name).toLowerCase()} #${pending.id}`;
  }

  function footerRow(inner, task) {
    const entries = footerEntries({
      task,
      status: COLUMNS[col].status,
      detail,
      confirm: confirm === null ? null : { id: confirm.id, text: confirmText(confirm) },
      canAssign,
      owned: owns(task),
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
    // S17: one instant for the whole frame, so two cards of one board never disagree
    // about how old they are.
    paintedAt = nowMs();
    const lines = [cardTop(CARD, theme, w, undefined, metrics)];
    if (modal !== null) {
      // The popup takes the body AND the board's footer row, so the board offers no
      // key while it is open (S1, S12); the board's own frame stays around it. S10: the
      // issue picker is a STEP of that popup, drawn in the same box.
      lines.push(...(issuePicker === null ? modalRows(inner, bodyRows + 2) : issuePickerRows(inner, bodyRows + 2)));
    } else if (picker !== null) {
      // S1: the PR picker is the same box, so the board's footer is covered by it too.
      lines.push(...pickerRows(inner, bodyRows + 2));
    } else if (detail && task !== null) {
      // The detail's own blank row is the margin: its first row never sits on the rule.
      lines.push(...detailBody(task, inner, bodyRows + 1));
      lines.push(footerRow(inner, task));
    } else {
      // S9: one blank row between the rule that carries `Tasks` and the headers, so the
      // title and the list are not stuck together.
      lines.push(frameRow(pad('', inner)));
      lines.push(...boardRows(inner, bodyRows, hits));
      lines.push(footerRow(inner, task));
    }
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

  // S3: the direction one key asks the list or the detail to move in: `↓`/`↑`, the
  // silent `ctrl+j`/`ctrl+k` aliases and their shifted spellings, and the raw CSI-u /
  // modifyOtherKeys bytes the shared normaliser already reads. A bare LF is refused
  // there (it is Enter), so the view's own matcher still owns it — and every caller
  // checks this BEFORE `enter`, which is what makes `ctrl+j` scroll on a legacy
  // terminal instead of opening the detail.
  function moveStep(data) {
    if (keyMatches(data, MOVE_DOWN_KEYS)) return 1;
    if (keyMatches(data, MOVE_UP_KEYS)) return -1;
    const action = resolveScrollAction(helpers, data);
    if (action === SCROLL_ACTIONS.PAGE_DOWN) return 1;
    if (action === SCROLL_ACTIONS.PAGE_UP) return -1;
    return 0;
  }

  function handOff(action) {
    try {
      if (onAction !== null) onAction(action);
    } catch {
      // A failing handoff never kills the card.
    }
  }

  function dispatch(type, task, extra) {
    handOff({ type, task, ...(extra || {}) });
  }

  // S1/S12: open the popup. A task prefills it with the text `saveText` already
  // parses, so edit writes back exactly what it read; a new task starts empty. S10/S11: the
  // related issue and the column the card was in are part of the form, so the box can offer
  // the issue keys exactly where they would work.
  function openModal(task) {
    modal = {
      id: task === null ? null : task.id,
      text: task === null ? '' : controller.taskText(task),
      offset: 0,
      follow: true,
      issue: task === null || !Number.isInteger(task.issue) || task.issue < 1 ? null : task.issue,
      status: task === null ? null : task.status,
    };
    pointerFrame = undefined;
    repaint();
  }

  // S1: `enter` saves — the same action the host editor used to feed — so the
  // wiring writes the task and repaints the board from the saved document. The related
  // issue rides beside the text (S10, S11): `null` clears it, a number relates it.
  function commitModal() {
    const pending = modal;
    modal = null;
    issuePicker = null;
    pointerFrame = undefined;
    handOff({ type: 'save', id: pending.id, text: pending.text, issue: pending.issue });
    repaint();
  }

  // S10: a new task may relate an issue (and replace the pick if it picked wrong); an existing
  // backlog card may be GIVEN one only while it has none, because a card that already has one is
  // not re-assignable from the card (S11).
  function modalCanAssignIssue() {
    if (modal === null) return false;
    if (modal.id === null) return true;
    return modal.status === 'backlog' && modal.issue === null;
  }

  // S11: only the edit popup of a backlog card that HAS one offers to clear it, and clearing
  // writes `null` with the rest of the form.
  function modalCanClearIssue() {
    return modal !== null && modal.id !== null && modal.status === 'backlog' && modal.issue !== null;
  }

  // S10/S11: the form's own footer — scroll, save, the issue keys it can use, and cancel. The
  // issue keys are offered only when they would do something, like every board key.
  function modalFooterEntries() {
    const entries = [MODAL_FOOTER[0], MODAL_FOOTER[1]];
    if (modalCanAssignIssue()) entries.push(ISSUE_FOOTER_ENTRY);
    if (modalCanClearIssue()) entries.push(UNASSIGN_FOOTER_ENTRY);
    entries.push(MODAL_FOOTER[2]);
    return entries;
  }

  // A pasted block may carry newlines (the text area is multi-line); everything the
  // terminal sends as a control sequence is not text (AGENTS.md invariant 17).
  function appendModalText(data) {
    const raw = typeof data === 'string' ? data : '';
    const text = sanitize(raw);
    if (text === '') return;
    modal.text += text;
    // The caret is at the end, so the end is what stays in view.
    modal.follow = true;
    repaint();
  }

  // Every key the popup consumes answers true, so nothing is forwarded to the board.
  function modalConsumes(data) {
    if (keyMatches(data, ['escape'])) {
      modal = null;
      pointerFrame = undefined;
      repaint();
      return true;
    }
    if (keyMatches(data, ['enter', 'return'])) {
      commitModal();
      return true;
    }
    // S10/S11: the form's two issue keys. They are read BEFORE the text area takes the
    // keystroke, and only where they would do something; anywhere else an alt chord is
    // consumed silently like every other control sequence.
    if (keyMatches(data, [ISSUE_KEY])) {
      if (modalCanAssignIssue()) openIssuePicker();
      return true;
    }
    if (keyMatches(data, [UNASSIGN_KEY])) {
      if (modalCanClearIssue()) {
        modal.issue = null;
        pointerFrame = undefined;
        repaint();
      }
      return true;
    }
    if (keyMatches(data, ['down'])) {
      // Render clamps the offset to the wrapped text, so this never runs past it.
      modal.follow = false;
      modal.offset += 1;
      repaint();
      return true;
    }
    if (keyMatches(data, ['up'])) {
      modal.follow = false;
      modal.offset = Math.max(0, modal.offset - 1);
      repaint();
      return true;
    }
    if (keyMatches(data, ['backspace', 'delete'])) {
      // Silent, like the scrolling aliases: the footer has no room for it and no
      // typo should be unfixable in a text area.
      modal.text = [...modal.text].slice(0, -1).join('');
      modal.follow = true;
      repaint();
      return true;
    }
    if (keyMatches(data, NON_TEXT_KEYS) || /^(ctrl|alt|shift|meta|super)\+/i.test(String(data)) || /^f\d{1,2}$/i.test(String(data))) return true;
    appendModalText(data);
    return true;
  }

  // The text area's rows: one per line, wrapped to the box, at most `rows` of them.
  function modalText(text, width) {
    const rows = [];
    for (const line of sanitize(text).split('\n')) {
      if (line === '') {
        rows.push('');
        continue;
      }
      for (const part of metrics.wrapTextWithAnsi(line, Math.max(1, width))) rows.push(part);
    }
    return rows.length > 0 ? rows : [''];
  }

  function modalBoxRow(content, width) {
    const side = paint(theme, FRAME_ROLE, FRAME_SIDE);
    return `${side} ${pad(content, width)} ${side}`;
  }

  // S1: the one popup box both the create/edit form and the PR picker are drawn in.
  // Its size is the room the board's body offers, capped like a modal and never
  // wider than the box it sits in; the available room can be as short as four rows.
  function boxSize(inner, rows) {
    const width = Math.min(inner, MODAL_MAX_WIDTH);
    const height = Math.min(rows, MODAL_MAX_HEIGHT);
    return { width, height, inner: Math.max(1, width - 4), bodyRows: Math.max(1, height - MODAL_CHROME_ROWS) };
  }

  // The box's rows: its top rule, the body it is given — one `{ text, focus?, label? }`
  // per row, already windowed by the caller — its own footer and its bottom rule,
  // centered inside `inner` x `rows`. The rows it does not cover are blanked, and the
  // board's own footer is one of them: NO board key is offered while it is open.
  function placeBox(title, body, footerEntries, inner, rows) {
    const size = boxSize(inner, rows);
    const box = [cardTop({ title, tone: TONE }, theme, size.width, undefined, metrics)];
    const lines = body.slice(0, size.bodyRows);
    while (lines.length < size.bodyRows) lines.push({ text: '' });
    for (const entry of lines) {
      const cell = pad(clip(entry.text, size.inner), size.inner);
      const painted = entry.focus === true ? highlight(theme, cell, true) : entry.label === true ? label(theme, cell) : value(theme, cell);
      box.push(modalBoxRow(painted, size.inner));
    }
    box.push(modalBoxRow(legendRow(theme, footerEntries, size.inner, (text) => measure(helpers, text)), size.inner));
    box.push(cardBottom(TONE, theme, size.width, undefined, metrics));
    const top = Math.max(0, Math.floor((rows - box.length) / 2));
    const left = Math.max(0, Math.floor((inner - size.width) / 2));
    const right = Math.max(0, inner - size.width - left);
    const out = [];
    for (let at = 0; at < rows; at += 1) {
      const line = box[at - top];
      out.push(frameRow(line === undefined ? pad('', inner) : `${' '.repeat(left)}${line}${' '.repeat(right)}`));
    }
    return out;
  }

  // S1: the create/edit box. The caret is the end of the text, so while typing the
  // end of the wrapped text is what shows. S10/S11: the issue the form holds is its first row
  // — the number the picker handed over, and nothing when it has none.
  function modalRows(inner, rows) {
    const size = boxSize(inner, rows);
    const issueRow = modal.issue === null ? [] : [{ text: `${ISSUE_PREFIX}#${modal.issue}` }];
    const room = Math.max(1, size.bodyRows - issueRow.length);
    const all = modalText(modal.text, size.inner);
    const last = Math.max(0, all.length - room);
    if (modal.follow) modal.offset = last;
    modal.offset = Math.max(0, Math.min(last, modal.offset));
    modal.follow = false;
    const shown = all.slice(modal.offset, modal.offset + room);
    const boxTitle = modal.id === null ? MODAL_NEW_TITLE : `${MODAL_EDIT_TITLE} #${modal.id}`;
    return placeBox(boxTitle, [...issueRow, ...shown.map((line) => ({ text: line }))], modalFooterEntries(), inner, rows);
  }

  // S1: open the PR picker for a card. The read is the panel's, so a missing
  // snapshot is asked for ONCE (`load-prs`) and the box says `loading…` until the
  // answer arrives through `setPullRequests`.
  function openPicker(task) {
    picker = { task, index: 0, typed: '' };
    pointerFrame = undefined;
    if (pullRequests === null) {
      pullRequests = { loading: true, rows: [], error: null };
      handOff({ type: 'load-prs' });
    }
    repaint();
  }

  function pickerRowCount() {
    return pullRequests === null ? 0 : pullRequests.rows.length;
  }

  // S1: the highlighted row, or null while the list is loading, failed or empty.
  function pickerHighlight() {
    if (pullRequests === null || pullRequests.loading || pullRequests.error !== null) return null;
    const row = pullRequests.rows[picker.index];
    return row === undefined ? null : row.number;
  }

  // S1: `enter` links the number the person typed — through the ONE parser, so a
  // URL is accepted — or the highlighted row. Text that is no pull request leaves
  // the picker open and writes nothing.
  function commitPicker() {
    const pending = picker;
    const typed = pending.typed.trim();
    const number = typed === '' ? pickerHighlight() : controller.parsePrNumber(typed);
    if (number === null) return;
    picker = null;
    pointerFrame = undefined;
    handOff({ type: 'link-pr', task: pending.task, prNumber: number });
    repaint();
  }

  // S1: the picker box. Its body is the typed number field (which wins over the
  // list), then the pull requests, windowed so the highlight always shows; a failed
  // read is its own row, so the box still closes with `esc`.
  function pickerRows(inner, rows) {
    const size = boxSize(inner, rows);
    const typed = picker.typed === '' ? [] : [{ text: `${PICKER_NUMBER_PREFIX}${picker.typed}` }];
    const entries = [];
    if (pullRequests === null || pullRequests.loading) entries.push({ text: PICKER_LOADING_TEXT, label: true });
    else if (pullRequests.error !== null) entries.push({ text: pullRequests.error, label: true });
    else if (pullRequests.rows.length === 0) entries.push({ text: PICKER_EMPTY_TEXT, label: true });
    else {
      const window = scrollWindow(pullRequests.rows.map(() => 1), {
        budget: Math.max(1, size.bodyRows - typed.length), index: picker.index,
      });
      for (let at = window.start; at < window.end; at += 1) {
        entries.push({ text: pullRequestLabel(pullRequests.rows[at]), focus: at === picker.index });
      }
    }
    return placeBox(`Link a PR to #${picker.task.id}`, [...typed, ...entries], PICKER_FOOTER, inner, rows);
  }

  // S10: open the issue picker for the form. The read is the panel's, so every open asks for
  // it ONCE (`load-issues`): a list already on screen stays readable while the answer is on its
  // way, and a box with nothing yet says `loading…` until it arrives.
  function openIssuePicker() {
    if (modal === null) return;
    issuePicker = { index: 0, converting: false, notice: null };
    if (issues === null) issues = { loading: true, rows: [], error: null };
    else issues = { ...issues, loading: true };
    pointerFrame = undefined;
    handOff({ type: 'load-issues' });
    repaint();
  }

  // The highlighted issue, or undefined while there is nothing to pick.
  function issueHighlight() {
    if (issues === null) return undefined;
    return issues.rows[issuePicker.index];
  }

  // S10: `enter` relates the form to the highlighted issue and returns to it, where the number
  // shows and is saved with the task. Nothing is written yet.
  function assignIssueHighlighted() {
    const row = issueHighlight();
    if (row === undefined || modal === null) return;
    modal.issue = row.number;
    issuePicker = null;
    pointerFrame = undefined;
    repaint();
  }

  // S10: `c` turns the picked issue into a task — its title and description become the form's
  // text. The body only exists in the issue's own read, so this is the one asynchronous step and
  // the box says it is reading.
  function startIssueConversion() {
    if (modal === null || modal.id !== null) return;
    const row = issueHighlight();
    if (row === undefined) return;
    issuePicker.converting = true;
    issuePicker.notice = null;
    pointerFrame = undefined;
    handOff({ type: 'issue-draft', number: row.number });
    repaint();
  }

  // S10: the answer to that read. A failure leaves the box open with its line, so the person
  // can pick another issue or go back; the form is then exactly as it was.
  function setIssueDraft(answer) {
    if (issuePicker === null) return;
    issuePicker.converting = false;
    const issue = answer !== null && typeof answer === 'object' && answer.ok === true ? answer.issue : null;
    if (issue === null || typeof issue !== 'object' || !Number.isInteger(issue.number) || issue.number < 1) {
      issuePicker.notice = answer !== null && typeof answer === 'object'
        && typeof answer.error === 'string' && answer.error !== '' ? answer.error : ISSUE_DRAFT_FAILED;
      pointerFrame = undefined;
      repaint();
      return;
    }
    if (modal === null) {
      issuePicker = null;
      pointerFrame = undefined;
      repaint();
      return;
    }
    modal.text = issueTaskText(issue);
    modal.issue = issue.number;
    modal.offset = 0;
    modal.follow = true;
    issuePicker = null;
    pointerFrame = undefined;
    repaint();
  }

  // S10: the issue box. Its rows are the issues the panel read — number and title, so a related
  // issue is visible where the choice is made — and a read on its way, a failed read, an empty
  // list and a conversion in flight each get their own line, so the box never depends on `gh`.
  function issuePickerRows(inner, rows) {
    const size = boxSize(inner, rows);
    const note = issuePicker.converting
      ? [ISSUE_CONVERTING_TEXT]
      : (issuePicker.notice === null ? [] : [issuePicker.notice]);
    const entries = note.map((text) => ({ text, label: true }));
    const room = Math.max(1, size.bodyRows - entries.length);
    if (issues === null) {
      entries.push({ text: PICKER_LOADING_TEXT, label: true });
    } else if (issues.rows.length === 0 && issues.error !== null) {
      // A read that failed keeps its line while the next one is on its way, so a box that
      // already knows why never falls back to `loading…`.
      entries.push({ text: issues.error, label: true });
    } else if (issues.rows.length === 0 && issues.loading) {
      entries.push({ text: PICKER_LOADING_TEXT, label: true });
    } else if (issues.rows.length === 0) {
      entries.push({ text: ISSUE_EMPTY_TEXT, label: true });
    } else {
      const window = scrollWindow(issues.rows.map(() => 1), { budget: room, index: issuePicker.index });
      for (let at = window.start; at < window.end; at += 1) {
        entries.push({ text: issueLabel(issues.rows[at]), focus: at === issuePicker.index });
      }
    }
    const title = modal !== null && modal.id !== null ? `Pick an issue for #${modal.id}` : 'Pick an issue';
    // S10: a conversion needs a task to become, so it is offered in the create flow alone.
    const footer = modal !== null && modal.id === null
      ? ISSUE_PICKER_FOOTER
      : ISSUE_PICKER_FOOTER.filter((entry) => entry.key !== 'c');
    return placeBox(title, entries, footer, inner, rows);
  }

  // S10: every key the issue box consumes, so none reaches the form or the board. `esc` goes back
  // to the form and writes nothing; `enter` relates the highlighted issue; `c` makes a task of it
  // in the create flow.
  function issuePickerConsumes(data) {
    if (keyMatches(data, ['escape'])) {
      issuePicker = null;
      pointerFrame = undefined;
      repaint();
      return true;
    }
    if (keyMatches(data, ['enter', 'return'])) {
      assignIssueHighlighted();
      return true;
    }
    if (keyMatches(data, ['c'])) {
      startIssueConversion();
      return true;
    }
    if (keyMatches(data, ['down', 'ctrl+j'])) {
      if (issues !== null && issues.rows.length > 0) {
        issuePicker.index = Math.max(0, Math.min(issues.rows.length - 1, issuePicker.index + 1));
        pointerFrame = undefined;
        repaint();
      }
      return true;
    }
    if (keyMatches(data, ['up', 'ctrl+k'])) {
      if (issues !== null && issues.rows.length > 0) {
        issuePicker.index = Math.max(0, Math.min(issues.rows.length - 1, issuePicker.index - 1));
        pointerFrame = undefined;
        repaint();
      }
      return true;
    }
    return true;
  }

  // What a key contributes to the number field: a control sequence, a named key or a
  // function key is not text (AGENTS.md invariant 17); everything else is.
  function typedText(data) {
    const raw = typeof data === 'string' ? data : '';
    if (raw === '' || /[\x00-\x1f\x7f]/.test(raw)) return '';
    if (NON_TEXT_KEYS.includes(raw) || /^(ctrl|alt|shift|meta|super)\+/i.test(raw) || /^f\d{1,2}$/i.test(raw)) return '';
    return sanitize(raw);
  }

  // S1: every key the picker consumes, so none reaches the board. `↑/↓` scroll and
  // `ctrl+j`/`ctrl+k` are the same move, silently (S3); typing builds the number
  // field, which wins over the highlight.
  function pickerConsumes(data) {
    if (keyMatches(data, ['escape'])) {
      picker = null;
      pointerFrame = undefined;
      repaint();
      return true;
    }
    if (keyMatches(data, ['enter', 'return'])) {
      commitPicker();
      return true;
    }
    if (keyMatches(data, ['down', 'ctrl+j'])) {
      if (pickerRowCount() > 0) {
        picker.index = Math.max(0, Math.min(pickerRowCount() - 1, picker.index + 1));
        repaint();
      }
      return true;
    }
    if (keyMatches(data, ['up', 'ctrl+k'])) {
      if (pickerRowCount() > 0) {
        picker.index = Math.max(0, Math.min(pickerRowCount() - 1, picker.index - 1));
        repaint();
      }
      return true;
    }
    if (keyMatches(data, ['backspace', 'delete'])) {
      picker.typed = [...picker.typed].slice(0, -1).join('');
      repaint();
      return true;
    }
    const text = typedText(data);
    if (text !== '') {
      picker.typed += text;
      repaint();
    }
    return true;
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

  // S8: the cards the PR picker belongs to — an in-progress card this session's lineage
  // works, and a DONE card that has no PR yet, which any session may link (the model
  // decides; the view only offers what would work).
  function canLinkPr(task) {
    if (task === null) return false;
    if (task.status === 'done') return task.prNumber === null;
    return task.status === 'in_progress' && owns(task);
  }

  // S15/S16: open the one inline confirmation. It names the card it belongs to, so a refresh
  // that brings another one under the cursor can never make the same `y` act on that one.
  function askConfirm(kind, task, to) {
    confirm = { kind, id: task.id, ...(to === undefined ? {} : { to }) };
    pointerFrame = undefined;
    repaint();
  }

  // What the confirmed `y` does: the delete, the reopen, or the move the person asked for.
  function applyConfirmed(pending, task) {
    if (pending.kind === 'delete') { dispatch('delete', task); return; }
    if (pending.kind === 'reopen') { dispatch('reopen', task); return; }
    dispatch('move', task, { to: pending.to });
  }

  function handleInput(data) {
    if (disposed || isRelease(data)) return;
    pointerFrame = undefined;
    // S1: the popup owns every key while it is open, and none of them reaches the board.
    // S10: the issue box is the popup's own step and owns them the same way.
    if (modal !== null) {
      if (issuePicker === null) modalConsumes(data);
      else issuePickerConsumes(data);
      return;
    }
    // S1: the PR picker owns them the same way, and a click on it is ignored above.
    if (picker !== null) {
      pickerConsumes(data);
      return;
    }
    const task = focused();
    const status = COLUMNS[col].status;
    // S15/S16: the one confirmation asks for EVERY manual move, the reopen and the delete.
    // Any other key cancels it and writes nothing, and `esc` cancels the confirmation
    // instead of closing the card.
    if (confirm !== null) {
      const target = byId(confirm.id);
      const pending = confirm;
      confirm = null;
      if (keyMatches(data, ['y']) && target !== null) applyConfirmed(pending, target.task);
      repaint();
      return;
    }
    if (detail) {
      const step = moveStep(data);
      if (step !== 0) detailOffset = Math.max(0, detailOffset + step);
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
    const step = moveStep(data);
    if (step !== 0) { if (moveFocus(step)) repaint(); return; }
    if (keyMatches(data, ['left'])) { if (moveColumn(-1)) repaint(); return; }
    if (keyMatches(data, ['right'])) { if (moveColumn(1)) repaint(); return; }
    if (keyMatches(data, ['escape', 'ctrl+c'])) { close(); return; }
    // S2: `n` creates on backlog focus, and does nothing anywhere else.
    if (keyMatches(data, ['n']) && status === 'backlog') { openModal(null); return; }
    if (task === null) return;
    if (keyMatches(data, ['enter', 'return'])) { detail = true; detailOffset = 0; repaint(); return; }
    // Every key below is offered by the footer and does nothing where it is not offered
    // (S13). S15: the three manual moves are EVERY session's and each one asks first; the
    // PR key on an in-progress card is still the owner's or its lineage's, and a done card's
    // one move is `reopen` (S16).
    if (keyMatches(data, ['e']) && status === 'backlog') { openModal(task); return; }
    if (keyMatches(data, ['x']) && status === 'backlog' && canAssign) { dispatch('send', task); return; }
    if (keyMatches(data, ['>'])) {
      if (status === 'backlog' && canAssign) askConfirm('move', task, 'in_progress');
      else if (status === 'in_progress') askConfirm('move', task, 'done');
      return;
    }
    if (keyMatches(data, ['<'])) {
      if (status === 'in_progress') askConfirm('move', task, 'backlog');
      return;
    }
    // S16: a done card's one move, under the human's own name for it.
    if (keyMatches(data, ['r'])) {
      if (status === 'done') askConfirm('reopen', task);
      return;
    }
    // S1/S8: `p` opens the PR picker inside the board; the box hands the chosen number
    // over as `link-pr` when `enter` is pressed there.
    if (keyMatches(data, ['p']) && canLinkPr(task)) { openPicker(task); return; }
    if (keyMatches(data, ['o']) && task.prNumber !== null) { dispatch('open-pr', task); return; }
    if (keyMatches(data, ['d'])) askConfirm('delete', task);
  }

  // A click selects the card under the pointer; the wheel walks the focused column.
  function handleMouse(event) {
    if (disposed || event === null || typeof event !== 'object') return undefined;
    const frame = pointerFrame;
    if (!frame || event.width !== frame.width || event.height !== frame.height || detail || confirm !== null || modal !== null || picker !== null) return undefined;    if (event.type === 'wheel' && event.wheelDelta) {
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
    modal = null;
    picker = null;
    issuePicker = null;
    pointerFrame = undefined;
  }

  cols = ordered(opts.board);
  clampIndexes();
  return {
    render,
    handleInput,
    handleMouse,
    invalidate,
    dispose,
    setBoard,
    setSessionOf,
    setPullRequests,
    setIssues,
    setIssueDraft,
  };
}

module.exports = { createTasksView, createdAge, footerEntries };
