'use strict';
// S2/S6/T4: the other file this package may write for CodeGraph, next to the MCP entry of `codegraph-mcp-config.js`.
//
// Gentle Shell reads `<config home>/tools.json` as a per-agent overlay on the tools a subagent is given, so this is how
// the four native tools (`codegraph-native-tools.js`) reach each agent: only the names its own role text uses, and no
// server. `gentle-ai-explore` and `gentle-ai-worker` carry all four; `gentle-ai-verify` and the three judge and fix
// agents carry explore, callers and impact, because their texts never search a symbol by name. While `Codegraph+` is On
// and the CLI is installed those names are added; a run also takes back what an earlier version of this package wrote
// there (the `mcp__codegraph` server name in all six, and the `ls` it added to `gentle-ai-explore`), because the native
// tools replace both. Off, or a missing CLI, takes every name this package owns out. Both directions touch nothing else:
// another agent (a `review-*` one included), another tool name, an unknown key and the file's indentation and
// permission bits stay as they are, a file already right is not rewritten, an invalid one is left alone, and an agent
// whose own `remove` list names one of the names keeps the user's decision for that name alone. The S20 edge applies
// again: a `ls` the user put in their own `add` for `gentle-ai-explore` goes too, because the file carries no marker
// saying who wrote it. The write is atomic (`codegraph-mcp-config.js`). Nothing here logs or returns its contents.

const nodeFs = require('node:fs');
const nodePath = require('node:path');
const { cardStyleHome } = require('../cards/card-style.ts');
const { whichCommand } = require('../shared/which-command.ts');
const { indentOf, removeCodegraphServer, writeAtomically } = require('./codegraph-mcp-config.ts');

const TOOLS_FILE = 'tools.json';
/** The MCP server name an earlier version wrote into all six agents, and every tool spelling of it. */
const CODEGRAPH_SERVER_TOOL = 'mcp__codegraph';
/** S20: the directory-listing tool this package added to `gentle-ai-explore` only; the native tools replace it. */
const NATIVE_LS_TOOL = 'ls';
/** The agents whose prompt carries CodeGraph text (`codegraph-rules.js`) and that can use the tools: judges declare them themselves. */
const CODEGRAPH_AGENTS = Object.freeze(['gentle-ai-explore', 'gentle-ai-verify', 'gentle-ai-worker', 'jd-fix-agent', 'jd-judge-a', 'jd-judge-b']);
/** S6/T4: the four native names, and the three the roles that never search a symbol by name hold. */
const ALL_NATIVE_TOOLS = Object.freeze(['explore_code', 'symbol_search', 'callers_of', 'impact_of']);
const READ_NATIVE_TOOLS = Object.freeze(['explore_code', 'callers_of', 'impact_of']);
/** S1: the tests a change reaches and the run of them. The two roles that run tests hold them; the explorers and the judges do not. */
/** The tool this package retired: kept in OWNED_TOOLS only so an overlay that still carries it is cleaned up. */
const RETIRED_AFFECTED_TOOL = 'affected_tests';
const CHANGED_TOOL = 'changed_tests';
const RUN_TOOL = 'run_tests';
const WRITE_NATIVE_TOOLS = Object.freeze([...ALL_NATIVE_TOOLS, CHANGED_TOOL, RUN_TOOL]);
const VERIFY_NATIVE_TOOLS = Object.freeze([...READ_NATIVE_TOOLS, CHANGED_TOOL, RUN_TOOL]);
/** What each agent's own role text uses; `gentle-ai-explore` and `gentle-ai-worker` are the two that search. */
const AGENT_NATIVE_TOOLS = Object.freeze({
  'gentle-ai-explore': ALL_NATIVE_TOOLS,
  'gentle-ai-verify': VERIFY_NATIVE_TOOLS,
  'gentle-ai-worker': WRITE_NATIVE_TOOLS,
  'jd-fix-agent': READ_NATIVE_TOOLS,
  'jd-judge-a': READ_NATIVE_TOOLS,
  'jd-judge-b': READ_NATIVE_TOOLS,
});
/** Every name this package owns in the overlay: what an earlier version wrote, and what it declares now. */
const OWNED_TOOLS = Object.freeze([CODEGRAPH_SERVER_TOOL, NATIVE_LS_TOOL, ...ALL_NATIVE_TOOLS, CHANGED_TOOL, RUN_TOOL, RETIRED_AFFECTED_TOOL]);
const CHILD_ENV = 'GENTLE_PI_AGENTS_CHILD';
const DEFAULT_MODE = 0o644;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** A name this package owns: a native tool matched exactly, `ls` matched exactly, or the server however it is spelled. */
const isOverlayTool = (name) => typeof name === 'string'
  && (OWNED_TOOLS.includes(name) || name.startsWith(`${CODEGRAPH_SERVER_TOOL}__`));

