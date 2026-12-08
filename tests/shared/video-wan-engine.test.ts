'use strict';
// T6 (S8, S9 — video-providers-local): the engine layer of the local Wan option.
//
// Contract under test:
// - `lib/video-generation/wan/engine.ts` `detectBinding({ fs, agentDir })` reads plain files and
//   answers `{ present, version, prefix }` plus `manifest`/`manifestName` for the prefix's OWN
//   `package.json` (S24): presence plus the PINNED version, never a native load, so a panel probe
//   stays cheap. A different version is `present: false` with `found` naming it, and a throwing file
//   system is absent, never an exception.
// - The prefix is shared with every extension the agent installed, so detection REPORTS whose
//   manifest it found — `own` (nothing there, or a manifest this package wrote), `shared` (someone
//   else's) or `unreadable` (there but does not parse) — and writes nothing on any path: it never
//   repairs, renames or deletes.
// - `detectVulkan({ gpu })` reads `detectGpu`'s output only. Ready on Vulkan and on macOS Metal (and
//   on Windows when the loader file is there). Not ready answers ONE fixed sentence that names the
//   missing piece and says to install the distribution's loader and the driver — never a package
//   manager, never an offer to install a system package.
// - `fitOf(entry, gpu)` is the ESTIMATE T9 draws: `fits`, `may not fit` or `not checked`.
//
// The file system is injected or a real temporary directory outside the worktree; no GPU is required.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { afterEach, describe, test } = require('node:test');

const { bindingPrefix } = require('../../lib/shared/sd-binding.ts');
const { totalBytesOf, componentsOf, entryOf } = require('../../lib/video-generation/wan/catalog.ts');
const { detectBinding, detectVulkan, fitOf } = require('../../lib/video-generation/wan/engine.ts');

const AGENT = path.join(path.sep, 'home', 'someone', '.pi', 'agent');
const PREFIX = bindingPrefix({ agentDir: AGENT });
// The manifest of the prefix ITSELF (not the binding's), and this package's own manifest name: the
// two decide whose directory an install is about to write into.
const PREFIX_MANIFEST = path.join(PREFIX, 'package.json');
const OWN_MANIFEST_NAME = require('../../package.json').name;
const PACKAGE_DIR = path.join(PREFIX, 'node_modules', 'stable-diffusion-cpp-node-api');
const SCOPE_DIR = path.join(PREFIX, 'node_modules', '@stable-diffusion-cpp-node-api');
const PLATFORM_DIR = path.join(SCOPE_DIR, 'linux-x64');

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-wan-engine-')));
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

/**
 * A file system from two maps: `files` is a path to its contents and `dirs` is a set of directory
 * paths. `throwing` makes every method throw, which is the case that must never become an exception.
 *
 * `writes` records every call of a WRITING method (S24c): detection must leave the shared prefix
 * exactly as it found it, so a repair, a rename or a truncated manifest is caught here instead of
 * reaching a person's machine.
 */
function fakeFs({ files = {}, dirs = [], throwing = false } = {}) {
  const present = new Set([...Object.keys(files), ...dirs]);
  const writes = [];
  const writing = (name) => (...args) => {
    writes.push({ name, args });
    throw new Error(`${name} is not allowed here: detection writes nothing`);
  };
  return {
    writes,
    readFileSync(file, encoding) {
      if (throwing) throw new Error('EIO');
      if (!(file in files)) {
        const error: any = new Error(`ENOENT: ${file}`);
        error.code = 'ENOENT';
        throw error;
      }
      return encoding === 'utf8' ? files[file] : Buffer.from(files[file]);
    },
    statSync(file) {
      if (throwing) throw new Error('EIO');
      if (!present.has(file)) {
        const error: any = new Error(`ENOENT: ${file}`);
        error.code = 'ENOENT';
        throw error;
      }
      return { isDirectory: () => dirs.includes(file), isFile: () => file in files };
    },
    writeFileSync: writing('writeFileSync'),
    appendFileSync: writing('appendFileSync'),
    copyFileSync: writing('copyFileSync'),
    mkdirSync: writing('mkdirSync'),
    renameSync: writing('renameSync'),
    rmSync: writing('rmSync'),
    unlinkSync: writing('unlinkSync'),
    truncateSync: writing('truncateSync'),
    openSync: writing('openSync'),
  };
}

