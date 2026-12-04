'use strict';
// image-generation T13 (S9): the on-disk half of the local catalog.
//
// What this module owns: ONE root, injected by the caller and never chosen here. Under it, three
// things and nothing else — list what is installed with the REAL byte size on disk, install one
// catalog entry from its source, and remove an installed entry. No suite and no test points at the
// person's disk, because the root is a parameter of every function.
//
// How the root is read: it is resolved ONCE on entry, and it must be a real directory. A link at the
// root, or anywhere on the path that reaches it, means this store cannot tell which directory it
// would be writing into, so the link is refused instead of followed. The same rule then holds for
// every path built beneath the root, through ONE check: a name that climbs out, a name that nests
// under another directory and a directory reached through a link are all `outside_root`. Install,
// list and remove build their paths through that one check, the `.partial` download and the final
// rename included, so a lexical path can never be defeated by a symlink.
//
// What it refuses to do:
// - Reach the network. The transport is injected (`transport`), and a call without one downloads
//   nothing and installs nothing: the install path asks no question and fetches nothing itself, so
//   the confirmation S9 owes belongs to the command layer. `catalog.js` is where the size, the
//   memory and the license a confirmation states come from.
// - Resume anything it does not own. A download lands in the `.partial` file beside the entry, which
//   is the transport's own resume state; this module hands over that path and never reads it first.
//   The integrity checks it makes itself are the entry's own SHA-256 when the catalog states one —
//   which outranks everything else, because a 2% size window on a 4 GB model is ~85 MB of silently
//   wrong weights — and the rounded published size only when no digest is stated. The install result
//   says which check decided (`check: 'hash'` or `check: 'size'`).
// - Overwrite an installed entry, install over a link, or remove anything the catalog does not name.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { LOCAL_MODELS } = require('./catalog.js');

// The published figure and the served file differ only by rounding; anything further is refused.
const SIZE_TOLERANCE = 0.02;

// The download target while it is still a download. The entry's own name never holds partial bytes.
const PARTIAL_SUFFIX = '.partial';

// ONE fixed sentence per failure. Nothing from the file system or the transport is formatted in,
// except the sizes and digests of a mismatch, which are values this module read itself.
const MESSAGES = Object.freeze({
  unknown_model: 'The local catalog has no model with that id.',
  outside_root: 'Refused: that path is not directly inside the local model directory.',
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

// The nearest path that exists: the root itself, or the deepest ancestor it would be created under.
function nearestExisting(base) {
  let current = base;
  for (;;) {
    try {
      const stats = fs.lstatSync(current);
      return { where: current, stats };
    } catch {
      const parent = path.dirname(current);
      // No existing ancestor at all is a root this module cannot reason about.
      if (parent === current) throw new LocalStoreError('outside_root');
      current = parent;
    }
  }
}

// The root every path in this module is built from, resolved ONCE on entry. It must be a real
// directory: `realpath` of its nearest existing path must be that same path, which holds only when
// no component of it is a link. A root that is itself a link, or that is reached through a linked
// directory, is an outbound root link and is refused rather than followed. A root that does not exist
// yet is allowed — install creates it — as long as everything above it is real.
function rootOf(root) {
  if (typeof root !== 'string' || root.trim() === '') throw new LocalStoreError('outside_root');
  const base = path.resolve(root);
  const { where, stats } = nearestExisting(base);
  let real = null;
  try {
    real = fs.realpathSync(where);
  } catch {
    throw new LocalStoreError('outside_root');
  }
  if (real !== where) throw new LocalStoreError('outside_root');
  if (where === base && (!stats.isDirectory() || stats.isSymbolicLink())) {
    throw new LocalStoreError('root_unavailable');
  }
  return base;
}

// Every path this module writes or removes is the resolved root plus one name the catalog states, and
// this is the ONE check that keeps it there. Lexically the name may not climb out or be absolute, and
// the directory that would hold it must resolve to the root itself — so a nested name, an
// intermediate symlinked directory and a root reached through a link are all the same refusal.
function resolveInsideRoot(base, name) {
  if (typeof name !== 'string' || name === '') throw new LocalStoreError('outside_root');
  const target = path.resolve(base, name);
  const relative = path.relative(base, target);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new LocalStoreError('outside_root');
  }
  let holder = null;
  try {
    holder = fs.realpathSync(path.dirname(target));
  } catch {
    throw new LocalStoreError('outside_root');
  }
  if (holder !== base) throw new LocalStoreError('outside_root');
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
    // The resolution comes FIRST and is the same one install and remove make: a name that climbs out,
    // nests under another directory or passes through a link is `outside_root` here too, never a
    // quietly empty listing, because an empty answer would claim a root is clean when it is not.
    const target = resolveInsideRoot(base, name);
    if (!present.has(path.basename(target))) continue;
    const stats = statsOf(target);
    if (stats === null || !stats.isFile()) continue;
    installed.push({ id: entry.id, label: entry.label, path: target, bytes: stats.size });
  }
  return installed;
}

