'use strict';
// T6 (S8, S20 — video-providers-local): the three install layers of the local Wan option.
//
// Contract under test:
// - `confirmation(entryId)` asks the Vulkan question FIRST: not ready is `{ mode: 'refused', lines: [one
//   sentence] }`, so the panel shows the sentence and asks nothing.
// - Otherwise it answers the compact S20 lines: the GPU line, ONE line for the binding when it is
//   missing (package, version, registry, the exact command, and the measured size on linux-x64 only),
//   then the model lines. At most 14 lines, no line twice. When the prefix holds the agent's own
//   shared manifest, that binding line also says the install goes into the agent's extension
//   directory, where the other extensions live (S24a).
// - `install(entryId, { signal, onProgress })` runs the binding layer first through the injected
//   runner with the fixed argv (the `--ignore-scripts` flag included), bounded at 120 s, then the
//   models through the T5 downloader, forwarding its progress unchanged. A non-zero exit, a timeout
//   or a cancel installs nothing, and a cancel throws the existing cancelled shape.
// - An exit code is not success (S24b): after the runner succeeds the binding is detected again and
//   the install refuses with ONE fixed sentence naming the directory and the manual command when the
//   binding is still missing, is not the pinned version, or the prefix's manifest no longer parses.
//   A shared manifest that still parses is a success.
//
// Every seam is injected: no npm runs, no request is made and no model is downloaded.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { afterEach, describe, test } = require('node:test');

const { describeGpu } = require('../../lib/shared/gpu-detect.ts');
const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const { entryOf } = require('../../lib/video-generation/wan/catalog.ts');
const { BINDING_SPEC, manualCommand, npmArgv } = require('../../lib/shared/sd-binding.ts');
const { ENGINE_PHASE, createWanInstaller } = require('../../lib/video-generation/wan/install.ts');

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-wan-install-')));
  scratch.push(dir);
  return dir;
}

afterEach(() => {
  while (scratch.length > 0) {
    const dir = scratch.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A directory the OS refuses to remove is the OS's own to clean.
    }
  }
});

const GPU_READY = Object.freeze({
  vendor: 'amd',
  name: 'AMD Radeon RX 9060 XT',
  vramBytes: 17095983104,
  backend: 'vulkan',
  vulkan: Object.freeze({ loader: true, driver: true, icd: Object.freeze(['radeon_icd.x86_64.json']) }),
  devices: Object.freeze([]),
  cuda: 'not offered',
  note: 'Vulkan is ready on this GPU.',
});

const GPU_NO_VULKAN = Object.freeze({
  ...GPU_READY,
  backend: 'cpu',
  vulkan: Object.freeze({ loader: false, driver: false, icd: Object.freeze([]) }),
  note: 'Vulkan is not ready: the Vulkan loader and a Vulkan driver for this GPU are missing.',
});

const ABSENT = Object.freeze({ present: false, version: null, prefix: null, manifest: 'absent', manifestName: null });
const PRESENT = Object.freeze({ present: true, version: '0.15.0', prefix: '/elsewhere/npm', manifest: 'own', manifestName: null });
// The measured state of S24: the prefix's own manifest is the agent's, not this package's.
const SHARED = Object.freeze({ ...PRESENT, manifest: 'shared', manifestName: 'pi-extensions' });
const PRE_INSTALL_SHARED = Object.freeze({ ...ABSENT, manifest: 'shared', manifestName: 'pi-extensions' });

const MODEL_ENTRY = 'wan22-ti2v-5b-q4';
const LARGEST_ENTRY = 'wan22-ti2v-5b-q8';

/**
 * One installer with every seam injected. `state` is what the detector reads, so a test can prove the
 * order of the layers, and the fake runner of a successful install writes the binding back into it —
 * the way npm really lands the package.
 */
