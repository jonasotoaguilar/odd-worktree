'use strict';
// L9 (video-providers-local): the ONE npm binding both slices install, stated once.
//
// `stable-diffusion-cpp-node-api` 0.15.0 is the in-process runtime the image slice's local generation
// loads and the runtime the video slice's Wan generation will load. Both want it in the SAME place —
// `<agent dir>/npm`, beside Pi's own files — so a person who installed it for image generation
// installs nothing for video and the reverse.
//
// Therefore the name, the version, the prefix, the automation's fixed argv and the exact command a
// person runs by hand live HERE, outside both slices (like `lib/gpu-detect.js`): this module requires
// neither slice, so the two cannot depend on each other through it, and `--ignore-scripts` (S23) is
// spelled once for both. `lib/image-generation/local/runtime-install.js` re-exports these names
// unchanged, so every existing text and test of that slice stays identical; the video slice reads
// them directly.
//
// Nothing here runs a command, reads a file or touches a network. It is constants and two pure
// builders, and `bindingPrefix` answers `null` — never a relative path — when no agent directory was
// given.

const path = require('node:path');

const BINDING_MODULE = 'stable-diffusion-cpp-node-api';
const BINDING_VERSION = '0.15.0';
const BINDING_SPEC = `${BINDING_MODULE}@${BINDING_VERSION}`;
// The directory, inside Pi's agent directory, the binding is installed under.
const NPM_DIRECTORY = 'npm';

// The one prefix both slices install into: `<agent dir>/npm`.
function bindingPrefix(options) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const agentDir = typeof settings.agentDir === 'string' ? settings.agentDir : '';
  if (agentDir === '') return null;
  return path.join(agentDir, NPM_DIRECTORY);
}

// The exact command a person runs by hand when the automatic install could not happen: the same
// package, the same prefix, and only the automation flags dropped. `--ignore-scripts` is not an
// automation flag: it is what lets the install through a policy that refuses a third party's
// lifecycle scripts, and the package needs none (its prebuilt binary ships in the platform package).
function manualCommand(prefix) {
  return `npm install --prefix ${prefix} ${BINDING_SPEC} --ignore-scripts`;
}

// The automation's argv: one array, in one fixed order, so no shell ever sees it and no caller can
// add to it.
function npmArgv(prefix) {
  return ['install', '--prefix', prefix, BINDING_SPEC, '--no-audit', '--no-fund', '--loglevel', 'error', '--ignore-scripts'];
}

module.exports = {
  BINDING_MODULE,
  BINDING_SPEC,
  BINDING_VERSION,
  NPM_DIRECTORY,
  bindingPrefix,
  manualCommand,
  npmArgv,
};
