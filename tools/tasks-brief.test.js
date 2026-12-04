'use strict';
// tasks-brief T3 (S3-S6): `lib/tasks-brief.js` — what the board DISPATCHES when a task is sent.
//
// Contract under test, as the text itself: the task's own words travel VERBATIM under a heading
// that names the card, the brief orders the exploration to be DELEGATED to the read-only
// explorer as the first action instead of done inline, it carries Felix Rieseberg's four
// "Depth" questions, and the issue half says one of two things — the issue the card carries is
// read, or there is none and it is created only after the exploration and once the questions it
// raises are settled. Nothing here renders: the brief is read by a model.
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
    assert.equal(lines[0], '# Task #12 · Fix login');
    assert.equal(lines[1], '');
    assert.equal(lines[2], 'It fails on Safari.', 'the description is untouched, right under the heading');
    // The card's own number is in the brief, so the agent can reference the card in its work.
    assert.match(text, /# Task #12/u);
    // A task with no description still carries its title and its heading.
    const bare = brief.briefPrompt(task({ description: '' }));
    assert.ok(bare.startsWith('# Task #12 · Fix login\n'), bare.slice(0, 80));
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
    assert.match(text, /1\. What a top professional in this field would do here that this task does not ask for\./);
    assert.match(text, /2\. The rawest material they would start from/);
    assert.match(text, /`path:line` evidence/);
    assert.match(text, /3\. The specific methods and tools they would use, named as this repository names them\./);
    assert.match(text, /4\. What, other than you or me, would show the result is right/);
    assert.match(text, /Rewrite this task as the deeper version, not a bigger one/);
  });

  test('a card with an issue hands the issue read to the exploration (S6)', () => {
    const text = brief.briefPrompt(task({ issue: 77 }));
    assert.match(text, /## The issue/);
    assert.match(text, /associated with issue #77/);
    // The read belongs to the explorer, with the task and the four questions, and never to a
    // source the orchestrator opens for itself.
    assert.match(text, /hand it to the exploration with the task and the\s+four questions/);
    assert.match(text, /`gh issue view 77` is part of what it reads/);
    assert.match(text, /The issue is the record; this task is\s+the work\./);
    // An associated card is never told to create anything.
    assert.doesNotMatch(text, /gh issue create/);
  });

  test('a card without an issue says so, and names the ONE point where it is created (S6)', () => {
    const text = brief.briefPrompt(task());
    assert.match(text, /## The issue/);
    assert.match(text, /This task has no issue yet\./);
    // Created only after the exploration AND once its questions are settled.
    assert.match(text, /wait until the exploration is back and the\s+questions it raises are settled/);
    assert.match(text, /`gh issue create`/);
    // The number lives in the work. The reason is the BOARD's — `x` already moved the card to In
    // progress and an issue is assigned only in a BACKLOG card's edit form — and the receiving
    // agent knows none of it: it gets this text and nothing else, so no board state is named.
    assert.match(text, /cite its number in this\s+work's pull request and commits/);
    assert.doesNotMatch(text, /board|kanban|popup|the card\b|in progress/i, 'the brief names no board state');
    assert.doesNotMatch(text, /alt\+i|in task #\d+'s form/, 'no form is offered for a card already in progress');
    assert.doesNotMatch(text, /gh issue view/, 'nothing is read from an issue that does not exist');
    // The creation point is stated inside the issue half, never as the first thing to do.
    assert.ok(text.indexOf('## Delegate the exploration first') < text.indexOf('`gh issue create`'));
  });

  test('an issue the board cannot trust is read as none at all (S6)', () => {
    for (const issue of [0, -3, 1.5, '77', undefined, null, NaN]) {
      const text = brief.briefPrompt(task({ issue }));
      assert.match(text, /This task has no issue yet\./, JSON.stringify(issue));
      assert.doesNotMatch(text, /gh issue view/, JSON.stringify(issue));
    }
  });

  test('the seed trims a description\'s edges but preserves its interior bytes (S3)', () => {
    // "Verbatim" is scoped to what `agentPrompt` returns: it has always trimmed the edges of a
    // description, and the brief keeps everything it did not trim, tab included.
    const text = brief.briefPrompt(task({ title: 'T', description: ' \t\n First line\t\n  second line  \n\t ' }));
    assert.equal(text.split('\n\n---\n\n')[0], '# Task #12 · T\n\nFirst line\t\n  second line');
  });

  test('the seed is the board\'s own text, so the two can never drift (S3)', () => {
    const board = require('../lib/tasks-board.js');
    const one = task({ title: 'T', description: 'body' });
    assert.ok(brief.briefPrompt(one).includes(board.agentPrompt(one)), 'the board text is inside the brief');
    const plain = task({ title: 'T', description: '' });
    assert.ok(brief.briefPrompt(plain).includes(board.agentPrompt(plain)));
  });
});
