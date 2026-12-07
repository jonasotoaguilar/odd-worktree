'use strict';
// tasks-board D22 (T10, verification round 13): `lib/tasks/tasks-claim-tag.ts` — the one tag a
// board prompt carries, and the verdict taken when that text is CONSUMED.
//
// Contract under test: the tag is ONE ASCII first line naming the claim, followed by a
// blank line and the deep brief; the parser reads it only at the very start of the
// message, so a tag quoted in prose, in a code fence, after another line or in the middle
// of a line is somebody's text and is never the board's business; and the verdict allows
// a tagged text only while the card is in progress under THIS session with the tag's own
// start, swallows a repeated delivery of the same claim, and fails CLOSED when the journal
// cannot be read. Nothing here splits, trims or rewrites a text: there is no `transform`
// verdict left, because the hook decides one whole message and either lets it pass or
// swallows it.

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const claims = require('../../lib/tasks/tasks-claim-tag.ts');

const T0 = 1_700_000_000_000;
const OWNER = 'abcdef12-3456-7890-abcd-ef1234567890';
const TAG = '[tasks #3 - claim 1700000000000-abcdef12]';
const TAG2 = '[tasks #4 - claim 1700000000000-abcdef12]';
// The same claim in another spelling: a padded id and a padded `startedAt` parse to the
// same numbers, so they are the same claim, never a second one.
const ALIAS_TAG = '[tasks #03 - claim 01700000000000-abcdef12]';
const task = { id: 3, title: 'Fix login', description: 'It fails on Safari.', startedAt: T0, sessionId: OWNER };
const boardWith = (overrides = {}) => ({
  rev: 1,
  nextId: 4,
  tasks: [{ id: 3, title: 'Fix login', status: 'in_progress', sessionId: OWNER, startedAt: T0, ...overrides }],
});
beforeEach(() => claims.resetClaims());

// A fresh module instance, the way the shipped extension gets one: it drops this package's
// lib subtree from the require cache on every load, so `/reload` hands the hook a NEW set
// of module objects.
function freshModule() {
  const file = require.resolve('../../lib/tasks/tasks-claim-tag.ts');
  const cached = require.cache[file];
  delete require.cache[file];
  try {
    return require('../../lib/tasks/tasks-claim-tag.ts');
  } finally {
    if (cached !== undefined) require.cache[file] = cached;
  }
}

