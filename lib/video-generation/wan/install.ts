'use strict';
// T6 (S8, S20 — video-providers-local): the three install layers of the local Wan option.
//
// The order is S8's, and it is the piper option's own order: DETECT first, install only what is
// missing, and say what will be installed before doing it.
//
//   1. Vulkan: detect only. This package installs no system package and names no package manager, so
//      a missing loader or driver is a REFUSAL with one fixed sentence (`engine.ts` owns the words),
//      and the panel shows that sentence without asking anything.
//   2. The binding, when it is missing: `npm` through the injected runner with the shared fixed argv
//      (`lib/sd-binding.js`), bounded at 120 s and wired to the caller's cancel signal, after a
//      confirmation that names the package, the version, the registry, the exact command and — on
//      linux-x64 only, where it was measured — the unpacked size. The prefix is not this package's
//      own directory: it is the agent's extension directory, shared with every extension (S24), and
//      the confirmation says so when the manifest there is not this package's. An exit code alone is
//      not success: the binding must really be on disk afterwards, at the pinned version, with the
//      directory's own manifest still parsing, or the install refuses and no model is fetched.
//   3. The model, through the T5 downloader (`./download.ts`), which skips what is verified, checks
//      the free disk, verifies each digest and forwards its progress. This layer adds no rule of its
//      own and passes the caller's `onProgress` through unchanged.
//
// A cancel at any point throws the slice's existing cancelled shape (the transport's `DownloadError`),
// and nothing is retried anywhere. Everything is injected — the runner, the detector, the model
// installer, the free-space reader — so the whole order is proven with no npm, no GPU and no network.

const { WorkspaceError } = require('../errors.ts');
const { describeGpu, detectGpu } = require('../../shared/gpu-detect.ts');
const {
  BINDING_SPEC,
  BINDING_VERSION,
  bindingPrefix,
  manualCommand,
  npmArgv,
} = require('../../shared/sd-binding.ts');
const { DownloadError } = require('../piper/download.ts');
const { entryOf } = require('./catalog.ts');
const { wanConfirmationLines } = require('./confirmation.ts');
const { agentDirOf, detectBinding, detectVulkan } = require('./engine.ts');
const { installEntry } = require('./download.ts');
const { modelsDir, status } = require('./store.ts');

// The one phase this layer reports while npm runs. A phase is a WORD, never a formatted message: the
// panel's overlay reads it and paints the command beside it.
const ENGINE_PHASE = 'Installing the stable-diffusion binding';
// The bound on one binding install: the same native prebuilt download the image slice bounds at 120 s.
const BINDING_INSTALL_TIMEOUT_MS = 120000;
// The unpacked size the parent measured on 2026-12-06 for linux-x64. It is stated on that one
// platform only, because no other platform's size was measured.
const BINDING_UNPACKED_LINUX = 'about 95 MB unpacked on linux-x64 (measured)';

