'use strict';
// T13 (S12 — video-generation): the local piper installer.
//
// Contract under test:
// - `lib/video-generation/piper/catalog.ts` is DATA plus pure checks: one row per platform the
//   piper build can actually run on and one row per voice naming both of its files, every entry
//   stating its exact byte size, its SHA-256, the licence it ships under and its source URL, beside
//   the exact redirect hosts that row pins. A digest is either PUBLISHED by the publisher or
//   MEASURED once by this project from a download it inspected, and the row states which in
//   `digestSource`; a measured row also states `measuredOn` and the exact URL it was measured from.
//   A row states a member SET under `piper/`, its archive format, and the exclusions the install
//   drops. `darwin-x64` and `darwin-arm64` are known keys with NO row — the publisher's macOS
//   archives ship no library to load — and refuse in their own sentence.
// - `download.ts` makes ONE `https:` attempt against the host the row's own source names, resumes
//   by appending to the caller's `.partial`, is bounded by the catalog size plus the 2% window,
//   and follows no redirect EXCEPT the bounded hops the row pins by EXACT hostname (at most two).
// - `store.ts` owns one injected INSTALL ROOT (`<agentDir>/video/models`): every path is built
//   inside it through one check, an installed file's byte count is the one on disk, the digest of a
//   download decides whether it is kept, an install is only complete while every member its record
//   declares is still there, and the executable is made runnable explicitly (0755, or by name on
//   Windows).
// - `install.ts` checks the C library of a linux host before any download, verifies the archive
//   digest BEFORE reading the archive, applies the member rules to a gzip tar or to a zip read with
//   Node builtins only, drops the declared exclusions, records the digests and the member set,
//   states the asset, its exact byte count, its licence and whether the digest is published or was
//   measured here, and exposes the T10 probe `isReady(root, voice)`.
//
// Every fixture lives in a scratch OS temp directory outside the worktree and is removed here. No
// request reaches the network, no real tar runs, and no real binary or zip is downloaded: the HTTP
// layer and the tar runner are injected, and both archives are built in this file.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const {
  CATALOG,
  EXCLUSIONS,
  PLATFORMS,
  formatBytes,
  binaryEntryOf,
  isExcluded,
  isSafeMember,
  platformKeyFor,
  platformOf,
  validateCatalog,
  voiceEntryOf,
} = require('../../lib/video-generation/piper/catalog.ts');
const { createDownloadTransport, downloadToFile } = require('../../lib/video-generation/piper/download.ts');
const {
  isInstalled,
  listInstalled,
  prepareExtract,
  promoteTree,
  resolveRoot,
} = require('../../lib/video-generation/piper/store.ts');
const {
  cLibraryState,
  confirmationLine,
  confirmationLines,
  currentPlatform,
  installBinary,
  installVoice,
  isReady,
  voiceInstalled,
} = require('../../lib/video-generation/piper/install.ts');

// Every scratch directory this suite opens lives outside the worktree and is removed here.
const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-piper-')));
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

// --- fixtures --------------------------------------------------------------------------------

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const ARCHIVE_BYTES = Buffer.from('fixture-piper-archive-bytes');
const ZIP_ARCHIVE_BYTES = Buffer.from('fixture-piper-windows-archive-bytes');
const BINARY_BYTES = Buffer.from('fixture-piper-binary-not-a-real-executable');
const MODEL_BYTES = Buffer.from('fixture-voice-model-bytes');
const CONFIG_BYTES = Buffer.from('fixture-voice-config-bytes');

const ARCHIVE_URL = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_x86_64.tar.gz';
const WINDOWS_URL = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip';
const MODEL_URL = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx';
const CONFIG_URL = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json';
const ARCHIVE_NAME = 'piper_linux_x86_64.tar.gz';
const WINDOWS_ASSET = 'piper_windows_amd64.zip';
const VOICE_ID = 'en_US-lessac-medium';
const MODEL_NAME = `${VOICE_ID}.onnx`;
const CONFIG_NAME = `${VOICE_ID}.onnx.json`;

/** The five real symlinks of the linux archives, relative and pinned to another member. */
const LINUX_LINKS = Object.freeze([
  ['piper/libpiper_phonemize.so', 'libpiper_phonemize.so.1'],
  ['piper/libpiper_phonemize.so.1', 'libpiper_phonemize.so.1.2.0'],
  ['piper/libespeak-ng.so', 'libespeak-ng.so.1'],
  ['piper/libespeak-ng.so.1', 'libespeak-ng.so.1.52.0.1'],
  ['piper/libonnxruntime.so', 'libonnxruntime.so.1.14.1'],
]);

/** The REQUIRED members a linux row names: what must exist after extraction. */
const LINUX_REQUIRED = Object.freeze([
  'piper/piper',
  'piper/espeak-ng',
  'piper/piper_phonemize',
  'piper/libonnxruntime.so.1.14.1',
  'piper/libespeak-ng.so.1.52.0.1',
  'piper/libpiper_phonemize.so.1.2.0',
  'piper/libtashkeel_model.ort',
  // The data tree is required as the directory itself; a trailing separator reads as that
  // directory, which is how tar lists it. Its hundreds of files are extracted, not declared.
  'piper/espeak-ng-data/',
]);

/** The REQUIRED members a Windows row names: the `.exe`, its `.dll`s and its data tree. */
const WINDOWS_REQUIRED = Object.freeze([
  'piper/piper.exe',
  'piper/espeak-ng.dll',
  'piper/onnxruntime.dll',
  'piper/onnxruntime_providers_shared.dll',
  'piper/piper_phonemize.dll',
  'piper/libtashkeel_model.ort',
  'piper/espeak-ng-data/',
]);

/** Data-tree members the required list does NOT name, which extraction must still install. */
const LINUX_DATA_FILES = Object.freeze([
  'piper/espeak-ng-data/phondata',
  'piper/espeak-ng-data/ms_dict',
  'piper/espeak-ng-data/vi_dict',
  'piper/espeak-ng-data/voices/!v/robosoft2',
]);

/** The caller's INSTALL ROOT: `<agentDir>/video/models`, injected and never chosen by the module. */
function modelsRoot(parent) {
  return path.join(parent, 'agent', 'video', 'models');
}

const GITHUB_ASSET_HOSTS = ['objects.githubusercontent.com', 'release-assets.githubusercontent.com'];

function binaryRow(overrides = {}) {
  return {
    platform: 'linux-x64',
    asset: ARCHIVE_NAME,
    format: 'tar.gz',
    requiredMembers: [...LINUX_REQUIRED],
    binary: 'piper',
    licence: 'MIT',
    sizeBytes: ARCHIVE_BYTES.length,
    sha256: sha256(ARCHIVE_BYTES),
    digestSource: 'measured',
    measuredOn: '2026-12-05',
    source: ARCHIVE_URL,
    redirectHosts: [...GITHUB_ASSET_HOSTS],
    ...overrides,
  };
}

function voiceRow(overrides = {}) {
  return {
    id: VOICE_ID,
    label: 'Lessac (medium, en_US)',
    language: 'en_US',
    licence: 'MIT',
    files: [
      {
        kind: 'model',
        name: MODEL_NAME,
        sizeBytes: MODEL_BYTES.length,
        sha256: sha256(MODEL_BYTES),
        digestSource: 'published',
        source: MODEL_URL,
        redirectHosts: ['cdn-lfs-us-1.hf.co'],
      },
      {
        kind: 'config',
        name: CONFIG_NAME,
        sizeBytes: CONFIG_BYTES.length,
        sha256: sha256(CONFIG_BYTES),
        digestSource: 'measured',
        measuredOn: '2026-12-05',
        source: CONFIG_URL,
        redirectHosts: ['cdn-lfs-us-1.hf.co'],
      },
    ],
    ...overrides,
  };
}

/** A fixture catalog: the shipped schema with one pinned binary row and one pinned voice. */
function fixtureCatalog(overrides: any = {}) {
  const binaries = {};
  for (const platform of PLATFORMS) binaries[platform] = [];
  binaries['linux-x64'] = [binaryRow(overrides.binary)];
  return { binaries, voices: overrides.voices === undefined ? [voiceRow()] : overrides.voices };
}

// --- the fixture archives --------------------------------------------------------------------

/**
 * The tar laid out as the real one is: one top-level `piper/`, the required members, a nested data
 * tree that includes espeak-ng's own `!v` voice directory, the five relative symlinks, and whatever
 * trees the catalog drops. Each entry is `{ name, type: 'file'|'dir'|'link', bytes?, target?, line? }`.
 */
