'use strict';
// video-generation: the probe that tells `preflight` whether an option can be used right now.

const assert = require('node:assert/strict');
const { describe, test } = require('node:test');

const { createReadiness } = require('../lib/video-generation/readiness.js');
const piperInstall = require('../lib/video-generation/piper/install.js');
const { optionsOf, sectionIds } = require('../lib/video-generation/sections.js');

const ok = { status: 0, stdout: '', stderr: '', error: null };
const registryWith = (configuredServices) => ({
  getProviderAuthStatus: (id) => (configuredServices.includes(id)
    ? { configured: true, source: 'stored API key' }
    : { configured: false, source: undefined }),
});

describe('readiness of one configured option', () => {
  test('synth is always ready and an unknown option is unconfigured', async () => {
    const { probe } = createReadiness({ registry: registryWith([]), installRoot: '/x', run: async () => ok });
    assert.equal(await probe('synth'), 'ready');
    assert.equal(await probe('nope'), 'unconfigured');
  });

  test('an API option is ready only when the host holds its stored key', async () => {
    const withKey = createReadiness({ registry: registryWith(['video-pexels']), installRoot: '/x', run: async () => ok });
    const without = createReadiness({ registry: registryWith([]), installRoot: '/x', run: async () => ok });
    assert.equal(await withKey.probe('pexels'), 'ready');
    assert.equal(await without.probe('pexels'), 'no key');
    assert.equal(await without.probe('freesound'), 'no key');
  });

  test('the local voice needs the binary AND at least one voice', async () => {
    const make = (isReady, voices) => createReadiness({
      registry: registryWith([]),
      installRoot: '/models',
      run: async () => ok,
      piper: { isReady: () => isReady, listInstalled: () => ({ binaries: [], voices }) },
    });
    assert.equal(await make(false, [{ id: 'v' }]).probe('piper'), 'not installed');
    assert.equal(await make(true, []).probe('piper'), 'not installed');
    assert.equal(await make(true, [{ id: 'v' }]).probe('piper'), 'ready');
  });

  test('a piper probe that throws is not installed, never a crash', async () => {
    const { probe } = createReadiness({
      registry: registryWith([]),
      installRoot: '/models',
      run: async () => ok,
      piper: { isReady: () => { throw new Error('boom'); }, listInstalled: () => ({ voices: [] }) },
    });
    assert.equal(await probe('piper'), 'not installed');
  });

  test('ffmpeg is ready only when `ffmpeg -version` exits 0 through the injected runner', async () => {
    const calls = [];
    const good = createReadiness({ registry: registryWith([]), installRoot: '/x', run: async (...args) => { calls.push(args); return ok; } });
    assert.equal(await good.probe('ffmpeg'), 'ready');
    assert.deepEqual(calls[0].slice(0, 2), ['ffmpeg', ['-version']]);
    assert.equal(calls[0][2].timeoutMs, 30_000);
    const missing = createReadiness({ registry: registryWith([]), installRoot: '/x', run: async () => ({ status: null, stdout: '', stderr: '', error: new Error('ENOENT') }) });
    assert.equal(await missing.probe('ffmpeg'), 'not installed');
    const throwing = createReadiness({ registry: registryWith([]), installRoot: '/x', run: async () => { throw new Error('x'); } });
    assert.equal(await throwing.probe('ffmpeg'), 'not installed');
  });

  test('hyperframes is ready only when its doctor says ok', async () => {
    const make = (report) => createReadiness({ registry: registryWith([]), installRoot: '/x', run: async () => ok, doctor: async () => report });
    assert.equal(await make({ ok: true, blockers: [] }).probe('hyperframes'), 'ready');
    assert.equal(await make({ ok: false, blockers: [{ piece: 'node' }] }).probe('hyperframes'), 'not installed');
    const failing = createReadiness({ registry: registryWith([]), installRoot: '/x', run: async () => ok, doctor: async () => { throw new Error('x'); } });
    assert.equal(await failing.probe('hyperframes'), 'not installed');
  });

  test('every option of the closed catalog answers one of the four states', async () => {
    const { probe } = createReadiness({ registry: registryWith([]), installRoot: '/x', run: async () => ok, doctor: async () => ({ ok: false }) });
    for (const section of sectionIds) {
      for (const option of optionsOf(section)) {
        assert.ok(['ready', 'no key', 'not installed', 'unconfigured'].includes(await probe(option.id)), option.id);
      }
    }
  });
});

// --- the engine-aware local voice ------------------------------------------------------------

const piperVersion = { status: 0, stdout: 'piper 1.9.0\n', stderr: '', error: null };

/** A runner that answers a version probe for the named binaries and fails the rest. */
function versionRun(answering) {
  const calls = [];
  const run = async (bin, argv, options) => {
    calls.push({ bin, argv, options });
    return answering.includes(bin) ? piperVersion : { status: null, stdout: '', stderr: '', error: new Error('ENOENT') };
  };
  run.calls = calls;
  return run;
}

describe('the local voice needs an engine AND a voice', () => {
  test('is ready when `piper` answers on PATH and one voice is installed', async () => {
    const run = versionRun(['piper']);
    const { probe } = createReadiness({
      registry: registryWith([]),
      installRoot: '/models',
      run,
      piper: { isReady: piperInstall.isReady, listInstalled: () => ({ binaries: [], voices: [{ id: 'v' }] }) },
    });

    assert.equal(await probe('piper'), 'ready');
    assert.deepEqual(run.calls.map((call) => call.bin), ['piper'], 'one probe, and no further spawn');
    assert.deepEqual(run.calls[0].argv, ['-V']);
  });

  test('is ready through the Python module when no binary answers', async () => {
    const run = versionRun(['python3']);
    const { probe } = createReadiness({
      registry: registryWith([]),
      installRoot: '/models',
      run,
      piper: { isReady: piperInstall.isReady, listInstalled: () => ({ voices: [{ id: 'v' }] }) },
    });

    assert.equal(await probe('piper'), 'ready');
    assert.deepEqual(run.calls.map((call) => call.bin), ['piper', 'python3']);
    assert.deepEqual(run.calls[1].argv, ['-m', 'piper_tts', '-V']);
  });

  test('is not installed when an engine answers and no voice is installed', async () => {
    const run = versionRun(['piper']);
    const { probe } = createReadiness({
      registry: registryWith([]),
      installRoot: '/models',
      run,
      piper: { isReady: piperInstall.isReady, listInstalled: () => ({ voices: [] }) },
    });

    assert.equal(await probe('piper'), 'not installed');
  });

  test('is not installed when no engine answers, even with a voice on disk', async () => {
    const run = versionRun([]);
    const { probe } = createReadiness({
      registry: registryWith([]),
      installRoot: '/models',
      run,
      piper: { isReady: piperInstall.isReady, listInstalled: () => ({ voices: [{ id: 'v' }] }) },
    });

    assert.equal(await probe('piper'), 'not installed');
  });

  test('stays silent when every probe throws', async () => {
    const { probe } = createReadiness({
      registry: registryWith([]),
      installRoot: '/models',
      run: async () => { throw new Error('boom'); },
      piper: { isReady: piperInstall.isReady, listInstalled: () => ({ voices: [{ id: 'v' }] }) },
    });

    assert.equal(await probe('piper'), 'not installed');
  });
});
