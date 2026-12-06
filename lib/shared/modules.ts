'use strict';
// The module switches (modular-tools): which of this package's optional halves a user
// wants. `Codegraph+` is everything CodeGraph (the prompt text and the session wiring); `Worktrees+` is everything worktree (the prompt text, the two tools,
// `/warp` and the worktree guards, the active-session guard included); `Skills+` is the
// two skill-read rules (the bash reader refusal and the whole-read rewrite of a skill's
// or an ODD's Markdown); `Comments+` is the `## Code comments` prompt text of the primary
// session and of a `gentle-ai-worker` child. Everything else — issues, cards, `/odd`,
// `/files` — is transversal and has no switch here.
//
// One persisted document, through the shell API's own store: `odd-worktree` →
// `modules` → `{ codegraph?: boolean, worktrees?: boolean, skills?: boolean, comments?: boolean }`.
// Every module is OFF unless its stored value is exactly `true`: a missing, malformed or
// unreadable document leaves all four out until someone turns one on, and `Codegraph+` can
// only be turned On while the `codegraph` CLI is on PATH. The extension reads it ONCE, when
// it registers: a change made on the `Tools` page lands on the next load, which is why a
// change says so.
//
// The rows are a plain shell API provider (`registerRows`): two consecutive rows sharing
// one `choice.setting` make one `Off  On` line. Pure over the injected shell API and
// notifier; nothing here touches the host.

const { whichCommand } = require('./which-command.ts');

const OWN_STORE = 'odd-worktree';
const MODULES_KEY = 'modules';
const CATEGORY = 'Tools';
const PROVIDER_ID = 'odd-worktree.tools';

// The switches, in the order the page lists them. `setting` is the row name the shell API
// validates (one to three plain words, no structural mark: `+` is allowed). Each one is OFF
// until someone turns it on, and `needsCli` names the binary that switch requires.
//
// `sample` is the read-only picture `/gentle:customize` draws under the line, one per value: what the
// session wires with the module On and what it leaves out with it Off. Every row carries one, so a
// highlighted value never reads "No read-only sample for this choice".
interface ModuleSwitch {
  key: string;
  setting: string;
  needsCli?: string;
  hint: string;
  sample: { on: string; off: string };
}

const MODULES: readonly ModuleSwitch[] = Object.freeze([
  Object.freeze({
    key: 'codegraph',
    setting: 'Codegraph+',
    needsCli: 'codegraph',
    hint: 'CodeGraph prompts and the indexed code search; needs the codegraph CLI',
    sample: Object.freeze({
      on: 'On: the CodeGraph prompt text, the two search reminders, the CodeGraph tool card and the index sync run\nneeds the codegraph CLI on PATH · applies after /reload in a new session',
      off: 'Off: no CodeGraph prompt text, reminders, tool card or index wiring\napplies after /reload in a new session',
    }),
  }),
  Object.freeze({
    key: 'worktrees',
    setting: 'Worktrees+',
    hint: 'Worktree tools, /warp and the guards that keep edits in a worktree',
    sample: Object.freeze({
      on: 'On: worktree_create, worktree_list, /warp and the guards that keep every write in a worktree\napplies after /reload in a new session',
      off: 'Off: no worktree tools, /warp or write guards; the ODD worktree prompt text is left out\napplies after /reload in a new session',
    }),
  }),
  Object.freeze({
    key: 'skills',
    setting: 'Skills+',
    hint: 'Reads the skills a task names in full and guards the skill files',
    sample: Object.freeze({
      on: 'On: a skill or ODD Markdown is read whole, and a bash cat/sed of a skill file is refused in favour of read\napplies after /reload in a new session',
      off: 'Off: skill and ODD files are read as the model asks, and bash readers are left alone\napplies after /reload in a new session',
    }),
  }),
  Object.freeze({
    key: 'comments',
    setting: 'Comments+',
    hint: 'Adds the two comment rules to the primary session and to gentle-ai-worker',
    sample: Object.freeze({
      on: 'On: the two `## Code comments` rules ride the system prompt of the primary session and of a gentle-ai-worker child\napplies after /reload in a new session',
      off: 'Off: no `## Code comments` rules, and a comment is written as each session sees fit\napplies after /reload in a new session',
    }),
  }),
]);
const VALUES = Object.freeze([
  Object.freeze({ value: 'Off', on: false }),
  Object.freeze({ value: 'On', on: true }),
]);