function linuxArchiveEntries(extra = []) {
  const entries: any[] = [
    { name: 'piper', type: 'dir' },
    { name: 'piper/espeak-ng-data', type: 'dir' },
    { name: 'piper/espeak-ng-data/voices', type: 'dir' },
    { name: 'piper/espeak-ng-data/voices/!v', type: 'dir' },
  ];
  for (const name of LINUX_REQUIRED) {
    if (name === 'piper/espeak-ng-data/') continue;
    entries.push({
      name,
      type: 'file',
      bytes: name === 'piper/piper' ? BINARY_BYTES : Buffer.from(`lib:${name}`),
      mode: 0o644,
    });
  }
  for (const name of LINUX_DATA_FILES) {
    entries.push({ name, type: 'file', bytes: Buffer.from(`data:${name}`) });
  }
  for (const [name, target] of LINUX_LINKS) entries.push({ name, type: 'link', target });
  return [...entries, ...extra];
}

// A tiny CRC-32, so the zip fixture this suite builds is a real zip and not just a shape.
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * A real zip: a local header per entry, a central directory, and the End Of Central Directory.
 * `data` is deflated for method 8 and stored for method 0; `declaredSize` and `method` can be lied
 * about on purpose, so a suite can prove the reader checks them.
 */
function zipBuild(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const data = entry.data === undefined ? Buffer.alloc(0) : entry.data;
    const method = entry.method === undefined ? 8 : entry.method;
    const payload = method === 8 ? zlib.deflateRawSync(data) : Buffer.from(data);
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const declared = entry.declaredSize === undefined ? data.length : entry.declaredSize;
    const mode = entry.mode === undefined ? 0o100644 : entry.mode;
    const checksum = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    const localOffset = offset;
    locals.push(local, nameBytes, payload);
    offset += local.length + nameBytes.length + payload.length;

    const meta = Buffer.alloc(46);
    meta.writeUInt32LE(0x02014b50, 0);
    meta.writeUInt16LE(0x0314, 4);
    meta.writeUInt16LE(20, 6);
    meta.writeUInt16LE(0, 8);
    meta.writeUInt16LE(method, 10);
    meta.writeUInt16LE(0, 12);
    meta.writeUInt16LE(0, 14);
    meta.writeUInt32LE(checksum, 16);
    meta.writeUInt32LE(payload.length, 20);
    meta.writeUInt32LE(declared, 24);
    meta.writeUInt16LE(nameBytes.length, 28);
    meta.writeUInt16LE(0, 30);
    meta.writeUInt16LE(0, 32);
    meta.writeUInt16LE(0, 34);
    meta.writeUInt16LE(0, 36);
    meta.writeUInt32LE((mode << 16) >>> 0, 38);
    meta.writeUInt32LE(localOffset, 42);
    central.push(meta, nameBytes);
  }
  const localBuffer = Buffer.concat(locals);
  const centralBuffer = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(localBuffer.length, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([localBuffer, centralBuffer, eocd]);
}

/** The Windows zip as the publisher lays it out, plus anything a suite wants to prove is refused. */
function windowsZipEntries(extra = []) {
  const entries = [
    { name: 'piper/', data: Buffer.alloc(0), method: 0, mode: 0o040755 },
    { name: 'piper/espeak-ng-data/', data: Buffer.alloc(0), method: 0, mode: 0o040755 },
    { name: 'piper/piper.exe', data: BINARY_BYTES, mode: 0o100755 },
    { name: 'piper/espeak-ng.dll', data: Buffer.from('dll:espeak-ng') },
    { name: 'piper/onnxruntime.dll', data: Buffer.from('dll:onnxruntime') },
    { name: 'piper/onnxruntime_providers_shared.dll', data: Buffer.from('dll:providers') },
    { name: 'piper/piper_phonemize.dll', data: Buffer.from('dll:phonemize') },
    { name: 'piper/libtashkeel_model.ort', data: Buffer.from('ort:tashkeel') },
    { name: 'piper/espeak-ng-data/phondata', data: Buffer.from('phondata'), method: 0 },
    { name: 'piper/pkgconfig/piper.pc', data: Buffer.from('prefix=/usr') },
  ];
  return [...entries, ...extra];
}

const ZIP_BYTES = zipBuild(windowsZipEntries());

function windowsRow(overrides = {}) {
  return {
    platform: 'win32-x64',
    asset: WINDOWS_ASSET,
    format: 'zip',
    requiredMembers: [...WINDOWS_REQUIRED],
    binary: 'piper.exe',
    licence: 'MIT',
    sizeBytes: ZIP_BYTES.length,
    sha256: sha256(ZIP_BYTES),
    digestSource: 'measured',
    measuredOn: '2026-12-05',
    source: WINDOWS_URL,
    redirectHosts: [...GITHUB_ASSET_HOSTS],
    ...overrides,
  };
}

/** A catalog with the linux tar row and the Windows zip row both pinned. */
function windowsCatalog(overrides: any = {}) {
  const catalog = fixtureCatalog(overrides);
  catalog.binaries['win32-x64'] = [windowsRow(overrides.windows)];
  return catalog;
}

// --- the injected HTTP layer -----------------------------------------------------------------

function headerBag(headers) {
  const map = new Map();
  for (const [name, value] of Object.entries(headers || {})) map.set(name.toLowerCase(), String(value));
  return {
    get(name) {
      const key = String(name).toLowerCase();
      return map.has(key) ? map.get(key) : null;
    },
  };
}

function bodyOf(chunks, hangAt = -1) {
  let index = 0;
  return {
    getReader() {
      return {
        read() {
          if (index === hangAt) return new Promise(() => {});
          if (index >= chunks.length) return Promise.resolve({ done: true, value: undefined });
          const value = chunks[index];
          index += 1;
          return Promise.resolve({ done: false, value });
        },
        cancel() {
          return Promise.resolve();
        },
      };
    },
  };
}

function responseOf(options: any = {}) {
  return {
    status: options.status === undefined ? 200 : options.status,
    redirected: options.redirected === true,
    headers: headerBag(options.headers),
    body: bodyOf(options.chunks || [], options.hangAt === undefined ? -1 : options.hangAt),
  };
}

