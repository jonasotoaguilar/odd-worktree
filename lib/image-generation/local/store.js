'use strict';
// image-generation T13 (S9): the on-disk half of the local catalog.
//
// What this module owns: ONE root, injected by the caller and never chosen here. Under it, three
// things and nothing else — list what is installed with the REAL byte size on disk, install one
// catalog entry from its source, and remove an installed entry. No suite and no test points at the
// person's disk, because the root is a parameter of every function.
//
// What it refuses to do:
// - Reach the network. The transport is injected (`transport`), and a call without one downloads
//   nothing and installs nothing: the install path asks no question and fetches nothing itself, so
//   the confirmation S9 owes belongs to the command layer. `catalog.js` is where the size, the
//   memory and the license a confirmation states come from.
// - Resume or verify anything it does not own. A download lands in the `.partial` file beside the
//   entry, which is the transport's own resume state; this module hands over that path and never
//   reads it first. The integrity checks it makes itself are the final size against the catalog
//   and, when the entry states one, the file's own SHA-256 — a 2% size window on a 4 GB model is
//   ~85 MB of silently wrong weights, so a stated hash outranks the size and the install result says
//   which check decided (`check: 'hash'` or `check: 'size'`). It fails closed on both.
// - Overwrite an installed entry, install over a link, or remove anything the catalog does not name.
//
// The size check is a tolerance, deliberately: the catalog's figures are the published sizes
// rounded to the gigabyte figure their model cards state, so a byte-exact comparison would refuse
// every real download. A truncated download is off by far more than this — but wrong weights of the
// right size are not, which is what the catalog's optional SHA-256 is for.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { LOCAL_MODELS } = require('./catalog.js');

// The published figure and the served file differ only by rounding; anything further is refused.
const SIZE_TOLERANCE = 0.02;

// The download target while it is still a download. The entry's own name never holds partial bytes.
const PARTIAL_SUFFIX = '.partial';

// ONE fixed sentence per failure. Nothing from the file system or the transport is formatted in,
// except the sizes of a size mismatch, which are two numbers this module read itself.
const MESSAGES = Object.freeze({
  unknown_model: 'The local catalog has no model with that id.',
  outside_root: 'Refused: that path is outside the local model directory.',
  root_unavailable: 'The local model directory could not be created or used.',
  not_installed: 'That local model is not installed.',
  already_installed: 'That local model is already installed; remove it first.',
  not_a_file: 'Refused: that entry is not a regular file.',
  no_transport: 'No download transport was given, so nothing was downloaded.',
  download_failed: 'The download did not finish, so nothing was installed.',
  size_mismatch: 'The downloaded file does not match the size the catalog states.',
  hash_mismatch: 'The downloaded file is not the one the catalog states (sha256).',
});

class LocalStoreError extends Error {
  constructor(code, message) {
    super(message === undefined ? MESSAGES[code] ?? MESSAGES.download_failed : message);
    this.name = 'LocalStoreError';
    this.code = code;
  }
}

// The one root every path here starts from. An empty or non-string root would resolve to the current
// directory, which is never the local model directory, so it is refused as outside the root.
function rootOf(root) {
  if (typeof root !== 'string' || root.trim() === '') throw new LocalStoreError('outside_root');
  return path.resolve(root);
}

// Every path this module writes or removes is the root plus a name the catalog states, and this is
// the ONE check that keeps it there: a name that climbs out, an absolute name and the root itself are
// all the same refusal.
function resolveInsideRoot(root, name) {
  const base = rootOf(root);
  if (typeof name !== 'string' || name === '') throw new LocalStoreError('outside_root');
  const target = path.resolve(base, name);
  const relative = path.relative(base, target);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new LocalStoreError('outside_root');
  }
  return target;
}

// One catalog entry by id, or the refusal. Nothing outside the catalog is installed or removed, so
// this is the only way a file name is ever built.
function entryOf(id, catalog) {
  const entries = Array.isArray(catalog) ? catalog : LOCAL_MODELS;
  for (const entry of entries) {
    if (entry !== null && typeof entry === 'object' && entry.id === id) return entry;
  }
  throw new LocalStoreError('unknown_model');
}

// The ONE place a name under the root is derived: the catalog entry names it, from its stable id and
// the weights format it ships in, and a download carries that same name while it is still a download.
// Listing, installing and removing all read their name from here, so a resumed download can never
// land on a name the catalog does not name.
function namesOf(entry) {
  const installed = `${entry.id}.${entry.format}`;
  return { installed, partial: `${installed}${PARTIAL_SUFFIX}` };
}

// The catalog's own integrity statement, when it states one. `null` when the entry carries no hash.
function declaredHash(entry) {
  return typeof entry.sha256 === 'string' ? entry.sha256.trim().toLowerCase() : null;
}

