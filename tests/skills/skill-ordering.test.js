'use strict';
// Invariant 22 and S4 (T10b): WHERE the skill observations sit is a contract, and extracting the
// group into `extensions/skills/` must not be able to move it.
//
// Pi discovers entries with `readdirSync` and loads each one with its own module instances, so the
// order two entries register in is not something either can promise. The mechanism is therefore the
// core's: it keeps one observation per event, at the point the monolith registered the group, and
// runs the handlers the skills entry registered as pieces on a process-wide channel. This suite is
// the witness, through the host calls only: the same entries loaded in BOTH orders dispatch a
// `tool_call` in the same order, and the refusal a call that breaks two rules shows is the same one.
//
// Nothing here reads internals: it loads the entries the way `tests/fixtures/load-extension.js`
// loads them (each in its own scratch module, its stubs and relative-import rewriting included),
// drives the registered `tool_call` hypotheses through the host's own rule — the first handler that
// answers ends the call — and asserts what a person would see.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { LIB_DIR, SHELL_SLOT, defaultShellApi, stubbedSource, withGhPath } = require('../fixtures/load-extension.js');

const ROOT = path.resolve(__dirname, '..', '..');
const CORE = path.join(ROOT, 'extensions', 'odd-worktree-tools.ts');
const SKILLS = path.join(ROOT, 'extensions', 'skills', 'index.ts');

const savedEnv = { libDir: process.env.GENTLE_WORKTREE_LIB_DIR, shellApi: globalThis[SHELL_SLOT] };
after(() => {
  if (savedEnv.libDir === undefined) delete process.env.GENTLE_WORKTREE_LIB_DIR;
  else process.env.GENTLE_WORKTREE_LIB_DIR = savedEnv.libDir;
  if (savedEnv.shellApi === undefined) delete globalThis[SHELL_SLOT];
  else globalThis[SHELL_SLOT] = savedEnv.shellApi;
});

// Both halves On: the call below has to be refused by a worktree guard AND by a skill rule for the
// question to mean anything. The fixture's own shell API answers that store by default.
const MODULES = Object.freeze({ codegraph: false, worktrees: true, skills: true });

/**
 * The two entries loaded in the given order, each as its own module against ONE host — what Pi does
 * when it picks an order this suite does not: nothing is composed, so an entry loaded first cannot
 * see the other's module state, and the `pi` object is the same one for both.
 */
async function loadInOrder(order) {
  process.env.GENTLE_WORKTREE_LIB_DIR = LIB_DIR;
  const shellApi = defaultShellApi();
  shellApi.api.createStore = () => ({
    get: (key, fallback) => (key === 'modules' ? { ...MODULES } : fallback),
    set: () => {},
    delete: () => {},
  });
  globalThis[SHELL_SLOT] = shellApi.api;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-skills-order-'));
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
      const copy = path.join(dir, `${index}-${path.basename(entryPath, '.ts')}.mjs`);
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

/** The host's own `tool_call` round trip: every observation in turn, and the first answer ends it. */
async function refuse(hooks, event, cwd) {
  for (const [name, handler] of hooks) {
    if (name !== 'tool_call') continue;
    const answer = await handler(event, { cwd });
    if (answer !== undefined) return answer;
  }
  return undefined;
}

const bash = (command) => ({ type: 'tool_call', toolName: 'bash', toolCallId: 'call-1', input: { command } });

// One call both halves refuse: the worktree guard's `worktree add` rule and the skill-read guard's
// reader rule apply to it at the same time, which is what makes the order observable.
const BOTH = 'git worktree add ../odd-b && cat skills/x/SKILL.md';
const SKILL_ONLY = 'cat skills/x/SKILL.md';

describe('the skills observations keep the monolith position whatever order the entries load in', () => {
  const cwd = os.tmpdir();

  for (const [label, order] of [
    ['skills first', [SKILLS, CORE]],
    ['core first', [CORE, SKILLS]],
  ]) {
    test(`${label}: one observation per event, and the worktree guard still decides first`, async () => {
      const hooks = await withGhPath('present', () => loadInOrder(order));
      // The mechanism itself: the core keeps ONE `tool_call` observation for the whole group, so an
      // entry that registered three of its own could not move the position. `Skills+` On adds it;
      // `Worktrees+` On adds the two guards before it (and, wherever the CodeGraph CLI is installed,
      // its own observation after them).
      const toolCalls = hooks.filter(([name]) => name === 'tool_call').length;
      assert.ok(toolCalls >= 3, `the two worktree guards and the one skills observation are all here, got ${toolCalls}`);

      // The skills half is LIVE in this order, not merely absent: a call only the skill-read rule
      // refuses is refused with its own sentence. Without this, the precedence case below would pass
      // with no skills handler at all.
      const skillAnswer = await refuse(hooks, bash(SKILL_ONLY), cwd);
      assert.equal(skillAnswer?.block, true, 'the skill-read refusal is registered whatever the order');
      assert.ok(skillAnswer.reason.includes('skills/x/SKILL.md'), `the reason names the file it read: ${skillAnswer.reason}`);
      assert.match(skillAnswer.reason, /read skill files with the `read` tool/, 'and the tool that replaces the reader');

      // Invariant 22: the worktree refusal is the one shown, because its observation registered
      // before the skills one — the same answer in both load orders.
      const answer = await refuse(hooks, bash(BOTH), cwd);
      assert.equal(answer?.block, true, 'the call is refused');
      assert.match(answer.reason, /`worktree_create`/, `the worktree refusal is the one shown: ${answer.reason}`);
      assert.doesNotMatch(answer.reason, /read skill files/, 'the skill refusal never rides second into the same call');
    });
  }

  test('both orders leave the host the same shape: the same event list and the same answers', async () => {
    const skillsFirst = await withGhPath('present', () => loadInOrder([SKILLS, CORE]));
    const coreFirst = await withGhPath('present', () => loadInOrder([CORE, SKILLS]));
    assert.deepEqual(
      skillsFirst.map(([name]) => name),
      coreFirst.map(([name]) => name),
      'the hooks land in the same order and the skills entry adds none of its own',
    );
    for (const event of [SKILL_ONLY, BOTH]) {
      assert.deepEqual(await refuse(skillsFirst, bash(event), cwd), await refuse(coreFirst, bash(event), cwd), event);
    }
  });
});