function fakeFetch(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return answer(calls.length - 1, url, init);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

/** Serve one URL map; anything else is a test bug and answers 404. */
function server(urls) {
  return fakeFetch((index, url) => {
    const answer = urls[url];
    if (answer === undefined) return responseOf({ status: 404 });
    if (typeof answer === 'function') return answer(index, url);
    return responseOf(answer);
  });
}

// --- the injected tar runner -----------------------------------------------------------------

/** One `-tvf` line for an archive entry, in tar's own verbose shape. */
function lineOf(entry) {
  if (entry.line !== undefined) return entry.line;
  const name = entry.name + (entry.type === 'dir' ? '/' : '');
  if (entry.type === 'dir') return `drwxr-xr-x 0/0 0 2023-11-14 19:05 ${name}`;
  if (entry.type === 'link') return `lrwxrwxrwx 0/0 0 2023-11-14 19:05 ${name} -> ${entry.target}`;
  const size = entry.bytes === undefined ? 1 : entry.bytes.length;
  return `-rw-r--r-- 0/0 ${size} 2023-11-14 19:05 ${name}`;
}

/**
 * The tar runner: it answers `-tf` and `-tvf` from the plan and materializes exactly the members the
 * extraction argv names. Every file is written 0644, so a suite can prove the install sets the
 * executable bit itself rather than inheriting it from the archive.
 */
function fakeTar(plan: any = {}) {
  const entries = plan.entries === undefined ? linuxArchiveEntries() : plan.entries;
  const calls = [];
  const names = plan.names === undefined ? entries.map((entry) => entry.name + (entry.type === 'dir' ? '/' : '')) : plan.names;
  const lines = plan.lines === undefined ? entries.map(lineOf) : plan.lines;
  const asText = (list) => (list.length === 0 ? '' : `${list.join('\n')}\n`);
  const run = async (args, options) => {
    if (!Array.isArray(args)) throw new Error('the tar runner is always handed an argv array');
    calls.push({ args: [...args], options });
    const operation = args[0];
    if (operation === '-tf') return { stdout: asText(names), stderr: '' };
    if (operation === '-tvf') return { stdout: asText(lines), stderr: '' };
    if (operation === '-xf') {
      const dest = args[args.indexOf('-C') + 1];
      const separator = args.indexOf('--');
      const requested = args.slice(separator + 1);
      const byName = new Map<any, any>(entries.map((entry) => [entry.name, entry]));
      for (const name of requested) {
        const entry = byName.get(name.replace(/\/+$/, ''));
        if (entry === undefined) throw new Error(`the fixture archive holds no member ${name}`);
        const target = path.join(dest, entry.name);
        if (entry.type === 'dir') {
          fs.mkdirSync(target, { recursive: true, mode: 0o755 });
        } else if (entry.type === 'link') {
          fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
          fs.symlinkSync(entry.target, target);
        } else {
          fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
          fs.writeFileSync(target, entry.bytes === undefined ? Buffer.from(`fixture:${entry.name}`) : entry.bytes, { mode: 0o644 });
        }
      }
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected tar argv: ${args.join(' ')}`);
  };
  run.calls = calls;
  return run;
}

/** The refusal this slice states, asserted by code and by the whole sentence. */
function refusal(code, message?) {
  return (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.code, code);
    if (message !== undefined) assert.equal(error.message, message);
    return true;
  };
}

const platformSentence = 'Unsupported platform: piper installs only on linux-x64, linux-armv7l, linux-arm64, darwin-x64, darwin-arm64 and win32-x64.';
const macosSentence = 'The publisher\'s macOS piper archive ships no libraries, so no macOS binary is pinned and nothing was downloaded; the local voice stays unavailable on macOS.';
const muslSentence = 'The local piper binary needs the glibc C library and this host does not have it, so nothing was downloaded; this check is about the C library, not the distribution.';
const pathUnsafeSentence = (asset) => `Refused: the piper archive ${asset} holds an absolute path, a parent segment, a backslash path or a member outside piper/, so nothing was extracted.`;
const typeUnsafeSentence = (asset) => `Refused: the piper archive ${asset} holds a member that is not a directory, a regular file or a relative link to another member of the same archive, so nothing was extracted.`;
const zipMethodSentence = (asset) => `Refused: the piper archive ${asset} holds an entry this install cannot read, because only a stored or a deflated zip entry is supported; nothing was extracted.`;
const zipSizeSentence = (asset) => `Refused: the piper archive ${asset} holds an entry whose size disagrees with the size it declares, so nothing was extracted.`;
const zipTypeSentence = (asset) => `Refused: the piper archive ${asset} holds an entry that is not a regular file or a directory, so nothing was extracted.`;

/** The URLs the offered install path needs, all answering the catalog's own bytes. */
function archiveUrls(overrides = {}) {
  return { [ARCHIVE_URL]: { chunks: [ARCHIVE_BYTES], headers: { 'content-length': String(ARCHIVE_BYTES.length) } }, ...overrides };
}

function windowsUrls(bytes, overrides = {}) {
  return { [WINDOWS_URL]: { chunks: [bytes], headers: { 'content-length': String(bytes.length) } }, ...overrides };
}

function voiceUrls(overrides = {}) {
  return {
    [MODEL_URL]: { chunks: [MODEL_BYTES], headers: { 'content-length': String(MODEL_BYTES.length) } },
    [CONFIG_URL]: { chunks: [CONFIG_BYTES], headers: { 'content-length': String(CONFIG_BYTES.length) } },
    ...overrides,
  };
}

// --- the catalog -----------------------------------------------------------------------------

describe('the piper catalog', () => {
  test('pins every installable platform and leaves the two macOS keys without a row', () => {
    assert.deepEqual([...PLATFORMS], ['linux-x64', 'linux-armv7l', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64']);
    assert.deepEqual(Object.keys(CATALOG.binaries), [...PLATFORMS]);
    assert.equal(validateCatalog(CATALOG), null);
    // The publisher's macOS archives hold no library, so they are known keys with no row.
    assert.deepEqual(CATALOG.binaries['darwin-x64'], []);
    assert.deepEqual(CATALOG.binaries['darwin-arm64'], []);

    // The publisher's `size` field AND the byte length measured here agree on every figure below,
    // and the digest is the one this project computed from the file that URL served.
    const facts = [
      ['linux-x64', 'piper_linux_x86_64.tar.gz', 'tar.gz', 'piper', 26460462, 'a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992'],
      ['linux-armv7l', 'piper_linux_armv7l.tar.gz', 'tar.gz', 'piper', 25445955, 'c6946fcd57c705ed1d4666ea880f80ba0bbbd14de62ecbdd13460baf3bac8e37'],
      ['linux-arm64', 'piper_linux_aarch64.tar.gz', 'tar.gz', 'piper', 26004717, 'fea0fd2d87c54dbc7078d0f878289f404bd4d6eea6e7444a77835d1537ab88eb'],
      ['win32-x64', 'piper_windows_amd64.zip', 'zip', 'piper.exe', 22477236, 'f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea'],
    ];
    for (const [platform, asset, format, binary, sizeBytes, digest] of facts) {
      const row = binaryEntryOf(platform, CATALOG);
      assert.equal(row.platform, platform);
      assert.equal(row.asset, asset);
      assert.equal(row.format, format);
      assert.equal(row.binary, binary);
      assert.equal(row.sizeBytes, sizeBytes);
      assert.equal(row.sha256, digest);
      assert.equal(row.licence, 'MIT');
      assert.equal(row.digestSource, 'measured');
      assert.equal(row.measuredOn, '2026-12-05');
      assert.equal(row.source, `https://github.com/rhasspy/piper/releases/download/2023.11.14-2/${asset}`);
      assert.deepEqual(row.redirectHosts, GITHUB_ASSET_HOSTS);
      // Every required member lives under `piper/`, and the data tree is required as the directory.
      assert.ok(row.requiredMembers.includes('piper/espeak-ng-data/'));
      assert.ok(row.requiredMembers.includes(`piper/${binary}`));
      for (const member of row.requiredMembers) assert.match(member, /^piper\//);
    }
    const linux = binaryEntryOf('linux-x64', CATALOG);
    assert.ok(linux.requiredMembers.includes('piper/libonnxruntime.so.1.14.1'));
    assert.ok(linux.requiredMembers.includes('piper/libtashkeel_model.ort'));
    // The data tree's hundreds of files are the publisher's: the required list names the directory
    // and never enumerates them.
    assert.equal(linux.requiredMembers.some((member) => member.startsWith('piper/espeak-ng-data/voices/')), false);
    assert.equal(linux.requiredMembers.length, 8);
    const windows = binaryEntryOf('win32-x64', CATALOG);
    assert.ok(windows.requiredMembers.includes('piper/onnxruntime_providers_shared.dll'));
    assert.ok(windows.requiredMembers.includes('piper/piper_phonemize.dll'));
    assert.equal(windows.requiredMembers.some((member) => member.endsWith('.so') || member.endsWith('.dylib')), false);
  });

  test('pins the three voices, the model published and the config measured here', () => {
    const base = 'https://huggingface.co/rhasspy/piper-voices/resolve/main';
    const facts = [
      ['es_AR-daniela-high', 'es/es_AR/daniela/high', 114199011, '7ceb1fc0dab349418c5b54a639ae9ee595212d7c9ea422220d8419163d5cc985', 7248, 'aedbf69647e1d754c62ecf8e0366ca5f16af3e768e3c6b5329af6eb6bde3852b'],
      ['en_US-lessac-medium', 'en/en_US/lessac/medium', 63201294, '5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f', 4885, 'efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0'],
      ['en_US-amy-medium', 'en/en_US/amy/medium', 63221984, 'cf9ccdec59f05adee47173f6fb4d89e8b0c5f30c178748d2572fe4efd1d2724c', 6289, '27490c2197e3e7b566b051fc0b1dae21200e72b44c209731419effdbbe0789e5'],
    ];
    assert.equal(CATALOG.voices.length, 3);
    for (const [id, dirPath, modelBytes, modelDigest, configBytes, configDigest] of facts) {
      const row = voiceEntryOf(id, CATALOG);
      assert.equal(row.licence, 'MIT');
      assert.equal(row.files.length, 2);
      const model = row.files.find((file) => file.kind === 'model');
      const config = row.files.find((file) => file.kind === 'config');
      assert.equal(model.name, `${id}.onnx`);
      assert.equal(model.sizeBytes, modelBytes);
      assert.equal(model.sha256, modelDigest);
      // Hugging Face states `lfs.oid` — a real SHA-256 — for a model object.
      assert.equal(model.digestSource, 'published');
      assert.equal(model.measuredOn, undefined);
      assert.equal(model.source, `${base}/${dirPath}/${id}.onnx`);
      assert.equal(config.name, `${id}.onnx.json`);
      assert.equal(config.sizeBytes, configBytes);
      assert.equal(config.sha256, configDigest);
      // The Hub states only a git SHA-1 for the config, so its digest is one this project measured.
      assert.equal(config.digestSource, 'measured');
      assert.equal(config.measuredOn, '2026-12-05');
      assert.equal(config.source, `${base}/${dirPath}/${id}.onnx.json`);
    }
    for (const voice of CATALOG.voices) {
      for (const file of voice.files) {
        assert.ok(file.redirectHosts.includes('cdn-lfs.hf.co'));
        assert.ok(file.redirectHosts.every((host) => host === host.toLowerCase() && host.includes('.')));
      }
    }
  });

  test('declares the extraction exclusions as catalog data', () => {
    assert.deepEqual(EXCLUSIONS.map((rule) => rule.value), ['piper/pkgconfig', '.dSYM']);
    assert.equal(isExcluded('piper/pkgconfig'), true);
    assert.equal(isExcluded('piper/pkgconfig/piper.pc'), true);
    assert.equal(isExcluded('piper/libonnxruntime.1.14.1.dylib.dSYM/Contents/Info.plist'), true);
    assert.equal(isExcluded('piper/libonnxruntime.1.14.1.dylib'), false);
    assert.equal(isExcluded('piper/espeak-ng-data/phondata'), false);
    assert.equal(isExcluded('piper/piper'), false);
  });

  test('refuses an unsupported platform and a macOS one with their own sentences', () => {
    assert.throws(() => platformOf('linux-ia32'), refusal('platform_unsupported', platformSentence));
    // A macOS key is supported: what it gets is the truth about the publisher, not "unsupported".
    assert.throws(() => binaryEntryOf('darwin-arm64', CATALOG), refusal('binary_macos_libraries_missing', macosSentence));
    assert.throws(() => binaryEntryOf('darwin-x64', CATALOG), refusal('binary_macos_libraries_missing', macosSentence));
    assert.throws(
      () => voiceEntryOf('xx_XX-nobody-low', CATALOG),
      refusal('voice_unknown', 'The piper catalog has no voice with that id.'),
    );
  });

  test('maps the host platform to the catalog key and nothing else', () => {
    assert.equal(platformKeyFor('linux', 'x64'), 'linux-x64');
    assert.equal(platformKeyFor('linux', 'arm'), 'linux-armv7l');
    assert.equal(platformKeyFor('linux', 'arm64'), 'linux-arm64');
    assert.equal(platformKeyFor('darwin', 'x64'), 'darwin-x64');
    assert.equal(platformKeyFor('darwin', 'arm64'), 'darwin-arm64');
    assert.equal(platformKeyFor('win32', 'x64'), 'win32-x64');
    assert.equal(platformKeyFor('win32', 'arm64'), null);
    assert.equal(platformKeyFor('freebsd', 'x64'), null);
    assert.equal(platformKeyFor('linux', 'ia32'), null);
    const here = currentPlatform();
    assert.ok(here === null || PLATFORMS.includes(here));
  });

  test('names the first field a fixture entry fails, digest provenance and members included', () => {
    const catalog = fixtureCatalog();
    assert.equal(validateCatalog(catalog), null);

    const noDigest = fixtureCatalog();
    delete noDigest.binaries['linux-x64'][0].sha256;
    assert.match(String(validateCatalog(noDigest)), /states no sha256\.$/);

    const shortDigest = fixtureCatalog();
    shortDigest.binaries['linux-x64'][0].sha256 = 'a50cb45f';
    assert.match(String(validateCatalog(shortDigest)), /states an invalid sha256\.$/);

    const upperDigest = fixtureCatalog();
    upperDigest.voices[0].files[0].sha256 = sha256(MODEL_BYTES).toUpperCase();
    assert.match(String(validateCatalog(upperDigest)), /states an invalid sha256\.$/);

    const guessed = fixtureCatalog();
    guessed.binaries['linux-x64'][0].digestSource = 'guessed';
    assert.match(String(validateCatalog(guessed)), /states an invalid digestSource\.$/);

    // A measured digest is only a pin when it says when it was measured.
    const undated = fixtureCatalog();
    delete undated.binaries['linux-x64'][0].measuredOn;
    assert.match(String(validateCatalog(undated)), /states no measuredOn\.$/);

    const badDate = fixtureCatalog();
    badDate.voices[0].files[1].measuredOn = '05-12-2026';
    assert.match(String(validateCatalog(badDate)), /states an invalid measuredOn\.$/);

    // A published digest never carries a measurement date of ours.
    const mislabelled = fixtureCatalog();
    mislabelled.voices[0].files[0].measuredOn = '2026-12-05';
    assert.match(String(validateCatalog(mislabelled)), /states a measuredOn with a published digest\.$/);

    const noFormat = fixtureCatalog();
    delete noFormat.binaries['linux-x64'][0].format;
    assert.match(String(validateCatalog(noFormat)), /states no format\.$/);

    const badFormat = fixtureCatalog();
    badFormat.binaries['linux-x64'][0].format = 'rar';
    assert.match(String(validateCatalog(badFormat)), /states an invalid format\.$/);

    const noMembers = fixtureCatalog();
    delete noMembers.binaries['linux-x64'][0].requiredMembers;
    assert.match(String(validateCatalog(noMembers)), /states no required member list\.$/);

    const absoluteMember = fixtureCatalog();
    absoluteMember.binaries['linux-x64'][0].requiredMembers = ['/piper/piper'];
    assert.match(String(validateCatalog(absoluteMember)), /states an invalid required member list\.$/);

    const escapingMember = fixtureCatalog();
    escapingMember.binaries['linux-x64'][0].requiredMembers = ['piper/../piper'];
    assert.match(String(validateCatalog(escapingMember)), /states an invalid required member list\.$/);

    const dotMember = fixtureCatalog();
    dotMember.binaries['linux-x64'][0].requiredMembers = ['piper/./piper'];
    assert.match(String(validateCatalog(dotMember)), /states an invalid required member list\.$/);

    const outsideMember = fixtureCatalog();
    outsideMember.binaries['linux-x64'][0].requiredMembers = ['bin/piper'];
    assert.match(String(validateCatalog(outsideMember)), /states an invalid required member list\.$/);

    const binaryUnlisted = fixtureCatalog();
    binaryUnlisted.binaries['linux-x64'][0].requiredMembers = ['piper/espeak-ng-data/'];
    assert.match(String(validateCatalog(binaryUnlisted)), /does not declare its binary as a required member\.$/);

    const noLicence = fixtureCatalog();
    delete noLicence.voices[0].licence;
    assert.match(String(validateCatalog(noLicence)), /voice en_US-lessac-medium states no licence\.$/);

    const roundedSize = fixtureCatalog();
    roundedSize.voices[0].files[0].sizeBytes = 63.2;
    assert.match(String(validateCatalog(roundedSize)), /states an invalid sizeBytes\.$/);

    const httpSource = fixtureCatalog();
    httpSource.voices[0].files[1].source = 'http://huggingface.co/x.onnx.json';
    assert.match(String(validateCatalog(httpSource)), /states an invalid source\.$/);

    const duplicated = fixtureCatalog();
    duplicated.voices[0].files[1].name = MODEL_NAME;
    assert.match(String(validateCatalog(duplicated)), /names en_US-lessac-medium\.onnx twice\.$/);

    const halfVoice = fixtureCatalog();
    halfVoice.voices[0].files = [halfVoice.voices[0].files[0]];
    assert.match(String(validateCatalog(halfVoice)), /pins no config file\.$/);
  });

  test('states the pre-install confirmation from the row, measured or published', () => {
    // T12 (S20): the shared formatter states the name and the size once, then the total, the licence
    // and whose digest it is — never the same licence or digest wording twice.
    const measured = binaryRow();
    assert.deepEqual(confirmationLines(measured), [
      `Download: ${ARCHIVE_NAME}, ${ARCHIVE_BYTES.length} bytes`,
      `Total: ${ARCHIVE_BYTES.length} bytes`,
      'Licence: MIT',
      `Digest: sha256 measured by this project on 2026-12-05, not published by the publisher, ${ARCHIVE_NAME}`,
    ]);
    const published = binaryRow({ digestSource: 'published', measuredOn: undefined });
    assert.deepEqual(confirmationLines(published), [
      `Download: ${ARCHIVE_NAME}, ${ARCHIVE_BYTES.length} bytes`,
      `Total: ${ARCHIVE_BYTES.length} bytes`,
      'Licence: MIT',
      `Digest: sha256 published by the publisher, ${ARCHIVE_NAME}`,
    ]);
  });

  test('judges a member name by structure, not by the publisher\'s charset', () => {
    // espeak-ng's data tree carries `!`, `+`, spaces and accents, and the archive's own listing is
    // the authority on them: only structure is refused.
    const accepted = [
      'piper/',
      'piper/piper',
      'piper/espeak-ng-data/',
      'piper/espeak-ng-data/voices/!v/robosoft2',
      'piper/espeak-ng-data/a+b',
      'piper/espeak-ng-data/a b',
      'piper/espeak-ng-data/café',
      'piper/espeak-ng-data/ñandú',
    ];
    for (const name of accepted) assert.equal(isSafeMember(name), true, name);
    const refused = [
      '',
      'piper',
      'other/piper',
      '/piper/piper',
      'piper/a/../b',
      'piper/../b',
      // A `.` segment is REFUSED, not normalized away: the name the archive states is the name used.
      'piper/a/./b',
      'piper\\a',
      'piper/a\\b',
      'piper/\u0000x',
      'piper/a\tb',
    ];
    for (const name of refused) assert.equal(isSafeMember(name), false, JSON.stringify(name));
  });

  test('reads one row by id and by platform, and formats bytes as a person reads them', () => {
    const catalog = fixtureCatalog();
    assert.equal(binaryEntryOf('linux-x64', catalog).asset, ARCHIVE_NAME);
    assert.equal(voiceEntryOf(VOICE_ID, catalog).files[0].name, MODEL_NAME);
    assert.equal(formatBytes(ARCHIVE_BYTES.length), `${ARCHIVE_BYTES.length} B`);
    assert.equal(formatBytes(26460462), '26.46 MB');
    assert.equal(formatBytes(0), 'unknown');
  });
});

