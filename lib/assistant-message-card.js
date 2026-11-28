'use strict';
// The assistant's own answer, drawn as a card on this package's substrate (`lib/shell-card.js`),
// and only while this package's `Card message` switch is On (`lib/card-message.js`).
//
// WHY A DRAWING SHIM, and why it is a SECOND one. The shell API owns tool designs, message designs
// and its rail, and none of them is reached by an assistant message: `AssistantMessageComponent`
// is constructed inside interactive mode, like `UserMessageComponent`. So this card wraps
// `AssistantMessageComponent.prototype.render` through the shim both message cards share
// (`lib/host-render-shim.js`, this card's own `Symbol.for` cell), and the class is handed in from
// the extension's lazy `import()`, so this module imports nothing from Pi and a stub class is
// enough to exercise all of it.
//
// THE FINAL ANSWER ONLY, FINISHED. The card is drawn for ONE kind of message: a finished final answer. Every
// other message is the host's own rows, byte for byte:
//   * one that is still STREAMING (`isStreaming` is not `false`) — a message that is still being written
//     may yet call a tool, and nothing about it is final;
//   * one that made a tool call (`hasToolCalls`) — intermediate by definition;
//   * one that did not END normally (`lastMessage.stopReason` is not `stop`: an aborted, failed or
//     truncated run is an error line, not an answer) or that has no text to show (a thinking-only message);
//   * one that is not the LAST assistant message of its turn — a later assistant message before the next
//     user prompt (an agent report or a reminder woke the model again) makes it intermediate;
//   * one that ended while a BACKGROUND sub-agent it started this turn was still running — the work is
//     not over yet, so it is not the final answer.
// The last two are read from the session history the extension's `entries` seam supplies, so they hold for a
// resumed or old session exactly as for a live one: a background start is a `subagent_*` tool result whose
// `details.gentleAgents` says `mode: background` with an active status, and an end is any later entry for the
// same task id with a finished status (the persisted `gentle-agents.result` message, a cancel, a status read).
// What it cannot know: a sub-agent that never reports back (its session died) is "still running" for the rest
// of that turn, and no history says whether a task started in an EARLIER turn is still running, so those are
// never counted. A host with no `entries` seam keeps the component-level rules only.
// The card is native to this package: it changes the drawing, and the answer stays Pi's own text.
//
// WHAT IT DRAWS, and what it never touches:
//   * THE HEADING is `✿ Gentleman · 21:53 (17 turns · 58m20s)`: the mark and the FIXED name
//     `Gentleman` (a constant, never read from `/identity`), then the substrate's `SEPARATOR` and
//     the answer's clock, then the parenthesis with the turn count and the elapsed time. Frame and
//     title are painted with the theme role `mdHeading` (`titleRole` and `railRole`), the role this
//     package's `checking` activity uses (`lib/bash-activity.js`). The clock is the component's own
//     `timestamp` when Pi restored the message from a session entry, else the moment of the card's
//     FIRST paint held per component, and with neither the heading is `✿ Gentleman` alone. The
//     parenthesis is drawn only when BOTH the clock and the stats exist: the stats come from the
//     session history through the injected seam, and nothing is invented when it cannot answer.
//   * THINKING IS NOT THE ANSWER. The component's thinking blocks (Pi wraps each in a `MouseRegion`) are
//     drawn by Pi, above the frame and at the full width, exactly as they were; only the answer's own
//     blocks are inside the card. A message with nothing but thinking draws no card.
//   * THE BODY is Pi's OWN rendering of the answer, never a repaint of it. Its blocks are rendered
//     at the frame's INNER width — the component's own children, the way its `Container` renders
//     them, or the ORIGINAL `render` the shim hands over when the component has none — so nothing overflows; Pi's OSC 133 zone markers are stripped from the
//     row it put them on; the leading blank row its `Spacer` adds is dropped (the frame is the
//     spacing) and ONE blank row is kept above the frame, so the separation from the previous block
//     is unchanged; and the finished rows are placed with `cardPaintedRows`, which measures and
//     frames them but never repaints them.
//   * THE STYLE is the shell's, read on every paint by `floatRows` (`lib/card-style.js`): `float`
//     and `neon` both follow live, and this module writes no style code at all.
//   * THE ANSWER ZONE stays where Pi put it. `AssistantMessageComponent.render` PREFIXES the
//     zone-start sequence on its first row and the zone-end and final markers on its last (only for
//     a message without tool calls, which is exactly the message this card draws), so the card
//     carries the same three markers the same way on its own first and last row — once each, never
//     appended — and the native path stays byte for byte.
//   * THE GATE is asked INSIDE the patched `render`, on every paint, never cached: this package's
//     own `Card message` switch (`cardMessageOn()`, one synchronous read of its `card-message`
//     document through the shell API's published store), which is what a flip repaints. It fails
//     CLOSED: no published shell API, a store that cannot answer, the switch Off, a component with
//     tool calls or one whose `hasToolCalls` is not a boolean, no row at all, a width too small to
//     draw a frame and a theme or measurement seam that throws all hand the host's own rows
//     back — the very array `render` returned — byte for byte.
//   * THE HEADING IS FIXED. The clock and `(N turns · XmYYs)` are written ONCE, on the first paint that
//     draws the card, and held per component: a later frame, a later message or a longer session never
//     moves them.
//   * THE COST, stated honestly, per PAINT: the gate read always; for a message that looks final, the
//     history seam (its facts are held per component until the history grows) and the style read only
//     while the card actually draws. The body is Pi's own render, which this component re-renders every
//     frame anyway.
//
// The wrapper never throws: any error on this side answers the original rows. `uninstall()`
// restores the original `render`, and the extension calls it on `session_shutdown`.

