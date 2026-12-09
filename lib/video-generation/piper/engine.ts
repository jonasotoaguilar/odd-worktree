'use strict';
// video-generation: the local voice ENGINE, and the ONE command that installs one.
//
// The user's rule: DETECT an engine that is already installed before asking anyone to install
// anything, and propose an engine install only when it is missing. This module owns both halves of
// that rule, and nothing spawns outside the injected runner.
//
// `resolveEngine({root, platform, run, env, timeoutMs})` answers the FIRST engine that answers:
//   1. this package's own install, `<root>/piper/<platform>/<binary>`, read through the store (no
//      spawn at all) and answered as `{kind:'installed', bin, args: []}`;
//   2. `piper` on PATH, proven by running it with `['-V']` and accepting only output whose first
//      word is `piper`, answered as `{kind:'path', bin:'piper', args: []}`;
//   3. the Python module, proven by running `python3` (on Windows `python` first, then `python3`)
//      with `['-m', 'piper_tts', '-V']`, answered as `{kind:'python', bin, args: ['-m','piper_tts']}`.
// A runner that throws, a timeout, a non-zero exit and any other first word are all "not that
// engine": the next one is asked. Nothing is cached between calls, because the caller decides.
//
// `detectInstaller({platform, run, env, timeoutMs})` answers the installer that will actually run,
// in the order that environment accepts:
//   linux and macOS: `uv`, then `pipx`, each proven with `--version`; the command is
//     `uv tool install piper-tts` or `pipx install piper-tts`. A plain `pip install` is refused by
//     PEP 668 on these hosts, and `brew`/`pacman` are never proposed (no such formula; `pacman -S
//     piper` is an unrelated tool).
//   Windows, where no PEP 668 marker refuses it: `python -m pip`, then `py -m pip`, each proven with
//     `-m pip --version`, then `uv`, then `pipx`; the command is
//     `<interpreter> -m pip install --user piper-tts`.
// The detected answer carries the exact `command` it will run, so the sentence a person reads and
// the argv the code executes cannot disagree.
//
// One fixed sentence per platform family names the engine commands, one sentence says a voice is the
// model an engine reads, and the two "no installer" sentences say which tool family is missing.
// `narrationCommandOf(engine, {model, output, input})` builds the ONE child call narration makes, so a
// Python engine is reached with its own `-m piper_tts` prefix while narration's fixed argv stays the
// same for every engine.

const { PLATFORMS, currentPlatform } = require('./catalog.ts');
const store = require('./store.ts');

const DEFAULT_PROBE_TIMEOUT_MS = 10000;
const VERSION_ARGV = Object.freeze(['-V']);
const PIPER_BIN = 'piper';
const PIPER_MODULE = 'piper_tts';
const PIPER_PACKAGE = 'piper-tts';

// The ONE sentence a person reads when the engine is missing, per platform family. Linux and macOS
// name the two installers that work there; Windows names the one that works there. No sentence ever
// proposes brew, pacman or a plain pip install on linux/macOS.
const ENGINE_SENTENCES = Object.freeze({
  posix: 'The local voice needs the piper engine; install it with uv tool install piper-tts, or with pipx install piper-tts when uv is not available, then run this again.',
  win32: 'The local voice needs the piper engine; install it with pip install piper-tts, then run this again.',
  voice_missing: 'The piper engine is installed and a voice is the model it reads, so the voices are downloaded next.',
  missing_installer: 'The local voice needs the piper engine, and neither uv nor pipx is available to install it; install uv or pipx, then run this again.',
  missing_installer_win32: 'The local voice needs the piper engine, and pip is not available to install it; install Python with pip, then run this again.',
});