const manifest = (version) => JSON.stringify({ name: 'stable-diffusion-cpp-node-api', version });

function installed({ version = '0.15.0', platformPackage = true } = {}) {
  return {
    files: { [path.join(PACKAGE_DIR, 'package.json')]: manifest(version) },
    dirs: platformPackage ? [PLATFORM_DIR] : [],
  };
}

// The same installed binding with a manifest in the prefix ITSELF, which is the file an install into
// that shared directory has to notice before it writes (S24).
function withPrefixManifest(text, options: any = {}) {
  const base = installed(options);
  return { files: { ...base.files, [PREFIX_MANIFEST]: text }, dirs: base.dirs };
}

// The shape of every answer, because a field added here is a field a caller may rely on.
const ANSWER_FIELDS = ['manifest', 'manifestName', 'present', 'prefix', 'version'].sort();
const fieldsOf = (answer) => Object.keys(answer).sort();

describe('detectBinding', () => {
  test('answers present with the pinned version when the package and its platform package are there', () => {
    const answer = detectBinding({
      fs: fakeFs(installed()),
      agentDir: AGENT,
      platform: 'linux',
      arch: 'x64',
    });
    assert.deepEqual(answer, {
      present: true,
      version: '0.15.0',
      prefix: PREFIX,
      manifest: 'absent',
      manifestName: null,
    });
  });

  test('answers absent when nothing is installed', () => {
    assert.deepEqual(detectBinding({ fs: fakeFs(), agentDir: AGENT, platform: 'linux', arch: 'x64' }), {
      present: false,
      version: null,
      prefix: PREFIX,
      manifest: 'absent',
      manifestName: null,
    });
  });

  test('a different version is absent, and `found` names it', () => {
    const answer = detectBinding({
      fs: fakeFs(installed({ version: '0.14.0' })),
      agentDir: AGENT,
      platform: 'linux',
      arch: 'x64',
    });
    assert.equal(answer.present, false);
    assert.equal(answer.version, '0.14.0');
    assert.equal(answer.found, '0.14.0', 'the version that is really there is named');
    assert.equal(answer.prefix, PREFIX);
  });

  test('a package without its platform package is not present', () => {
    const answer = detectBinding({
      fs: fakeFs(installed({ platformPackage: false })),
      agentDir: AGENT,
      platform: 'linux',
      arch: 'x64',
    });
    assert.equal(answer.present, false);
    assert.equal(answer.found, undefined, 'the pinned version was read, so nothing is "different"');
  });

  test('a malformed manifest is absent, never a guess', () => {
    const answer = detectBinding({
      fs: fakeFs({ files: { [path.join(PACKAGE_DIR, 'package.json')]: 'not json' }, dirs: [PLATFORM_DIR] }),
      agentDir: AGENT,
      platform: 'linux',
      arch: 'x64',
    });
    assert.equal(answer.present, false);
    assert.equal(answer.version, null);
  });

  test('a throwing file system is absent, never an exception', () => {
    assert.doesNotThrow(() => detectBinding({ fs: fakeFs({ throwing: true }), agentDir: AGENT, platform: 'linux', arch: 'x64' }));
    assert.deepEqual(detectBinding({ fs: fakeFs({ throwing: true }), agentDir: AGENT, platform: 'linux', arch: 'x64' }), {
      present: false,
      version: null,
      prefix: PREFIX,
      manifest: 'absent',
      manifestName: null,
    });
    assert.equal(detectBinding({ fs: {}, agentDir: AGENT }).present, false, 'a file system with no reader');
    assert.equal(detectBinding({ agentDir: null }).present, false, 'no agent directory is no binding');
  });

  test('no agent directory is no prefix and no manifest', () => {
    assert.deepEqual(detectBinding({ fs: fakeFs(), agentDir: null }), {
      present: false,
      version: null,
      prefix: null,
      manifest: 'absent',
      manifestName: null,
    });
  });

  test('never loads the native module (a panel probe stays cheap)', () => {
    // The package on disk is a booby trap: requiring it throws, and only plain reads are allowed.
    const agentDir = scratchDir();
    const prefix = bindingPrefix({ agentDir });
    const packageDir = path.join(prefix, 'node_modules', 'stable-diffusion-cpp-node-api');
    const platformDir = path.join(prefix, 'node_modules', '@stable-diffusion-cpp-node-api', `${process.platform}-${process.arch}`);
    fs.mkdirSync(packageDir, { recursive: true });
    fs.mkdirSync(platformDir, { recursive: true });
    fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({
      name: 'stable-diffusion-cpp-node-api',
      version: '0.15.0',
      main: 'index.js',
    }));
    fs.writeFileSync(path.join(packageDir, 'index.js'), "throw new Error('a native module was loaded');\n");

    const answer = detectBinding({ agentDir });
    assert.equal(answer.present, true);
    assert.equal(answer.version, '0.15.0');
    assert.equal(answer.prefix, prefix);
  });

  test('every answer carries the manifest of the prefix and nothing else', () => {
    for (const fixture of [
      installed(),
      installed({ version: '0.14.0' }),
      withPrefixManifest(JSON.stringify({ name: 'pi-extensions' })),
      { files: {}, dirs: [] },
    ]) {
      const answer = detectBinding({ fs: fakeFs(fixture), agentDir: AGENT, platform: 'linux', arch: 'x64' });
      const expected = answer.found === undefined ? ANSWER_FIELDS : [...ANSWER_FIELDS, 'found'].sort();
      assert.deepEqual(fieldsOf(answer), expected);
    }
  });
});

