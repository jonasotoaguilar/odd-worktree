'use strict';
// tasks-brief T3 (S3-S6): `lib/tasks-brief.js` — what the board DISPATCHES when a task is sent.
//
// Contract under test, as the text itself: the task's own words travel VERBATIM under a heading
// that names the card, the brief orders the exploration to be DELEGATED to the read-only
// explorer as the first action instead of done inline, it carries Felix Rieseberg's four
// "Depth" questions, and it closes by settling the open questions with the person and writing the
// deeper version as an ODD document to implement — never as a rewritten task. The card's issue is
// ONE marker in the heading, ` (ISSUE #<n>)`, and nothing else: the prompt names no board, no card
// and no column, because the session that receives it knows none. Nothing here renders: the brief
// is read by a model.
//
// The theory this pins lives in `pi-better` (`/home/jona/dev/upstream/pi-better`): its `helper.md`
// is the read-only helper's instruction and its README names the "Depth" prompt.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const brief = require('../lib/tasks-brief.js');

const task = (overrides = {}) => ({
  id: 12,
  title: 'Fix login',
  description: 'It fails on Safari.',
  issue: null,
  ...overrides,
});

describe('the deep brief a send dispatches', () => {
  test('the task\'s own words are the seed, verbatim, under a heading that names the card (S3)', () => {
    const text = brief.briefPrompt(task());
    const lines = text.split('\n');
    assert.equal(lines[0], '# Proposal #12 · Fix login');
    assert.equal(lines[1], '');
    assert.equal(lines[2], 'It fails on Safari.', 'the description is untouched, right under the heading');
    // The card's own number is in the brief, so the agent can reference the card in its work.
    assert.match(text, /# Proposal #12/u);
    // A task with no description still carries its title and its heading.
    const bare = brief.briefPrompt(task({ description: '' }));
    assert.ok(bare.startsWith('# Proposal #12 · Fix login\n'), bare.slice(0, 80));
    assert.doesNotMatch(bare, /It fails on Safari/);
  });

  test('the exploration is DELEGATED to the read-only explorer, first, and never done inline (S4)', () => {
    const text = brief.briefPrompt(task());
    const delegate = text.slice(text.indexOf('## Delegate the exploration first'));
    assert.ok(delegate.length > 0, 'the brief has no delegation section');
    assert.match(delegate, /Your FIRST action is\s+one `subagent_run` in background mode/);
    assert.match(delegate, /read-only explorer subagent/);
    assert.match(delegate, /`gentle-ai-explore`/);
    assert.match(delegate, /`explore` agent/, 'the name the receiving session may use for it');
    // The instruction rules inline exploration out in so many words: the person asked for an
    // order, not a suggestion.
    assert.match(delegate, /Do not explore this yourself: not one read, not one grep, not one search\./);
    // The delegation comes BEFORE the questions and before the work is rewritten.
    assert.ok(text.indexOf('## Delegate the exploration first') < text.indexOf('## What the exploration must answer'));
    assert.ok(text.indexOf('## Delegate the exploration first') < text.indexOf('## Then'));
  });

  test('it carries the four Depth questions, answered from the repository (S5)', () => {
    const text = brief.briefPrompt(task());
    assert.match(text, /## What the exploration must answer, from the repository itself/);
    // (1) the deeper version, never a bigger one; (2) the rawest material; (3) the methods and
    // tools; (4) a check that does not come from the agent or the person.
    assert.match(text, /1\. What a top professional in this field would do here that this proposal does not ask for\./);
    assert.match(text, /2\. The rawest material they would start from/);
    assert.match(text, /`path:line` evidence/);
    assert.match(text, /3\. The specific methods and tools they would use, named as this repository names them\./);
    assert.match(text, /4\. What, other than you or me, would show the result is right/);
  });

  test('the card\'s issue is ONE marker in the heading, and nothing more (S6)', () => {
    const text = brief.briefPrompt(task({ issue: 77 }));
    assert.equal(text.split('\n')[0], '# Proposal #12 · Fix login (ISSUE #77)');
    // No issue section, no read of the issue and no issue to create: the marker is the whole
    // issue contract of the prompt, and the prompt names no board state either.
    assert.doesNotMatch(text, /## The issue/);
    assert.doesNotMatch(text, /gh issue (view|create)/);
    assert.doesNotMatch(text, /board|kanban|popup|the card\b|in progress/i, 'the brief names no board state');
    // A card without an issue carries no marker at all.
    const none = brief.briefPrompt(task());
    assert.equal(none.split('\n')[0], '# Proposal #12 · Fix login');
    assert.doesNotMatch(none, /ISSUE #/);
  });

  test('an issue the board cannot trust is no marker at all (S6)', () => {
    for (const issue of [0, -3, 1.5, '77', undefined, null, NaN]) {
      const text = brief.briefPrompt(task({ issue }));
      assert.equal(text.split('\n')[0], '# Proposal #12 · Fix login', JSON.stringify(issue));
    }
  });

  test('it closes at the ODD document, after the questions are settled, never at a rewrite (S6)', () => {
    const text = brief.briefPrompt(task({ issue: 77 }));
    assert.match(text, /## Then/);
    assert.match(text, /Settle the open questions the exploration raised with me\./);
    assert.match(text, /write the ODD\s+document of this proposal/);
    assert.match(text, /`odd\/tasks\/<name>\.md`/);
    assert.match(text, /start working on it/);
    // Nothing asks for an issue, nothing rewrites the seed and no plan is spelled out: a session
    // that reads ODD knows how one is worked, and the text never calls the proposal a task.
    assert.doesNotMatch(text, /gh issue create|Rewrite this task as the deeper version/);
    assert.doesNotMatch(text, /task by task/, 'how an ODD is worked is not this prompt\'s business');
    assert.doesNotMatch(text, /\btask\b/i, 'the text never calls the proposal a task');
    // The closing half is LAST, and the exploration is still ordered before it.
    assert.ok(text.indexOf('## What the exploration must answer') < text.indexOf('## Then'));
    assert.ok(text.trimEnd().endsWith('and start working on it.'), 'the brief ends on the ODD');
  });

  test('the seed trims a description\'s edges but preserves its interior bytes (S3)', () => {
    // "Verbatim" is scoped to what `agentPrompt` returns: it has always trimmed the edges of a
    // description, and the brief keeps everything it did not trim, tab included.
    const text = brief.briefPrompt(task({ title: 'T', description: ' \t\n First line\t\n  second line  \n\t ' }));
    assert.equal(text.split('\n\n---\n\n')[0], '# Proposal #12 · T\n\nFirst line\t\n  second line');
  });

  test('the seed is the board\'s own text, so the two can never drift (S3)', () => {
    const board = require('../lib/tasks-board.js');
    const one = task({ title: 'T', description: 'body' });
    assert.ok(brief.briefPrompt(one).includes(board.agentPrompt(one)), 'the board text is inside the brief');
    const plain = task({ title: 'T', description: '' });
    assert.ok(brief.briefPrompt(plain).includes(board.agentPrompt(plain)));
  });
});
