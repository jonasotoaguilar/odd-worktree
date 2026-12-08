'use strict';
// The USAGE group's three moments — the widget binding and the two usage sources of `session_start`, the
// row re-sync of `turn_end` and the teardown of `session_shutdown` — and WHERE each one sits among the
// other owners' lines of the same host handler.
//
// WHY THIS SUITE EXISTS. The group is contributed by `extensions/usage.ts`, and Pi discovers entries with
// `readdirSync` and loads each one with its own module instances, so nothing promises that it loaded
// before the core. An entry that registered its own `session_start`/`turn_end`/`session_shutdown` could
// paint the peak row BEFORE the rail was re-registered at a session boundary, re-sync it after the warp
// boundary had already decided, or tear the rows and the timer down after the skills machine of the
// session was cleared. The mechanism is the core's: it keeps the ONE handler of each event and asks a
// process-wide channel for that moment's pieces at the exact point this handler already ran them
// (`lib/extension-support/process-slot.ts`), so the entry only registers pieces. This suite is the
// witness: the same three entries loaded in BOTH orders, against one host each, paint, re-sync and tear
// down in the same place relative to the other owners — the ODD group's rail beside them.
//
// Nothing here reads internals: it loads the entries the way the host does (each in its own scratch
// module, its stubs and relative-import rewriting included) and observes the calls the host received —
// the rail's `registerSection` with the unregister that ends it, and the widget zone the person sees.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { LIB_DIR, SHELL_SLOT, defaultShellApi, stubbedSource, withGhPath } = require('../fixtures/load-extension.ts');
const { PEAK_WIDGET_KEY } = require('../../lib/shared/peak-labels.ts');

const ROOT = path.resolve(__dirname, '..', '..');
const CORE = path.join(ROOT, 'extensions', 'odd-worktree-tools.ts');
const ODD = path.join(ROOT, 'extensions', 'odd.ts');
const USAGE = path.join(ROOT, 'extensions', 'usage.ts');

// The one slot another entry shares with the core, read through its `Symbol.for` key exactly like the
// two entries read it: the process-wide object is the contract, never a module instance.
const SKILLS_SLOT = Symbol.for('odd-worktree/skill-trigger-session/v1');
const skillsSlot = () => (globalThis[SKILLS_SLOT] ??= { session: null });

// The rail is named by the module that owns it, never by this suite; the widget key likewise.
const ODD_RAIL_ID = 'odd-worktree.odd-rail';

// The `Worktrees+` module is On so the ODD rail is this session's, and every other switch is Off: this
// suite is about the usage lines, and a switch left On would add observations of another owner's.
const ALL = Object.freeze({ codegraph: false, worktrees: true, skills: false, comments: false });

const savedEnv = {
  libDir: process.env.GENTLE_WORKTREE_LIB_DIR,
  shellApi: globalThis[SHELL_SLOT],
  skills: globalThis[SKILLS_SLOT],
};
after(() => {
  if (savedEnv.libDir === undefined) delete process.env.GENTLE_WORKTREE_LIB_DIR;
  else process.env.GENTLE_WORKTREE_LIB_DIR = savedEnv.libDir;
  if (savedEnv.shellApi === undefined) delete globalThis[SHELL_SLOT];
  else globalThis[SHELL_SLOT] = savedEnv.shellApi;
  if (savedEnv.skills === undefined) delete globalThis[SKILLS_SLOT];
  else globalThis[SKILLS_SLOT] = savedEnv.skills;
});

/**
 * The published shell API a load installs, with every rail call recorded in `calls`: the section the
 * host was handed, and the unregister that ends it, in the order the extension made them.
 */
function publishedShellApi(calls) {
  const shellApi = defaultShellApi();
  shellApi.api.createStore = () => ({
    get: (key, fallback) => {
      if (key === 'modules') return { ...ALL };
      if (key === 'alerts') return { peaks: { deepseek: true } };
      return fallback;
    },
    set: () => {},
    delete: () => {},
  });
  shellApi.api.registerSection = (section) => {
    calls.push(['section', section.id]);
    return () => {
      calls.push(['unregister', section.id]);
    };
  };
  return shellApi.api;
}

/** One host double: what the host records, and the widget zone a person would see. */
function hostDouble(calls) {
  const hooks = [];
  const ui = {
    notify() {},
    setWidget(key, content) {
      // The skills machine is read AT the paint: the usage teardown must not outlive it.
      calls.push(['paint', key, skillsSlot().session === null ? 'skills-cleared' : 'skills-live', content]);
    },
  };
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
    events: { emit: () => true, on: () => {}, off: () => {} },
  };
  return { host, hooks, ui };
}

/** What one dispatch saw, as `kind · id` rows in the order the host received them. */
const witness = (calls) => calls.map((call) => `${call[0]} · ${call[1]}`);

/**
 * The three entries loaded in the given order, each as its own module against ONE host and ONE shell
 * API — what Pi does when it picks an order this suite does not. Nothing is composed, so an entry
 * loaded first cannot see the other's module state.
 */