describe('detectBinding and the manifest of the shared prefix (S24)', () => {
  const detect = (fixture) => {
    const fsImpl = fakeFs(fixture);
    return { fsImpl, answer: detectBinding({ fs: fsImpl, agentDir: AGENT, platform: 'linux', arch: 'x64' }) };
  };

  test('answers `absent` when the prefix holds no manifest of its own', () => {
    const { fsImpl, answer } = detect(installed());
    assert.equal(answer.present, true);
    assert.equal(answer.manifest, 'absent');
    assert.equal(answer.manifestName, null);
    assert.deepEqual(fsImpl.writes, [], 'detection writes nothing');
  });

  test('answers `own` for a manifest this package wrote, and names it', () => {
    const { fsImpl, answer } = detect(withPrefixManifest(JSON.stringify({ name: OWN_MANIFEST_NAME, version: '5.23.0' })));
    assert.equal(answer.manifest, 'own');
    assert.equal(answer.manifestName, OWN_MANIFEST_NAME);
    assert.equal(answer.present, true);
    assert.deepEqual(fsImpl.writes, [], 'detection writes nothing');
  });

  test('answers `shared` for the agent\'s own extension manifest, which it reports and never rewrites', () => {
    // S24's measurement: `~/.pi/agent/npm/package.json` is the agent's manifest (`pi-extensions`), not
    // this package's, and the binding lives in that same `node_modules`.
    const text = JSON.stringify({ name: 'pi-extensions', dependencies: { 'pi-odd-worktree': '^5.23.0' } });
    const { fsImpl, answer } = detect(withPrefixManifest(text));
    assert.equal(answer.manifest, 'shared');
    assert.equal(answer.manifestName, 'pi-extensions');
    assert.equal(answer.present, true, 'the binding in that directory is still usable');
    assert.equal(answer.version, '0.15.0');
    assert.deepEqual(fsImpl.writes, [], 'a shared manifest is reported, never repaired');
  });

  test('answers `unreadable` for a manifest that is there but does not parse, and repairs nothing', () => {
    const { fsImpl, answer } = detect(withPrefixManifest('{ "name": "pi-extensions", "dependencies": {'));
    assert.equal(answer.manifest, 'unreadable');
    assert.equal(answer.manifestName, null, 'nothing is named by a file that does not parse');
    assert.equal(answer.present, true, 'the binding itself still reads');
    assert.deepEqual(fsImpl.writes, [], 'a broken manifest is never rewritten');
  });

  test('a manifest that parses without a name is not this package\'s: `shared`, with no name', () => {
    const { fsImpl, answer } = detect(withPrefixManifest(JSON.stringify({ version: '1.0.0', dependencies: {} })));
    assert.equal(answer.manifest, 'shared');
    assert.equal(answer.manifestName, null);
    assert.deepEqual(fsImpl.writes, []);
  });

  test('no case of detection writes a single byte (S24c)', () => {
    const fixtures: any[] = [
      installed(),
      installed({ version: '0.14.0' }),
      installed({ platformPackage: false }),
      withPrefixManifest(JSON.stringify({ name: 'pi-extensions' })),
      withPrefixManifest(JSON.stringify({ name: OWN_MANIFEST_NAME })),
      withPrefixManifest(JSON.stringify({ version: '1.0.0' })),
      withPrefixManifest('not json'),
      { files: {}, dirs: [] },
      { throwing: true },
    ];
    for (const fixture of fixtures) {
      const fsImpl = fakeFs(fixture);
      detectBinding({ fs: fsImpl, agentDir: AGENT, platform: 'linux', arch: 'x64' });
      assert.deepEqual(fsImpl.writes, [], `a write was recorded for ${JSON.stringify(Object.keys(fixture.files ?? {}))}`);
    }
  });

  test('over a real directory, a broken shared manifest and the prefix are left exactly as they were', () => {
    const agentDir = scratchDir();
    const prefix = bindingPrefix({ agentDir });
    const platformDir = path.join(prefix, 'node_modules', '@stable-diffusion-cpp-node-api', `${process.platform}-${process.arch}`);
    const packageDir = path.join(prefix, 'node_modules', 'stable-diffusion-cpp-node-api');
    fs.mkdirSync(packageDir, { recursive: true });
    fs.mkdirSync(platformDir, { recursive: true });
    fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({
      name: 'stable-diffusion-cpp-node-api',
      version: '0.15.0',
    }));
    const broken = '{ "name": "pi-extensions", ';
    const manifestFile = path.join(prefix, 'package.json');
    fs.writeFileSync(manifestFile, broken);
    const prefixEntries = fs.readdirSync(prefix).sort();
    const nodeModulesEntries = fs.readdirSync(path.join(prefix, 'node_modules')).sort();

    const answer = detectBinding({ agentDir });

    assert.equal(answer.manifest, 'unreadable');
    assert.equal(fs.readFileSync(manifestFile, 'utf8'), broken, 'the broken manifest is not repaired');
    assert.deepEqual(fs.readdirSync(prefix).sort(), prefixEntries, 'nothing was created or removed');
    assert.deepEqual(fs.readdirSync(path.join(prefix, 'node_modules')).sort(), nodeModulesEntries);
  });
});

