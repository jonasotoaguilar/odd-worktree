'use strict';
// S1/S3 (modular-tools): the module switches, `Codegraph+`, `Worktrees+`, `Skills+` and
// `Comments+`. The module reads and writes one persisted document through the shell API's store,
// builds the `Tools` page's rows and says one short thing after a change. It is pure over
// the injected shell API, so nothing here loads the extension. Every switch reads Off until
// its stored value is exactly `true`, and `Codegraph+` needs the CLI before it can be turned on.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const modules = require('../../lib/shared/modules.ts');

// A shell API whose `createStore` keeps one in-memory file per plugin id, like the real one.
function fakeShellApi(initial = {}) {
  const files = new Map<string, any>(Object.entries(initial));
  const writes = [];
  const createStore = (id) => ({
    get: (key, fallback) => (files.get(id)?.[key] !== undefined ? files.get(id)[key] : fallback),
    set: (key, value) => {
      files.set(id, { ...(files.get(id) ?? {}), [key]: value });
      writes.push([id, key, value]);
    },
  });
  return { api: { createStore }, files, writes };
}

describe('reading the switches', () => {
  const ALL_OFF = { codegraph: false, worktrees: false, skills: false, comments: false };

  test('all four switches are off when nothing is stored, and for every malformed document', () => {
    assert.deepEqual(modules.readModules(fakeShellApi().api), ALL_OFF);
    const bad = [null, 42, 'on', [], { codegraph: 'yes' }, { worktrees: 1 }, { skills: 'yes' }, { comments: 'yes' }, { comments: 1 }, { comments: null }, { codegraph: null }];
    for (const document of bad) {
      const { api } = fakeShellApi({ 'odd-worktree': { modules: document } });
      assert.deepEqual(modules.readModules(api), ALL_OFF, JSON.stringify(document));
    }
  });

  test('a stored true switches exactly that module on, and one key leaves the others alone', () => {
    const both = fakeShellApi({ 'odd-worktree': { modules: { codegraph: true, skills: true } } });
    assert.deepEqual(modules.readModules(both.api), { ...ALL_OFF, codegraph: true, skills: true });
    const worktrees = fakeShellApi({ 'odd-worktree': { modules: { worktrees: true } } });
    assert.deepEqual(modules.readModules(worktrees.api), { ...ALL_OFF, worktrees: true });
    const comments = fakeShellApi({ 'odd-worktree': { modules: { comments: true } } });
    assert.deepEqual(modules.readModules(comments.api), { ...ALL_OFF, comments: true });
  });

  test('no shell API, no createStore and a throwing store all read as off and never throw', () => {
    for (const api of [null, undefined, {}, { createStore: () => { throw new Error('disk'); } }]) {
      assert.deepEqual(modules.readModules(api), ALL_OFF);
    }
  });
});

describe('writing a switch', () => {
  test('writes one key and keeps the other modules and every other key of the document', () => {
    const shellApi = fakeShellApi({ 'odd-worktree': { modules: { worktrees: true }, other: 1 } });
    assert.equal(modules.writeModule(shellApi.api, 'codegraph', true), true);
    assert.deepEqual(shellApi.files.get('odd-worktree'), { modules: { worktrees: true, codegraph: true }, other: 1 });
  });

  test('a failing store or an unknown module writes nothing and reports false', () => {
    assert.equal(modules.writeModule({ createStore: () => { throw new Error('disk'); } }, 'codegraph', true), false);
    const shellApi = fakeShellApi();
    assert.equal(modules.writeModule(shellApi.api, 'nope', true), false);
    assert.deepEqual(shellApi.writes, []);
  });
});