// S6/L1 and tasks-brief S3: the tag stays the very FIRST line, and the text below it is the
// deep brief — which carries both fields of the task, its title and its description, so a send
// never drops the name of a card that has a description and never sends the bare seed alone.
// The tag still parses back to the claim it was made for.
test('one ASCII tag line names the claim, then a blank line, then the deep brief that carries the task', () => {
  const tagged = claims.taggedPrompt(task);
  const [tag, blank, ...body] = tagged.split('\n');
  assert.equal(tag, TAG);
  assert.equal(blank, '');
  const text = body.join('\n');
  assert.ok(text.startsWith('Fix login\n\nIt fails on Safari.\n\n---\n\n'), text.slice(0, 120));
  assert.doesNotMatch(text, /# Proposal|#3\b|ISSUE #/, text.slice(0, 120));
  assert.match(text, /---\n\n\S/, 'the brief is what is dispatched, in whatever language is in effect');
  assert.match(tag, /^[\x20-\x7e]+$/, 'the tag is plain ASCII');
  assert.deepEqual(claims.parseClaimTag(tagged), { tag: TAG, id: 3, startedAt: T0, ownerPrefix: 'abcdef12' }, "the tag the prompt carries is still the board's own");
});

test('a task without a description is tagged too, and its brief carries the title alone', () => {
  const [tag, blank, ...body] = claims.taggedPrompt({ ...task, description: '' }).split('\n');
  assert.equal(tag, TAG);
  assert.equal(blank, '');
  const text = body.join('\n');
  assert.ok(text.startsWith('Fix login\n\n---\n\n'), text.slice(0, 120));
  assert.doesNotMatch(text, /# Proposal|#3\b|ISSUE #/);
  assert.doesNotMatch(text, /It fails on Safari\./);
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

test('one claim reached the agent once, whichever spelling the text carries (verification round 16)', () => {
  const canonical = claims.taggedPrompt(task);
  const alias = `${ALIAS_TAG}\n\nIt fails on Safari.`;
  const opts = { board: boardWith(), sessionId: OWNER };
  // The alias parses to the claim the journal holds, so it is not a second delivery.
  assert.deepEqual(claims.parseClaimTag(alias), { tag: ALIAS_TAG, id: 3, startedAt: T0, ownerPrefix: 'abcdef12' });
  assert.equal(claims.claimVerdict({ text: canonical, ...opts }).action, 'deliver');
  const repeat = claims.claimVerdict({ text: alias, ...opts });
  assert.equal(repeat.action, 'swallow');
  assert.equal(repeat.notice.text, 'tasks: #3 was already sent to the agent, so it was not sent again');
  // The other order is the same claim too: the alias is what reached the agent.
  claims.resetClaims();
  assert.equal(claims.claimVerdict({ text: alias, ...opts }).action, 'deliver');
  assert.equal(claims.claimVerdict({ text: canonical, ...opts }).action, 'swallow');
  // A stale tag still touches neither record, and the forget key is the parsed task id:
  // forgetting the claim forgets every spelling of it.
  const stale = claims.taggedPrompt({ ...task, startedAt: T0 - 1 });
  assert.equal(claims.claimVerdict({ text: stale, ...opts }).action, 'swallow');
  assert.equal(claims.claimVerdict({ text: canonical, ...opts }).action, 'swallow');
  claims.forgetClaim(3);
  assert.equal(claims.claimVerdict({ text: canonical, ...opts }).action, 'deliver');
});

test('the formatter writes the canonical spelling, never a padded one', () => {
  assert.equal(claims.formatClaimTag(task), TAG);
  assert.equal(claims.formatClaimTag({ ...task, id: '03', startedAt: '01700000000000' }), TAG);
});

test('the delivered record is a process global, so a freshly loaded module still knows the claim (verification round 16)', () => {
  const text = claims.taggedPrompt(task);
  const opts = { board: boardWith(), sessionId: OWNER };
  assert.equal(claims.claimVerdict({ text, ...opts }).action, 'deliver');
  // `/reload`: the extension drops this file from the require cache, so the hook runs a NEW
  // module instance. A module-local Set would be empty here and dispatch the claim twice.
  const reloaded = freshModule();
  assert.notEqual(reloaded, claims, 'the test needs a different module instance');
  const again = reloaded.claimVerdict({ text, ...opts });
  assert.equal(again.action, 'swallow');
  assert.equal(again.notice.text, 'tasks: #3 was already sent to the agent, so it was not sent again');
  // The test helper clears the SAME global, whichever instance calls it.
  reloaded.resetClaims();
  assert.equal(claims.claimVerdict({ text, ...opts }).action, 'deliver');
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

test('a tag naming ANOTHER owner prefix is never this session\'s claim', () => {
  // The prefix is part of the claim: a text whose tag says another session started it
  // is not what this session produced, even when the card is in progress under THIS one
  // and the id and start match. It is refused, and it never reaches the delivered record.
  const wrong = '[tasks #3 - claim 1700000000000-z9y8x7w6]';
  const verdict = claims.claimVerdict({ text: `${wrong}\n\nbody`, board: boardWith(), sessionId: OWNER });
  assert.equal(verdict.action, 'swallow');
  assert.match(verdict.notice.text, /no longer in progress under this session/);
  // After the genuine delivery, the same wrong-prefix text is still refused, not a second turn.
  assert.equal(claims.claimVerdict({ text: `${TAG}\n\nbody`, board: boardWith(), sessionId: OWNER }).action, 'deliver');
  assert.equal(claims.claimVerdict({ text: `${wrong}\n\nbody`, board: boardWith(), sessionId: OWNER }).action, 'swallow');
  assert.equal(claims.claimVerdict({ text: `${TAG}\n\nbody`, board: boardWith(), sessionId: OWNER }).action, 'swallow');
});
