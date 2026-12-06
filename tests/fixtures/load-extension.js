'use strict';
// Shared loader for the standalone extension: the extension is plain JS under
// a .ts name, so a test copies it to a scratch .mjs with the two Pi package
// imports stubbed and imports it with a fake `pi` object. The lib override
// points the copied module at this package's own lib/ directory.
//
// S4 (T10): `extensions/` may hold SEVERAL entry points, and Pi discovers every
// top-level `extensions/*.ts` and every `extensions/*/index.ts` as its own
// extension loaded on its own. So the loader loads each of them, one scratch copy
// per entry, all against the SAME fake `pi`, in alphabetical order of path, and
// merges what they register in that load order. With one entry — today's tree — it
// is the single copy it always was.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// The CodeGraph wiring writes `<agent dir>/mcp.json` and `<config home>/tools.json` when a session
// starts, so no suite may reach the developer's real Pi directories: every process that loads this
// fixture gets scratch ones, removed when it exits. A suite that needs its own sets them itself.
const scratchPi = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-fixture-pi-'));
// The automatic index stays off in suites: a scratch checkout is a git repo, and a real `codegraph init` there would spawn
// the CLI, delay the host's session start and speak into suites that assert silence. The suites that exercise the index
// pass their own seams (tools/codegraph-index.test.js, tools/codegraph-session.test.js).
process.env.ODD_WORKTREE_CODEGRAPH_INDEX = '0';
process.env.PI_CODING_AGENT_DIR = path.join(scratchPi, 'agent');
process.env.GENTLE_PI_CONFIG_HOME = path.join(scratchPi, 'gentle-ai');
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
fs.mkdirSync(process.env.GENTLE_PI_CONFIG_HOME, { recursive: true });
process.on('exit', () => {
  try {
    fs.rmSync(scratchPi, { recursive: true, force: true });
  } catch {
    // A scratch directory that cannot be removed is the OS temp directory's to clean.
  }
});

const LIB_DIR = path.resolve(__dirname, '../../lib');
const EXTENSIONS_DIR = path.resolve(__dirname, '../../extensions');
const SRC = path.resolve(EXTENSIONS_DIR, 'odd-worktree-tools.ts');
// The shell API's real slot, read here the way the extension and its own suites read
// it: the one published object, never an import.
const SHELL_SLOT = Symbol.for('odd-worktree/shell-api/v1');

// T3/L12 and S1: the native CodeGraph tool names the package registers. `expectedAgentTools(base)` is `base` plus those
// five, sorted, exactly when the CodeGraph CLI resolves on this process's PATH — the same probe the extension's own
// registration gate and `settleInstall` below use — and `base` (sorted) otherwise. Every suite that asserts a literal
// tool list reads it from here, so none of them can drift from that gate: the list is the package's own tools with the
// CLI absent, and the same list plus the five native ones with it installed.
const NATIVE_TOOL_NAMES = Object.freeze(['explore_code', 'symbol_search', 'callers_of', 'impact_of', 'changed_tests', 'run_tests']);

function expectedAgentTools(base) {
  const names = Array.isArray(base) ? [...base] : [];
  const hasCli = require('../../lib/shared/which-command.ts').whichCommand('codegraph', { env: process.env }) !== null;
  if (hasCli) names.push(...NATIVE_TOOL_NAMES);
  return names.sort();
}

const TYPE_STUB = [
  'const Type = {',
  '  Object: (props) => ({ type: "object", properties: props }),',
  '  String: (opts) => ({ type: "string", ...(opts || {}) }),',
  '  Number: (opts) => ({ type: "number", ...(opts || {}) }),',
  '  Array: (items, opts) => ({ type: "array", items, ...(opts || {}) }),',
  '  Boolean: (opts) => ({ type: "boolean", ...(opts || {}) }),',
  '  Optional: (schema) => ({ ...schema, optional: true }),',
  '};',
].join('\n');

