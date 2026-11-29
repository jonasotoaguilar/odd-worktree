'use strict';
// tasks-board D22 (T10, verification round 13): `lib/tasks-claim-tag.js` — the one tag a
// board prompt carries, and the verdict taken when that text is CONSUMED.
//
// Contract under test: the tag is ONE ASCII first line naming the claim, followed by a
// blank line and the fresh text; the parser reads it only at the very start of the
// message, so a tag quoted in prose, in a code fence, after another line or in the middle
// of a line is somebody's text and is never the board's business; and the verdict allows
// a tagged text only while the card is in progress under THIS session with the tag's own
// start, swallows a repeated delivery of the same claim, and fails CLOSED when the journal
// cannot be read. Nothing here splits, trims or rewrites a text: there is no `transform`
// verdict left, because the hook decides one whole message and either lets it pass or
// swallows it.

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const claims = require('../lib/tasks-claim-tag.js');

const T0 = 1_700_000_000_000;
const OWNER = 'abcdef12-3456-7890-abcd-ef1234567890';
const TAG = '[tasks #3 - claim 1700000000000-abcdef12]';
const TAG2 = '[tasks #4 - claim 1700000000000-abcdef12]';
const task = { id: 3, title: 'Fix login', description: 'It fails on Safari.', startedAt: T0, sessionId: OWNER };
const boardWith = (overrides = {}) => ({
  rev: 1,
  nextId: 4,
  tasks: [{ id: 3, title: 'Fix login', status: 'in_progress', sessionId: OWNER, startedAt: T0, ...overrides }],
});
beforeEach(() => claims.resetClaims());

test('one ASCII tag line names the claim, then a blank line, then the fresh text', () => {
  const tagged = claims.taggedPrompt(task);
  const [tag, blank, ...body] = tagged.split('\n');
  assert.equal(tag, TAG);
  assert.equal(blank, '');
  assert.equal(body.join('\n'), 'It fails on Safari.');
  assert.match(tag, /^[\x20-\x7e]+$/, 'the tag is plain ASCII');
});

test('a task without a description is tagged too, and sends its title', () => {
  assert.equal(claims.taggedPrompt({ ...task, description: '' }), `${TAG}\n\nFix login`);
});

test('the tag round-trips and every edit below it is tolerated', () => {
  assert.deepEqual(claims.parseClaimTag(TAG), { tag: TAG, id: 3, startedAt: T0, ownerPrefix: 'abcdef12' });
  // The host joins a restored queue with whatever the editor already held, so the body
  // is not the board's text any more; the claim still is.
  for (const text of [
    `${TAG}\n\nIt fails on Safari.`,
    `${TAG}\n\nIt fails\t\t on Safari, and I added this.`,
    `${TAG}\n\nrewritten entirely\n\nwith more lines`,
    `${TAG}\n\n`,
    TAG,
  ]) {
    assert.equal(claims.parseClaimTag(text).tag, TAG, JSON.stringify(text));
  }
});

test('a look-alike that is not the very first characters is not a claim', () => {
  for (const text of [
    '',
    'Fix login',
    `\n${TAG}\n\nbody`,
    ` ${TAG}\n\nbody`,
    `see ${TAG} for the claim`,
    `> ${TAG}`,
    '[tasks #3] Fix login',
    '[tasks #3 - claim]',
    '[tasks #3 - claim 1700000000000-]',
    '[tasks #x - claim 1700000000000-abcdef12]',
    '[tasks #3 : claim 1700000000000-abcdef12]',
  ]) {
    assert.equal(claims.parseClaimTag(text), null, JSON.stringify(text));
  }
});

test('the verdict delivers a current claim exactly once', () => {
  const text = claims.taggedPrompt(task);
  const opts = { text, board: boardWith(), sessionId: OWNER };
  assert.deepEqual(claims.claimVerdict(opts), { action: 'deliver', tag: TAG });
  // The host can hand the same text back (a dequeued follow-up restored into the editor
  // and submitted again): the claim already reached the agent, so it must not reach it twice.
  const again = claims.claimVerdict(opts);
  assert.equal(again.action, 'swallow');
  assert.match(again.notice.text, /^tasks: #3 was already sent to the agent/);
  assert.equal(again.notice.level, 'warning');
});

test('the verdict swallows a claim that is no longer the card\'s own, and names the card', () => {
  const text = claims.taggedPrompt(task);
  const cases = {
    'no such card': { board: { rev: 1, nextId: 9, tasks: [] } },
    done: { board: boardWith({ status: 'done' }) },
    backlog: { board: boardWith({ status: 'backlog', sessionId: null, startedAt: null }) },
    'another session': { board: boardWith({ sessionId: 'other-session' }) },
    'a later claim of the same session': { board: boardWith({ startedAt: T0 + 1 }) },
    'no session at all': { board: boardWith({ sessionId: null }) },
    'the same text submitted by another session': { board: boardWith(), sessionId: 'a-different-session' },
  };
  for (const [name, overrides] of Object.entries(cases)) {
    claims.resetClaims();
    const verdict = claims.claimVerdict({ text, sessionId: OWNER, ...overrides });
    assert.equal(verdict.action, 'swallow', name);
    assert.equal(verdict.notice.text, 'tasks: #3 is no longer in progress under this session, so the text was not sent', name);
    assert.equal(verdict.notice.level, 'warning', name);
  }
});

test('untagged text, an unparsable tag and a tag in the middle are never touched', () => {
  for (const text of ['Fix login', `hello ${TAG}`, '[tasks #3] Fix login', '[tasks #3 - claim]']) {
    const verdict = claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER });
    assert.deepEqual(verdict, { action: 'ignore' }, JSON.stringify(text));
    // Nothing was recorded, so the same text is untouched next time too.
    assert.deepEqual(claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER }), { action: 'ignore' });
  }
});