// ONE fixed sentence per failure this module decides. None of them carries anything a child said, and
// the post-install ones name only the directory a person can already see in the confirmation and the
// command they can run by hand.
const MESSAGES = Object.freeze({
  prefix_missing: 'Refused: the agent directory is unknown, so the stable-diffusion binding cannot be installed.',
  binding_failed: (prefix) =>
    `The stable-diffusion binding could not be installed, so no Wan model was downloaded: run \`${manualCommand(prefix)}\` and try again.`,
  // S24(b): npm said yes, so the binding must really be there now. Each case is ONE sentence naming
  // the directory and the command that can finish or repair it by hand; a manifest that no longer
  // parses is a refusal too, because the directory is shared with every extension the agent has.
  binding_still_missing: (prefix) =>
    `The stable-diffusion binding is still missing from ${prefix} after the install: run \`${manualCommand(prefix)}\` to finish it, then try again.`,
  binding_wrong_version: (prefix) =>
    `The stable-diffusion binding in ${prefix} is not version ${BINDING_VERSION} after the install: run \`${manualCommand(prefix)}\` to replace it, then try again.`,
  binding_manifest_unreadable: (prefix) =>
    `The manifest of ${prefix} no longer parses, so the binding there cannot be trusted: repair that file by hand, then run \`${manualCommand(prefix)}\` and try again.`,
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAborted(signal) {
  return Boolean(signal) && signal.aborted === true;
}

// Nothing of a refused binding install is left to be trusted: there is no half state to report,
// because npm writes into its own prefix and the model layer never starts.
function failed(prefix) {
  return new WorkspaceError('binding_install_failed', MESSAGES.binding_failed(prefix));
}

// A successful child whose result is not on disk: one code for the whole post-install check, because
// the remedy is the same and the sentence says which fact failed.
function unverified(code, prefix) {
  return new WorkspaceError(code, MESSAGES[code](prefix));
}

/**
 * The Wan installer: `confirmation(entryId)` and `install(entryId, { signal, onProgress })`.
 *
 * `detect` answers `{ gpu, binding }` and defaults to `detectGpu()` plus `detectBinding()`;
 * `installModels` defaults to the T5 downloader. `platform` picks `npm` or `npm.cmd` exactly as the
 * image slice's own install does.
 */
function createWanInstaller(options) {
  const settings = isPlainObject(options) ? options : {};
  const root = settings.root;
  const agentDir = typeof settings.agentDir === 'string' && settings.agentDir !== ''
    ? settings.agentDir
    : agentDirOf(root);
  const prefix = bindingPrefix({ agentDir });
  const platform = typeof settings.platform === 'string' ? settings.platform : process.platform;
  // The three-line platform choice the image slice's install makes; it is not exported there, so it
  // is restated here rather than reaching across into the other slice.
  const npm = platform === 'win32' ? 'npm.cmd' : 'npm';
  const run = typeof settings.run === 'function' ? settings.run : null;
  const installModels = typeof settings.installModels === 'function' ? settings.installModels : installEntry;
  const fetchImpl = settings.fetchImpl;
  const freeBytes = settings.freeBytes;
  const detect = typeof settings.detect === 'function'
    ? settings.detect
    : () => ({ gpu: detectGpu(), binding: detectBinding({ agentDir }) });

  // Detection answers per call and a throw is the absent answer: a detector is never a reason to
  // raise inside a confirmation.
  function factsOf() {
    try {
      const facts = detect();
      return isPlainObject(facts) ? facts : {};
    } catch {
      return {};
    }
  }

  // The files of this entry already on disk, in the store's own reading. An unusable root is simply
  // "nothing installed", because a confirmation must still be able to say what will be downloaded.
  function installedNamesOf(entry) {
    try {
      const state = status(entry, root);
      const rows = Array.isArray(state.components) ? state.components : [];
      return rows.filter((row) => row.installed === true).map((row) => row.file);
    } catch {
      return [];
    }
  }

  function destinationOf() {
    if (typeof root !== 'string' || root === '') return null;
    try {
      return modelsDir(root);
    } catch {
      return null;
    }
  }

  // The ONE line about the binding: the package and the version, the registry it comes from, the
  // exact command the install runs, and the measured unpacked size where it was measured. When the
  // prefix's manifest is not this package's, the same line says that directory is the agent's own
  // extension directory, where every other extension lives (S24a): a person deciding about an install
  // into it must read that before saying yes.
  function bindingLine(binding) {
    const size = platform === 'linux' ? `; ${BINDING_UNPACKED_LINUX}` : '';
    const line = `Binding: ${BINDING_SPEC}, from the npm registry: ${manualCommand(prefix)}${size}`;
    if (binding.manifest !== 'shared') return line;
    return `${line}. This is the agent's extension directory ${prefix}, where the other extensions live.`;
  }

  async function confirmation(entryId) {
    const entry = entryOf(entryId);
    const facts = factsOf();
    // The Vulkan question is FIRST and it is asked before anything else is said (S8 layer 1).
    const vulkan = detectVulkan({ gpu: facts.gpu });
    if (!vulkan.ready) return { mode: 'refused', command: null, lines: [vulkan.sentence] };
    if (prefix === null) return { mode: 'refused', command: null, lines: [MESSAGES.prefix_missing] };

    const binding = isPlainObject(facts.binding) ? facts.binding : { present: false, version: null };
    const lines = [describeGpu(facts.gpu)];
    if (binding.present !== true) lines.push(bindingLine(binding));
    const destination = destinationOf();
    const modelLines = wanConfirmationLines(entry, {
      installed: installedNamesOf(entry),
      ...(destination === null ? {} : { destination }),
    });
    lines.push(...modelLines);
    return {
      mode: binding.present === true ? 'models' : 'binding',
      command: binding.present === true ? null : manualCommand(prefix),
      lines,
    };
  }

  // Layer 2: npm with the shared fixed argv, announced once, bounded, and verified on disk after.
  async function installBinding(installOptions) {
    const command = manualCommand(prefix);
    if (typeof installOptions.onProgress === 'function') {
      try {
        installOptions.onProgress({ phase: ENGINE_PHASE, command });
      } catch {
        // The caller's own renderer never decides the outcome of an install.
      }
    }
    if (typeof run !== 'function') throw failed(prefix);
    let outcome = null;
    try {
      outcome = await run(npm, npmArgv(prefix), { timeoutMs: BINDING_INSTALL_TIMEOUT_MS, signal: installOptions.signal });
    } catch (error) {
      outcome = { status: null, error: error ?? new Error('run_failed') };
    }
    // Cancelled is read FIRST: an abort kills the child, so its result looks like a failure, and a
    // person who said stop must read that they stopped, not that the install broke.
    if (isAborted(installOptions.signal)) throw new DownloadError('cancelled');
    if (!isPlainObject(outcome) || outcome.status !== 0 || (outcome.error !== null && outcome.error !== undefined)) {
      throw failed(prefix);
    }
    // npm's exit code is not the promise: the binding must really be there now, at the pinned version,
    // and the directory's own manifest must still parse. That directory is the agent's extension one
    // (S24), so a manifest this run broke is a refusal naming it, never a silent success; a shared
    // manifest that still parses is exactly the healthy case and passes.
    const after = factsOf();
    const binding = isPlainObject(after.binding) ? after.binding : {};
    if (binding.manifest === 'unreadable') throw unverified('binding_manifest_unreadable', prefix);
    if (binding.present === true) return;
    if (typeof binding.version === 'string' && binding.version !== BINDING_VERSION) {
      throw unverified('binding_wrong_version', prefix);
    }
    throw unverified('binding_still_missing', prefix);
  }

  async function install(entryId, options) {
    const installOptions = isPlainObject(options) ? options : {};
    const entry = entryOf(entryId);
    if (isAborted(installOptions.signal)) throw new DownloadError('cancelled');

    const facts = factsOf();
    const vulkan = detectVulkan({ gpu: facts.gpu });
    if (!vulkan.ready) throw new WorkspaceError('vulkan_missing', vulkan.sentence);
    if (prefix === null) throw new WorkspaceError('binding_prefix_missing', MESSAGES.prefix_missing);

    const binding = isPlainObject(facts.binding) ? facts.binding : { present: false };
    const bindingInstalled = binding.present !== true;
    if (bindingInstalled) await installBinding(installOptions);

    const models = await installModels(entry, {
      root,
      fetchImpl,
      freeBytes,
      signal: installOptions.signal,
      // The downloader's events are the caller's events: this layer adds nothing and changes nothing.
      onProgress: installOptions.onProgress,
    });
    const downloaded = isPlainObject(models) && Array.isArray(models.downloaded) ? models.downloaded : [];
    return {
      id: entry.id,
      bindingInstalled,
      installed: bindingInstalled || downloaded.length > 0,
      models,
    };
  }

  return { confirmation, install };
}

module.exports = {
  BINDING_INSTALL_TIMEOUT_MS,
  ENGINE_PHASE,
  MESSAGES,
  createWanInstaller,
};