// --- the host: platform pair and C library ---------------------------------------------------

describe('the piper host checks', () => {
  test('reads the C library from the report, and from the musl loader only when it must', () => {
    const glibc = cLibraryState({ report: () => ({ header: { glibcVersionRuntime: '2.36' } }) });
    assert.equal(glibc, 'glibc');
    const musl = cLibraryState({ report: () => ({ header: { glibcVersionRuntime: undefined } }) });
    assert.equal(musl, 'musl');
    // The report cannot answer: the musl loader decides, and its absence is not a guess of musl.
    const loader = cLibraryState({
      report: () => null,
      exists: (target) => target === '/lib/ld-musl-x86_64.so.1',
    });
    assert.equal(loader, 'musl');
    const unknown = cLibraryState({ report: () => null, exists: () => false });
    assert.equal(unknown, 'unknown');
    const threw = cLibraryState({
      report: () => {
        throw new Error('no report');
      },
      exists: () => false,
    });
    assert.equal(threw, 'unknown');
  });

  test('refuses a musl host before a download, naming the C library', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const fetchImpl = server({});
    await assert.rejects(
      () => installBinary({
        root,
        platform: 'linux-x64',
        hostPlatform: 'linux',
        catalog: fixtureCatalog(),
        fetchImpl,
        report: () => ({ header: {} }),
      }),
      refusal('musl_unsupported', muslSentence),
    );
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(fs.existsSync(root), false);
  });

  test('proceeds when the C library check cannot answer, and on a host that is not linux', async () => {
    // The report and the loader both answer nothing: the download speaks, so the digest decides.
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const fetchImpl = server({
      [ARCHIVE_URL]: { chunks: [Buffer.alloc(ARCHIVE_BYTES.length, 0x7a)] },
    });
    await assert.rejects(
      () => installBinary({
        root,
        platform: 'linux-x64',
        hostPlatform: 'linux',
        catalog: fixtureCatalog(),
        fetchImpl,
        report: () => null,
        exists: () => false,
      }),
      refusal('install_digest_mismatch'),
    );
    assert.equal(fetchImpl.calls.length, 1, 'the unknown answer did not refuse the download');

    // A macOS host is not asked about glibc at all.
    const second = modelsRoot(scratchDir());
    await installBinary({
      root: second,
      platform: 'linux-x64',
      hostPlatform: 'darwin',
      catalog: fixtureCatalog(),
      fetchImpl: server(archiveUrls()),
      run: fakeTar(),
      report: () => ({ header: {} }),
    });
    assert.ok(isInstalled(second, { platform: 'linux-x64' }) !== null);
  });

  test('refuses a macOS host in its own sentence before asking for anything', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const fetchImpl = server({});
    for (const platform of ['darwin-x64', 'darwin-arm64']) {
      await assert.rejects(
        () => installBinary({ root, platform, catalog: CATALOG, fetchImpl }),
        refusal('binary_macos_libraries_missing', macosSentence),
      );
    }
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(fs.existsSync(root), false);
    assert.equal(isReady(root, VOICE_ID, { platform: 'darwin-arm64', catalog: CATALOG }), false);
  });
});

