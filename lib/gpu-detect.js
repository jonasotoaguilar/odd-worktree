'use strict';
// S7 (video-providers-local): the ONE GPU detector both slices read, outside both of them.
//
// What this module owns: one question — which graphics device is here, and can this build use it —
// answered from the file system alone, in a handful of small reads, synchronously. It never starts a
// child, never opens a socket and never waits, because the panels read it before their first frame
// and nothing in this answer may hang them. It requires neither `lib/image-generation/` nor
// `lib/video-generation/`, so the two slices cannot depend on each other through it.
//
// Everything it touches is injected: `{ fs, platform, arch, env }`. `fs` is the three methods read
// here (`readFileSync`, `readdirSync`, `existsSync`), so a suite proves every vendor, every
// unreadable file and every malformed value with an in-memory file system and no GPU; `platform`,
// `arch` and `env` are `process.platform`, `process.arch` and `process.env` when the caller states
// none. Only the injected object is read: the host's own sysfs is never consulted behind a fake.
//
// What it answers, and what it refuses to answer:
// - Linux. The cards are the `card<N>` entries of `/sys/class/drm` and never their connector siblings
//   (`card0-DP-1`, `renderD128`). The vendor is `device/vendor` (`0x10de` NVIDIA, `0x1002` AMD,
//   `0x8086` Intel, anything else unknown), the memory is `device/mem_info_vram_total` in bytes —
//   `null` when the file is absent, which is what an integrated GPU looks like — and the name is
//   `device/product_name` or `device/label` verbatim, else `null`: a model name is never invented.
//   The primary device is the one with the most KNOWN memory, ties and an all-unknown set resolved by
//   the lowest card number. Vulkan readiness is two facts read separately: the loader is
//   `libvulkan.so.1` in any of the five directories below, and the driver is an ICD whose file name
//   matches the primary vendor's family (`nvidia_icd*`, `radeon_icd*`, `intel_icd*`) — or, for an
//   unknown vendor, any ICD at all. The backend is Vulkan only when both are there.
// - macOS. Metal, decided by the platform and not by a read. Apple silicon is `apple`, and an Intel
//   Mac stays `unknown` because this module can read no vendor there.
// - Windows. The vendor cannot be read without running a program, and this module runs none: it
//   checks for `vulkan-1.dll` under `%SystemRoot%\System32` and answers `unknown`/`null` otherwise.
// - Anything unreadable, throwing or malformed answers unknown and null: never a guess, never an
//   exception, and never a half-filled object.
//
// CUDA. `cuda` is the literal `'not offered'` for every vendor. The binding's prebuilt packages carry
// Vulkan and the CPU only; CUDA needs a source build with a compiler, which this package does not do.
// The vendor is reported anyway, so a person with an NVIDIA card knows they run Vulkan.
//
// The note. ONE fixed sentence names the piece that is missing — the loader, the driver, both, or the
// fact that Windows cannot read a vendor. It never names a distribution package: which package to
// install belongs to the option that offers an install, not to a detector both slices read.

const path = require('node:path');
const fs = require('node:fs');

const CUDA = 'not offered';

const DRM_ROOT = '/sys/class/drm';
const CARD_NAME = /^card\d+$/u;

// `libvulkan.so.1` in any of these is the loader, on every distribution this package was checked on.
const LOADER_DIRS = Object.freeze([
  '/usr/lib',
  '/usr/lib64',
  '/usr/lib/x86_64-linux-gnu',
  '/usr/lib/aarch64-linux-gnu',
  '/lib/x86_64-linux-gnu',
]);

// The driver manifests. A `.json` file here names the driver shared object, and its own name carries
// the vendor family this module matches.
const ICD_DIRS = Object.freeze([
  '/usr/share/vulkan/icd.d',
  '/etc/vulkan/icd.d',
  '/usr/local/share/vulkan/icd.d',
]);

const VENDOR_IDS = Object.freeze({
  '0x10de': 'nvidia',
  '0x1002': 'amd',
  '0x8086': 'intel',
});

// The ICD file-name prefix of each vendor family, as the distributions ship them.
const DRIVER_PREFIX = Object.freeze({
  nvidia: 'nvidia_icd',
  amd: 'radeon_icd',
  intel: 'intel_icd',
});

