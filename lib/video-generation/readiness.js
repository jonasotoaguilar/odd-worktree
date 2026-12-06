'use strict';
// video-generation: whether ONE configured option can be used right now (S8, S13).
//
//   createReadiness({ registry, installRoot, run, ... }).probe(optionId, { offline } = {}) -> 'ready' | 'no key' | 'not installed' | 'unconfigured'
//
// It is the `probe` that `resolve.preflight` takes. It reads local state only: the host's stored
// credential status, the files of the local voice, and `ffmpeg -version` / the HyperFrames doctor
// through the injected runner. It never fetches, never installs and never writes.
//
// `offline: true` is the optional second argument of ONE caller: `/video-generation` probes the
// `hyperframes` option while its panel opens, and a probe that may download the package would keep
// that panel waiting on the network. The flag reaches `doctor({ run, offline: true })`, whose argv
// then carries `--no-install`; every other branch, and every probe without the flag, is exactly what
// it was, byte for byte, for the tools that call `probe(optionId)` with no second argument.

const { optionsOf, sectionIds } = require('./sections.js');
const auth = require('./auth.js');
const piperEngine = require('./piper/engine.js');
const piperInstall = require('./piper/install.js');
const piperStore = require('./piper/store.js');
const piperCatalog = require('./piper/catalog.js');
const hyperframes = require('./compose/hyperframes.js');

const PROBE_TIMEOUT_MS = 30_000;

function optionById(optionId) {
  for (const section of sectionIds) {
    const found = optionsOf(section).find((option) => option.id === optionId);
    if (found !== undefined) return found;
  }
  return null;
}

function createReadiness({
  registry,
  installRoot,
  run,
  piper = {
    isReady: piperInstall.isReady,
    listInstalled: (root) => piperStore.listInstalled(root, piperCatalog.CATALOG),
  },
  doctor = hyperframes.doctor,
} = {}) {
  async function binaryPresent(bin, argv) {
    if (typeof run !== 'function') return false;
    try {
      const result = await run(bin, argv, { timeoutMs: PROBE_TIMEOUT_MS });
      return result !== null && typeof result === 'object' && result.status === 0 && !result.error;
    } catch {
      return false;
    }
  }

  async function probe(optionId, options) {
    const offline = options !== null && typeof options === 'object' && options.offline === true;
    const option = optionById(optionId);
    if (option === null) return 'unconfigured';
    if (option.alwaysReady === true) return 'ready';
    if (option.kind === 'api') return auth.serviceStatus(registry, option.service);
    if (option.id === 'piper') {
      try {
        // The engine is resolved the one way the installer resolves it: this package's own install
        // first (no spawn), then `piper` on PATH, then the Python module. Nothing else is spawned.
        let engine = null;
        try {
          engine = await piperEngine.resolveEngine({
            root: installRoot,
            platform: piperCatalog.currentPlatform(),
            run,
            timeoutMs: PROBE_TIMEOUT_MS,
          });
        } catch {
          engine = null;
        }
        if (piper.isReady(installRoot, null, { engine }) !== true) return 'not installed';
        const installed = piper.listInstalled(installRoot);
        return Array.isArray(installed?.voices) && installed.voices.length > 0 ? 'ready' : 'not installed';
      } catch {
        return 'not installed';
      }
    }
    if (option.id === 'ffmpeg') return (await binaryPresent('ffmpeg', ['-version'])) ? 'ready' : 'not installed';
    if (option.id === 'hyperframes') {
      try {
        // The one flag a probe can carry: the panel that opens before any answer arrives asks the
        // doctor not to fetch the package. Without it the call is the one the tools make.
        const report = await (offline ? doctor({ run, offline: true }) : doctor({ run }));
        return report !== null && typeof report === 'object' && report.ok === true ? 'ready' : 'not installed';
      } catch {
        return 'not installed';
      }
    }
    return 'unconfigured';
  }

  return Object.freeze({ probe });
}

module.exports = {
  createReadiness,
};