const {
	CARD_TONE,
	cardBottom,
	cardInnerWidth,
	cardPaintedRows,
	cardTopRows,
	floatRows,
} = require('./shell-card.js');
const { cardMessageOn } = require('./card-message.js');
const { themeFor } = require('./file-card.js');
const { createHostRenderShim } = require('./host-render-shim.js');

// The fixed heading of this card (S7): the mark is the substrate's default `✿`, the name is always
// `Gentleman`, and the role is the theme's `mdHeading` — the one `checking` uses — for the title
// and for the whole closed box. The clock and the stats are NOT part of it: they belong to the
// component being drawn, so `cardParts` adds them per paint.
const IDENTITY = Object.freeze({
	title: 'Gentleman',
	tone: CARD_TONE.INFO,
	titleRole: 'mdHeading',
	railRole: 'mdHeading',
});

// Below this the frame's two side rails and the glyph column leave no room for one body row
// (`lib/user-prompt-card.js` states the same floor), so the host's rows come straight back
// instead of a heading painted over nothing.
const MIN_PAINT_WIDTH = 6;

// The members the injected measurement seam must carry (the host TUI helpers this package never
// imports).
const METRICS_FUNCTIONS = ['visibleWidth', 'truncateToWidth', 'wrapTextWithAnsi'];

// Pi keeps its live theme instance on a process-wide slot (`gentle-timestamps` reads the same
// one), so no theme import is needed and a theme switched mid-session reaches the next frame.
const PI_THEME_SLOT = Symbol.for('@earendil-works/pi-coding-agent:theme');

// This card's own shim cell (`lib/host-render-shim.js`): the assistant class is wrapped ONCE per
// process behind this key, and the user prompt card's cell is never reached from here.
const shim = createHostRenderShim(Symbol.for('gentle-pi.assistant-message-card'));

// The answer zone's own markers, exactly as `AssistantMessageComponent.render` writes them: the zone
// opens on the first row and closes with END followed by FINAL on the last. They are OSC escapes,
// so they occupy no column and no measurement here ever sees them: the card's rows are composed
// first, and the markers are put on the finished first and last row.
const OSC133_ZONE_START = '\x1b]133;A\x07';
const OSC133_ZONE_END = '\x1b]133;B\x07';
const OSC133_ZONE_FINAL = '\x1b]133;C\x07';
const OSC133_ZONE_CLOSE = OSC133_ZONE_END + OSC133_ZONE_FINAL;

// A host that hands over no theme: the text is drawn plain rather than not at all.
const PLAIN_THEME = { fg: (_role, text) => text };

const ANSI = /\x1b\[[0-9;]*m/g;
const OSC = /\x1b\][^\x07]*\x07/g;
const plainOf = (row) => row.replace(ANSI, '').replace(OSC, '');