const NOTES = Object.freeze({
  ready: 'Vulkan is ready on this GPU.',
  no_loader: 'Vulkan is not ready: the Vulkan loader is missing.',
  no_driver: 'Vulkan is not ready: no Vulkan driver for this GPU is installed.',
  no_both: 'Vulkan is not ready: the Vulkan loader and a Vulkan driver for this GPU are missing.',
  metal: 'Metal is the backend on macOS; no Vulkan is used.',
  windows_loader: 'The GPU vendor cannot be read without running a program; the Vulkan loader is present.',
  windows_no_loader: 'The GPU vendor cannot be read without running a program; the Vulkan loader is missing.',
  other_platform: 'No GPU was detected on this platform.',
});

const WINDOWS_ROOT = 'C:\\Windows';

const VENDOR_LABEL = Object.freeze({
  nvidia: 'NVIDIA',
  amd: 'AMD',
  intel: 'Intel',
  apple: 'Apple',
});

const BACKEND_LABEL = Object.freeze({ vulkan: 'Vulkan', metal: 'Metal', cpu: 'CPU' });

const BYTES_IN_GIB = 1024 ** 3;

// ---- the injected file system ----
//
// Three wrappers, one per read this module makes, and every one of them answers the same thing on a
// throw: nothing. A path that does not exist, a mount that answers an error and an object that is not
// a file system at all are one case here, which is what makes "never an exception" provable.

function textOf(fsImpl, file) {
  try {
    const readFileSync = fsImpl === null || fsImpl === undefined ? undefined : fsImpl.readFileSync;
    if (typeof readFileSync !== 'function') return null;
    const value = readFileSync.call(fsImpl, file, 'utf8');
    if (typeof value !== 'string') return null;
    const text = value.trim();
    return text === '' ? null : text;
  } catch {
    return null;
  }
}

