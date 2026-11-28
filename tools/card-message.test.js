'use strict';
// The `Card message` line: a shell API tool-design line with the one design `chat` (the shell API adds
// `default`), the first-run carry-over of the old Off/On document, and the reader both message cards and
// the identity prompt ask. Pure over the injected shell API and over the published object the gate reads,
// so nothing here loads the extension.
const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const cardMessage = require('../lib/card-message.js');

const SHELL_SLOT = Symbol.for('odd-worktree/shell-api/v1');
const OWN_STORE = 'odd-worktree';
const SHELL_STORE = 'bridge-tool-designs';

// A shell API whose `createStore` keeps one in-memory document per plugin id, like the real one, plus the
// two members the line needs: `registerToolDesign` (recording what it is given) and the reader.
function fakeShellApi({ documents: initial = {}, answer, register } = {}) {
  const documents = new Map(Object.entries(initial));
  const registrations = [];
  const disposed = [];
  const createStore = (id) => ({
    get: (key, fallback) => {
      const document = documents.get(id);
      return document !== undefined && Object.hasOwn(document, key) ? document[key] : fallback;
    },
    set: (key, value) => {
      documents.set(id, { ...(documents.get(id) ?? {}), [key]: value });
    },
  });
  const api = {
    schema: 'odd-worktree/shell-api',
    version: 1,
    createStore,
    registerToolDesign: register ?? ((design) => {
      registrations.push(design);
      return () => disposed.push(design.id);
    }),
    resolveToolDesignSelection: (tool) => (typeof answer === 'function' ? answer(tool) : answer),
  };
  return { api, documents, registrations, disposed };
}

const lines = (shellApi) => shellApi.documents.get(SHELL_STORE)?.selections?.$lines;
const oldDocument = (on) => ({ [OWN_STORE]: { 'card-message': { schema: 1, on } } });

describe('the Card message design', () => {
  test('one design, `chat`, on the line `message`, with a preview and a description', () => {
    const shellApi = fakeShellApi();
    const dispose = cardMessage.registerCardMessageDesign(shellApi.api);
    assert.equal(typeof dispose, 'function');
    assert.equal(shellApi.registrations.length, 1);
    const [design] = shellApi.registrations;
    assert.equal(design.line, 'message', 'the row the shell API derives is `Card message`');
    assert.equal(design.label, 'chat');
    assert.equal(design.id, cardMessage.DESIGN_ID);
    assert.deepEqual(design.tools, [cardMessage.COVERAGE_TOOL], 'one coverage-only tool nobody calls');
    assert.equal(typeof design.description, 'string');
    assert.ok(design.description.length > 0);
    const preview = design.preview();
    assert.equal(preview.title, 'Cards · Card message');
    assert.ok(preview.sample.length > 0, 'the preview carries its sample text');
    const input = ['a', 'b'];
    assert.deepEqual(design.apply(input, {}), input, 'the design paints nothing: the cards draw themselves');
    dispose();
  });

  test('registering twice is the same design, never two; the disposer removes it once', () => {
    const shellApi = fakeShellApi();
    const first = cardMessage.registerCardMessageDesign(shellApi.api);
    assert.equal(cardMessage.registerCardMessageDesign(shellApi.api), first);
    assert.equal(shellApi.registrations.length, 1);
    first();
    first();
    assert.deepEqual(shellApi.disposed, [cardMessage.DESIGN_ID]);
    const again = cardMessage.registerCardMessageDesign(fakeShellApi().api);
    assert.equal(typeof again, 'function', 'and a fresh one registers again');
    again();
  });

  test('a shell API with no tool designs, no reader, or that refuses the design registers nothing', () => {
    for (const api of [null, undefined, 42, {}, { registerToolDesign: () => () => {} }, { resolveToolDesignSelection: () => ({}) }]) {
      assert.equal(cardMessage.registerCardMessageDesign(api), null, JSON.stringify(api));
    }
    const refusing = fakeShellApi({ register: () => { throw new Error('refused'); } });
    assert.equal(cardMessage.registerCardMessageDesign(refusing.api), null);
    assert.equal(lines(refusing), undefined, 'a refusal never leaves a value naming a design nobody registered');
  });
});

