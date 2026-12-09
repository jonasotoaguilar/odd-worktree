'use strict';
// The local image runtime, installed ONCE into Pi's own agent directory.
//
// What this module owns: the ONE way a local model install can bring the native runtime along. The
// runtime is `stable-diffusion-cpp-node-api` 0.15.0 — the in-process N-API binding `./runtime.ts`
// loads — and it is NOT a dependency of this package: the root manifest keeps naming no
// `dependencies` at all, and nothing is ever written into it. It is installed where Pi's own files
// live, `<agent dir>/npm`, beside the settings document `../settings.ts` already resolves
// (`PI_CODING_AGENT_DIR` when the environment sets it, else `~/.pi/agent`), and that resolution is
// REUSED here rather than re-derived.
//
// How it is installed, and what is never done:
// - `child_process.execFile` with a FIXED argv and no shell: `npm` on POSIX, `npm.cmd` on `win32`,
//   then `install --prefix <agent dir>/npm stable-diffusion-cpp-node-api@0.15.0 --no-audit --no-fund
//   --loglevel error --ignore-scripts`. Never a command string, so nothing is parsed by a shell;
//   never `exec`. `--ignore-scripts` is what keeps the install from being REFUSED: this pinned,
//   prebuilt binding needs no lifecycle script (its only one, a `preinstall`, short-circuits in a
//   tarball install), while npm fails the whole install outright when a person's npm config enforces
//   an install-script allowlist (`strict-allow-scripts=true`) that does not name this package.
// - The child is bounded (120 s) and its output is CAPTURED, never printed: `execFile` collects
//   stdout and stderr into its callback, and this module formats neither into a message, so no raw
//   npm output, no stack and no path of the child's reaches a person.
// - Nothing is installed anywhere else: no distro package, no downloaded binary outside npm, and no
//   write into this package's own `package.json`.
// - The prebuilt binaries cover linux-x64, linux-arm64, win32-x64, darwin-x64 and darwin-arm64, so no
//   compiler is needed on any of them; that is the package's own claim and this module adds nothing
//   to it.
//
// What a caller gets: `ensureRuntime({ probe, install, env, fs })` answers `{ ok: true }` when the
// binding resolves (before an install and again after one), and otherwise
// `{ ok: false, reason: 'no-npm' | 'install-failed' | 'still-missing', message }` with ONE fixed
// sentence naming the remedy and the exact command, filled in with that prefix. `probe` and `install`
// are seams, so a suite proves every path without npm and without a network.
//
// What this module refuses to do: install a different version, retry, watch or background anything,
// keep the child's stderr, or claim success from npm's exit code alone — an install that "succeeded"
// is only half the promise, and the binding must really resolve afterwards.

const path = require('node:path');
const nodeFs = require('node:fs');
const childProcess = require('node:child_process');
const { createRequire } = require('node:module');

const settings = require('../settings.ts');
const binding = require('../../shared/sd-binding.ts');
const runtime = require('./runtime.ts');

// The one package, the one version and the one directory this build is aligned to, from the module
// the two slices share (`../../shared/sd-binding.ts`): the values are spelled once, there.
const BINDING_MODULE = binding.BINDING_MODULE;
const BINDING_VERSION = binding.BINDING_VERSION;
const BINDING_SPEC = binding.BINDING_SPEC;
const NPM_DIRECTORY = binding.NPM_DIRECTORY;
// The bound on one install: a native prebuilt download, with no interactive prompt.
const NPM_TIMEOUT_MS = 120000;
const NPM_MAX_BUFFER = 1024 * 1024;

function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The one prefix this package installs into: `<agent dir>/npm`, where the agent directory is the one
// `../settings.ts` already resolves for Pi's global document. Reused, never re-derived.
function installPrefix(env: NodeJS.ProcessEnv) {
  // The prefix is the ONE the two slices share (`../../shared/sd-binding.ts`), derived here from the agent
  // directory the settings module already resolves: a second spelling of it would drift.
  return binding.bindingPrefix({ agentDir: path.dirname(settings.documentPath({ document: 'global', env })) });
}

// The exact command a person runs by hand when the automatic install could not happen: the same
// package, the same prefix, and only the automation flags dropped. `--ignore-scripts` is not an
// automation flag and stays, so this command also works where the automatic one was refused.
// The shared functions themselves, not a wrapper: one identity, so no caller can be handed a
// second copy of the command text.
const manualCommand = binding.manualCommand;

// The automation's argv: one array, in one fixed order, so no shell ever sees it and no caller can
// add to it.
const npmArgv = binding.npmArgv;