const asObject = (value) => (value !== null && typeof value === 'object' ? value : {});
const hasFunction = (value, name) => value !== null && typeof value === 'object' && typeof value[name] === 'function';
const usableMetrics = (value) => (METRICS_FUNCTIONS.every((name) => hasFunction(value, name)) ? value : undefined);

// ---- the seams, read on every paint ----

/** The measurement seam: an object, or a function asked now (the host's TUI may arrive late). */
function readMetrics(seam) {
	try {
		return usableMetrics(typeof seam === 'function' ? seam() : seam);
	} catch {
		return undefined;
	}
}

/**
 * The theme to paint with: the injected seam when there is one, else Pi's live instance from
 * its process-wide slot. A seam that throws or answers nothing usable leaves the plain one.
 */
function readTheme(seam) {
	try {
		if (typeof seam === 'function') return seam();
		if (seam !== undefined) return seam;
		return globalThis[PI_THEME_SLOT];
	} catch {
		return undefined;
	}
}

/** The session history the stats are read from, or `undefined` when the seam cannot answer. */
function readEntries(seam) {
	if (typeof seam !== 'function') return undefined;
	try {
		const entries = seam();
		return Array.isArray(entries) ? entries : undefined;
	} catch {
		return undefined;
	}
}

// ---- S8: the turn stats, from the session history ----

const USER_ROLE = 'user';
const ASSISTANT_ROLE = 'assistant';

/**
 * The role of a message entry, in the two spellings this package's own readers accept
 * (`lib/worktree-warp-sessions.js`): the bare `entry.role` of a normalized entry, and the
 * persisted `entry.message.role`. Anything else answers `undefined`, so a custom entry, a
 * bookkeeping entry or garbage is never counted as a turn.
 */
function roleOf(entry) {
	const value = asObject(entry);
	if (typeof value.role === 'string') return value.role;
	const message = value.message;
	return message !== null && typeof message === 'object' && typeof message.role === 'string'
		? message.role
		: undefined;
}

/** An entry's ISO `timestamp` in milliseconds, or `undefined` when it cannot be read. */
function timeOf(entry) {
	const raw = asObject(entry).timestamp;
	if (typeof raw !== 'string') return undefined;
	const at = Date.parse(raw);
	return Number.isFinite(at) ? at : undefined;
}

/**
 * `turnStats(entries, messageId, nowMs)` — how much work the final answer closes, from the session
 * history itself (S8), or `undefined` when there is nothing to state.
 *
 * `entries` is what `ctx.sessionManager.getEntries()` returns. THE END is the entry whose `id` is
 * `messageId` — the component's own id, set when Pi restored the message from a session entry — and
 * when that id is missing or not found (a LIVE message, not persisted yet) the end is a VIRTUAL
 * entry at `nowMs`, after the last entry, which counts as one assistant turn. THE START is the last
 * `user` message entry strictly BEFORE the end; none means `undefined`, because a turn nobody
 * started is nothing to report.
 *
 * `turns` counts the assistant-role message entries in `(start, end]`, plus the virtual one.
 * `elapsedMs` is the end time minus the start time, never negative, and `undefined` when either
 * timestamp cannot be read (the turn count is still known, the time is not invented).
 */
function turnStats(entries, messageId, nowMs) {
	if (!Array.isArray(entries)) return undefined;
	const endIndex = typeof messageId === 'string' && messageId.length > 0
		? entries.findIndex((entry) => asObject(entry).id === messageId)
		: -1;
	// A live message has no entry yet: its end is a virtual one after the last entry.
	const virtual = endIndex < 0;
	const stop = virtual ? entries.length : endIndex + 1;
	let startIndex = -1;
	for (let index = stop - 1; index >= 0; index -= 1) {
		if (roleOf(entries[index]) === USER_ROLE) {
			startIndex = index;
			break;
		}
	}
	if (startIndex < 0) return undefined;
	let turns = 0;
	for (let index = startIndex + 1; index < stop; index += 1) {
		if (roleOf(entries[index]) === ASSISTANT_ROLE) turns += 1;
	}
	if (virtual) turns += 1;
	const startMs = timeOf(entries[startIndex]);
	const endMs = virtual ? nowMs : timeOf(entries[endIndex]);
	if (startMs === undefined || !Number.isFinite(endMs)) return { turns, elapsedMs: undefined };
	return { turns, elapsedMs: Math.max(0, endMs - startMs) };
}