function storeOf(api) {
  if (api === null || typeof api !== 'object' || typeof api.createStore !== 'function') return null;
  return api.createStore(OWN_STORE);
}

function storedDocument(store) {
  const stored = store.get(MODULES_KEY, undefined);
  return stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}

/** `{ codegraph, worktrees, skills, comments }`: ON only when the stored value is exactly `true`. Never throws. */
function readModules(api) {
  const state = {};
  let stored = {};
  try {
    const store = storeOf(api);
    if (store !== null) stored = storedDocument(store);
  } catch {
    stored = {};
  }
  for (const { key } of MODULES) state[key] = stored[key] === true;
  return state;
}

/** Persist one switch, keeping the other module and every other key. True when it wrote. Never throws. */
function writeModule(api, key, on) {
  try {
    if (!MODULES.some((module) => module.key === key)) return false;
    const store = storeOf(api);
    if (store === null) return false;
    store.set(MODULES_KEY, { ...storedDocument(store), [key]: on === true });
    return true;
  } catch {
    return false;
  }
}

/** The one short line a change says: it lands on the next load, in a NEW session. */
function restartNotice(setting, value) {
  return `${setting} ${value} · run /reload and start a new session to apply`;
}

/** Why a module could not be turned On: its CLI is not on PATH. One short line, like the restart one. */
function cliNotice(setting, cli) {
  return `${setting} needs the ${cli} CLI on PATH · install it first`;
}

/** A PATH walk that never runs the binary (`lib/which-command.js`), asked fresh each time it matters. */
function defaultHasCli(cli) {
  return whichCommand(cli, { env: process.env }) !== null;
}

/**
 * The shell API provider for the `Tools` page. `notify(text)` carries the restart notice to
 * the session's UI and `onChange(key, on)` is told after a switch was kept;
 * the session's UI; a change to the value a module already has writes nothing and says
 * nothing, and a store that cannot write says nothing either, so the notice is never
 * promised for a change that was not kept.
 */
function moduleRowsProvider({ api, notify, hasCodegraphCli, onChange }) {
  const hasCli = (cli) => {
    try {
      return typeof hasCodegraphCli === 'function' ? hasCodegraphCli(cli) === true : defaultHasCli(cli);
    } catch {
      return false;
    }
  };
  const say = (text) => {
    try {
      if (typeof notify === 'function') notify(text);
    } catch {
      // A dead UI never fails the row.
    }
  };
  // What a switch wires beyond its own value (the CodeGraph entries). Runs only after the value was kept, and a failing
  // wiring never fails the row: the session-start check corrects it on the next load.
  const changed = async (key, on) => {
    try {
      if (typeof onChange === 'function') await onChange(key, on);
    } catch {
      // The switch is already saved.
    }
  };
  return {
    id: PROVIDER_ID,
    category: CATEGORY,
    // The `Tools` page sits right after the host's `Sections` page and before `Keymaps`. The shell API
    // derives its page list from the order of the rows once, while it builds the menu, so this has to
    // be the provider's request: a page appended without it lands last, after `Profiles`. A shell API
    // that predates `categoryPlacement` ignores the field and the page opens at the end again.
    categoryPlacement: { after: 'Sections' },
    rows() {
      const rows = [];
      for (const { key, setting, needsCli, hint, sample } of MODULES) {
        for (const { value, on } of VALUES) {
          rows.push({
            category: CATEGORY,
            label: () => setting,
            choice: {
              setting,
              value,
              current: () => readModules(api)[key] === on,
              hint,
            },
            preview: () => ({ title: `Tools · ${setting}`, sample: on ? sample.on : sample.off }),
            action: async () => {
              if (readModules(api)[key] === on) return;
              if (on && needsCli !== undefined && !hasCli(needsCli)) {
                say(cliNotice(setting, needsCli));
                return;
              }
              if (!writeModule(api, key, on)) return;
              say(restartNotice(setting, value));
              await changed(key, on);
            },
          });
        }
      }
      return rows;
    },
  };
}

module.exports = {
  MODULES,
  CATEGORY,
  PROVIDER_ID,
  readModules,
  writeModule,
  restartNotice,
  cliNotice,
  moduleRowsProvider,
};
