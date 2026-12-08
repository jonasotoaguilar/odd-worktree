'use strict';
// modular-tools (`Skills+`): the switch gates the SKILLS group at registration, and that gate has two
// sides — the core's one observation per event, and the pieces `extensions/skills.ts` registers. Both
// read the SAME store at the SAME moment, so a test of the switch has to see both halves of that
// answer, which is what this file isolates: the core is loaded while `Skills+` is On and the skills
// entry while it is Off, so the observation exists and the group behind it registers nothing.
//
// It runs in its own process (node:test gives every suite one) and loads the Off case FIRST, because
// the pieces live on a process-wide channel: a process that never registered them is the only place
// where "the entry registered nothing" is observable from the host's side.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { LIB_DIR, SHELL_SLOT, defaultShellApi, stubbedSource, withGhPath } = require('../fixtures/load-extension.ts');

const ROOT = path.resolve(__dirname, '..', '..');
const CORE = path.join(ROOT, 'extensions', 'odd-worktree-tools.ts');
const SKILLS = path.join(ROOT, 'extensions', 'skills.ts');
// The two worktree refusals are `extensions/worktree.ts`'s pieces now, so the entry that registers them
// loads with the other two: `Worktrees+` On is what puts them behind the core's one observation.
const WORKTREE = path.join(ROOT, 'extensions', 'worktree.ts');

const SKILL_ONLY = 'cat skills/x/SKILL.md';
const WORKTREE_ONLY = 'git worktree add ../odd-b';

/**
 * The core, the skills entry and the worktree entry loaded in that order, each against the store value
 * handed to it: what a load sees is read in the factory, so `modulesPerEntry[i]` is the switch the entry
 * at position `i` registers under.
 */
async function loadWithSwitches(modulesPerEntry) {
  process.env.GENTLE_WORKTREE_LIB_DIR = LIB_DIR;
  let current = { worktrees: true, skills: true };
  const shellApi = defaultShellApi();
  shellApi.api.createStore = () => ({
    get: (key, fallback) => (key === 'modules' ? { ...current } : fallback),
    set: () => {},
    delete: () => {},
  });
  globalThis[SHELL_SLOT] = shellApi.api;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-skills-gate-'));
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
    for (const [index, entryPath] of [CORE, SKILLS, WORKTREE].entries()) {
      current = { worktrees: true, skills: true, ...modulesPerEntry[index] };
      const copy = path.join(dir, `${index}-${path.basename(entryPath, '.ts')}.mjs`);
      fs.writeFileSync(copy, stubbedSource(entryPath));
      const factory = (await import(pathToFileURL(copy).href)).default;
      factory(host);
    }
    return hooks;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    if (globalThis[SHELL_SLOT] === shellApi.api) delete globalThis[SHELL_SLOT];
  }
}

/** The host's own `tool_call` round trip: every observation in turn, and the first answer ends it. */
async function refuse(hooks, command) {
  for (const [name, handler] of hooks) {
    if (name !== 'tool_call') continue;
    const answer = await handler({ type: 'tool_call', toolName: 'bash', toolCallId: 'call-1', input: { command } }, { cwd: os.tmpdir() });
    if (answer !== undefined) return answer;
  }
  return undefined;
}

test('Skills+ gates the pieces themselves, not only the observation that runs them', async () => {
  // The core read `Skills+` On, so the group's ONE `tool_call` observation is registered...
  const off = await withGhPath('present', () => loadWithSwitches([{ skills: true }, { skills: false }, { worktrees: true }]));
  // Two observations, not three: the worktree refusals are pieces of ONE (`extensions/worktree.ts`), so
  // `Worktrees+` On adds that one and the skills group adds its own.
  assert.ok(off.filter(([name]) => name === 'tool_call').length >= 2, `the worktree observation and the core observation are registered, got ${off.filter(([name]) => name === 'tool_call').length}`);
  // ...and both worktree refusals ride the first of them, in the order the monolith registered them.
  const { piecesOf } = require('../../lib/extension-support/process-slot.ts');
  assert.deepEqual(
    piecesOf('odd-worktree/worktree/tool_call').map((piece) => [piece.id, piece.priority]),
    [['worktree-bash-guard', 10], ['worktree-write-guard', 20]],
    'the two refusals of the worktree half are pieces of the observation that comes first',
  );
  // ...and the entry read it Off, so nothing of the group answered: a reader of a skill file passes,
  // which is what `Skills+` Off has always meant — no read rule, no refusal, no prompt text.
  assert.equal(await refuse(off, SKILL_ONLY), undefined, 'the skill-read refusal registers with the piece, not with the observation');
  // The same load keeps every worktree surface: the switch is the group's own and moves nothing else.
  assert.match((await refuse(off, WORKTREE_ONLY))?.reason ?? '', /`worktree_create`/, 'the worktree guard still decides first');

  // With both halves On the same call IS refused, so the case above proves the gate and not a broken
  // registration.
  const on = await withGhPath('present', () => loadWithSwitches([{ skills: true }, { skills: true }, { worktrees: true }]));
  const answer = await refuse(on, SKILL_ONLY);
  assert.equal(answer?.block, true, 'the skill-read guard is live with Skills+ On');
  assert.ok(answer.reason.includes('skills/x/SKILL.md'), `and names the file it read: ${answer.reason}`);
});
