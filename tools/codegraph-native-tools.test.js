'use strict';
// T3: the four native tools themselves — their names, field sets, model-facing prompt lines and the mapping of a call to
// its remote tool. The stdio proxy behind them has its own suite (tools/codegraph-proxy.test.js), so the fake spawner here
// is only what a call needs to answer: it records the request and replies through `behaviour`. The helper is duplicated,
// not shared: a fixture file outside the delegated edit surfaces would have been the only shorter way.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { registerNativeTools } = require('../lib/codegraph-native-tools.js');
const { bashDescription } = require('../lib/bash-description.js');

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

test('the four tools declare their names, fields, exposure and prompt lines', () => {
  const { pi } = setup();
  assert.deepEqual([...pi.tools.keys()].sort(), ['callers_of', 'explore_code', 'impact_of', 'symbol_search']);
  const declared = {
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
    assert.ok(tool.description.length > 0 && tool.description.length < 420, `${name}: one short description`);
    assert.equal(tool.promptSnippet.includes('\n'), false, `${name}: a one-line snippet`);
    assert.equal(tool.promptGuidelines.length, 1, `${name}: one guideline bullet`);
    assert.ok(tool.promptGuidelines[0].includes(name), `${name}: its guideline names it`);
    for (const text of [tool.description, tool.promptSnippet, ...tool.promptGuidelines]) assert.doesNotMatch(text, /codegraph/i, `${name} never names the backend`);
  }
  assert.deepEqual(pi.tools.get('symbol_search').parameters.properties.kind.enum, ['function', 'method', 'class', 'interface', 'type', 'variable', 'route', 'component']);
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
