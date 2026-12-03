'use strict';
// The `## Code exploration` section of a session's system prompt, one text per role.
//
// It rides `systemPromptOptions.appendSystemPrompt` like the `## ODD worktrees`
// block: appended after the harness's own text, never returned as a replacement
// `systemPrompt` (a host may drop it and it would erase the harness text), and
// skipped when the heading is already there. Nothing here probes, runs or writes
// CodeGraph: the section only tells a session that already holds a CodeGraph
// tool how to use it. A session with no such tool, and a `review-*` agent, get
// nothing. A text never names a tool its session does not hold, and a child role
// gets no text where there is no index or checkout to use. The text of each role
// is a Markdown file under `codegraph-prompt/`, so it can be read and edited as
// prose. The heading it reaches the prompt with is `## Code exploration`; the
// module, the switch and the prompt directory keep their CodeGraph names.

const fs = require('node:fs');
const path = require('node:path');

const SECTION_MARKER = '## Code exploration';
const PROMPT_DIR = path.join(__dirname, 'codegraph-prompt');

const NATIVE_TOOL = 'codegraph';
const MCP_TOOL = 'mcp__codegraph__codegraph_explore';
const MCP_PREFIX = 'mcp__codegraph__codegraph_';
const MCP_WILDCARD = 'mcp__codegraph__*';
const MCP_SERVER = 'mcp__codegraph';

// S17: the native directory-listing tool. It is named explicitly, so neither the MCP wildcard nor the native
// `codegraph` tool ever stands in for it.
const NATIVE_LS = 'ls';
// A line that acts with the native `ls`: its own step, or the judge's standalone line.
const MENTIONS_LS = /`ls`/;
// The one sentence that names `ls` and always stays: it prohibits the shell form, it does not act with the tool.
const PROHIBITION = /Never use `/;

// The gate of every text: the tool a session must hold to get one, and the step that always stays.
const GATE_TOOL = 'explore';

// The full names a numbered step may name; the short form is prose after the first mention.
const NAMED_TOOL = /`mcp__codegraph__codegraph_([a-z][a-z0-9_]*)`/g;

// A numbered step of a text: its body, so it can be dropped whole or renumbered.
const NUMBERED_STEP = /^\d+\. (.*)$/;

const VARIANTS = ['orchestrator', 'explore', 'verify', 'worker', 'fix', 'judge', 'generic'];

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
// selected list yet when `before_agent_start` runs). Concrete availability wins: once the selection names a CodeGraph
// tool, the requested list says nothing about what this session holds, so a child that holds only `explore` is never
// told about the four it lacks because its host also requested the wildcard. The native `ls` follows the same
// authority: a non-empty selection is what decides it, so the requested list never adds it; only an empty selection
// lets the request decide, as it does for a child whose selection is not populated (S19a).
function sessionTools(selectedTools, requestedEnv, child) {
  const selected = Array.isArray(selectedTools) ? selectedTools.filter((tool) => typeof tool === 'string') : [];
  const requestedAll = child && typeof requestedEnv === 'string'
    ? requestedEnv.split(',').map((tool) => tool.trim()).filter(Boolean)
    : [];
  const requested = selected.some(isCodegraphTool) ? [] : requestedAll.filter((tool) => tool !== NATIVE_LS);
  const requestedLs = selected.length === 0 ? requestedAll.filter((tool) => tool === NATIVE_LS) : [];
  return [...new Set([...selected, ...requested, ...requestedLs])];
}

// Every spelling a CodeGraph tool arrives in: the native tool, the MCP server as a whole (the bare `mcp__codegraph`
// and the `mcp__codegraph__*` wildcard mean the same thing), and each exposed `mcp__codegraph__codegraph_<name>`.
function isCodegraphTool(tool) {
  return tool === NATIVE_TOOL || tool === MCP_SERVER || tool.startsWith(`${MCP_SERVER}__`);
}

// Whether the session holds every tool the server lists.
function holdsAllCodegraphTools(tools) {
  return tools.includes(NATIVE_TOOL) || tools.includes(MCP_SERVER) || tools.includes(MCP_WILDCARD);
}

function holdsCodegraph(tools) {
  return tools.includes(MCP_TOOL) || holdsAllCodegraphTools(tools);
}

// Every CodeGraph tool the session holds: `null` when it holds all of them (the native tool, or the MCP server however
// it is spelled), otherwise the names behind `mcp__codegraph__codegraph_<name>`.
function heldCodegraphTools(tools) {
  if (holdsAllCodegraphTools(tools)) return null;
  const names = new Set();
  for (const tool of tools) if (tool.startsWith(MCP_PREFIX)) names.add(tool.slice(MCP_PREFIX.length));
  return names;
}

/**
 * The text as this session can follow it: a numbered step that names a CodeGraph tool the session does not hold is
 * dropped, and the survivors are renumbered from 1, because a step whose tool is absent is not a step the model can
 * take. `explore` is the gate — every session that gets a text holds it — so its step always stays and the workflow
 * keeps its order. A numbered step or a standalone line whose action is the native `ls` is dropped the same way when
 * the session does not hold `ls`; the prohibition sentence is never dropped, because it negates the tool instead of
 * acting with it. Prose that is not a step is kept as it is.
 */
function toolBoundedText(text, tools) {
  if (typeof text !== 'string' || text.length === 0) return text;
  const list = Array.isArray(tools) ? tools : [];
  const held = heldCodegraphTools(list);
  const heldLs = list.includes(NATIVE_LS);
  if (held === null && heldLs) return text;
  const kept = [];
  let number = 0;
  for (const line of text.split('\n')) {
    const step = line.match(NUMBERED_STEP);
    if (!heldLs && MENTIONS_LS.test(step ? step[1] : line) && !PROHIBITION.test(step ? step[1] : line)) continue;
    if (!step) {
      kept.push(line);
      continue;
    }
    if (held !== null && [...step[1].matchAll(NAMED_TOOL)].some((match) => match[1] !== GATE_TOOL && !held.has(match[1]))) continue;
    number += 1;
    kept.push(`${number}. ${step[1]}`);
  }
  return kept.join('\n');
}

function isReviewer(agent) {
  return typeof agent === 'string' && agent.startsWith('review-');
}

// A primary session gets the orchestrator's text, a named gentle-shell agent its
// own, and any other child (unknown or unreadable name) the generic one.
function variantFor({ child, agent }) {
  if (child !== true) return 'orchestrator';
  if (typeof agent !== 'string' || agent.length === 0) return 'generic';
  return VARIANT_BY_AGENT[agent] || 'generic';
}

function readVariant(variant, dir) {
  try {
    const text = fs.readFileSync(path.join(dir, `${variant}.md`), 'utf8').trim();
    return text.startsWith(SECTION_MARKER) ? text : null;
  } catch {
    return null;
  }
}

// A file that cannot be used falls back to the generic text; a generic text
// that cannot be used is no section, never a broken session.
function sectionText(variant, dir = PROMPT_DIR) {
  return readVariant(variant, dir) || (variant === 'generic' ? null : readVariant('generic', dir));
}

function separatorFor(existing) {
  if (existing.endsWith('\n\n')) return '';
  if (existing.endsWith('\n')) return '\n';
  return '\n\n';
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
function inIndexScope(cwd, deps = {}) {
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

function appendCodegraphSection(event, deps = {}) {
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
  toolBoundedText,
  agentNameFromArgv,
  variantFor,
  sectionText,
  VARIANTS,
  VARIANT_BY_AGENT,
  PROMPT_DIR,
  SECTION_MARKER,
};
