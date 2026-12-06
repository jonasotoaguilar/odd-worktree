'use strict';
// S2/S6/T4: `<config home>/tools.json` carries the native CodeGraph tools, only the ones each agent's own role text
// uses, exactly while `Codegraph+` is On and the CLI is installed. `gentle-ai-explore` and `gentle-ai-worker` get all
// four, and the two roles that run tests — the worker and the verifier — also get the two test tools (S1); the fix and
// judge agents get explore, callers and impact. A run also takes back what an
// earlier version of this package wrote there — the `mcp__codegraph` server name in all six and the `ls` it added to
// `gentle-ai-explore` — and Off takes every name this package owns out. Nothing else in the file is touched: other
// agents, other tool names, `remove` lists and unknown keys stay, the indentation stays, an unchanged file is not
// rewritten and an invalid one is left alone. Every case uses a scratch directory: no test reads or writes a real
// config home.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const agentTools = require('../lib/codegraph-agent-tools.js');

const AGENTS = ['gentle-ai-explore', 'gentle-ai-verify', 'gentle-ai-worker', 'jd-fix-agent', 'jd-judge-a', 'jd-judge-b'];
// The server and the `ls` an earlier version wrote here; the native tools replace both.
const SERVER = 'mcp__codegraph';
const SERVER_TOOL = 'mcp__codegraph__codegraph_explore';
const LS = 'ls';
const EXPLORE = 'gentle-ai-explore';
/** S6: the names each agent's role text uses, in the order a missing entry receives them. */
const ALL_FOUR = ['explore_code', 'symbol_search', 'callers_of', 'impact_of'];
const THREE = ['explore_code', 'callers_of', 'impact_of'];
/** S1: the test files a change reaches, held by the two roles that run tests. */
const WRITE_SET = [...ALL_FOUR, 'changed_tests', 'run_tests'];
const VERIFY_SET = [...THREE, 'changed_tests', 'run_tests'];
const SEARCHERS = ['gentle-ai-explore', 'gentle-ai-worker'];
const wantedFor = (agent) => {
  if (agent === 'gentle-ai-explore') return ALL_FOUR;
  if (agent === 'gentle-ai-worker') return WRITE_SET;
  if (agent === 'gentle-ai-verify') return VERIFY_SET;
  return THREE;
};

