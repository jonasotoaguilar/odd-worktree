'use strict';
// tasks-board T2/T10 (S3, S4, S5, S11, S13, S14, S16): the kanban card of `/tasks`.
//
// Three columns — Backlog, In progress, Done — each with its count, one card per
// task in TWO rows: the title row `#<id> · <title>` and one muted meta row (how long
// ago the stamp its own column means was recorded (S9), the issue it is related to, its
// session as `ses: …`, and the PR that closed it). Anything missing is skipped, so no
// column pays for a cell it has nothing to say in (S17, S18). Two rows and no blank row
// between cards is the whole
// card: consecutive cards of a column sit next to each other and are told apart by
// the brighter title row against the dimmer meta row (S5). One blank row separates the
// rule that carries the frame title from the column headers (S9), and that title reads
// `Tasks · <project>` — the project half in the gray role — when the panel knows it
// (S13). files-tasks-prompts S10: that same line carries the language the brief is written in as
// its THIRD muted segment (`Tasks · odd-worktree · es`), read from the persisted language document
// on every paint and swapped with `alt+l` — one fact, stated once, never repeated in the body and
// never a row of its own. `enter` opens the whole task. The footer lists ONLY the keys the focused task
// can use (S13, D16), so a key that would do nothing is never offered. S15/L2 is the
// human's own product rule, not a bug: the three MANUAL moves — in progress to backlog, in
// progress to done, backlog to in progress — are offered to EVERY session, and each one ASKS
// first with the same inline confirmation the delete already used, never a silent write.
// tasks-panel-refine S3: every one of those confirmations — the delete, the moves, the reopen
// and the form's save (S6) — is confirmed by `enter` (and silently by `y`), and its footer
// prints the `enter` entry alone under the action's own name (`enter delete #3`,
// `enter started #3`, `enter save #3`); `y` is never printed.
// S16/L3 names a done card's one move `reopen`: `r`, confirmed the same way, back to backlog.
// What a session still decides is everything that is not a manual move: linking a PR to an
// in-progress card belongs to its owner or its `/warp` lineage, and the footer's pin and the
// `In progress` ordering read that same lineage (S4, D12). tasks-panel-refine S9: a DONE card
// offers no PR key at all — once the task is closed its pull request can no longer be assigned
// or changed, and no closed pull request is read for it — while one it already carries still
// opens with `o open pr`.
//
// S4/S14: `In progress` leads with the cards related to the session the panel opened
// from (its own, and its `/warp` ancestors'), in the board's own order, and the rest
// follow in that same order. S1: the two marks of a card never share a row and are never
// adjacent — the live-status circle ends the TITLE row, and the pin of this session's own card
// ends the META row. The circle is ONE filled glyph, warm (`warning`) while the session is
// OPEN and gray (`dim`) while it is not, resolved through the shared palette so a theme
// without `warning` still draws the gray one. A card with no session draws no circle (its
// meta row already says `⚠ no session`),
// a card this session does not own wears no pin, each mark is measured before its row's
// text is clipped, and Backlog and Done carry nothing. The view stays synchronous and
// pure: the PANEL owns the presence read and hands it in as `sessionLive(id) -> boolean`.
//
// S3: `ctrl+j`/`ctrl+k` and the shifted pair are the same move as `↓`/`↑` on the board
// list and in the detail, resolved through the one scroll normaliser the full-screen
// readers already share (`lib/preview-scroll-keys.js`), which also reads the raw
// CSI-u and modifyOtherKeys bytes. They are compatibility only: no footer ever names
// one. Every move key is checked BEFORE `enter`, because a legacy terminal sends the
// same LF byte for `ctrl+j` and `enter`, and there the move wins.
//
// S3/S4/S8: creating, editing, the PR selector and the issue selector are VIEWS of
// this panel, exactly as the detail is: the panel's BODY is replaced — every row between
// the frame's title rule and the frame's own footer row, at the panel's inner width —
// while the frame `Tasks · <project> · <language>`, its footer row and its bottom rule stay. None of
// them is a second box, an overlay or a popup, and none leaves a gap row. `n` on backlog
// focus and `e` on a backlog card open the create/edit view with TWO fields, a
// single-line Title and a multi-line Description, and `tab`/`shift+tab` move the keys
// between them — only `tab` is ever printed, because a footer names ONE key and an alternate
// is compatibility alone (S4) — and the Description of a NEW task opens holding its four
// section headings as REAL text, one blank line apart (S9), editable and saved verbatim when
// left alone (S1): the arrows walk the Description's caret — so a line is edited in the middle
// and `enter` inserts a line there — and on the Title `↓` hands the focus to the Description while
// every other arrow does nothing (S1, S5). A keystroke is written into a field only when it is
// TEXT: a terminal sequence, a named key, a modified key and a function key are not (S1). `ctrl+s`
// is the one save key from either field and it ASKS first (S6), a save whose title is empty writes
// nothing and says `a task needs a title` in the body (S2), `esc` discards. What the confirmed
// save hands over is the ONE text format `saveText` parses (title, blank line, description)
// through `controller.taskText`, as a `save` intent, so no second format exists. `p` on an owned in-progress card opens
// the PR view: its rows are the snapshot the board read (`pullRequests`, filled by
// `setPullRequests` after the `load-prs` intent), the selection scrolls, and a typed
// number or URL wins over it before `enter` hands a `link-pr` intent over. While any of
// them is up NO board key reaches the board: the view consumes every key, the footer
// lists only its own keys, and a click does nothing.
//
// S7: the RELATED ISSUE is the third view of that family and a STEP of the form: `alt+i`
// inside the create/edit view opens the issue view — the open issues, number and title, the
// highlight moved by `↑/↓` — where `enter` ASSIGNS the highlighted issue and leaves the two
// fields exactly as they were, and `c` assigns it AND copies the issue's own title and body
// into them, replacing what they held, then returns to the form so the person reviews it and
// confirms or discards. The copied title is the issue's title verbatim: the number is
// related separately and never composed into the text. Both keys are ALT CHORDS because the
// fields take letters: a bare `i` or `u` is a letter the person is typing. `alt+u` clears the
// issue the form holds, in the CREATE flow as well as in the edit view of a backlog card: a
// pick `alt+i` made wrongly is undone there too (S3). `alt+c`, the same kind of chord, empties
// BOTH fields and touches neither the issue nor the card (S2); in the issue view it means `create`
// instead — it TOGGLES the mark of a task that must create its own issue: it sets the mark, clears
// the issue it held and returns to a create heading that reads `New task (creates the issue)` (S3),
// and pressing it there again takes the mark away, so the key that made it is the key that undoes
// it. The mark travels beside the fields as `createIssue`, and the entry that names that key reads
// `create` or `unmark` for the action it would take now (files-tasks-prompts S5). The issue LIST
// and that one body
// are the PANEL's reads, on the same snapshot pattern as the PR list
// (`{ loading, rows, error }`); a failed read shows its line in the view and the board keeps
// working without `gh`. `c` stays create-only, and the issue never travels inside the text
// format.
//
// tasks-panel-refine S12: in the EDIT view's selector the issue the task already HOLDS is the
// first row, in both scopes, marked as its current one, and choosing any other row replaces it.
// `enter` on that current row — and the same `alt+u unassign` key the form prints — UNASSIGNS
// it, closing back into the edit view with the issue cleared, so the confirmed save writes
// `issue: null`. That one key is offered only while there is something to unassign, and a form
// with no issue offers neither the entry nor the behaviour, exactly as the panel never offers a
// key that would do nothing.
//
// tasks-panel-refine S8/S9: the PR view lists one of TWO lists, and both are OPEN pull requests
// only — the ones this person authored plus the ones their review is requested on first, and
// every open one once `g` — the same key the issue view uses — widens it. Its heading names the
// list on screen and its footer names the list the key would switch TO, so the view never shows
// one list under the other's name and never lists a closed or merged pull request. A DONE card
// opens no PR view at all: once the task is closed its pull request is neither assigned nor
// changed, so the list is not even read for it; a closed card that already carries one keeps
// `o open pr`.
//
// S5/S9: how long ago a stamp was recorded belongs to the KANBAN card alone, and there it
// follows its column (S9). The detail prints the exact date and time of `Created`,
// `Started`, `Done` and `Reopened` and appends no relative age and no elapsed duration to
// any of them. files-tasks-prompts S5: it also prints an `Issue` row — the issue the card relates,
// as the same `#<n>` its card and the form show, or the instruction it carries to create its own —
// so the extra instruction is visible where the card is read whole.
//
// tasks-panel-refine S13/S14: the detail leads with the card's own identity and then the
// stamps; the description is a section of its own, one blank row and a `Description` heading
// in the panel's heading role above the body, so it never reads as one more stamp.
// tasks-brief S1: that identity is ONE row — `#<id> · <title>`, the number in the dim role,
// the separator dim and the title in the title role — the same line its kanban card prints,
// instead of a lone `#<id>` row with the title under it.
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