function namesOf(fsImpl, dir) {
  try {
    const readdirSync = fsImpl === null || fsImpl === undefined ? undefined : fsImpl.readdirSync;
    if (typeof readdirSync !== 'function') return [];
    const names = readdirSync.call(fsImpl, dir);
    return Array.isArray(names) ? names.filter((name) => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

function exists(fsImpl, file) {
  try {
    const existsSync = fsImpl === null || fsImpl === undefined ? undefined : fsImpl.existsSync;
    return typeof existsSync === 'function' ? Boolean(existsSync.call(fsImpl, file)) : false;
  } catch {
    return false;
  }
}

// ---- the answer ----

function deviceOf(vendor, name, vramBytes) {
  return Object.freeze({ vendor, name, vramBytes });
}

function answer({ vendor, name, vramBytes, backend, loader, driver, icd, devices, note }) {
  Object.freeze(icd);
  return Object.freeze({
    vendor,
    name,
    vramBytes,
    backend,
    vulkan: Object.freeze({ loader, driver, icd }),
    devices: Object.freeze(devices),
    cuda: CUDA,
    note,
  });
}

// Bytes from a sysfs figure, or `null` when the file is absent or says something that is not a whole
// number of bytes. Nothing is rounded and nothing is estimated here.
function bytesOf(text) {
  return text !== null && /^\d+$/u.test(text) ? Number(text) : null;
}

// `card10` comes after `card9`: the card order is numeric, and it is the tie-break of the primary.
function cardNumberOf(name) {
  return Number(name.slice('card'.length));
}

function devicesOf(fsImpl) {
  const cards = namesOf(fsImpl, DRM_ROOT)
    .filter((name) => CARD_NAME.test(name))
    .sort((left, right) => cardNumberOf(left) - cardNumberOf(right));
  return cards.map((card) => {
    const dir = `${DRM_ROOT}/${card}/device`;
    const vendor = VENDOR_IDS[textOf(fsImpl, `${dir}/vendor`) ?? ''] ?? 'unknown';
    const vramBytes = bytesOf(textOf(fsImpl, `${dir}/mem_info_vram_total`));
    const name = textOf(fsImpl, `${dir}/product_name`) ?? textOf(fsImpl, `${dir}/label`);
    return deviceOf(vendor, name, vramBytes);
  });
}

// The device with the most KNOWN memory. A device whose memory could not be read never wins over one
// whose memory was read, and a tie stays with the lower card number, which is the order of `devices`.
function primaryOf(devices) {
  let primary = null;
  for (const device of devices) {
    if (device.vramBytes === null) continue;
    if (primary === null || device.vramBytes > primary.vramBytes) primary = device;
  }
  return primary === null ? devices[0] ?? null : primary;
}

function icdsOf(fsImpl) {
  const found = [];
  for (const dir of ICD_DIRS) {
    const names = namesOf(fsImpl, dir).filter((name) => name.endsWith('.json')).sort();
    for (const name of names) {
      if (!found.includes(name)) found.push(name);
    }
  }
  return found;
}

// The driver is the ICD of the primary vendor's own family. An unknown vendor has no family to match,
// so any ICD at all is taken as its driver: the file system is all this module can read.
function driverOf(vendor, icd) {
  if (icd.length === 0) return false;
  const prefix = DRIVER_PREFIX[vendor];
  return prefix === undefined ? true : icd.some((name) => name.startsWith(prefix));
}

function noteOfLinux(loader, driver) {
  if (loader && driver) return NOTES.ready;
  if (loader) return NOTES.no_driver;
  return driver ? NOTES.no_loader : NOTES.no_both;
}

function onLinux(fsImpl) {
  const devices = devicesOf(fsImpl);
  const primary = primaryOf(devices);
  const vendor = primary === null ? 'unknown' : primary.vendor;
  const loader = LOADER_DIRS.some((dir) => exists(fsImpl, `${dir}/libvulkan.so.1`));
  const icd = icdsOf(fsImpl);
  const driver = driverOf(vendor, icd);
  return answer({
    vendor,
    name: primary === null ? null : primary.name,
    vramBytes: primary === null ? null : primary.vramBytes,
    backend: loader && driver ? 'vulkan' : 'cpu',
    loader,
    driver,
    icd,
    devices,
    note: noteOfLinux(loader, driver),
  });
}

// No sysfs on macOS: the platform decides the backend and the architecture decides the vendor.
function onMacos(arch) {
  return answer({
    vendor: arch === 'arm64' ? 'apple' : 'unknown',
    name: null,
    vramBytes: null,
    backend: 'metal',
    loader: false,
    driver: false,
    icd: [],
    devices: [],
    note: NOTES.metal,
  });
}

// Windows: one existence check. Reading the vendor there means running a program, and this module
// runs none, so the vendor stays unknown and the note says why.
function onWindows(fsImpl, env) {
  const stated = env === null || env === undefined ? undefined : env.SystemRoot;
  const root = typeof stated === 'string' && stated.trim() !== '' ? stated.trim() : WINDOWS_ROOT;
  const loader = exists(fsImpl, path.win32.join(root, 'System32', 'vulkan-1.dll'));
  return answer({
    vendor: 'unknown',
    name: null,
    vramBytes: null,
    backend: loader ? 'vulkan' : 'cpu',
    loader,
    driver: false,
    icd: [],
    devices: [],
    note: loader ? NOTES.windows_loader : NOTES.windows_no_loader,
  });
}

function detectGpu(options) {
  const given = options !== null && typeof options === 'object' ? options : {};
  const fsImpl = given.fs === undefined ? fs : given.fs;
  const platform = typeof given.platform === 'string' ? given.platform : process.platform;
  const arch = typeof given.arch === 'string' ? given.arch : process.arch;
  const env = given.env !== null && typeof given.env === 'object' ? given.env : process.env;
  if (platform === 'linux') return onLinux(fsImpl);
  if (platform === 'darwin') return onMacos(arch);
  if (platform === 'win32') return onWindows(fsImpl, env);
  return answer({
    vendor: 'unknown',
    name: null,
    vramBytes: null,
    backend: 'cpu',
    loader: false,
    driver: false,
    icd: [],
    devices: [],
    note: NOTES.other_platform,
  });
}

// The ONE line the panels draw: the vendor (and the name, when sysfs states one), the memory in GiB
// with one decimal, and the backend. An NVIDIA line says CUDA is not offered, because a person
// reading "NVIDIA" would otherwise expect it. No colour, no escape sequence, one line.
function describeGpu(result) {
  const gpu = result !== null && typeof result === 'object' ? result : {};
  const vendor = typeof VENDOR_LABEL[gpu.vendor] === 'string' ? VENDOR_LABEL[gpu.vendor] : null;
  const name = typeof gpu.name === 'string' && gpu.name.trim() !== '' ? gpu.name.trim() : null;
  const backend = gpu.backend === 'vulkan' || gpu.backend === 'metal' ? gpu.backend : 'cpu';
  const head = vendor !== null
    ? (name === null ? vendor : `${vendor} ${name}`)
    : (name ?? (backend === 'cpu' ? 'GPU not detected' : 'GPU'));
  const parts = [head];
  if (typeof gpu.vramBytes === 'number' && Number.isFinite(gpu.vramBytes) && gpu.vramBytes >= 0) {
    parts.push(`${(gpu.vramBytes / BYTES_IN_GIB).toFixed(1)} GiB`);
  }
  const label = BACKEND_LABEL[backend];
  parts.push(gpu.vendor === 'nvidia' ? `${label} (CUDA not offered)` : label);
  return parts.join(' · ');
}

module.exports = {
  detectGpu,
  describeGpu,
};