const scratch = [];
const dir = () => {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-agent-tools-'));
  scratch.push(made);
  return made;
};
after(() => scratch.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const file = (home) => path.join(home, 'tools.json');
const put = (home, value, mode) => fs.writeFileSync(file(home), typeof value === 'string' ? value : JSON.stringify(value, null, 2), mode === undefined ? {} : { mode });
const read = (home) => JSON.parse(fs.readFileSync(file(home), 'utf8'));
const leftovers = (home) => fs.readdirSync(home).filter((name) => name !== 'tools.json');
const allAdd = () => Object.fromEntries(AGENTS.map((name) => [name, { add: wantedFor(name) }]));

test('the five native names, and the set each of the six agents holds', () => {
  assert.deepEqual([...agentTools.CODEGRAPH_AGENTS], AGENTS);
  assert.equal(agentTools.CODEGRAPH_SERVER_TOOL, SERVER, 'the name an earlier version wrote is still owned');
  assert.equal(agentTools.NATIVE_LS_TOOL, LS, 'and so is the `ls` it added');
  assert.deepEqual(Object.keys(agentTools.AGENT_NATIVE_TOOLS).sort(), [...AGENTS].sort());
  for (const agent of AGENTS) assert.deepEqual([...agentTools.AGENT_NATIVE_TOOLS[agent]], wantedFor(agent), agent);
  assert.equal(agentTools.toolsConfigPath('/x/gentle-ai'), path.join('/x/gentle-ai', 'tools.json'));
});

describe('On: add only the names the role uses', () => {
  test('creates the file with the six agents and their own sets', async () => {
    const home = dir();
    const result = await agentTools.reconcileAgentTools({ configHome: home, enabled: true });
    assert.equal(result.status, 'created');
    assert.deepEqual(read(home), allAdd());
    assert.deepEqual(read(home)['gentle-ai-verify'], { add: VERIFY_SET }, 'the verifier gets the three and the test answer');
    assert.deepEqual(read(home)[EXPLORE], { add: ALL_FOUR });
    assert.deepEqual(leftovers(home), []);
  });

  test('adds the native names next to what an agent already has, and keeps every other agent, remove list and key', async () => {
    const home = dir();
    put(home, {
      [EXPLORE]: { add: ['web_search'], remove: ['bash'], note: 'mine' },
      'gentle-ai-worker': { add: [] },
      'some-other-agent': { add: ['x'] },
      extra: 1,
    });
    const result = await agentTools.reconcileAgentTools({ configHome: home, enabled: true });
    assert.equal(result.status, 'updated');
    assert.deepEqual(read(home), {
      [EXPLORE]: { add: ['web_search', ...ALL_FOUR], remove: ['bash'], note: 'mine' },
      'gentle-ai-worker': { add: WRITE_SET },
      'some-other-agent': { add: ['x'] },
      extra: 1,
      'gentle-ai-verify': { add: VERIFY_SET },
      'jd-fix-agent': { add: THREE },
      'jd-judge-a': { add: THREE },
      'jd-judge-b': { add: THREE },
    });
  });

  test('an entry that is already right is not rewritten, and keeps its tabs and its mode', async () => {
    const home = dir();
    const text = `${JSON.stringify(allAdd(), null, '\t')}\n`;
    put(home, text, 0o640);
    const before = fs.statSync(file(home));
    const result = await agentTools.reconcileAgentTools({ configHome: home, enabled: true });
    assert.equal(result.status, 'unchanged');
    assert.equal(fs.readFileSync(file(home), 'utf8'), text);
    assert.equal(fs.statSync(file(home)).mtimeMs, before.mtimeMs);
  });

  test('a rewrite keeps the indentation and the permission bits of the file', async () => {
    const home = dir();
    put(home, '{\n\t"gentle-ai-explore": {\n\t\t"add": ["web_search"]\n\t}\n}\n', 0o640);
    await agentTools.reconcileAgentTools({ configHome: home, enabled: true });
    assert.match(fs.readFileSync(file(home), 'utf8'), /\n\t"gentle-ai-explore": \{\n\t\t"add": \[/);
    assert.equal(fs.statSync(file(home)).mode & 0o777, 0o640);
  });

  // S17: each name keeps the user's decision on its own; the agent's other names are still added.
  test('an agent whose own remove list names a tool gains its other names and keeps the remove entry', async () => {
    const home = dir();
    put(home, { [EXPLORE]: { add: [], remove: ['symbol_search'] }, 'gentle-ai-verify': { add: [], remove: ['impact_of'] } });
    await agentTools.reconcileAgentTools({ configHome: home, enabled: true });
    assert.deepEqual(read(home)[EXPLORE], { add: ['explore_code', 'callers_of', 'impact_of'], remove: ['symbol_search'] });
    assert.deepEqual(read(home)['gentle-ai-verify'], { add: ['explore_code', 'callers_of', 'changed_tests', 'run_tests'], remove: ['impact_of'] });
    const other = dir();
    put(other, { [EXPLORE]: { add: [], remove: ['explore_code', 'symbol_search', 'callers_of', 'impact_of'] } });
    await agentTools.reconcileAgentTools({ configHome: other, enabled: true });
    assert.deepEqual(read(other)[EXPLORE], { add: [], remove: ['explore_code', 'symbol_search', 'callers_of', 'impact_of'] });
  });

  test('an agent entry that is not an object, or whose add is not a list, is left as it is', async () => {
    const home = dir();
    put(home, { [EXPLORE]: 'x', 'gentle-ai-verify': { add: 'mcp' } });
    await agentTools.reconcileAgentTools({ configHome: home, enabled: true });
    assert.equal(read(home)[EXPLORE], 'x');
    assert.deepEqual(read(home)['gentle-ai-verify'], { add: 'mcp' });
    assert.deepEqual(read(home)['gentle-ai-worker'], { add: WRITE_SET });
  });

  // S6/T4: the server name of an earlier version and its `ls` are taken back out of the six, a native name an agent's set
  // lacks goes too, and every other name of the user stays. No `review-*` agent is ever touched.
  test('takes the earlier server name and `ls` back out, keeps the user\'s other names, and touches no reviewer', async () => {
    const home = dir();
    put(home, {
      ...Object.fromEntries(AGENTS.map((name) => [name, { add: [SERVER, LS, ...ALL_FOUR, 'web_search'] }])),
      'review-risk': { add: ['read', LS] },
    });
    const result = await agentTools.reconcileAgentTools({ configHome: home, enabled: true });
    assert.equal(result.status, 'updated');
    const doc = read(home);
    for (const agent of AGENTS) {
      const kept = doc[agent].add;
      assert.equal(kept.includes(SERVER), false, `${agent}: the server name is gone`);
      assert.equal(kept.includes(LS), false, `${agent}: and so is the added \`ls\``);
      assert.deepEqual(kept.filter((name) => name === 'web_search'), ['web_search'], `${agent}: the user's other name stays`);
      for (const name of THREE) assert.ok(kept.includes(name), `${agent} keeps ${name}`);
    }
    assert.equal(doc['gentle-ai-verify'].add.includes('symbol_search'), false, 'verify never searches by name');
    assert.deepEqual(doc[EXPLORE].add, [...ALL_FOUR, 'web_search'], 'and keeps the user\'s name after its own set');
    assert.deepEqual(doc['review-risk'], { add: ['read', LS] }, 'a review-* agent never loses its own `ls`');
    const again = await agentTools.reconcileAgentTools({ configHome: home, enabled: true });
    assert.equal(again.status, 'unchanged', 'a reconciled file is not rewritten');
  });

  test('adds nothing and changes nothing for a `review-*` agent', async () => {
    const home = dir();
    put(home, { 'some-other-agent': { add: ['x'] }, 'review-risk': { add: ['read'] } });
    const result = await agentTools.reconcileAgentTools({ configHome: home, enabled: true });
    assert.equal(result.status, 'updated');
    const doc = read(home);
    assert.deepEqual(doc['review-risk'], { add: ['read'] });
    assert.deepEqual(doc['some-other-agent'], { add: ['x'] });
    assert.deepEqual(result.agents, AGENTS);
    for (const agent of AGENTS) assert.deepEqual(doc[agent], { add: wantedFor(agent) }, agent);
  });
});

describe('Off: take every owned name out', () => {
  test('removes the native names, the server and its tool spellings, and `ls`; the rest stays', async () => {
    const home = dir();
    put(home, {
      [EXPLORE]: { add: [...ALL_FOUR, SERVER, LS, 'web_search'] },
      'gentle-ai-verify': { add: [SERVER_TOOL, 'explore_code'], remove: ['bash'] },
      'gentle-ai-worker': { add: WRITE_SET },
      'some-other-agent': { add: [SERVER, LS, 'explore_code'] },
      extra: 1,
    });
    const result = await agentTools.reconcileAgentTools({ configHome: home, enabled: false });
    assert.equal(result.status, 'updated');
    assert.deepEqual(read(home), {
      [EXPLORE]: { add: ['web_search'] },
      'gentle-ai-verify': { remove: ['bash'] },
      'some-other-agent': { add: [SERVER, LS, 'explore_code'] },
      extra: 1,
    });
  });

  test('a name that only starts with one of them is not the tool and stays', async () => {
    const home = dir();
    put(home, { [EXPLORE]: { add: [SERVER, 'ls-tree', 'explore_code_v2', 'mcp__context7__query'] } });
    await agentTools.reconcileAgentTools({ configHome: home, enabled: false });
    assert.deepEqual(read(home)[EXPLORE], { add: ['ls-tree', 'explore_code_v2', 'mcp__context7__query'] });
  });

  test('an entry that Off leaves empty goes away; an empty file stays a valid document', async () => {
    const home = dir();
    put(home, allAdd());
    await agentTools.reconcileAgentTools({ configHome: home, enabled: false });
    assert.deepEqual(read(home), {});
  });

  test('a missing file stays missing, and a file with nothing to take out is not rewritten', async () => {
    const home = dir();
    assert.equal((await agentTools.reconcileAgentTools({ configHome: home, enabled: false })).status, 'unchanged');
    assert.equal(fs.existsSync(file(home)), false);
    put(home, { [EXPLORE]: { add: ['web_search'] } });
    const before = fs.statSync(file(home));
    assert.equal((await agentTools.reconcileAgentTools({ configHome: home, enabled: false })).status, 'unchanged');
    assert.equal(fs.statSync(file(home)).mtimeMs, before.mtimeMs);
  });
});

describe('what it never does', () => {
  test('a file that is not valid JSON, or not an object, is left untouched and reported', async () => {
    for (const bad of ['{ nope', '[]', '42', 'null']) {
      for (const enabled of [true, false]) {
        const home = dir();
        put(home, bad);
        const result = await agentTools.reconcileAgentTools({ configHome: home, enabled });
        assert.equal(result.status, 'invalid', `${bad} / ${enabled}`);
        assert.equal(fs.readFileSync(file(home), 'utf8'), bad);
        assert.deepEqual(leftovers(home), []);
      }
    }
  });

  test('no config home, an unreadable file or a failing write answers a status and never throws', async () => {
    assert.equal((await agentTools.reconcileAgentTools({ configHome: undefined, enabled: true })).status, 'skipped');
    const home = dir();
    fs.mkdirSync(file(home));
    assert.equal((await agentTools.reconcileAgentTools({ configHome: home, enabled: true })).status, 'unreadable');
    const writable = dir();
    put(writable, { x: 1 });
    const failing = {
      ...fs.promises,
      rename: async () => { throw new Error('disk'); },
    };
    const result = await agentTools.reconcileAgentTools({ configHome: writable, enabled: true, fs: failing });
    assert.equal(result.status, 'failed');
    assert.deepEqual(read(writable), { x: 1 });
    assert.deepEqual(leftovers(writable), []);
  });
});

// The session start looks again, so a switch changed while no session ran, or a CLI that went away, is corrected.
describe('the session-start check', () => {
  const fakePi = () => {
    const handlers = [];
    return { handlers, on: (name, fn) => { if (name === 'session_start') handlers.push(fn); } };
  };
  // The host never awaits the check, so its only signal is the effect it has: poll for that effect under a bounded
  // deadline instead of sleeping a fixed time, which a loaded runner can outlast.
  const POLL_MS = 10;
  const EFFECT_DEADLINE_MS = 5000;
  const SETTLE_MS = 200;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitUntil = async (held, deadlineMs) => {
    const deadline = Date.now() + deadlineMs;
    for (;;) {
      if (held()) return true;
      if (Date.now() >= deadline) return false;
      await pause(POLL_MS);
    }
  };
  const gone = (home) => () => {
    try {
      return Object.keys(read(home)).length === 0;
    } catch {
      return false;
    }
  };
  const said = (notices) => () => notices.length > 0;
  const start = async (pi, notices = [], effect) => {
    for (const handler of pi.handlers) {
      const returned = handler({ reason: 'startup' }, { ui: { notify: (text, level) => notices.push([text, level]) } });
      assert.equal(returned, undefined, 'a session_start handler never returns a promise');
    }
    // A case that expects nothing to happen still gets a bounded chance to act before it is asserted.
    await waitUntil(effect || (() => false), effect ? EFFECT_DEADLINE_MS : SETTLE_MS);
    return notices;
  };
  const env = (home, extra = {}) => ({ GENTLE_PI_CONFIG_HOME: home, ...extra });

  test('On with the CLI adds the names once per process and says so', async () => {
    const home = dir();
    const pi = fakePi();
    agentTools.registerAgentToolsSync(pi, { enabled: true, env: env(home), hasCli: () => true });
    const notices = [];
    await start(pi, notices, said(notices));
    assert.deepEqual(read(home), allAdd());
    assert.equal(notices.length, 1);
    assert.match(notices[0][0], /tools\.json/);
    assert.match(notices[0][0], /\/reload/);
    assert.deepEqual(await start(pi), [], 'a second session start in the same process checks nothing');
  });

  test('On without the CLI takes the names out, and so does Off', async () => {
    for (const [enabled, hasCli] of [[true, false], [false, true], [false, false]]) {
      const home = dir();
      put(home, allAdd());
      const pi = fakePi();
      agentTools.registerAgentToolsSync(pi, { enabled, env: env(home), hasCli: () => hasCli });
      await start(pi, [], gone(home));
      assert.deepEqual(read(home), {}, `enabled=${enabled} cli=${hasCli}`);
    }
  });

  // The check is started, never returned, so its only signal is the effect on the file: a wait on a fixed sleep races it.
  test('a reconcile slower than a fixed sleep is still waited for', async () => {
    const home = dir();
    put(home, allAdd());
    const pi = fakePi();
    agentTools.registerAgentToolsSync(pi, {
      enabled: true,
      env: env(home),
      hasCli: () => false,
      impl: {
        reconcileAgentTools: async (args) => {
          await new Promise((resolve) => setTimeout(resolve, 150));
          return agentTools.reconcileAgentTools(args);
        },
      },
    });
    await start(pi, [], gone(home));
    assert.deepEqual(read(home), {}, 'a slow reconcile is still waited for');
  });

  test('an entry that is already right says nothing; an invalid file warns and stays', async () => {
    const home = dir();
    put(home, allAdd());
    const pi = fakePi();
    agentTools.registerAgentToolsSync(pi, { enabled: true, env: env(home), hasCli: () => true });
    assert.deepEqual(await start(pi), []);
    const broken = dir();
    put(broken, '{ nope');
    const pi2 = fakePi();
    agentTools.registerAgentToolsSync(pi2, { enabled: true, env: env(broken), hasCli: () => true });
    const notices = [];
    await start(pi2, notices, said(notices));
    assert.equal(notices.length, 1);
    assert.equal(notices[0][1], 'warning');
    assert.equal(fs.readFileSync(file(broken), 'utf8'), '{ nope');
  });

  test('a subagent child and a host without events register and write nothing', async () => {
    const home = dir();
    const pi = fakePi();
    assert.equal(agentTools.registerAgentToolsSync(pi, { enabled: true, env: env(home, { GENTLE_PI_AGENTS_CHILD: '1' }), hasCli: () => true }).registered, false);
    assert.equal(pi.handlers.length, 0);
    assert.equal(agentTools.registerAgentToolsSync({}, { enabled: true, env: env(home), hasCli: () => true }).registered, false);
    assert.equal(fs.existsSync(file(home)), false);
  });

  test('a failure in the check never breaks the session start', async () => {
    const pi = fakePi();
    agentTools.registerAgentToolsSync(pi, { enabled: true, env: env('/nonexistent/never'), hasCli: () => { throw new Error('probe'); } });
    await assert.doesNotReject(start(pi));
  });
});

// Turning Codegraph+ On is the moment the MCP entry is taken out and the agents are wired, so the next /reload already
// has the native tools.
describe('the switch', () => {
  test('On removes this package\'s MCP entry and adds the agents; Off only takes the agents out', async () => {
    const agentDir = dir();
    const home = dir();
    const env = { GENTLE_PI_CONFIG_HOME: home };
    const entry = {
      command: 'codegraph',
      args: ['serve', '--mcp'],
      exposure: 'direct',
      env: { CODEGRAPH_MCP_TOOLS: 'explore,search,callers,impact' },
    };
    fs.writeFileSync(path.join(agentDir, 'mcp.json'), JSON.stringify({ mcpServers: { codegraph: entry, other: { command: 'x' } } }));
    const on = await agentTools.applyCodegraphSwitch({ on: true, env, agentDir });
    assert.equal(on.mcp.status, 'removed');
    assert.equal(on.tools.status, 'created');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(agentDir, 'mcp.json'), 'utf8')).mcpServers, { other: { command: 'x' } });
    assert.deepEqual(read(home), allAdd());
    const off = await agentTools.applyCodegraphSwitch({ on: false, env, agentDir });
    assert.equal(off.mcp, undefined, 'Off leaves the user\'s MCP configuration alone');
    assert.equal(off.tools.status, 'updated');
    assert.deepEqual(read(home), {});
  });

  test('a failure on one file never stops the other', async () => {
    const agentDir = dir();
    const home = dir();
    put(home, '{ nope');
    const result = await agentTools.applyCodegraphSwitch({ on: true, env: { GENTLE_PI_CONFIG_HOME: home }, agentDir });
    assert.equal(result.mcp.status, 'absent');
    assert.equal(result.tools.status, 'invalid');
  });
});
