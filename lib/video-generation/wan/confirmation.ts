'use strict';
// T5 (S20 — video-providers-local): the short confirmation a person reads before a model install.
//
// S20 fixes the shape, because the shipped Piper dialog repeated the same licence and the same digest
// wording once per file. Here the facts shared by every file are said ONCE:
//
//   Download: <file>, <size>            one line per file still to download, name and size only
//   Total: <size>                       one line, the bytes of THIS install
//   Licence: Apache-2.0, declared on each model card
//   Digest: sha256 published by the publisher, checked after each download
//   Already installed: <file>, <file>   one line, only when something is
//   Needs <gib> GiB free; installs into <directory>
//
// The dialog owns its own title: no line here is one. A file already installed is listed on that one
// line and is not downloaded, so the total and the free-space need count only what the install owes.
//
// T12 moved the shape itself into `../install-confirmation.ts`, the ONE formatter the Piper engine,
// the Piper voices, the HyperFrames dialog and these models all speak through. This module keeps what
// is the Wan pool's own: which components an entry has, which of them are installed, and the licence
// source its model cards declare.

const { LICENCE_SOURCE, componentsOf, requiredFreeBytes, totalBytesOf } = require('./catalog.ts');
const { sharedConfirmationLines } = require('../install-confirmation.ts');

// Where the models land when the caller does not state the directory itself: the one path the video
// install root names, relative to the agent directory the package already uses.
const DEFAULT_DESTINATION = 'the agent directory, video/models/wan';

function installedNamesOf(components, installed) {
  const asked = new Set(installed.filter((name) => typeof name === 'string' && name !== ''));
  return components.filter((component) => asked.has(component.file)).map((component) => component.file);
}

/**
 * The lines of one pool entry's install confirmation.
 *
 * `installed` is the list of component file names already on disk; `destination` is the directory the
 * install writes into (the caller's real path, else the documented one).
 */
function wanConfirmationLines(entry, options: { installed?: any; destination?: any } = {}) {
  const settings: { installed?: any; destination?: any } = options !== null && typeof options === 'object' ? options : {};
  const installed = Array.isArray(settings.installed) ? settings.installed : [];
  const destination = typeof settings.destination === 'string' && settings.destination !== ''
    ? settings.destination
    : DEFAULT_DESTINATION;
  const components = componentsOf(entry);
  const already = installedNamesOf(components, installed);
  const done = new Set(already);
  const pending = components.filter((component) => !done.has(component.file));

  return sharedConfirmationLines({
    files: components.map((component) => ({
      name: component.file,
      bytes: component.bytes,
      // The pool's licence is one sentence: the licence itself and where it was read.
      licence: `${component.licence}, ${LICENCE_SOURCE}`,
      digestSource: component.digestSource,
      measuredOn: component.measuredOn,
      installed: done.has(component.file),
    })),
    destination,
    freeBytes: requiredFreeBytes(totalBytesOf(pending)),
  });
}

module.exports = {
  wanConfirmationLines,
};
