'use strict';
// T12 (S20 — video-providers-local): the ONE formatter every install confirmation is built from.
//
// S20 was reported with a screenshot: the Piper dialog printed, for each of its seven files, a
// `Download:` line, a `Licence: MIT` line and a `Digest:` line, so the same licence and the same
// digest wording appeared seven times and the dialog filled the screen. The rule that every file is
// NAMED stays; the facts the files share are said ONCE:
//
//   Download: <name>, <bytes>        one line per file still to download, name and size only
//   Total: <bytes>                   one line, the bytes of THIS install
//   Licence: <licence>               one line when every file shares it, else one line per licence
//                                    naming the files that carry it
//   Digest: <policy>, <count>        one line per DISTINCT digest policy, with how many files follow
//                                    it; a policy that only one file follows names that file instead
//   Already installed: <names>       one line, only when something already is
//   Needs <gib> GiB free; installs into <destination>
//
// `extraLines` then follow VERBATIM, for a caller whose confirmation also names something this
// module cannot know (the HyperFrames command, the runtime it needs, where it writes).
//
// This module is PURE: it reads no file, reaches no network and requires nothing from a slice, so the
// Piper engine, the Piper voices and the Wan binding and models all speak through it and a future
// provider cannot reintroduce the repetition. The dialog owns its own title: no line here is one.
//
// A file is `{ name, bytes, licence, digestSource, measuredOn?, installed? }`. Sizes are stated as
// the exact byte count a download is verified against (`2,646,462 bytes`); free disk is binary with
// one decimal (`7.9 GiB`), the unit a person reads on their own volume.

const GIB = 1024 ** 3;
const THOUSANDS = /\B(?=(\d{3})+(?!\d))/g;
const UNSTATED_LICENCE = 'unstated';
const UNSTATED_DATE = 'an unstated date';
const UNSTATED_DIGEST = 'sha256 origin not stated';
const UNSTATED_BYTES = 'an unstated number of bytes';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// The exact byte count, grouped the way a person reads it. A count that is not a whole number of
// bytes is not a size this formatter can state, so it says so rather than rounding.
function formatBytes(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return UNSTATED_BYTES;
  return `${String(bytes).replace(THOUSANDS, ',')} bytes`;
}

function formatGib(bytes) {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  return (value / GIB).toFixed(1);
}

// The ONE sentence per digest policy, so a measured digest is never described as published.
function digestPolicyOf(file) {
  if (file.digestSource === 'published') return 'sha256 published by the publisher';
  if (file.digestSource === 'measured') {
    const day = isNonblankString(file.measuredOn) ? file.measuredOn : UNSTATED_DATE;
    return `sha256 measured by this project on ${day}, not published by the publisher`;
  }
  return UNSTATED_DIGEST;
}

// The files named once each, in the order they were given: a name repeated in the input is the same
// file, and stating it twice would repeat a line.
function filesOf(input) {
  const files = [];
  const seen = new Set();
  for (const candidate of Array.isArray(input) ? input : []) {
    if (!isPlainObject(candidate) || !isNonblankString(candidate.name) || seen.has(candidate.name)) continue;
    seen.add(candidate.name);
    files.push(candidate);
  }
  return files;
}

// One group per key, in the order each key was first seen, so the lines read like the file list.
function groupsOf(files, keyOf) {
  const groups = new Map();
  for (const file of files) {
    const key = keyOf(file);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  return groups;
}

function totalBytesOf(files) {
  return files.reduce((total, file) => total + (Number.isSafeInteger(file.bytes) && file.bytes > 0 ? file.bytes : 0), 0);
}

/**
 * The lines of one install confirmation.
 *
 * `files` lists every file the install concerns, with `installed: true` on the ones already on disk.
 * `destination` and `freeBytes` are the caller's own facts; the free-space line is stated only when
 * it was given both, because a caller that does not know them must not guess them. `extraLines` are
 * the caller's own sentences, printed after the shared ones without being read or reformatted.
 */
type ConfirmationSeam = { files?: any; destination?: any; freeBytes?: any; extraLines?: any };

function sharedConfirmationLines(options: ConfirmationSeam = {}) {
  const settings: ConfirmationSeam = isPlainObject(options) ? options : {};
  const files = filesOf(settings.files);
  const pending = files.filter((file) => file.installed !== true);
  const installed = files.filter((file) => file.installed === true);
  const lines = [];

  for (const file of pending) lines.push(`Download: ${file.name}, ${formatBytes(file.bytes)}`);
  if (files.length > 0) lines.push(`Total: ${formatBytes(totalBytesOf(pending))}`);

  const licences = groupsOf(files, (file) => (isNonblankString(file.licence) ? file.licence : UNSTATED_LICENCE));
  if (licences.size === 1) {
    lines.push(`Licence: ${[...licences.keys()][0]}`);
  } else {
    for (const [licence, group] of licences) {
      lines.push(`Licence: ${licence}: ${group.map((file) => file.name).join(', ')}`);
    }
  }

  for (const [policy, group] of groupsOf(files, digestPolicyOf)) {
    lines.push(group.length === 1
      ? `Digest: ${policy}, ${group[0].name}`
      : `Digest: ${policy}, ${group.length} files`);
  }

  if (installed.length > 0) lines.push(`Already installed: ${installed.map((file) => file.name).join(', ')}`);

  if (isNonblankString(settings.destination) && Number.isFinite(settings.freeBytes)) {
    lines.push(`Needs ${formatGib(settings.freeBytes)} GiB free; installs into ${settings.destination}`);
  }

  for (const extra of Array.isArray(settings.extraLines) ? settings.extraLines : []) {
    if (isNonblankString(extra)) lines.push(extra);
  }

  return lines;
}

module.exports = {
  sharedConfirmationLines,
};
