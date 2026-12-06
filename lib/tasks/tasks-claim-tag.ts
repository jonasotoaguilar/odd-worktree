'use strict';
// tasks-board D19/D22 (T10, verification round 13): the claim tag, and the verdict taken
// when the text that carries it is CONSUMED.
//
// Every prompt the board dispatches begins with ONE ASCII tag line naming the claim it
// was produced for — `[tasks #3 - claim 1700000000000-abcdef12]`, the task id, the start
// of the claim and the first 8 characters of the owner session — then a blank line and
// Once and since tasks-brief S3, what follows that blank line is the deep brief
// (`lib/tasks-brief.js`) — the card's own words wrapped in the one deep-brief instruction —
// and never the bare seed alone. A text the board produced can come BACK to the person (a
// restored draft, a resumed sender), and no rule prevents that. What the board decides is
// whether the claim the text was produced for is still the claim the journal holds, and it
// decides that at the moment the text is consumed (`input`), not when it is produced.
//
// The hook is MINIMAL (D22): it acts only on a text that STARTS with a tag — the tag at
// position 0 and nothing before it — and then it either lets the whole text pass or
// swallows the whole text. It never splits a message into blocks, never rewrites it,
// never trims a line and never returns a transformed text: a tag quoted inside prose, in
// a Markdown code fence, after an instruction or in the middle of a line is somebody
// else's text, and text the board did not produce is not the board's to touch.
//
// Nothing is tracked on the way out and the tag carries no authority: the journal is what
// says who owns the card and since when, and the hook reads it again. No TEXT is tracked
// either: this module only formats the tag, reads it back and keeps the per-process memory
// of which CLAIMS already reached the agent, so one claim cannot arrive twice — neither in
// another spelling of the same tag (`#01` for `#1`, a padded `startedAt`) nor after the
// host reloads this extension.

// tasks-brief S3: the text below the tag is the deep brief, not the card's bare title and
// description. The tag and its verdict do not change: only WHAT is dispatched under it does.
const brief = require('./tasks-brief.ts');

const HINT = '[tasks #';
const TAG = /^\[tasks #(\d+) - claim (\d+)-([A-Za-z0-9_-]+)\]/;
const OWNER_PREFIX_LENGTH = 8;

// One canonical decimal spelling for a number, so a tag never carries padding: `#01` and
// `#1` are one card, and the board writes the same tag for it every time.
function canonicalNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : String(value);
}

// The claim a task carries now: its id, the instant it was started and the session that
// started it. `startedAt` is what makes it a CLAIM and not just an owner: a re-send takes
// a new one, so an older text can never pass for the newer claim.
function formatClaimTag(task) {
  const sessionId = task && typeof task.sessionId === 'string' ? task.sessionId : '';
  return `${HINT}${canonicalNumber(task.id)} - claim ${canonicalNumber(task.startedAt)}-${sessionId.slice(0, OWNER_PREFIX_LENGTH)}]`;
}

// What the board dispatches: the tag, a blank line, then the deep brief — the card's own words
// wrapped in it (`lib/tasks-brief.js`), never the bare seed alone.
function taggedPrompt(task) {
  return `${formatClaimTag(task)}\n\n${brief.briefPrompt(task)}`;
}

// The claim a text was produced for, or null. Only the VERY FIRST characters count: a tag
// quoted later is somebody's prose, and text below the tag is never read, so the person
// (or the host) may edit the body freely.
function parseClaimTag(text) {
  return parseClaimLine(String(text === undefined || text === null ? '' : text).split('\n', 1)[0]);
}

function parseClaimLine(line) {
  const match = TAG.exec(String(line));
  if (match === null) return null;
  return { tag: match[0], id: Number(match[1]), startedAt: Number(match[2]), ownerPrefix: match[3] };
}

// The one cheap question the hook asks before it reads the journal: does this text BEGIN
// with a claim tag? Anything else — including a tag quoted after the first characters —
// is not the board's text and is never read, compared or rewritten.
function startsWithClaimTag(text) {
  return parseClaimTag(text) !== null;
}

