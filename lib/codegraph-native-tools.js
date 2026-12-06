'use strict';
// T3 (S2, S6): the CodeGraph tools as NATIVE Pi tools, named for what they do (`explore_code`, `symbol_search`,
// `callers_of`, `impact_of`, `affected_tests`) rather than for the program behind them: the agent only needs what a tool does and when to
// use it, so neither a description, a `promptSnippet` nor a `promptGuidelines` bullet names the backend. Each carries the
// one-line snippet `<tools>` shows and one flat `<rules>` bullet that names the tool, because Pi appends guidelines
// without a tool prefix. The parameters mirror the upstream tools the proxy calls with `tools/call`, minus the backend's
// own words; `projectPath` picks the checkout, and the session cwd is the default root.
//
// Registered ACTIVE (`defaultActive: true`) with `exposure: 'direct'`: the primary session holds the four tools, and a
// delegated child holds exactly what its `tools.json` and its agent file list. The backend is `codegraph-proxy.js`, one
// stdio client per session and checkout; a failure — no CLI, a timeout, an `isError` reply — is an `isError` result with
// one plain sentence, never a throw into the host.

const { createCodegraphProxy } = require('./codegraph-proxy.js');
const { bashDescription } = require('./bash-description.js');
const { affectedTests } = require('./codegraph-affected.js');
const { changedTests, renderChangedTests } = require('./codegraph-changed-tests.js');
const { runTests, renderRun } = require('./test-run-tests.js');
const { RUNNERS } = require('./test-runner-detect.js');

const PROJECT_PATH_DESCRIPTION = "Absolute path to the project to query (or any directory inside it): the nearest index at or above that path is used. Omit it for this session's project; name it to query another checkout.";
const FILE_DESCRIPTION = 'Narrow to the definition in this file (path or suffix) when several same-named symbols exist.';
const EMPTY_ANSWER = 'The index has nothing for that query.';

// T6 (S7): `explore_code` is the one native tool every session that receives this package's texts holds, so it
// owns the declaration description of `bash`: the session's own tool names decide the sentence that says where
// reading and editing go, and a session without `bash` gets no change at all. Pi runs this only while the owner
// is active, which is why a session without `explore_code` keeps Pi's own `bash` description — intended.
function bashLoadout(loadout) {
  const names = loadout !== null && typeof loadout === 'object' && Array.isArray(loadout.declared)
    ? loadout.declared.map((tool) => (tool !== null && typeof tool === 'object' ? tool.name : undefined)).filter((name) => typeof name === 'string')
    : [];
  return names.includes('bash') ? { descriptions: { bash: bashDescription(names) } } : {};
}