test('an unreadable journal fails CLOSED with the cause, and only for a tagged text', () => {
  const text = claims.taggedPrompt(task);
  const verdict = claims.claimVerdict({ text, board: null, sessionId: OWNER, cause: 'the tasks board does not end with a newline' });
  assert.equal(verdict.action, 'swallow');
  assert.equal(verdict.notice.text, 'tasks: the tasks board does not end with a newline, so the text was not sent');
  assert.equal(verdict.notice.level, 'warning');
  assert.deepEqual(claims.claimVerdict({ text: 'Fix login', board: null, sessionId: OWNER, cause: 'boom' }), { action: 'ignore' });
  // Without a cause the verdict still fails closed, with a reading of its own.
  assert.match(claims.claimVerdict({ text, board: null, sessionId: OWNER }).notice.text, /cannot be read/);
});

test('a claim leaves its record only when the card leaves in progress or is deleted', () => {
  const text = claims.taggedPrompt(task);
  assert.equal(claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER }).action, 'deliver');
  // OBSERVING the card leave is not the card leaving: the record stays, so the observer
  // cannot make the very same claim deliverable again while the card is still that claim's.
  assert.equal(claims.claimVerdict({ text, board: boardWith({ status: 'backlog', sessionId: null, startedAt: null }), sessionId: OWNER }).action, 'swallow');
  assert.equal(claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER }).action, 'swallow');
  // The process that returned the card (`settleClaim`) or deleted it is what forgets.
  claims.forgetClaim(3);
  assert.equal(claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER }).action, 'deliver');
});

test('a stale older tag never erases the current claim\'s delivery (verification round 15)', () => {
  const current = claims.taggedPrompt(task);
  const older = claims.taggedPrompt({ ...task, startedAt: T0 - 1 });
  const opts = { board: boardWith(), sessionId: OWNER };
  // The current tag reaches the agent once.
  assert.equal(claims.claimVerdict({ text: current, ...opts }).action, 'deliver');
  // An older tag of the same card arrives afterwards: it is not the card's claim, so it is
  // swallowed — and it must leave the CURRENT claim's record alone.
  const stale = claims.claimVerdict({ text: older, ...opts });
  assert.equal(stale.action, 'swallow');
  assert.equal(stale.notice.text, 'tasks: #3 is no longer in progress under this session, so the text was not sent');
  // Therefore the current tag cannot reach the agent a second time.
  const again = claims.claimVerdict({ text: current, ...opts });
  assert.equal(again.action, 'swallow');
  assert.equal(again.notice.text, 'tasks: #3 was already sent to the agent, so it was not sent again');
});

test('only a tag at the very start of the text is the board\'s: a quoted one is prose', () => {
  const quoted = `\`\`\`\n${TAG}\n\`\`\`\nDo not run it.`;
  const cases = [
    quoted,
    `Here is the old claim:\n\n${TAG}\n\nDo not run it.`,
    `Do not run it. ${TAG}`,
    `my prose\n\n${TAG}\n\nbody`,
    `see ${TAG} for the claim`,
    `> ${TAG}`,
    `- ${TAG}\n\nbody`,
  ];
  for (const text of cases) {
    assert.equal(claims.startsWithClaimTag(text), false, JSON.stringify(text));
    assert.deepEqual(claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER }), { action: 'ignore' }, JSON.stringify(text));
    // Untagged prose is never read, so an unreadable journal cannot touch it either.
    assert.deepEqual(
      claims.claimVerdict({ text, board: null, sessionId: OWNER, cause: 'boom' }),
      { action: 'ignore' },
      JSON.stringify(text),
    );
  }
  // The one shape that IS the board's: the tag at position 0, with nothing before it.
  assert.equal(claims.startsWithClaimTag(`${TAG}\n\nbody`), true);
  assert.equal(claims.startsWithClaimTag(TAG), true);
});

test('a tag-prefixed text is judged whole: a fenced tag in its body and its blank lines are its own', () => {
  const text = `${TAG}\n\nsee this line:\n\n\`\`\`\n${TAG2}\n\`\`\`\nDo not run it.\n\n\n`;
  assert.equal(claims.startsWithClaimTag(text), true);
  assert.deepEqual(claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER }), { action: 'deliver', tag: TAG });
  // The text is never rewritten and never trimmed: a second delivery is swallowed whole.
  const again = claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER });
  assert.equal(again.action, 'swallow');
  assert.equal(again.text, undefined, 'there is no transformed text to hand back');
  // Only the leading tag names a claim; the fenced one inside the body is body text.
  assert.equal(claims.parseClaimTag(text).tag, TAG);
});

test('the block splitter and its trimmer are gone: the hook decides one whole text', () => {
  for (const name of ['claimBlocks', 'claimTextVerdict', 'remainingText', 'hasClaimTag']) {
    assert.equal(claims[name], undefined, name);
  }
  for (const name of ['startsWithClaimTag', 'claimVerdict', 'taggedPrompt', 'parseClaimTag', 'forgetClaim', 'resetClaims']) {
    assert.equal(typeof claims[name], 'function', name);
  }
});
