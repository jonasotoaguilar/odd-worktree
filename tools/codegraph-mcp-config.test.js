'use strict';
// S12: the global MCP entry. The package ensures `mcpServers.codegraph` of <agent dir>/mcp.json has the fields CodeGraph's
// tools need (command, arguments, a direct exposure and the tool allowlist), adds it when it is missing, fixes only what
// differs, keeps everything else, and never rewrites a file
// that is already right. Every case uses a scratch directory: no test reads or writes a real agent directory.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ensureCodegraphServer, CODEGRAPH_SERVER, mcpConfigPath } = require('../lib/codegraph-mcp-config.js');

const scratch = [];
const dir = () => {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-mcp-config-'));
  scratch.push(made);
  return made;
};
after(() => scratch.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const write = (agentDir, value, mode) => {
  const file = path.join(agentDir, 'mcp.json');
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2), mode === undefined ? {} : { mode });
  return file;
};
const read = (agentDir) => JSON.parse(fs.readFileSync(path.join(agentDir, 'mcp.json'), 'utf8'));
const leftovers = (agentDir) => fs.readdirSync(agentDir).filter((name) => name !== 'mcp.json');

test('the entry is the command, its arguments, a direct exposure and the tool allowlist', () => {
  assert.deepEqual(CODEGRAPH_SERVER, {
    command: 'codegraph',
    args: ['serve', '--mcp'],
    exposure: 'direct',
    env: { CODEGRAPH_MCP_TOOLS: 'explore,search,callers,impact' },
  });
  assert.equal(mcpConfigPath('/x/agent'), path.join('/x/agent', 'mcp.json'));
});

// Direct callability is the documented entry-level `exposure` (Pi docs, `docs/mcp.md` § "Control tool exposure":
// "`direct`: Declared to the model like a built-in tool"). It used to be a per-tool `toolExposure` entry because a
// server-wide `direct` declared every CodeGraph tool. `CODEGRAPH_MCP_TOOLS` now bounds what the server lists to the
// four tools this package names, so one server-wide value is the simpler spelling and declares exactly those.
// S15: `node` is out, because it equalled `read` and refused non-source files.
test('direct callability is the entry-level exposure, bounded by the tool allowlist', async () => {
  assert.equal(Object.hasOwn(CODEGRAPH_SERVER, 'toolExposure'), false, 'the entry carries no per-tool exposure');
  assert.deepEqual(CODEGRAPH_SERVER.env, { CODEGRAPH_MCP_TOOLS: 'explore,search,callers,impact' });

  const fresh = dir();
  await ensureCodegraphServer({ agentDir: fresh });
  assert.equal(Object.hasOwn(read(fresh).mcpServers.codegraph, 'toolExposure'), false, 'an added entry writes no per-tool exposure');

  const kept = dir();
  write(kept, { mcpServers: { codegraph: { command: 'codegraph', args: ['serve', '--mcp'], exposure: 'codemode' } } });
  const result = await ensureCodegraphServer({ agentDir: kept });
  assert.equal(result.status, 'fixed');
  assert.deepEqual(result.changes.sort(), ['env.CODEGRAPH_MCP_TOOLS', 'exposure']);
  assert.deepEqual(read(kept).mcpServers.codegraph, CODEGRAPH_SERVER);
});

test('an entry an earlier version wrote gains the exposure and the allowlist and keeps its per-tool entry', async () => {
  const agentDir = dir();
  write(agentDir, {
    mcpServers: { codegraph: { command: 'codegraph', args: ['serve', '--mcp'], toolExposure: { codegraph_explore: 'direct' } } },
  });
  const result = await ensureCodegraphServer({ agentDir });
  assert.equal(result.status, 'fixed');
  assert.deepEqual(result.changes.sort(), ['env.CODEGRAPH_MCP_TOOLS', 'exposure']);
  assert.deepEqual(read(agentDir).mcpServers.codegraph, { ...CODEGRAPH_SERVER, toolExposure: { codegraph_explore: 'direct' } });
});

test('what the user chose is kept: a hidden server and a tool list of their own', async () => {
  const hidden = dir();
  write(hidden, { mcpServers: { codegraph: { command: 'codegraph', args: ['serve', '--mcp'], exposure: 'hidden', env: CODEGRAPH_SERVER.env } } });
  assert.equal((await ensureCodegraphServer({ agentDir: hidden })).status, 'unchanged');
  assert.equal(read(hidden).mcpServers.codegraph.exposure, 'hidden');

  const own = dir();
  write(own, { mcpServers: { codegraph: { command: 'codegraph', args: ['serve', '--mcp'], exposure: 'direct', env: { CODEGRAPH_MCP_TOOLS: 'explore,node' } } } });
  assert.equal((await ensureCodegraphServer({ agentDir: own })).status, 'unchanged');
  assert.equal(read(own).mcpServers.codegraph.env.CODEGRAPH_MCP_TOOLS, 'explore,node');

  const blank = dir();
  write(blank, { mcpServers: { codegraph: { command: 'codegraph', args: ['serve', '--mcp'], exposure: 'direct', env: { CODEGRAPH_MCP_TOOLS: ' ' } } } });
  assert.deepEqual((await ensureCodegraphServer({ agentDir: blank })).changes, ['env.CODEGRAPH_MCP_TOOLS']);
});

