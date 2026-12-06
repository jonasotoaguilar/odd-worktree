'use strict';
// T3: the native tools themselves — their names, field sets, model-facing prompt lines and the mapping of a call to
// its remote tool, and for `affected_tests` to the CLI behind it. The stdio proxy behind them has its own suite (tools/codegraph-proxy.test.js), so the fake spawner here
// is only what a call needs to answer: it records the request and replies through `behaviour`. The helper is duplicated,
// not shared: a fixture file outside the delegated edit surfaces would have been the only shorter way.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { registerNativeTools } = require('../lib/codegraph-native-tools.js');
const { bashDescription } = require('../lib/bash-description.js');

// L12: the ceiling bounds the cost every session pays for a description. The `explore_code` text is 589 chars; the bound
// is 600, the next hundred, so a routine copy edit does not fail the test while a paragraph more still does.
const DESCRIPTION_CEILING = 600;

function fakePi() {
  const tools = new Map();
  return { tools, registerTool: (tool) => tools.set(tool.name, tool) };
}

const handshake = (message) => (message.method === 'initialize'
  ? { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }
  : undefined);

function setup(behaviour) {
  const pi = fakePi();
  const sent = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.kill = () => {};
    child.stdin = Object.assign(new EventEmitter(), {
      write(chunk) {
        for (const line of String(chunk).split('\n')) {
          if (line.trim().length === 0) continue;
          const message = JSON.parse(line);
          sent.push(message);
          const answer = (behaviour ?? ((m) => handshake(m) ?? { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `${m.params.name} answered` }] } }))(message);
          if (answer !== undefined) child.stdout.emit('data', Buffer.from(`${JSON.stringify(answer)}\n`));
        }
        return true;
      },
      end() {},
    });
    return child;
  };
  const registered = registerNativeTools(pi, { spawn, env: {}, timeoutMs: 500, graceMs: 5 });
  const call = (name, params, ctx = { cwd: '/work/repo' }) => pi.tools.get(name).execute('call-1', params, undefined, undefined, ctx);
  return { pi, sent, registered, call };
}

test('the six tools declare their names, fields, exposure and prompt lines', () => {
  const { pi } = setup();
  assert.deepEqual([...pi.tools.keys()].sort(), ['affected_tests', 'callers_of', 'changed_tests', 'explore_code', 'impact_of', 'run_tests', 'symbol_search']);
  const declared = {
    affected_tests: { properties: ['files', 'projectPath'], required: ['files'] },
    changed_tests: { properties: ['base', 'cases', 'depth', 'files', 'projectPath'], required: undefined },
    run_tests: { properties: ['base', 'cases', 'depth', 'files', 'mode', 'projectPath', 'refresh', 'runner'], required: undefined },
    explore_code: { properties: ['maxFiles', 'projectPath', 'query'], required: ['query'] },
    symbol_search: { properties: ['kind', 'limit', 'projectPath', 'query'], required: ['query'] },
    callers_of: { properties: ['file', 'limit', 'offset', 'projectPath', 'symbol'], required: ['symbol'] },
    impact_of: { properties: ['depth', 'file', 'projectPath', 'symbol'], required: ['symbol'] },
  };
  for (const [name, fields] of Object.entries(declared)) {
    const tool = pi.tools.get(name);
    assert.deepEqual(Object.keys(tool.parameters.properties).sort(), fields.properties, name);
    assert.deepEqual(tool.parameters.required, fields.required, name);
    assert.equal(tool.exposure, 'direct', name);
    assert.equal(tool.defaultActive, true, `${name} is registered active: the primary session holds it`);
    assert.ok(tool.description.length > 0 && tool.description.length <= DESCRIPTION_CEILING, `${name}: one short description`);
    assert.equal(tool.promptSnippet.includes('\n'), false, `${name}: a one-line snippet`);
    assert.equal(tool.promptGuidelines.length, 1, `${name}: one guideline bullet`);
    assert.ok(tool.promptGuidelines[0].includes(name), `${name}: its guideline names it`);
    for (const text of [tool.description, tool.promptSnippet, ...tool.promptGuidelines]) assert.doesNotMatch(text, /codegraph/i, `${name} never names the backend`);
  }
  assert.deepEqual(pi.tools.get('symbol_search').parameters.properties.kind.enum, ['function', 'method', 'class', 'interface', 'type', 'variable', 'route', 'component']);
});

