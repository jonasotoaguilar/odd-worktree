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
// either: this module only formats the tag, reads it back and keeps the per-process memory
// of which tags already reached the agent, so one claim cannot arrive twice.
//
// A restored editor text is not always ONE prompt (D21): the host can hand back two queued
// prompts, or the person's own prose around them, in one text. So the text is read as
// BLOCKS split at every claim-tag line that starts a line; each tagged block is decided on
// its own, only the refused ones are dropped — with their bodies — and every untagged line
// travels through in its original order. A tag-looking string inside a line starts nothing, and the person's
// prose can therefore never smuggle an invalid tagged body past the check.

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
  return parseClaimLine(String(text === undefined || text === null ? '' : text).split('\n', 1)[0]);
}

function parseClaimLine(line) {
  const match = TAG.exec(String(line));
  if (match === null) return null;
  return { tag: match[0], id: Number(match[1]), startedAt: Number(match[2]), ownerPrefix: match[3] };
}

// The text as the blocks the hook decides on: a claim-tag line at the start of the text or
// right after a newline starts a tagged block that runs until the next tag line or the end
// of the text; everything else is plain text, kept in order. A tag inside a line is prose.
function claimBlocks(text) {
  const lines = String(text === undefined || text === null ? '' : text).split('\n');
  const blocks = [];
  let current = null;
  for (const line of lines) {
    const parsed = parseClaimLine(line);
    if (parsed === null) {
      if (current === null) current = { parsed: null, lines: [line] };
      else current.lines.push(line);
      continue;
    }
    if (current !== null) blocks.push(current);
    current = { parsed, lines: [line] };
  }
  if (current !== null) blocks.push(current);
  return blocks.map((block) => ({ parsed: block.parsed, text: block.lines.join('\n') }));
}

// Whether this text carries at least one tagged block. Cheap and side-effect free, so the
// hook never reads the journal for text the board did not produce.
function hasClaimTag(text) {
  return claimBlocks(text).some((block) => block.parsed !== null);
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

// The blank lines a dropped block leaves behind are not left in the person's text: the
// seam between two kept blocks closes up, and the whole text is trimmed at both ends.
function remainingText(blocks) {
  const out = [];
  let droppedSince = false;
  for (const block of blocks) {
    if (block.dropped === true) {
      droppedSince = true;
      continue;
    }
    const lines = block.text.split('\n');
    if (droppedSince) {
      while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
      while (lines.length > 0 && lines[0].trim() === '') lines.shift();
      droppedSince = false;
    }
    if (out.length === 0) while (lines.length > 0 && lines[0].trim() === '') lines.shift();
    out.push(...lines);
  }
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  return out.join('\n');
}

// A whole user text, decided block by block (D21). Every tagged block goes through the one
// verdict above; only the refused blocks are dropped (a block takes the lines of its body
// with it, up to the next tag or the end), and the refusals become ONE warning naming each
// card. Untagged text — the person's prose before the first tag, and every line a valid
// block carries — is never touched and keeps its order.
//
//   { action: 'continue' }                    nothing was dropped: the text is untouched.
//   { action: 'transform', text, notice }     something was dropped and text remains.
//   { action: 'handled', notice }             every block was dropped: nothing remains.
function claimTextVerdict(options) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const blocks = claimBlocks(opts.text);
  const notices = [];
  let dropped = 0;
  const decided = blocks.map((block) => {
    if (block.parsed === null) return block;
    const verdict = claimVerdict({ text: block.text, board: opts.board, sessionId: opts.sessionId, cause: opts.cause });
    if (verdict.action === 'deliver') return block;
    dropped += 1;
    if (verdict.notice) notices.push(verdict.notice);
    return { ...block, dropped: true };
  });
  if (dropped === 0) return { action: 'continue' };
  const notice = notices.length === 1
    ? notices[0]
    : {
      text: `tasks: ${notices.map((entry) => entry.text.replace(/^tasks: /, '')).join('; ')}`,
      level: 'warning',
    };
  if (dropped === blocks.length) return { action: 'handled', notice };
  return { action: 'transform', text: remainingText(decided), notice };
}

module.exports = {
  claimBlocks, claimTextVerdict, claimVerdict, forgetClaim, formatClaimTag, hasClaimTag,
  parseClaimTag, resetClaims, taggedPrompt,
};