// S2/S3 (native-shell API T5): an entry statically imports the shell API from
// `../lib/shell-api/extension.ts` — odd-worktree's own code, which publishes the API slot at
// module load and arms the shell surfaces. A plain-JS suite may import neither a `.ts` file nor
// its TypeScript graph, so that import is stubbed here exactly like the two Pi package imports:
// the scratch `.mjs` gets a no-op factory and the slot is whatever the fixture publishes (see
// `installDefaultShellApi`).
const SHELL_API_IMPORT = 'import shellApiExtension from "../lib/shell-api/extension.ts";';
const SHELL_API_STUB = 'const shellApiExtension = () => {};';

// Every import this plain-JS copy cannot carry, as the exact text an entry writes and the stub it
// gets instead. An entry declares only what it uses — an entry that imports none of these is
// stubbed for none of them and must not fail for it.
const IMPORTS_TO_STUB = [
  ['import { Type } from "@earendil-works/pi-ai";', TYPE_STUB],
  ['import { defineTool } from "@earendil-works/pi-coding-agent";', 'const defineTool = (def) => def;'],
  [SHELL_API_IMPORT, SHELL_API_STUB],
  // S4 (T10): a grouped entry that gates on the published slot imports the shell API's own
  // `lib/shell-api/api.ts` for the ONE thing that import does at module load — publish the object, so
  // the gate answers the same way whatever order the host picked. A plain-JS suite cannot import a
  // `.ts` graph, and the fixture publishes the slot itself unless a suite opted out
  // (`installDefaultShellApi`), so the import is dropped here exactly like `extension.ts` above.
  ['import "../../lib/shell-api/api.ts";', ''],
];

function stubOnce(source, needle, replacement) {
  if (source.includes(needle) === false) return null;
  return source.split(needle).join(replacement);
}

