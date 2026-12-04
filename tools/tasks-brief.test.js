'use strict';
// tasks-brief T3 (S3-S6): `lib/tasks-brief.js` — what the board DISPATCHES when a task is sent.
//
// Contract under test, as the text itself: the task's own words travel VERBATIM under a heading
// that names the PROPOSAL, the instruction after them orders the exploration to be DELEGATED to
// the read-only explorer as the first action, carries Felix Rieseberg's four "Depth" questions,
// and closes by settling the open questions with the person and starting the ODD. It says only
// what the receiving orchestrator does not already know: no agent name, no tool, no path, no ODD
// format, no reason, no board. The card's issue is ONE marker in the heading, ` (ISSUE #<n>)`.
// Nothing here renders: the brief is read by a model.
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

  test('the exploration is DELEGATED to the read-only explorer, as the first action (S4)', () => {
    const text = brief.briefPrompt(task());
    const after = text.split('\n\n---\n\n')[1];
    assert.ok(after, 'the instruction follows the seed, after one separator');
    // The order is the FIRST sentence after the seed: the person asked for it delegated at once.
    assert.match(after, /^Your first action is to delegate the exploration of this proposal to the read-only explorer\s+subagent/);
    // It names no agent, no tool and no reason: the orchestrator knows how to delegate, and which
    // of its subagents is read-only.
    assert.doesNotMatch(text, /subagent_run|gentle-ai|background|cheaper|not one read/i);
  });

  test('it carries the four Depth questions, answered from the repository (S5)', () => {
    const text = brief.briefPrompt(task());
    assert.match(text, /and have it answer from the repository:/);
    // (1) what the task does not ask for; (2) the rawest material; (3) the methods and tools;
    // (4) a check that does not come from the agent or the person.
    assert.match(text, /^1\. What a top professional would do here that this proposal does not ask for\.$/m);
    assert.match(text, /^2\. The rawest material they would start from/m);
    assert.match(text, /`path:line` — instead of the summary\./);
    assert.match(text, /^3\. The specific methods and tools they would use\.$/m);
    assert.match(text, /^4\. What, other than you or me, would show the result is right\.$/m);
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

  test('it closes by settling the questions and starting the ODD, and says nothing about its shape (S6)', () => {
    const text = brief.briefPrompt(task({ issue: 77 }));
    assert.match(text, /Once it is back, settle the open questions with me, write the ODD of this proposal from what it\s+found, and start working on it\.$/);
    assert.ok(text.trimEnd().endsWith('and start working on it.'), 'the brief ends on the ODD');
    // The orchestrator already knows what an ODD is, where it lives and how one is worked: not a
    // path, not a format, not a plan, and never a rewrite of the seed or an issue to create.
    assert.doesNotMatch(text, /odd\/tasks|<name>|shape|format|task by task|rewrite|gh issue/i);
    assert.doesNotMatch(text, /\btask\b/i, 'the text never calls the proposal a task');
    // The four questions come BEFORE the closing sentence.
    assert.ok(text.indexOf('4. What, other than') < text.indexOf('Once it is back'));
  });

  test('the whole instruction stays short, so nothing in it is padding (S4-S6)', () => {
    const instruction = brief.briefPrompt(task()).split('\n\n---\n\n')[1];
    assert.ok(instruction.split('\n').length <= 12, 'the instruction is twelve lines or fewer');
    assert.ok(instruction.length < 800, 'and under 800 characters: ' + instruction.length);
    assert.doesNotMatch(instruction, /^## /m, 'no headings: it is one paragraph, one list, one sentence');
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