// The installer this module detects, in the order each environment prefers it. `probe` is the fixed
// argv that proves the tool runs; `argv` is the fixed command that installs the Python piper module.
// The index is named in every argv, so the tool installs from the one host this slice trusts instead of
// whatever a machine's pip configuration points at. Dependency files still come from the hosts that
// index itself serves; what is closed here is the choice of index.
const PIPER_INDEX = 'https://pypi.org/simple';
const INSTALLERS = Object.freeze({
  uv: Object.freeze({ kind: 'uv', bin: 'uv', probe: Object.freeze(['--version']), argv: Object.freeze(['tool', 'install', '--index-url', PIPER_INDEX, PIPER_PACKAGE]) }),
  pipx: Object.freeze({ kind: 'pipx', bin: 'pipx', probe: Object.freeze(['--version']), argv: Object.freeze(['install', `--pip-args=--index-url ${PIPER_INDEX}`, PIPER_PACKAGE]) }),
  pip: Object.freeze({ kind: 'pip', bin: 'python', probe: Object.freeze(['-m', 'pip', '--version']), argv: Object.freeze(['-m', 'pip', 'install', '--user', '--index-url', PIPER_INDEX, PIPER_PACKAGE]) }),
  py: Object.freeze({ kind: 'py', bin: 'py', probe: Object.freeze(['-m', 'pip', '--version']), argv: Object.freeze(['-m', 'pip', 'install', '--user', '--index-url', PIPER_INDEX, PIPER_PACKAGE]) }),
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isWindows(platform) {
  return typeof platform === 'string' && platform.startsWith('win32');
}

function timeoutOf(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_PROBE_TIMEOUT_MS;
}

function runOptionsOf(settings, timeoutMs) {
  const options: { timeoutMs: any; env?: any } = { timeoutMs };
  if (isPlainObject(settings.env)) options.env = settings.env;
  return options;
}

// The platform family a sentence is chosen for: the catalog key when the host names one, else the
// Node platform, so a host the catalog does not ship for still gets a sentence rather than a guess.
function platformFamilyOf(platform) {
  if (typeof platform === 'string' && platform !== '') return platform;
  const current = currentPlatform();
  return current === null ? process.platform : current;
}

function engineInstallSentence(platform) {
  return isWindows(platformFamilyOf(platform)) ? ENGINE_SENTENCES.win32 : ENGINE_SENTENCES.posix;
}

function missingInstallerSentence(platform) {
  return isWindows(platformFamilyOf(platform))
    ? ENGINE_SENTENCES.missing_installer_win32
    : ENGINE_SENTENCES.missing_installer;
}

// The one sentence that names the installer this code would run, so the text and the argv agree.
function installerInstallSentence(installer) {
  const command = isPlainObject(installer) && typeof installer.command === 'string' ? installer.command.trim() : '';
  if (command === '') return engineInstallSentence(undefined);
  return `The local voice needs the piper engine; install it with ${command}, then run this again.`;
}

// A probe is successful only when the child ran, exited 0 and printed what proves it. `firstWord`
// narrows the acceptance to output that starts with that word; `null` accepts any successful run.
async function probe(run, bin, argv, options, firstWord) {
  if (typeof run !== 'function' || typeof bin !== 'string' || bin === '') return false;
  let result = null;
  try {
    result = await run(bin, argv, options);
  } catch {
    return false;
  }
  if (!isPlainObject(result) || result.status !== 0) return false;
  if (result.error !== null && result.error !== undefined) return false;
  if (firstWord === null || firstWord === undefined) return true;
  const stdout = typeof result.stdout === 'string' ? result.stdout : '';
  return stdout.startsWith(firstWord);
}

// Every platform that can host this package's install, so an unsupported pair skips that step and
// still asks the two engines a person may have installed another way.
function ownInstall(root, platform) {
  if (typeof root !== 'string' || root === '') return null;
  if (typeof platform !== 'string' || !PLATFORMS.includes(platform)) return null;
  let installed = null;
  try {
    installed = store.isInstalled(root, { platform });
  } catch {
    return null;
  }
  if (installed === null || typeof installed.path !== 'string' || installed.path === '') return null;
  return { kind: 'installed', bin: installed.path, args: [] };
}

// The seam an engine resolution reads: the platform it targets, the runner every child goes
// through, the install root the package's own install sits under and the probe bound.
type EngineSeam = { platform?: any; run?: (...args: any[]) => any; root?: any; timeoutMs?: any };

async function resolveEngine(options: EngineSeam = {}) {
  const settings: EngineSeam = isPlainObject(options) ? options : {};
  const platform = settings.platform === undefined ? currentPlatform() : settings.platform;
  const run = settings.run;
  const runOptions = runOptionsOf(settings, timeoutOf(settings.timeoutMs));

  const installed = ownInstall(settings.root, platform);
  if (installed !== null) return installed;

  if (await probe(run, PIPER_BIN, VERSION_ARGV, runOptions, `${PIPER_BIN} `)) {
    return { kind: 'path', bin: PIPER_BIN, args: [] };
  }

  const interpreters = isWindows(platform) ? ['python', 'python3'] : ['python3'];
  for (const bin of interpreters) {
    if (await probe(run, bin, ['-m', PIPER_MODULE, '-V'], runOptions, `${PIPER_BIN} `)) {
      return { kind: 'python', bin, args: ['-m', PIPER_MODULE] };
    }
  }
  return null;
}

// The catalog row of one installer kind, or `null` for a name this module does not run.
function installerSpecOf(kind) {
  return isPlainObject(INSTALLERS[kind]) ? INSTALLERS[kind] : null;
}

// The first installer that answers, with the command it would run. `null` when none answers, which
// is the one case where a person is told which tool family is missing.
async function detectInstaller(options: EngineSeam = {}) {
  const settings: EngineSeam = isPlainObject(options) ? options : {};
  const platform = settings.platform === undefined ? currentPlatform() : settings.platform;
  const run = settings.run;
  if (typeof run !== 'function') return null;
  const runOptions = runOptionsOf(settings, timeoutOf(settings.timeoutMs));
  const order = isWindows(platform) ? ['pip', 'py', 'uv', 'pipx'] : ['uv', 'pipx'];
  for (const kind of order) {
    const spec = installerSpecOf(kind);
    if (spec === null) continue;
    if (!(await probe(run, spec.bin, [...spec.probe], runOptions, null))) continue;
    return {
      kind: spec.kind,
      bin: spec.bin,
      argv: [...spec.argv],
      command: `${spec.bin} ${spec.argv.join(' ')}`,
    };
  }
  return null;
}

/**
 * The ONE child call narration makes, for any engine.
 *
 * The fixed narration argv (`--model <file> --output_file <file>`) stays exactly as narration owns
 * it; the engine contributes its bin and its own argv prefix, which is `-m piper_tts` for the Python
 * module and nothing for the two binaries. `input` is the text narration sends on stdin.
 */
function narrationCommandOf(engine, options: { model?: any; output?: any; input?: any } = {}) {
  const resolved = isPlainObject(engine) ? engine : {};
  const settings: { model?: any; output?: any; input?: any } = isPlainObject(options) ? options : {};
  const args = Array.isArray(resolved.args) ? resolved.args.filter((arg) => typeof arg === 'string') : [];
  return {
    bin: typeof resolved.bin === 'string' && resolved.bin !== '' ? resolved.bin : PIPER_BIN,
    argv: [...args, '--model', settings.model, '--output_file', settings.output],
    input: typeof settings.input === 'string' ? settings.input : null,
  };
}

module.exports = {
  ENGINE_SENTENCES,
  detectInstaller,
  engineInstallSentence,
  installerInstallSentence,
  missingInstallerSentence,
  narrationCommandOf,
  resolveEngine,
};
