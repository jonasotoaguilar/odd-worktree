'use strict';
// S2/T4: the global MCP entry. This package takes `mcpServers.codegraph` of <agent dir>/mcp.json back out when, and only
// when, the entry is exactly what it wrote: the command, its arguments, a direct exposure and the tool allowlist, and no
// field beyond them. Any other entry is the user's and stays, every other server, key and field is kept, the file is
// rewritten only when the entry went, atomically and with its permission bits, and a file that is not valid JSON is never
// touched. Every case uses a scratch directory: no test reads or writes a real agent directory.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { removeCodegraphServer, CODEGRAPH_SERVER, mcpConfigPath } = require('../../lib/codegraph/codegraph-mcp-config.ts');

const scratch = [];
const dir = () => {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-mcp-config-'));
  scratch.push(made);
  return made;
};
after(() => scratch.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const write = (agentDir, value, mode?) => {
  const file = path.join(agentDir, 'mcp.json');
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2), mode === undefined ? {} : { mode });
  return file;
};
const read = (agentDir) => JSON.parse(fs.readFileSync(path.join(agentDir, 'mcp.json'), 'utf8'));
const leftovers = (agentDir) => fs.readdirSync(agentDir).filter((name) => name !== 'mcp.json');
/** The entry this package wrote, as a fresh copy a case may bend one field of. */
const ours = () => JSON.parse(JSON.stringify(CODEGRAPH_SERVER));

test('the entry this package wrote is the command, its arguments, a direct exposure and the tool allowlist', () => {
  assert.deepEqual(CODEGRAPH_SERVER, {
    command: 'codegraph',
    args: ['serve', '--mcp'],
    exposure: 'direct',
    env: { CODEGRAPH_MCP_TOOLS: 'explore,search,callers,impact' },
  });
  assert.equal(mcpConfigPath('/x/agent'), path.join('/x/agent', 'mcp.json'));
});

test('the exact entry is removed and every other server and key is kept', async () => {
  const agentDir = dir();
  write(agentDir, {
    settings: { a: 1 },
    mcpServers: { codegraph: ours(), other: { command: 'x', env: { TOKEN: 'keep' } } },
  });
  const result = await removeCodegraphServer({ agentDir });
  assert.equal(result.status, 'removed');
  const config = read(agentDir);
  assert.equal(Object.hasOwn(config.mcpServers, 'codegraph'), false);
  assert.deepEqual(config.mcpServers.other, { command: 'x', env: { TOKEN: 'keep' } });
  assert.deepEqual(config.settings, { a: 1 });
  assert.deepEqual(leftovers(agentDir), [], 'no temp file is left behind');
});

// Pi's own default writes `enabled: true` onto a server entry, and this package never did: an entry carrying it is still
// the one this package wrote, while `enabled: false` is the user switching it off and stays theirs.
test('Pi\'s `enabled: true` default still counts as this package\'s entry, `enabled: false` does not', async () => {
  const real = dir();
  write(real, { mcpServers: { codegraph: { enabled: true, ...ours() } } });
  assert.equal((await removeCodegraphServer({ agentDir: real })).status, 'removed');
  assert.deepEqual(read(real), { mcpServers: {} });

  const off = dir();
  const disabled = { enabled: false, ...ours() };
  write(off, { mcpServers: { codegraph: disabled } });
  assert.equal((await removeCodegraphServer({ agentDir: off })).status, 'kept');
  assert.deepEqual(read(off).mcpServers.codegraph, disabled, 'the user disabled it: it stays');

  const bare = dir();
  write(bare, { mcpServers: { codegraph: ours() } });
  assert.equal((await removeCodegraphServer({ agentDir: bare })).status, 'removed', 'no `enabled` field is ours too');
});

test('when it was the only server, `mcpServers` stays an empty object', async () => {
  const agentDir = dir();
  write(agentDir, { mcpServers: { codegraph: ours() } });
  assert.equal((await removeCodegraphServer({ agentDir })).status, 'removed');
  assert.deepEqual(read(agentDir), { mcpServers: {} });
});