function makeInstaller(options: any = {}) {
  const agentDir = scratchDir();
  const root = path.join(agentDir, 'video', 'models');
  const records = { order: [], runs: [], installs: [] };
  const state = {
    gpu: options.gpu === undefined ? GPU_READY : options.gpu,
    binding: options.binding === undefined ? ABSENT : options.binding,
  };
  const detect = typeof options.detect === 'function'
    ? options.detect
    : () => ({ gpu: state.gpu, binding: state.binding });

  const run = typeof options.run === 'function'
    ? options.run
    : async (bin, argv, runOptions) => {
      records.order.push('run');
      records.runs.push({ bin, argv, options: runOptions });
      const outcome = options.runOutcome === undefined
        ? { status: 0, stdout: '', stderr: '', error: null }
        : options.runOutcome;
      if (outcome.status === 0 && options.keepMissing !== true) {
        // npm lands the package and leaves the prefix's own manifest as it was, so the manifest the
        // detector reports before the run is the one it reports after it unless the test says otherwise.
        state.binding = options.bindingAfter === undefined
          ? { ...PRESENT, manifest: state.binding.manifest, manifestName: state.binding.manifestName }
          : options.bindingAfter;
      }
      return outcome;
    };

  const installModels = typeof options.installModels === 'function'
    ? options.installModels
    : async (entry, settings) => {
      records.order.push('models');
      records.installs.push({ entry, settings });
      const file = entryOf(entry).components[0].file;
      if (typeof settings.onProgress === 'function') {
        settings.onProgress({ phase: 'Downloading', component: file, receivedBytes: 1, totalBytes: 2, percent: 50 });
      }
      return { id: entryOf(entry).id, downloaded: [file], skipped: [], bytes: 1 };
    };

  const installer = createWanInstaller({
    agentDir,
    root,
    run,
    detect,
    installModels,
    fetchImpl: async () => { throw new Error('no request may be made here'); },
    platform: options.platform === undefined ? 'linux' : options.platform,
    freeBytes: () => 10 * 1024 ** 3,
  });
  return { installer, records, state, agentDir, root, prefix: path.join(agentDir, 'npm') };
}

const confirmationOf = async (entryId, options) => {
  const made = makeInstaller(options);
  return { ...made, answer: await made.installer.confirmation(entryId) };
};

describe('the confirmation', () => {
  test('refuses with ONE Vulkan sentence before anything else, and asks nothing (S8 layer 1)', async () => {
    const { answer, records, root } = await confirmationOf(MODEL_ENTRY, { gpu: GPU_NO_VULKAN });
    assert.equal(answer.mode, 'refused');
    assert.equal(answer.lines.length, 1, 'one sentence and nothing else');
    assert.match(answer.lines[0], /Vulkan is not ready/u);
    assert.doesNotMatch(answer.lines[0], /Download:|Binding:|stable-diffusion-cpp-node-api/u);
    assert.deepEqual(records.runs, [], 'nothing ran');
    assert.deepEqual(records.order, [], 'not even the models installer was asked');
    assert.equal(fs.existsSync(path.join(root, 'wan')), false, 'nothing was created');
  });

  test('with the binding missing, names the package, the registry, the exact command and the measured size (S8 layer 2)', async () => {
    const { answer, prefix } = await confirmationOf(MODEL_ENTRY, { binding: ABSENT, platform: 'linux' });
    assert.equal(answer.mode, 'binding');
    assert.equal(answer.lines[0], describeGpu(GPU_READY), 'the GPU line comes first');

    const bindingLines = answer.lines.filter((line) => line.includes('stable-diffusion-cpp-node-api'));
    assert.equal(bindingLines.length, 1, 'the binding is said once');
    const line = bindingLines[0];
    assert.ok(line.includes(BINDING_SPEC), line);
    assert.match(line, /npm registry/u);
    assert.ok(line.includes(manualCommand(prefix)), `names the exact fixed command: ${line}`);
    assert.ok(line.includes('about 95 MB unpacked on linux-x64 (measured)'), line);

    assert.ok(answer.lines.some((row) => row.startsWith('Download: ')), 'the model files follow');
    assert.ok(answer.lines.some((row) => row.startsWith('Total: ')));
  });

  test('with the binding installed, never mentions it and says nothing about its size', async () => {
    const { answer } = await confirmationOf(MODEL_ENTRY, { binding: PRESENT });
    assert.equal(answer.mode, 'models');
    assert.equal(answer.lines[0], describeGpu(GPU_READY));
    for (const line of answer.lines) {
      assert.equal(line.includes('stable-diffusion-cpp-node-api'), false, line);
      assert.equal(line.includes('95 MB'), false, line);
      assert.equal(line.startsWith('Binding: '), false, line);
    }
    assert.ok(answer.lines.some((row) => row.startsWith('Download: ')));
  });

  test('the size is stated on linux-x64 only', async () => {
    for (const platform of ['win32', 'darwin']) {
      const { answer } = await confirmationOf(MODEL_ENTRY, { binding: ABSENT, platform });
      const shown = answer.lines.join('\n');
      assert.equal(shown.includes('95 MB'), false, `${platform}: no size`);
      assert.equal(shown.includes('linux-x64'), false, `${platform}: no other platform's size`);
    }
  });

  test('the largest entry stays inside 14 lines and repeats no line (S20)', async () => {
    const { answer } = await confirmationOf(LARGEST_ENTRY, { binding: ABSENT, platform: 'linux' });
    assert.ok(answer.lines.length <= 14, `the confirmation states ${answer.lines.length} lines`);
    assert.equal(new Set(answer.lines).size, answer.lines.length, 'no line text appears twice');
    for (const line of answer.lines) assert.equal(line.trim(), line, `no padding or blank: ${JSON.stringify(line)}`);
    assert.equal(answer.lines.filter((line) => line.startsWith('Download: ')).length,
      entryOf(LARGEST_ENTRY).components.length, 'one line per file');
  });
});

