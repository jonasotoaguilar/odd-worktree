'use strict';
// video-generation: the probe that tells `preflight` whether an option can be used right now.

const assert = require('node:assert/strict');
const { describe, test } = require('node:test');

const { createReadiness } = require('../../lib/video-generation/readiness.ts');
const wanCatalog = require('../../lib/video-generation/wan/catalog.ts');
const wanEngine = require('../../lib/video-generation/wan/engine.ts');
const piperInstall = require('../../lib/video-generation/piper/install.ts');
const { optionsOf, sectionIds } = require('../../lib/video-generation/sections.ts');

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

// --- the offline probe the /video-generation panel asks for -------------------------------------

// A runner that answers what the doctor needs to call the runtime healthy, recording each argv.
function doctorRun(calls) {
  const run = async (bin, argv, options) => {
    calls.push({ bin, argv, options });
    if (bin === 'node') return { status: 0, stdout: 'v22.11.0\n', stderr: '', error: null };
    if (bin === 'ffmpeg') return { status: 0, stdout: 'ffmpeg version 6.1.1-static\n', stderr: '', error: null };
    return { status: 0, stdout: '{"version":"0.7.17","ok":true}\n', stderr: '', error: null };
  };
  return run;
}

describe('the offline probe', () => {
  test('offline:true makes the doctor ask npx not to install, and no second argument is byte-identical', async () => {
    const offlineCalls = [];
    const offline = createReadiness({ registry: registryWith([]), installRoot: '/x', run: doctorRun(offlineCalls) });
    assert.equal(await offline.probe('hyperframes', { offline: true }), 'ready');
    assert.deepEqual(
      offlineCalls.find((call) => call.bin === 'npx').argv,
      ['--no-install', '--yes', 'hyperframes@0.7.17', 'doctor', '--json'],
      '--no-install sits immediately after npx, so the panel cannot download the package',
    );

    const plainCalls = [];
    const plain = createReadiness({ registry: registryWith([]), installRoot: '/x', run: doctorRun(plainCalls) });
    assert.equal(await plain.probe('hyperframes'), 'ready');
    assert.deepEqual(
      plainCalls.find((call) => call.bin === 'npx').argv,
      ['--yes', 'hyperframes@0.7.17', 'doctor', '--json'],
      'the shared path the tools use is unchanged, byte for byte',
    );
  });

  test('every other option answers the same with and without the option', async () => {
    const make = (doctorCalls) => createReadiness({
      registry: registryWith(['video-pexels']),
      installRoot: '/models',
      run: async () => ok,
      doctor: async (options) => {
        doctorCalls.push(options);
        return { ok: true };
      },
      piper: { isReady: piperInstall.isReady, listInstalled: () => ({ voices: [{ id: 'v' }] }) },
    });

    const offlineDoctor = [];
    const plainDoctor = [];
    for (const section of sectionIds) {
      for (const option of optionsOf(section)) {
        const withFlag = await make(offlineDoctor).probe(option.id, { offline: true });
        const without = await make(plainDoctor).probe(option.id);
        assert.equal(withFlag, without, option.id);
        assert.ok(['ready', 'no key', 'not installed', 'unconfigured'].includes(withFlag), option.id);
      }
    }

    // The flag reaches the doctor for the engine and nowhere else, and only when it was passed.
    assert.ok(offlineDoctor.every((options) => options.offline === true));
    assert.ok(plainDoctor.every((options) => options.offline === undefined));
    assert.equal(offlineDoctor.length, 1, 'only the engine option asks the doctor at all');
  });

  test('an option that is not a plain object reads as an online probe', async () => {
    const calls = [];
    const { probe } = createReadiness({ registry: registryWith([]), installRoot: '/x', run: doctorRun(calls) });
    assert.equal(await probe('hyperframes', null), 'ready');
    assert.deepEqual(calls.find((call) => call.bin === 'npx').argv, ['--yes', 'hyperframes@0.7.17', 'doctor', '--json']);
  });
});

// --- T6 (S8, S9): the four local Wan pool entries -----------------------------------------------

