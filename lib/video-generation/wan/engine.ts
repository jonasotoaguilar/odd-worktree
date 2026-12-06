'use strict';
// T6 (S8, S9 — video-providers-local): the engine layer of the local Wan option.
//
// What this module owns: three cheap questions a panel and a confirmation ask before anything is
// installed, each answered from plain file reads and from `detectGpu`'s output — never from a native
// load, a child process, a socket or a hash.
//
// 1. `detectBinding({ fs, agentDir })` — is the shared binding present at the PINNED version, and
//    where? It reads three things under `<agent dir>/npm`: the prefix's OWN `package.json`, the
//    package's `package.json` and the platform package's directory
//    (`@stable-diffusion-cpp-node-api/<platform>-<arch>`, the prebuilt package that carries the native
//    `.node` file). It NEVER requires the module: a panel probe must stay a handful of small reads, and
//    loading a native runtime to answer "is this installed" would cost the panel its first frame. The
//    answer is `{ present, version, prefix, manifest, manifestName }`; a version that is not the
//    pinned one is `present: false` with `found` naming it, a missing or unreadable file is
//    `present: false` with `version: null`, and a throwing file system is the same absent answer —
//    never an exception.
//    The prefix is NOT this package's own directory: it is shared with every extension the agent has
//    installed (S24, measured: `<agent dir>/npm/package.json` is the agent's own `pi-extensions`
//    manifest, and the binding sits in that same `node_modules`). So detection also reports WHOSE
//    manifest it found there — `own` (nothing there, or a manifest this package wrote), `shared`
//    (someone else's) or `unreadable` (there, but it does not parse) — and never repairs, renames or
//    deletes anything on any path. A broken manifest is a fact to report, not a file to fix.
// 2. `detectVulkan({ gpu })` — is the graphics backend this binding needs actually usable? It reads
//    `detectGpu`'s output only (`backend`, `vulkan.loader`, `vulkan.driver`): Vulkan counts when the
//    loader and the driver are both there, Metal counts on macOS, and on Windows the loader file the
//    detector found counts. Anything else is NOT ready, and the sentence that says so is ONE fixed
//    sentence naming the missing piece and telling the person to install the Vulkan loader and the
//    driver for this GPU from their distribution. It never names a package manager (`pacman`, `apt`,
//    `dnf`, `brew`) and never offers to install a system package: this package installs none.
// 3. `fitOf(entry, gpu)` — the ESTIMATE the picker draws (T9): `fits`, `may not fit`, or `not checked`
//    when the memory could not be read. It is the sum of the entry's three files against the detected
//    video memory, and nothing else: it is NOT a measurement of what a generation really needs.
//
// `agentDirOf` is here because two callers in this slice need the same derivation: the video roots
// document `installRoot` as `<agent dir>/video/models` (`roots.ts`), so the agent directory is two
// levels above it and this module states that once.

const path = require('node:path');
const nodeFs = require('node:fs');

const { BINDING_MODULE, BINDING_VERSION, bindingPrefix } = require('../../shared/sd-binding.ts');
const { componentsOf, totalBytesOf } = require('./catalog.ts');

// The scope the platform packages live under, and the platform keys the binding publishes prebuilt
// packages for (its own README: linux-x64, linux-arm64, win32-x64, darwin-x64, darwin-arm64).
const PLATFORM_SCOPE = '@stable-diffusion-cpp-node-api';
const PLATFORM_KEYS = Object.freeze({
  linux: Object.freeze({ x64: 'linux-x64', arm64: 'linux-arm64' }),
  darwin: Object.freeze({ x64: 'darwin-x64', arm64: 'darwin-arm64' }),
  win32: Object.freeze({ x64: 'win32-x64' }),
});