function toolsConfigPath(configHome) {
  return nodePath.join(configHome, TOOLS_FILE);
}

/** S6: the names one agent's own role text uses, in the order a missing entry receives them. */
function overlayToolsFor(agent) {
  return AGENT_NATIVE_TOOLS[agent] || [];
}

/** The names this package owns that one agent should not hold: the server, `ls`, and the native tools its set lacks. */
function unwantedToolsFor(agent) {
  return OWNED_TOOLS.filter((name) => !overlayToolsFor(agent).includes(name));
}

/** The document with each agent's names added, what an earlier version wrote taken back, and the agents that changed. */
function withOverlay(config) {
  const next = { ...config };
  const changed = [];
  for (const agent of CODEGRAPH_AGENTS) {
    const current = config[agent];
    if (current === undefined) {
      next[agent] = { add: [...overlayToolsFor(agent)] };
      changed.push(agent);
      continue;
    }
    if (!isObject(current)) continue;
    if (current.add !== undefined && !Array.isArray(current.add)) continue;
    const add = Array.isArray(current.add) ? current.add : [];
    // S17: the user's `remove` keeps its decision for the name it lists, and for that name alone.
    const remove = Array.isArray(current.remove) ? current.remove : [];
    // S6/T4: the server name and the `ls` an earlier version wrote are taken back out, and so is a native name this
    // agent's set lacks; every other name of the user stays.
    const unwanted = unwantedToolsFor(agent);
    const kept = add.filter((name) => !unwanted.includes(name));
    const wanted = overlayToolsFor(agent).filter((name) => !kept.includes(name) && !remove.includes(name));
    if (wanted.length === 0 && kept.length === add.length) continue;
    next[agent] = { ...current, add: [...kept, ...wanted] };
    changed.push(agent);
  }
  return { next, changed };
}

/** The document without any name this package owns (the server's tool spellings included); an entry left empty goes away. */
function withoutOverlay(config) {
  const next = { ...config };
  const changed = [];
  for (const agent of CODEGRAPH_AGENTS) {
    const current = config[agent];
    if (!isObject(current) || !Array.isArray(current.add)) continue;
    const kept = current.add.filter((name) => !isOverlayTool(name));
    if (kept.length === current.add.length) continue;
    const entry = { ...current };
    if (kept.length > 0) entry.add = kept;
    else delete entry.add;
    if (Object.keys(entry).length === 0) delete next[agent];
    else next[agent] = entry;
    changed.push(agent);
  }
  return { next, changed };
}

async function readText(fs, file) {
  try {
    return { text: await fs.readFile(file, 'utf8') };
  } catch (error) {
    return { error };
  }
}

/** The seams and files one `tools.json` reconciliation is given. */
interface ReconcileOptions {
  fs?: any;
  configHome?: string;
  enabled?: boolean;
}

/** The seams and switches one session-start check is given. */
interface AgentToolsDeps {
  env?: any;
  hasCli?: () => boolean;
  impl?: any;
  enabled?: boolean;
}

/** The seams and switches one `Codegraph+` switch flip is given. */
interface SwitchInput {
  on?: boolean;
  env?: any;
  agentDir?: string;
  configHome?: string;
  impl?: any;
}

/**
 * Makes `tools.json` of one config home carry (`enabled`) or not carry the names this package owns — the native tools
 * each agent's text uses, and never the `mcp__codegraph` server or `ls` of an earlier version. Resolves, never throws:
 * `created` | `updated` (with the `agents` that changed) | `unchanged` | `skipped` (no config home) | `invalid` (left
 * untouched) | `unreadable` (left untouched) | `failed` (the write failed; the original is intact).
 */
