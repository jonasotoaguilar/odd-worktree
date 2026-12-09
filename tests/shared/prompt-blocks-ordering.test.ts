'use strict';
// The four prompt blocks a session's system prompt carries, in the ONE order they are appended — the
// ODD worktrees rules, the CodeGraph section with the `bash` line, the `## Code comments` rules and the
// user's own name.
//
// WHY THIS SUITE EXISTS. Three of the four are contributed by other entries (`extensions/codegraph.ts`,
// `extensions/comments.ts`, `extensions/identity.ts`), and Pi discovers entries with `readdirSync` and
// loads each one with its own module instances, so nothing promises that any of them loaded before the
// core. An entry that registered its own `before_agent_start` could therefore land its block in front of
// the worktree rules. The mechanism is the core's: it keeps the ONE `before_agent_start` handler and, at
// the exact point each block sat, asks a process-wide channel for that block's pieces
// (`lib/extension-support/process-slot.ts`). This suite is the witness: the same entries loaded in
// BOTH orders, against one host each, produce the same four blocks in the same order.
//
// Nothing here reads internals: it loads the entries the way the host does (each in its own scratch
// module, its stubs and relative-import rewriting included), fires the `before_agent_start`
// observations the host received, and asserts the prompt a person would read.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { LIB_DIR, SHELL_SLOT, defaultShellApi, stubbedSource, withGhPath } = require('../fixtures/load-extension.ts');

const ROOT = path.resolve(__dirname, '..', '..');
const CORE = path.join(ROOT, 'extensions', 'odd-worktree-tools.ts');
const CODEGRAPH = path.join(ROOT, 'extensions', 'codegraph.ts');
const COMMENTS = path.join(ROOT, 'extensions', 'comments.ts');
const IDENTITY = path.join(ROOT, 'extensions', 'identity.ts');

// The four blocks, in the order the prompt carries them. Each marker is the block's own heading,
// which is also what makes a block idempotent.
const MARKERS = ['## ODD worktrees', '## Code exploration', '## Code comments', '## User identity'];

// Both workspace modules On, so all four blocks are live; `Skills+` stays out, which is its default
// and not this suite's question, so the core registers exactly ONE `before_agent_start`.
const ALL: any = Object.freeze({ codegraph: true, worktrees: true, comments: true, skills: false });