// The one sentence that tells a person Vulkan is not usable, per missing piece. The vendor is the ONE
// thing filled in; the remedy is the person's own distribution, never a package manager.
const NOT_READY = Object.freeze({
  loader: 'the Vulkan loader is missing',
  driver: 'the Vulkan driver is missing',
  both: 'the Vulkan loader and the driver are missing',
});

const VENDOR_LABEL = Object.freeze({
  nvidia: 'NVIDIA GPU',
  amd: 'AMD GPU',
  intel: 'Intel GPU',
  apple: 'Apple GPU',
});

const READY_VULKAN = 'Vulkan is ready on this GPU.';
const READY_METAL = 'Metal is ready on this GPU; no Vulkan is needed.';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The name of THIS package's own manifest: how a `package.json` this package wrote into the prefix is
// told apart from the agent's. It is read once, and a tree that carries only `lib/` (a copy loaded on
// its own) has none — then no manifest found in a prefix can claim to be this package's own.
const OWN_MANIFEST_NAME = ownManifestNameOf();

function ownManifestNameOf() {
  try {
    const own = require('../../../package.json');
    return isPlainObject(own) && typeof own.name === 'string' ? own.name : null;
  } catch {
    return null;
  }
}

// The agent directory of the video install root: `<agent dir>/video/models`, as `roots.ts` documents.
function agentDirOf(installRoot) {
  if (typeof installRoot !== 'string' || installRoot === '') return null;
  return path.dirname(path.dirname(installRoot));
}