async function reconcileAgentTools(options: ReconcileOptions = {}) {
  const fs = options.fs || nodeFs.promises;
  const configHome = options.configHome;
  const enabled = options.enabled === true;
  try {
    if (typeof configHome !== 'string' || configHome.length === 0) return { status: 'skipped', agents: [] };
    const file = toolsConfigPath(configHome);
    const read = await readText(fs, file);

    let config = {};
    let indent = 2;
    let mode = DEFAULT_MODE;
    if (read.error) {
      if (read.error.code !== 'ENOENT') return { status: 'unreadable', agents: [] };
      // Nothing to take out of a file that is not there, and no config home means Gentle Shell is not installed.
      if (!enabled) return { status: 'unchanged', agents: [] };
      const directory = await fs.stat(configHome).catch(() => undefined);
      if (!directory || !directory.isDirectory()) return { status: 'skipped', agents: [] };
    } else {
      try {
        config = JSON.parse(read.text);
      } catch {
        return { status: 'invalid', agents: [] };
      }
      if (!isObject(config)) return { status: 'invalid', agents: [] };
      indent = indentOf(read.text);
      const stat = await fs.stat(file).catch(() => undefined);
      if (stat) mode = stat.mode & 0o777;
    }

    const { next, changed } = enabled ? withOverlay(config) : withoutOverlay(config);
    if (changed.length === 0) return { status: 'unchanged', agents: [] };
    try {
      await writeAtomically(fs, file, `${JSON.stringify(next, null, indent)}\n`, mode);
    } catch {
      return { status: 'failed', agents: [] };
    }
    return { status: read.error ? 'created' : 'updated', agents: changed };
  } catch {
    return { status: 'failed', agents: [] };
  }
}

function notifier(ctx) {
  return (notice) => {
    try {
      if (notice && ctx && ctx.ui && typeof ctx.ui.notify === 'function') ctx.ui.notify(notice.text, notice.level);
    } catch {
      // A dead UI never fails the check.
    }
  };
}

/** What the user is told about `tools.json`; a file already right says nothing. */
function toolsNotice(result, enabled) {
  if (!result) return undefined;
  if (result.status === 'created' || result.status === 'updated') {
    return {
      text: enabled
        ? 'CodeGraph added to the agents in tools.json · run /reload to apply'
        : 'CodeGraph removed from the agents in tools.json · run /reload to apply',
      level: 'info',
    };
  }
  if (result.status === 'invalid' || result.status === 'unreadable' || result.status === 'failed') {
    return { text: `could not check tools.json (${result.status}); the file was left untouched`, level: 'warning' };
  }
  return undefined;
}

/**
 * The session-start check: once per process, in the primary session only, `tools.json` is made to follow what is true now —
 * `Codegraph+` On AND the CLI installed adds the entry; anything else takes it out. A switch changed while no session ran,
 * or a CLI that went away, is corrected here. Never awaited by the host, never able to fail it.
 */
function registerAgentToolsSync(pi, deps: AgentToolsDeps = {}) {
  const env = deps.env || process.env;
  if (typeof pi?.on !== 'function') return { registered: false };
  if (env[CHILD_ENV] === '1') return { registered: false };
  const hasCli = typeof deps.hasCli === 'function' ? deps.hasCli : () => whichCommand('codegraph', { env }) !== null;
  const impl = { reconcileAgentTools, ...(deps.impl || {}) };
  let checked = false;
  const check = async (ctx) => {
    try {
      const enabled = deps.enabled === true && hasCli() === true;
      const result = await impl.reconcileAgentTools({ configHome: cardStyleHome(env), enabled });
      notifier(ctx)(toolsNotice(result, enabled));
    } catch {
      // The overlay is never worth stopping a session.
    }
  };
  // The host does not await a session_start handler and rejects one that returns a promise: the check is started, not returned.
  pi.on('session_start', (_event, ctx) => {
    if (checked) return;
    checked = true;
    void check(ctx);
  });
  return { registered: true };
}

/**
 * The moment `Codegraph+` is switched: On takes this package's MCP entry out of `<agent dir>/mcp.json` — the native tools
 * replace it — and adds the agents, so the next `/reload` already has both; Off only takes the agents out and leaves the
 * user's MCP configuration alone. One file's failure never stops the other. Resolves with each file's status, never throws.
 */
async function applyCodegraphSwitch({ on, env = process.env, agentDir, configHome, impl = {} }: SwitchInput = {}) {
  const remove = impl.removeCodegraphServer || removeCodegraphServer;
  const reconcile = impl.reconcileAgentTools || reconcileAgentTools;
  const result: Record<string, any> = {};
  if (on === true) {
    try {
      result.mcp = await remove({ agentDir });
    } catch {
      result.mcp = { status: 'failed' };
    }
  }
  try {
    result.tools = await reconcile({ configHome: configHome ?? cardStyleHome(env), enabled: on === true });
  } catch {
    result.tools = { status: 'failed', agents: [] };
  }
  return result;
}

module.exports = {
  AGENT_NATIVE_TOOLS,
  CODEGRAPH_AGENTS,
  CODEGRAPH_SERVER_TOOL,
  NATIVE_LS_TOOL,
  OWNED_TOOLS,
  TOOLS_FILE,
  applyCodegraphSwitch,
  reconcileAgentTools,
  registerAgentToolsSync,
  toolsConfigPath,
};