test('a missing entry is added and every other server and key is kept', async () => {
  const agentDir = dir();
  write(agentDir, { settings: { a: 1 }, mcpServers: { other: { command: 'x', env: { TOKEN: 'keep' } } } });
  const result = await ensureCodegraphServer({ agentDir });
  assert.equal(result.status, 'added');
  const config = read(agentDir);
  assert.deepEqual(config.mcpServers.codegraph, CODEGRAPH_SERVER);
  assert.deepEqual(config.mcpServers.other, { command: 'x', env: { TOKEN: 'keep' } });
  assert.deepEqual(config.settings, { a: 1 });
  assert.deepEqual(leftovers(agentDir), [], 'no temp file is left behind');
});

test('a missing file is created when the agent directory exists, and not when it does not', async () => {
  const agentDir = dir();
  assert.equal((await ensureCodegraphServer({ agentDir })).status, 'added');
  assert.deepEqual(read(agentDir), { mcpServers: { codegraph: CODEGRAPH_SERVER } });
  const absent = path.join(dir(), 'nope');
  assert.equal((await ensureCodegraphServer({ agentDir: absent })).status, 'skipped');
  assert.equal(fs.existsSync(absent), false);
});

test('an entry that differs is fixed field by field and the rest of the entry is kept', async () => {
  const agentDir = dir();
  write(agentDir, {
    mcpServers: {
      codegraph: {
        command: '/old/codegraph',
        args: ['serve'],
        env: { A: 'b' },
        toolExposure: { codegraph_explore: 'codemode', other_tool: 'hidden' },
      },
    },
  });
  const result = await ensureCodegraphServer({ agentDir });
  assert.equal(result.status, 'fixed');
  assert.deepEqual(result.changes.sort(), ['args', 'command', 'env.CODEGRAPH_MCP_TOOLS', 'exposure']);
  assert.deepEqual(read(agentDir).mcpServers.codegraph, {
    command: 'codegraph',
    args: ['serve', '--mcp'],
    exposure: 'direct',
    env: { A: 'b', CODEGRAPH_MCP_TOOLS: 'explore,search,callers,impact' },
    toolExposure: { codegraph_explore: 'codemode', other_tool: 'hidden' },
  });
});

test('a missing exposure or env, or a non-object entry, is repaired too', async () => {
  const a = dir();
  write(a, { mcpServers: { codegraph: { command: 'codegraph', args: ['serve', '--mcp'] } } });
  assert.equal((await ensureCodegraphServer({ agentDir: a })).status, 'fixed');
  assert.deepEqual(read(a).mcpServers.codegraph, CODEGRAPH_SERVER);
  const b = dir();
  write(b, { mcpServers: { codegraph: 'broken' } });
  assert.equal((await ensureCodegraphServer({ agentDir: b })).status, 'fixed');
  assert.deepEqual(read(b).mcpServers.codegraph, CODEGRAPH_SERVER);
  const c = dir();
  write(c, { mcpServers: [] });
  assert.equal((await ensureCodegraphServer({ agentDir: c })).status, 'invalid');
});

test('a file that is already right is not rewritten, whatever its formatting', async () => {
  const agentDir = dir();
  const text = '{"mcpServers":{"codegraph":{"command":"codegraph","args":["serve","--mcp"],"exposure":"direct","env":{"CODEGRAPH_MCP_TOOLS":"explore,search,callers,impact"}}}}';
  const file = write(agentDir, text);
  const before = fs.statSync(file);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await ensureCodegraphServer({ agentDir })).status, 'unchanged');
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'the bytes are the same');
  assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
});

test('invalid JSON is left untouched and reported, never overwritten', async () => {
  const agentDir = dir();
  const file = write(agentDir, '{ "mcpServers": { oops');
  const result = await ensureCodegraphServer({ agentDir });
  assert.equal(result.status, 'invalid');
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "mcpServers": { oops');
  assert.deepEqual(leftovers(agentDir), []);
});

test('the permission bits of the file are kept', { skip: process.platform === 'win32' }, async () => {
  const agentDir = dir();
  const file = write(agentDir, { mcpServers: {} }, 0o600);
  fs.chmodSync(file, 0o600);
  await ensureCodegraphServer({ agentDir });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('a created file is private to its owner', { skip: process.platform === 'win32' }, async () => {
  const agentDir = dir();
  await ensureCodegraphServer({ agentDir });
  assert.equal(fs.statSync(path.join(agentDir, 'mcp.json')).mode & 0o777, 0o600);
});

test('a failing write is reported, leaves the original and no temp file, and never throws', async () => {
  const agentDir = dir();
  const original = JSON.stringify({ mcpServers: {} });
  const file = write(agentDir, original);
  const failing = { ...fs.promises, rename: async () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } };
  const result = await ensureCodegraphServer({ agentDir, fs: failing });
  assert.equal(result.status, 'failed');
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.deepEqual(leftovers(agentDir), []);
});

test('two sessions in a row change the file once', async () => {
  const agentDir = dir();
  write(agentDir, { mcpServers: {} });
  const [first, second] = [await ensureCodegraphServer({ agentDir }), await ensureCodegraphServer({ agentDir })];
  assert.equal(first.status, 'added');
  assert.equal(second.status, 'unchanged');
});

test('the existing indentation is kept', async () => {
  const agentDir = dir();
  const file = write(agentDir, JSON.stringify({ mcpServers: {} }, null, 4) + '\n');
  await ensureCodegraphServer({ agentDir });
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /\n {4}"mcpServers"/);
  assert.ok(text.endsWith('\n'));
});