// --- the transport ---------------------------------------------------------------------------

describe('the piper download transport', () => {
  const target = () => path.join(scratchDir(), 'download.partial');

  const request = (overrides = {}) => ({
    url: ARCHIVE_URL,
    expectedHost: 'github.com',
    expectedBytes: ARCHIVE_BYTES.length,
    redirectHosts: [...GITHUB_ASSET_HOSTS],
    target: target(),
    ...overrides,
  });

  test('fetches only https and only the host the catalog row names', async () => {
    const fetchImpl = server({});
    await assert.rejects(
      () => downloadToFile(request({ url: 'http://github.com/a.tar.gz', fetchImpl })),
      refusal('scheme_refused', 'Refused: that piper source is not an https URL.'),
    );
    await assert.rejects(
      () => downloadToFile(request({ url: 'https://evil.test/a.tar.gz', fetchImpl })),
      refusal('host_refused', 'Refused: that piper source is not the host the catalog names.'),
    );
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('the transport takes the host from the row, not from the request', async () => {
    const catalog = fixtureCatalog();
    const fetchImpl = server(archiveUrls());
    const transport = createDownloadTransport({ fetchImpl, catalog });
    const partial = target();
    await assert.rejects(
      () => transport({ name: ARCHIVE_NAME, source: 'https://evil.test/a.tar.gz', target: partial }),
      refusal('host_refused', 'Refused: that piper source is not the host the catalog names.'),
    );
    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(fs.existsSync(partial), false);
  });

  test('resumes from the partial the caller owns and appends the rest', async () => {
    const partial = target();
    const head = ARCHIVE_BYTES.subarray(0, 5);
    const tail = ARCHIVE_BYTES.subarray(5);
    fs.writeFileSync(partial, head);
    const fetchImpl = fakeFetch((index, url, init) => {
      assert.equal(init.headers.range, `bytes=${head.length}-`);
      assert.equal(init.redirect, 'manual');
      return responseOf({ status: 206, chunks: [tail], headers: { 'content-length': String(tail.length) } });
    });
    const result = await downloadToFile(request({ fetchImpl, target: partial }));
    assert.deepEqual(result, { bytes: ARCHIVE_BYTES.length });
    assert.deepEqual(fs.readFileSync(partial), ARCHIVE_BYTES);
    assert.equal(fetchImpl.calls.length, 1);
  });

  test('refuses a 200 answering a Range request and appends nothing', async () => {
    const partial = target();
    fs.writeFileSync(partial, ARCHIVE_BYTES.subarray(0, 5));
    const fetchImpl = server({
      [ARCHIVE_URL]: { status: 200, chunks: [ARCHIVE_BYTES], headers: { 'content-length': String(ARCHIVE_BYTES.length) } },
    });
    await assert.rejects(
      () => downloadToFile(request({ fetchImpl, target: partial })),
      refusal('resume_refused', 'The source did not resume the partial download, so nothing was written.'),
    );
    assert.deepEqual(fs.readFileSync(partial), ARCHIVE_BYTES.subarray(0, 5));
  });

  test('is bounded by the catalog size plus the 2% window', async () => {
    const fetchImpl = server({});
    await assert.rejects(
      () => downloadToFile(request({ fetchImpl, expectedBytes: 0 })),
      refusal('size_unknown'),
    );
    const declared = fakeFetch(() => responseOf({
      status: 200,
      chunks: [],
      headers: { 'content-length': String(ARCHIVE_BYTES.length + 4096) },
    }));
    const partial = target();
    await assert.rejects(
      () => downloadToFile(request({ fetchImpl: declared, target: partial })),
      refusal('declared_too_large', 'The piper source declares more bytes than the catalog states; nothing was downloaded.'),
    );
    assert.equal(fs.existsSync(partial), false);

    const oversized = target();
    fs.writeFileSync(oversized, Buffer.alloc(ARCHIVE_BYTES.length + 4096));
    await assert.rejects(
      () => downloadToFile(request({ fetchImpl: server({}), target: oversized })),
      refusal('partial_too_large'),
    );
  });

  test('refuses a redirect to a host the catalog row does not pin', async () => {
    const fetchImpl = server({
      [ARCHIVE_URL]: {
        status: 302,
        headers: { location: 'https://objects.evil.test/piper.tar.gz' },
      },
    });
    const partial = target();
    await assert.rejects(
      () => downloadToFile(request({ fetchImpl, target: partial })),
      refusal('redirect_unpinned', 'The piper source redirected to a host the catalog does not pin; nothing was downloaded.'),
    );
    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(fs.existsSync(partial), false);
  });

  test('follows the hops the row pins, at most two, each by exact hostname', async () => {
    const hop = 'https://release-assets.githubusercontent.com/objects/piper.tar.gz?token=abc';
    const fetchImpl = server({
      [ARCHIVE_URL]: { status: 302, headers: { location: hop } },
      [hop]: { chunks: [ARCHIVE_BYTES], headers: { 'content-length': String(ARCHIVE_BYTES.length) } },
    });
    const first = target();
    await downloadToFile(request({ fetchImpl, target: first }));
    assert.equal(fetchImpl.calls.length, 2);
    assert.deepEqual(fs.readFileSync(first), ARCHIVE_BYTES);

    const twice = 'https://release-assets.githubusercontent.com/second';
    const again = 'https://release-assets.githubusercontent.com/third';
    const chained = server({
      [ARCHIVE_URL]: { status: 302, headers: { location: hop } },
      [hop]: { status: 307, headers: { location: twice } },
      [twice]: { status: 302, headers: { location: again } },
      [again]: { chunks: [ARCHIVE_BYTES] },
    });
    await assert.rejects(
      () => downloadToFile(request({ fetchImpl: chained, target: target() })),
      refusal('redirect_limit', 'The piper source redirected more often than the catalog pins; nothing was downloaded.'),
    );
    assert.equal(chained.calls.length, 3);

    const loopA = 'https://release-assets.githubusercontent.com/loop-a';
    const loopB = 'https://release-assets.githubusercontent.com/loop-b';
    const looped = server({
      [ARCHIVE_URL]: { status: 302, headers: { location: loopA } },
      [loopA]: { status: 302, headers: { location: loopB } },
      [loopB]: { status: 302, headers: { location: loopA } },
    });
    await assert.rejects(
      () => downloadToFile(request({ fetchImpl: looped, target: target() })),
      refusal('redirect_loop'),
    );

    const followed = fakeFetch(() => responseOf({ status: 200, chunks: [ARCHIVE_BYTES], redirected: true }));
    await assert.rejects(
      () => downloadToFile(request({ fetchImpl: followed, target: target() })),
      refusal('redirect_refused'),
    );
  });

  test('the shipped rows pin the exact hops of both publishers', async () => {
    const github = 'https://objects.githubusercontent.com/github-production-release-asset/piper.tar.gz?token=abc';
    const githubFetch = server({
      [ARCHIVE_URL]: { status: 302, headers: { location: github } },
      [github]: { chunks: [ARCHIVE_BYTES], headers: { 'content-length': String(ARCHIVE_BYTES.length) } },
    });
    const archive = target();
    await createDownloadTransport({ fetchImpl: githubFetch, catalog: CATALOG })({
      name: ARCHIVE_NAME,
      source: ARCHIVE_URL,
      target: archive,
    });
    assert.deepEqual(fs.readFileSync(archive), ARCHIVE_BYTES);

    const hub = 'https://cdn-lfs.hf.co/repos/lessac.onnx?token=abc';
    const hubFetch = server({
      [MODEL_URL]: { status: 302, headers: { location: hub } },
      [hub]: { chunks: [MODEL_BYTES], headers: { 'content-length': String(MODEL_BYTES.length) } },
    });
    const model = target();
    await createDownloadTransport({ fetchImpl: hubFetch, catalog: CATALOG })({
      name: MODEL_NAME,
      source: MODEL_URL,
      target: model,
    });
    assert.deepEqual(fs.readFileSync(model), MODEL_BYTES);
  });

  test('honours an abort without removing what it received', async () => {
    const partial = target();
    fs.writeFileSync(partial, ARCHIVE_BYTES.subarray(0, 5));
    const controller = new AbortController();
    const fetchImpl = fakeFetch(() => {
      controller.abort();
      return responseOf({ status: 206, chunks: [ARCHIVE_BYTES.subarray(5)] });
    });
    await assert.rejects(
      () => downloadToFile(request({ fetchImpl, target: partial, signal: controller.signal })),
      refusal('cancelled', 'The download was cancelled.'),
    );
    assert.deepEqual(fs.readFileSync(partial), ARCHIVE_BYTES.subarray(0, 5));
  });
});

// --- the store -------------------------------------------------------------------------------

describe('the piper install root', () => {
  test('refuses a root that is a link and a path that leaves it', () => {
    const parent = scratchDir();
    const real = path.join(parent, 'real');
    fs.mkdirSync(real);
    const link = path.join(parent, 'linked');
    fs.symlinkSync(real, link);
    assert.throws(
      () => resolveRoot(link),
      refusal('install_root_invalid', 'Refused: the piper install root is not a directory path this store can use.'),
    );
    assert.throws(
      () => resolveRoot(path.join(parent, 'real', '..', '\u0000')),
      refusal('install_root_invalid'),
    );
  });

  test('reports the bytes actually on disk, not the bytes the catalog states', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog();
    const fetchImpl = server(voiceUrls());
    await installVoice({ root, voice: VOICE_ID, catalog, fetchImpl });

    const listed = listInstalled(root, catalog);
    assert.equal(listed.voices.length, 1);
    const dir = path.join(root, 'voices', VOICE_ID);
    const modelPath = path.join(dir, MODEL_NAME);
    const configPath = path.join(dir, CONFIG_NAME);
    // The total is READ from the two files, never taken from the catalog's own figures.
    assert.equal(listed.voices[0].bytes, fs.statSync(modelPath).size + fs.statSync(configPath).size);
    assert.equal(listed.voices[0].bytes, MODEL_BYTES.length + CONFIG_BYTES.length);
    assert.equal(listed.voices[0].licence, 'MIT');

    // A file that no longer holds the recorded byte count is not an installed voice at all, so
    // neither the listing nor the probe claims it is ready.
    fs.writeFileSync(modelPath, Buffer.concat([MODEL_BYTES, Buffer.from('-more')]));
    assert.deepEqual(listInstalled(root, catalog).voices, []);
    assert.equal(isInstalled(root, { voice: VOICE_ID }), null);
  });

  test('answers isInstalled with the real size, and null for anything else', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog();
    const fetchImpl = server({ ...archiveUrls(), ...voiceUrls() });
    assert.equal(isInstalled(root, { platform: 'linux-x64' }), null);
    const run = fakeTar();
    await installBinary({ root, platform: 'linux-x64', catalog, fetchImpl, run });
    await installVoice({ root, voice: VOICE_ID, catalog, fetchImpl });

    const binary = isInstalled(root, { platform: 'linux-x64' });
    assert.equal(binary.bytes, BINARY_BYTES.length);
    assert.equal(binary.path, path.join(root, 'piper', 'linux-x64', 'piper'));
    assert.equal(isInstalled(root, { voice: VOICE_ID }).bytes, MODEL_BYTES.length + CONFIG_BYTES.length);

    const modelPath = path.join(root, 'voices', VOICE_ID, MODEL_NAME);
    fs.writeFileSync(modelPath, Buffer.from('tampered'));
    assert.equal(isInstalled(root, { voice: VOICE_ID }), null, 'a size that no longer matches its record is not installed');
  });


  test('a binary install is complete only while every member its record declares is there', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog();
    const fetchImpl = server(archiveUrls());
    await installBinary({ root, platform: 'linux-x64', catalog, fetchImpl, run: fakeTar() });

    const dir = path.join(root, 'piper', 'linux-x64');
    assert.notEqual(isInstalled(root, { platform: 'linux-x64' }), null);

    // One REQUIRED member, gone: the install is no longer complete, so nothing claims it. The record
    // declares the data tree as the directory itself, so a file inside it is not the check.
    fs.unlinkSync(path.join(dir, 'libtashkeel_model.ort'));
    assert.equal(isInstalled(root, { platform: 'linux-x64' }), null,
      'a missing member the record declares is not an installed binary');
  });
});

