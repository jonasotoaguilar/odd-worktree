'use strict';
// tasks-board D19 (T10, verification round 13): `lib/tasks-claim-tag.js` — the one tag
// every board prompt carries, and the verdict taken when that text is CONSUMED.
//
// Contract under test: the tag is ONE ASCII first line naming the claim, followed by a
// blank line and the fresh text; the parser reads it only at the very start of the
// message and tolerates any edit BELOW it, so a tag quoted later is somebody's prose;
// and the verdict allows a tagged text only while the card is in progress under THIS
// session with the tag's own start, swallows a repeated delivery of the same claim, and
// fails CLOSED when the journal cannot be read.

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const claims = require('../lib/tasks-claim-tag.js');

const T0 = 1_700_000_000_000;
const OWNER = 'abcdef12-3456-7890-abcd-ef1234567890';
const TAG = '[tasks #3 - claim 1700000000000-abcdef12]';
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

test('a claim that leaves the card drops its entry, so the next claim starts clean', () => {
  const text = claims.taggedPrompt(task);
  assert.equal(claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER }).action, 'deliver');
  // The card returns to backlog and later takes the very same start (the same
  // millisecond): the old delivery must not swallow the new claim.
  assert.equal(claims.claimVerdict({ text, board: boardWith({ status: 'backlog', sessionId: null, startedAt: null }), sessionId: OWNER }).action, 'swallow');
  assert.equal(claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER }).action, 'deliver');
  claims.forgetClaim(3);
  assert.equal(claims.claimVerdict({ text, board: boardWith(), sessionId: OWNER }).action, 'deliver');
});