describe('the Tools page rows', () => {
  const rowsOf = (shellApi, notices = [], cli = true) => modules.moduleRowsProvider({
    api: shellApi.api,
    notify: (text) => notices.push(text),
    hasCodegraphCli: () => cli,
  }).rows({});

  test('every value carries a preview with its own sample, so the menu never says "No read-only sample"', () => {
    const rows = rowsOf(fakeShellApi());
    assert.equal(rows.length, 8);
    for (const row of rows) {
      assert.equal(typeof row.preview, 'function', `${row.choice.setting} ${row.choice.value}`);
      const preview = row.preview();
      assert.equal(preview.title, `Tools · ${row.choice.setting}`);
      assert.match(preview.sample, new RegExp(`^${row.choice.value}: `, 'u'), 'the sample opens with its own value');
      assert.match(preview.sample, /\/reload/u, 'and says when it applies');
    }
    const samples = new Set(rows.map((row) => row.preview().sample));
    assert.equal(samples.size, 8, 'eight values, eight different samples');
  });

  test('one provider on the `Tools` page, four Off/On toggles named exactly like the switches', () => {
    const provider = modules.moduleRowsProvider({ api: fakeShellApi().api, notify: () => {} });
    assert.equal(provider.category, 'Tools');
    assert.equal(typeof provider.id, 'string');
    const rows = provider.rows({});
    assert.deepEqual(rows.map((row) => [row.choice.setting, row.choice.value]), [
      ['Codegraph+', 'Off'], ['Codegraph+', 'On'], ['Worktrees+', 'Off'], ['Worktrees+', 'On'],
      ['Skills+', 'Off'], ['Skills+', 'On'], ['Comments+', 'Off'], ['Comments+', 'On'],
    ]);
    for (const row of rows) {
      assert.equal(row.category, 'Tools');
      assert.match(row.choice.setting, /^[A-Za-z]+\+?$/, 'a row name the shell API accepts');
      assert.equal(typeof row.action, 'function');
      // The customize menu shows one line under the setting; without it the page reads
      // "Preview unavailable".
      assert.equal(typeof row.choice.hint, 'string', `${row.choice.setting} ${row.choice.value} has a description`);
      assert.ok(row.choice.hint.length > 0 && !/[\r\n]/.test(row.choice.hint), 'one line, not empty');
    }
  });

  test('current() follows the stored value, which is Off for all four', () => {
    const shellApi = fakeShellApi({ 'odd-worktree': { modules: { worktrees: true } } });
    assert.deepEqual(rowsOf(shellApi).map((row) => row.choice.current()), [true, false, false, true, true, false, true, false]);
    const withSkills = rowsOf(fakeShellApi({ 'odd-worktree': { modules: { skills: true } } }));
    assert.deepEqual(withSkills.map((row) => row.choice.current()), [true, false, true, false, false, true, true, false]);
    const withComments = rowsOf(fakeShellApi({ 'odd-worktree': { modules: { comments: true } } }));
    assert.deepEqual(withComments.map((row) => row.choice.current()), [true, false, true, false, true, false, false, true]);
  });

  test('Comments+ is the last row and needs no CLI, so it is On with or without one', async () => {
    const settings = rowsOf(fakeShellApi()).map((row) => row.choice.setting);
    assert.equal(settings[settings.length - 1], 'Comments+', 'it joins the order after Skills+');
    assert.equal(settings[settings.length - 3], 'Skills+');
    for (const cli of [true, false]) {
      const shellApi = fakeShellApi();
      const notices = [];
      const asked = [];
      const rows = modules.moduleRowsProvider({
        api: shellApi.api,
        notify: (text) => notices.push(text),
        hasCodegraphCli: () => { asked.push(true); return cli; },
      }).rows({});
      await rows[7].action();
      assert.deepEqual(asked, [], 'a switch that needs no CLI never asks for one');
      assert.deepEqual(shellApi.files.get('odd-worktree').modules, { comments: true });
      assert.deepEqual(notices, [modules.restartNotice('Comments+', 'On')]);
    }
  });

  test('Enter persists first, then says one short thing about the restart', async () => {
    const shellApi = fakeShellApi();
    const notices = [];
    const rows = rowsOf(shellApi, notices);
    await rows[1].action();
    assert.deepEqual(shellApi.files.get('odd-worktree').modules, { codegraph: true });
    assert.equal(notices.length, 1);
    assert.match(notices[0], /^Codegraph\+ On/);
    assert.match(notices[0], /\/reload/);
    assert.match(notices[0], /new session/);
    assert.ok(notices[0].length < 100, `short: ${notices[0]}`);
    assert.equal(rows[1].choice.current(), true, 'the same page reads the new value');
  });

  test('Codegraph+ On without the CLI writes nothing and says why in one line', async () => {
    const shellApi = fakeShellApi();
    const notices = [];
    const rows = rowsOf(shellApi, notices, false);
    await rows[1].action();
    assert.deepEqual(shellApi.writes, []);
    assert.equal(rows[1].choice.current(), false, 'it stays Off');
    assert.equal(notices.length, 1);
    assert.match(notices[0], /^Codegraph\+ needs the codegraph CLI/);
    assert.ok(notices[0].length < 100, `short: ${notices[0]}`);
  });

  test('Codegraph+ Off and Worktrees+ either way never ask for the CLI', async () => {
    const shellApi = fakeShellApi();
    const notices = [];
    const asked = [];
    const rows = modules.moduleRowsProvider({
      api: shellApi.api,
      notify: (text) => notices.push(text),
      hasCodegraphCli: () => { asked.push(true); return false; },
    }).rows({});
    await rows[0].action();
    await rows[2].action();
    await rows[3].action();
    assert.deepEqual(asked, []);
    assert.deepEqual(shellApi.files.get('odd-worktree').modules, { worktrees: true });
  });

  test('choosing the value it already has changes nothing and says nothing', async () => {
    const shellApi = fakeShellApi();
    const notices = [];
    const rows = rowsOf(shellApi, notices);
    await rows[0].action();
    assert.deepEqual(shellApi.writes, []);
    assert.deepEqual(notices, []);
  });

  test('a store that cannot write says nothing and never throws', async () => {
    const api = { createStore: () => ({ get: (_k, fallback) => fallback, set: () => { throw new Error('disk'); } }) };
    const notices = [];
    const rows = modules.moduleRowsProvider({ api, notify: (text) => notices.push(text), hasCodegraphCli: () => true }).rows({});
    await assert.doesNotReject(async () => rows[1].action());
    assert.deepEqual(notices, []);
  });

  test('a throwing notify never fails the action', async () => {
    const shellApi = fakeShellApi();
    const rows = modules.moduleRowsProvider({ api: shellApi.api, notify: () => { throw new Error('ui gone'); }, hasCodegraphCli: () => true }).rows({});
    await assert.doesNotReject(async () => rows[1].action());
    assert.deepEqual(shellApi.files.get('odd-worktree').modules, { codegraph: true });
  });

  test('onChange hears the key and the value after the switch was kept, and only then', async () => {
    const heard = [];
    const make = (bridge, cli) => modules.moduleRowsProvider({
      api: bridge.api,
      notify: () => {},
      hasCodegraphCli: () => cli,
      onChange: (key, on) => { heard.push([key, on]); },
    }).rows({});
    const bridge = fakeShellApi();
    const rows = make(bridge, true);
    await rows[1].action();
    await rows[3].action();
    await rows[1].action();
    assert.deepEqual(heard, [['codegraph', true], ['worktrees', true]], 'a repeated choice changes nothing, so it is not heard');
    await make(fakeShellApi(), false)[1].action();
    const failing = { createStore: () => ({ get: (_k, fallback) => fallback, set: () => { throw new Error('disk'); } }) };
    await modules.moduleRowsProvider({ api: failing, notify: () => {}, hasCodegraphCli: () => true, onChange: (key, on) => heard.push([key, on]) }).rows({})[1].action();
    assert.equal(heard.length, 2, 'a refused switch and an unsaved one are not heard');
  });

  test('a throwing or rejecting onChange never fails the action, and the switch stays kept', async () => {
    for (const onChange of [() => { throw new Error('wiring'); }, async () => { throw new Error('wiring'); }]) {
      const bridge = fakeShellApi();
      const rows = modules.moduleRowsProvider({ api: bridge.api, notify: () => {}, hasCodegraphCli: () => true, onChange }).rows({});
      await assert.doesNotReject(async () => rows[1].action());
      assert.deepEqual(bridge.files.get('odd-worktree').modules, { codegraph: true });
    }
  });
});