// --- the binary install ----------------------------------------------------------------------

describe('the piper binary install', () => {
  test('installs the declared member set, drops the exclusions and sets the executable bit', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog();
    const fetchImpl = server(archiveUrls());
    const run = fakeTar();

    const result = await installBinary({ root, platform: 'linux-x64', catalog, fetchImpl, run });

    const dir = path.join(root, 'piper', 'linux-x64');
    assert.equal(result.kind, 'binary');
    assert.equal(result.platform, 'linux-x64');
    // The binary the archive shipped 0644 is made runnable by the install itself.
    assert.equal(fs.readFileSync(path.join(dir, 'piper'), 'utf8'), BINARY_BYTES.toString());
    assert.equal(fs.statSync(path.join(dir, 'piper')).mode & 0o777, 0o755);
    // Every required member, every data file the required list does not name, and every link.
    for (const name of [...LINUX_REQUIRED.filter((entry) => !entry.endsWith('/')), ...LINUX_DATA_FILES]) {
      assert.ok(fs.existsSync(path.join(dir, ...name.replace(/^piper\//, '').split('/'))), `${name} was installed`);
    }
    for (const [name, target] of LINUX_LINKS) {
      const link = path.join(dir, ...name.replace(/^piper\//, '').split('/'));
      assert.equal(fs.readlinkSync(link), target, `${name} stays the relative link the archive holds`);
    }

    // The excluded trees are dropped, and only the accepted members were ever extracted.
    const extraction = run.calls[run.calls.length - 1];
    const requested = extraction.args.slice(extraction.args.indexOf('--') + 1);
    assert.equal(requested.some((name) => name.startsWith('piper/pkgconfig')), false);
    assert.equal(fs.existsSync(path.join(dir, 'pkgconfig')), false);

    // The extraction ran with the archive, a FRESH scratch directory inside the platform tree, and
    // nothing else. The name is new on every run, which is what a planted leftover tree cannot follow.
    const head = extraction.args.slice(0, extraction.args.indexOf('--'));
    assert.deepEqual(head.slice(0, 3), ['-xf', path.join(dir, ARCHIVE_NAME), '-C'], 'archive, then the target');
    assert.equal(path.dirname(head[3]), dir, 'the scratch directory sits inside the platform tree');
    assert.match(path.basename(head[3]), /^\.extract-[A-Za-z0-9]+$/, 'and it is one this run created');
    assert.equal(head.length, 4, 'and nothing else is passed to tar');
    assert.ok(Number.isInteger(extraction.options.timeoutMs) && extraction.options.timeoutMs > 0);

    const record = JSON.parse(fs.readFileSync(path.join(dir, 'binary.json'), 'utf8'));
    assert.deepEqual(record, {
      platform: 'linux-x64',
      archive: ARCHIVE_NAME,
      format: 'tar.gz',
      archiveSha256: sha256(ARCHIVE_BYTES),
      binary: 'piper',
      binarySha256: sha256(BINARY_BYTES),
      bytes: BINARY_BYTES.length,
      digestSource: 'measured',
      measuredOn: '2026-12-05',
      required: [...LINUX_REQUIRED],
      members: record.members,
      excluded: 0,
    });
    assert.ok(Number.isSafeInteger(record.members) && record.members > 0, 'the record counts what it promoted');
    assert.ok(Array.isArray(record.required) && record.required.length > 0, 'and names what the archive had to hold');
  });

  test('states a published digest as published, and never as one measured here', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog({
      binary: { digestSource: 'published', measuredOn: undefined, sha256: sha256(ARCHIVE_BYTES) },
    });
    await installBinary({ root, platform: 'linux-x64', catalog, fetchImpl: server(archiveUrls()), run: fakeTar() });

    const record = JSON.parse(fs.readFileSync(path.join(root, 'piper', 'linux-x64', 'binary.json'), 'utf8'));
    assert.equal(record.digestSource, 'published');
    assert.equal(record.measuredOn, null, 'a published digest was never measured here, so no date is claimed');
  });

  test('installs the linux-armv7l row on the same path as the other linux rows', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const row = binaryRow({ platform: 'linux-armv7l', asset: 'piper_linux_armv7l.tar.gz' });
    const catalog = { binaries: { 'linux-armv7l': [row] }, voices: [] };
    const url = row.source;
    const fetchImpl = server({ [url]: { chunks: [ARCHIVE_BYTES], headers: { 'content-length': String(ARCHIVE_BYTES.length) } } });

    await installBinary({ root, platform: 'linux-armv7l', catalog, fetchImpl, run: fakeTar() });

    assert.equal(fs.existsSync(path.join(root, 'piper', 'linux-armv7l', 'piper')), true,
      'one directory per platform, under the one install root');
  });

  test('extracts every permitted member, not only the required list', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog();
    const run = fakeTar();
    await installBinary({ root, platform: 'linux-x64', catalog, fetchImpl: server(archiveUrls()), run });

    const extraction = run.calls.find((call) => call.args[0] === '-xf');
    const requested = extraction.args.slice(extraction.args.indexOf('--') + 1);
    for (const name of LINUX_DATA_FILES) {
      assert.ok(requested.includes(name), `${name} is extracted even though the required list does not name it`);
    }
  });

  test('is not replaced once it is installed', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog();
    const run = fakeTar();
    await installBinary({ root, platform: 'linux-x64', catalog, fetchImpl: server(archiveUrls()), run });
    const before = run.calls.length;

    await assert.rejects(
      () => installBinary({ root, platform: 'linux-x64', catalog, fetchImpl: server({}), run }),
      refusal('install_already', 'That piper component is already installed; nothing was downloaded.'),
    );
    assert.equal(run.calls.length, before, 'an installed binary is not unpacked again, and no network call is made');
  });

  test('a tar that cannot run installs nothing', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog();
    // The runner answers the one way a missing tool can: it throws. An empty listing would be a
    // different fact, an archive whose members are not the ones the catalog declares.
    const run = async () => {
      throw new Error('spawn tar ENOENT');
    };

    await assert.rejects(
      () => installBinary({ root, platform: 'linux-x64', catalog, fetchImpl: server(archiveUrls()), run }),
      refusal('tar_unavailable'),
    );
    assert.equal(fs.existsSync(path.join(root, 'piper', 'linux-x64', 'piper')), false, 'nothing was promoted');
  });
});

