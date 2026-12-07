'use strict';
// S14/A verification suite, adopted from the independent verifier's probe: the image login's LIFECYCLE
// behaviour, observed only through the host calls a Pi 1.8 host would make. It is deliberately small and
// asserts the sequence, not the source:
//
// - the factory writes the tool and NO provider (a queued factory write would land blind);
// - exactly ONE session_start handler is this package's image login, proven by behaviour: run every
//   session_start handler, and only the one that WRITES `codex-images` when the registry reports no login
//   counts;
// - the check happens BEFORE the write, synchronously: read, then write, in that order and nothing between;
// - a repeated session only reads (`getProvider`), never writes again, and a foreign/composed entry is
//   left exactly as it is (same object identity);
// - no registry, a registry without `getProvider`, and a throwing lookup all leave nothing behind;
// - a refused write throws nothing out of the handler and leaves no entry;
// - a host that refuses `image_generate` attaches no extra handler at all.
const assert = require('node:assert/strict');
const { test } = require('node:test');

const { loadExtension } = require('../fixtures/load-extension.ts');

test('S14/A: adds exactly one session hook; checks then writes synchronously', async () => {
  const calls = [];
  let entry;
  let refuseWrite = false;
  const host = await loadExtension({
    registerTool(tool) { if (tool.name === 'image_generate') calls.push(['tool', tool.name]); },
    registerProvider(provider) {
      if (provider.id !== 'codex-images') return; // the video logins are another handler's writes
      calls.push(['write', provider.id]);
      if (refuseWrite) throw new Error('host refused provider');
      entry = provider;
    },
    unregisterProvider(id) { calls.push(['remove', id]); },
  });
  const control = await loadExtension({});
  assert.deepEqual(calls, [['tool', 'image_generate']]);
  const events = ({ hooks }) => hooks.map(([name]) => name);
  assert.deepEqual(events(host).filter((name) => name !== 'session_start'),
    events(control).filter((name) => name !== 'session_start'));
  const starts = ({ hooks }) => hooks.filter(([name]) => name === 'session_start').map(([, fn]) => fn);
  // the image login handler, and the video login handler the video tool attaches beside it
  assert.equal(starts(host).length, starts(control).length + 2);
  const getProvider = (id) => { if (id !== 'codex-images') return undefined; calls.push(['read', id]); return entry; };
  const ctx = { modelRegistry: { getProvider } };
  const event = { type: 'session_start', reason: 'startup' };
  const imageStarts = [];
  for (const fn of starts(host)) {
    const before = calls.length;
    fn(event, { cwd: process.cwd(), ...ctx });
    if (calls.length > before) imageStarts.push(fn);
  }
  assert.equal(imageStarts.length, 1);
  const fire = (reason, context) => imageStarts[0]({ type: 'session_start', reason }, context);
  assert.deepEqual(calls.splice(0), [['tool', 'image_generate'], ['read', 'codex-images'], ['write', 'codex-images']]);
  assert.deepEqual(entry.getModels(), []);
  assert.equal(typeof entry.auth.oauth.login, 'function');
  fire('new', ctx);
  assert.deepEqual(calls.splice(0), [['read', 'codex-images']]);
  for (const foreign of [Object.freeze({ id: 'codex-images' }), Object.freeze({ id: 'codex-images', composed: true })]) {
    entry = foreign;
    fire('resume', ctx);
    assert.equal(entry, foreign);
    assert.deepEqual(calls.splice(0), [['read', 'codex-images']]);
  }
  for (const context of [{}, { modelRegistry: {} }, { modelRegistry: {
    getProvider() { throw new Error('registry failed'); },
  } }]) {
    assert.doesNotThrow(() => fire('fork', context));
    assert.deepEqual(calls, []);
  }
  entry = undefined;
  refuseWrite = true;
  assert.doesNotThrow(() => fire('reload', ctx));
  assert.deepEqual(calls, [['read', 'codex-images'], ['write', 'codex-images']]);
  assert.equal(entry, undefined);
});

test('S14/A: refusing only image_generate attaches no extra handler', async () => {
  const calls = [];
  const refused = await loadExtension({
    registerTool(tool) { if (tool.name === 'image_generate') throw new Error('host refused image tool'); },
    registerProvider(provider) { calls.push(['write', provider.id]); },
    unregisterProvider(id) { calls.push(['remove', id]); },
  });
  const control = await loadExtension({});
  const events = ({ hooks }) => hooks.map(([name]) => name);
  // only the video login handler is added: the video tool landed and the image tool did not
  assert.deepEqual([...events(refused)].sort(), [...events(control), 'session_start'].sort());
  assert.deepEqual(calls, []);
});
