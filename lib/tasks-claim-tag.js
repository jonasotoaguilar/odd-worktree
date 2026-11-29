'use strict';
// tasks-board D19 (T10, verification round 13): the claim tag, and the verdict taken when
// the text that carries it is CONSUMED.
//
// Every prompt the board dispatches begins with ONE ASCII tag line naming the claim it
// was produced for — `[tasks #3 - claim 1700000000000-abcdef12]`, the task id, the start
// of the claim and the first 8 characters of the owner session — then a blank line and
// the fresh text. The text can be handed BACK to the person by the host (a queued
// follow-up restored into the editor, a draft, a resumed sender), and no rule can prevent
// that. What the board can decide is whether the claim the text was produced for is still
// the claim the journal holds, and it decides that at the moment the text is consumed
// (`input`), not when it is produced. This half does NOT cover the host's own queue: it
// drains a follow-up with no `input` event, which is what the queue marker of
// `lib/tasks-controller.js` guards (D20).
//
// Nothing is tracked on the way out and the tag carries no authority: the journal is what
// says who owns the card and since when, and the hook reads it again. No TEXT is tracked
// either: this module only formats the tag, reads it back (first line, very start, nothing
// else) and keeps the per-process memory of which tags already reached the agent, so one
// claim cannot arrive twice.

const board = require('./tasks-board.js');

const HINT = '[tasks #';
const TAG = /^\[tasks #(\d+) - claim (\d+)-([A-Za-z0-9_-]+)\]/;
const OWNER_PREFIX_LENGTH = 8;

// The claim a task carries now: its id, the instant it was started and the session that
// started it. `startedAt` is what makes it a CLAIM and not just an owner: a re-send takes
// a new one, so an older text can never pass for the newer claim.
function formatClaimTag(task) {
  const sessionId = task && typeof task.sessionId === 'string' ? task.sessionId : '';
  return `${HINT}${task.id} - claim ${task.startedAt}-${sessionId.slice(0, OWNER_PREFIX_LENGTH)}]`;
}

// What the board dispatches: the tag, a blank line, then the fresh text.
function taggedPrompt(task) {
  return `${formatClaimTag(task)}\n\n${board.agentPrompt(task)}`;
}

// The claim a text was produced for, or null. Only the VERY FIRST characters count: a tag
// quoted later is somebody's prose, and text below the tag is never read, so the person
// (or the host) may edit the body freely.
function parseClaimTag(text) {
  const first = String(text === undefined || text === null ? '' : text).split('\n', 1)[0];
  const match = TAG.exec(first);
  if (match === null) return null;
  return { tag: match[0], id: Number(match[1]), startedAt: Number(match[2]), ownerPrefix: match[3] };
}

// The tags this process has already handed to the agent, keyed by the tag itself: a second
// delivery of the SAME claim is the host giving the text back, never a second task.
const delivered = new Set();

function resetClaims() {
  delivered.clear();
}

// A card that left in progress takes its claim with it, so the next claim of the same card
// (which may start in the very same millisecond) is not swallowed as a repeat.
function forgetClaim(taskId) {
  for (const tag of [...delivered]) {
    const parsed = parseClaimTag(tag);
    if (parsed !== null && parsed.id === taskId) delivered.delete(tag);
  }
}

// The one decision the board makes about a consumed text.
//
//   { action: 'ignore' }                      untagged, or a tag that does not parse: not
//                                             the board's text, so it is never touched.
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
    && task.startedAt === parsed.startedAt;
  if (!current) {
    forgetClaim(parsed.id);
    return {
      action: 'swallow',
      tag: parsed.tag,
      notice: { text: `tasks: #${parsed.id} is no longer in progress under this session, so the text was not sent`, level: 'warning' },
    };
  }
  if (delivered.has(parsed.tag)) {
    return {
      action: 'swallow',
      tag: parsed.tag,
      notice: { text: `tasks: #${parsed.id} was already sent to the agent, so it was not sent again`, level: 'warning' },
    };
  }
  delivered.add(parsed.tag);
  return { action: 'deliver', tag: parsed.tag };
}

module.exports = {
  claimVerdict, forgetClaim, formatClaimTag, parseClaimTag, resetClaims, taggedPrompt,
};