// ---- is this answer FINAL? what the history says ----

// The statuses of a Gentle Agents task (`gentle-shell/lib/agents-protocol.ts`): a task that is any of
// the first three is still working or waiting; the other four ended. An unknown word is neither.
const ACTIVE_TASK_STATUSES = new Set(['queued', 'running', 'waiting']);
const FINISHED_TASK_STATUSES = new Set(['completed', 'failed', 'cancelled', 'timed_out']);

/**
 * The `gentleAgents` details of one history entry, or `undefined`: a tool result keeps them on
 * `message.details` (what `subagent_run` and its siblings return), a persisted report
 * (`gentle-agents.result`) on the entry's own `details`.
 */
function agentDetails(entry) {
	const value = asObject(entry);
	const own = asObject(value.details).gentleAgents;
	const nested = asObject(asObject(value.message).details).gentleAgents;
	const details = own !== undefined ? own : nested;
	return details !== null && typeof details === 'object' && typeof details.taskId === 'string' ? details : undefined;
}

/**
 * Whether a background sub-agent started in `(from, to)` had not finished by `to`. Entries are read in
 * order, so a task a later `subagent_continue` queues again counts again.
 */
function backgroundAgentPending(entries, from, to) {
	const running = new Set();
	for (let index = from + 1; index < to; index += 1) {
		const details = agentDetails(entries[index]);
		if (details === undefined) continue;
		if (FINISHED_TASK_STATUSES.has(details.status)) running.delete(details.taskId);
		else if (details.mode === 'background' && ACTIVE_TASK_STATUSES.has(details.status)) running.add(details.taskId);
	}
	return running.size > 0;
}

/**
 * The index of the entry that holds this component's message, or `-1` when the history has none YET (a
 * live message is persisted a moment after it ends). In order: the component's own `messageId`, the very
 * message object it shows, then an assistant entry with the same millisecond `timestamp`.
 */
function locateEntry(entries, self) {
	const component = asObject(self);
	if (typeof component.messageId === 'string' && component.messageId.length > 0) {
		const byId = entries.findIndex((entry) => asObject(entry).id === component.messageId);
		if (byId >= 0) return byId;
	}
	const message = component.lastMessage;
	if (message === null || typeof message !== 'object') return -1;
	const byObject = entries.findIndex((entry) => asObject(entry).message === message);
	if (byObject >= 0) return byObject;
	if (!Number.isFinite(message.timestamp)) return -1;
	return entries.findIndex((entry) => roleOf(entry) === ASSISTANT_ROLE && asObject(asObject(entry).message).timestamp === message.timestamp);
}

/**
 * `answerFacts(entries, self, nowMs)` — what the session history says about this component's message:
 * `{ final, stats }`. `final` is false when a later assistant message follows it before the next user
 * prompt, or when a background sub-agent started this turn had not finished when it ended; `stats` is
 * `turnStats` for it (the entry it was persisted as, else a virtual one at `nowMs`).
 */
function answerFacts(entries, self, nowMs) {
	const index = locateEntry(entries, self);
	const stop = index < 0 ? entries.length : index;
	let start = -1;
	for (let at = stop - 1; at >= 0; at -= 1) {
		if (roleOf(entries[at]) === USER_ROLE) {
			start = at;
			break;
		}
	}
	if (index >= 0) {
		for (let at = index + 1; at < entries.length; at += 1) {
			const role = roleOf(entries[at]);
			if (role === USER_ROLE) break;
			if (role === ASSISTANT_ROLE) return { final: false, stats: undefined };
		}
	}
	if (backgroundAgentPending(entries, start, stop)) return { final: false, stats: undefined };
	const ownId = index >= 0 ? asObject(entries[index]).id : undefined;
	return { final: true, stats: turnStats(entries, ownId, nowMs) };
}

/** The facts held per component until the history grows: an append-only history is the only thing that moves them. */
const factsMemo = new WeakMap();

function factsFor(self, entries) {
	const key = self !== null && typeof self === 'object' ? self : undefined;
	const remembered = key === undefined ? undefined : factsMemo.get(key);
	if (remembered !== undefined && remembered.length === entries.length) return remembered.facts;
	const facts = answerFacts(entries, self, Date.now());
	if (key !== undefined) factsMemo.set(key, { length: entries.length, facts });
	return facts;
}

