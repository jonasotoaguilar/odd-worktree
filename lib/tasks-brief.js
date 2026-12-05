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

const fs = require('node:fs');
const path = require('node:path');

const board = require('./tasks-board.js');

// S4/S5: the instruction after the seed is PROSE ON DISK, `lib/tasks-prompt/tasks-brief.md`, read
// at load the way the worktree and identity rules are. The order to delegate is the person's own
// ask ("que lo delegue de inmediato"), so it is the first sentence and it is an order; the four
// questions are Felix Rieseberg's, in the fewest words that keep each one distinct.
//
// The prose states ONE placeholder, `{{issue}}`, and the board fills it per card (S4): a task that
// must create its issue reads `, create the related issue` there, and every other task reads the
// comma the sentence always carried, so its closing paragraph is byte-identical to the one
// dispatched before the mark existed.
const PROMPT_DIR = path.join(__dirname, 'tasks-prompt');
const PROMPT_FILE = path.join(PROMPT_DIR, 'tasks-brief.md');
const ISSUE_PLACEHOLDER = '{{issue}}';
const ISSUE_CLAUSE = ', create the related issue';
const NO_ISSUE_CLAUSE = ',';

// A missing or empty file falls back to the same order in code: the brief still dispatches, never
// crashes a send, and keeps the one substitution its prose has.
const INSTRUCTION_FALLBACK = [
  'Your first action is to delegate the exploration of this proposal to the read-only explorer',
  'subagent, and have it answer from the repository.',
  '',
  'Once it is back, settle the open questions with me, write the ODD of this proposal from what it',
  `found${ISSUE_PLACEHOLDER} and start working on it.`,
].join('\n');

function readPromptFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

// The instruction the file contributes, or the fallback when the file cannot be used.
function instructionFrom(file, fallback) {
  return readPromptFile(file) || fallback;
}

const INSTRUCTION = instructionFrom(PROMPT_FILE, INSTRUCTION_FALLBACK);

// S4: the one clause the mark contributes. A task whose `createIssue` is `true` creates the issue
// the ODD describes; every other task keeps the comma the sentence had before the mark existed.
function issueClause(task) {
  return task !== null && typeof task === 'object' && task.createIssue === true ? ISSUE_CLAUSE : NO_ISSUE_CLAUSE;
}

function instructionFor(task) {
  return INSTRUCTION.replace(ISSUE_PLACEHOLDER, issueClause(task));
}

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
  return [...seed, '', '---', '', instructionFor(task)].join('\n');
}

module.exports = { briefPrompt, readPromptFile, instructionFrom, INSTRUCTION_FALLBACK };
