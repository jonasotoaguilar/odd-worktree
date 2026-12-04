'use strict';
// tasks-brief S3-S6: what the board DISPATCHES when a task is sent.
//
// A card's own text is a seed: a title and a description written in a popup, usually a few
// lines. Sent alone it is a shallow brief — the agent works from a summary, explores inline
// and judges its own result. What goes out instead is that seed WRAPPED in one deep-brief
// instruction, taken from `pi-better` (nicobailon), which is Felix Rieseberg's "Depth" prompt
// from "How to be more ambitious: a tutorial for humans with models": the exploration is
// DELEGATED first — our version hands it to the read-only explorer subagent instead of a
// forked `pi` process — it answers four questions from the real repository, and only then is
// the task planned and implemented.
//
// Two rules this module keeps: the task's own words are never rewritten (S3 — the heading in
// front of them is the only addition, and `agentPrompt` stays the one owner of the text), and
// nothing here is formatted for a terminal: the brief is read by a model, so its only hard
// requirement is that the claim tag above it stays the plain ASCII line `lib/tasks-claim-tag.js`
// produces.
//
// The issue half (S6) rides in the brief instead of in the journal: a card that carries an
// issue is told to read it, and a card that carries none is told to create it at ONE named
// point — after the exploration and once the questions it raises are settled. That point is
// whatever the receiving session calls the moment its plan is clear; this module names it in
// words rather than picking a workflow's vocabulary for it.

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

const THEN = [
  '## Then',
  'Rewrite this task as the deeper version, not a bigger one: keep its goal and my words, put the',
  'facts the exploration found in it, and say what proves the result right. Settle the open',
  'questions with me before you write code, then work with the checks it named.',
];

// S6: the card's related issue, when it has one. The issue is the record and the task is the
// work, so the exploration reads it — it is handed to the explorer with the task and the four
// questions, never left as a source the orchestrator opens itself — and the rewritten task keeps
// its acceptance criteria.
function issueWith(number) {
  return [
    '## The issue',
    `This task is associated with issue #${number}: hand it to the exploration with the task and the`,
    `four questions — \`gh issue view ${number}\` is part of what it reads — and the rewritten task keeps`,
    'its acceptance criteria. The issue is the record; this task is the work.',
  ];
}

// S6: the card has no issue, so the brief names the ONE point where it is created — after the
// exploration, once the questions it raises are settled — and never before it. It does NOT point
// at the board's issue picker: `x` already moved the card to `In progress`, an issue is assigned
// only in a backlog card's edit form, and the picker is not part of an edit once the work started.
// The number belongs in the work instead, which is what a reviewer reads first anyway.
// That reason is OURS: the receiving agent gets this text and nothing else, knows no board, no
// card and no column, so not one line of it reaches the prompt. The prompt says what to do —
// create the issue there, cite its number in the pull request and the commits — and stops.
function issueWithout() {
  return [
    '## The issue',
    'This task has no issue yet. Do not create one now: wait until the exploration is back and the',
    'questions it raises are settled with me — the point where the task is clear enough to write',
    'down — then create it (`gh issue create`) from the rewritten task and cite its number in this',
    "work's pull request and commits.",
  ];
}

// S6: `issue` is a positive integer on an associated card and null on one without it; anything
// else is read as "no issue", because a number the board cannot trust names nothing to read.
function issueSection(task) {
  const number = task !== null && typeof task === 'object' ? task.issue : null;
  return Number.isInteger(number) && number > 0 ? issueWith(number) : issueWithout();
}

// S3: the dispatchable text — the card's own words under a heading that names the card, then the
// deep brief. `board.agentPrompt` keeps owning the task's text, so the two can never drift, and
// the heading only puts the card's number where the agent needs it to reference an issue in its
// work. "Verbatim" means exactly what that function returns, trim included: it has always trimmed
// a description's edges, and the brief neither adds nor removes a byte of it.
function briefPrompt(task) {
  const [title, ...rest] = board.agentPrompt(task).split('\n');
  const seed = [`# Task #${task.id} · ${title}`, ...rest];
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
    ...issueSection(task),
    '',
    ...THEN,
  ].join('\n');
}

module.exports = { briefPrompt };
