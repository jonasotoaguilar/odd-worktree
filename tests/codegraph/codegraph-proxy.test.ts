'use strict';
// T3: the stdio proxy on its own. This is the lower layer, so it must stand without the four tools and without the session
// wiring: the file drives `createCodegraphProxy(...)` through the spawner seam and requires nothing from the tool layer —
// `proxy.call({ root, tool, args })` answers `{ ok: true, text }` or `{ ok: false, message }`, and `proxy.dispose()` closes
// every process. The one smoke test asks the real CLI and is skipped when it is not installed. Every case and its meaning
// moved from the earlier tool-level version; what read a tool result there reads the proxy answer here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { createCodegraphProxy } = require('../../lib/codegraph/codegraph-proxy.ts');
const { PROJECT_ENV } = require('../../lib/codegraph/codegraph-paths.ts');
const { whichCommand } = require('../../lib/shared/which-command.ts');

function fakeChild(behaviour) {
  const child = new EventEmitter();
  const sent = [];
  child.stdout = new EventEmitter();
  child.sent = sent;
  child.killed = 0;
  child.kill = () => {
    child.killed += 1;
  };
  child.reply = (message) => child.stdout.emit('data', Buffer.from(`${JSON.stringify(message)}\n`));
  child.die = () => child.emit('close', 1, null);
  child.stdin = Object.assign(new EventEmitter(), {
    ended: 0,
    write(chunk) {
      for (const line of String(chunk).split('\n')) {
        if (line.trim().length === 0) continue;
        const message = JSON.parse(line);
        sent.push(message);
        const answer = behaviour(message);
        if (answer !== undefined) child.reply(answer);
      }
      return true;
    },
    end() {
      this.ended += 1;
    },
  });
  return child;
}

const handshake = (message) => (message.method === 'initialize'
  ? { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fake', version: '0' } } }
  : undefined);

const echo = (message) => handshake(message) ?? (message.method === 'tools/call'
  ? { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: `${message.params.name}:${message.params.arguments.query ?? message.params.arguments.symbol}` }] } }
  : undefined);

function setup(overrides: any = {}) {
  const spawns = [];
  const children = [];
  const spawn = (command, options) => {
    const child = fakeChild(overrides.behaviour ?? echo);
    spawns.push({ command, options });
    children.push(child);
    return child;
  };
  const proxy = createCodegraphProxy({ spawn, env: { PATH: '/bin' }, timeoutMs: overrides.timeoutMs ?? 500, graceMs: overrides.graceMs ?? 10 });
  return { proxy, spawns, children };
}

test('the first call spawns one process, and later calls reuse it', async () => {
  const { proxy, spawns } = setup();
  const first = await proxy.call({ root: '/work/repo', tool: 'codegraph_explore', args: { query: 'AuthService' } });
  const second = await proxy.call({ root: '/work/repo', tool: 'codegraph_callers', args: { symbol: 'LoginUser' } });
  assert.equal(spawns.length, 1, 'one process for the checkout');
  assert.match(spawns[0].command, /^codegraph serve --mcp -p /, 'the serve command names the project');
  assert.deepEqual(first, { ok: true, text: 'codegraph_explore:AuthService' });
  assert.deepEqual(second, { ok: true, text: 'codegraph_callers:LoginUser' });
});

test('the handshake runs once, before the first call, in order', async () => {
  const { proxy, children } = setup();
  await proxy.call({ root: '/work/repo', tool: 'codegraph_explore', args: { query: 'a' } });
  await proxy.call({ root: '/work/repo', tool: 'codegraph_explore', args: { query: 'b' } });
  assert.deepEqual(children[0].sent.map((message) => message.method ?? message.params.name), ['initialize', 'notifications/initialized', 'tools/call', 'tools/call']);
});

test('a different root gets its own process', async () => {
  const { proxy, spawns } = setup();
  await proxy.call({ root: '/work/repo', tool: 'codegraph_explore', args: { query: 'a' } });
  await proxy.call({ root: '/work/other', tool: 'codegraph_explore', args: { query: 'b' } });
  assert.equal(spawns.length, 2);
  assert.deepEqual(spawns.map((entry) => entry.options.env[PROJECT_ENV]), ['/work/repo', '/work/other']);
});

test('every launcher carries the tool allowlist in the child environment', async () => {
  const { proxy, spawns } = setup();
  await proxy.call({ root: '/work/repo', tool: 'codegraph_search', args: { query: 'x' } });
  assert.equal(spawns[0].options.env.CODEGRAPH_MCP_TOOLS, 'explore,search,callers,impact');
  assert.equal(spawns[0].options.env.PATH, '/bin', 'the caller environment is kept');
});

