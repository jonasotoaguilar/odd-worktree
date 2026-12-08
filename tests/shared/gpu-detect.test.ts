'use strict';
// S7 (video-providers-local): the ONE GPU detector both slices read, proved without a GPU.
//
// Every case hands the detector an in-memory file system shaped like sysfs, so this suite reads no
// sysfs, starts no child and never reaches the network. The AMD case is the facts measured on the
// reporting machine (S7, L1): one 17,095,983,104-byte card, the loader in `/usr/lib` and Mesa's
// `radeon_icd.json`. The NVIDIA, Intel, macOS and Windows machines are the same shape with other
// facts, because the contract is the same on every one of them.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test } = require('node:test');

const { detectGpu, describeGpu } = require('../../lib/shared/gpu-detect.ts');

const DRM = '/sys/class/drm';
const LOADER_DIRS = ['/usr/lib', '/usr/lib64', '/usr/lib/x86_64-linux-gnu', '/usr/lib/aarch64-linux-gnu', '/lib/x86_64-linux-gnu'];
const ICD_DIRS = ['/usr/share/vulkan/icd.d', '/etc/vulkan/icd.d', '/usr/local/share/vulkan/icd.d'];

// ---- the in-memory file system ----
//
// Three methods and nothing else: the detector may read a whole file, list a directory and ask
// whether a path exists, so a case that needs a fourth one is a case the contract did not describe.
function memoryFs({ files = {}, dirs = {} } = {}) {
  const calls = [];
  const missing = (file) => Object.assign(new Error(`ENOENT: no such file or directory, '${file}'`), { code: 'ENOENT' });
  const impl = {
    existsSync(file) {
      calls.push(['existsSync', file]);
      return Object.hasOwn(files, file) || Object.hasOwn(dirs, file);
    },
    readdirSync(dir) {
      calls.push(['readdirSync', dir]);
      if (!Object.hasOwn(dirs, dir)) throw missing(dir);
      return dirs[dir].slice();
    },
    readFileSync(file) {
      calls.push(['readFileSync', file]);
      if (!Object.hasOwn(files, file)) throw missing(file);
      return files[file];
    },
  };
  return { impl, calls };
}

// ---- a Linux machine, as sysfs shows it ----
//
// `cards` are the DRM minors (`card0`, `card1`, …); `connectors` are the siblings sysfs also lists
// (`card1-DP-1`, `renderD128`, …) and none of them is a card. Every value carries the trailing
// newline the real files have, so the detector's own trimming is exercised.
function linuxMachine({ cards = [], connectors = [], loader = true, icds = {} } = {}) {
  const files = {};
  const dirs = { [DRM]: [...connectors] };
  for (const [index, spec] of cards.entries()) {
    const card = `card${spec.n ?? index}`;
    dirs[DRM].push(card);
    const device = `${DRM}/${card}/device`;
    dirs[device] = [];
    if (spec.vendor !== undefined) files[`${device}/vendor`] = `${spec.vendor}\n`;
    if (spec.vram !== undefined) files[`${device}/mem_info_vram_total`] = `${spec.vram}\n`;
    if (spec.product !== undefined) files[`${device}/product_name`] = `${spec.product}\n`;
    if (spec.label !== undefined) files[`${device}/label`] = `${spec.label}\n`;
  }
  for (const dir of LOADER_DIRS) {
    dirs[dir] = [];
    if (loader) {
      dirs[dir].push('libvulkan.so.1');
      files[`${dir}/libvulkan.so.1`] = 'ELF';
    }
  }
  for (const [dir, names] of Object.entries(icds)) dirs[dir] = names;
  return { files, dirs };
}

function detectOn(machine, { platform = 'linux', arch = 'x64', env = {} } = {}) {
  const { impl, calls } = memoryFs(machine);
  return { gpu: detectGpu({ fs: impl, platform, arch, env }), calls };
}

// The facts of the reporting machine (L1): AMD Radeon RX 9060 XT, 17,095,983,104 bytes of video
// memory, the loader and Mesa's `radeon_icd.json` installed.
function thisMachine() {
  return linuxMachine({
    cards: [{ n: 1, vendor: '0x1002', vram: 17095983104, product: 'Navi 44 [Radeon RX 9060 XT]' }],
    connectors: ['card1-DP-1', 'card1-HDMI-A-1', 'renderD128', 'version'],
    icds: { '/usr/share/vulkan/icd.d': ['radeon_icd.json'] },
  });
}