/**
 * Whether the component's own message is a finished answer: no tool call, not streaming, ended with
 * `stop` (an aborted, failed or truncated run is an error line, not an answer) and with text to show.
 * Every field is the host's own, so a stub that does not carry them answers natively.
 */
function isFinishedAnswer(self) {
	const component = asObject(self);
	if (component.hasToolCalls !== false || component.isStreaming !== false) return false;
	const message = asObject(component.lastMessage);
	if (message.stopReason !== 'stop' || !Array.isArray(message.content)) return false;
	return message.content.some((block) => asObject(block).type === 'text' && typeof asObject(block).text === 'string' && asObject(block).text.trim() !== '');
}

/** Two digits, zero padded. */
const twoDigits = (value) => String(value).padStart(2, '0');

/**
 * One elapsed time as the heading states it (D6): `42s` under a minute, `58m20s` under an hour,
 * `1h02m20s` from an hour — hours plain, minutes zero padded, seconds plain, nothing rounded up.
 */
function formatDuration(ms) {
	const total = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
	const seconds = total % 60;
	const minutes = Math.floor(total / 60) % 60;
	const hours = Math.floor(total / 3600);
	if (hours > 0) return `${hours}h${twoDigits(minutes)}m${seconds}s`;
	if (minutes > 0) return `${minutes}m${seconds}s`;
	return `${seconds}s`;
}

/** `1 turn` singular, `N turns` plural. */
const turnLabel = (turns) => `${turns} ${turns === 1 ? 'turn' : 'turns'}`;

// ---- the heading's clock (S7) ----

/** One instant as local 24-hour `HH:MM`: no seconds, no date, no relative wording. */
function clockText(at) {
	const instant = new Date(at);
	return `${twoDigits(instant.getHours())}:${twoDigits(instant.getMinutes())}`;
}

/** The per-component clock memo: the raw source read (`timestamp`, else `undefined`) and its `HH:MM`. */
const clockMemo = new WeakMap();

/**
 * The clock the heading carries for `self`, or `undefined` when there is none to state.
 *
 * The source, in this order (S7): the component's OWN `timestamp` when it is a string — what Pi
 * sets when it rebuilds a message from a session entry, so a resumed or old session shows when the
 * answer was made — then a clock captured ONCE at the component's first paint, so a live answer
 * shows its time too and a later frame never drifts, and with neither nothing: `✿ Gentleman` alone,
 * no time invented (an unparseable `timestamp` is not a clock, and a host clock that answers no
 * number is not one either).
 *
 * The memo is keyed on the SOURCE, so formatting runs once per component (or once per `timestamp`
 * the host sets) and every later paint reads the string it already made.
 */
function headingClock(self) {
	const field = asObject(self).timestamp;
	const source = typeof field === 'string' ? field : undefined;
	const key = self !== null && typeof self === 'object' ? self : undefined;
	const remembered = key === undefined ? undefined : clockMemo.get(key);
	if (remembered !== undefined && remembered.source === source) return remembered.clock;
	let clock;
	if (source !== undefined) {
		const at = Date.parse(source);
		if (Number.isFinite(at)) clock = clockText(at);
	}
	if (clock === undefined) {
		const now = Date.now();
		clock = Number.isFinite(now) ? clockText(now) : undefined;
	}
	if (key !== undefined) clockMemo.set(key, { source, clock });
	return clock;
}

/** The per-component frozen turn stats: `{ turns, elapsedMs }`, written once and never recomputed. */
const frozenStats = new WeakMap();

/**
 * The subtitle (S7/S8): the clock, and — only when the history could be read AND its times are —
 * the parenthesis `(N turns · XmYYs)` after it. No clock, no subtitle at all; no stats, the clock
 * alone; nothing invented either way. The stats are those of the FIRST paint that had them and are held
 * per component, so a live message never counts up and an older one never changes.
 */
function headingSubtitle(self, facts) {
	const clock = headingClock(self);
	if (clock === undefined) return undefined;
	const key = self !== null && typeof self === 'object' ? self : undefined;
	let stats = key === undefined ? undefined : frozenStats.get(key);
	if (stats === undefined && facts !== undefined && facts.stats !== undefined && Number.isFinite(facts.stats.elapsedMs)) {
		stats = facts.stats;
		if (key !== undefined) frozenStats.set(key, stats);
	}
	if (stats === undefined) return clock;
	return `${clock} (${turnLabel(stats.turns)} · ${formatDuration(stats.elapsedMs)})`;
}

