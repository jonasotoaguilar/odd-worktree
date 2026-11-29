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
const TAG2 = '[tasks #4 - claim 1700000000000-abcdef12]';
const task = { id: 3, title: 'Fix login', description: 'It fails on Safari.', startedAt: T0, sessionId: OWNER };
const boardWith = (overrides = {}) => ({
  rev: 1,
  nextId: 4,
  tasks: [{ id: 3, title: 'Fix login', status: 'in_progress', sessionId: OWNER, startedAt: T0, ...overrides }],
});
// Two current claims of this session, so a text can hold more than one VALID block.
const boardTwo = () => ({
  rev: 1,
  nextId: 6,
  tasks: [
    { id: 3, title: 'Fix login', status: 'in_progress', sessionId: OWNER, startedAt: T0 },
    { id: 4, title: 'Fix logout', status: 'in_progress', sessionId: OWNER, startedAt: T0 },
  ],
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

test('a restored text is split into blocks at every claim-tag line, never inside a line', () => {
  const text = `my prose\n\n${TAG}\n\nbody one\n\n${TAG2}\n\nbody two\nand a tail`;
  const blocks = claims.claimBlocks(text);
  assert.deepEqual(blocks.map((block) => (block.parsed === null ? 'text' : block.parsed.tag)), ['text', TAG, TAG2]);
  assert.equal(blocks[0].text, 'my prose\n');
  assert.equal(blocks[1].text, `${TAG}\n\nbody one\n`);
  assert.equal(blocks[2].text, `${TAG2}\n\nbody two\nand a tail`);
  // A tag-looking string inside a line starts nothing, and the cheap check agrees.
  assert.deepEqual(claims.claimBlocks(`see ${TAG}\n\nbody`).map((block) => block.parsed), [null]);
  assert.equal(claims.hasClaimTag(`see ${TAG}`), false);
  assert.equal(claims.hasClaimTag(`prose\n${TAG}`), true);
  assert.equal(claims.hasClaimTag('my own message'), false);
});

test('only the refused block is dropped: prose, the valid claim and the tail keep their order', () => {
  const current = claims.taggedPrompt(task);
  const stale = `[tasks #4 - claim ${T0}-abcdef12]\n\nold body`;
  const verdict = claims.claimTextVerdict({ text: `my prose\n\n${stale}\n\n${current}\n\nafterward`, board: boardWith(), sessionId: OWNER });
  assert.equal(verdict.action, 'transform');
  assert.equal(verdict.text, `my prose\n${current}\n\nafterward`);
  assert.deepEqual(verdict.notice, {
    text: 'tasks: #4 is no longer in progress under this session, so the text was not sent', level: 'warning',
  });
});

test('personal prose placed first cannot smuggle an invalid tagged body past the check', () => {
  const stale = `[tasks #4 - claim ${T0}-abcdef12]\n\nold body`;
  const verdict = claims.claimTextVerdict({ text: `my own notes\n\n${stale}`, board: boardWith(), sessionId: OWNER });
  assert.equal(verdict.action, 'transform');
  assert.equal(verdict.text, 'my own notes');
  assert.match(verdict.notice.text, /^tasks: #4 is no longer in progress under this session/);
});

test('an all-valid text passes untouched, and one claim is still delivered only once', () => {
  const text = `${TAG}\n\nbody three\n\n${TAG2}\n\nbody four`;
  assert.deepEqual(claims.claimTextVerdict({ text, board: boardTwo(), sessionId: OWNER }), { action: 'continue' });
  // The host handing the same text back is not a second task: every block was already
  // delivered, so nothing is left of it.
  const again = claims.claimTextVerdict({ text, board: boardTwo(), sessionId: OWNER });
  assert.equal(again.action, 'handled');
  assert.equal(again.notice.text, 'tasks: #3 was already sent to the agent, so it was not sent again; #4 was already sent to the agent, so it was not sent again');
});

test('a text of refused blocks only is handled, with ONE warning naming each card', () => {
  const one = `[tasks #4 - claim ${T0}-abcdef12]\n\na`;
  const two = `[tasks #5 - claim ${T0}-abcdef12]\n\nb`;
  const verdict = claims.claimTextVerdict({ text: `${one}\n\n${two}`, board: boardWith(), sessionId: OWNER });
  assert.equal(verdict.action, 'handled');
  assert.equal(
    verdict.notice.text,
    'tasks: #4 is no longer in progress under this session, so the text was not sent; #5 is no longer in progress under this session, so the text was not sent',
  );
  assert.equal(verdict.notice.level, 'warning');
  assert.equal(verdict.text, undefined);
});

test('a tab-expanded body travels untouched, and a dropped block leaves no blank lines behind', () => {
  const first = `${TAG}\n\nIt fails\t\ton Safari.`;
  assert.deepEqual(claims.claimTextVerdict({ text: first, board: boardTwo(), sessionId: OWNER }), { action: 'continue' });
  // A second card, still waiting: its own tab-expanded body survives a dropped block.
  const kept = `${TAG2}\n\nIt passes\t\teverywhere.`;
  const stale = `[tasks #5 - claim ${T0}-abcdef12]\n\nold\t\tbody`;
  const verdict = claims.claimTextVerdict({ text: `prose\n\n${stale}\n\n${kept}`, board: boardTwo(), sessionId: OWNER });
  assert.equal(verdict.action, 'transform');
  assert.equal(verdict.text, `prose\n${kept}`);
});

test('an unreadable journal fails closed for tagged blocks only, and untagged text always passes', () => {
  const text = `my prose\n\n${claims.taggedPrompt(task)}`;
  const verdict = claims.claimTextVerdict({ text, board: null, sessionId: OWNER, cause: 'the tasks board is damaged' });
  assert.equal(verdict.action, 'transform');
  assert.equal(verdict.text, 'my prose');
  assert.equal(verdict.notice.text, 'tasks: the tasks board is damaged, so the text was not sent');
  assert.deepEqual(claims.claimTextVerdict({ text: 'my own message', board: null, sessionId: OWNER, cause: 'boom' }), { action: 'continue' });
});
