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
//
// T6 (S8, S9): a pool entry of the `video` section (the local Wan models) is ready only when the
// shared binding is installed at the pinned version, the graphics backend is usable and every
// component file is in the store. Those three questions are plain file reads — no network, no child
// process, no hash and no native load — and every one of them is bounded and caught here, so a
// detector that hangs or throws answers `not installed` instead of raising into a panel row.

const { optionsOf, sectionIds } = require('./sections.ts');
const auth = require('./auth.ts');
const piperEngine = require('./piper/engine.ts');
const piperInstall = require('./piper/install.ts');
const piperStore = require('./piper/store.ts');
const piperCatalog = require('./piper/catalog.ts');
const hyperframes = require('./compose/hyperframes.ts');
const { detectGpu } = require('../shared/gpu-detect.ts');
const wanCatalog = require('./wan/catalog.ts');
const wanEngine = require('./wan/engine.ts');
const wanStore = require('./wan/store.ts');

const PROBE_TIMEOUT_MS = 30_000;

// The pool entries are the `video` options that need the local engine (S9, L8).
const WAN_IDS = Object.freeze(wanCatalog.POOL.map((entry) => entry.id));

// The answer of a check that never settled in its bound. It is not a fifth state: it reads as
// `not installed`, which is the honest word for "nothing proved it is ready".
const UNANSWERED = Symbol('unanswered');

// One answer, bounded: a detector that throws or never settles costs a row its word, never the panel
// its frame. The rejection is folded into the same unanswered value, so no caller branches twice.
function bounded(answer, timeoutMs) {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return Promise.resolve(answer);
  return new Promise((resolve) => {
    // NOT unref'd: a caller awaits this promise, so the timer that answers it must keep the loop
    // alive. Unref'd, an idle loop drains first and the awaited prompt never answers at all, which
    // is how the bound became a hang on a quiet CI runner.
    const timer = setTimeout(() => resolve(UNANSWERED), timeoutMs);
    Promise.resolve(answer).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(UNANSWERED);
      },
    );
  });
}

function optionById(optionId) {
  for (const section of sectionIds) {
    const found = optionsOf(section).find((option) => option.id === optionId);
    if (found !== undefined) return found;
  }
  return null;
}

// The seams readiness reads, each injectable: the provider registry the auth status comes from, the
// install root and runner, the agent directory, and the four probes a suite replaces.
type ReadinessDeps = {
  registry?: any;
  installRoot?: any;
  run?: (...args: any[]) => any;
  agentDir?: any;
  gpu?: (...args: any[]) => any;
  wan?: any;
  wanTimeoutMs?: any;
  piper?: any;
  doctor?: (...args: any[]) => any;
};

function createReadiness({
  registry,
  installRoot,
  run,
  agentDir,
  gpu = detectGpu,
  wan = {
    detectBinding: wanEngine.detectBinding,
    detectVulkan: wanEngine.detectVulkan,
    status: wanStore.status,
  },
  wanTimeoutMs = PROBE_TIMEOUT_MS,
  piper = {
    isReady: piperInstall.isReady,
    listInstalled: (root) => piperStore.listInstalled(root, piperCatalog.CATALOG),
  },
  doctor = hyperframes.doctor,
}: ReadinessDeps = {}) {
  // The binding prefix's agent directory: the caller's when it states one, else the one the video
  // roots already document (`installRoot` is `<agent dir>/video/models`).
  const bindingAgentDir = typeof agentDir === 'string' && agentDir !== '' ? agentDir : wanEngine.agentDirOf(installRoot);

  // T6 (S8): one pool entry is ready only when the shared binding is there at the pinned version, the
  // graphics backend is usable and every component file is installed. Three plain reads — no network,
  // no child, no hash and no native load — and any detector that throws or never settles answers
  // `not installed` rather than raising into a panel.
  async function wanReady(optionId) {
    const entry = wanCatalog.entryOf(optionId);
    const binding = await wan.detectBinding({ agentDir: bindingAgentDir });
    if (binding === null || typeof binding !== 'object' || binding.present !== true) return 'not installed';
    const detected = await (typeof gpu === 'function' ? gpu() : gpu);
    const vulkan = wan.detectVulkan({ gpu: detected });
    if (vulkan === null || typeof vulkan !== 'object' || vulkan.ready !== true) return 'not installed';
    const state = await wan.status(entry, installRoot);
    return state !== null && typeof state === 'object' && state.state === 'installed' ? 'ready' : 'not installed';
  }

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
    if (WAN_IDS.includes(option.id)) {
      try {
        const answer = await bounded(wanReady(option.id), wanTimeoutMs);
        return answer === 'ready' ? 'ready' : 'not installed';
      } catch {
        return 'not installed';
      }
    }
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