describe('the confirmation names the directory it installs into (S24a)', () => {
  const bindingLineOf = (answer) => {
    const lines = answer.lines.filter((line) => line.includes(BINDING_SPEC));
    assert.equal(lines.length, 1, 'the binding is said once');
    return lines[0];
  };

  test('says the binding goes into the agent\'s extension directory when the manifest there is shared', async () => {
    const { answer, prefix } = await confirmationOf(MODEL_ENTRY, { binding: PRE_INSTALL_SHARED, platform: 'linux' });
    const line = bindingLineOf(answer);
    assert.match(line, /agent's extension directory/u, line);
    assert.ok(line.includes(prefix), `the directory is named: ${line}`);
    assert.match(line, /other extensions live/u, line);
    assert.equal(line.match(/extension directory/gu).length, 1, 'ONE sentence, said once');
    assert.ok(line.includes(manualCommand(prefix)), 'and the exact command is still there');
  });

  test('and says nothing of the sort when the manifest is this package\'s or absent', async () => {
    for (const manifest of ['own', 'absent']) {
      const { answer } = await confirmationOf(MODEL_ENTRY, { binding: { ...ABSENT, manifest } });
      const line = bindingLineOf(answer);
      assert.equal(line.includes('extension directory'), false, `${manifest}: no claim about the directory`);
      assert.equal(line.includes('other extensions'), false, line);
    }
  });

  test('also says nothing when the binding is already installed, whatever the manifest is', async () => {
    const { answer } = await confirmationOf(MODEL_ENTRY, { binding: SHARED });
    assert.equal(answer.lines.some((line) => line.includes('extension directory')), false);
  });

  test('the largest entry with a shared manifest still fits in 14 lines, with no line twice', async () => {
    const { answer } = await confirmationOf(LARGEST_ENTRY, { binding: PRE_INSTALL_SHARED, platform: 'linux' });
    assert.ok(answer.lines.length <= 14, `the confirmation states ${answer.lines.length} lines`);
    assert.equal(new Set(answer.lines).size, answer.lines.length, 'no line text appears twice');
    assert.ok(answer.lines.some((line) => line.includes('other extensions live')));
  });
});

describe('the install, layer 2 first', () => {
  test('runs the binding through the fixed argv, then the models, and forwards progress (S8, S23)', async () => {
    const { installer, records, state, prefix } = makeInstaller({ binding: ABSENT });
    const controller = new AbortController();
    const progress = [];
    const onProgress = (event) => progress.push(event);

    const result = await installer.install(MODEL_ENTRY, { signal: controller.signal, onProgress });

    assert.deepEqual(records.order, ['run', 'models'], 'the binding first, the model second');
    assert.equal(records.runs.length, 1, 'one npm run, never a retry');
    assert.equal(records.runs[0].bin, 'npm');
    assert.deepEqual(records.runs[0].argv, npmArgv(prefix), 'the one fixed argv');
    assert.ok(records.runs[0].argv.includes('--ignore-scripts'), 'the flag is in the argv that is run');
    assert.equal(records.runs[0].options.timeoutMs, 120000, 'bounded at the same 120 s');
    assert.equal(records.runs[0].options.signal, controller.signal, 'the cancel signal is wired');

    const engineEvents = progress.filter((event) => event.phase === ENGINE_PHASE);
    assert.equal(engineEvents.length, 1, 'one engine phase, once');
    assert.equal(engineEvents[0].command, manualCommand(prefix));
    assert.equal(progress[0].phase, ENGINE_PHASE, 'the engine phase is announced before the download');
    assert.ok(progress.some((event) => event.phase === 'Downloading'), 'the model events are forwarded');

    assert.equal(records.installs.length, 1);
    assert.equal(entryOf(records.installs[0].entry).id, MODEL_ENTRY, 'the entry the confirmation named');
    assert.equal(records.installs[0].settings.onProgress, onProgress, 'the caller\'s renderer, unchanged');
    assert.equal(records.installs[0].settings.signal, controller.signal);
    assert.equal(state.binding.present, true, 'the binding is there after the run');

    assert.equal(result.bindingInstalled, true);
    assert.equal(result.installed, true);
    assert.equal(result.id, MODEL_ENTRY);
  });

  test('chooses npm.cmd on win32', async () => {
    const { installer, records, prefix } = makeInstaller({ binding: ABSENT, platform: 'win32' });
    await installer.install(MODEL_ENTRY, {});
    assert.equal(records.runs[0].bin, 'npm.cmd');
    assert.deepEqual(records.runs[0].argv, npmArgv(prefix));
  });

  test('installs nothing when the binding and the models are both already there', async () => {
    const { installer, records } = makeInstaller({
      binding: PRESENT,
      installModels: async (entry, settings) => {
        records.order.push('models');
        records.installs.push({ entry, settings });
        return { id: MODEL_ENTRY, downloaded: [], skipped: entryOf(entry).components.map((row) => row.file), bytes: 0 };
      },
    });
    const result = await installer.install(MODEL_ENTRY, {});
    assert.deepEqual(records.runs, [], 'npm never runs');
    assert.deepEqual(records.order, ['models']);
    assert.equal(result.installed, false, 'and the answer says so');
    assert.equal(result.bindingInstalled, false);
    assert.deepEqual(result.models.downloaded, []);
  });

  test('the prefix can be read from the install root when no agent directory is given', async () => {
    const agentDir = scratchDir();
    const root = path.join(agentDir, 'video', 'models');
    const seen = [];
    const installer = createWanInstaller({
      root,
      run: async (bin, argv) => {
        seen.push(argv);
        return { status: 1, stdout: '', stderr: '', error: null };
      },
      detect: () => ({ gpu: GPU_READY, binding: ABSENT }),
      installModels: async () => ({ id: MODEL_ENTRY, downloaded: [], skipped: [], bytes: 0 }),
      platform: 'linux',
    });
    await assert.rejects(() => installer.install(MODEL_ENTRY, {}), (error) => error.code === 'binding_install_failed');
    assert.deepEqual(seen[0], npmArgv(path.join(agentDir, 'npm')), 'the documented <agent dir>/npm');
  });
});

describe('a refused binding install leaves nothing behind', () => {
  const cases = [
    ['a non-zero exit', { status: 1, stdout: 'RAW NPM OUTPUT', stderr: 'RAW NPM STDERR', error: null }],
    ['a timeout', { status: null, stdout: '', stderr: '', error: new Error('timeout') }],
    ['a spawn failure', { status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT' }) }],
  ];

  for (const [name, outcome] of cases) {
    test(`${name} installs no model and states one fixed sentence`, async () => {
      const { installer, records, prefix, root } = makeInstaller({ binding: ABSENT, runOutcome: outcome });
      await assert.rejects(() => installer.install(MODEL_ENTRY, {}), (error) => {
        assert.ok(error instanceof WorkspaceError, `${name}: the slice's ONE refusal type`);
        assert.equal(error.code, 'binding_install_failed');
        assert.equal(
          error.message,
          `The stable-diffusion binding could not be installed, so no Wan model was downloaded: run \`${manualCommand(prefix)}\` and try again.`,
        );
        assert.equal(error.message.includes('RAW'), false, `${name}: the child's own output is never repeated`);
        return true;
      });
      assert.deepEqual(records.order, ['run'], 'the model layer never started');
      assert.deepEqual(records.installs, []);
      assert.equal(fs.existsSync(path.join(root, 'wan')), false, 'nothing is half installed');
    });
  }

  test('an npm that exits 0 while the binding is still missing is a refusal, not success (S24b)', async () => {
    const { installer, records, prefix } = makeInstaller({ binding: ABSENT, keepMissing: true });
    await assert.rejects(() => installer.install(MODEL_ENTRY, {}), (error) => {
      assert.ok(error instanceof WorkspaceError);
      assert.equal(error.code, 'binding_still_missing');
      assert.ok(error.message.includes(prefix), `the directory is named: ${error.message}`);
      assert.ok(error.message.includes(manualCommand(prefix)), 'and the command a person can finish with');
      assert.equal(error.message.includes('RAW'), false);
      return true;
    });
    assert.deepEqual(records.order, ['run'], 'no model was downloaded on the strength of an exit code');
  });
});

describe('the post-install check of the shared prefix (S24b)', () => {
  test('a version that is not the pinned one is refused with one sentence naming the directory and the command', async () => {
    const { installer, records, prefix } = makeInstaller({
      binding: ABSENT,
      bindingAfter: { present: false, version: '0.14.0', prefix: '/elsewhere/npm', manifest: 'own', manifestName: null, found: '0.14.0' },
    });
    await assert.rejects(() => installer.install(MODEL_ENTRY, {}), (error) => {
      assert.equal(error.code, 'binding_wrong_version');
      assert.ok(error.message.includes(prefix), `the directory is named: ${error.message}`);
      assert.ok(error.message.includes(manualCommand(prefix)));
      assert.equal(error.message.includes('0.14.0'), false, 'nothing the prefix carries is repeated');
      return true;
    });
    assert.deepEqual(records.order, ['run'], 'the model layer never started');
  });

  test('a manifest that no longer parses is refused even though the binding itself reads (S24b)', async () => {
    const { installer, records, prefix } = makeInstaller({
      binding: PRE_INSTALL_SHARED,
      bindingAfter: { ...PRESENT, manifest: 'unreadable', manifestName: null },
    });
    await assert.rejects(() => installer.install(MODEL_ENTRY, {}), (error) => {
      assert.equal(error.code, 'binding_manifest_unreadable');
      assert.ok(error.message.includes(prefix), `the directory is named: ${error.message}`);
      assert.ok(error.message.includes(manualCommand(prefix)));
      assert.match(error.message, /no longer parses/u);
      return true;
    });
    assert.deepEqual(records.order, ['run'], 'nothing is downloaded over a manifest this install broke');
    assert.deepEqual(records.installs, []);
  });

  test('a shared manifest that still parses is a success, and the refusal sentence is not used', async () => {
    const { installer, records, prefix } = makeInstaller({ binding: PRE_INSTALL_SHARED, bindingAfter: SHARED });
    const result = await installer.install(MODEL_ENTRY, {});
    assert.deepEqual(records.order, ['run', 'models'], 'the model layer runs after the binding landed');
    assert.equal(result.bindingInstalled, true);
    assert.equal(result.installed, true);
    assert.equal(records.runs.length, 1);
    assert.deepEqual(records.runs[0].argv, npmArgv(prefix), 'the one fixed argv, unchanged');
  });

  test('a failed runner touches no file of the shared prefix', async () => {
    const agentDir = scratchDir();
    const prefix = path.join(agentDir, 'npm');
    fs.mkdirSync(prefix, { recursive: true });
    const manifestFile = path.join(prefix, 'package.json');
    const manifestText = JSON.stringify({ name: 'pi-extensions', dependencies: { 'pi-odd-worktree': '^5.23.0' } });
    fs.writeFileSync(manifestFile, manifestText);
    const lockFile = path.join(prefix, 'package-lock.json');
    fs.writeFileSync(lockFile, '{"lockfileVersion":3}');
    const before = fs.readdirSync(prefix).sort();

    const installer = createWanInstaller({
      agentDir,
      root: path.join(agentDir, 'video', 'models'),
      run: async () => ({ status: 1, stdout: 'RAW NPM OUTPUT', stderr: 'RAW NPM STDERR', error: null }),
      detect: () => ({
        gpu: GPU_READY,
        binding: { present: false, version: null, prefix, manifest: 'shared', manifestName: 'pi-extensions' },
      }),
      installModels: async () => {
        throw new Error('no model may be installed here');
      },
      platform: 'linux',
    });

    await assert.rejects(() => installer.install(MODEL_ENTRY, {}), (error) => error.code === 'binding_install_failed');
    assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestText, 'the agent\'s manifest is unchanged');
    assert.equal(fs.readFileSync(lockFile, 'utf8'), '{"lockfileVersion":3}', 'and so is its lock file');
    assert.deepEqual(fs.readdirSync(prefix).sort(), before, 'and no file was created there');
  });
});

describe('a cancel', () => {
  test('during the binding run throws the cancelled shape and starts no download', async () => {
    const controller = new AbortController();
    const { installer, records, root } = makeInstaller({
      binding: ABSENT,
      run: async (bin, argv, runOptions) => {
        records.order.push('run');
        records.runs.push({ bin, argv, options: runOptions });
        controller.abort();
        return { status: null, stdout: '', stderr: '', error: new Error('aborted') };
      },
    });
    await assert.rejects(() => installer.install(MODEL_ENTRY, { signal: controller.signal }), (error) => {
      assert.ok(error instanceof WorkspaceError);
      assert.equal(error.code, 'cancelled');
      assert.equal(error.message, 'The download was cancelled.');
      return true;
    });
    assert.deepEqual(records.order, ['run']);
    assert.equal(fs.existsSync(path.join(root, 'wan')), false, 'nothing is half installed');
  });

  test('during the model download keeps the downloader\'s own cancelled refusal', async () => {
    const controller = new AbortController();
    const { DownloadError } = require('../../lib/video-generation/piper/download.ts');
    const { installer, records } = makeInstaller({
      binding: PRESENT,
      installModels: async () => {
        records.order.push('models');
        controller.abort();
        throw new DownloadError('cancelled');
      },
    });
    await assert.rejects(() => installer.install(MODEL_ENTRY, { signal: controller.signal }), (error) => {
      assert.equal(error.code, 'cancelled');
      assert.equal(error.message, 'The download was cancelled.');
      return true;
    });
    assert.deepEqual(records.order, ['models']);
  });

  test('a signal that is already aborted starts nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    const { installer, records } = makeInstaller({ binding: ABSENT });
    await assert.rejects(() => installer.install(MODEL_ENTRY, { signal: controller.signal }), (error) => error.code === 'cancelled');
    assert.deepEqual(records.order, []);
  });
});