async function loadInOrder(order) {
  process.env.GENTLE_WORKTREE_LIB_DIR = LIB_DIR;
  const calls = [];
  globalThis[SHELL_SLOT] = publishedShellApi(calls);
  const { host, hooks, ui } = hostDouble(calls);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-usage-order-'));
  try {
    for (const [index, entryPath] of order.entries()) {
      const copy = path.join(dir, `${index}.mjs`);
      fs.writeFileSync(copy, stubbedSource(entryPath));
      const factory = (await import(pathToFileURL(copy).href)).default;
      assert.equal(typeof factory, 'function', `${path.relative(ROOT, entryPath)} default-exports a factory`);
      factory(host);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { calls, hooks, ui };
}

/** One whole session on one load: the boundary, a turn, the teardown — each hook observed apart. */
async function scenario(order) {
  const { calls, hooks, ui } = await loadInOrder(order);
  const ctx = { ui, cwd: os.tmpdir() };
  const run = async (name) => {
    const perHook = [];
    for (const [index, handler] of hooks.filter(([event]) => event === name).map(([, handler]) => handler).entries()) {
      const start = calls.length;
      let threw = null;
      try {
        await handler({}, ctx);
      } catch (error) {
        threw = String(error && error.message ? error.message : error);
      }
      perHook.push({ index, calls: calls.splice(start), threw });
    }
    return perHook;
  };
  // A session boundary on a REPUBLISHED shell API: the boundary re-registers the rail on it, and that
  // is the line the usage block sits after.
  globalThis[SHELL_SLOT] = publishedShellApi(calls);
  const sessionStart = await run('session_start');
  const turnEnd = await run('turn_end');
  // The machine the teardown must still find: the skills entry's value, on the shared slot.
  skillsSlot().session = { live: true };
  const sessionShutdown = await run('session_shutdown');
  return {
    hooks: hooks.map(([name]) => name),
    sessionStart,
    turnEnd,
    sessionShutdown,
    skillsAfter: skillsSlot().session,
  };
}

/** The observations of one phase that painted the peak row, and what each one did around it. */
const painters = (phase) => phase
  .filter((hook) => hook.calls.some((call) => call[0] === 'paint'))
  .map((hook) => ({ index: hook.index, seen: witness(hook.calls), calls: hook.calls, threw: hook.threw }));

// The ODD entry is loaded FIRST in both orders: it registers two observations of its own (the
// `tool_result` that records a touch and the `message_end` that follows a subagent's report), so the
// hook sequence compared below would otherwise differ by ITS load order without saying anything about
// the usage lines. What the two orders vary is the one thing this suite measures — the core against the
// usage entry — and the rail the usage row must come after is bound by the core's own `session_start`,
// through the piece the ODD entry registered before either of them loaded.
const ORDERS = [
  ['the usage entry before the core', [ODD, USAGE, CORE]],
  ['the core before the usage entry', [ODD, CORE, USAGE]],
];

describe('the usage lines keep the monolith position whatever order the entries load in', () => {
  const summaries = new Map();

  for (const [label, order] of ORDERS) {
    test(`${label}: session_start paints after the rail, turn_end re-syncs, session_shutdown clears last`, async () => {
      await withGhPath('absent', async () => {
        const summary = await scenario(order);
        summaries.set(label, summary);
        // Exactly one observation of each event is the usage group's: the position is the core's, never
        // a handler of the entry's own.
        const starts = painters(summary.sessionStart);
        assert.equal(starts.length, 1, 'one session_start observation paints the peak row');
        assert.equal(starts[0].threw, null, 'and it does so without a failure');
        assert.deepEqual(starts[0].seen,
          [`unregister · ${ODD_RAIL_ID}`, `section · ${ODD_RAIL_ID}`, `paint · ${PEAK_WIDGET_KEY}`],
          'the rail is bound on the published object first, and the peak row is written after it');

        const turns = painters(summary.turnEnd);
        assert.equal(turns.length, 1, 'one turn_end observation re-syncs the row');
        assert.deepEqual(turns[0].seen, [`paint · ${PEAK_WIDGET_KEY}`],
          'the re-sync is its own observation, so the warp boundary after it paints nothing');

        const ends = painters(summary.sessionShutdown);
        assert.equal(ends.length, 1, 'one session_shutdown observation clears the row');
        assert.deepEqual(ends[0].seen, [`unregister · ${ODD_RAIL_ID}`, `paint · ${PEAK_WIDGET_KEY}`],
          'the rail is torn down first, and the row is cleared after it');
        assert.equal(ends[0].calls.at(-1)[2], 'skills-live',
          'the row is torn down while the session\'s skills machine is still there, exactly where the monolith tore it down');
        assert.equal(ends[0].calls.at(-1)[3], undefined, 'and what it leaves behind is no row at all');
        assert.equal(summary.skillsAfter, null, 'the core clears the machine afterwards');
      });
    });
  }

  test('both orders leave the host the same shape and the same positions', async () => {
    for (const [label, order] of ORDERS) {
      if (!summaries.has(label)) summaries.set(label, await withGhPath('absent', () => scenario(order)));
    }
    const [first, second] = ORDERS.map(([label]) => summaries.get(label));
    assert.deepEqual(first.hooks, second.hooks,
      'the hooks land in the same order, and the usage entry adds none of its own');
    for (const phase of ['sessionStart', 'turnEnd', 'sessionShutdown']) {
      assert.deepEqual(
        first[phase].map((hook) => [hook.index, witness(hook.calls), hook.threw]),
        second[phase].map((hook) => [hook.index, witness(hook.calls), hook.threw]),
        `${phase}: every observation is in the same place with the same effect, in both orders`,
      );
    }
  });
});
