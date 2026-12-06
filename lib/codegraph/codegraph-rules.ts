'use strict';
// The `## Code exploration` section of a session's system prompt, one text per role.
//
// It rides `systemPromptOptions.appendSystemPrompt` like the `## ODD worktrees`
// block: appended after the harness's own text, never returned as a replacement
// `systemPrompt` (a host may drop it and it would erase the harness text), and
// skipped when the heading is already there. Nothing here probes, runs or writes
// an index: the section only tells a session that already holds the native
// `explore_code` tool how to use it. Detection keys on the four native names this
// package registers (`explore_code`, `symbol_search`, `callers_of`, `impact_of`)
// and on nothing else: neither the MCP spellings an earlier version used nor a
// `codegraph` tool count, so a session holding only those gets no section. A
// session with no native tool, a `review-*` agent and a child whose agent name has
// no text of its own get nothing: there is no generic role. A text never names a
// tool its session does not hold, and a child role gets no text where there is no
// index or checkout to use. The text of each role is a Markdown file under
// `assets/prompts/codegraph/`, so it can be read and edited as prose; a role whose file is
// missing or does not open with the heading is no section at all, never another
// role's text. The heading it reaches the prompt with is `## Code exploration`;
// the module, the switch and the prompt directory keep their CodeGraph names.

const fs = require('node:fs');
const path = require('node:path');

const SECTION_MARKER = '## Code exploration';
const PROMPT_DIR = path.join(__dirname, '..', '..', 'assets', 'prompts', 'codegraph');

// T2/S6: the four native tools the user fixed. They say what the tool does and never name the program behind it; a
// text names only the ones its session holds.
const NATIVE_TOOLS = Object.freeze(['explore_code', 'symbol_search', 'callers_of', 'impact_of', 'changed_tests', 'run_tests']);

// The gate of every text: the tool a session must hold to get one, and the step that always stays.
const GATE_TOOL = 'explore_code';

// S17: the native directory-listing tool. It is named explicitly, so no native tool ever stands in for it.
const NATIVE_LS = 'ls';
// A line that acts with the native `ls`: its own step, or the judge's standalone line.
const MENTIONS_LS = /`ls`/;

// The native name a numbered step backticks; a step naming one the session does not hold is dropped whole.
const NAMED_TOOL = new RegExp(`\`(${NATIVE_TOOLS.join('|')})\``, 'g');

// A numbered step of a text: its body, so it can be dropped whole or renumbered.
const NUMBERED_STEP = /^\d+\. (.*)$/;

const VARIANTS = ['orchestrator', 'explore', 'verify', 'worker', 'fix', 'judge'];

// The gentle-shell agents that have a text of their own. Both judges share one.
const VARIANT_BY_AGENT = {
  'gentle-ai-explore': 'explore',
  'gentle-ai-verify': 'verify',
  'gentle-ai-worker': 'worker',
  'jd-fix-agent': 'fix',
  'jd-judge-a': 'judge',
  'jd-judge-b': 'judge',
};

const SUBAGENT_DIR_PREFIX = 'gentle-pi-subagent-';

// The agent name of a subagent child, read from its own argv
// (`gentle-pi-subagent-<agent>-<random>/...`). Undefined in the primary
// session. A name outside the table keeps the directory's spelling, so a
// `review-*` child is still recognised by its prefix. Never throws.
function agentNameFromArgv(argv) {
  if (!Array.isArray(argv)) return undefined;
  for (const arg of argv) {
    if (typeof arg !== 'string') continue;
    const at = arg.lastIndexOf(SUBAGENT_DIR_PREFIX);
    if (at < 0) continue;
    const rest = arg.slice(at + SUBAGENT_DIR_PREFIX.length);
    const end = rest.search(/[\\/]/);
    const directory = (end < 0 ? rest : rest.slice(0, end)).trim();
    if (directory.length === 0) continue;
    for (const name of Object.keys(VARIANT_BY_AGENT)) {
      if (directory === name || directory.startsWith(`${name}-`)) return name;
    }
    return directory;
  }
  return undefined;
}