// S1, S2: `affected_tests` is the one tool with no daemon behind it: the CLI seam answers, and the tool turns it into the
// paths the model runs next, one plain sentence when nothing reaches the change, and an `isError` when there was nothing
// to ask or the command did not answer.
test('affected_tests answers the paths the CLI printed, and one sentence when there are none', async () => {
  const seen = [];
  const pi = fakePi();
  registerNativeTools(pi, {
    env: {},
    run: async (args, project, timeoutMs, options) => {
      seen.push({ args, project, timeoutMs, options });
      return { ok: true, stdout: 'tools/a.test.js\ntools/b.test.js\n' };
    },
  });
  const tool = pi.tools.get('affected_tests');
  const contexts = { cwd: '/work/repo' };
  const answered = await tool.execute('call-1', { files: ['lib/a.js'] }, undefined, undefined, contexts);
  assert.deepEqual(seen[0].args, ['affected', '-q', '--stdin']);
  assert.equal(seen[0].project, '/work/repo');
  assert.equal(seen[0].options.projectFlag, true);
  assert.deepEqual(answered.content, [{ type: 'text', text: 'tools/a.test.js\ntools/b.test.js' }]);
  assert.equal(answered.isError, undefined, 'a real answer is not an error');

  const empty = fakePi();
  registerNativeTools(empty, { env: {}, run: async () => ({ ok: true, stdout: '' }) });
  const nothing = await empty.tools.get('affected_tests').execute('call-2', { files: ['docs/reference.md'] }, undefined, undefined, contexts);
  assert.deepEqual(nothing.content, [{ type: 'text', text: 'No test file reaches those files.' }]);
});

test('affected_tests names its own two failures instead of throwing', async () => {
  const pi = fakePi();
  registerNativeTools(pi, { env: {}, run: async () => ({ ok: false, stdout: '' }) });
  const failed = await pi.tools.get('affected_tests').execute('call-1', { files: ['lib/a.js'] }, undefined, undefined, { cwd: '/work/repo' });
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /could not answer/);

  const noFiles = await pi.tools.get('affected_tests').execute('call-2', { files: [] }, undefined, undefined, { cwd: '/work/repo' });
  assert.equal(noFiles.isError, true);
  assert.match(noFiles.content[0].text, /needs the changed file paths/);
});

// T6 (S7, S9): the declaration description of `bash` is owned by the one native tool the model always holds for
// exploring, and it is built from the tools this session really declares — so a session without `bash` gets no
// change at all, and a session without `edit` never reads the name of an editing tool it lacks.
test('explore_code owns the bash description, and only while bash is declared', () => {
  const { pi } = setup();
  const loadout = (names) => ({ declared: names.map((name) => ({ name })) });
  for (const name of ['symbol_search', 'callers_of', 'impact_of']) {
    assert.equal(pi.tools.get(name).prepareLoadout, undefined, `${name} owns no loadout change`);
  }
  const explore = pi.tools.get('explore_code');
  assert.equal(typeof explore.prepareLoadout, 'function', 'explore_code owns the loadout change');
  const declared = ['bash', 'read', 'grep', 'find', 'explore_code', 'symbol_search', 'callers_of', 'impact_of', 'edit', 'codemode'];
  assert.deepEqual(explore.prepareLoadout(loadout(declared)), {
    descriptions: { bash: bashDescription(declared) },
  });
  assert.deepEqual(explore.prepareLoadout(loadout(['read', 'edit', 'explore_code'])), {},
    'no bash declared, no description');
});