// --- the Windows zip install -----------------------------------------------------------------

describe('the piper Windows zip install', () => {
  test('installs a stored and a deflated entry from Node builtins, with no tar and no chmod', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = windowsCatalog();
    const run = async (args) => {
      throw new Error(`the Windows path runs no tar: ${args.join(' ')}`);
    };

    const result = await installBinary({ root, platform: 'win32-x64', catalog, fetchImpl: server(windowsUrls(ZIP_BYTES)), run });

    const dir = path.join(root, 'piper', 'win32-x64');
    assert.equal(result.kind, 'binary');
    assert.equal(fs.readFileSync(path.join(dir, 'piper.exe'), 'utf8'), BINARY_BYTES.toString());
    // One entry was stored and one was deflated: both land, byte for byte.
    assert.equal(fs.readFileSync(path.join(dir, 'espeak-ng-data', 'phondata'), 'utf8'), 'phondata');
    assert.equal(fs.readFileSync(path.join(dir, 'espeak-ng.dll'), 'utf8'), 'dll:espeak-ng');
    // `pkgconfig/` is excluded here as it is on the tar path.
    assert.equal(fs.existsSync(path.join(dir, 'pkgconfig')), false);
    const record = JSON.parse(fs.readFileSync(path.join(dir, 'binary.json'), 'utf8'));
    assert.equal(record.format, 'zip');
    assert.equal(record.binary, 'piper.exe');
  });

  test('refuses an unsafe entry path, naming the archive', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const bytes = zipBuild(windowsZipEntries([{ name: 'piper/../../escape', data: Buffer.from('x') }]));
    const catalog = windowsCatalog({ windows: { sizeBytes: bytes.length, sha256: sha256(bytes) } });

    await assert.rejects(
      () => installBinary({ root, platform: 'win32-x64', catalog, fetchImpl: server(windowsUrls(bytes)), run: async () => ({ stdout: '', stderr: '' }) }),
      refusal('archive_path_unsafe', pathUnsafeSentence(WINDOWS_ASSET)),
    );
    assert.equal(fs.existsSync(path.join(root, 'piper', 'win32-x64', 'piper.exe')), false, 'nothing was extracted');
  });

  test('refuses a symlink entry and an unsupported compression method', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const link = zipBuild(windowsZipEntries([{ name: 'piper/link', data: Buffer.from('../etc/passwd'), mode: 0o120777 }]));
    const linkCatalog = windowsCatalog({ windows: { sizeBytes: link.length, sha256: sha256(link) } });
    await assert.rejects(
      () => installBinary({ root, platform: 'win32-x64', catalog: linkCatalog, fetchImpl: server(windowsUrls(link)), run: async () => ({ stdout: '', stderr: '' }) }),
      refusal('zip_entry_type', zipTypeSentence(WINDOWS_ASSET)),
    );

    const bzip = zipBuild(windowsZipEntries([{ name: 'piper/weird.bin', data: Buffer.from('x'), method: 12 }]));
    const bzipCatalog = windowsCatalog({ windows: { sizeBytes: bzip.length, sha256: sha256(bzip) } });
    await assert.rejects(
      () => installBinary({ root, platform: 'win32-x64', catalog: bzipCatalog, fetchImpl: server(windowsUrls(bzip)), run: async () => ({ stdout: '', stderr: '' }) }),
      refusal('zip_method_unsupported', zipMethodSentence(WINDOWS_ASSET)),
    );
  });

  test('refuses an entry whose size disagrees with what it inflated', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const bytes = zipBuild(windowsZipEntries([{ name: 'piper/lying.bin', data: Buffer.from('short'), declaredSize: 4096 }]));
    const catalog = windowsCatalog({ windows: { sizeBytes: bytes.length, sha256: sha256(bytes) } });

    await assert.rejects(
      () => installBinary({ root, platform: 'win32-x64', catalog, fetchImpl: server(windowsUrls(bytes)), run: async () => ({ stdout: '', stderr: '' }) }),
      refusal('zip_size_mismatch', zipSizeSentence(WINDOWS_ASSET)),
    );
  });

  test('refuses a zip that misses a declared member', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const entries = windowsZipEntries().filter((entry) => entry.name !== 'piper/onnxruntime.dll');
    const bytes = zipBuild(entries);
    const catalog = windowsCatalog({ windows: { sizeBytes: bytes.length, sha256: sha256(bytes) } });

    await assert.rejects(
      () => installBinary({ root, platform: 'win32-x64', catalog, fetchImpl: server(windowsUrls(bytes)), run: async () => ({ stdout: '', stderr: '' }) }),
      refusal('archive_incomplete'),
    );
  });

  test('refuses a body that is not a zip at all, and installs nothing', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const bytes = Buffer.from('this is not a zip archive at all');
    const catalog = windowsCatalog({ windows: { sizeBytes: bytes.length, sha256: sha256(bytes) } });

    await assert.rejects(
      () => installBinary({ root, platform: 'win32-x64', catalog, fetchImpl: server(windowsUrls(bytes)), run: async () => ({ stdout: '', stderr: '' }) }),
      (error) => error instanceof WorkspaceError && error.name === 'InstallError',
    );
    assert.equal(fs.existsSync(path.join(root, 'piper', 'win32-x64', 'piper.exe')), false, 'nothing was extracted');
  });
});