// The session's tools: the selected ones, plus in a child the ones the host requested for it (MCP tools are not in the
// selected list yet when `before_agent_start` runs). Concrete availability wins: once the selection names a native
// tool, the requested list says nothing about what this session holds, so a child that holds only `explore_code` is
// never told about the three it lacks because its host also requested them. The native `ls` follows the same
// authority: a non-empty selection is what decides it, so the requested list never adds it; only an empty selection
// lets the request decide, as it does for a child whose selection is not populated (S19a).
function sessionTools(selectedTools, requestedEnv, child) {
  const selected = Array.isArray(selectedTools) ? selectedTools.filter((tool) => typeof tool === 'string') : [];
  const requestedAll = child && typeof requestedEnv === 'string'
    ? requestedEnv.split(',').map((tool) => tool.trim()).filter(Boolean)
    : [];
  // S5: a non-empty selection is the whole truth about what the session holds, so a tool the host merely requested for
  // it is not added; the request decides only when the selection is populated by nothing (S19a), as for `ls`.
  const requested = selected.length === 0 ? requestedAll.filter((tool) => tool !== NATIVE_LS) : [];
  const requestedLs = selected.length === 0 ? requestedAll.filter((tool) => tool === NATIVE_LS) : [];
  return [...new Set([...selected, ...requested, ...requestedLs])];
}

// A tool this package registers natively; any one of them makes the session's own selection the authority.
function isNativeTool(tool) {
  return NATIVE_TOOLS.includes(tool);
}

// Whether the session may receive a section: it holds the gate.
function holdsCodegraph(tools) {
  return Array.isArray(tools) && tools.includes(GATE_TOOL);
}

// The native tools the session holds. Never `null`: an empty Set is a session that holds none.
function heldCodegraphTools(tools) {
  const list = Array.isArray(tools) ? tools : [];
  return new Set(NATIVE_TOOLS.filter((name) => list.includes(name)));
}

/**
 * The text as this session can follow it: a numbered step that names a native tool the session does not hold is
 * dropped, and the survivors are renumbered from 1, because a step whose tool is absent is not a step the model can
 * take. `explore_code` is the gate — every session that gets a text holds it — so its step always stays and the
 * workflow keeps its order. A numbered step or a standalone line whose action is the native `ls` is dropped the same
 * way when the session does not hold `ls`. Prose that is not a step is kept as it is.
 */
function toolBoundedText(text, tools) {
  if (typeof text !== 'string' || text.length === 0) return text;
  const list = Array.isArray(tools) ? tools : [];
  const held = heldCodegraphTools(list);
  const heldLs = list.includes(NATIVE_LS);
  if (held.size === NATIVE_TOOLS.length && heldLs) return text;
  const kept = [];
  let number = 0;
  for (const line of text.split('\n')) {
    const step = line.match(NUMBERED_STEP);
    if (!heldLs && MENTIONS_LS.test(step ? step[1] : line)) continue;
    if (!step) {
      kept.push(line);
      continue;
    }
    if ([...step[1].matchAll(NAMED_TOOL)].some((match) => match[1] !== GATE_TOOL && !held.has(match[1]))) continue;
    number += 1;
    kept.push(`${number}. ${step[1]}`);
  }
  return kept.join('\n');
}

function isReviewer(agent) {
  return typeof agent === 'string' && agent.startsWith('review-');
}

// A primary session gets the orchestrator's text and a named gentle-shell agent its
// own; a child with no text of its own — an unknown agent name, one that cannot be
// read, or none at all — gets `null`, which is no section.
function variantFor({ child, agent }) {
  if (child !== true) return 'orchestrator';
  if (typeof agent !== 'string' || agent.length === 0) return null;
  return VARIANT_BY_AGENT[agent] || null;
}

