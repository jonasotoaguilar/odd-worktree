'use strict';
// tasks-brief S3-S6: what the board DISPATCHES when a task is sent.
//
// A card's own text is a seed: a title and a description typed in the board, usually a few lines.
// Sent alone it is a shallow brief — the agent works from a summary, explores inline and judges
// its own result. What goes out instead is that seed WRAPPED in one deep-brief instruction, taken
// from `pi-better` (nicobailon), which is Felix Rieseberg's "Depth" prompt from "How to be more
// ambitious: a tutorial for humans with models": the exploration is DELEGATED first — our version
// hands it to the read-only explorer subagent instead of a forked `pi` process — it answers four
// questions from the real repository, and then what came out of it is written down as an ODD
// document and implemented there, never as a rewritten task.
//
// Two rules this module keeps: the task's own words are never rewritten (S3 — the heading in
// front of them is the only addition, and `agentPrompt` stays the one owner of the text), and
// nothing here is formatted for a terminal: the brief is read by a model, so its only hard
// requirement is that the claim tag above it stays the plain ASCII line `lib/tasks-claim-tag.js`
// produces.
//
// The card's issue (S6) is ONE marker in the heading, ` (ISSUE #<n>)`, and nothing more: this
// text belongs to a session that knows no board, no column and no card, so the panel's own reason
// for the marker — `x` moves the card to `In progress` first, and an issue is assignable only in
// a BACKLOG card's edit form — stays in `docs/reference.md` and never reaches the prompt.

const board = require('./tasks-board.js');

const INTRO = [
  'Deepen this task before you do any of it. What is above is a seed I typed, not a brief: it',
  'names the change, not the work.',
];

// S4: the one instruction the person asked to be an order, not a suggestion — the exploration
// belongs to the read-only explorer, and it starts BEFORE the orchestrator touches the code.
const DELEGATE = [
  '## Delegate the exploration first',
  'Do not explore this yourself: not one read, not one grep, not one search. Your FIRST action is',
  'one `subagent_run` in background mode for the read-only explorer subagent (`gentle-ai-explore`,',
  'or whatever this session calls its read-only `explore` agent), handing it the task above and the',
  'four questions below. The explorer is cheaper than you are here, and it keeps this context for',
  'the work itself.',
];

// S5: Felix Rieseberg's four questions, in this repository's words: a deeper version of the
// task, never a bigger one.
const QUESTIONS = [
  '## What the exploration must answer, from the repository itself',
  '1. What a top professional in this field would do here that this task does not ask for.',
  '2. The rawest material they would start from — the real files, symbols, logs, tests and',
  '   commands, with `path:line` evidence — instead of what this text already summarizes.',
  '3. The specific methods and tools they would use, named as this repository names them.',
  '4. What, other than you or me, would show the result is right: the command, test or output',
  '   that proves it.',
];

// S6: the closing half. The answers and the open questions they raise settle with the person
// FIRST, and what comes out of that is not a rewritten task: the deeper version IS the ODD
// document, which is then implemented task by task. Nothing here asks for an issue, and nothing
// here describes a card: the marker in the heading is all the issue the prompt needs.
const THEN = [
  '## Then',
  'Settle the open questions the exploration raised with me before you write any code. Once they',
  'are answered, do not rewrite this task: the deeper version is the ODD document. Create it at',
  "`odd/tasks/<name>.md` from the exploration's findings and this task's own words, in the shape",
  'this repository gives its ODD documents, then start implementing it task by task.',
];

// S6: `issue` is a positive integer on a card that carries one and null on one that does not;
// anything else is read as no issue at all, because a number the board cannot trust names nothing.
function issueMarker(task) {
  const number = task !== null && typeof task === 'object' ? task.issue : null;
  return Number.isInteger(number) && number > 0 ? ` (ISSUE #${number})` : '';
}

// S3: the dispatchable text — the card's own words under a heading that names the PROPOSAL, not
// the task: `# Proposal #<id> · <title>`, because the tasks are the steps inside the ODD the
// exploration has yet to produce, and what the agent reads here is a request to propose.
// `board.agentPrompt` keeps owning the task's text, so the two can never drift, and the heading is
// where the card's number and its issue travel: one line the agent can quote in the work it does. "Verbatim" means exactly what that function returns, trim included: it has
// always trimmed a description's edges, and the brief neither adds nor removes a byte of it.
function briefPrompt(task) {
  const [title, ...rest] = board.agentPrompt(task).split('\n');
  const seed = [`# Proposal #${task.id} · ${title}${issueMarker(task)}`, ...rest];
  return [
    ...seed,
    '',
    '---',
    '',
    ...INTRO,
    '',
    ...DELEGATE,
    '',
    ...QUESTIONS,
    '',
    ...THEN,
  ].join('\n');
}

module.exports = { briefPrompt };