// The ONE sentence a failed install posts, whichever of the three reasons it was: it names the
// remedy and the exact command, with the path filled in, and carries nothing the child said.
function failureMessage(prefix: string) {
  return `The local image runtime could not be installed, so no model was downloaded: run \`${manualCommand(prefix)}\` and try again.`;
}

// The default runner: a fixed argv through `execFile`, no shell, captured output, one bounded
// attempt. `execFile` and `platform` are injectable so a suite asserts the exact command on both
// platforms without running npm; `{ ok, error }` is all it answers, and the child's stderr is never
// formatted anywhere.
function createNpmInstall(options: unknown) {
  const opts: Record<string, any> = isPlainObject(options) ? options : {};
  const run = typeof opts.execFile === 'function' ? opts.execFile : childProcess.execFile;
  const platform = typeof opts.platform === 'string' ? opts.platform : process.platform;
  const command = platform === 'win32' ? 'npm.cmd' : 'npm';
  return function install(request: unknown) {
    const prefix = isPlainObject(request) && typeof request.prefix === 'string' ? request.prefix : '';
    return new Promise((resolve) => {
      const settled = (error: unknown) => resolve({ ok: error === null || error === undefined, error: error === undefined ? null : error });
      try {
        run(command, npmArgv(prefix), {
          timeout: NPM_TIMEOUT_MS,
          maxBuffer: NPM_MAX_BUFFER,
          windowsHide: true,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        }, settled);
      } catch (error) {
        // A runner that throws synchronously is the same failure as one that answers an error.
        resolve({ ok: false, error });
      }
    });
  };
}

// The binding this build can really generate with: the package's own resolution first (a build that
// has the module beside itself, as a suite injecting `require` does), then the copy under Pi's agent
// directory that `ensureRuntime` installs. `null` when neither resolves.
function resolveBinding(options: unknown) {
  const opts: Record<string, any> = isPlainObject(options) ? options : {};
  const env = opts.env === undefined ? process.env : opts.env;
  const load = typeof opts.require === 'function' ? opts.require : require;
  try {
    const beside = runtime.probeBinding({ require: load });
    if (runtime.isBinding(beside)) return beside;
  } catch {
    // A resolver that throws is the absent case, never a failure of the caller.
  }
  try {
    const scoped = createRequire(path.join(installPrefix(env), 'index.js'));
    const installed = runtime.probeBinding({ require: scoped });
    return runtime.isBinding(installed) ? installed : null;
  } catch {
    return null;
  }
}

// The three outcomes, in the order they are decided: does it resolve already, can npm run
// at all, did the install land, and does the binding resolve NOW. A missing npm is `ENOENT` from the
// spawn itself; every other non-zero answer is `install-failed`; an install that answered success
// while the binding still does not load is `still-missing`, and none of them downloads a model.
async function ensureRuntime(options: unknown) {
  const opts: Record<string, any> = isPlainObject(options) ? options : {};
  const env = opts.env === undefined ? process.env : opts.env;
  const fsImpl = opts.fs === undefined || opts.fs === null ? nodeFs : opts.fs;
  const prefix = installPrefix(env);
  const probe = typeof opts.probe === 'function'
    ? opts.probe
    : () => resolveBinding({ env, require: opts.require });
  const present = () => {
    try {
      return Boolean(probe());
    } catch {
      return false;
    }
  };

  if (present()) return { ok: true };
  try {
    fsImpl.mkdirSync(prefix, { recursive: true });
  } catch {
    return { ok: false, reason: 'install-failed', message: failureMessage(prefix) };
  }

  const install = typeof opts.install === 'function' ? opts.install : createNpmInstall(opts);
  let answer: unknown = null;
  try {
    answer = await install({ prefix, package: BINDING_SPEC });
  } catch (error) {
    answer = { ok: false, error };
  }
  if (!isPlainObject(answer) || answer.ok !== true) {
    const error = isPlainObject(answer) ? answer.error : null;
    const missingNpm = error !== null && error !== undefined && typeof error === 'object' && error.code === 'ENOENT';
    return { ok: false, reason: missingNpm ? 'no-npm' : 'install-failed', message: failureMessage(prefix) };
  }
  // npm's exit code is not the promise: the binding must really resolve now, or nothing is downloaded.
  if (present()) return { ok: true };
  return { ok: false, reason: 'still-missing', message: failureMessage(prefix) };
}

module.exports = {
  BINDING_MODULE,
  BINDING_SPEC,
  BINDING_VERSION,
  NPM_DIRECTORY,
  NPM_TIMEOUT_MS,
  createNpmInstall,
  ensureRuntime,
  failureMessage,
  installPrefix,
  manualCommand,
  npmArgv,
  resolveBinding,
};