// The CodeGraph entry answers its three events only where its CLI exists, which is the same condition
// that puts `## Code exploration` in the prompt. A host without the CLI (a CI runner) would leave the
// block out and register none of those events, so this suite supplies the CLI it speaks about instead
// of depending on what the machine happens to have installed.
const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-prompt-order-cli-'));
fs.writeFileSync(path.join(cliDir, 'codegraph'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
const savedPath = process.env.PATH;

const savedEnv = {
  libDir: process.env.GENTLE_WORKTREE_LIB_DIR,
  shellApi: globalThis[SHELL_SLOT],
  child: process.env.GENTLE_PI_AGENTS_CHILD,
  prompt: process.env.ODD_WORKTREE_PROMPT,
};
// The blocks themselves honour these two: a suite that ran inside a delegated child (or under
// `ODD_WORKTREE_PROMPT=0`) would otherwise assert against a prompt the package was told to keep
// empty. They are cleared once here, so this suite reads the orchestrator's prompt in every
// environment, and put back when it ends.
delete process.env.GENTLE_PI_AGENTS_CHILD;
delete process.env.ODD_WORKTREE_PROMPT;
process.env.PATH = `${cliDir}${path.delimiter}${savedPath === undefined ? '' : savedPath}`;
after(() => {
  fs.rmSync(cliDir, { recursive: true, force: true });
  if (savedPath === undefined) delete process.env.PATH;
  else process.env.PATH = savedPath;
  if (savedEnv.libDir === undefined) delete process.env.GENTLE_WORKTREE_LIB_DIR;
  else process.env.GENTLE_WORKTREE_LIB_DIR = savedEnv.libDir;
  if (savedEnv.shellApi === undefined) delete globalThis[SHELL_SLOT];
  else globalThis[SHELL_SLOT] = savedEnv.shellApi;
  for (const [key, value] of [['GENTLE_PI_AGENTS_CHILD', savedEnv.child], ['ODD_WORKTREE_PROMPT', savedEnv.prompt]]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// The CodeGraph section and the worktree rules are only appended to a session that is a git checkout
// holding the tool they speak about, and neither is appended inside a delegated child or under
// `ODD_WORKTREE_PROMPT=0` — the two escapes the blocks themselves honour.
const REPO = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-prompt-order-repo-'));
fs.mkdirSync(path.join(REPO, '.git'));
after(() => fs.rmSync(REPO, { recursive: true, force: true }));

/**
 * The four entries loaded in the given order, each as its own module against ONE host — what Pi does
 * when it picks an order this suite does not: nothing is composed, so an entry loaded first cannot see
 * the other's module state, and the `pi` object is the same one for all four.
 */
async function loadInOrder(order, modules = ALL) {
  process.env.GENTLE_WORKTREE_LIB_DIR = LIB_DIR;
  const shellApi = defaultShellApi();
  // The store the blocks read: the switches handed in (they are read at registration), and a name,
  // because `## User identity` is only there for a person who stored one. Both are DOCUMENTS of the
  // one `odd-worktree` store, keyed the way `lib/modules.js` and `lib/user-identity.js` read them.
  const document = { modules: { ...modules }, identity: { schema: 1, name: 'Jona' } };
  shellApi.api.createStore = () => ({
    get: (key, fallback) => (Object.hasOwn(document, key) ? document[key] : fallback),
    set: (key, value) => { document[key] = value; },
    delete: (key) => { delete document[key]; },
  });
  globalThis[SHELL_SLOT] = shellApi.api;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-prompt-order-'));
  try {
    const hooks = [];
    const host = {
      registerCommand: () => {},
      registerTool: () => {},
      registerMessageRenderer: () => {},
      registerEntryRenderer: () => {},
      appendEntry: () => {},
      registerShortcut: () => {},
      registerProvider: () => {},
      sendMessage: () => {},
      on: (event, handler) => { hooks.push([event, handler]); },
    };
    for (const [index, entryPath] of order.entries()) {
      // One scratch module per entry, named by position: two entries are both `index.ts`.
      const copy = path.join(dir, `${index}.mts`);
      fs.writeFileSync(copy, stubbedSource(entryPath));
      const factory = (await import(pathToFileURL(copy).href)).default;
      assert.equal(typeof factory, 'function', `${path.relative(ROOT, entryPath)} default-exports a factory`);
      factory(host);
    }
    return hooks;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The host's own `before_agent_start` round trip: every observation, and the prompt it leaves. */
async function promptOf(hooks) {
  const options: any = { selectedTools: ['explore_code'] };
  for (const [name, handler] of hooks) {
    if (name === 'before_agent_start') await handler({ systemPromptOptions: options }, { cwd: REPO });
  }
  return options.appendSystemPrompt ?? '';
}

const ORDERS: [string, string[]][] = [
  ['the entries before the core', [COMMENTS, CODEGRAPH, IDENTITY, CORE]],
  ['the core before the entries', [CORE, IDENTITY, CODEGRAPH, COMMENTS]],
];

describe('the four prompt blocks keep the monolith order whatever order the entries load in', () => {
  for (const [label, order] of ORDERS) {
    test(`${label}: all four blocks, each once, in the order the monolith appended them`, async () => {
      const prompt = await withGhPath('present', async () => promptOf(await loadInOrder(order)));
      const positions = MARKERS.map((marker) => prompt.indexOf(marker));
      MARKERS.forEach((marker, index) => {
        assert.ok(positions[index] >= 0, `${marker} is in the prompt: ${prompt}`);
        assert.equal(prompt.split(marker).length - 1, 1, `${marker} appears once`);
      });
      assert.deepEqual(positions, [...positions].sort((left, right) => left - right),
        `ODD worktrees, CodeGraph, comments, identity — in that order: ${prompt}`);
    });
  }

  test('both orders leave the host the same shape: one prompt observation, the core\'s own', async () => {
    const entriesFirst = await withGhPath('present', () => loadInOrder(ORDERS[0][1]));
    const coreFirst = await withGhPath('present', () => loadInOrder(ORDERS[1][1]));
    // The SHAPE is the same in both orders — the same events, with the same number of observations of
    // each — read as a multiset, because what a load order moves is WHERE a handler sits and never how
    // many there are. The CodeGraph entry answers three events no other entry answers, so its place in
    // the list is theirs alone.
    assert.deepEqual(
      entriesFirst.map(([name]) => name).sort(),
      coreFirst.map(([name]) => name).sort(),
      'both orders leave the host the same events, and the same number of observations of each',
    );
    // The prompt is the core's ONE observation in both orders, never one per entry.
    assert.equal(entriesFirst.filter(([name]) => name === 'before_agent_start').length, 1,
      'the position is one observation the core keeps, never one per entry');
    assert.equal(coreFirst.filter(([name]) => name === 'before_agent_start').length, 1,
      'and one in the other order too');
    // The events the CodeGraph entry owns by itself are registered in both orders: with the entry out of
    // the load the block above would be absent, and `session_compact` would be registered by nobody.
    for (const [label, hooks] of [['the entries first', entriesFirst], ['the core first', coreFirst]]) {
      for (const own of ['session_start', 'session_shutdown', 'session_compact']) {
        assert.ok(hooks.some(([name]) => name === own), `${label}: the CodeGraph entry still answers ${own}`);
      }
    }
    assert.equal(await withGhPath('present', async () => promptOf(entriesFirst)),
      await withGhPath('present', async () => promptOf(coreFirst)),
      'and the assembled prompt is identical');
  });

  test('Comments+ off leaves the block out in both orders, whatever a previous load left behind', async () => {
    // The switch is read at registration, by the core's own dispatch and by the entry: with it off the
    // channel is never asked, so a piece an earlier load registered cannot speak.
    for (const [, order] of ORDERS) {
      const prompt = await withGhPath('present', async () => promptOf(await loadInOrder(order, { ...ALL, comments: false })));
      assert.doesNotMatch(prompt, /## Code comments/, `${order.join(' → ')}: no comment rules`);
      for (const marker of ['## ODD worktrees', '## Code exploration', '## User identity']) {
        assert.ok(prompt.includes(marker), `${order.join(' → ')}: ${marker} stays`);
      }
    }
    // And On again, from the same process: the piece a load with the switch On registers is the one
    // that speaks, so the switch is not a one-way door for the channel.
    const back = await withGhPath('present', async () => promptOf(await loadInOrder(ORDERS[0][1])));
    assert.ok(back.includes('## Code comments'), 'On again still appends it');
  });
});