// T1(d)/T2/T6 (S2, S3, S5, L8): the description travels with the tool into every session that holds it, so the scope of
// the index, the limit of a tool and the reach of the result's own instruction are stated there. Each keeps the sentence
// it already had, and none claims its whole source counts as already read.
test('each description states its scope and its own limit, and none claims its source counts as read', () => {
  const { pi } = setup();
  const description = (name) => pi.tools.get(name).description;
  assert.ok(description('explore_code').includes('It indexes source files, and some config such as YAML; Markdown, JSON and plain-text documents are not in it.'), 'the scope sentence');
  assert.ok(
    description('explore_code').includes("The lines it prints count as already read; a `(gap)` marker stands for lines it left out, and the result's \"do not Read\" instruction applies only to printed lines: `read` any omitted range you need to understand or edit."),
    'the gap sentence',
  );
  assert.ok(description('explore_code').includes('do not Read'), 'the result instruction is scoped to the printed lines');
  assert.ok(
    description('explore_code').includes('Read the code behind a question in one call: returns the source of the symbols and files that matter, with who calls whom.'),
    'the sentence it already had stays',
  );
  assert.ok(description('symbol_search').includes('Symbols come from source code; documents are not searched.'), 'the scope sentence');
  assert.ok(description('symbol_search').includes('Prefer a specific name; a generic word can also match test fixtures and helpers.'), 'the specific-name sentence');
  assert.doesNotMatch(description('symbol_search'), /names in tests/, 'a generic word is not said to match test names');
  assert.ok(
    description('symbol_search').includes('Find a symbol by full or partial name: returns its kind, file and line, no code.'),
    'the sentence it already had stays',
  );
  assert.ok(
    description('callers_of').includes('A symbol used through a module export can come back with only the export line; impact_of lists candidate dependents of its module, directly or indirectly.'),
    'the export sentence',
  );
  assert.doesNotMatch(
    description('callers_of'),
    /files that import its module/,
    'the dependents are indirect too, so no file is said to import the symbol',
  );
  assert.ok(
    description('callers_of').includes('List the functions that call a symbol. Pass file when several symbols share the name.'),
    'the sentence it already had stays',
  );
  assert.ok(
    description('impact_of').includes('Files are listed as candidates that depend on the module, not proof that a line breaks.'),
    'the candidates sentence',
  );
  assert.ok(
    description('impact_of').includes('List what changing a symbol reaches, to the depth given: the symbols, files and tests that depend on it.'),
    'the sentence it already had stays',
  );
  for (const name of ['explore_code', 'symbol_search', 'callers_of', 'impact_of']) {
    assert.doesNotMatch(description(name), /counts as already read/, name);
  }
});

test('the explore_code guideline is about code, prints-as-read and static call paths, not runtime execution', () => {
  const { pi } = setup();
  const guideline = pi.tools.get('explore_code').promptGuidelines[0];
  assert.match(guideline, /where code lives/, 'the question is about code');
  assert.match(guideline, /the lines it prints count as already read/, 'not the whole source');
  assert.ok(guideline.endsWith('its call paths show how the code connects.'), guideline);
  assert.doesNotMatch(guideline, /shows what runs/, 'a call path shows connection, not a runtime guarantee');
});

test('each tool calls its own remote tool with only the declared arguments', async () => {
  const { sent, call } = setup();
  const expected = [
    ['explore_code', { query: 'q', maxFiles: 3, projectPath: '/work/other' }, { name: 'codegraph_explore', arguments: { query: 'q', maxFiles: 3 } }],
    ['symbol_search', { query: 'q', kind: 'function', limit: 5 }, { name: 'codegraph_search', arguments: { query: 'q', kind: 'function', limit: 5 } }],
    ['callers_of', { symbol: 's', file: 'a.js', limit: 2, offset: 1 }, { name: 'codegraph_callers', arguments: { symbol: 's', file: 'a.js', limit: 2, offset: 1 } }],
    ['impact_of', { symbol: 's', depth: 3 }, { name: 'codegraph_impact', arguments: { symbol: 's', depth: 3 } }],
  ];
  for (const [name, params, request] of expected) {
    const answer = await call(name, params);
    assert.equal(answer.isError, undefined, name);
    assert.deepEqual(sent.filter((message) => message.method === 'tools/call').at(-1).params, request, `${name} keeps its remote name and drops projectPath`);
  }
});

test('a reply with no text answers with the one empty sentence', async () => {
  const { call } = setup((message) => handshake(message) ?? { jsonrpc: '2.0', id: message.id, result: { content: [] } });
  const answer = await call('explore_code', { query: 'a' });
  assert.equal(answer.isError, undefined);
  assert.equal(answer.content[0].text, 'The index has nothing for that query.');
});

test('an error reply is a tool-level error result with one sentence and its remote name', async () => {
  const { call } = setup((message) => handshake(message) ?? { jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: 'Symbol not found: foo' }] } });
  const answer = await call('impact_of', { symbol: 'foo' });
  assert.equal(answer.isError, true);
  assert.equal(answer.content[0].text.includes('\n'), false, 'one sentence');
  assert.deepEqual(answer.details, { tool: 'codegraph_impact' });
});
