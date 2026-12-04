'use strict';
// tasks-brief S3-S6: what the board DISPATCHES when a task is sent.
//
// A card's own text is a seed: a title and a description typed in the board, usually a few lines.
// What goes out is that seed under a `# Proposal` heading, then ONE short instruction taken from
// `pi-better` (nicobailon), which is Felix Rieseberg's "Depth" prompt from "How to be more
// ambitious": delegate the exploration first, answer four questions from the repository, then
// settle what it raised with the person and write the ODD of the proposal.
//
// The rule this module keeps above all: say only what the receiving agent does NOT already know.
// It is an orchestrator with its own rules — how to delegate, which subagent is read-only, how an
// ODD is shaped and where it lives, how work starts — and every sentence that restates one of them
// is noise a weaker model then obeys literally, or pads with more of its own. So the text carries
// the three things only this board knows: WHAT to deepen (the seed above), THAT the exploration
// goes to a subagent before anything else, and the four questions it must answer. Nothing names a
// subagent, a tool, a path, a format or a reason, and nothing describes the board, a card or a
// column: the session knows none of them.
//
// Two more rules: the task's own words are never rewritten (S3 — the heading in front of them is
// the only addition, and `agentPrompt` stays the one owner of the text), and the text is read by a
// model, so its only hard requirement is that the claim tag above it stays the plain ASCII line
// `lib/tasks-claim-tag.js` produces.
//
// The card's issue (S6) is ONE marker in the heading, ` (ISSUE #<n>)`. The panel's own reason for
// it — `x` moves the card to `In progress` first, and an issue is assignable only in a BACKLOG
// card's edit form — stays in `docs/reference.md` and never reaches the prompt.

const board = require('./tasks-board.js');

// S4/S5: the instruction after the seed. The order to delegate is the person's own ask ("que lo
// delegue de inmediato"), so it is the first sentence and it is an order; the four questions are
// Felix Rieseberg's, in the fewest words that keep each one distinct.
const INSTRUCTION = [
  'Your first action is to delegate the exploration of this proposal to the read-only explorer',
  'subagent, and have it answer from the repository:',
  '',
  '1. What a top professional would do here that this proposal does not ask for.',
  '2. The rawest material they would start from — files, symbols, logs, tests, commands, with',
  '   `path:line` — instead of the summary.',
  '3. The specific methods and tools they would use.',
  '4. What, other than you or me, would show the result is right.',
  '',
  'Once it is back, settle the open questions with me, write the ODD of this proposal from what it',
  'found, and start working on it.',
];

// S6: `issue` is a positive integer on a card that carries one and null on one that does not;
// anything else is read as no issue at all, because a number the board cannot trust names nothing.
function issueMarker(task) {
  const number = task !== null && typeof task === 'object' ? task.issue : null;
  return Number.isInteger(number) && number > 0 ? ` (ISSUE #${number})` : '';
}

// S3: the dispatchable text — the card's own words under a heading that names the PROPOSAL, not
// the task: the tasks are the steps inside the ODD the exploration has yet to produce, and what the
// agent reads here is a request to propose. `board.agentPrompt` keeps owning the task's text, so
// the two can never drift, and the heading is where the card's number and its issue travel.
// "Verbatim" means exactly what that function returns, trim included: it has always trimmed a
// description's edges, and the brief neither adds nor removes a byte of it.
function briefPrompt(task) {
  const [title, ...rest] = board.agentPrompt(task).split('\n');
  const seed = [`# Proposal #${task.id} · ${title}${issueMarker(task)}`, ...rest];
  return [...seed, '', '---', '', ...INSTRUCTION].join('\n');
}

module.exports = { briefPrompt };