// ---- the body: Pi's own rows, never repainted ----

const className = (value) => (value !== null && typeof value === 'object' ? value.constructor?.name : undefined);

/**
 * The component's content blocks as `{ thinking, body }`, or `undefined` when it has no container to read
 * (a host that is not Pi's: the original `render` is the body then). Pi puts one `Spacer` before each
 * visible block and wraps every thinking run in a `MouseRegion`, so a spacer travels with the block that
 * follows it and a thinking run leaves the card.
 */
function splitContent(self) {
	const children = asObject(asObject(self).contentContainer).children;
	if (!Array.isArray(children)) return undefined;
	const thinking = [];
	const body = [];
	let spacers = [];
	for (const child of children) {
		if (className(child) === 'Spacer') {
			spacers.push(child);
			continue;
		}
		(className(child) === 'MouseRegion' ? thinking : body).push(...spacers, child);
		spacers = [];
	}
	return { thinking, body };
}

/** The rows of some blocks at one width, in order, as the host's `Container` joins them; never throws. */
function blockRows(blocks, width) {
	try {
		const rows = blocks.flatMap((block) => block.render(width));
		return rows.every((row) => typeof row === 'string') ? rows : undefined;
	} catch {
		return undefined;
	}
}

/**
 * One row with the OSC 133 markers Pi prefixed on it removed. Only the three markers of this
 * component's own zone are consumed, from the front, and a row that carried none comes back
 * exactly as it went in.
 */
function stripZoneMarkers(row) {
	let out = row;
	for (;;) {
		const marker = [OSC133_ZONE_START, OSC133_ZONE_END, OSC133_ZONE_FINAL].find((candidate) => out.startsWith(candidate));
		if (marker === undefined) return out;
		out = out.slice(marker.length);
	}
}

/** One row as its visible text: the escapes it carries are not characters. */
const isBlankRow = (row) => plainOf(row).trim() === '';

/**
 * The rows of the answer as the card's body, or `undefined` when there is no body to draw: the answer's
 * own blocks (`split.body`) are rendered at the frame's INNER width — or, for a component with no
 * container to read, the ORIGINAL `render` is — Pi's zone markers leave the rows it put them on, and the
 * leading blank row its `Spacer` adds is dropped (the frame brings its own spacing). A renderer that
 * throws, answers no row, or answers something that is not rows is no body at all.
 */
function answerRows(self, original, inner, split) {
	let drawn;
	try {
		drawn = split === undefined ? original.call(self, cardInnerWidth(inner)) : blockRows(split.body, cardInnerWidth(inner));
	} catch {
		return undefined;
	}
	if (!Array.isArray(drawn) || drawn.length === 0) return undefined;
	const rows = drawn.filter((row) => typeof row === 'string');
	if (rows.length === 0) return undefined;
	const unmared = rows.map((row, index) => (index === 0 || index === rows.length - 1 ? stripZoneMarkers(row) : row));
	const body = unmared.length > 0 && isBlankRow(unmared[0]) ? unmared.slice(1) : unmared;
	return body.length > 0 ? body : undefined;
}

/**
 * One component's card parts for one draw — `{ head, body, bottom }`, the shape `floatRows`
 * renders — or `undefined` when the body draws no row at all.
 */
function cardParts(self, original, inner, paint, metrics, facts, split) {
	const rows = answerRows(self, original, inner, split);
	if (rows === undefined) return undefined;
	const subtitle = headingSubtitle(self, facts);
	const card = subtitle === undefined ? IDENTITY : { ...IDENTITY, subtitle };
	return {
		head: cardTopRows(card, paint, inner, undefined, metrics),
		// The body is never clipped: an answer is not a preview, so every row is drawn.
		body: cardPaintedRows(rows, IDENTITY.tone, paint, inner, { expanded: true }, metrics),
		// No content rides the closing rule: the answer's clock and stats belong to the heading.
		bottom: cardBottom(IDENTITY.tone, paint, inner, undefined, metrics),
	};
}