// The file's SHA-256, read in chunks so a multi-gigabyte model is never held in memory.
async function sha256Of(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function sizeMatches(expected, actual) {
  if (typeof expected !== 'number' || !Number.isFinite(expected) || expected <= 0) return false;
  return Math.abs(actual - expected) <= expected * SIZE_TOLERANCE;
}

// Lstat, so a link is never followed: only a regular file is ever the model, the download or the
// entry this module removes.
function statsOf(target) {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

// What is installed, in catalog order, with the size actually on disk. A root that does not exist yet
// holds nothing, and listing it creates nothing; a name the catalog does not state, a link and a
// directory are not installed models. `catalog` is the same entry list the other two functions take,
// so a caller that installed from its own list lists from it too.
function listInstalled(root, catalog) {
  const base = rootOf(root);
  let names = [];
  try {
    names = fs.readdirSync(base);
  } catch {
    return [];
  }
  const present = new Set(names);
  const entries = Array.isArray(catalog) ? catalog : LOCAL_MODELS;
  const installed = [];
  for (const entry of entries) {
    const { installed: name } = namesOf(entry);
    if (!present.has(name)) continue;
    const target = resolveInsideRoot(base, name);
    const stats = statsOf(target);
    if (stats === null || !stats.isFile()) continue;
    installed.push({ id: entry.id, label: entry.label, path: target, bytes: stats.size });
  }
  return installed;
}

// Install one catalog entry from its own source into the root. The transport writes the bytes; this
// module verifies the finished size against the catalog, then moves the download onto its own name.
async function installModel(options) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const transport = settings.transport;
  if (typeof transport !== 'function') throw new LocalStoreError('no_transport');

  const base = rootOf(settings.root);
  const entry = entryOf(settings.id, settings.catalog);
  const { installed: name, partial: partialName } = namesOf(entry);
  const target = resolveInsideRoot(base, name);
  const partial = resolveInsideRoot(base, partialName);

  // An installed entry is never replaced by a download: the person can remove it first, and nothing
  // is downloaded over a model that already works.
  if (statsOf(target) !== null) throw new LocalStoreError('already_installed');
  // The `.partial` file is the transport's resume state, but only a regular file is ever handed
  // over: a link there would write outside the root.
  const existing = statsOf(partial);
  if (existing !== null && !existing.isFile()) throw new LocalStoreError('not_a_file');

  makeRoot(base);
  try {
    await transport({
      id: entry.id,
      source: entry.source,
      target: partial,
      expectedBytes: entry.downloadBytes,
      signal: settings.signal,
    });
  } catch {
    // Whatever the transport said is its own business; this sentence is this module's.
    throw new LocalStoreError('download_failed');
  }

  const written = statsOf(partial);
  if (written === null) throw new LocalStoreError('download_failed');
  if (!written.isFile()) throw new LocalStoreError('not_a_file');
  if (!sizeMatches(entry.downloadBytes, written.size)) {
    throw new LocalStoreError('size_mismatch',
      `The download is ${written.size} bytes, not the ${entry.downloadBytes} the catalog states; nothing was installed.`);
  }

  // A size inside the tolerance is not proof these are the weights the catalog names. When the entry
  // states a hash, the file must BE that file, and the result says which check decided.
  let check = 'size';
  const expected = declaredHash(entry);
  if (expected !== null) {
    let actual = null;
    try {
      actual = await sha256Of(partial);
    } catch {
      throw new LocalStoreError('root_unavailable');
    }
    if (actual !== expected) {
      throw new LocalStoreError('hash_mismatch',
        'The downloaded file is not the one the catalog states (sha256); nothing was installed.');
    }
    check = 'hash';
  }

  try {
    fs.renameSync(partial, target);
  } catch {
    throw new LocalStoreError('root_unavailable');
  }
  return { id: entry.id, label: entry.label, path: target, bytes: written.size, check };
}

// Remove one installed catalog entry, and nothing else. A name the catalog does not state is refused
// before the disk is read; a link is never followed, and is removed only when its target is inside
// the root; a directory is never removed.
function removeModel(options) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const base = rootOf(settings.root);
  const entry = entryOf(settings.id, settings.catalog);
  const { installed: name } = namesOf(entry);
  const target = resolveInsideRoot(base, name);

  const stats = statsOf(target);
  if (stats === null) throw new LocalStoreError('not_installed');

  if (stats.isSymbolicLink()) {
    let resolved = null;
    try {
      resolved = fs.realpathSync(target);
    } catch {
      resolved = null;
    }
    const relative = resolved === null ? null : path.relative(base, resolved);
    if (relative === null || relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new LocalStoreError('outside_root');
    }
    try {
      fs.unlinkSync(target);
    } catch {
      throw new LocalStoreError('not_installed');
    }
    return { id: entry.id, path: target };
  }

  if (!stats.isFile()) throw new LocalStoreError('not_a_file');
  try {
    fs.unlinkSync(target);
  } catch {
    throw new LocalStoreError('not_installed');
  }
  return { id: entry.id, path: target };
}

// The root is the one directory this module owns, created private the first time an install needs it.
function makeRoot(base) {
  try {
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  } catch {
    throw new LocalStoreError('root_unavailable');
  }
}

module.exports = {
  LocalStoreError,
  MESSAGES,
  PARTIAL_SUFFIX,
  SIZE_TOLERANCE,
  installModel,
  listInstalled,
  removeModel,
  resolveInsideRoot,
};