// Install one catalog entry from its own source into the root. The transport writes the bytes; this
// module verifies them — the catalog's digest when it states one, the rounded size only when it does
// not — and then moves the download onto its own name.
async function installModel(options) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const transport = settings.transport;
  if (typeof transport !== 'function') throw new LocalStoreError('no_transport');

  // The root is resolved and validated before anything is created, and the entry is looked up in the
  // catalog before a single byte is fetched.
  const base = rootOf(settings.root);
  const entry = entryOf(settings.id, settings.catalog);
  makeRoot(base);
  const { installed: name, partial: partialName } = namesOf(entry);
  const target = resolveInsideRoot(base, name);
  const download = resolveInsideRoot(base, partialName);

  // An installed entry is never replaced by a download: the person can remove it first, and nothing
  // is downloaded over a model that already works.
  if (statsOf(target) !== null) throw new LocalStoreError('already_installed');
  // The `.partial` file is the transport's resume state, but only a regular file is ever handed
  // over: a link there would write outside the root.
  const existing = statsOf(download);
  if (existing !== null && !existing.isFile()) throw new LocalStoreError('not_a_file');

  try {
    await transport({
      id: entry.id,
      source: entry.source,
      target: download,
      expectedBytes: entry.downloadBytes,
      signal: settings.signal,
    });
  } catch {
    // Whatever the transport said is its own business; this sentence is this module's.
    throw new LocalStoreError('download_failed');
  }

  const written = statsOf(download);
  if (written === null) throw new LocalStoreError('download_failed');
  if (!written.isFile()) throw new LocalStoreError('not_a_file');

  // One check decides, and the result says which. A stated digest outranks the size window: the
  // digest is the exact file, while the size is a published figure rounded to the gigabyte. Only an
  // entry with no digest falls back to the window.
  let check = 'size';
  const expected = declaredHash(entry);
  if (expected !== null) {
    let actual = null;
    try {
      actual = await sha256Of(download);
    } catch {
      throw new LocalStoreError('root_unavailable');
    }
    if (actual !== expected) {
      throw new LocalStoreError('hash_mismatch',
        'The downloaded file is not the one the catalog states (sha256); nothing was installed.');
    }
    check = 'hash';
  } else if (!sizeMatches(entry.downloadBytes, written.size)) {
    throw new LocalStoreError('size_mismatch',
      `The download is ${written.size} bytes, not the ${entry.downloadBytes} the catalog states; nothing was installed.`);
  }

  try {
    fs.renameSync(download, target);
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
  if (statsOf(base) === null) throw new LocalStoreError('not_installed');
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
    // Where the link points is judged by the SAME check, never by an inline comparison: a target
    // outside the root is refused, and only the link itself is ever removed.
    if (resolved === null) throw new LocalStoreError('outside_root');
    resolveInsideRoot(base, path.relative(base, resolved));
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
// `rootOf` already proved every component above it is real, so what this creates is a real directory.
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