test('dispose ends every proxy and kills it after a grace', async () => {
  const { proxy, children } = setup({ graceMs: 10 });
  await proxy.call({ root: '/work/repo', tool: 'codegraph_explore', args: { query: 'a' } });
  await proxy.call({ root: '/work/other', tool: 'codegraph_explore', args: { query: 'b' } });
  proxy.dispose();
  assert.deepEqual(children.map((child) => child.stdin.ended), [1, 1], 'stdin is ended first');
  assert.deepEqual(children.map((child) => child.killed), [0, 0], 'the grace comes first');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(children.map((child) => child.killed), [1, 1], 'then it is killed');
});

test('a process that died is started again on the next call', async () => {
  const { proxy, spawns, children } = setup();
  await proxy.call({ root: '/work/repo', tool: 'codegraph_explore', args: { query: 'a' } });
  children[0].die();
  const answer = await proxy.call({ root: '/work/repo', tool: 'codegraph_explore', args: { query: 'b' } });
  assert.equal(spawns.length, 2);
  assert.deepEqual(answer, { ok: true, text: 'codegraph_explore:b' });
});

test('a call that gets no answer in time is a failure', async () => {
  const { proxy } = setup({ timeoutMs: 25, behaviour: (message) => handshake(message) });
  const answer = await proxy.call({ root: '/work/repo', tool: 'codegraph_explore', args: { query: 'a' } });
  assert.deepEqual(answer, { ok: false, message: 'The code index did not answer in time; the call was stopped.' });
});

test('an isError reply becomes one plain failure sentence', async () => {
  const { proxy } = setup({
    behaviour: (message) => handshake(message) ?? { jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: 'Symbol not found:\nfoo' }] } },
  });
  const answer = await proxy.call({ root: '/work/repo', tool: 'codegraph_impact', args: { symbol: 'foo' } });
  assert.deepEqual(answer, { ok: false, message: 'Symbol not found: foo' });
});

test('a CLI that cannot start is a failure, never a throw', () => {
  const proxy = createCodegraphProxy({
    spawn: () => {
      throw new Error('ENOENT');
    },
    env: {},
  });
  return proxy.call({ root: '/work/repo', tool: 'codegraph_explore', args: { query: 'a' } }).then((answer) => {
    assert.deepEqual(answer, { ok: false, message: 'The code index could not start; nothing was read.' });
    proxy.dispose();
  });
});

const REPO = path.resolve(__dirname, '..', '..');
// The real CLI answers only for an indexed checkout: no CLI, or a fresh clone without an index, skips instead of failing.
const NO_REAL_INDEX = whichCommand('codegraph', { env: process.env }) === null || !fs.existsSync(path.join(REPO, '.codegraph'));

test('smoke: the real CLI answers a search through the proxy', { skip: NO_REAL_INDEX }, async () => {
  const proxy = createCodegraphProxy({ env: process.env, timeoutMs: 120_000, graceMs: 100 });
  try {
    const answer = await proxy.call({ root: REPO, tool: 'codegraph_search', args: { query: 'createCodegraphProxy', limit: 3 } });
    assert.equal(answer.ok, true);
    assert.match(answer.text, /createCodegraphProxy/);
  } finally {
    proxy.dispose();
  }
});

test('a directory inside the indexed checkout reuses its stdio client', { skip: NO_REAL_INDEX }, async () => {
  const { spawn } = require('node:child_process');
  let launches = 0;
  const proxy = createCodegraphProxy({
    spawn(...args) {
      launches++;
      return spawn(...args);
    },
  });
  try {
    for (const root of [REPO, path.join(REPO, 'lib')]) {
      const answer = await proxy.call({ root, tool: 'codegraph_search', args: { query: 'createCodegraphProxy', limit: 1 } });
      assert.equal(answer.ok, true);
      assert.match(answer.text, /createCodegraphProxy/);
    }
    assert.equal(launches, 1);
  } finally {
    proxy.dispose();
  }
});

test('a cold warm-up launches with the same allowlist as the native proxy', async () => {
  const { warmUpDaemon } = require('../../lib/codegraph/codegraph-warmup.ts');
  let allowlist;
  await warmUpDaemon(REPO, 100, {
    status: () => 'missing',
    project: REPO,
    spawn(_command, options) {
      allowlist = options.env.CODEGRAPH_MCP_TOOLS;
      throw new Error('stop after observing the launch environment');
    },
  });
  assert.equal(allowlist, 'explore,search,callers,impact');
});

test('an empty nested .codegraph directory does not split the parent client', async () => {
  const fs = require('node:fs');
  const { tmpdir } = require('node:os');
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cg-empty-nested-'));
  const { proxy, spawns } = setup();
  try {
    fs.mkdirSync(path.join(root, '.codegraph'));
    fs.writeFileSync(path.join(root, '.codegraph', 'codegraph.db'), '');
    const nested = path.join(root, 'lib');
    fs.mkdirSync(path.join(nested, '.codegraph'), { recursive: true });
    for (const project of [root, nested]) {
      const result = await proxy.call({ root: project, tool: 'codegraph_search', args: { query: 'example' } });
      assert.equal(result.ok, true);
    }
    assert.equal(spawns.length, 1);
  } finally {
    proxy.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