const DEFINITIONS = [
  {
    name: 'explore_code',
    label: 'Explore Code',
    remote: 'codegraph_explore',
    prepareLoadout: bashLoadout,
    description:
      'Read the code behind a question in one call: returns the source of the symbols and files that matter, with who calls whom. It indexes source files, and some config such as YAML; Markdown, JSON and plain-text documents are not in it. The lines it prints count as already read; a `(gap)` marker stands for lines it left out, and the result\'s "do not Read" instruction applies only to printed lines: `read` any omitted range you need to understand or edit. Use it first for where code lives, how a flow works, or what a task will touch. Query with symbol or file names, or a focused question.',
    promptSnippet: 'Read the code behind a question in one call: symbols, files and who calls whom',
    promptGuideline: 'Use explore_code first for where code lives, how a flow works, or what a task will touch: the lines it prints count as already read and its call paths show how the code connects.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Symbol names, file names, or short code terms (e.g., "AuthService loginUser session-manager", "GraphTraverser BFS impact traversal.ts"). For a flow question, name the symbols spanning the flow. A natural-language question works too.' },
        maxFiles: { type: 'number', description: 'Maximum number of files to return source from, 1-20. Omit it for a default sized to the project.' },
        projectPath: { type: 'string', description: PROJECT_PATH_DESCRIPTION },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'symbol_search',
    label: 'Symbol Search',
    remote: 'codegraph_search',
    description: 'Find a symbol by full or partial name: returns its kind, file and line, no code. Use it when you only know part of a name, then read the match with explore_code. Symbols come from source code; documents are not searched. Prefer a specific name; a generic word can also match test fixtures and helpers.',
    promptSnippet: 'Find a symbol by full or partial name (kind, file and line)',
    promptGuideline: 'Use symbol_search when only part of a name is known, then explore_code the match to read it.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Symbol name or partial name (e.g., "auth", "signIn", "UserService").' },
        kind: { type: 'string', enum: ['function', 'method', 'class', 'interface', 'type', 'variable', 'route', 'component'], description: 'Filter by node kind.' },
        limit: { type: 'number', description: 'Maximum results (default: 10).' },
        projectPath: { type: 'string', description: PROJECT_PATH_DESCRIPTION },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'callers_of',
    label: 'Callers Of',
    remote: 'codegraph_callers',
    description:
      "List the functions that call a symbol. Pass file when several symbols share the name. Use it before changing a symbol's signature or behavior; confirm with explore_code when the call may go through an injected object or a callback. A symbol used through a module export can come back with only the export line; impact_of lists candidate dependents of its module, directly or indirectly.",
    promptSnippet: 'List the functions that call a symbol',
    promptGuideline: "Use callers_of before changing a symbol's signature or behavior, and explore_code the call sites whose path may go through an injected object or a callback.",
    parameters: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Name of the function, method, or class to find callers for.' },
        file: { type: 'string', description: FILE_DESCRIPTION },
        limit: { type: 'number', description: 'Maximum number of callers to return (default: 20).' },
        offset: { type: 'number', description: 'Number of callers to skip before listing, to page past `limit` (default: 0).' },
        projectPath: { type: 'string', description: PROJECT_PATH_DESCRIPTION },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
  },
  {
    name: 'impact_of',
    label: 'Impact Of',
    remote: 'codegraph_impact',
    description: 'List what changing a symbol reaches, to the depth given: the symbols, files and tests that depend on it. Use it before editing shared code and when sizing a handoff. Files are listed as candidates that depend on the module, not proof that a line breaks.',
    promptSnippet: 'List what changing a symbol reaches: symbols, files and tests',
    promptGuideline: 'Use impact_of before editing shared code and when sizing a handoff: the files and tests it lists are what the change must preserve.',
    parameters: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Name of the symbol to analyze impact for.' },
        file: { type: 'string', description: FILE_DESCRIPTION },
        depth: { type: 'number', description: 'How many levels of dependencies to traverse (default: 2).' },
        projectPath: { type: 'string', description: PROJECT_PATH_DESCRIPTION },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
  },
  {
    name: 'affected_tests',
    label: 'Affected Tests',
    // The one command with no daemon and no server surface behind it: it runs the CLI through the package's own
    // bounded runner, and its positionals are the files, so the project travels as `-p`.
    cli: true,
    description: 'List candidate test files that depend on the supplied changed paths. The paths come from the caller; this tool does not compute a diff. An empty result is not evidence that no tests are needed.',
    promptSnippet: 'Find candidate test files for changed paths',
    promptGuideline: 'Pass changed file paths to affected_tests to find candidate dependent tests.',
    parameters: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: 'The changed file paths, relative to the project or absolute. What `git diff --name-only` prints is exactly this list.' },
        projectPath: { type: 'string', description: PROJECT_PATH_DESCRIPTION },
      },
      required: ['files'],
      additionalProperties: false,
    },
  },
  {
    name: 'changed_tests',
    label: 'Changed Tests',
    // The one tool that reads the diff itself: the file list is the change, and the case refinement inside each
    // test file is this package's own reading of its source, never a surface the backend offers.
    cli: 'changed',
    description: 'List the tests a change reaches: the test files, and inside them the cases that reach it. It reads the diff itself — staged, unstaged and untracked — or the files you name, and it answers each test file once, with the whole file when every case is reached or when a case cannot be read statically. An empty answer is not evidence that no tests are needed.',
    promptSnippet: 'List the test files, and cases, the current change reaches',
    promptGuideline: 'Use changed_tests when the change is the working tree or a branch: it reads the diff, so no path list has to be assembled by hand.',
    parameters: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: 'The changed paths to ask about. Omit it to read the working tree diff, or the branch when a base is named.' },
        base: { type: 'string', description: 'A branch or commit: ask about `base...HEAD` instead of the working tree.' },
        cases: { type: 'boolean', description: 'Defaults to true: name the cases inside each test file. Set it false to answer test files only, which needs no reading of their source.' },
        depth: { type: 'number', description: 'How many levels of dependents the case refinement follows (default: 5). Raise it for a chain deeper than five calls.' },
        projectPath: { type: 'string', description: PROJECT_PATH_DESCRIPTION },
      },
      additionalProperties: false,
    },
  },

  {
    name: 'run_tests',
    label: 'Run Tests',
    // The one tool here that runs processes, and the only one that is not about the index: it asks the changed-test
    // answer what to run, then runs it with the runner the project itself declares.
    cli: 'run',
    description: 'Run the tests a change reaches, with the runner this project declares. It reads the diff (or the files you name), asks which tests the change reaches, and runs exactly those — one process per test file in parallel, or one per case where the runner filters by title. The runner is detected once and remembered for the clone. A project whose runner cannot be identified runs nothing and says so; a failing test is reported, never retried.',
    promptSnippet: 'Run the tests the current change reaches',
    promptGuideline: 'Use run_tests when you need the checks for a change: it reads the diff, asks which tests it reaches, and runs exactly those with the project runner.',
    parameters: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: 'The changed paths to ask about. Omit it to read the working tree diff, or the branch when a base is named.' },
        base: { type: 'string', description: 'A branch or commit: run the tests reaching `base...HEAD` instead of the working tree.' },
        depth: { type: 'number', description: 'How many levels of dependents the test map follows (default: 5).' },
        cases: { type: 'boolean', description: 'Defaults to true: name the cases inside each test file. Set it false to answer test files only.' },
        mode: { type: 'string', enum: ['files', 'cases'], description: 'files (default) runs one process per test file in parallel; cases runs one per case where the runner filters by title.' },
        runner: { type: 'string', enum: Object.keys(RUNNERS), description: 'Name the runner instead of letting the project decide. The list is the runner table: one row per ecosystem this package can drive.' },
        refresh: { type: 'boolean', description: 'Detect the runner again instead of using the remembered one.' },
        projectPath: { type: 'string', description: PROJECT_PATH_DESCRIPTION },
      },
      additionalProperties: false,
    },
  },
];