// S4 (T10): the entry points Pi would load from `extensions/`, in the order it loads them. A
// top-level `*.ts` is an extension; so is a directory's `index.ts`. Anything else there — a
// helper module, a fixture — is not an entry, and a stray `.ts` would otherwise load as one.
function entryPoints() {
  const found = [];
  for (const entry of fs.readdirSync(EXTENSIONS_DIR, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.ts')) found.push(path.join(EXTENSIONS_DIR, entry.name));
    else if (entry.isDirectory()) {
      const index = path.join(EXTENSIONS_DIR, entry.name, 'index.ts');
      if (fs.existsSync(index)) found.push(index);
    }
  }
  return found.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

// Every RELATIVE import specifier in a scratch copy — `from "../lib/x.ts"`, `import("../lib/y.ts")`,
// `import "../lib/z.ts"` — names a file relative to where the ORIGINAL entry sits, and a copy in a
// temp directory would resolve it against the temp directory instead. Each one is rewritten to the
// absolute `file://` URL of the real file, resolved from the original entry's own location, so the
// entry's imports — the shared `lib/extension-support/` seam among them — resolve wherever the copy
// is written.
//
// S4 (T10): the URL carries a per-load id. The host loads each extension with jiti
// `moduleCache: false`, so no load ever shares in-memory module state with another — not with a
// sibling entry, not with the next `/reload`. A real file URL is cached by Node per process, which
// would hand every later load the FIRST load's module and hide exactly the reload behaviour the
// package is built on (its own require-cache purge included), so each load asks for its own copy by
// a distinct URL.
const RELATIVE_SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"'\n]+)\2/g;

let loadCount = 0;

function rewriteRelativeSpecifiers(source, entryPath, loadId) {
  return source.replace(RELATIVE_SPECIFIER, (match, prefix, quote, specifier) => {
    const target = path.resolve(path.dirname(entryPath), specifier);
    if (fs.existsSync(target) === false) {
      throw new Error(`cannot resolve ${specifier} from ${entryPath}: no file at ${target}`);
    }
    return `${prefix}${quote}${pathToFileURL(target).href}?odd-load=${loadId}${quote}`;
  });
}

// The stubbed source is read once per entry per process; a test that asserts on the
// source itself reads the file (`SRC` is the monolith's). With an argument it answers that ONE
// entry — the module a single entry's own load would compile (`loadExtension` loads the whole
// directory that way, one scratch module per entry). With no argument it answers every entry as ONE
// module that registers them all in load order (see `composedSource`), which is what a suite written
// when the package had a single entry means by "the extension".
// Each CALL is one load, so each call rewrites the relative imports against a fresh module graph.
const stubbed = new Map();

function stubbedSource(entryPath) {
  if (entryPath === undefined) return composedSource();
  let source = stubbed.get(entryPath);
  if (source === undefined) {
    source = fs.readFileSync(entryPath, 'utf8');
    for (const [needle, replacement] of IMPORTS_TO_STUB) {
      source = stubOnce(source, needle, replacement) ?? source;
    }
    // A Pi package import this loader does not know would reach a plain-JS suite as a package it
    // cannot resolve, so it stays a hard failure — but only where it is actually imported.
    const unstubbed = source.match(/from\s*"@earendil-works\/[^"]*"/g) ?? [];
    if (unstubbed.length > 0) {
      throw new Error(`expected the Pi package imports stubbed, found ${unstubbed.join(', ')} in ${entryPath}`);
    }
    stubbed.set(entryPath, source);
  }
  loadCount += 1;
  return rewriteRelativeSpecifiers(source, entryPath, loadCount);
}

// S4 (T10): `extensions/` holds several entries, and a suite that says "the extension" means the
// package. Those suites were written against ONE module with one default export, so the no-argument
// form builds one: every entry's `import` declarations are merged into a single header (two entries
// import the same seam, and a module binds a name once), each entry's default export becomes a named
// function, and one default export calls them in the order Pi loads them. Every entry's text is
// still in the result, so a suite that asserts on a string reads the whole package; a suite that
// loads it still gets one factory, and the named exports of the entry that has them.
//
// Two consequences of composing rather than loading each entry as its own module (which is what
// `loadExtension` and the host do): the entries share one module instance of what they both import,
// and a top-level binding two entries declare independently would collide. The first is harmless for
// a suite that asserts on what is registered; the second throws with the file named, never silently.
const DEFAULT_EXPORT = /^export default function\s*([A-Za-z0-9_$]*)\s*\(/m;

function composedSource() {
  const header = new Map();
  const bound = new Map();
  const bodies = [];
  const calls = [];
  for (const [index, entryPath] of entryPoints().entries()) {
    const entry = splitEntry(stubbedSource(entryPath), index, entryPath);
    for (const statement of entry.imports) mergeImport(header, bound, statement, entryPath);
    bodies.push(entry.body);
    calls.push(`${entry.name}(pi);`);
  }
  const composed = [
    renderImports(header),
    ...bodies,
    `export default function (pi) {\n  ${calls.join('\n  ')}\n}`,
    '',
  ].join('\n');
  // A stub is a `const` declaration, so two entries that need the same one would declare it twice.
  // The first one serves both; it is the same text either entry would have had.
  return IMPORTS_TO_STUB
    .map(([, replacement]) => replacement)
    .filter((replacement) => replacement.startsWith('const '))
    .reduce((text, declaration) => keepFirstDeclaration(text, declaration), composed);
}

// One entry's stubbed source, split into its top-level `import` declarations (the line as written,
// plus what it binds) and the rest of the module. The default export is renamed so several of them
// can live in one module; everything else, named exports included, is left exactly as it is.
function splitEntry(source, index, entryPath) {
  const match = DEFAULT_EXPORT.exec(source);
  if (match === null) {
    throw new Error(`expected one \`export default function\` in ${entryPath}: composing the entries needs it`);
  }
  const local = match[1];
  const name = `__oddEntry${index}${local.length > 0 ? `_${local}` : ''}`;
  const imports = [];
  const body = [];
  for (const line of source.replace(match[0], `function ${name}(`).split('\n')) {
    if (line.startsWith('import ') === false) body.push(line);
    else imports.push(parseImport(line, entryPath));
  }
  return { imports, body: body.join('\n'), name };
}

// The four shapes an entry may write: `import "url";`, `import d from "url";`,
// `import * as ns from "url";` and `import d, { a as b } from "url";` (in any combination).
function parseImport(statement, entryPath) {
  const bare = /^import\s+(["'])([^"']+)\1\s*;$/.exec(statement);
  if (bare !== null) return { url: bare[2], bindings: [], sideEffect: true };
  const withFrom = /^import\s+(.+?)\s+from\s+(["'])([^"']+)\2\s*;$/.exec(statement);
  if (withFrom === null) {
    throw new Error(`expected a single-line import in ${entryPath}, found: ${statement}`);
  }
  const bindings = [];
  let rest = withFrom[1].trim();
  const named = /\{([^}]*)\}/.exec(rest);
  if (named !== null) {
    rest = rest.replace(named[0], '');
    for (const specifier of named[1].split(',')) {
      const text = specifier.trim();
      if (text.length === 0) continue;
      const parts = text.split(/\s+as\s+/);
      const imported = parts[0].trim();
      const local = (parts.length > 1 ? parts[1] : parts[0]).trim();
      bindings.push({ kind: 'named', imported, local });
    }
  }
  for (const part of rest.split(',')) {
    const text = part.trim();
    if (text.length === 0) continue;
    const namespace = /^\*\s+as\s+([A-Za-z0-9_$]+)$/.exec(text);
    if (namespace !== null) {
      bindings.push({ kind: 'namespace', imported: '*', local: namespace[1] });
      continue;
    }
    if (/^[A-Za-z0-9_$]+$/.test(text)) {
      bindings.push({ kind: 'default', imported: 'default', local: text });
      continue;
    }
    throw new Error(`expected a default or namespace import in ${entryPath}, found: ${text}`);
  }
  return { url: withFrom[3], bindings, sideEffect: false };
}

// The specifier minus this load's cache-busting query: two entries naming the same file are the same
// module, and one binding serves both.
function mergeImport(header, bound, statement, entryPath) {
  const key = statement.url.replace(/\?odd-load=\d+$/, '');
  let group = header.get(key);
  if (group === undefined) {
    group = { url: statement.url, sideEffect: false, named: new Map(), defaults: new Map(), namespaces: new Map() };
    header.set(key, group);
  }
  if (statement.sideEffect) {
    group.sideEffect = true;
    return;
  }
  for (const binding of statement.bindings) {
    const claim = `${key} ${binding.imported}`;
    const owner = bound.get(binding.local);
    if (owner !== undefined && owner !== claim) {
      throw new Error(`${entryPath} binds \`${binding.local}\` to ${binding.imported} of ${key}, and another entry bound that name already: a composed copy needs one binding per name`);
    }
    bound.set(binding.local, claim);
    if (binding.kind === 'named') group.named.set(binding.local, binding.imported);
    else if (binding.kind === 'namespace') group.namespaces.set(binding.local, binding.local);
    else group.defaults.set(binding.local, binding.local);
  }
}

function renderImports(header) {
  const lines = [];
  for (const group of header.values()) {
    const specifier = JSON.stringify(group.url);
    const before = lines.length;
    for (const local of group.namespaces.keys()) lines.push(`import * as ${local} from ${specifier};`);
    for (const local of group.defaults.keys()) lines.push(`import ${local} from ${specifier};`);
    if (group.named.size > 0) {
      const specifiers = [...group.named.entries()].map(([local, imported]) => (local === imported ? imported : `${imported} as ${local}`));
      lines.push(`import { ${specifiers.join(', ')} } from ${specifier};`);
    }
    if (lines.length === before && group.sideEffect) lines.push(`import ${specifier};`);
  }
  return lines.join('\n');
}

function keepFirstDeclaration(text, declaration) {
  const first = text.indexOf(declaration);
  if (first < 0) return text;
  const rest = text.slice(first + declaration.length).split(declaration).join('');
  return text.slice(0, first + declaration.length) + rest;
}

// S18 (issues-startup-performance T14) as amended by native-shell API T2/T5: the shell API is
// NATIVE (`lib/shell-api/`, stubbed out of this plain-JS copy), so a host double
// that publishes nothing on the slot gets an extension that registers NOTHING — every suite
// here would then be asserting nothing. The fake host therefore HAS the shell API:
// `defaultShellApi()` is the published object with the schema and version the code validates
// and the members the surfaces this package contributes actually use — the rail's
// `registerSection`, the `Cards` rows' `registerRows`, the design's `registerToolDesign`, the
// picker's keymap action and palette row, and the store. Nothing here weakens
// `issuesSidebarShellApi()`'s slot check: the object is a real enough shell API, not a thin one.
//
// `loadExtension(pi, { shellApi: false })` is the opt-out for a suite that must
// prove the absent-or-incompatible case: it publishes nothing and touches no slot, so the
// test itself decides what is on it.
function defaultShellApi() {
  const sections = [];
  const rows = [];
  const designs = [];
  const keymaps = [];
  const commands = [];
  const api = {
    schema: 'odd-worktree/shell-api',
    version: 1,
    registerSection: (section) => {
      sections.push(section);
      return () => {};
    },
    registerRows: (registration) => {
      rows.push(registration);
      return () => {};
    },
    registerToolDesign: (design) => {
      designs.push(design);
      return () => {};
    },
    // The picker's two optional members: present, but this shell API resolves no key,
    // so no suite that did not ask for one gets a shortcut bound.
    registerKeymap: (registration) => {
      keymaps.push(registration);
      return () => {};
    },
    registerCommands: (registration) => {
      commands.push(registration);
      return () => {};
    },
    resolveKeymap: () => ({ unavailable: 'the default test shell API publishes no key' }),
    // All three modules default Off in the real store, so this bridge stores them On: every suite that
    // loads the extension without asking about the switches keeps loading the whole package.
    createStore: () => ({
      get: (key) => (key === 'modules' ? { codegraph: true, worktrees: true, skills: true } : undefined),
      set: () => {},
      delete: () => {},
    }),
    requestRepaint: () => {},
    // The `Card message` line's reader: `chat` (the shell API's value once the design is registered)
    // unless the stored legacy switch document says Off; every other tool is answered as if the reader were
    // absent (`undefined` reads as an answer nobody knows), so no other suite changes behaviour.
    resolveToolDesignSelection: (tool) => {
      if (tool !== 'odd-worktree.message-card') return undefined;
      const stored = api.createStore('odd-worktree').get('card-message', undefined);
      return stored !== null && typeof stored === 'object' && stored.on === false
        ? { kind: 'native' }
        : { kind: 'design', design: { id: 'odd-worktree.chat' } };
    },
  };
  return { api, sections, rows, designs, keymaps, commands };
}

// Publish the default shell API on the real slot, unless a suite already published
// its own (a suite's fake always wins: it is the one that shell API's assertions
// measure). The published object is left in place afterwards, exactly like a real
// shell API's: it is the host's, not this load's.
function installDefaultShellApi() {
  if (globalThis[SHELL_SLOT] !== undefined && globalThis[SHELL_SLOT] !== null) return null;
  const shellApi = defaultShellApi();
  globalThis[SHELL_SLOT] = shellApi.api;
  return shellApi;
}

// S13 (issues-startup-performance T11, corrected): the two issues surfaces are
// registered ONLY when the local presence probe finds `gh`, so a suite that asserts
// on a surface which exists must not depend on the machine it runs on. That probe
// is the real one — a directory walk over `process.env.PATH`, no child — and the
// extension compiles its own `lib/issues/gh-issues.ts` instance per load (it purges the
// lib require cache), so a `setGhWhich` seam set here could never reach it: PATH is
// the lever, exactly as it is in production.
//
// `ghPath(mode)` builds the directory that answers the probe — `present` writes an
// executable `gh` stub, `absent` writes nothing — and `withGhPath` puts it on PATH
// for the length of one call and restores the environment afterwards.
function ghPath(mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `odd-gh-${mode}-`));
  if (mode === 'present') {
    const file = path.join(dir, process.platform === 'win32' ? 'gh.EXE' : 'gh');
    fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(file, 0o755);
  }
  return dir;
}

async function withGhPath(mode, run) {
  const saved = process.env.PATH;
  const dir = ghPath(mode === 'absent' ? 'absent' : 'present');
  // `absent` means NOTHING on PATH: prepending an empty directory would still let
  // the probe find the real `gh` further down, and this suite proves what a host
  // without the CLI registers — which is nothing, so no lookup may succeed.
  process.env.PATH = mode === 'absent' ? dir : `${dir}${path.delimiter}${saved === undefined ? '' : saved}`;
  try {
    settleInstall();
    return await run();
  } finally {
    if (saved === undefined) delete process.env.PATH;
    else process.env.PATH = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Load the extension with the injected `pi` double. Returns the registered
// commands and tools keyed by name, exactly as the host received them.
//
// S18 (T14): the slot is checked ONCE, in the factory, and the vendored shell API's own factory
// is stubbed here (no `.ts` may be imported by a plain-JS suite), so the fixture publishes the
// shell API BEFORE the factory runs. With no shell API the extension registers nothing at all, so a
// suite that wants that passes `{ shellApi: false }`.
//
// S13 (T11): `gh` is present on PATH unless the suite passes `{ gh: false }`, for the
// same reason — the issues surfaces do not exist without it.
async function loadExtension(pi, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  if (opts.shellApi !== false) installDefaultShellApi();
  return withGhPath(opts.gh === false ? 'absent' : 'present', () => loadWithPath(pi));
}

// The scratch directories hold what a settled install leaves, for the PATH this load runs under, so a session start in a
// suite that asserts silence has nothing to report: with the CodeGraph CLI on PATH the MCP configuration and the agents'
// tools.json are already right, without it there is nothing to add and nothing to take out.
function settleInstall() {
  const mcp = path.join(process.env.PI_CODING_AGENT_DIR, 'mcp.json');
  const tools = path.join(process.env.GENTLE_PI_CONFIG_HOME, 'tools.json');
  if (require('../../lib/shared/which-command.ts').whichCommand('codegraph', { env: process.env }) === null) {
    fs.rmSync(mcp, { force: true });
    fs.writeFileSync(tools, '{}');
    return;
  }
  // T4: the settled state is what the package writes — no `codegraph` entry in `mcp.json`, because the native tools
  // replace it, and per agent only the native names its role uses, read from the one table the package itself uses.
  const { AGENT_NATIVE_TOOLS, CODEGRAPH_AGENTS } = require('../../lib/codegraph/codegraph-agent-tools.ts');
  fs.writeFileSync(mcp, JSON.stringify({ mcpServers: {} }));
  fs.writeFileSync(tools, JSON.stringify(Object.fromEntries(CODEGRAPH_AGENTS.map((name) => [name, { add: [...AGENT_NATIVE_TOOLS[name]] }]))));
}

async function loadWithPath(pi) {
  process.env.GENTLE_WORKTREE_LIB_DIR = LIB_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-worktree-ext-'));
  try {
    const commands = new Map();
    const tools = new Map();
    const messageRenderers = new Map();
    const entryRenderers = new Map();
    const entries = [];
    const hooks = [];
    const host = {
      registerCommand: (name, handler) => { commands.set(name, handler); },
      registerTool: (tool) => { tools.set(tool.name, tool); },
      registerMessageRenderer: (type, renderer) => { messageRenderers.set(type, renderer); },
      registerEntryRenderer: (type, renderer) => { entryRenderers.set(type, renderer); },
      appendEntry: (customType, data) => { entries.push({ customType, data }); },
      on: (event, handler) => { hooks.push([event, handler]); },
      ...pi,
    };
    // One scratch module per entry, in the order Pi loads them, each against the SAME host: a
    // registration the first entry makes is visible to the second, and the merged maps are what
    // the host would hold after loading the directory.
    for (const [index, entryPath] of entryPoints().entries()) {
      const copy = path.join(dir, `${String(index).padStart(2, '0')}-${path.basename(entryPath, '.ts')}.mjs`);
      fs.writeFileSync(copy, stubbedSource(entryPath));
      const factory = (await import(pathToFileURL(copy).href)).default;
      factory(host);
    }
    return { commands, tools, messageRenderers, entryRenderers, entries, hooks, host };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = {
  LIB_DIR,
  SRC,
  SHELL_SLOT,
  expectedAgentTools,
  SHELL_API_IMPORT,
  SHELL_API_STUB,
  entryPoints,
  loadExtension,
  stubbedSource,
  defaultShellApi,
  installDefaultShellApi,
  ghPath,
  withGhPath,
};
