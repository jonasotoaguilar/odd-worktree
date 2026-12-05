'use strict';
// The `## Code comments` section of the system prompt (S1-S6).
//
// It is appended to `systemPromptOptions.appendSystemPrompt` and nowhere else: a
// handler-returned `systemPrompt` is dropped by the host, and replacing the option
// would erase the harness's own text. The block only ever lands after the existing
// text, is skipped when the heading is already there, and is appended on exactly two
// surfaces: the primary session (never for a named-agent event, which carries the
// primary text of a session of its own) and a `gentle-ai-worker` child. Every other
// child reads its instructions from the orchestrator that launched it, so the rule is
// the orchestrator's and the worker's, and nobody else's.
//
// The switch is the only control (S6): `ODD_WORKTREE_PROMPT` keeps disabling only the
// blocks that already honour it, so this one never reads it.

const fs = require('node:fs');
const path = require('node:path');

const { agentNameFromArgv } = require('./codegraph-rules.js');

// The heading is the identity of the block, so an already-injected section is never
// added twice.
const SECTION_MARKER = '## Code comments';

// The section text lives in its own Markdown file so it can be read, reviewed and
// edited as prose: `lib/comments-prompt/code-comments.md`. A missing or empty file
// falls back to the heading alone: the block still injects, never crashes the session,
// and the idempotency marker still works.
const PROMPT_DIR = path.join(__dirname, 'comments-prompt');
const PROMPT_FILE = path.join(PROMPT_DIR, 'code-comments.md');
const FALLBACK = SECTION_MARKER;

// The one child agent the block reaches (S4).
const WORKER_AGENT = 'gentle-ai-worker';

function readPromptFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return text.length > 0 && text.startsWith(SECTION_MARKER) ? text : null;
  } catch {
    return null;
  }
}

// The block one file contributes, or the fallback when the file cannot be used.
function sectionFromFile(file, fallback) {
  return readPromptFile(file) || fallback;
}

const SECTION = sectionFromFile(PROMPT_FILE, FALLBACK);

// The names a named-agent event may carry, as `lib/odd-worktrees-prompt.js` reads them:
// `agent` itself is listed because a plain string there is a named agent too, and an
// object is read through `.name`.
function namedAgentOf(event) {
  if (!event || typeof event !== 'object') return null;
  const candidates = [
    event.agentName,
    event.agent,
    event.name,
    event.agent && typeof event.agent === 'object' ? event.agent.name : undefined,
    event.subagent && typeof event.subagent === 'object' ? event.subagent.name : undefined,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  return null;
}

function separatorFor(existing) {
  if (existing.endsWith('\n\n')) return '';
  if (existing.endsWith('\n')) return '\n';
  return '\n\n';
}

// Append the section for this session to
// `event.systemPromptOptions.appendSystemPrompt`. Returns nothing: the mutation is the
// whole contract, so a host that awaits the handler receives no replacement prompt.
// `deps.env` is the environment the session runs with and `deps.argv` a child's own
// argv; both default to this process's.
function appendCommentsSection(event, deps = {}) {
  try {
    const effectiveDeps = deps || {};
    const env = effectiveDeps.env || process.env;
    // The primary session, unless the event names an agent; a child only when it is the worker.
    const child = env.GENTLE_PI_AGENTS_CHILD === '1';
    if (child ? agentNameFromArgv(effectiveDeps.argv || process.argv) !== WORKER_AGENT : namedAgentOf(event) !== null) return;

    const options = event && event.systemPromptOptions;
    if (!options || typeof options !== 'object') return;

    const existing = typeof options.appendSystemPrompt === 'string' ? options.appendSystemPrompt : '';
    if (existing.includes(SECTION_MARKER)) return;
    // Append-only: every existing byte stays the prefix of the new value.
    options.appendSystemPrompt = existing.length === 0
      ? SECTION
      : `${existing}${separatorFor(existing)}${SECTION}`;
  } catch {
    // The prompt block must never break session start.
  }
}

module.exports = {
  appendCommentsSection,
  readPromptFile,
  sectionFromFile,
  SECTION,
  SECTION_MARKER,
  FALLBACK,
};