const { CARD_TONE, cardBottom, cardInnerWidth, cardTop } = require('../cards/shell-card.ts');
// S3: the one key normaliser the preview readers share, so the aliases (and the raw
// extended-keyboard bytes) are decided in ONE place and never duplicated here.
const { ACTIONS: SCROLL_ACTIONS, resolveScrollAction } = require('../shared/preview-scroll-keys.ts');
const { description, highlight, label, legendRow, paint, title, value } = require('../shared/tui-paint.ts');
const { measure, scrollWindow } = require('../shared/view-layout.ts');
const { columns, sessionLabel, TITLE_REQUIRED } = require('./tasks-board.ts');
// The one text format a task is written in (`taskText`) and read back with
// (`parseTaskText`): the view prefills its two fields and saves through it, never a copy.
const controller = require('./tasks-controller.ts');
// files-tasks-prompts S10: the language the brief is written in, read on every paint and swapped
// by `alt+l`. The document is the panel's own; a session with no shell API reads `es` and writes
// nothing, so the board asks `canWriteTaskLanguage` before it offers the key that would write it —
// and that answer also turns `false` once a write has thrown in this session.
const { canWriteTaskLanguage, currentTaskLanguage, toggleCurrentTaskLanguage } = require('./tasks-language.ts');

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
// of their META row — the live-status circle is what ends the title row, never this pin.
// U+F08D is Font Awesome's `thumbtack`, which Nerd Fonts maps in the
// same private-use block the board's pull-request mark (`\ue726`) already uses, so it is
// one column wide and needs no patch of its own.
//
// tasks-form-corrections S5: the pin STANDS. tasks-panel-refine S1 answered a size complaint
// (`muy grande`) by substituting U+25E6 WHITE BULLET, which changed the SHAPE — and a shape was
// never asked for, only a smaller pin. Its meaning ("this session's own"), its `accent` role,
// its META row, its column and its one-column `MARK_MARGIN` footprint do not change with the
// glyph, so the thumbtack is back and nothing about where it sits does.
const PIN_GLYPH = '\uF08D';
// S2: the blank columns EVERY mark keeps between itself and the card's right edge, so neither
// the circle nor the pin stands against the focus border. It comes out of that row's own text
// room (`markRoom`), so the columns never grow and two marked rows still leave equal room.
const MARK_MARGIN = 1;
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
// S3: the create/edit view, the PR view and the issue view replace the panel's BODY —
// every row between the frame's title rule and the frame's own footer row, at the panel's
// inner width — the way the detail already does. None of them is a second box: no rule of
// its own, no centered placement, and no gap row above, below or beside it.
const VIEW_NEW_TITLE = 'New task';
const VIEW_EDIT_TITLE = 'Edit task';
// S3/S5: the tag a marked form's heading wears while the task must create its own issue — the
// instruction reads in the heading and never in a field. The create flow and the edit view of a
// marked card both say it, because the edit view is now a place the mark is shown AND taken away.
const VIEW_MARKED_SUFFIX = ' (creates the issue)';
const VIEW_NEW_MARKED_TITLE = `${VIEW_NEW_TITLE}${VIEW_MARKED_SUFFIX}`;
// S4: the two fields of the create/edit view are told apart by their label column and by
// the marker the keys act on; the caret is drawn inside the field's text, at the index the
// arrows walk (S9).
const FORM_MARK = '›';
const FORM_CARET = '▏';
// tasks-brief S2: the four BARE section headings a NEW task's Description OPENS WITH — nothing
// after them, because a heading is a title and an explanation does not belong in one (L6). The
// four come from the ci-cd skill's `feature_request.yml` verbatim — Problem Statement, Proposed
// Solution, Alternatives Considered, Additional Context — because L8's `Specs` rename was
// reverted (L13). `Checks` and `Out of scope` are gone — those are the details the person writes
// when they apply, not a shape every task shares (L7).
//
// tasks-form-corrections S1: it is REAL text — the description the new task's field holds.
// Nothing is painted in that field's place and no keystroke "replaces" it: the person edits or
// deletes it like anything else typed there, and a form saved with it untouched persists it
// verbatim, because a template the person does not want is theirs to remove.
// S9: the four sections are separated by ONE blank line, so the template reads as four sections
// instead of four consecutive rows, and it still ends on a blank line the caret opens on.
const NEW_TASK_GUIDE = Object.freeze([
  '# Problem Statement',
  '# Proposed Solution',
  '# Alternatives Considered',
  '# Additional Context',
]);
const NEW_TASK_TEMPLATE = `${NEW_TASK_GUIDE.join('\n\n')}\n`;
const FORM_LABEL_WIDTH = 14;
const FORM_INDENT = 2;
const FIELD_TITLE = 'title';
const FIELD_DESCRIPTION = 'description';
// S8/S3: the create/edit view's footer. `enter` is spelled by what it does on the FOCUSED
// field — a newline inside the description, and nothing at all on the title (S5), where it is
// therefore not listed — and the arrow key joins the row only while the description really has
// a caret to walk through (S9), so the footer never names a key that would do nothing. `ctrl+s`
// is the one save key from either field, and it ASKS first (S6).
// tasks-form-corrections S4: an entry names ONE key, the base one. `shift+tab` keeps switching
// the field (the matcher below still accepts it) but it is compatibility only and is never
// printed, in this row or in any other.
const FORM_FIELD_ENTRY = Object.freeze({ key: 'tab', text: 'tab field', short: 'tab field', priority: 95 });
const FORM_ENTER_NEWLINE = Object.freeze({ key: 'enter', text: 'enter newline', short: 'enter newline', priority: 90 });
const FORM_SAVE_ENTRY = Object.freeze({ key: 'ctrl+s', text: 'ctrl+s save', short: 'ctrl+s save', priority: 88 });
// S9: the arrows no longer scroll a window — they walk the description's caret, and the entry
// spells that, so the row teaches what the keys do now.
const FORM_CARET_ENTRY = Object.freeze({ key: '↑/↓', text: '↑/↓ caret', short: '↑/↓ caret', priority: 100 });
const FORM_CANCEL_ENTRY = Object.freeze({ key: 'esc', text: 'esc cancel', short: 'esc cancel', priority: 80 });
// S1/S3: the PR view's own footer. `ctrl+j`/`ctrl+k` scroll too but are never
// printed (S3: compatibility only, never an advertised shortcut), and `esc` goes BACK to the
// board because this is a view of the panel and not a box that could be cancelled. S8 builds
// the list-switch entry beside these per scope (`pickerFooterEntries`), because it names the
// list it would switch TO.
const PICKER_FOOTER = Object.freeze([
  Object.freeze({ key: '↑/↓', text: '↑/↓ scroll', short: '↑/↓ scroll', priority: 100 }),
  Object.freeze({ key: 'enter', text: 'enter link', short: 'enter link', priority: 90 }),
  Object.freeze({ key: 'esc', text: 'esc back', short: 'esc back', priority: 80 }),
]);
const PICKER_LOADING_TEXT = 'loading…';
const PICKER_EMPTY_TEXT = 'no pull requests';
const PICKER_NUMBER_PREFIX = 'number: ';
// S7: the issue view — the third view of that family. Its rows are the issues the panel read
// (`issues`, filled by `setIssues` after the `load-issues` intent), and the form shows the
// number it assigned as `issue: #<n>`.
const ISSUE_EMPTY_TEXT = 'no issues';
// What the view says while a copy that BECOMES a task reads the issue's own body: the list
// never carries it, so that one read is asynchronous and the view waits for it.
const ISSUE_CONVERTING_TEXT = 'reading the issue…';
const ISSUE_DRAFT_FAILED = 'the issue could not be read';
const ISSUE_PREFIX = 'issue: ';
// files-tasks-prompts S5: what the detail says instead of a number when the card must create its
// own issue — the same words the create heading wears (`New task (creates the issue)`), so one
// instruction is never described two ways.
const DETAIL_CREATES_ISSUE = 'creates the issue';
// The two keys of the form. They are ALT CHORDS because the fields take letters: a bare `i` or
// `u` is a letter the person is typing, and it stays one.
const ISSUE_KEY = 'alt+i';
const UNASSIGN_KEY = 'alt+u';
const ISSUE_FOOTER_ENTRY = Object.freeze({ key: ISSUE_KEY, text: `${ISSUE_KEY} issue`, short: `${ISSUE_KEY} issue`, priority: 85 });
const UNASSIGN_FOOTER_ENTRY = Object.freeze({ key: UNASSIGN_KEY, text: `${UNASSIGN_KEY} unassign`, short: `${UNASSIGN_KEY} unassign`, priority: 84 });
// S3/S5: the issue view's own mark chord, an ALT chord for the same reason the two above are. It
// marks the task as one that must CREATE its issue, and the SAME key takes that mark away again, so
// the mark never needs `ctrl+c` — which closes the panel. It is offered wherever the mark can be
// written: the create flow, and the edit view of a backlog card, whose form carries the card's mark
// and whose save writes it. `alt+c` on the form itself is a different chord in a different view, so
// the two never collide. The entry names the action the key would take, because a footer only
// offers keys that can act.
const ISSUE_CREATE_KEY = 'alt+c';
const ISSUE_CREATE_WORDS = Object.freeze({ mark: 'create', unmark: 'unmark' });
// tasks-form-corrections S2: the one chord that empties BOTH fields. It is an ALT chord for the
// same reason `alt+i`/`alt+u` are: a bare `c` is a letter the field being typed in owns. Its
// priority sits between the save entry and the issue entries, and it is offered only while there
// is something to clear.
const FORM_CLEAR_KEY = 'alt+c';
const FORM_CLEAR_ENTRY = Object.freeze({ key: FORM_CLEAR_KEY, text: `${FORM_CLEAR_KEY} clear`, short: `${FORM_CLEAR_KEY} clear`, priority: 87 });
// files-tasks-prompts S10: the one chord that swaps the language the brief is written in. It is an
// ALT chord for the reason every chord above is one: a bare letter belongs to the field being typed
// in. The header states the result, so the footer only has to name the key — and the entry exists
// only while the toggle can persist, so a session whose shell publishes no store is offered no key
// and has the chord refused: a language that could not be written is not advertised.
const LANGUAGE_KEY = 'alt+l';
const LANGUAGE_WORD = 'lang';
// S7: the issue view lists one of TWO lists — the open issues of this person, and every open
// issue — and the first one is what it opens on. `g` is the key the `/issues` panel already
// uses for that same switch, spelled the same way there: the entry names the list it would
// switch TO (`g all issues` while mine is shown, `g related issues` while all of them are),
// and the heading names the list on screen. It is a key of THIS view only, so it is consumed
// here and can never be typed into the form's fields.
const ISSUE_SCOPE_MINE = 'mine';
const ISSUE_SCOPE_ALL = 'all';
const ISSUE_SCOPE_LABEL = Object.freeze({
  [ISSUE_SCOPE_MINE]: 'my issues',
  [ISSUE_SCOPE_ALL]: 'all issues',
});
const ISSUE_SCOPE_RETURN_LABEL = 'related issues';
const ISSUE_TOGGLE_KEY = 'g';
const ISSUE_TOGGLE_PRIORITY = 86;
// S8: the PR view lists one of TWO lists too, and both are OPEN pull requests only: the ones
// this person authored plus the ones their review is requested on — merged and deduplicated by
// number by the seam that reads them — and, once widened, every open pull request. The switch
// is S7's own key, spelled the same way: the entry names the list it would switch TO and the
// heading names the list on screen. It is consumed by THIS view, so it can never be typed into
// the number field — and once the person HAS typed there, every key is their text, so a URL
// typed directly still wins.
const PR_SCOPE_MINE = 'mine';
const PR_SCOPE_ALL = 'all';
const PR_SCOPE_LABEL = Object.freeze({
  [PR_SCOPE_MINE]: 'my open prs',
  [PR_SCOPE_ALL]: 'all open prs',
});
const PR_TOGGLE_KEY = 'g';
const PR_TOGGLE_PRIORITY = 86;
// S12: the word that marks the one row the task already holds, after the row's own number and
// title, in the separator its card's meta row already uses.
const ISSUE_CURRENT_MARK = 'current';
// S7: the issue view's own footer. `enter` assigns the issue and leaves the fields alone;
// `c copy` (S4) takes the issue's title and body INTO the two fields ("construir la task en
// base a la issue") and only exists in the create flow, where there is no task yet to adapt;
// `g` is the list switch above.
const ISSUE_FOOTER_SCROLL = Object.freeze({ key: '↑/↓', text: '↑/↓ scroll', short: '↑/↓ scroll', priority: 100 });
const ISSUE_FOOTER_ASSIGN = Object.freeze({ key: 'enter', text: 'enter assign', short: 'enter assign', priority: 90 });
const ISSUE_FOOTER_COPY = Object.freeze({ key: 'c', text: 'c copy', short: 'c copy', priority: 85 });
const ISSUE_FOOTER_BACK = Object.freeze({ key: 'esc', text: 'esc back', short: 'esc back', priority: 80 });
// One footer entry: the key it prints, the words it prints beside it, and the order that decides
// where it sits. The issue view's list starts from the two frozen entries above and pushes others,
// so the array states that shape instead of the two literals it happens to hold first.
interface FooterEntry { key: string; text: string; short: string; priority: number }
// Every key that is NOT typed into a field while the create/edit view is up. A board key is
// listed here so it is consumed silently instead of reaching the board. S1 adds the two vertical
// arrows: they are NAMED keys, `↓` takes the focus off the title and both walk the description's
// caret, and they used to be written into the title as the words `up` and `down`.
const NON_TEXT_KEYS = Object.freeze([
  'left', 'right', 'up', 'down', 'home', 'end', 'pageup', 'pagedown', 'tab', 'insert', 'space',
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

// S1 / AGENTS.md invariant 17: a keystroke that NAMES a key (an arrow, `tab`, `esc`), that carries a
// modifier (`ctrl+…`, `alt+…`, `shift+…`, `meta+…`, `super+…`) or that is a function key is not text,
// whoever writes it — the form's two fields and the PR view's number field ask this one question.
function isKeyNotText(raw) {
  return NON_TEXT_KEYS.includes(raw) || /^(ctrl|alt|shift|meta|super)\+/i.test(raw) || /^f\d{1,2}$/i.test(raw);
}

// S1: the pull-request snapshot the picker lists, or null when the board has not
// read it yet. Only OPEN rows with a usable number are kept (S8): a malformed answer can
// never paint a row nobody could link, and a closed or merged pull request is never a row at
// all, so the selector can never offer to link one. The view is synchronous, so this is a
// plain snapshot: the panel fills it through `setPullRequests`.
function normalizePullRequests(value) {
  if (value === null || typeof value !== 'object') return null;
  const rows = Array.isArray(value.rows)
    ? value.rows.filter((row) => row !== null && typeof row === 'object'
      && Number.isInteger(row.number) && row.number > 0
      && typeof row.state === 'string' && row.state.toLowerCase() === 'open')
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

// S7: the two fields a COPIED issue becomes — its own title and its own body, verbatim.
// The number is not part of either: the task is related to the issue beside the fields, so
// composing `#<n> ` into the title would say the same thing twice and stop the task from
// reading like the issue it came from. The title is ONE line by construction, so a break in
// it is folded rather than silently splitting the field.
function issueFields(issue) {
  const title = typeof issue.title === 'string' ? issue.title.trim().replace(/\s+/g, ' ') : '';
  const description = typeof issue.body === 'string' ? issue.body.trim() : '';
  return { title, description };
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

// tasks-form-corrections S6/S7: the three MANUAL moves are named for what the person does with
// them — a backlog card is `started`, an in-progress one is `cancel` (the work is not finished, so
// the card is not `done`) or `done` — and their keys are RELATED LETTERS, `s` and `f`, instead of
// `<`/`>`: the person asked for that wording and for keys that read like the move. Each word lives
// here ONCE, so a footer entry and the confirmation it opens never name the same move two ways;
// `<` and `>` keep making those same moves, silently, as compatibility alternates no footer prints
// (S4).
const MOVE_WORDS = Object.freeze({
  backlog: 'cancel',
  in_progress: 'started',
  done: 'done',
});
// files-tasks-prompts S10: the panel's own line, `Tasks · <project> · <language>` — the language
// the brief is written in is the THIRD segment, on the same muted half as the project.
const HEADING_SEGMENT_ROLE = 'muted';
const HEADING_SEPARATOR = ' · ';

// D16/S15: the keys one focused task can use, in display order, given what it is. `task` is
// null for an empty column; `confirm` is the open confirmation (`{ id, text }`) or null, and
// it takes the whole footer while it is up; `owned` says the current session is the card's
// owner or in its `/warp` lineage, which is what the PR link and the marks still need (S4,
// D12) — the MANUAL moves are offered to every session (S15), so nothing else is gated;
// `canToggleLanguage` says the brief's language can actually be persisted, which is what the
// `alt+l` entry needs to be honest (S10) — false for a session with no store and for one whose
// write already threw. A busy agent gets no card of its own (D22), so there is
// nothing that could keep a card here.
// Pure, so the rule "never offer a key that does nothing" is testable without painting.
function footerEntries({
  task, status, detail, confirm, canAssign = true, owned = false, canToggleLanguage = true,
}) {
  const entry = (shortcut, text, priority) => ({
    key: shortcut, text: `${shortcut} ${text}`, short: `${shortcut} ${text}`, priority,
  });
  if (confirm !== null && confirm !== undefined) {
    // S3: ONE confirmation key is OFFERED, and it is `enter`; `y` still confirms silently and
    // is never printed, so the footer names the action under the key the person is offered.
    return [entry('enter', confirm.text, 100), entry('esc', 'cancel', 90)];
  }
  if (detail) {
    // S10: a detail of a card that carries an issue offers the key that opens it, exactly
    // where the card does; a card with none lists nothing that would do nothing.
    const entries = [entry('↑/↓', 'scroll', 100), entry('esc', 'back', 90)];
    if (issueCell(task) !== '') entries.splice(1, 0, entry('i', 'open issue', 95));
    return entries;
  }
  const entries = [entry('←/→', 'column', 70)];
  if (task !== null) {
    entries.push(entry('enter', 'detail', 80));
    if (status === 'backlog') {
      entries.push(entry('e', 'edit', 85));
      // A key that needs a session is offered only when this session has one.
      if (canAssign) entries.push(entry('x', 'send', 95), entry('s', MOVE_WORDS.in_progress, 60));
    } else if (status === 'in_progress') {
      // S15: the two manual moves are every session's. The PR key is not: closing the
      // card with a PR is the work of the session that owns it, or of its `/warp` fork.
      entries.push(entry('s', MOVE_WORDS.backlog, 60), entry('f', MOVE_WORDS.done, 55));
      if (owned) entries.push(entry('p', 'pr', 50));
    } else if (status === 'done') {
      // S16: one move, under the human's own name for it. S9: a closed card takes no pull
      // request — one it already carries is only ever OPENED (`o open pr` below), never
      // assigned or changed — so this column offers no `p` at all.
      entries.push(entry('r', 'reopen', 65));
    }
    if (task.prNumber !== null) entries.push(entry('o', 'open pr', 45));
    // S10: the issue the card carries, under its own key, the way its PR is opened above.
    if (issueCell(task) !== '') entries.push(entry('i', 'open issue', 44));
    entries.push(entry('d', 'delete', 40));
  }
  // S2: a task is created from backlog focus only, so `n` is offered nowhere else.
  if (status === 'backlog') entries.push(entry('n', 'new', 75));
  // files-tasks-prompts S10: the board is where the language is swapped, so the board is where the
  // key is offered — and only while the toggle can actually persist. A session whose shell publishes
  // no store reads `es`, writes nothing, and therefore advertises nothing: the entry would be a key
  // that does nothing, which is the one thing this footer never prints. Its priority sits just above
  // `esc`, so a footer too narrow for everything gives up the two meta keys last.
  if (canToggleLanguage) entries.push(entry(LANGUAGE_KEY, LANGUAGE_WORD, 35));
  entries.push(entry('esc', 'close', 30));
  return entries;
}

function formatDate(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '';
}

/**
 * S9: how long ago the stamp a card's column means was recorded, in ONE vocabulary —
 * `now`, `3m`, `5h`, `1d`, `2w`. Backlog measures `createdAt`, In progress `startedAt` and
 * Done `doneAt` (`ageStampOf`), so no two surfaces describe an elapsed span two different
 * ways and no card measures another column's stamp. Pure: `nowMs` is the caller's clock.
 *
 * A date the board does not have, or one that is not a number, paints nothing (`''`);
 * a clock reading before the stamp is `now`, never a negative age.
 *
 * @param {number} at epoch ms of the stamp to describe.
 * @param {number} nowMs epoch ms to measure against, read once per render.
 * @returns {string} the age label, or `''` when there is no date to describe.
 */
function createdAge(at, nowMs) {
  if (at === null || at === undefined) return '';
  const created = Number(at);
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
 * S9: the ONE stamp a card's age is measured from, by the column it sits in: Backlog says
 * how long ago the task was CREATED, In progress how long it has been WORKED ON, and Done
 * how long ago it was FINISHED. A card that lacks that stamp paints no age cell at all,
 * never another column's stamp.
 *
 * @param {object} task the card.
 * @returns {number|null|undefined} the epoch ms of that column's stamp.
 */
function ageStampOf(task) {
  if (task === null || typeof task !== 'object') return null;
  if (task.status === 'in_progress') return task.startedAt;
  if (task.status === 'done') return task.doneAt;
  return task.createdAt;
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
 * S11: the issue number a task already holds, read through the cell its card paints — so the
 * selector can never hide an issue the board shows as taken, and never refuses one the board
 * shows as free. `null` when the card carries none.
 */
function heldIssue(task) {
  const cell = issueCell(task);
  return cell === '' ? null : Number(cell.slice(1));
}

/**
 * files-tasks-prompts S5: what the detail's `Issue` row says — the issue the card relates, in the
 * same `#<n>` shape its meta cell and the form use, or the instruction it carries when it must
 * create its own. A card with neither says nothing, so the row is never painted empty.
 */
function issueDetail(task) {
  const cell = issueCell(task);
  if (cell !== '') return cell;
  return task !== null && typeof task === 'object' && task.createIssue === true ? DETAIL_CREATES_ISSUE : '';
}

// The seams a view is mounted with. Every one of them is optional, because the panel hands in
// only what the host offers and a view mounted with nothing still paints. `board` is a document
// read from the journal (`lib/tasks/tasks-board-store.ts`), so its tasks are the JSON values the
// model validated there, and a snapshot (`pullRequests`, `issues`) is whatever the wiring read.
interface TasksViewOptions {
  board?: any;
  project?: string;
  now?: number | (() => number);
  sessionOf?: (id: string) => any;
  theme?: object;
  rowsAvailable?: number | (() => number);
  helpers?: Record<string, any>;
  sessionIds?: string[];
  sessionId?: string;
  canAssign?: boolean;
  sessionLive?: (id: string) => boolean;
  pullRequests?: { loading?: unknown; rows?: unknown; error?: unknown };
  issues?: { loading?: unknown; rows?: unknown; error?: unknown };
  onAction?: (action: any) => void;
  onClose?: () => void;
  requestRender?: () => void;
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
 * @param {object} [options.pullRequests] the PR snapshot the picker lists (`{ loading, rows, error }`,
 *   rows being the OPEN `{ number, title, state }` rows the board read); every open asks the wiring
 *   for the list it shows (S8).
 * @param {object} [options.issues] the issue snapshot the ISSUE picker lists (`{ loading, rows, error }`,
 *   rows being `{ number, title }`); a missing one asks the wiring for it each time the view opens (S7).
 * @param {Function} [options.onAction] `{ type, task, to?, prNumber?, number?, id?, text?, issue? }` for send, edit,
 *   new, move, load-prs, load-issues, issue-draft, link-pr, open-pr, open-issue, delete, save.
 * @param {Function} [options.onClose] called when the card closes.
 * @param {Function} [options.requestRender] called when what is painted changed.
 */
function createTasksView(options: TasksViewOptions = {}) {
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
  // S3/S4: the open create/edit VIEW, or null. `title` and `description` are its two fields
  // (never one blob), `focus` names the field the keys act on, `offset` is the first
  // description row shown; `scrolls` is what the render measured, so the footer names the arrow
  // key only while there is a caret to walk. S9: `caret` is ONE index into `description` — the
  // place the arrows walk and every keystroke lands — and the window follows it. S7: `issue` is
  // the issue related to the task (`null` when it has none) and travels beside the fields, never
  // inside them.
  let form = null;
  // S1: the pull-request snapshot the picker lists (`null` until the board reads it),
  // the open picker — the task it belongs to, the highlighted row and the number the person
  // typed, which wins over the highlight — and S8: WHICH of the two lists it shows, mine every
  // time it opens, plus the scope the snapshot in hand was READ for, so a list that belongs to
  // the other one is never painted under this heading. A snapshot handed in at mount is the
  // list the selector opens on.
  let pullRequests = normalizePullRequests(opts.pullRequests);
  let picker = null;
  let prScope = PR_SCOPE_MINE;
  let pullRequestsReadFor = pullRequests === null ? '' : PR_SCOPE_MINE;
  // S7: the issue snapshot the issue view lists (`null` until the board reads it) and the
  // open issue view — the highlighted row, whether a copy is reading the picked issue, and
  // the line a failed read leaves there. It is a STEP of the create/edit view and not a
  // second surface: `esc` goes back to the form, never to the board.
  let issues = normalizeIssues(opts.issues);
  let issuePicker = null;
  // S7: WHICH of the two lists the selector shows — mine, every time it opens — and the scope
  // the snapshot in hand was READ for, so a list that belongs to the other one is never painted
  // under this heading. A snapshot handed in at mount is the list the selector opens on.
  let issueScope = ISSUE_SCOPE_MINE;
  let issuesReadFor = issues === null ? '' : ISSUE_SCOPE_MINE;
  // The ID the confirmation belongs to, never a boolean: a refresh can put another
  // task under the cursor, and the same `enter` must not act on that one. `kind` is what the
  // `enter` will do — `delete`, a `move` to `confirm.to`, or `reopen` (S15, S16).
  let confirm = null;
  // Whether a key may take the task for a session: `x`, and the move to in progress,
  // need one. The wiring says so when this session has no id yet; a view mounted
  // with neither an id nor an opinion offers nothing that needs one.
  const declaredSessions = Array.isArray(opts.sessionIds) ? opts.sessionIds : [opts.sessionId];
  const lineageIds = new Set(declaredSessions.filter((id) => typeof id === 'string' && id.length > 0));
  // S2: a task can never reach `In progress` without a session, so a panel mounted with no
  // session at all — Pi on an empty chat, before one exists — offers neither `x` nor `>` and
  // both keys do nothing. The `canAssign` seam keeps its own meaning ("this session may take
  // a task") and is only read together with that session.
  const hasSession = typeof opts.sessionId === 'string' && opts.sessionId !== '';
  const canAssign = hasSession && (typeof opts.canAssign === 'boolean' ? opts.canAssign : lineageIds.size > 0);
  // S14: the circle's two states, resolved ONCE per mount through the shared palette. A
  // live session wears the warm `warning` role; a theme that does not name it falls back
  // to the gray role the idle circle already wears, so the pair stays one warm and one
  // gray and never an unpainted glyph a reader cannot tell apart.
  const liveMark = roleIsPainted(theme, LIVE_ROLE)
    ? (text) => paint(theme, LIVE_ROLE, text)
    : (text) => label(theme, text);
  const idleMark = (text) => label(theme, text);
  const pinMark = (text) => paint(theme, PIN_ROLE, text);
  // S3/S4: the roles a VIEW of this panel paints with — the heading it is named by, the
  // label column and the notes it says, and the value a field or a row holds.
  const paintHeading = (text) => title(theme, text);
  const paintLabel = (text) => label(theme, text);
  const paintValue = (text) => value(theme, text);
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
  // files-tasks-prompts S10: the language the brief is written in is the THIRD muted segment of
  // that same line — `Tasks · odd-worktree · es` — read from the language document on every paint,
  // so `alt+l` and a dispatch that happens elsewhere can never disagree about it. One fact, stated
  // once: the body never repeats it and no row is added for it. A panel that knows no project
  // still states its language, and still invents no name beside it.
  function cardHeading() {
    const language = currentTaskLanguage();
    return {
      title: TITLE,
      tone: TONE,
      subtitleSegments: project === ''
        ? [{ text: language, role: HEADING_SEGMENT_ROLE }]
        : [
          { text: project, role: HEADING_SEGMENT_ROLE },
          { text: HEADING_SEPARATOR, role: HEADING_SEGMENT_ROLE },
          { text: language, role: HEADING_SEGMENT_ROLE },
        ],
    };
  }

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

  // S1/S4/S14: the ONE mark that ends a card's TITLE row — the live-status circle of an
  // in-progress card, warm (`warning`) while its session is OPEN and gray (`dim`) while it
  // is not. A card with no session draws no circle (`⚠ no session` already says it), and
  // Backlog and Done carry nothing.
  function titleMark(task) {
    if (task.status !== 'in_progress') return null;
    if (task.sessionId === null || task.sessionId === undefined || task.sessionId === '') return null;
    return { glyph: STATUS_GLYPH, paint: isLive(task) ? liveMark : idleMark };
  }

  // S1/S4: the ONE mark that ends a card's META row — the pin of THIS session's own
  // in-progress card, and nothing anywhere else. It has a row of its own, so the two marks
  // are never adjacent, never on the same line and never stand side by side (S1).
  function metaMark(task) {
    if (task.status !== 'in_progress' || !owns(task)) return null;
    return { glyph: PIN_GLYPH, paint: pinMark };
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

  // S1/S8: the PR read is the panel's, because this view is synchronous. The answer replaces
  // the snapshot the picker lists and the view repaints with it; a picker already open keeps a
  // highlight that is still inside the new list. An answer may name the scope it belongs to,
  // and an answer for a list the view is no longer showing changes nothing, so a slow read can
  // never paint the wrong list under the heading.
  function setPullRequests(next, scope) {
    if (typeof scope === 'string' && scope !== '' && scope !== prScope) return;
    pullRequests = normalizePullRequests(next);
    pullRequestsReadFor = prScope;
    if (picker !== null && pullRequests !== null) {
      picker.index = Math.max(0, Math.min(Math.max(0, pullRequests.rows.length - 1), picker.index));
    }
    pointerFrame = undefined;
    repaint();
  }

  // S10/S7: the issue read is the panel's too, on the same pattern. An answer may name the
  // scope it belongs to, and an answer for a list the view is no longer showing changes
  // nothing, so a slow read can never paint the wrong list under the heading. A box already
  // open keeps a highlight that is still inside the new list.
  function setIssues(next, scope) {
    if (typeof scope === 'string' && scope !== '' && scope !== issueScope) return;
    issues = normalizeIssues(next);
    issuesReadFor = issueScope;
    if (issuePicker !== null && issues !== null) {
      issuePicker.index = Math.max(0, Math.min(Math.max(0, pickerIssues().length - 1), issuePicker.index));
    }
    pointerFrame = undefined;
    repaint();
  }

  // S11: whether an issue is already the work of a card of THIS board, whatever column that
  // card sits in. The task being EDITED is left out of the check: its own issue is not hidden
  // from itself (S12 puts it first).
  function issueIsHeld(number) {
    const edited = form === null ? null : form.id;
    for (let c = 0; c < 3; c += 1) {
      for (const task of listOf(c)) {
        if (edited !== null && task.id === edited) continue;
        if (heldIssue(task) === number) return true;
      }
    }
    return false;
  }

  // S11: the rows the selector shows — the answer, minus every issue another task already
  // holds, in either scope.
  function visibleIssues() {
    if (issues === null) return [];
    return issues.rows.filter((row) => !issueIsHeld(row.number));
  }

  // S12: the issue number the open form holds, or null when it holds none.
  function currentIssue() {
    return form === null || form.issue === null ? null : form.issue;
  }

  // S12: the rows the selector lists, in either scope — the issue the form ALREADY holds first,
  // marked as the current one (with its own title when the answer carries it, its number alone
  // when it does not, so a read that never listed it can neither hide nor duplicate it), then
  // every other row in the answer's own order.
  function pickerIssues() {
    const rows = visibleIssues();
    const current = currentIssue();
    if (current === null) return rows;
    const at = rows.findIndex((row) => row.number === current);
    if (at < 0) return [{ number: current, title: '' }, ...rows];
    return [rows[at], ...rows.filter((row) => row.number !== current)];
  }

  // S12: is this the row of the issue the form already holds? `enter` on it unassigns instead
  // of assigning, and it is the one row that wears the mark.
  function isCurrentIssue(row) {
    const current = currentIssue();
    return current !== null && row.number === current;
  }

  // S12: one issue row — its number and title, and the mark of the one the form already holds.
  function issueRowLabel(row) {
    const text = issueLabel(row);
    return isCurrentIssue(row) ? `${text}${META_SEPARATOR}${ISSUE_CURRENT_MARK}` : text;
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

  // S3/invariant 17: one row of a VIEW, built from plain segments and padded to the body's
  // width BEFORE anything is painted, so a role never changes what fits.
  function segmentsRow(inner, segments) {
    const plain = segments.map((part) => part.text).join('');
    const rest = ' '.repeat(Math.max(0, inner - measure(helpers, plain)));
    return segments.map((part) => part.paint(part.text)).join('') + rest;
  }

  // The line a view says instead of rows — a read on its way, a failed read, an empty list.
  function noteCell(inner, text) {
    return segmentsRow(inner, [{ text: clip(text, inner), paint: paintLabel }]);
  }

  // S3: the panel's OWN footer row, whatever the view up there lists. Every view replaces
  // the board's keys with its own and never adds a second row for them.
  function legendFrame(entries, inner) {
    return frameRow(pad(legendRow(theme, entries, inner, (text) => measure(helpers, text)), inner));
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
    // S9: the age of the stamp THIS column means, and no cell at all when it has none.
    const age = createdAge(ageStampOf(task), paintedAt);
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

  // S1: the room one row's mark leaves for its text, measured BEFORE the text is clipped so
  // a mark can never push it out of the column. The mark's own glyph AND its S2 margin come
  // out of that room, so the row still ends at the column's edge. A column too narrow to hold
  // both keeps the text and drops the mark, because the text is what the row says.
  function markRoom(mark, width) {
    const glyphWidth = mark === null ? 0 : measure(helpers, mark.glyph) + MARK_MARGIN;
    const room = width - glyphWidth;
    return room >= 1 ? { room, mark } : { room: width, mark: null };
  }

  // S1/S2: one card row — the text clipped to what the mark and its margin leave, then the
  // mark painted one blank column inside the row's right edge.
  function markedCell(mark, width, text) {
    const fit = markRoom(mark, width);
    return {
      text: pad(clip(text, fit.room), fit.room),
      glyph: fit.mark === null ? '' : `${fit.mark.paint(fit.mark.glyph)}${' '.repeat(MARK_MARGIN)}`,
    };
  }

  // S1/S5/S9/S17: the two rows of one card — `#<id> · <title>` ending with the circle, then
  // the meta row ending with the pin — each exactly the column's width, and the focused card
  // highlighted on BOTH of them, marks included: the band is painted over each whole row so
  // the focus never stops before the circle or the pin.
  function cardCells(task, width, isFocus) {
    const pin = metaMark(task);
    const titleCell = markedCell(titleMark(task), width, `#${task.id} · ${task.title}`);
    const metaCell = markedCell(pin, width, metaText(task, markRoom(pin, width).room));
    const first = `${titleCell.text}${titleCell.glyph}`;
    const second = `${metaCell.text}${metaCell.glyph}`;
    if (isFocus) return [highlight(theme, first, true), highlight(theme, second, true)];
    return [`${value(theme, titleCell.text)}${titleCell.glyph}`, `${label(theme, metaCell.text)}${metaCell.glyph}`];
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
    // S13/S1: the card's own identity is ONE row — `#<id> · <title>`, exactly what its
    // kanban card leads with — so the number never floats alone on a row of its own. The
    // number and the separator are painted in the dim role and the title in the title role;
    // the row is WRAPPED as plain text first and painted per part, so a long title keeps the
    // invariant that nothing is painted before it is measured.
    const prefix = `#${task.id} · `;
    const identity = [];
    for (const part of sanitize(`${prefix}${task.title}`).split('\n')) {
      for (const line of metrics.wrapTextWithAnsi(part, Math.max(1, inner))) identity.push(line);
    }
    if (identity.length === 0) identity.push(prefix.trimEnd());
    identity.forEach((line, at) => {
      const lead = at === 0 && line.startsWith(prefix) ? prefix : '';
      if (lead === '') rows.push({ text: line, role: 'title' });
      else rows.push({ parts: [{ text: lead, role: 'label' }, { text: line.slice(lead.length), role: 'title' }] });
    });
    rows.push({ text: '', role: 'value' });
    const field = (name, text) => {
      if (text !== '') rows.push({ text: `${pad(name, DETAIL_PAD)}${clip(text, Math.max(1, inner - DETAIL_PAD))}`, role: 'value' });
    };
    field('Status', COLUMNS.find((entry) => entry.status === task.status).name);
    field('Session', sessionDetail(task));
    field('PR', task.prNumber === null ? '' : `#${task.prNumber}`);
    // S5: the issue the card relates, or the instruction it carries to create its own — the one
    // place the extra instruction is visible without opening the edit view.
    field('Issue', issueDetail(task));
    // S5/S9: the detail prints the EXACT date and time of every stamp and nothing else — no
    // relative age and no elapsed duration. How long ago a stamp was recorded belongs to the
    // kanban card's own age cell, never here.
    field('Created', formatDate(task.createdAt));
    field('Started', formatDate(task.startedAt));
    field('Done', formatDate(task.doneAt));
    // S16: its own row, only when the card carries the field — a card that was never
    // reopened says nothing rather than inventing a reopen date.
    field('Reopened', formatDate(task.reopenedAt));
    rows.push({ text: '', role: 'value' });
    // S14: the description is a section of its own — one blank row, its `Description` heading
    // in the panel's heading role, then the body in the value role. An empty description keeps
    // the heading over the placeholder row it always printed, so the empty section is still
    // told apart from the stamps above it instead of reading as one of them.
    rows.push({ text: 'Description', role: 'heading' });
    if (typeof task.description === 'string' && task.description.length > 0) wrap(task.description, 'value');
    else rows.push({ text: '(no description)', role: 'label' });
    return rows;
  }

  // S1: one role, one painter, so the detail's mixed rows and its plain ones agree about what
  // a role means.
  function paintDetailText(role, text) {
    if (role === 'title' || role === 'heading') return title(theme, text);
    return role === 'label' ? label(theme, text) : value(theme, text);
  }

  // A detail row is either one plain `{ text, role }` or one `{ parts }` row that carries two
  // roles — the card's number and its title — clipped part by part on PLAIN text and painted
  // afterwards (AGENTS.md invariant 17).
  function paintDetail(row, inner) {
    if (Array.isArray(row.parts)) {
      let room = inner;
      let painted = '';
      for (const part of row.parts) {
        if (room < 1) break;
        const text = clip(part.text, room);
        room -= measure(helpers, text);
        painted += paintDetailText(part.role, text);
      }
      return pad(painted, inner);
    }
    return paintDetailText(row.role, pad(clip(row.text, inner), inner));
  }

  // S15/S16/S3: what the open confirmation's `enter` will do, in the footer's own words — the
  // move it names (tasks-form-corrections S6/S7: the same word the footer entry used, from the
  // one map), or `delete` / `reopen`, always with the card it belongs to.
  function confirmText(pending) {
    if (pending.kind === 'delete') return `delete #${pending.id}`;
    if (pending.kind === 'reopen') return `reopen #${pending.id}`;
    const word = MOVE_WORDS[pending.to];
    return `${word === undefined ? String(pending.to) : word} #${pending.id}`;
  }

  function footerRow(inner, task) {
    const entries = footerEntries({
      task,
      status: COLUMNS[col].status,
      detail,
      confirm: confirm === null ? null : { id: confirm.id, text: confirmText(confirm) },
      canAssign,
      canToggleLanguage: canWriteTaskLanguage(),
      owned: owns(task),
    });
    return legendFrame(entries, inner);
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
    const lines = [cardTop(cardHeading(), theme, w, undefined, metrics)];
    // S3: every view of this panel takes the body — the rows between this frame's title rule
    // and its own footer row — and lists only its own keys in that footer. No view adds a
    // second frame, so the panel is one frame whatever it shows.
    if (form !== null && issuePicker === null) {
      lines.push(...formCells(inner, bodyRows + 2).map((cell) => frameRow(cell)));
      lines.push(legendFrame(formFooterEntries(), inner));
    } else if (issuePicker !== null) {
      // S7: the issue view is a step of the form, and `esc` goes back to it.
      lines.push(...issuePickerCells(inner, bodyRows + 2).map((cell) => frameRow(cell)));
      lines.push(legendFrame(issuePickerFooterEntries(), inner));
    } else if (picker !== null) {
      lines.push(...pickerCells(inner, bodyRows + 2).map((cell) => frameRow(cell)));
      lines.push(legendFrame(pickerFooterEntries(), inner));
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

  function dispatch(type, task, extra?) {
    handOff({ type, task, ...(extra || {}) });
  }

  // S3/S4: open the create/edit view. An existing card prefills its two fields by reading the
  // ONE text format back (`taskText` through `parseTaskText`), so what is saved is exactly
  // what `saveText` parses. A new task starts empty on its title, with the keys on that field,
  // and its Description holds the four section headings as REAL text
  // (tasks-form-corrections S1), one blank line apart (S9): they are the description until the
  // person edits or deletes them, and the description ends on a blank line, so the caret sits on
  // a line of its own and the first keystroke starts under `# Additional Context` instead of
  // running on into it.
  // S7: the related issue and the column the card was in are part of the view, so the issue
  // keys are offered exactly where they would work. S9: the description's caret opens at the end
  // of the text, which is where the view always started it. S2: `notice` is the one line a refused
  // save leaves, and S3/S5: `createIssue` is the mark the issue view's `alt+c` toggles — carried by
  // the form of an EXISTING card too, so the mark a card holds is visible in what its form hands
  // back and can be taken away from there.
  function openForm(task) {
    const fields = task === null
      ? { title: '', description: NEW_TASK_TEMPLATE }
      : controller.parseTaskText(controller.taskText(task));
    const description = sanitize(fields.description);
    form = {
      id: task === null ? null : task.id,
      title: fields.title,
      description,
      caret: [...description].length,
      focus: FIELD_TITLE,
      offset: 0,
      scrolls: false,
      // S6: whether the save confirmation is up. It belongs to THIS form and dies with it, so
      // `esc` on the confirmation keeps the typed fields and `esc` on the form discards them.
      asking: false,
      issue: task === null || !Number.isInteger(task.issue) || task.issue < 1 ? null : task.issue,
      notice: null,
      createIssue: task !== null && task.createIssue === true,
      status: task === null ? null : task.status,
    };
    pointerFrame = undefined;
    repaint();
  }

  // S3/S4: the ONE text format a save hands over — the title, a blank line and the
  // description — written by the same function that reads it back, so
  // `lib/tasks-controller.js` keeps being the only owner of that shape. A blank title writes
  // NOTHING: the description is never promoted into the title by a round trip, and S2 refuses that
  // save before it ever reaches this format.
  function formText(record) {
    if (record.title.trim() === '') return '';
    return controller.taskText({ title: record.title, description: record.description });
  }

  // S2: the line a refused save leaves lives only while the title is empty, so the keystroke that
  // puts text in the title takes it away by itself and no key has to clear it.
  function syncTitleNotice() {
    if (form.notice !== null && form.title.trim() !== '') form.notice = null;
  }

  // S6/S2/S7: the CONFIRMED save hands the action over — the same `save` intent the form always
  // handed over — and the wiring writes the task and repaints the board from the saved
  // document. The related issue rides beside the fields (S7): `null` clears it, a number
  // relates it; S3's mark rides beside them too, always as a `true`/`false`. A save whose title is
  // empty writes NOTHING: the view stays with everything typed in it, the focus goes back to the
  // Title and the board's own sentence stands in the body until a title is typed.
  function commitForm() {
    const pending = form;
    if (pending.title.trim() === '') {
      pending.focus = FIELD_TITLE;
      pending.notice = TITLE_REQUIRED;
      pointerFrame = undefined;
      repaint();
      return;
    }
    form = null;
    issuePicker = null;
    pointerFrame = undefined;
    handOff({
      type: 'save',
      id: pending.id,
      text: formText(pending),
      issue: pending.issue,
      createIssue: pending.createIssue === true,
    });
    repaint();
  }

  // S7: a new task may relate an issue (and replace a pick it made wrongly); an existing
  // backlog card opens the same selector whether or not it already holds one (S12): the issue
  // it holds leads that list, and choosing another replaces it. A card in progress or done is
  // never edited, so neither reaches here.
  function formCanAssignIssue() {
    if (form === null) return false;
    if (form.id === null) return true;
    return form.status === 'backlog';
  }

  // S7: only a form that HAS an issue offers to clear it, and clearing writes `null` with the
  // rest of the form. tasks-form-corrections S3: the CREATE flow can pick one wrongly with
  // `alt+i` too, so it offers the same unassign — that pick is how it is undone. S3: the mark of a
  // task that creates its own issue is unassigned by that same key, so it is something to clear
  // as well.
  function formCanClearIssue() {
    if (form === null) return false;
    if (form.id !== null && form.status !== 'backlog') return false;
    return form.issue !== null || form.createIssue === true;
  }

  // S8/S3/S6: the create/edit view's footer — the field switch, the newline `enter` really
  // inserts, the save from either field, the clear chord, the issue keys it can use, and `esc`.
  // The scroll key is listed only while the description really scrolls. While the save confirmation is up it owns
  // the whole row, exactly as the board's confirmation does, and it names `enter`.
  function formFooterEntries() {
    if (form.asking) {
      // S6: the action's own name — `create`, or the task an edit rewrites.
      const action = form.id === null ? 'create' : `save #${form.id}`;
      return [
        { key: 'enter', text: `enter ${action}`, short: `enter ${action}`, priority: 100 },
        FORM_CANCEL_ENTRY,
      ];
    }
    const entries = [];
    // S9: the arrow key walks the description's caret, so it is named only where there IS a caret
    // that can move — the description focused, and more text than the view can show at once.
    if (form.focus === FIELD_DESCRIPTION && form.scrolls) entries.push(FORM_CARET_ENTRY);
    entries.push(FORM_FIELD_ENTRY);
    // S5: `enter` does NOTHING on the title, so it is not offered there.
    if (form.focus === FIELD_DESCRIPTION) entries.push(FORM_ENTER_NEWLINE);
    entries.push(FORM_SAVE_ENTRY);
    // tasks-form-corrections S2: the footer never names a key that would do nothing, so the
    // clear chord is listed only while one of the two fields holds something.
    if (form.title !== '' || form.description !== '') entries.push(FORM_CLEAR_ENTRY);
    if (formCanAssignIssue()) entries.push(ISSUE_FOOTER_ENTRY);
    if (formCanClearIssue()) entries.push(UNASSIGN_FOOTER_ENTRY);
    entries.push(FORM_CANCEL_ENTRY);
    return entries;
  }

  // S9: the description as an EDITOR holds it — one text, one caret index, and no second copy.
  // `descriptionLines` splits it into its logical lines with the codepoint index each one starts at,
  // so the caret can be resolved into the line (and the column) it belongs to and put back.
  function descriptionLines(chars) {
    const spans = [];
    let start = 0;
    for (let index = 0; index <= chars.length; index += 1) {
      if (index === chars.length || chars[index] === '\n') {
        spans.push({ start, end: index });
        start = index + 1;
      }
    }
    return spans;
  }

  // The caret as `{ line, column }` — its logical line and its column inside that line. The index
  // is clamped to the text, so no key can walk it past an end.
  function caretPosition(chars) {
    const caret = Math.max(0, Math.min(chars.length, form.caret));
    let line = 0;
    let start = 0;
    for (let index = 0; index < caret; index += 1) if (chars[index] === '\n') { line += 1; start = index + 1; }
    return { line, column: caret - start };
  }

  function setCaret(index) {
    form.caret = Math.max(0, Math.min([...form.description].length, index));
  }

  // S9: the one place typed text is written into the description — at the caret, so the middle of
  // a line (and the middle of the whole text) is editable.
  function insertAtCaret(text) {
    const chars = [...form.description];
    const caret = Math.max(0, Math.min(chars.length, form.caret));
    form.description = `${chars.slice(0, caret).join('')}${text}${chars.slice(caret).join('')}`;
    form.caret = caret + [...text].length;
  }

  // S9: `backspace` deletes the character BEFORE the caret, never the last one of the field.
  function deleteBeforeCaret() {
    const chars = [...form.description];
    const caret = Math.max(0, Math.min(chars.length, form.caret));
    if (caret === 0) return;
    form.description = `${chars.slice(0, caret - 1).join('')}${chars.slice(caret).join('')}`;
    form.caret = caret - 1;
  }

  // S9: `↑`/`↓` walk the caret line by line, keeping the column where that line is long enough and
  // taking its end where it is shorter. `false` means the caret is already on the first or last
  // line, so nothing is repainted and nothing moved.
  function moveCaretLine(delta) {
    const chars = [...form.description];
    const spans = descriptionLines(chars);
    const { line, column } = caretPosition(chars);
    const span = spans[line + delta];
    if (span === undefined) return false;
    setCaret(span.start + Math.min(column, span.end - span.start));
    return true;
  }

  // S9: `←`/`→` walk the caret INSIDE its line, stopping at that line's two ends.
  function moveCaretColumn(delta) {
    const chars = [...form.description];
    const spans = descriptionLines(chars);
    const { line, column } = caretPosition(chars);
    const span = spans[line];
    const next = Math.max(0, Math.min(span.end - span.start, column + delta));
    if (next === column) return false;
    setCaret(span.start + next);
    return true;
  }

  // S1: the ONE rule of the form's writer, and it is the WRITER's rule, not one key's. A keystroke
  // is TEXT only when it carries no control character other than a line break or a tab — so the
  // `ESC` of a terminal sequence and the `\x03` of `ctrl+c` are not text — and it is not a named
  // key, a `ctrl+…`-style chord or a function key.
  function fieldText(data) {
    const raw = typeof data === 'string' ? data : '';
    if (raw === '' || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(raw)) return '';
    return isKeyNotText(raw) ? '' : raw;
  }

  // S4/S9: text lands where the CARET is. A pasted block may carry newlines: the description keeps
  // them, and the title is ONE line, so a break in it is folded to a space instead of splitting the
  // field. The title has no caret of its own, so its text is still appended. Both fields go through
  // the ONE rule above (S1), so nothing a terminal sent is ever written (AGENTS.md invariant 17).
  function appendFormText(data) {
    const text = fieldText(data);
    if (text === '') return;
    if (form.focus === FIELD_TITLE) {
      form.title += text.replace(/[\r\n]+/g, ' ');
      syncTitleNotice();
    } else insertAtCaret(text);
    pointerFrame = undefined;
    repaint();
  }

  // S8/S3/S6: every key the view consumes answers true, so nothing reaches the board. `tab` and
  // `shift+tab` switch the focused field; `enter` inserts a new line inside the description and
  // does NOTHING on the title (S5); `ctrl+s` ASKS first and saves only once the confirmation is
  // confirmed (S6); `esc` discards. S7: the two issue keys are ALT CHORDS, because a bare letter
  // belongs to the field being typed in, and tasks-form-corrections S2: `alt+c` is the same kind
  // of chord and empties both fields with it.
  function formConsumes(data) {
    // S6/S3: the save confirmation owns every key while it is up, exactly like the board's.
    // `enter` and `y` confirm it, and anything else — `esc` included — cancels it, writes
    // nothing and leaves the typed title and description in the view.
    if (form.asking) {
      const confirmed = keyMatches(data, ['enter', 'return', 'y']);
      form.asking = false;
      pointerFrame = undefined;
      if (confirmed) commitForm();
      else repaint();
      return true;
    }
    if (keyMatches(data, ['escape'])) {
      form = null;
      pointerFrame = undefined;
      repaint();
      return true;
    }
    if (keyMatches(data, ['ctrl+s'])) {
      // S6: saving asks first, the same inline confirmation the delete and the moves use.
      form.asking = true;
      pointerFrame = undefined;
      repaint();
      return true;
    }
    if (keyMatches(data, ['tab', 'shift+tab'])) {
      form.focus = form.focus === FIELD_TITLE ? FIELD_DESCRIPTION : FIELD_TITLE;
      pointerFrame = undefined;
      repaint();
      return true;
    }
    if (keyMatches(data, ['enter', 'return'])) {
      // S5: `enter` on the title saves nothing, adds nothing and dismisses nothing. S9: in the
      // description it breaks the line WHERE THE CARET is, so a line is split in the middle.
      if (form.focus === FIELD_DESCRIPTION) {
        insertAtCaret('\n');
        pointerFrame = undefined;
        repaint();
      }
      return true;
    }
    if (keyMatches(data, [ISSUE_KEY])) {
      if (formCanAssignIssue()) openIssuePicker();
      return true;
    }
    if (keyMatches(data, [UNASSIGN_KEY])) {
      // S3: the same key unassigns the mark of a task that creates its issue, so one key clears
      // whatever the form holds.
      unassignIssue();
      return true;
    }
    if (keyMatches(data, [FORM_CLEAR_KEY])) {
      // tasks-form-corrections S2: one chord empties BOTH fields. It touches neither the issue
      // the form holds nor the card, so a pick made with `alt+i` survives it.
      form.title = '';
      form.description = '';
      form.caret = 0;
      form.offset = 0;
      pointerFrame = undefined;
      repaint();
      return true;
    }
    // S1: `↓` on the title hands the focus to the DESCRIPTION; every other arrow keeps doing
    // nothing there, and the writer below refuses them all, so none is ever written as text.
    if (form.focus === FIELD_TITLE && keyMatches(data, ['down'])) {
      form.focus = FIELD_DESCRIPTION;
      pointerFrame = undefined;
      repaint();
      return true;
    }
    // S9: the arrows walk the DESCRIPTION's caret — `↑`/`↓` line by line, `←`/`→` inside the line —
    // so a keystroke lands in the middle of the text. The title has no caret of its own, so there
    // they do nothing, exactly as they did before, and the footer names no key for it.
    if (form.focus === FIELD_DESCRIPTION) {
      if (keyMatches(data, ['down'])) {
        if (moveCaretLine(1)) { pointerFrame = undefined; repaint(); }
        return true;
      }
      if (keyMatches(data, ['up'])) {
        if (moveCaretLine(-1)) { pointerFrame = undefined; repaint(); }
        return true;
      }
      if (keyMatches(data, ['left'])) {
        if (moveCaretColumn(-1)) { pointerFrame = undefined; repaint(); }
        return true;
      }
      if (keyMatches(data, ['right'])) {
        if (moveCaretColumn(1)) { pointerFrame = undefined; repaint(); }
        return true;
      }
    }
    if (keyMatches(data, ['backspace', 'delete'])) {
      // Silent, like the scrolling aliases: the footer has no room for it and no typo should
      // be unfixable in a field. S9: it deletes the character BEFORE the caret.
      if (form.focus === FIELD_TITLE) form.title = [...form.title].slice(0, -1).join('');
      else deleteBeforeCaret();
      pointerFrame = undefined;
      repaint();
      return true;
    }
    if (keyMatches(data, NON_TEXT_KEYS) || /^(ctrl|alt|shift|meta|super)\+/i.test(String(data)) || /^f\d{1,2}$/i.test(String(data))) return true;
    appendFormText(data);
    return true;
  }

  // S9: the description the way the body paints it, one entry per wrapped row, with the caret
  // drawn AT ITS INDEX — inside the line it points at, not at the end of the text — so where the
  // person is typing is visible. The glyph goes in before the wrap, so the wrapping and the painted
  // row never disagree about where the line breaks.
  function descriptionRows(width) {
    const chars = [...form.description];
    const focused = form.focus === FIELD_DESCRIPTION;
    const { line: caretLine, column: caretColumn } = caretPosition(chars);
    const rows = [];
    descriptionLines(chars).forEach((span, at) => {
      const line = chars.slice(span.start, span.end);
      if (focused && at === caretLine) line.splice(caretColumn, 0, FORM_CARET);
      const text = line.join('');
      if (text === '') {
        rows.push('');
        return;
      }
      for (const part of metrics.wrapTextWithAnsi(text, Math.max(1, width))) rows.push(part);
    });
    return rows.length > 0 ? rows : [''];
  }

  // S3/S4: the create/edit view's rows — every row between the frame's title rule and the
  // frame's own footer row. The heading names the view, the label column names each field, the
  // marker sits on the field the keys act on, and the caret is drawn at the description's own
  // caret index (S9). The description is wrapped and windowed inside the body, its window
  // following the CARET: an arrow that walks the caret takes the window with it, so nothing is
  // ever typed off screen. S7: the issue the form holds is its last row. S2: the line a refused
  // save left stands under the Title and takes a row of its own, and S3: a marked task says in the
  // CREATE heading that it creates its issue.
  function formCells(inner, rows) {
    const titleFocused = form.focus === FIELD_TITLE;
    const descriptionFocused = form.focus === FIELD_DESCRIPTION;
    const fieldLabel = (name, focused) => ({
      text: pad(`${focused ? FORM_MARK : ' '} ${name}`, FORM_LABEL_WIDTH),
      paint: focused ? paintHeading : paintLabel,
    });
    const heading = form.id === null
      ? (form.createIssue === true ? VIEW_NEW_MARKED_TITLE : VIEW_NEW_TITLE)
      : `${VIEW_EDIT_TITLE} #${form.id}${form.createIssue === true ? VIEW_MARKED_SUFFIX : ''}`;
    const cells = [segmentsRow(inner, [{ text: clip(heading, inner), paint: paintHeading }])];
    const issueRows = form.issue === null ? 0 : 2;
    const noticeRows = form.notice === null ? 0 : 1;
    const room = Math.max(1, rows - 4 - issueRows - noticeRows);
    // tasks-form-corrections S1: the description is the field's text, prefilled or typed, so it
    // is wrapped, windowed and scrolled the one way — there is no placeholder path at all.
    const fieldWidth = Math.max(1, inner - FORM_INDENT);
    const all = descriptionRows(fieldWidth);
    const last = Math.max(0, all.length - room);
    // S9: the window keeps the caret's own row in view, and leaves the offset where it was when the
    // caret is not on screen at all (the title has the focus), so nothing jumps under the person.
    const caretAt = descriptionFocused ? all.findIndex((row) => row.includes(FORM_CARET)) : -1;
    if (caretAt >= 0) {
      if (caretAt < form.offset) form.offset = caretAt;
      else if (caretAt > form.offset + room - 1) form.offset = caretAt - room + 1;
    }
    form.offset = Math.max(0, Math.min(last, form.offset));
    // S8: measured here, before the footer is painted, so the arrow key shows up only while the
    // description really has a caret to walk through.
    form.scrolls = all.length > room;
    cells.push(segmentsRow(inner, [
      fieldLabel('Title', titleFocused),
      { text: clip(`${form.title}${titleFocused ? FORM_CARET : ''}`, Math.max(1, inner - FORM_LABEL_WIDTH)), paint: paintValue },
    ]));
    if (form.notice !== null) cells.push(noteCell(inner, form.notice));
    cells.push(segmentsRow(inner, []));
    cells.push(segmentsRow(inner, [fieldLabel('Description', descriptionFocused)]));
    for (const line of all.slice(form.offset, form.offset + room)) {
      cells.push(segmentsRow(inner, [{ text: `${' '.repeat(FORM_INDENT)}${line}`, paint: paintValue }]));
    }
    if (form.issue !== null) {
      cells.push(segmentsRow(inner, []));
      cells.push(segmentsRow(inner, [{
        text: clip(`${' '.repeat(FORM_INDENT)}${ISSUE_PREFIX}#${form.issue}`, inner),
        paint: paintLabel,
      }]));
    }
    while (cells.length < rows) cells.push(segmentsRow(inner, []));
    return cells.slice(0, rows);
  }

  // S1/S8: open the PR view for a card. The read is the panel's, so every open asks for MY
  // open pull requests ONCE (`load-prs` with its scope): a list of that same list already on
  // screen stays readable while the answer is on its way, and the list of the other scope is
  // never painted under this heading. S9: a closed card opens nothing at all — `canLinkPr` is
  // what the key checks — so this view is only ever in-progress work.
  function openPicker(task) {
    picker = { task, index: 0, typed: '' };
    prScope = PR_SCOPE_MINE;
    pullRequests = pullRequestsReadFor === prScope && pullRequests !== null
      ? { ...pullRequests, loading: true }
      : { loading: true, rows: [], error: null };
    pointerFrame = undefined;
    handOff({ type: 'load-prs', scope: prScope });
    repaint();
  }

  // S8: `g` asks for the other list — every open pull request, or this person's own again. The
  // list switched to has not been read yet, so the rows in hand (which belong to the other
  // list) are dropped and the view says it is reading, rather than showing one list under the
  // other's heading. The number the person typed belongs to them, so it stays.
  function togglePrScope() {
    prScope = prScope === PR_SCOPE_ALL ? PR_SCOPE_MINE : PR_SCOPE_ALL;
    picker.index = 0;
    pullRequests = { loading: true, rows: [], error: null };
    pointerFrame = undefined;
    handOff({ type: 'load-prs', scope: prScope });
    repaint();
  }

  function pickerRowCount() {
    return pullRequests === null ? 0 : pullRequests.rows.length;
  }

  // S1: the highlighted row, or null while there is nothing to highlight. It is exactly the
  // row on screen, so `enter` links what the person sees even while the next read is on its
  // way; a failed read that left no rows highlights nothing.
  function pickerHighlight() {
    const row = pullRequests === null ? undefined : pullRequests.rows[picker.index];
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

  // S1/S8: the PR view's heading names what the pick is for and which of the two lists it is
  // showing, exactly as the issue view does.
  function pickerHeading() {
    return `Link a PR to #${picker.task.id} · ${PR_SCOPE_LABEL[prScope]}`;
  }

  // S8: the PR view's footer — the scroll, the link, the list switch and the way back. The
  // switch names the list it would move TO, so the key teaches itself in both directions.
  function pickerFooterEntries() {
    const label = PR_SCOPE_LABEL[prScope === PR_SCOPE_ALL ? PR_SCOPE_MINE : PR_SCOPE_ALL];
    return [
      PICKER_FOOTER[0],
      PICKER_FOOTER[1],
      {
        key: PR_TOGGLE_KEY,
        text: `${PR_TOGGLE_KEY} ${label}`,
        short: `${PR_TOGGLE_KEY} ${label}`,
        priority: PR_TOGGLE_PRIORITY,
      },
      PICKER_FOOTER[2],
    ];
  }

  // S3/S8: the PR view's rows, in the same body: the heading, the number the person typed
  // (which wins over the list), then the open pull requests, windowed so the highlight always
  // shows. The rows stay readable while the next read is on its way, and a read with nothing
  // to show yet, a failed read and an empty list each get their own line, so the view still
  // leaves with `esc`.
  function pickerCells(inner, rows) {
    const cells = [segmentsRow(inner, [{ text: clip(pickerHeading(), inner), paint: paintHeading }])];
    if (picker.typed !== '') {
      cells.push(segmentsRow(inner, [{ text: `${PICKER_NUMBER_PREFIX}${picker.typed}`, paint: paintValue }]));
    }
    const room = Math.max(1, rows - cells.length);
    if (pullRequests === null) cells.push(noteCell(inner, PICKER_LOADING_TEXT));
    else if (pullRequests.rows.length === 0 && pullRequests.error !== null) cells.push(noteCell(inner, pullRequests.error));
    else if (pullRequests.rows.length === 0 && pullRequests.loading) cells.push(noteCell(inner, PICKER_LOADING_TEXT));
    else if (pullRequests.rows.length === 0) cells.push(noteCell(inner, PICKER_EMPTY_TEXT));
    else {
      const window = scrollWindow(pullRequests.rows.map(() => 1), { budget: room, index: picker.index });
      for (let at = window.start; at < window.end; at += 1) {
        const line = clip(pullRequestLabel(pullRequests.rows[at]), inner);
        cells.push(at === picker.index
          ? highlight(theme, pad(line, inner), true)
          : segmentsRow(inner, [{ text: line, paint: paintValue }]));
      }
    }
    while (cells.length < rows) cells.push(segmentsRow(inner, []));
    return cells.slice(0, rows);
  }

  // S7: open the issue view from the form. The read is the panel's, so every open asks for
  // MY issues ONCE (`load-issues` with its scope): a list of that same list already on screen
  // stays readable while the answer is on its way, and the list of the other scope is never
  // painted under this heading.
  function openIssuePicker() {
    if (form === null) return;
    issuePicker = { index: 0, converting: false, notice: null };
    issueScope = ISSUE_SCOPE_MINE;
    issues = issuesReadFor === issueScope && issues !== null
      ? { ...issues, loading: true }
      : { loading: true, rows: [], error: null };
    pointerFrame = undefined;
    handOff({ type: 'load-issues', scope: issueScope });
    repaint();
  }

  // S7: `g` asks for the other list — every open issue, or this person's own again. The list
  // switched to has not been read yet, so the rows in hand (which belong to the other list)
  // are dropped and the view says it is reading, rather than showing one list under the
  // other's heading.
  function toggleIssueScope() {
    issueScope = issueScope === ISSUE_SCOPE_ALL ? ISSUE_SCOPE_MINE : ISSUE_SCOPE_ALL;
    issuePicker.index = 0;
    issues = { loading: true, rows: [], error: null };
    pointerFrame = undefined;
    handOff({ type: 'load-issues', scope: issueScope });
    repaint();
  }

  // The highlighted issue, or undefined while there is nothing to pick.
  function issueHighlight() {
    if (issuePicker === null) return undefined;
    return pickerIssues()[issuePicker.index];
  }

  // S12: `enter` on the row the form ALREADY holds unassigns it — the same clear the key makes —
  // and `enter` on any other row assigns that one in its place. Either way the selector closes
  // back into the form, where the confirmed save writes what the form now holds. Nothing is
  // written yet.
  function commitIssueHighlighted() {
    const row = issueHighlight();
    if (row === undefined || form === null) return;
    form.issue = isCurrentIssue(row) ? null : row.number;
    // S3: a task relates an existing issue or creates its own, never both.
    form.createIssue = false;
    issuePicker = null;
    pointerFrame = undefined;
    repaint();
  }

  // S12: the selector's own unassign key, offered while the form holds an issue and doing
  // nothing (and offered nowhere) when it holds none. S3: it clears the mark of a task that
  // creates its issue the same way — one key, both of the things a form can hold.
  function unassignIssue() {
    if (form === null || (form.issue === null && form.createIssue !== true)) return;
    form.issue = null;
    form.createIssue = false;
    issuePicker = null;
    pointerFrame = undefined;
    repaint();
  }

  // S3/S5: `alt+c` marks the task as one that must create its OWN issue, and the same key takes
  // the mark away again — a TOGGLE, so the key that made it is the key that undoes it and nothing
  // here answers to `ctrl+c`, which closes the panel. The instruction is the mark alone, so an
  // issue the form related is cleared when it goes on: a task relates an existing issue or creates
  // its own, never both. It acts in the create flow and in the edit view of a backlog card, whose
  // form carries the mark the card holds, so the person can set it or take it away there too.
  function toggleCreateIssue() {
    if (form === null) return;
    if (form.createIssue === true) {
      form.createIssue = false;
    } else {
      form.createIssue = true;
      form.issue = null;
    }
    issuePicker = null;
    pointerFrame = undefined;
    repaint();
  }

  // S5/S3: the one entry of that key, naming what it would do now — `create` while the form holds
  // no mark, `unmark` while it does — so the footer never offers an action the card cannot take.
  function issueCreateFooterEntry() {
    const word = form !== null && form.createIssue === true ? ISSUE_CREATE_WORDS.unmark : ISSUE_CREATE_WORDS.mark;
    return {
      key: ISSUE_CREATE_KEY,
      text: `${ISSUE_CREATE_KEY} ${word}`,
      short: `${ISSUE_CREATE_KEY} ${word}`,
      priority: 88,
    };
  }

  // S7: `c` assigns the picked issue AND copies its own title and body into the two fields.
  // That body only exists in the issue's own read, so this is the one asynchronous step and
  // the view says it is reading.
  function startIssueConversion() {
    if (form === null || form.id !== null) return;
    const row = issueHighlight();
    if (row === undefined) return;
    issuePicker.converting = true;
    issuePicker.notice = null;
    pointerFrame = undefined;
    handOff({ type: 'issue-draft', number: row.number });
    repaint();
  }

  // S7: the answer to that read. A failure leaves the view open with its line, so the person
  // can pick another issue or go back, and the form is then exactly as it was. A success
  // copies the issue's own title and body over the two fields, relates the number and returns
  // to the form, where the person confirms it or discards it.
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
    if (form === null) {
      issuePicker = null;
      pointerFrame = undefined;
      repaint();
      return;
    }
    const fields = issueFields(issue);
    form.title = fields.title;
    form.description = sanitize(fields.description);
    // S9: a copied body is a whole new text, so the caret opens at its end, where the view always
    // started it, and the window doesn't follow a caret the title now holds.
    form.caret = [...form.description].length;
    form.issue = issue.number;
    // S3: the copy ASSIGNS the issue, so the mark of a task that creates its own is cleared.
    form.createIssue = false;
    form.focus = FIELD_TITLE;
    form.offset = 0;
    issuePicker = null;
    pointerFrame = undefined;
    repaint();
  }

  // S7: the issue view's heading names what the pick is for and which of the two lists it is
  // showing.
  function issuePickerHeading(record) {
    const what = record !== null && record.id !== null ? `Pick an issue for #${record.id}` : 'Pick an issue';
    return `${what} · ${ISSUE_SCOPE_LABEL[issueScope]}`;
  }

  // S7/S4/S12: the issue view's footer — the scroll, the assign, the mark of the form (S3, S4, S5),
  // the copy of the create flow, the unassign of the issue the form holds (S12), the list switch and
  // the way back. The switch names the list it would move TO, so the key teaches itself in both
  // directions, and the unassign entry exists only while there is something to unassign — an
  // issue, or the mark.
  function issuePickerFooterEntries() {
    const entries: FooterEntry[] = [ISSUE_FOOTER_SCROLL, ISSUE_FOOTER_ASSIGN];
    // S3/S5: the mark's own key is offered wherever it can act — the create flow and the edit view
    // of a backlog card, whose save writes the card's mark — and `c copy` stays create-only. S5:
    // the `alt+c` entry names what it would do — `create`, or `unmark` while the mark is on —
    // because that footer offers the keys that can act in THIS view.
    if (form !== null) entries.push(issueCreateFooterEntry());
    if (form !== null && form.id === null) entries.push(ISSUE_FOOTER_COPY);
    if (formCanClearIssue()) entries.push(UNASSIGN_FOOTER_ENTRY);
    const label = issueScope === ISSUE_SCOPE_MINE ? ISSUE_SCOPE_LABEL[ISSUE_SCOPE_ALL] : ISSUE_SCOPE_RETURN_LABEL;
    entries.push({
      key: ISSUE_TOGGLE_KEY,
      text: `${ISSUE_TOGGLE_KEY} ${label}`,
      short: `${ISSUE_TOGGLE_KEY} ${label}`,
      priority: ISSUE_TOGGLE_PRIORITY,
    });
    entries.push(ISSUE_FOOTER_BACK);
    return entries;
  }

  // S3/S7/S12: the issue view's rows, in the same body — the heading, the line a copy or a
  // failure left, then the issues the panel read (number and title, so the relation is chosen
  // where it is made) minus the ones another task of the board already holds (S11), with the one
  // the task holds FIRST and marked (S12), windowed so the highlight always shows. A read on its
  // way, a failed read and an empty list each get their own line, so the view never depends on
  // `gh`.
  function issuePickerCells(inner, rows) {
    const cells = [segmentsRow(inner, [{ text: clip(issuePickerHeading(form), inner), paint: paintHeading }])];
    if (issuePicker.converting) cells.push(noteCell(inner, ISSUE_CONVERTING_TEXT));
    else if (issuePicker.notice !== null) cells.push(noteCell(inner, issuePicker.notice));
    const room = Math.max(1, rows - cells.length);
    const listed = pickerIssues();
    if (issues === null) {
      cells.push(noteCell(inner, PICKER_LOADING_TEXT));
    } else if (listed.length === 0 && issues.error !== null) {
      // A read that failed keeps its line while the next one is on its way, so a view that
      // already knows why never falls back to `loading…`.
      cells.push(noteCell(inner, issues.error));
    } else if (listed.length === 0 && issues.loading) {
      cells.push(noteCell(inner, PICKER_LOADING_TEXT));
    } else if (listed.length === 0) {
      cells.push(noteCell(inner, ISSUE_EMPTY_TEXT));
    } else {
      const window = scrollWindow(listed.map(() => 1), { budget: room, index: issuePicker.index });
      for (let at = window.start; at < window.end; at += 1) {
        const line = clip(issueRowLabel(listed[at]), inner);
        cells.push(at === issuePicker.index
          ? highlight(theme, pad(line, inner), true)
          : segmentsRow(inner, [{ text: line, paint: paintValue }]));
      }
    }
    while (cells.length < rows) cells.push(segmentsRow(inner, []));
    return cells.slice(0, rows);
  }

  // S7/S12: every key the issue view consumes, so none reaches the form or the board — `g`
  // switches the list and is never typed into the fields. `esc` goes back to the form and
  // writes nothing; `enter` assigns the highlighted issue alone, and on the row the form already
  // holds it UNASSIGNS it instead (S12); `alt+u` unassigns it from anywhere in the list; `c copy`
  // assigns it and copies its title and body in the create flow; S3/S5's `alt+c` toggles the mark of
  // a task that creates its issue instead of relating one.
  function issuePickerConsumes(data) {
    if (keyMatches(data, ['escape'])) {
      issuePicker = null;
      pointerFrame = undefined;
      repaint();
      return true;
    }
    if (keyMatches(data, ['enter', 'return'])) {
      commitIssueHighlighted();
      return true;
    }
    if (keyMatches(data, [UNASSIGN_KEY])) {
      unassignIssue();
      return true;
    }
    if (keyMatches(data, [ISSUE_CREATE_KEY])) {
      toggleCreateIssue();
      return true;
    }
    if (keyMatches(data, ['c'])) {
      startIssueConversion();
      return true;
    }
    if (keyMatches(data, [ISSUE_TOGGLE_KEY])) {
      toggleIssueScope();
      return true;
    }
    if (keyMatches(data, ['down', 'ctrl+j'])) {
      if (pickerIssues().length > 0) {
        issuePicker.index = Math.max(0, Math.min(pickerIssues().length - 1, issuePicker.index + 1));
        pointerFrame = undefined;
        repaint();
      }
      return true;
    }
    if (keyMatches(data, ['up', 'ctrl+k'])) {
      if (pickerIssues().length > 0) {
        issuePicker.index = Math.max(0, Math.min(pickerIssues().length - 1, issuePicker.index - 1));
        pointerFrame = undefined;
        repaint();
      }
      return true;
    }
    return true;
  }

  // What a key contributes to the number field: a control sequence, a named key or a
  // function key is not text (AGENTS.md invariant 17); everything else is. It asks the SAME
  // question the form's writer asks (`isKeyNotText`) and is only STRICTER about what it keeps: a
  // number is one line, so no line break is welcome in it either.
  function typedText(data) {
    const raw = typeof data === 'string' ? data : '';
    if (raw === '' || /[\x00-\x1f\x7f]/.test(raw)) return '';
    return isKeyNotText(raw) ? '' : sanitize(raw);
  }

  // S1/S8/S3: every key the picker consumes, so none reaches the board. `↑/↓` scroll and
  // `ctrl+j`/`ctrl+k` are the same move, silently (S3); `g` switches the list and is never
  // typed into the number field; typing builds the number field, which wins over the highlight.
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
    // S8: `g` switches the list — unless a number has already been typed, where every key is
    // the text the person is entering, so a URL they type keeps its own letters.
    if (picker.typed === '' && keyMatches(data, [PR_TOGGLE_KEY])) {
      togglePrScope();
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

  // S1/S8/S9: the cards the PR picker belongs to — an in-progress card this session's lineage
  // works, and NO done card: once the task is closed its pull request can no longer be assigned
  // or changed, so a closed card neither offers the key nor has the list read for it (S9).
  function canLinkPr(task) {
    if (task === null) return false;
    return task.status === 'in_progress' && owns(task);
  }

  // S15/S16/S3: open the one inline confirmation. It names the card it belongs to, so a refresh
  // that brings another one under the cursor can never make the same `enter` act on that one.
  function askConfirm(kind, task, to?) {
    confirm = { kind, id: task.id, ...(to === undefined ? {} : { to }) };
    pointerFrame = undefined;
    repaint();
  }

  // What the confirmed `enter` does: the delete, the reopen, or the move the person asked for.
  function applyConfirmed(pending, task) {
    if (pending.kind === 'delete') { dispatch('delete', task); return; }
    if (pending.kind === 'reopen') { dispatch('reopen', task); return; }
    dispatch('move', task, { to: pending.to });
  }

  function handleInput(data) {
    if (disposed || isRelease(data)) return;
    pointerFrame = undefined;
    // S3: a VIEW owns every key while it is up, and none of them reaches the board. S7: the
    // issue view is the form's own step and owns them the same way.
    if (form !== null) {
      if (issuePicker === null) formConsumes(data);
      else issuePickerConsumes(data);
      return;
    }
    // S3: the PR view owns them the same way, and a click on it is ignored above.
    if (picker !== null) {
      pickerConsumes(data);
      return;
    }
    const task = focused();
    const status = COLUMNS[col].status;
    // S15/S16/S3: the one confirmation asks for EVERY manual move, the reopen and the delete,
    // and `enter` — the key its footer offers — confirms it, with `y` as the silent synonym.
    // Any other key cancels it and writes nothing, and `esc` cancels the confirmation
    // instead of closing the card.
    if (confirm !== null) {
      const target = byId(confirm.id);
      const pending = confirm;
      confirm = null;
      if (keyMatches(data, ['enter', 'return', 'y']) && target !== null) applyConfirmed(pending, target.task);
      repaint();
      return;
    }
    if (detail) {
      const step = moveStep(data);
      if (step !== 0) detailOffset = Math.max(0, detailOffset + step);
      // S10: the detail opens the card's issue the same way the card does, and stays up.
      else if (keyMatches(data, ['i']) && issueCell(task) !== '') dispatch('open-issue', task);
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
    // files-tasks-prompts S10: `alt+l` swaps the language the brief is written in — `es`, the
    // default, and `en` — persists it through the language document and repaints, so the header
    // states at once what the next dispatch carries. Every view of this panel returns above, so the
    // language never changes while a task's text is being edited in a field. A session whose shell
    // publishes no store writes nothing, so the key is REFUSED there: it changes no language and
    // repaints nothing, exactly as its footer entry is absent. A write that throws (a store that
    // reported itself writable and then refused) leaves the language where it was; the one repaint
    // under it is what drops the entry, and every later press is refused the same way.
    if (keyMatches(data, [LANGUAGE_KEY])) {
      if (canWriteTaskLanguage()) { toggleCurrentTaskLanguage(); repaint(); }
      return;
    }
    // S2: `n` creates on backlog focus, and does nothing anywhere else.
    if (keyMatches(data, ['n']) && status === 'backlog') { openForm(null); return; }
    if (task === null) return;
    if (keyMatches(data, ['enter', 'return'])) { detail = true; detailOffset = 0; repaint(); return; }
    // Every key below is offered by the footer and does nothing where it is not offered
    // (S13). S15: the three manual moves are EVERY session's and each one asks first; the
    // PR key on an in-progress card is still the owner's or its lineage's, and a done card's
    // one move is `reopen` (S16).
    if (keyMatches(data, ['e']) && status === 'backlog') { openForm(task); return; }
    if (keyMatches(data, ['x']) && status === 'backlog' && canAssign) { dispatch('send', task); return; }
    // tasks-form-corrections S6/S7: the moves are spelled as RELATED LETTERS — `s` starts a
    // backlog card and stops an in-progress one, `f` finishes it — and every one of them asks
    // first, exactly as the moves always did. `<` and `>` below keep making those same moves
    // silently: they are compatibility alternates, like every other one this panel keeps, and no
    // footer prints them any more (S4).
    if (keyMatches(data, ['s'])) {
      if (status === 'backlog' && canAssign) askConfirm('move', task, 'in_progress');
      else if (status === 'in_progress') askConfirm('move', task, 'backlog');
      return;
    }
    if (keyMatches(data, ['f'])) {
      if (status === 'in_progress') askConfirm('move', task, 'done');
      return;
    }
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
    // S1/S8/S3: `p` opens the PR view in the panel body; it hands the chosen number over as
    // `link-pr` when `enter` is pressed there.
    if (keyMatches(data, ['p']) && canLinkPr(task)) { openPicker(task); return; }
    if (keyMatches(data, ['o']) && task.prNumber !== null) { dispatch('open-pr', task); return; }
    // S10: `i` opens the issue the card carries; a card with none refuses it silently.
    if (keyMatches(data, ['i']) && issueCell(task) !== '') { dispatch('open-issue', task); return; }
    if (keyMatches(data, ['d'])) askConfirm('delete', task);
  }

  // A click selects the card under the pointer; the wheel walks the focused column.
  function handleMouse(event) {
    if (disposed || event === null || typeof event !== 'object') return undefined;
    const frame = pointerFrame;
    if (!frame || event.width !== frame.width || event.height !== frame.height || detail || confirm !== null || form !== null || picker !== null) return undefined;    if (event.type === 'wheel' && event.wheelDelta) {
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
    form = null;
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

// S7/S8: the two lists the issue selector and the PR selector show, exported so the panel that
// reads them names the same two scopes the view shows.
module.exports = {
  createTasksView,
  createdAge,
  footerEntries,
  ISSUE_SCOPE_MINE,
  ISSUE_SCOPE_ALL,
  PR_SCOPE_MINE,
  PR_SCOPE_ALL,
};