describe('the first-run carry-over of the old Off/On switch', () => {
  test('nothing stored opens on `chat`: the cards were drawn by default', () => {
    const shellApi = fakeShellApi();
    cardMessage.registerCardMessageDesign(shellApi.api)();
    assert.deepEqual(lines(shellApi), { message: cardMessage.DESIGN_ID });
  });

  test('an old `on: true` becomes `chat`, an old `on: false` becomes `default` (stored native)', () => {
    const on = fakeShellApi({ documents: oldDocument(true) });
    cardMessage.seedMessageSelection(on.api);
    assert.equal(lines(on).message, cardMessage.DESIGN_ID);
    const off = fakeShellApi({ documents: oldDocument(false) });
    cardMessage.seedMessageSelection(off.api);
    assert.equal(lines(off).message, 'native');
  });

  test('a malformed old document is the old default, On', () => {
    for (const bad of [null, 42, 'off', [], {}, { on: 'no' }, { on: null }, { schema: 2 }]) {
      const shellApi = fakeShellApi({ documents: { [OWN_STORE]: { 'card-message': bad } } });
      cardMessage.seedMessageSelection(shellApi.api);
      assert.equal(lines(shellApi).message, cardMessage.DESIGN_ID, JSON.stringify(bad));
    }
  });

  test('a choice already on the line, `default` included, is never touched; the old document stays', () => {
    for (const stored of ['native', 'someone-elses.design', cardMessage.DESIGN_ID]) {
      const shellApi = fakeShellApi({
        documents: { ...oldDocument(false), [SHELL_STORE]: { selections: { other: 'x', $lines: { message: stored, tool: 'kept' } } } },
      });
      assert.equal(cardMessage.seedMessageSelection(shellApi.api), false);
      assert.deepEqual(lines(shellApi), { message: stored, tool: 'kept' });
      assert.deepEqual(shellApi.documents.get(OWN_STORE)['card-message'], { schema: 1, on: false }, 'read, never rewritten');
    }
  });

  test('every other stored selection and line survives the write', () => {
    const shellApi = fakeShellApi({ documents: { [SHELL_STORE]: { selections: { bash: 'native', $lines: { file: 'f' } } } } });
    assert.equal(cardMessage.seedMessageSelection(shellApi.api), true);
    assert.deepEqual(shellApi.documents.get(SHELL_STORE).selections, { bash: 'native', $lines: { file: 'f', message: cardMessage.DESIGN_ID } });
  });

  test('an unreadable or malformed store writes nothing and never throws', () => {
    assert.equal(cardMessage.seedMessageSelection(null), false);
    assert.equal(cardMessage.seedMessageSelection({ createStore: () => { throw new Error('disk'); } }), false);
    for (const selections of [null, 42, [], { $lines: null }, { $lines: [] }]) {
      const shellApi = fakeShellApi({ documents: { [SHELL_STORE]: { selections } } });
      assert.equal(cardMessage.seedMessageSelection(shellApi.api), false, JSON.stringify(selections));
      assert.deepEqual(shellApi.documents.get(SHELL_STORE).selections, selections, 'untouched');
    }
  });
});

describe('the gate both cards ask', () => {
  const publish = (api) => {
    globalThis[SHELL_SLOT] = api;
  };
  beforeEach(() => {
    delete globalThis[SHELL_SLOT];
  });
  afterEach(() => {
    delete globalThis[SHELL_SLOT];
  });

  test('On only for an explicit `design` answer naming this package\'s design, asked with the coverage tool', () => {
    const asked = [];
    publish(fakeShellApi({ answer: (tool) => { asked.push(tool); return { kind: 'design', design: { id: cardMessage.DESIGN_ID } }; } }).api);
    assert.equal(cardMessage.cardMessageOn(), true);
    assert.deepEqual(asked, [cardMessage.COVERAGE_TOOL]);
  });

  test('`default` (native), a missing or uncovered line and another plugin\'s design are Off', () => {
    for (const answer of [
      { kind: 'native' },
      { kind: 'missing' },
      { kind: 'not-covered' },
      { kind: 'design', design: { id: 'someone-elses.design' } },
      { kind: 'design' },
      { kind: 'design', design: null },
      null,
      'design',
      undefined,
    ]) {
      publish(fakeShellApi({ answer }).api);
      assert.equal(cardMessage.cardMessageOn(), false, JSON.stringify(answer));
    }
  });

  test('it is read on every call, never cached: a flip is the next paint', () => {
    let current = { kind: 'native' };
    publish(fakeShellApi({ answer: () => current }).api);
    assert.equal(cardMessage.cardMessageOn(), false);
    current = { kind: 'design', design: { id: cardMessage.DESIGN_ID } };
    assert.equal(cardMessage.cardMessageOn(), true);
    current = { kind: 'native' };
    assert.equal(cardMessage.cardMessageOn(), false);
  });

  test('no usable shell API published, no reader, or a reader that throws answers false', () => {
    for (const api of [undefined, null, 42, 'api', {}, { schema: 'other/api', version: 1, resolveToolDesignSelection: () => ({ kind: 'design' }) }, { schema: 'odd-worktree/shell-api', version: 2 }]) {
      publish(api);
      assert.equal(cardMessage.cardMessageOn(), false, JSON.stringify(api));
    }
    publish({ schema: 'odd-worktree/shell-api', version: 1, resolveToolDesignSelection: () => { throw new Error('boom'); } });
    assert.equal(cardMessage.cardMessageOn(), false);
  });
});