describe('the shared GPU detector', () => {
  test('this machine: an AMD card with its video memory, the loader and Mesa’s driver', () => {
    const { gpu } = detectOn(thisMachine());
    assert.deepEqual(gpu, {
      vendor: 'amd',
      name: 'Navi 44 [Radeon RX 9060 XT]',
      vramBytes: 17095983104,
      backend: 'vulkan',
      vulkan: { loader: true, driver: true, icd: ['radeon_icd.json'] },
      devices: [{ vendor: 'amd', name: 'Navi 44 [Radeon RX 9060 XT]', vramBytes: 17095983104 }],
      cuda: 'not offered',
      note: 'Vulkan is ready on this GPU.',
    });
    assert.equal(describeGpu(gpu), 'AMD Navi 44 [Radeon RX 9060 XT] · 15.9 GiB · Vulkan');
  });

  test('the same card without a product name invents none', () => {
    const { gpu } = detectOn(thisMachine());
    const unnamed = detectOn(linuxMachine({
      cards: [{ n: 1, vendor: '0x1002', vram: 17095983104 }],
      icds: { '/usr/share/vulkan/icd.d': ['radeon_icd.json'] },
    }));
    assert.equal(unnamed.gpu.name, null);
    assert.equal(unnamed.gpu.vendor, 'amd');
    assert.equal(describeGpu(unnamed.gpu), 'AMD · 15.9 GiB · Vulkan');
    assert.equal(gpu.name.endsWith(']'), true, 'a product name sysfs states is reported verbatim');
  });

  test('a card that only states a label is named by that label', () => {
    const { gpu } = detectOn(linuxMachine({ cards: [{ vendor: '0x1002', label: 'Radeon RX 9060 XT' }] }));
    assert.equal(gpu.name, 'Radeon RX 9060 XT');
  });

  test('an NVIDIA card with the nvidia ICD is Vulkan, and CUDA is not offered', () => {
    const { gpu } = detectOn(linuxMachine({
      cards: [{ vendor: '0x10de' }],
      icds: { '/usr/share/vulkan/icd.d': ['nvidia_icd.json', 'radeon_icd.json'] },
    }));
    assert.equal(gpu.vendor, 'nvidia');
    assert.equal(gpu.vramBytes, null, 'no memory file answers null, never a guess');
    assert.equal(gpu.backend, 'vulkan');
    assert.equal(gpu.cuda, 'not offered');
    assert.deepEqual(gpu.vulkan, { loader: true, driver: true, icd: ['nvidia_icd.json', 'radeon_icd.json'] });
    assert.equal(describeGpu(gpu), 'NVIDIA · Vulkan (CUDA not offered)');
  });

  test('an NVIDIA card without the nvidia ICD is the CPU, and the note names the missing driver', () => {
    const { gpu } = detectOn(linuxMachine({
      cards: [{ vendor: '0x10de' }],
      icds: { '/usr/share/vulkan/icd.d': ['radeon_icd.json'] },
    }));
    assert.equal(gpu.backend, 'cpu');
    assert.deepEqual(gpu.vulkan, { loader: true, driver: false, icd: ['radeon_icd.json'] });
    assert.equal(gpu.note, 'Vulkan is not ready: no Vulkan driver for this GPU is installed.');
    assert.equal(describeGpu(gpu), 'NVIDIA · CPU (CUDA not offered)');
  });

  test('an Intel iGPU without its own memory reports the vendor and no memory', () => {
    const { gpu } = detectOn(linuxMachine({
      cards: [{ vendor: '0x8086', product: 'Meteor Lake-P [Intel Arc Graphics]' }],
      icds: { '/usr/share/vulkan/icd.d': ['intel_icd.x86_64.json'] },
    }));
    assert.equal(gpu.vendor, 'intel');
    assert.equal(gpu.vramBytes, null);
    assert.equal(gpu.backend, 'vulkan');
    assert.equal(describeGpu(gpu), 'Intel Meteor Lake-P [Intel Arc Graphics] · Vulkan');
  });

  test('with two cards the primary is the one with the most known video memory', () => {
    const { gpu } = detectOn(linuxMachine({
      cards: [
        { n: 0, vendor: '0x8086', product: 'Meteor Lake-P [Intel Arc Graphics]' },
        { n: 1, vendor: '0x1002', vram: 17095983104 },
      ],
      connectors: ['card0-eDP-1', 'card1-DP-1'],
      icds: { '/usr/share/vulkan/icd.d': ['radeon_icd.json', 'intel_icd.x86_64.json'] },
    }));
    assert.equal(gpu.vendor, 'amd');
    assert.equal(gpu.vramBytes, 17095983104);
    assert.deepEqual(gpu.devices, [
      { vendor: 'intel', name: 'Meteor Lake-P [Intel Arc Graphics]', vramBytes: null },
      { vendor: 'amd', name: null, vramBytes: 17095983104 },
    ], 'every card is listed, in card order, and the connector entries are not cards');
  });

  test('equal video memory leaves the lowest card number as the primary', () => {
    const { gpu } = detectOn(linuxMachine({
      cards: [{ n: 1, vendor: '0x1002', vram: 8589934592 }, { n: 0, vendor: '0x10de', vram: 8589934592 }],
    }));
    assert.equal(gpu.vendor, 'nvidia');
    assert.deepEqual(gpu.devices.map((device) => device.vendor), ['nvidia', 'amd'], 'devices stay in card order');
  });

  test('an unreadable vendor file answers unknown, and never throws', () => {
    const machine = linuxMachine({ cards: [{ n: 0 }] });
    const { gpu } = detectOn(machine);
    assert.equal(gpu.vendor, 'unknown');
    assert.equal(gpu.name, null);
    assert.equal(gpu.vramBytes, null);
    assert.equal(gpu.backend, 'cpu');
    assert.deepEqual(gpu.devices, [{ vendor: 'unknown', name: null, vramBytes: null }]);
    assert.equal(describeGpu(gpu), 'GPU not detected · CPU');
  });

  test('a malformed vendor id and a malformed memory figure answer unknown and null', () => {
    const machine = linuxMachine({ cards: [{ vendor: 'nvidia', vram: '17 GB' }] });
    const { gpu } = detectOn(machine);
    assert.equal(gpu.vendor, 'unknown');
    assert.equal(gpu.vramBytes, null);
  });

  test('a vendor id that is none of the three answers unknown, and any ICD then counts as a driver', () => {
    const machine = linuxMachine({ cards: [{ vendor: '0x1234', vram: 4294967296 }], icds: { '/usr/share/vulkan/icd.d': ['radeon_icd.json'] } });
    const { gpu } = detectOn(machine);
    assert.equal(gpu.vendor, 'unknown');
    assert.equal(gpu.vramBytes, 4294967296);
    assert.equal(gpu.vulkan.driver, true, 'an unknown vendor has no family to match, so any ICD is a driver');
    assert.equal(gpu.backend, 'vulkan');
    assert.equal(describeGpu(gpu), 'GPU · 4.0 GiB · Vulkan');
  });

  test('the loader without any driver is the CPU, and the note names the driver', () => {
    const { gpu } = detectOn(linuxMachine({ cards: [{ vendor: '0x1002', vram: 17095983104 }] }));
    assert.equal(gpu.backend, 'cpu');
    assert.deepEqual(gpu.vulkan, { loader: true, driver: false, icd: [] });
    assert.equal(gpu.note, 'Vulkan is not ready: no Vulkan driver for this GPU is installed.');
  });

  test('a driver without the loader is the CPU, and the note names the loader', () => {
    const { gpu } = detectOn(linuxMachine({
      cards: [{ vendor: '0x1002', vram: 17095983104 }],
      loader: false,
      icds: { '/usr/share/vulkan/icd.d': ['radeon_icd.json'] },
    }));
    assert.equal(gpu.backend, 'cpu');
    assert.deepEqual(gpu.vulkan, { loader: false, driver: true, icd: ['radeon_icd.json'] });
    assert.equal(gpu.note, 'Vulkan is not ready: the Vulkan loader is missing.');
  });

  test('no loader and no driver names both missing pieces in one sentence', () => {
    const { gpu } = detectOn(linuxMachine({ cards: [{ vendor: '0x1002' }], loader: false }));
    assert.equal(gpu.note, 'Vulkan is not ready: the Vulkan loader and a Vulkan driver for this GPU are missing.');
  });

  test('the loader is found in any of the five directories the contract names', () => {
    for (const dir of LOADER_DIRS) {
      const machine = linuxMachine({ cards: [{ vendor: '0x1002' }], loader: false });
      assert.equal(detectOn(machine).gpu.vulkan.loader, false, 'no loader anywhere first');
      machine.dirs[dir] = ['libvulkan.so.1'];
      machine.files[`${dir}/libvulkan.so.1`] = 'ELF';
      const { gpu } = detectOn(machine);
      assert.equal(gpu.vulkan.loader, true, `the loader in ${dir} is found`);
    }
  });

  test('the ICD files come from all three directories, in directory order and by name', () => {
    const { gpu } = detectOn(linuxMachine({
      cards: [{ vendor: '0x1002' }],
      icds: {
        '/usr/share/vulkan/icd.d': ['radeon_icd.json', 'intel_icd.x86_64.json', 'README'],
        '/etc/vulkan/icd.d': ['radeon_icd.json', 'extra_icd.json'],
        '/usr/local/share/vulkan/icd.d': ['local_icd.json'],
      },
    }));
    assert.deepEqual(gpu.vulkan.icd, ['intel_icd.x86_64.json', 'radeon_icd.json', 'extra_icd.json', 'local_icd.json']);
  });

  test('macOS is Metal: Apple on arm64, and the vendor stays unknown on x64', () => {
    const hostile = throwingFs();
    const arm = detectGpu({ fs: hostile, platform: 'darwin', arch: 'arm64', env: {} });
    assert.deepEqual(arm, {
      vendor: 'apple',
      name: null,
      vramBytes: null,
      backend: 'metal',
      vulkan: { loader: false, driver: false, icd: [] },
      devices: [],
      cuda: 'not offered',
      note: 'Metal is the backend on macOS; no Vulkan is used.',
    });
    assert.equal(describeGpu(arm), 'Apple · Metal');
    const intel = detectGpu({ fs: hostile, platform: 'darwin', arch: 'x64', env: {} });
    assert.equal(intel.vendor, 'unknown');
    assert.equal(intel.backend, 'metal');
    assert.equal(describeGpu(intel), 'GPU · Metal');
  });

  test('Windows reads the loader under the SystemRoot and runs no program', () => {
    const withLoader = memoryFs({
      files: { 'C:\\Windows\\System32\\vulkan-1.dll': 'MZ' },
      dirs: { 'C:\\Windows\\System32': ['vulkan-1.dll'] },
    });
    const gpu = detectGpu({ fs: withLoader.impl, platform: 'win32', arch: 'x64', env: {} });
    assert.deepEqual(gpu, {
      vendor: 'unknown',
      name: null,
      vramBytes: null,
      backend: 'vulkan',
      vulkan: { loader: true, driver: false, icd: [] },
      devices: [],
      cuda: 'not offered',
      note: 'The GPU vendor cannot be read without running a program; the Vulkan loader is present.',
    });
    assert.equal(describeGpu(gpu), 'GPU · Vulkan');
    assert.deepEqual(withLoader.calls, [['existsSync', 'C:\\Windows\\System32\\vulkan-1.dll']],
      'one existence check, and no child is started to answer it');

    const elsewhere = memoryFs({
      files: { 'D:\\Win\\System32\\vulkan-1.dll': 'MZ' },
      dirs: { 'D:\\Win\\System32': ['vulkan-1.dll'] },
    });
    const custom = detectGpu({ fs: elsewhere.impl, platform: 'win32', arch: 'x64', env: { SystemRoot: 'D:\\Win' } });
    assert.equal(custom.vulkan.loader, true, 'env.SystemRoot decides where System32 is');
    assert.deepEqual(elsewhere.calls, [['existsSync', 'D:\\Win\\System32\\vulkan-1.dll']]);
  });

  test('Windows without vulkan-1.dll is the CPU, and the note says the vendor cannot be read', () => {
    const { impl } = memoryFs({ dirs: { 'C:\\Windows\\System32': [] } });
    const gpu = detectGpu({ fs: impl, platform: 'win32', arch: 'x64', env: {} });
    assert.equal(gpu.backend, 'cpu');
    assert.equal(gpu.vulkan.loader, false);
    assert.equal(gpu.note, 'The GPU vendor cannot be read without running a program; the Vulkan loader is missing.');
    assert.equal(describeGpu(gpu), 'GPU not detected · CPU');
  });

  test('a file system that throws on every read answers unknown and null, never an exception', () => {
    const gpu = detectGpu({ fs: throwingFs(), platform: 'linux', arch: 'x64', env: {} });
    assert.deepEqual(gpu, {
      vendor: 'unknown',
      name: null,
      vramBytes: null,
      backend: 'cpu',
      vulkan: { loader: false, driver: false, icd: [] },
      devices: [],
      cuda: 'not offered',
      note: 'Vulkan is not ready: the Vulkan loader and a Vulkan driver for this GPU are missing.',
    });
    assert.equal(describeGpu(gpu), 'GPU not detected · CPU');
  });

  test('a file system that is not one at all answers the same, and no call is missing', () => {
    // `fs` left undefined means the host's own file system, which is the default this suite never
    // reads; these are the values that are present and still unusable.
    for (const fs of [null, {}, 7, 'sysfs']) {
      const gpu = detectGpu({ fs, platform: 'linux', arch: 'x64', env: {} });
      assert.equal(gpu.vendor, 'unknown');
      assert.equal(gpu.backend, 'cpu');
      assert.equal(gpu.cuda, 'not offered');
    }
  });

  test('the detector reads only the file system it is given, and only the paths the contract names', () => {
    const { gpu, calls } = detectOn(linuxMachine({
      cards: [{ n: 1, vendor: '0x10de', vram: 8589934592 }],
      connectors: ['card1-DP-1'],
      icds: { '/usr/share/vulkan/icd.d': ['nvidia_icd.json'] },
    }));
    // The real machine has an AMD card and no NVIDIA one: a detector that read the host's own sysfs
    // could not answer this.
    assert.equal(gpu.vendor, 'nvidia');
    assert.equal(gpu.devices.length, 1);
    const allowed = (file) => file === DRM
      || /^\/sys\/class\/drm\/card\d+$/u.test(file)
      || /^\/sys\/class\/drm\/card\d+\/device\/(vendor|mem_info_vram_total|product_name|label|)$/u.test(file)
      || LOADER_DIRS.some((dir) => file === `${dir}/libvulkan.so.1`)
      || ICD_DIRS.includes(file);
    assert.ok(calls.length > 0, 'the detector did read something');
    for (const [, file] of calls) assert.ok(allowed(file), `${file} is not one of the paths the contract names`);
  });

  test('the answer is frozen, devices included', () => {
    const { gpu } = detectOn(thisMachine());
    assert.equal(Object.isFrozen(gpu), true);
    assert.equal(Object.isFrozen(gpu.vulkan), true);
    assert.equal(Object.isFrozen(gpu.vulkan.icd), true);
    assert.equal(Object.isFrozen(gpu.devices), true);
    assert.equal(Object.isFrozen(gpu.devices[0]), true);
    assert.throws(() => { gpu.vendor = 'nvidia'; }, TypeError);
    assert.throws(() => { gpu.devices[0].vramBytes = 1; }, TypeError);
  });

  test('describeGpu answers one short line and never a colour code', () => {
    const { gpu } = detectOn(thisMachine());
    const line = describeGpu(gpu);
    assert.equal(line.includes('·'), true);
    assert.equal(/\u001b\[/u.test(line), false, 'no escape sequence');
    assert.equal(line.split('\n').length, 1, 'one line');
    assert.equal(describeGpu(undefined), 'GPU not detected · CPU');
  });

  test('the module requires no slice, starts no child and opens no socket', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'shared', 'gpu-detect.ts'), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
    const required = [...code.matchAll(/require\((['"])([^'"]+)\1\)/gu)].map((match) => match[2]);
    for (const target of required) {
      assert.ok(target.startsWith('node:'), `gpu-detect.ts requires only Node built-ins, not ${target}`);
    }
    assert.doesNotMatch(code, /child_process|node:net|node:https|node:http|\bfetch\s*\(/u,
      'the detector starts no child, opens no socket and has nothing that can hang the panel');
  });
});

// A file system whose every member access throws, the way a broken mount behaves.
function throwingFs() {
  const boom = () => { throw new Error('this file system is not readable'); };
  return new Proxy({}, {
    get: boom,
    has: boom,
    ownKeys: boom,
    getOwnPropertyDescriptor: boom,
  });
}
