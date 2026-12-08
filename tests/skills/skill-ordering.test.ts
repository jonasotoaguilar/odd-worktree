'use strict';
// WHERE the skill observations sit is a contract, and contributing the group from
// `extensions/skills.ts` must not move it.
//
// Pi discovers entries with `readdirSync` and loads each one with its own module instances, so the
// order two entries register in is not something either can promise. The mechanism is therefore the
// core's: it keeps one observation per event, at the point it already held, and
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

const { LIB_DIR, SHELL_SLOT, defaultShellApi, stubbedSource, withGhPath } = require('../fixtures/load-extension.ts');

const ROOT = path.resolve(__dirname, '..', '..');
const CORE = path.join(ROOT, 'extensions', 'odd-worktree-tools.ts');
const SKILLS = path.join(ROOT, 'extensions', 'skills.ts');
// The worktree refusals are `extensions/worktree.ts`'s pieces now, so the entry that registers them has
// to be part of the load for the precedence case to have anything to be first WITH.
const WORKTREE = path.join(ROOT, 'extensions', 'worktree.ts');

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
    ['skills first', [SKILLS, WORKTREE, CORE]],
    ['core first', [CORE, SKILLS, WORKTREE]],
  ]) {
    test(`${label}: one observation per event, and the worktree guard still decides first`, async () => {
      const hooks = await withGhPath('present', () => loadInOrder(order));
      // The mechanism itself: the core keeps ONE `tool_call` observation per group, so an entry that
      // registered handlers of its own could not move the position. With `Codegraph+` off this load has
      // two — the worktree one and the skills one — and the worktree entry contributes no third.
      const toolCalls = hooks.filter(([name]) => name === 'tool_call').length;
      assert.ok(toolCalls >= 2, `the one worktree observation and the one skills observation are both here, got ${toolCalls}`);
      // Both worktree refusals ride the first of those, in the order the monolith registered them, so
      // the precedence below is two pieces of one observation and never a second position.
      const { piecesOf } = require('../../lib/extension-support/process-slot.ts');
      assert.deepEqual(
        piecesOf('odd-worktree/worktree/tool_call').map((piece) => [piece.id, piece.priority]),
        [['worktree-bash-guard', 10], ['worktree-write-guard', 20]],
        'the command refusal and the write refusal are pieces of the observation that comes first',
      );

      // The skills half is LIVE in this order, not merely absent: a call only the skill-read rule
      // refuses is refused with its own sentence. Without this, the precedence case below would pass
      // with no skills handler at all.
      const skillAnswer = await refuse(hooks, bash(SKILL_ONLY), cwd);
      assert.equal(skillAnswer?.block, true, 'the skill-read refusal is registered whatever the order');
      assert.ok(skillAnswer.reason.includes('skills/x/SKILL.md'), `the reason names the file it read: ${skillAnswer.reason}`);
      assert.match(skillAnswer.reason, /read skill files with the `read` tool/, 'and the tool that replaces the reader');

      // The worktree refusal is the one shown, because its observation registered before the skills
      // one — the same answer in both load orders.
      const answer = await refuse(hooks, bash(BOTH), cwd);
      assert.equal(answer?.block, true, 'the call is refused');
      assert.match(answer.reason, /`worktree_create`/, `the worktree refusal is the one shown: ${answer.reason}`);
      assert.doesNotMatch(answer.reason, /read skill files/, 'the skill refusal never rides second into the same call');
    });
  }

  test('both orders leave the host the same shape: the same event list and the same answers', async () => {
    const skillsFirst = await withGhPath('present', () => loadInOrder([SKILLS, WORKTREE, CORE]));
    const coreFirst = await withGhPath('present', () => loadInOrder([CORE, SKILLS, WORKTREE]));
    // The one hook whose place is its own load's is the worktree entry's discovery `session_start`: it
    // is nobody else's event and nobody's answer depends on where it lands, so it is held aside. Every
    // other hook — the core's and the skills entry's, the two `tool_call` observations included —
    // lands in the same order in both loads, and neither entry adds a position to a shared event.
    const discovery = ([name, handler]) => name === 'session_start' && handler.toString().includes('runStartupDiscovery');
    assert.equal(skillsFirst.filter(discovery).length, 1, 'the worktree entry owns exactly one discovery handler');
    assert.equal(coreFirst.filter(discovery).length, 1, 'in either load order');
    assert.deepEqual(
      skillsFirst.filter((hook) => !discovery(hook)).map(([name]) => name),
      coreFirst.filter((hook) => !discovery(hook)).map(([name]) => name),
      'the hooks land in the same order, and no entry adds a position of its own to a shared event',
    );
    for (const event of [SKILL_ONLY, BOTH]) {
      assert.deepEqual(await refuse(skillsFirst, bash(event), cwd), await refuse(coreFirst, bash(event), cwd), event);
    }
  });
});