const NATIVE_TOOL_NAMES = new Set(DEFINITIONS.map((definition) => definition.name));

function rootOf(params, ctx) {
  if (typeof params.projectPath === 'string' && params.projectPath.length > 0) return params.projectPath;
  if (ctx !== null && typeof ctx === 'object' && typeof ctx.cwd === 'string' && ctx.cwd.length > 0) return ctx.cwd;
  return process.cwd();
}

/** A native tool's call as one result: the text on success, one plain sentence as an `isError` result on failure. */
async function runTool(proxy, definition, params, ctx, deps = {}) {
  const input = params !== null && typeof params === 'object' ? params : {};
  if (definition.cli === true) return runAffected(definition, input, ctx, deps);
  if (definition.cli === 'changed') return runChanged(definition, input, ctx, deps);
  if (definition.cli === 'run') return runRun(definition, input, ctx, deps);
  const args = {};
  for (const key of Object.keys(definition.parameters.properties)) {
    if (key !== 'projectPath' && input[key] !== undefined) args[key] = input[key];
  }
  const outcome = await proxy.call({ root: rootOf(input, ctx), tool: definition.remote, args });
  if (outcome.ok === true) {
    return { content: [{ type: 'text', text: outcome.text.length > 0 ? outcome.text : EMPTY_ANSWER }], details: { tool: definition.remote } };
  }
  return { content: [{ type: 'text', text: outcome.message }], isError: true, details: { tool: definition.remote } };
}

/**
 * S1: the tool with no daemon behind it. It answers the paths the CLI printed — what the model runs next — and one plain
 * sentence when there was nothing to ask or the command did not answer; a failed call is never a throw. `deps.run` is
 * the CLI seam, so a suite never spawns a process to see how an answer is shaped.
 */
