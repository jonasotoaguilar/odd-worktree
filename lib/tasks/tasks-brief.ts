'use strict';
// tasks-brief S3-S6 (files-tasks-prompts S11): what the board DISPATCHES when a task is sent.
//
// A card's own text is a seed: a title and a description typed in the board, usually a few lines.
// What goes out is that seed — the card's own words, then ONE short instruction taken from
// `pi-better` (nicobailon), which is Felix Rieseberg's "Depth" prompt from "How to be more
// ambitious": delegate the exploration first, answer four questions from the repository, then
// settle what it raised with the person and write the ODD of the proposal.
//
// S11: the seed is the card's own text and NOTHING else — no `# Proposal #<id>` heading in front of
// it. The claim tag above (`lib/tasks-claim-tag.js`) already names the task, so a heading that
// named it again would state the task twice; what the agent reads is the tag, then the card, then
// the brief.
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
// Two more rules: the task's own words are never rewritten (S3 — `agentPrompt` stays the one owner
// of the text, and the brief adds not one byte to it), and the text is read by a model, so its only
// hard requirement is that the claim tag above it stays the plain ASCII line
// `lib/tasks-claim-tag.js` produces.
//
// The card's issue never travels (S6/S11): it lives in the panel, and the ONE thing that changes
// this text is the create-issue mark, whose clause the prose carries as `{{issue}}`.
//
// TWO LANGUAGES, ONE DISPATCH (files-tasks-prompts S10). The same instruction exists as Spanish
// prose (`tasks-brief.es.md`, the DEFAULT) and as the English one this file shipped with
// (`tasks-brief.md`, the `en` variant). Both are read ONCE, at load; which one a send carries is
// decided at THAT moment by `lib/tasks-language.js` — the document the panel's `alt+l` writes — so
// a later `/tasks <text>` and the panel's own send speak the language the header shows. A caller
// may name the language instead (the seam the panel and the tests use). A missing or unusable
// file falls back to the same instruction in code FOR ITS OWN LANGUAGE: a dispatch never crashes
// and never mixes the two.

const fs = require('node:fs');
const path = require('node:path');

const board = require('./tasks-board.ts');
const { DEFAULT_LANGUAGE, currentTaskLanguage, normalizeTaskLanguage } = require('./tasks-language.ts');

// S4/S5: the instruction after the seed is PROSE ON DISK, `assets/prompts/tasks/tasks-brief.md`, read
// at load the way the worktree and identity rules are. The order to delegate is the person's own
// ask ("que lo delegue de inmediato"), so it is the first sentence and it is an order; the four
// questions are Felix Rieseberg's, in the fewest words that keep each one distinct.
//
// Each prose states ONE placeholder, `{{issue}}`, and the board fills it per card (S4): a task that
// must create its issue reads that language's clause there, and every other task reads the comma
// the sentence always carried, so its closing paragraph is byte-identical to the one dispatched
// before the mark existed.
const PROMPT_DIR = path.join(__dirname, '..', '..', 'assets', 'prompts', 'tasks');
const PROMPT_FILES = Object.freeze({
  es: path.join(PROMPT_DIR, 'tasks-brief.es.md'),
  en: path.join(PROMPT_DIR, 'tasks-brief.md'),
});
const ISSUE_PLACEHOLDER = '{{issue}}';
const ISSUE_CLAUSES = Object.freeze({ es: ', creá el issue relacionado', en: ', create the related issue' });
const NO_ISSUE_CLAUSE = ',';

// A missing or unusable file falls back to the same order in code, IN ITS OWN LANGUAGE: the brief
// still dispatches, never crashes a send, keeps the one substitution its prose has, and never
// hands a Spanish task an English instruction or the other way round.
const INSTRUCTION_FALLBACKS = Object.freeze({
  es: [
    'Tu primera acción es delegar la exploración de esta propuesta al subagente explorador de solo',
    'lectura, y pedirle que responda desde el repositorio.',
    '',
    'Cuando vuelva, terminá de resolver conmigo las preguntas abiertas, escribí el ODD de esta',
    `propuesta a partir de lo que encontró${ISSUE_PLACEHOLDER} y empezá a trabajar en él.`,
  ].join('\n'),
  en: [
    'Your first action is to delegate the exploration of this proposal to the read-only explorer',
    'subagent, and have it answer from the repository.',
    '',
    'Once it is back, settle the open questions with me, write the ODD of this proposal from what it',
    `found${ISSUE_PLACEHOLDER} and start working on it.`,
  ].join('\n'),
});

function readPromptFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

// A prose this module can substitute into: it states the placeholder exactly once. A file that
// lost it would silently drop the create-issue clause, so it is not usable as prose.
function isUsableProse(text) {
  return text.split(ISSUE_PLACEHOLDER).length - 1 === 1;
}

// The instruction the file contributes, or the fallback when the file cannot be used.
function instructionFrom(file, fallback) {
  const text = readPromptFile(file);
  return text !== null && isUsableProse(text) ? text : fallback;
}

// Read ONCE, at load: one prose per language, each with its own fallback.
const INSTRUCTIONS = Object.freeze({
  es: instructionFrom(PROMPT_FILES.es, INSTRUCTION_FALLBACKS.es),
  en: instructionFrom(PROMPT_FILES.en, INSTRUCTION_FALLBACKS.en),
});

// S4/S6: the one clause the mark contributes. A task whose `createIssue` is `true` creates the issue
// the ODD describes; every other task keeps the comma the sentence had before the mark existed.
// The number a card RELATES wins over the mark, so a card that holds a positive issue says nothing
// about creating one — the issue is stated in the panel alone. This code's own writes keep the pair,
// so both at once comes only from a journal an older build left that way, and it still reads.
function issueClause(task, language) {
  if (task === null || typeof task !== 'object') return NO_ISSUE_CLAUSE;
  if (typeof task.issue === 'number' && Number.isInteger(task.issue) && task.issue > 0) return NO_ISSUE_CLAUSE;
  const clause = ISSUE_CLAUSES[language];
  const mark = clause === undefined ? NO_ISSUE_CLAUSE : clause;
  return task.createIssue === true ? mark : NO_ISSUE_CLAUSE;
}

// S10: the language a send carries RIGHT NOW. A caller may name it; otherwise it is the language
// document's answer at this instant, so `/tasks <text>` and the panel's send agree with the header
// whichever runs later. Anything unusable is the default, `es`.
function instructionFor(task, language) {
  const selected = normalizeTaskLanguage(language) ?? currentTaskLanguage();
  const instruction = INSTRUCTIONS[selected] === undefined ? INSTRUCTIONS[DEFAULT_LANGUAGE] : INSTRUCTIONS[selected];
  return instruction.replace(ISSUE_PLACEHOLDER, issueClause(task, selected));
}

// S3/S11: the dispatchable text — the card's OWN words, then the separator, then the brief. No
// heading, no number, no issue: `board.agentPrompt` keeps owning the task's text, so the two can
// never drift, and nothing is said twice. "Verbatim" means exactly what that function returns,
// trim included: it has always trimmed a description's edges, and the brief neither adds nor
// removes a byte of it.
function briefPrompt(task, language) {
  return [board.agentPrompt(task), '', '---', '', instructionFor(task, language)].join('\n');
}

// S9/S11: the SECOND form of `/tasks` — `/tasks <text>` — and its whole shape: the person's own
// words, the same separator, the same brief, and NOTHING of the board. There is no card, so there
// is no claim tag, no number and no heading in front of it, and nothing carries a create-issue
// mark, so the clause is the sentence's plain comma. That is the prompt the human asked for
// (L4, «texto plano optimizado en ese caso, directo»).
//
// The text is the caller's bytes as they are; the command trims the argument it was given once,
// where it decides that a non-blank argument is this form at all.
function textPrompt(text, language) {
  return [String(text ?? ''), '', '---', '', instructionFor(null, language)].join('\n');
}

module.exports = {
  briefPrompt,
  textPrompt,
  readPromptFile,
  instructionFrom,
  instructionFor,
  INSTRUCTION_FALLBACKS,
  PROMPT_FILES,
};