// A file's text, or `null`: a missing file, a directory and a file system that throws are one case.
function readText(fsImpl, file) {
  try {
    const readFileSync = fsImpl !== null && typeof fsImpl === 'object' ? fsImpl.readFileSync : undefined;
    if (typeof readFileSync !== 'function') return null;
    const value = readFileSync.call(fsImpl, file, 'utf8');
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

// Whether a directory is there. `statSync` is the precise read; a file system that offers only
// `existsSync` is answered by it, and neither throws out of here.
function isDirectory(fsImpl, dir) {
  try {
    if (fsImpl === null || fsImpl === undefined) return false;
    const statSync = fsImpl.statSync;
    if (typeof statSync === 'function') {
      const stats = statSync.call(fsImpl, dir);
      return Boolean(stats) && typeof stats.isDirectory === 'function' && stats.isDirectory() === true;
    }
    const existsSync = fsImpl.existsSync;
    return typeof existsSync === 'function' ? Boolean(existsSync.call(fsImpl, dir)) : false;
  } catch {
    return false;
  }
}

// The `version` of a package manifest, or `null` when the text is not a manifest this module reads.
function versionOf(text) {
  if (typeof text !== 'string') return null;
  try {
    const manifest = JSON.parse(text);
    return isPlainObject(manifest) && typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
}

function platformPackageOf(prefix, platform, arch) {
  const keys = PLATFORM_KEYS[platform];
  const key = isPlainObject(keys) ? keys[arch] : undefined;
  if (typeof key !== 'string') return null;
  return path.join(prefix, 'node_modules', PLATFORM_SCOPE, key);
}

/**
 * The manifest of the prefix ITSELF: whose directory this is.
 *
 * `{ manifest, manifestName }` — `absent` when no text could be read, `unreadable` when a file is
 * there and does not parse, else `own` for this package's own manifest name and `shared` for
 * everything else (including a manifest that parses without a name: a file without a name is not one
 * this package wrote). It reads, parses and decides nothing else: a shared or broken manifest is
 * REPORTED, never repaired, renamed or deleted.
 */
function manifestOf(fsImpl, prefix) {
  const text = readText(fsImpl, path.join(prefix, 'package.json'));
  if (text === null) return { manifest: 'absent', manifestName: null };
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { manifest: 'unreadable', manifestName: null };
  }
  const name = isPlainObject(parsed) && typeof parsed.name === 'string' ? parsed.name : null;
  // A manifest WITHOUT a name is not one this package wrote: it is the directory's own file, reported
  // as shared like any other name, and never repaired.
  const own = name !== null && name === OWN_MANIFEST_NAME;
  return { manifest: own ? 'own' : 'shared', manifestName: name };
}

/**
 * Is the shared binding installed at the pinned version, and where would it be?
 *
 * `{ present, version, prefix, manifest, manifestName }`, plus `found` when a DIFFERENT version was
 * read. Nothing is loaded and nothing is written.
 */
function detectBinding(options) {
  const settings = isPlainObject(options) ? options : {};
  const fsImpl = settings.fs === undefined || settings.fs === null ? nodeFs : settings.fs;
  const platform = typeof settings.platform === 'string' ? settings.platform : process.platform;
  const arch = typeof settings.arch === 'string' ? settings.arch : process.arch;
  const prefix = bindingPrefix({ agentDir: settings.agentDir });
  if (prefix === null) return { present: false, version: null, prefix: null, manifest: 'absent', manifestName: null };

  const version = versionOf(readText(fsImpl, path.join(prefix, 'node_modules', BINDING_MODULE, 'package.json')));
  const platformPackage = platformPackageOf(prefix, platform, arch);
  const present = version === BINDING_VERSION && platformPackage !== null && isDirectory(fsImpl, platformPackage);
  // Whose manifest the prefix holds, so a confirmation can say the install goes into the agent's own
  // extension directory and a finished install can tell a broken manifest from a good one.
  const { manifest, manifestName } = manifestOf(fsImpl, prefix);
  const answer: { present: boolean; version: any; prefix: any; manifest: any; manifestName: any; found?: any } = { present, version, prefix, manifest, manifestName };
  // A version that is really there and is not the pinned one is named, so a confirmation can say
  // which one a person has instead of claiming nothing is installed.
  if (!present && version !== null && version !== BINDING_VERSION) answer.found = version;
  return answer;
}

/**
 * Whether the graphics backend the binding needs is usable, from `detectGpu`'s output alone.
 *
 * `{ ready, sentence }`: ready on Vulkan (loader and driver) and on Metal; otherwise the ONE fixed
 * sentence naming the missing piece and the remedy, with no package manager in it.
 */
function detectVulkan(options) {
  const settings = isPlainObject(options) ? options : {};
  const gpu = isPlainObject(settings.gpu) ? settings.gpu : {};
  const backend = gpu.backend === 'vulkan' || gpu.backend === 'metal' ? gpu.backend : 'cpu';
  if (backend === 'metal') return { ready: true, sentence: READY_METAL };
  if (backend === 'vulkan') return { ready: true, sentence: READY_VULKAN };

  const vulkan = isPlainObject(gpu.vulkan) ? gpu.vulkan : {};
  const loader = vulkan.loader === true;
  const driver = vulkan.driver === true;
  const missing = !loader && !driver ? NOT_READY.both : (loader ? NOT_READY.driver : NOT_READY.loader);
  const vendor = VENDOR_LABEL[gpu.vendor] ?? 'GPU';
  return {
    ready: false,
    sentence: `Vulkan is not ready on this ${vendor}: ${missing}; install the Vulkan loader and the driver for this GPU from your distribution, then try again.`,
  };
}

/**
 * The ESTIMATE the picker shows: does this entry's file set fit in the detected video memory?
 *
 * It is the sum of the entry's three files against `gpu.vramBytes`, and it says nothing about the
 * working memory a generation really takes (that is not measured anywhere in this package).
 */
function fitOf(entry, gpu) {
  const bytes = totalBytesOf(componentsOf(entry));
  const vram = isPlainObject(gpu) ? gpu.vramBytes : null;
  if (typeof vram !== 'number' || !Number.isFinite(vram) || vram < 0) return 'not checked';
  return bytes <= vram ? 'fits' : 'may not fit';
}

module.exports = {
  agentDirOf,
  detectBinding,
  detectVulkan,
  fitOf,
};