/**
 * The card's rows with Pi's zone markers, written exactly as `AssistantMessageComponent.render`
 * writes them (`first = START + first`, `last = END + FINAL + last`, one row above the frame keeps
 * the separation the component's own blank row gave). A row list that already carries the markers
 * is handed back untouched, so a second pass can never write a second copy, and an empty list stays
 * empty. The markers are zero-width escapes added to rows that are already composed, so no width
 * and no measurement changes.
 */
function zoneRows(rows) {
	if (!Array.isArray(rows) || rows.length === 0) return rows;
	if (rows[0].startsWith(OSC133_ZONE_START) || rows.at(-1).startsWith(OSC133_ZONE_CLOSE)) return rows;
	const zoned = [...rows];
	zoned[0] = OSC133_ZONE_START + zoned[0];
	zoned[zoned.length - 1] = OSC133_ZONE_CLOSE + zoned[zoned.length - 1];
	return zoned;
}

/**
 * The rows one paint answers: the host's own rows for every answer but a final one, the card for it.
 * `rows` is exactly what the original `render` returned, so every refusal is byte for byte (S5).
 */
function paintAnswer(self, rows, width, seams, original) {
	if (!Array.isArray(rows) || rows.length === 0) return rows;
	// Only a FINISHED final answer is a card (see the header): a component of any other shape — still
	// streaming, a tool call, an aborted or failed end, no text, no boolean field at all — is answered
	// natively, and whether the message is persisted or live makes no difference.
	if (!isFinishedAnswer(self)) return rows;
	if (typeof original !== 'function') return rows;
	if (!cardMessageOn()) return rows;
	const target = Math.max(0, Math.floor(Number.isFinite(width) ? width : 0));
	if (target < MIN_PAINT_WIDTH) return rows;
	const metrics = readMetrics(seams.metrics);
	if (metrics === undefined) return rows;
	// The theme is read before the body: a theme switched while the answer is on screen paints
	// the next frame with the new one.
	const paint = themeFor(readTheme(seams.theme), PLAIN_THEME);
	// The history decides the last two rules (a later assistant message, a background agent still
	// running) and supplies the heading's stats; no seam keeps the component-level rules only.
	const entries = readEntries(seams.entries);
	const facts = entries === undefined ? undefined : factsFor(self, entries);
	if (facts !== undefined && !facts.final) return rows;
	try {
		// Thinking is not the answer: Pi's own rows for it stay above the frame, at the full width.
		const split = splitContent(self);
		const thinking = split === undefined || split.thinking.length === 0 ? [] : blockRows(split.thinking, target);
		if (thinking === undefined) return rows;
		const drawn = floatRows(IDENTITY.tone, paint, target, (inner) => {
			const parts = cardParts(self, original, inner, paint, metrics, facts, split);
			// A body that draws nothing is no card: the host's own rows are the honest answer,
			// and the throw below is how that leaves `floatRows` untouched.
			if (parts === undefined) throw new TypeError('the answer drew no row');
			return parts;
		}, IDENTITY.railRole);
		if (!Array.isArray(drawn) || drawn.length === 0) return rows;
		// The one blank row above the frame: Pi's own `Spacer` row kept the separation from the
		// previous block (or from the thinking above), and that row is not part of the card's body.
		return zoneRows([...thinking, '', ...drawn]);
	} catch {
		return rows;
	}
}

/**
 * `installAssistantMessageCard({ component, metrics, theme, entries })` — wrap the class's `render`
 * once per process and answer through the seams given now. `entries` is the session-history seam:
 * the extension fills it from the CURRENT session's `ctx.sessionManager.getEntries()`, and an
 * absent, throwing or non-array answer is "no stats" and never an error.
 */
function installAssistantMessageCard(options) {
	const opts = asObject(options);
	const seams = { metrics: opts.metrics, theme: opts.theme, entries: opts.entries };
	return shim.install(opts.component, (self, rows, width, original) => paintAnswer(self, rows, width, seams, original));
}

/** Restore every prototype this card wrapped, byte for byte, and forget the live logic. */
const uninstallAssistantMessageCard = () => shim.uninstall();

module.exports = {
	IDENTITY,
	answerFacts,
	formatDuration,
	installAssistantMessageCard,
	paintAnswer,
	turnStats,
	uninstallAssistantMessageCard,
};
