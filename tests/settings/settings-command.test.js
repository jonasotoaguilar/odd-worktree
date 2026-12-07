'use strict';
// `/odd-settings`: the one command that draws every customize page this package registers, with or
// without a host.
//
// What a person gets is a panel, so the command exists only where an overlay can be mounted, and its
// absence is one plain line rather than a throw into the host's command dispatch. Everything here is
// observed through the host's own seams: the commands it received, the `notify` line it was given and
// the component `ctx.ui.custom` was handed.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { LIB_DIR, SHELL_SLOT, installDefaultShellApi, loadExtension, stubbedSource } = require('../fixtures/load-extension.ts');

const ROOT = path.resolve(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'extensions', 'settings.ts');

// The ONE description the command carries: a person reading `/help` learns what it draws and that it
// needs no host.
const DESCRIPTION = "Show this package's own settings panel: every page it registers — module switches, alert sources, card designs and the card style — with or without a host";

/** The scratch directories this suite makes outside the worktree, removed when it ends. */
const scratch = [];
const scratchDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  scratch.push(dir);
  return dir;
};

test.after(() => {
  for (const dir of scratch) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A scratch directory that cannot be removed is the OS temp directory's to clean.
    }
  }
});

/** Load one entry against a recording host, exactly as Pi does: a fresh copy, one factory call. */
async function loadEntry(pi) {
  process.env.GENTLE_WORKTREE_LIB_DIR = LIB_DIR;
  const copy = path.join(scratchDir('odd-settings-entry-'), 'settings.mjs');
  fs.writeFileSync(copy, stubbedSource(ENTRY));
  const factory = (await import(pathToFileURL(copy).href)).default;
  factory(pi);
}

describe('registration', () => {
  test('the command is registered once, under /odd-settings, with one fixed description', async () => {
    const registered = [];
    const previous = globalThis[SHELL_SLOT];
    try {
      installDefaultShellApi();
      await loadEntry({
        registerCommand: (name, options) => {
          registered.push({ name, options });
        },
      });
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
    const mine = registered.filter((entry) => entry.name === 'odd-settings');
    assert.equal(mine.length, 1, 'exactly one registration under the name');
    assert.equal(mine[0].options.description, DESCRIPTION, 'one fixed description');
    assert.equal(typeof mine[0].options.handler, 'function', 'and a handler to run it');
    assert.equal(stubbedSource(ENTRY).match(/registerCommand\("odd-settings"/g)?.length, 1,
      'the entry registers the name once');
  });

  test('a host with no shell-API slot registers nothing at all', async () => {
    const previous = globalThis[SHELL_SLOT];
    delete globalThis[SHELL_SLOT];
    const registered = [];
    try {
      await loadEntry({
        registerCommand: (name) => {
          registered.push(name);
        },
      });
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
    assert.deepEqual(registered, [], 'no slot, no command');
  });
});

describe('the command', () => {
  // The first `libRequire` of a load purges the lib require cache, so an entry must make it at
  // registration: a command that read lib/ itself would purge in the middle of a session and drop the
  // modules the other surfaces already bound.
  const panelModuleInCache = () =>
    Object.keys(require.cache).some((file) => file.endsWith(path.join('lib', 'settings', 'settings-panel.ts')));

  test('the panel module is read when the entry loads, and the command reads no lib module of its own', async () => {
    const registered = [];
    const previous = globalThis[SHELL_SLOT];
    try {
      installDefaultShellApi();
      await loadEntry({
        registerCommand: (name, options) => {
          registered.push({ name, options });
        },
      });
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
    assert.equal(panelModuleInCache(), true, 'registration reads the panel module');
    for (const file of Object.keys(require.cache)) {
      if (file.endsWith(path.join('lib', 'settings', 'settings-panel.ts'))) delete require.cache[file];
    }
    assert.equal(panelModuleInCache(), false, 'the module is dropped from the cache for this probe');
    await registered.find((entry) => entry.name === 'odd-settings').options.handler('', { ui: { custom: () => Promise.resolve(null) } });
    assert.equal(panelModuleInCache(), false, 'running the command loads nothing from lib/');
  });

  test('a host with no overlay gets one info line and no throw', async () => {
    const { commands } = await loadExtension({});
    const handler = commands.get('odd-settings').handler;
    const lines = [];
    await handler('', {
      ui: {
        notify: (text, level) => {
          lines.push([text, level]);
        },
      },
    });
    assert.equal(lines.length, 1, 'one line, not a stack trace');
    assert.equal(lines[0][1], 'info');
    assert.match(lines[0][0], /odd-settings/);
    // No `ui` at all, and a `ui` with no `notify`: the command answers nothing and throws nothing.
    await handler('', {});
    await handler('', { ui: {} });
  });

  test('the panel is mounted as an overlay from rows built when the command runs', async () => {
    // The package's own switch is the page that needs no host: with no host slot it is editable.
    const slot = Symbol.for('gentle-pi.card-style');
    const previous = globalThis[slot];
    delete globalThis[slot];
    const home = scratchDir('odd-settings-home-');
    const previousHome = process.env.GENTLE_PI_CONFIG_HOME;
    process.env.GENTLE_PI_CONFIG_HOME = home;
    try {
      const { commands } = await loadExtension({});
      const handler = commands.get('odd-settings').handler;
      const mounted = [];
      await handler('', {
        ui: {
          custom: (factory, options) => {
            mounted.push({ factory, options });
            return Promise.resolve(null);
          },
        },
      });
      assert.equal(mounted.length, 1, 'one overlay is mounted');
      assert.equal(mounted[0].options.overlay, true, 'the panel takes the overlay slot');
      const view = mounted[0].factory({ requestRender: () => {} }, { name: 'theme' }, {}, () => {});
      assert.equal(typeof view.render, 'function');
      assert.equal(typeof view.handleInput, 'function');
      assert.equal(typeof view.invalidate, 'function');
      const drawn = view.render(80).join('\n');
      assert.match(drawn, /Card style/, 'the card style page is drawn without a host');
      assert.match(drawn, /float/);
      assert.match(drawn, /neon/);
      assert.equal(fs.existsSync(path.join(home, 'card-style.json')), false, 'opening the panel writes nothing');
    } finally {
      if (previous === undefined) delete globalThis[slot];
      else globalThis[slot] = previous;
      if (previousHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
      else process.env.GENTLE_PI_CONFIG_HOME = previousHome;
    }
  });
});