function readVariant(variant, dir) {
  try {
    const text = fs.readFileSync(path.join(dir, `${variant}.md`), 'utf8').trim();
    return text.startsWith(SECTION_MARKER) ? text : null;
  } catch {
    return null;
  }
}

// The variant's own text or nothing: a missing or heading-less file is no section,
// never another role's text, so a role can never inherit one it was not given.
function sectionText(variant, dir = PROMPT_DIR) {
  return readVariant(variant, dir);
}

function separatorFor(existing) {
  if (existing.endsWith('\n\n')) return '';
  if (existing.endsWith('\n')) return '\n';
  return '\n\n';
}

/** The two predicates a section's scope is asked through: an index hold of a directory, and a path's existence. */
interface IndexScopeDeps {
  indexed?: (dir: string) => boolean;
  exists?: (path: string) => boolean;
}

/** The session facts a section is built from: the environment, the argv and the directory to scope. */
interface SectionDeps extends IndexScopeDeps {
  env?: any;
  argv?: string[];
  cwd?: string;
  dir?: string;
}

// Append the section for this session to
// `event.systemPromptOptions.appendSystemPrompt`. Returns nothing: the mutation
// is the whole contract. `ODD_WORKTREE_PROMPT=0` turns it off together with the
// worktrees block.
/**
 * Whether the session's directory is worth advising: where an index holds the project at or above it, or in a git
 * checkout (`.git`, a file in a linked worktree), where the package creates the index. Anywhere else the text only
 * costs context and points at a tool that cannot answer. An unknown directory keeps advising, and so does an index
 * question the caller did not answer: this module holds no index knowledge of its own, so it asks through the two
 * predicates it is given and keeps the section when either is missing.
 */
function inIndexScope(cwd, deps: IndexScopeDeps = {}) {
  if (typeof cwd !== 'string' || cwd.length === 0) return true;
  const indexed = deps && deps.indexed;
  const exists = deps && deps.exists;
  if (typeof indexed !== 'function' || typeof exists !== 'function') return true;
  let dir = path.resolve(cwd);
  for (;;) {
    if (indexed(dir) || exists(path.join(dir, '.git'))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

function appendCodegraphSection(event, deps: SectionDeps = {}) {
  try {
    const env = (deps && deps.env) || process.env;
    if (env.ODD_WORKTREE_PROMPT === '0') return;
    const options = event && event.systemPromptOptions;
    if (!options || typeof options !== 'object') return;

    const child = env.GENTLE_PI_AGENTS_CHILD === '1';
    const agent = child ? agentNameFromArgv((deps && deps.argv) || process.argv) : undefined;
    if (isReviewer(agent)) return;
    const tools = sessionTools(options.selectedTools, env.GENTLE_PI_AGENTS_REQUESTED_TOOLS, child);
    if (!holdsCodegraph(tools)) return;
    const variant = variantFor({ child, agent });
    if (variant === null) return;
    // The orchestrator's text is not scoped: it may point `projectPath` at another checkout, which the real MCP
    // supports, so the omission is the child roles' business alone.
    if (variant !== 'orchestrator' && !inIndexScope(deps && deps.cwd, deps || {})) return;

    const text = sectionText(variant, deps && deps.dir);
    if (text === null || text === undefined) return;
    const section = toolBoundedText(text, tools);
    const existing = typeof options.appendSystemPrompt === 'string' ? options.appendSystemPrompt : '';
    if (existing.includes(SECTION_MARKER)) return;
    options.appendSystemPrompt = existing.length === 0
      ? section
      : `${existing}${separatorFor(existing)}${section}`;
  } catch {
    // The prompt block must never break a session.
  }
}

module.exports = {
  appendCodegraphSection,
  inIndexScope,
  sessionTools,
  holdsCodegraph,
  heldCodegraphTools,
  toolBoundedText,
  agentNameFromArgv,
  variantFor,
  sectionText,
  VARIANTS,
  VARIANT_BY_AGENT,
  PROMPT_DIR,
  SECTION_MARKER,
};