// The claims this process has already handed to the agent. The record is keyed by the
// PARSED claim — a number id, a number `startedAt` and the owner prefix — and never by the
// tag text, because one claim has many spellings a text may carry (`#01` for `#1`, a padded
// `startedAt`) and all of them are the same delivery.
//
// It lives on `globalThis` under a process-wide symbol. The extension drops this package's
// lib modules from the require cache on every fresh load (its documented `/reload`
// semantics), so a module-local record would be a new empty Set after each reload and the
// same claim would reach the same session's agent twice. A process global is shared by
// every load of this module and is lost only when the whole process ends.
const DELIVERED_SYMBOL = Symbol.for('odd-worktree.tasks.claim-delivered');

function deliveredClaims() {
  const existing = globalThis[DELIVERED_SYMBOL];
  if (existing instanceof Set) return existing;
  const created = new Set();
  globalThis[DELIVERED_SYMBOL] = created;
  return created;
}

// One claim's record key, from its parsed values only.
function claimKey(claim) {
  return `${canonicalNumber(claim.id)}\u0000${canonicalNumber(claim.startedAt)}\u0000${claim.ownerPrefix}`;
}

function resetClaims() {
  deliveredClaims().clear();
}

// A card that left in progress takes its claim with it, so the next claim of the same card
// (which may start in the very same millisecond) is not swallowed as a repeat.
function forgetClaim(taskId) {
  const id = Number(taskId);
  const record = deliveredClaims();
  for (const key of [...record]) {
    if (Number(key.split('\u0000', 1)[0]) === id) record.delete(key);
  }
}

// The one decision the board makes about a consumed text.
//
//   { action: 'ignore' }                      not a tag at the very start, or a tag that
//                                             does not parse: not the board's text, so it
//                                             is never touched.
//   { action: 'deliver', tag }                the tag names the claim the journal holds for
//                                             this session, and it has not been delivered.
//   { action: 'swallow', tag, notice }        anything else. The journal is re-read here,
//                                             so a card deleted, returned, moved on or
//                                             re-owned between production and consumption
//                                             stops the text; an unreadable journal fails
//                                             CLOSED, because a wrong prompt is worse than
//                                             a missing one.
function claimVerdict(options) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const parsed = parseClaimTag(opts.text);
  if (parsed === null) return { action: 'ignore' };
  const folded = opts.board;
  if (folded === null || typeof folded !== 'object' || !Array.isArray(folded.tasks)) {
    const cause = typeof opts.cause === 'string' && opts.cause.trim() !== ''
      ? opts.cause.trim()
      : 'the tasks board cannot be read';
    return {
      action: 'swallow',
      tag: parsed.tag,
      notice: { text: `tasks: ${cause}, so the text was not sent`, level: 'warning' },
    };
  }
  const task = folded.tasks.find((entry) => entry !== null && typeof entry === 'object' && entry.id === parsed.id);
  const current = task !== undefined
    && task.status === 'in_progress'
    && typeof task.sessionId === 'string'
    && task.sessionId === opts.sessionId
    && task.startedAt === parsed.startedAt
    // The owner prefix is part of the claim: a tag that names another session did not
    // come from this one, so it is no claim of this session even when the id and start
    // match a card this session owns.
    && parsed.ownerPrefix === opts.sessionId.slice(0, OWNER_PREFIX_LENGTH);
  if (!current) {
    // A stale tag is refused WITHOUT touching the delivered record of the claim the card
    // holds now: an older text arriving after the current one must never make the current
    // text deliverable a second time. The record leaves only with the card itself
    // (`forgetClaim`, called when this process returns, moves or deletes it).
    return {
      action: 'swallow',
      tag: parsed.tag,
      notice: { text: `tasks: #${parsed.id} is no longer in progress under this session, so the text was not sent`, level: 'warning' },
    };
  }
  const key = claimKey(parsed);
  const record = deliveredClaims();
  if (record.has(key)) {
    return {
      action: 'swallow',
      tag: parsed.tag,
      notice: { text: `tasks: #${parsed.id} was already sent to the agent, so it was not sent again`, level: 'warning' },
    };
  }
  record.add(key);
  return { action: 'deliver', tag: parsed.tag };
}

module.exports = {
  claimVerdict, forgetClaim, formatClaimTag, parseClaimTag, resetClaims, startsWithClaimTag, taggedPrompt,
};