async function runAffected(definition, input, ctx, deps = {}) {
  const outcome = await affectedTests({ files: input.files, project: rootOf(input, ctx), run: deps.run });
  if (outcome.ok !== true) {
    const text = outcome.reason === 'no-files'
      ? 'affected_tests needs the changed file paths: pass the files git reports as changed.'
      : 'The affected-test query could not answer; nothing was read.';
    return { content: [{ type: 'text', text }], isError: true, details: { tool: definition.name } };
  }
  const text = outcome.files.length > 0 ? outcome.files.join('\n') : 'No test file reaches those files.';
  return { content: [{ type: 'text', text }], details: { tool: definition.name } };
}

/**
 * S1/S3: the tool that runs what the map reaches. The runner never comes from the model: it is detected from the
 * project or named from a closed list, and the argv is the runner table's own.
 */
async function runRun(definition, input, ctx, deps = {}) {
  const outcome = await runTests({
    files: input.files,
    base: input.base,
    depth: input.depth,
    cases: input.cases,
    mode: input.mode,
    runner: input.runner,
    refresh: input.refresh,
    project: rootOf(input, ctx),
    run: deps.run,
    runGit: deps.runGit,
    exec: deps.exec,
    readFile: deps.readFile,
  });
  const text = renderRun(outcome);
  if (outcome.ok !== true) return { content: [{ type: 'text', text }], isError: true, details: { tool: definition.name, reason: outcome.reason } };
  return { content: [{ type: 'text', text }], details: { tool: definition.name, runner: outcome.runner, summary: outcome.summary, files: outcome.files } };
}

/**
 * S1 here: the tool that reads the diff. It answers the rendered list — the test files and the cases under them — and
 * carries the interpreted change in details, so the model sees what was read and not only what came out. A failure is
 * one plain sentence, never a throw, exactly like the affected answer beside it.
 */
async function runChanged(definition, input, ctx, deps = {}) {
  const outcome = await changedTests({
    files: input.files,
    base: input.base,
    cases: input.cases,
    depth: input.depth,
    project: rootOf(input, ctx),
    run: deps.run,
    runGit: deps.runGit,
    readFile: deps.readFile,
  });
  if (outcome.ok !== true) {
    const text = outcome.reason === 'no-git'
      ? 'changed_tests needs a git checkout to read the diff, or the files to ask about.'
      : outcome.reason === 'bad-base'
        ? `The base "${input.base}" does not resolve in this checkout; name a branch or commit that exists.`
        : 'The changed-test query could not answer; nothing was read.';
    return { content: [{ type: 'text', text }], isError: true, details: { tool: definition.name } };
  }
  return {
    content: [{ type: 'text', text: renderChangedTests(outcome) }],
    details: { tool: definition.name, changed: outcome.changed, files: outcome.files },
  };
}

/**
 * Registers the five tools. `deps` carries the proxy's seams (the spawner, the clock, the environment and the bounds) and
 * nothing else. The returned `dispose()` closes every proxy; it is wired to the session shutdown beside the edit sync.
 */
function registerNativeTools(pi, deps = {}) {
  const proxy = createCodegraphProxy(deps);
  if (pi !== null && typeof pi === 'object' && typeof pi.registerTool === 'function') {
    for (const definition of DEFINITIONS) {
      try {
        pi.registerTool({
          name: definition.name,
          label: definition.label,
          description: definition.description,
          promptSnippet: definition.promptSnippet,
          promptGuidelines: [definition.promptGuideline],
          parameters: definition.parameters,
          prepareLoadout: definition.prepareLoadout,
          exposure: 'direct',
          defaultActive: true,
          async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
            try {
              return await runTool(proxy, definition, params, ctx, deps);
            } catch {
              return { content: [{ type: 'text', text: 'The code index could not answer; nothing was read.' }], isError: true };
            }
          },
        });
      } catch {
        // One tool that cannot register does not take the others.
      }
    }
  }
  return { dispose: () => proxy.dispose() };
}

module.exports = { registerNativeTools, NATIVE_TOOL_NAMES };
