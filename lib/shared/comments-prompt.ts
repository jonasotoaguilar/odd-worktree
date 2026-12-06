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

// The heading is the identity of the block, so an already-injected section is never
// added twice.
const SECTION_MARKER = '## Code comments';

// The section text lives in its own Markdown file so it can be read, reviewed and
// edited as prose: `assets/prompts/comments/code-comments.md`. A missing or empty file
// falls back to the heading alone: the block still injects, never crashes the session,
// and the idempotency marker still works.
const PROMPT_DIR = path.join(__dirname, '..', '..', 'assets', 'prompts', 'comments');
const PROMPT_FILE = path.join(PROMPT_DIR, 'code-comments.md');
const FALLBACK = SECTION_MARKER;

// The one child agent the block reaches (S4).
const WORKER_AGENT = 'gentle-ai-worker';
const SUBAGENT_DIR_PREFIX = 'gentle-pi-subagent-';
// The host builds the child's directory as `gentle-pi-subagent-<agent>-<mkdtemp suffix>`
// (`lib/agents-runner.ts`: `mkdtempSync(join(tmpdir(), 'gentle-pi-subagent-${prefix}-'))`),
// and that suffix is one token of letters and digits: no dash, no slash.
const RANDOM_TOKEN = /^[A-Za-z0-9]+$/;

// The file the host hands a child: its own prompt, inside the directory it made for this
// child. The shared parser in `lib/codegraph-rules.js` answers a ROLE and matches by
// prefix on purpose, so `gentle-ai-worker-review` reads as the worker there; this block
// reaches the worker alone, so the agent is read here from that one argument.
const INSTRUCTIONS_BASENAME = 'instructions.md';
const WORKER_DIR_PREFIX = `${SUBAGENT_DIR_PREFIX}${WORKER_AGENT}-`;
// The host passes the child's prompt file as the value of this flag, and passes the agent's
// instructions TEXT through the same flag when there is no file
// (`lib/agents-runner.ts`, `childArguments`: `args.push("--append-system-prompt", instructionsPath)`).
const PROMPT_FLAG = '--append-system-prompt';

// Whether this child is the worker, read from the one argument the host fills with its prompt.
// The value is the child's own prompt file: an absolute path with no whitespace in it, named
// `instructions.md`, inside the `gentle-pi-subagent-gentle-ai-worker-<random>` directory the
// host created for it. Every other argument is ignored, so a task text that mentions such a
// path can never bring the block to a session that must not have it, and a path whose
// directory does not exist is not a child this block can identify.
interface CommentsPromptDeps {
  env?: Record<string, string | undefined>;
  argv?: string[];
  exists?: (file: string) => boolean;
}

function workerChildOf(argv, deps: CommentsPromptDeps = {}) {
  if (!Array.isArray(argv)) return false;
  const at = argv.lastIndexOf(PROMPT_FLAG);
  if (at < 0 || at + 1 >= argv.length) return false;
  const value = argv[at + 1];
  if (typeof value !== 'string' || value.length === 0) return false;
  // Inline instructions text is not a path, and the host's file path never holds whitespace.
  if (/\s/.test(value)) return false;
  const normalized = value.replace(/\\/g, '/');
  if (!/^([A-Za-z]:)?\//.test(normalized)) return false;
  if (path.posix.basename(normalized) !== INSTRUCTIONS_BASENAME) return false;
  const directory = path.posix.basename(path.posix.dirname(normalized));
  if (!directory.startsWith(WORKER_DIR_PREFIX)) return false;
  if (!RANDOM_TOKEN.test(directory.slice(WORKER_DIR_PREFIX.length))) return false;
  const exists = deps && typeof deps.exists === 'function' ? deps.exists : fs.existsSync;
  try {
    return exists(path.dirname(value)) === true;
  } catch {
    return false;
  }
}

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
function appendCommentsSection(event, deps: CommentsPromptDeps = {}) {
  try {
    const effectiveDeps: CommentsPromptDeps = deps || {};
    const env = effectiveDeps.env || process.env;
    // The primary session, unless the event names an agent; a child only when it is the worker.
    const child = env.GENTLE_PI_AGENTS_CHILD === '1';
    if (child ? !workerChildOf(effectiveDeps.argv || process.argv, effectiveDeps) : namedAgentOf(event) !== null) return;

    const options = event && event.systemPromptOptions;
    if (!options || typeof options !== 'object') return;

    // The marker is looked for in both halves of the assembled prompt: a host that
    // already carries the block in `systemPrompt` gets no second copy here.
    const replacement = event && typeof event.systemPrompt === 'string' ? event.systemPrompt : '';
    if (replacement.includes(SECTION_MARKER)) return;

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
  workerChildOf,
};