// `detectGpu`'s own output, so this layer is proven against the shape it will really read.
const AMD_READY = Object.freeze({
  vendor: 'amd',
  name: 'AMD Radeon RX 9060 XT',
  vramBytes: 17095983104,
  backend: 'vulkan',
  vulkan: Object.freeze({ loader: true, driver: true, icd: Object.freeze(['radeon_icd.x86_64.json']) }),
  devices: Object.freeze([]),
  cuda: 'not offered',
  note: 'Vulkan is ready on this GPU.',
});

const withVulkan = (loader, driver, vendor = 'amd') => ({
  ...AMD_READY,
  vendor,
  backend: loader && driver ? 'vulkan' : 'cpu',
  vulkan: { loader, driver, icd: [] },
});

const WITHOUT_MANAGER = /\b(pacman|apt|apt-get|brew|dnf|zypper|apk|nix|npm)\b/iu;

describe('detectVulkan', () => {
  test('is ready when detectGpu saw the loader and the driver', () => {
    const answer = detectVulkan({ gpu: AMD_READY });
    assert.equal(answer.ready, true);
    assert.equal(typeof answer.sentence, 'string');
    assert.doesNotMatch(answer.sentence, /not ready/u);
  });

  test('names the loader when only the driver is there', () => {
    const answer = detectVulkan({ gpu: withVulkan(false, true) });
    assert.equal(answer.ready, false);
    assert.match(answer.sentence, /Vulkan is not ready/u);
    assert.match(answer.sentence, /loader/u);
    assert.doesNotMatch(answer.sentence, /driver is missing/u);
    assert.match(answer.sentence, /AMD/u, 'the detected vendor is named');
  });

  test('names the driver when only the loader is there', () => {
    const answer = detectVulkan({ gpu: withVulkan(true, false) });
    assert.equal(answer.ready, false);
    assert.match(answer.sentence, /driver is missing/u);
  });

  test('names both when neither is there', () => {
    const answer = detectVulkan({ gpu: withVulkan(false, false) });
    assert.equal(answer.ready, false);
    assert.match(answer.sentence, /loader and the Vulkan driver are missing|loader and the driver are missing/u);
  });

  test('says to install the distribution\'s loader and driver, and never names a package manager', () => {
    for (const gpu of [withVulkan(false, true), withVulkan(true, false), withVulkan(false, false)]) {
      const { sentence } = detectVulkan({ gpu });
      assert.match(sentence, /install the Vulkan loader and the driver/iu);
      assert.match(sentence, /distribution/u);
      assert.doesNotMatch(sentence, WITHOUT_MANAGER, sentence);
      assert.doesNotMatch(sentence, /this package can install|we can install/iu, sentence);
    }
  });

  test('Metal on macOS counts as ready', () => {
    const answer = detectVulkan({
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
    assert.equal(answer.ready, true);
  });

  test('on Windows the loader file counts', () => {
    const answer = detectVulkan({
      gpu: {
        vendor: 'unknown',
        name: null,
        vramBytes: null,
        backend: 'vulkan',
        vulkan: { loader: true, driver: false, icd: [] },
        devices: [],
        cuda: 'not offered',
        note: 'The GPU vendor cannot be read without running a program; the Vulkan loader is present.',
      },
    });
    assert.equal(answer.ready, true);
  });

  test('a missing GPU answer is not ready, never a crash', () => {
    assert.equal(detectVulkan({}).ready, false);
    assert.equal(detectVulkan({ gpu: null }).ready, false);
    assert.equal(detectVulkan().ready, false);
  });
});

describe('fitOf', () => {
  const Q4 = entryOf('wan22-ti2v-5b-q4');
  const NEEDED = totalBytesOf(componentsOf(Q4));

  test('not checked when the memory is unknown', () => {
    assert.equal(fitOf(Q4, { vramBytes: null }), 'not checked');
    assert.equal(fitOf(Q4, {}), 'not checked');
    assert.equal(fitOf(Q4, null), 'not checked');
  });

  test('fits when the entry\'s files fit in the detected memory', () => {
    assert.equal(fitOf(Q4, { vramBytes: NEEDED }), 'fits');
    assert.equal(fitOf(Q4, { vramBytes: NEEDED + 1 }), 'fits');
  });

  test('may not fit when they do not', () => {
    assert.equal(fitOf(Q4, { vramBytes: NEEDED - 1 }), 'may not fit');
    assert.equal(fitOf(Q4, { vramBytes: 0 }), 'may not fit');
  });
});