// Each of these is one field different from what this package wrote, so the entry is the user's: it stays, and the file
// is not rewritten.
test('a one-field-different entry is kept, and the file is not rewritten', async () => {
  const variants = {
    hidden: (entry) => { entry.exposure = 'hidden'; },
    'direct-by-tool': (entry) => { entry.toolExposure = { codegraph_explore: 'direct' }; },
    'extra-env-key': (entry) => { entry.env.HOME = '/keep'; },
    'other-allowlist': (entry) => { entry.env.CODEGRAPH_MCP_TOOLS = 'explore,search'; },
    'extra-field': (entry) => { entry.cwd = '/keep'; },
    'other-command': (entry) => { entry.command = '/usr/local/bin/codegraph'; },
    'other-args': (entry) => { entry.args = ['serve']; },
    'no-exposure': (entry) => { delete entry.exposure; },
  };
  for (const [label, bend] of Object.entries(variants)) {
    const agentDir = dir();
    const entry = ours();
    bend(entry);
    const file = write(agentDir, { mcpServers: { codegraph: entry } });
    const before = fs.statSync(file);
    const result = await removeCodegraphServer({ agentDir });
    assert.equal(result.status, 'kept', label);
    assert.deepEqual(read(agentDir).mcpServers.codegraph, entry, `${label}: the entry is untouched`);
    assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs, `${label}: nothing was rewritten`);
    assert.deepEqual(leftovers(agentDir), [], label);
  }
});

test('an absent entry, a missing file and a file with no `mcpServers` are all `absent`', async () => {
  const empty = dir();
  write(empty, { mcpServers: { other: { command: 'x' } } });
  assert.equal((await removeCodegraphServer({ agentDir: empty })).status, 'absent');
  assert.deepEqual(read(empty), { mcpServers: { other: { command: 'x' } } });
  const blank = dir();
  write(blank, { settings: {} });
  assert.equal((await removeCodegraphServer({ agentDir: blank })).status, 'absent');
  const absent = dir();
  assert.equal((await removeCodegraphServer({ agentDir: absent })).status, 'absent');
  assert.deepEqual(fs.readdirSync(absent), [], 'a missing file is not created');
  assert.equal((await removeCodegraphServer({ agentDir: undefined })).status, 'skipped');
});

test('two calls in a row change the file once', async () => {
  const agentDir = dir();
  write(agentDir, { mcpServers: { codegraph: ours() } });
  const [first, second] = [await removeCodegraphServer({ agentDir }), await removeCodegraphServer({ agentDir })];
  assert.equal(first.status, 'removed');
  assert.equal(second.status, 'absent');
});

test('invalid JSON, a non-object document or a non-object `mcpServers` is left untouched and reported', async () => {
  for (const bad of ['{ "mcpServers": { oops', '[]', '42']) {
    const agentDir = dir();
    const file = write(agentDir, bad);
    const result = await removeCodegraphServer({ agentDir });
    assert.equal(result.status, 'invalid', bad);
    assert.equal(fs.readFileSync(file, 'utf8'), bad);
    assert.deepEqual(leftovers(agentDir), []);
  }
  const list = dir();
  write(list, { mcpServers: [] });
  assert.equal((await removeCodegraphServer({ agentDir: list })).status, 'invalid');
});

test('the permission bits of the file are kept', { skip: process.platform === 'win32' }, async () => {
  const agentDir = dir();
  const file = write(agentDir, { mcpServers: { codegraph: ours() } }, 0o600);
  fs.chmodSync(file, 0o600);
  await removeCodegraphServer({ agentDir });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('the existing indentation is kept', async () => {
  const agentDir = dir();
  const file = write(agentDir, `${JSON.stringify({ mcpServers: { codegraph: ours() } }, null, 4)}\n`);
  await removeCodegraphServer({ agentDir });
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /\n {4}"mcpServers"/);
  assert.ok(text.endsWith('\n'));
});

test('a failing write is reported, leaves the original and no temp file, and never throws', async () => {
  const agentDir = dir();
  const original = JSON.stringify({ mcpServers: { codegraph: ours() } });
  const file = write(agentDir, original);
  const failing = { ...fs.promises, rename: async () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } };
  const result = await removeCodegraphServer({ agentDir, fs: failing });
  assert.equal(result.status, 'failed');
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.deepEqual(leftovers(agentDir), []);
});

test('an unreadable file is reported and untouched', async () => {
  const agentDir = dir();
  fs.mkdirSync(path.join(agentDir, 'mcp.json'));
  assert.equal((await removeCodegraphServer({ agentDir })).status, 'unreadable');
});
