'use strict';
// S2/T4: the one entry this package may touch in the user's MCP configuration, and the only thing it does with it is
// take it back out. `removeCodegraphServer` deletes `mcpServers.codegraph` of `<agent dir>/mcp.json` ONLY when the entry
// is the one this package wrote: the same four fields, the same arguments, the same allowlist, nothing else but Pi's own
// `enabled: true` default. Any other entry is the user's (a `hidden` server, an extra env key, a tool list of their own,
// a field of their own, `enabled: false`), so it stays and is reported. Every other server, key and field is kept,
// `mcpServers` left empty stays `{}`, the file is rewritten only when the entry went, atomically (a temp file in the same
// directory, then a rename) and with its permission bits; a file that is not valid JSON, or whose `mcpServers` is not an
// object, is left untouched and reported. The configuration may hold secrets, so nothing here logs or returns its
// contents: a result carries a status alone.

const nodeFs = require('node:fs');
const nodePath = require('node:path');

const CONFIG_FILE = 'mcp.json';

const TOOLS_VAR = 'CODEGRAPH_MCP_TOOLS';

/** The entry this package wrote; an entry equal to it, field for field, is the one that is removed. */
const CODEGRAPH_SERVER = Object.freeze({
  command: 'codegraph',
  args: Object.freeze(['serve', '--mcp']),
  exposure: 'direct',
  env: Object.freeze({ [TOOLS_VAR]: 'explore,search,callers,impact' }),
});

function mcpConfigPath(agentDir) {
  return nodePath.join(agentDir, CONFIG_FILE);
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sameArgs = (value) =>
  Array.isArray(value) && value.length === CODEGRAPH_SERVER.args.length && value.every((arg, i) => arg === CODEGRAPH_SERVER.args[i]);
const sameKeys = (value, wanted) => {
  const keys = Object.keys(value);
  return keys.length === wanted.length && wanted.every((key) => Object.hasOwn(value, key));
};
/**
 * The one field Pi's own default adds to a server entry, which this package never wrote: it is our entry whether it is
 * missing or exactly `true`. `enabled: false` is the user switching it off, so that entry is theirs.
 */
const OPTIONAL_KEY = 'enabled';

/** The indentation of an existing document, so a rewrite keeps the shape the user chose. */
function indentOf(text): string | number {
  const match = /\n([ \t]+)"/.exec(text);
  return match ? match[1] : 2;
}

/**
 * Whether this entry is the one this package wrote: the same four fields with the same values, one allowlist key and no
 * key beyond them, except Pi's own `enabled: true` default. A `hidden` exposure, a second env key, another allowlist, an
 * extra field, a per-tool `toolExposure`, or `enabled: false` all make it the user's.
 */
function isOurEntry(entry) {
  if (!isObject(entry)) return false;
  const required = Object.keys(CODEGRAPH_SERVER);
  if (Object.keys(entry).some((key) => key !== OPTIONAL_KEY && !required.includes(key))) return false;
  if (!required.every((key) => Object.hasOwn(entry, key))) return false;
  if (Object.hasOwn(entry, OPTIONAL_KEY) && entry[OPTIONAL_KEY] !== true) return false;
  if (entry.command !== CODEGRAPH_SERVER.command) return false;
  if (!sameArgs(entry.args)) return false;
  if (entry.exposure !== CODEGRAPH_SERVER.exposure) return false;
  if (!isObject(entry.env) || !sameKeys(entry.env, [TOOLS_VAR])) return false;
  return entry.env[TOOLS_VAR] === CODEGRAPH_SERVER.env[TOOLS_VAR];
}

async function readText(fs, file) {
  try {
    return { text: await fs.readFile(file, 'utf8') };
  } catch (error) {
    return { error };
  }
}

async function writeAtomically(fs, file, text, mode) {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(temp, text, { mode });
    // writeFile keeps the umask on a new file, so the mode is applied again: the original's bits, or owner-only.
    await fs.chmod(temp, mode);
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** The seams and files one MCP configuration takeover is given. */
interface RemoveOptions {
  fs?: any;
  agentDir?: string;
}

/**
 * Takes this package's CodeGraph entry out of the global MCP configuration, so the native tools replace it. Resolves,
 * never throws: `removed` | `kept` (an entry is there, but it is not exactly ours) | `absent` (no entry, or no file) |
 * `skipped` (no agent directory) | `invalid` (left untouched) | `unreadable` (left untouched) | `failed` (the write
 * failed; the original is intact).
 */
async function removeCodegraphServer(options: RemoveOptions = {}) {
  const fs = options.fs || nodeFs.promises;
  const agentDir = options.agentDir;
  try {
    if (typeof agentDir !== 'string' || agentDir.length === 0) return { status: 'skipped' };
    const file = mcpConfigPath(agentDir);
    const read = await readText(fs, file);

    let config;
    let indent: string | number = 2;
    let mode = 0o600;
    if (read.error) {
      if (read.error.code !== 'ENOENT') return { status: 'unreadable' };
      return { status: 'absent' };
    }
    try {
      config = JSON.parse(read.text);
    } catch {
      return { status: 'invalid' };
    }
    if (!isObject(config)) return { status: 'invalid' };
    indent = indentOf(read.text);
    const stat = await fs.stat(file).catch(() => undefined);
    if (stat) mode = stat.mode & 0o777;

    const servers = config.mcpServers;
    if (servers !== undefined && !isObject(servers)) return { status: 'invalid' };
    if (!isObject(servers) || !Object.hasOwn(servers, 'codegraph')) return { status: 'absent' };
    if (!isOurEntry(servers.codegraph)) return { status: 'kept' };

    const rest = { ...servers };
    delete rest.codegraph;
    const next = { ...config, mcpServers: rest };
    try {
      await writeAtomically(fs, file, `${JSON.stringify(next, null, indent)}\n`, mode);
    } catch {
      return { status: 'failed' };
    }
    return { status: 'removed' };
  } catch {
    return { status: 'failed' };
  }
}

module.exports = { CODEGRAPH_SERVER, CONFIG_FILE, indentOf, isOurEntry, mcpConfigPath, removeCodegraphServer, writeAtomically };