// --- the voice install -----------------------------------------------------------------------

describe('the piper voice install', () => {
  test('installs a published row and a measured row together, stating each digest honestly', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog();
    await installVoice({ root, voice: VOICE_ID, catalog, fetchImpl: server(voiceUrls()) });

    const dir = path.join(root, 'voices', VOICE_ID);
    const record = JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8'));
    assert.equal(record.id, VOICE_ID);
    assert.equal(record.licence, 'MIT');
    const [model, config] = record.files;
    assert.equal(model.name, MODEL_NAME);
    assert.equal(model.bytes, MODEL_BYTES.length);
    assert.equal(model.digestSource, 'published', 'the model digest is the publisher\'s own');
    assert.equal(model.measuredOn, undefined, 'a published digest claims no date of ours');
    assert.equal(config.name, CONFIG_NAME);
    assert.equal(config.digestSource, 'measured', 'and the config digest is one this project measured');
    assert.equal(config.measuredOn, '2026-12-05');
    assert.equal(fs.existsSync(path.join(dir, MODEL_NAME)), true);
    assert.equal(fs.existsSync(path.join(dir, CONFIG_NAME)), true);
  });

  test('keeps nothing when the second file fails its digest', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog();
    const wrong = Buffer.from('the wrong config bytes');
    const fetchImpl = server(voiceUrls({
      [CONFIG_URL]: { chunks: [wrong], headers: { 'content-length': String(wrong.length) } },
    }));

    await assert.rejects(() => installVoice({ root, voice: VOICE_ID, catalog, fetchImpl }));
    assert.equal(fs.existsSync(path.join(root, 'voices', VOICE_ID, MODEL_NAME)), false,
      'the model that verified first is not promoted when the pair fails');
    assert.equal(fs.existsSync(path.join(root, 'voices', VOICE_ID, 'voice.json')), false, 'and no record claims it');
  });

  test('refuses a voice the catalog does not name before asking for anything', async () => {
    const parent = scratchDir();
    const root = modelsRoot(parent);
    const catalog = fixtureCatalog();
    const fetchImpl = server({});

    await assert.rejects(
      () => installVoice({ root, voice: 'xx_XX-nope-low', catalog, fetchImpl }),
      refusal('voice_unknown', 'The piper catalog has no voice with that id.'),
    );
    const voicesDir = path.join(root, 'voices');
    assert.equal(fs.existsSync(voicesDir) ? fs.readdirSync(voicesDir).length : 0, 0,
      'nothing was written for a voice nobody pins, not even its directory');
  });
});

// --- the promotion boundary -------------------------------------------------------------------

// The independent verifier of this change found that the extraction tree and the store did not
// independently enforce the same boundary. These two tests are that boundary: a planted link is
// refused instead of walked through, and a promotion that fails part way leaves nothing behind.
describe('the promotion boundary', () => {
  const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-promote-'));

  function tree(base, files) {
    const unpacked = prepareExtract({ root: base, platform: 'linux-x64' });
    for (const [name, body] of Object.entries(files)) {
      const target = path.join(unpacked, 'piper', ...name.split('/'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body);
    }
    return unpacked;
  }

  test('rolls back every promoted member when one of them cannot land', () => {
    const base = scratch();
    const unpacked = tree(base, { 'piper': 'binary', 'a.txt': 'first', 'b.txt': 'second' });
    // A directory where the second member's file belongs: the rename must fail, and the member that
    // already landed must not survive the failure.
    fs.mkdirSync(path.join(base, 'piper', 'linux-x64', 'b.txt'), { recursive: true });

    assert.throws(
      () => promoteTree({ root: base, platform: 'linux-x64', tree: unpacked, members: ['piper/piper', 'piper/a.txt', 'piper/b.txt'], executable: 'piper' }),
      refusal('install_write_failed'),
    );
    assert.equal(fs.existsSync(path.join(base, 'piper', 'linux-x64', 'a.txt')), false,
      'the member that did land is removed, so the tree is as it was');
  });

  test('refuses a planted symlink where a directory belongs, and writes nothing through it', () => {
    const base = scratch();
    const outside = scratch();
    fs.mkdirSync(path.join(base, 'piper'), { recursive: true });
    fs.symlinkSync(outside, path.join(base, 'piper', 'linux-x64'));

    assert.throws(
      () => prepareExtract({ root: base, platform: 'linux-x64' }),
      refusal('install_outside_root'),
    );
    assert.deepEqual(fs.readdirSync(outside), [], 'nothing was created behind the link');
  });
});