describe('the local Wan pool entries', () => {
  const WAN_ID = 'wan22-ti2v-5b-q4';
  const READY_GPU = Object.freeze({
    vendor: 'amd',
    name: 'AMD Radeon RX 9060 XT',
    vramBytes: 17095983104,
    backend: 'vulkan',
    vulkan: Object.freeze({ loader: true, driver: true, icd: Object.freeze(['radeon_icd.x86_64.json']) }),
    devices: Object.freeze([]),
    cuda: 'not offered',
    note: 'Vulkan is ready on this GPU.',
  });
  const NO_VULKAN = Object.freeze({
    ...READY_GPU,
    backend: 'cpu',
    vulkan: Object.freeze({ loader: false, driver: false, icd: Object.freeze([]) }),
  });
  const PRESENT = Object.freeze({ present: true, version: '0.15.0', prefix: '/agent/npm' });

  /**
   * A readiness probe with the three Wan facts injected and counted. `run` is the slice's child
   * runner: a Wan probe must never reach it.
   */
  function wanProbe(options: any = {}) {
    const asked = { binding: 0, gpu: 0, store: 0, run: 0 };
    const { probe } = createReadiness({
      registry: registryWith([]),
      installRoot: '/agent/video/models',
      agentDir: '/agent',
      run: async () => {
        asked.run += 1;
        return ok;
      },
      gpu: typeof options.gpu === 'function'
        ? () => {
          asked.gpu += 1;
          return options.gpu();
        }
        : () => {
          asked.gpu += 1;
          return options.gpu === undefined ? READY_GPU : options.gpu;
        },
      wanTimeoutMs: options.wanTimeoutMs,
      wan: {
        detectBinding: options.detectBinding ?? (() => {
          asked.binding += 1;
          return options.binding === undefined ? PRESENT : options.binding;
        }),
        detectVulkan: wanEngine.detectVulkan,
        status: options.status ?? (() => {
          asked.store += 1;
          return options.state === undefined ? { state: 'installed' } : options.state;
        }),
      },
    });
    return { probe, asked };
  }

  test('is ready only when the binding, the backend and the store all agree', async () => {
    const { probe, asked } = wanProbe();
    assert.equal(await probe(WAN_ID), 'ready');
    assert.deepEqual(asked, { binding: 1, gpu: 1, store: 1, run: 0 }, 'three plain reads and no child');
  });

  test('every pool entry reads the same way', async () => {
    for (const entry of wanCatalog.POOL) {
      assert.equal(await wanProbe().probe(entry.id), 'ready', entry.id);
    }
  });

  test('a missing binding is not installed, and nothing else is asked', async () => {
    const { probe, asked } = wanProbe({ binding: { present: false, version: null, prefix: null } });
    assert.equal(await probe(WAN_ID), 'not installed');
    assert.deepEqual(asked, { binding: 1, gpu: 0, store: 0, run: 0 });
  });

  test('a different binding version is not installed', async () => {
    const { probe } = wanProbe({ binding: { present: false, version: '0.14.0', found: '0.14.0', prefix: '/agent/npm' } });
    assert.equal(await probe(WAN_ID), 'not installed');
  });

  test('a backend that is not ready is not installed, and the store is never read', async () => {
    const { probe, asked } = wanProbe({ gpu: NO_VULKAN });
    assert.equal(await probe(WAN_ID), 'not installed');
    assert.equal(asked.store, 0);
  });

  test('Metal on macOS counts as ready', async () => {
    const { probe } = wanProbe({
      gpu: {
        vendor: 'apple',
        name: null,
        vramBytes: null,
        backend: 'metal',
        vulkan: { loader: false, driver: false, icd: [] },
        devices: [],
        cuda: 'not offered',
        note: 'Metal is the backend on macOS; no Vulkan is used.',
      },
    });
    assert.equal(await probe(WAN_ID), 'ready');
  });

  test('an entry the store does not hold is not installed', async () => {
    const { probe } = wanProbe({ state: { state: 'not installed', missing: ['wan2.2_vae.safetensors'] } });
    assert.equal(await probe(WAN_ID), 'not installed');
  });

  test('a throwing detector is not installed, never an exception', async () => {
    assert.equal(await wanProbe({ detectBinding: () => { throw new Error('boom'); } }).probe(WAN_ID), 'not installed');
    assert.equal(await wanProbe({ status: () => { throw new Error('boom'); } }).probe(WAN_ID), 'not installed');
    assert.equal(await wanProbe({ gpu: () => { throw new Error('boom'); } }).probe(WAN_ID), 'not installed');
    assert.equal(await wanProbe({ binding: null }).probe(WAN_ID), 'not installed');
  });

  test('a detector that never settles is not installed inside its bound', async () => {
    const { probe } = wanProbe({ detectBinding: () => new Promise(() => {}), wanTimeoutMs: 20 });
    assert.equal(await probe(WAN_ID), 'not installed');
  });

  test('the probe never starts a child process', async () => {
    const asked = [];
    const { probe } = createReadiness({
      registry: registryWith([]),
      installRoot: '/agent/video/models',
      agentDir: '/agent',
      run: async (...args) => {
        asked.push(args);
        throw new Error('a Wan probe must spawn nothing');
      },
      gpu: () => READY_GPU,
      wan: {
        detectBinding: () => PRESENT,
        detectVulkan: wanEngine.detectVulkan,
        status: () => ({ state: 'installed' }),
      },
    });
    assert.equal(await probe(WAN_ID), 'ready');
    assert.deepEqual(asked, []);
  });

  test('the real defaults read the real file system and answer not installed', async () => {
    const { probe } = createReadiness({ registry: registryWith([]), installRoot: '/agent/video/models' });
    assert.equal(await probe(WAN_ID), 'not installed');
  });
});
