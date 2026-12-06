'use strict';
// T5 (S9, S10 — video-providers-local): where the local Wan models live.
//
// What this module owns: ONE root, injected by the caller and never chosen here (the caller passes
// the video install root `videoRoots().installRoot`, `<agentDir>/video/models`, the same root the
// piper store writes under). Beneath it, one directory and nothing else:
//
//   <root>/wan/<file>            one component file, once
//   <root>/wan/<file>.sha256     the digest verified at install time
//   <root>/wan/<file>.part       a download in progress; never an installed file
//
// A component file is stored ONCE and shared by every entry that names it: the text encoder and the
// VAE are read by several pool entries, and a second copy would cost gigabytes for nothing.
//
// How the root is read: through the piper store's own helpers. `resolveRoot` is the one check that
// the root and everything above it are real, `ensurePlainDir` creates or reuses the `wan/`
// directory only when every component of it is a real directory (a planted link is refused rather
// than walked through), and `acceptFile` is the ONE place a `.part` becomes an installed file — its
// own size and SHA-256 decide, and a file that fails either is REMOVED. Nothing here re-implements
// that check.
//
// What it answers:
// - `status(entry, root)` is `installed` only when EVERY component file is a regular file of exactly
//   the catalog's byte count AND its digest marker is present. Opening a panel must never hash ten
//   gigabytes, so detection compares the size and the recorded digest; the full digest is checked
//   ONCE, at download. A `.part` file, a wrong size, a missing marker or a missing file answers
//   `not installed` and says which files are missing. A probe reports and never throws.
// - `remove(entry, root)` deletes only the components no OTHER installed entry still needs — the
//   shared encoder stays while the entry that also names it is installed — and returns what it freed
//   and what it kept, with the entry each kept file is still owed to.
//
// The transport is not here: this module moves no byte, and `./download.ts` calls it.

const fs = require('node:fs');
const path = require('node:path');

const { WorkspaceError } = require('../errors.ts');
const { acceptFile, ensurePlainDir, resolveRoot } = require('../piper/store.ts');
const { POOL, componentsOf, entryOf } = require('./catalog.ts');

// The download target while it is still a download, and the marker that records a verified digest.
const PART_SUFFIX = '.part';
const DIGEST_SUFFIX = '.sha256';
// The one directory of this pool beneath the install root.
const MODELS_DIR = 'wan';

// ONE fixed sentence per failure. Nothing from the file system is formatted in, and no path is
// ever printed.
const MESSAGES = Object.freeze({
  install_root_invalid: 'Refused: the Wan models directory is not a directory path this store can use.',
  install_outside_root: 'Refused: that path is not directly inside the Wan models directory.',
  install_write_failed: 'The Wan model could not be written; nothing was installed.',
  install_not_a_file: 'Refused: that path is not a regular file.',
  component_invalid: 'Refused: that Wan component row is incomplete, so nothing was installed.',
  digest_mismatch: 'The downloaded file is not the one the catalog states (sha256); nothing was installed.',
  size_mismatch: 'The downloaded file is not the size the catalog states; nothing was installed.',
});

// The piper store's own refusal codes, in this module's vocabulary. The transport's sentences name
// no file; the downloader decides what a person is told and names it there.
const STORE_CODES = Object.freeze({
  install_digest_mismatch: 'digest_mismatch',
  install_size_mismatch: 'size_mismatch',
  install_not_a_file: 'install_not_a_file',
  install_outside_root: 'install_outside_root',
});

class StoreError extends WorkspaceError {
  constructor(code) {
    super(code, MESSAGES[code] ?? MESSAGES.install_write_failed);
    this.name = 'StoreError';
  }
}

function statsOf(target) {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

// The install root, through the piper store's one check, with this module's own sentence when it is
// not a root this store can use.
function baseOf(root) {
  try {
    return resolveRoot(root);
  } catch {
    throw new StoreError('install_root_invalid');
  }
}

// One component name, judged by STRUCTURE: one path segment, no separator, no control character and
// neither of the two segments that leave the directory. A name that climbs out is refused rather
// than joined.
function checkedName(value) {
  if (typeof value !== 'string'
    || value === ''
    || value === '.'
    || value === '..'
    || /[\u0000-\u001f\u007f]/.test(value)
    || value.includes('/')
    || value.includes('\\')) {
    throw new StoreError('install_outside_root');
  }
  return value;
}

// `<root>/wan`: the one directory of this pool. A read never creates it, and a `wan/` that is a link
// or not a directory is refused, because this module could not then tell where it writes.
function modelsDir(root) {
  const base = baseOf(root);
  const dir = path.join(base, MODELS_DIR);
  const stats = statsOf(dir);
  if (stats === null) return dir;
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new StoreError('install_outside_root');
  return dir;
}

// `<root>/wan/`, created private the first time and reused after that, never through a link.
function ensureModelsDir(root) {
  const base = baseOf(root);
  return ensurePlainDir(base, path.join(base, MODELS_DIR));
}

// One component file, by the name its row states.
function componentPath(root, component) {
  const row = component !== null && typeof component === 'object' ? component : {};
  return path.join(modelsDir(root), checkedName(row.file));
}

function partPathOf(target) {
  return `${target}${PART_SUFFIX}`;
}

function markerPathOf(target) {
  return `${target}${DIGEST_SUFFIX}`;
}

// The digest recorded beside a component, or `null` when nothing readable is recorded there.
function readMarker(target) {
  const stats = statsOf(markerPathOf(target));
  if (stats === null || !stats.isFile()) return null;
  try {
    const text = fs.readFileSync(markerPathOf(target), 'utf8').trim();
    return /^[0-9a-f]{64}$/.test(text) ? text : null;
  } catch {
    return null;
  }
}

// The marker is written beside the file and renamed into place, so a reader never sees a record
// that was half written.
function writeMarker(target, sha256) {
  const where = markerPathOf(target);
  const temporary = `${where}.tmp`;
  try {
    fs.writeFileSync(temporary, `${sha256}\n`, { mode: 0o600 });
    fs.renameSync(temporary, where);
  } catch {
    try {
      fs.unlinkSync(temporary);
    } catch {
      /* a temporary the OS already removed is not a failure */
    }
    throw new StoreError('install_write_failed');
  }
  return where;
}

function isUsableComponent(row) {
  return row !== null && typeof row === 'object'
    && typeof row.file === 'string' && row.file !== ''
    && Number.isSafeInteger(row.bytes) && row.bytes > 0
    && typeof row.sha256 === 'string' && /^[0-9a-f]{64}$/.test(row.sha256);
}

// One component as it is on disk: a regular file of exactly the catalog's byte count, with the
// digest marker that says these bytes were verified when they landed.
function componentStateOf(dir, component) {
  const target = path.join(dir, checkedName(component.file));
  const stats = statsOf(target);
  const present = stats !== null && stats.isFile();
  const installed = present && stats.size === component.bytes && readMarker(target) === component.sha256;
  return { installed, bytes: present ? stats.size : null };
}

function missingBytesOf(rows) {
  const seen = new Set();
  let total = 0;
  for (const row of rows) {
    if (row.installed || seen.has(row.id)) continue;
    seen.add(row.id);
    total += row.bytes;
  }
  return total;
}

// What one entry's install looks like on disk. A probe reports, so an unusable root is simply not an
// installed entry; the entry's own rows decide what the answer means.
function status(value, root) {
  const entryRow = entryOf(value);
  const components = componentsOf(entryRow);
  let dir = null;
  try {
    dir = modelsDir(root);
  } catch {
    dir = null;
  }
  const rows = components.map((component) => {
    const state = dir === null ? { installed: false, bytes: null } : componentStateOf(dir, component);
    return Object.freeze({
      id: component.id,
      file: component.file,
      bytes: component.bytes,
      installed: state.installed,
    });
  });
  const missing = rows.filter((row) => !row.installed);
  return {
    id: entryRow.id,
    state: missing.length === 0 ? 'installed' : 'not installed',
    installedBytes: rows.reduce((sum, row) => sum + (row.installed ? row.bytes : 0), 0),
    missingBytes: missingBytesOf(rows),
    missing: missing.map((row) => row.file),
    components: rows,
  };
}

// The ONE place a `.part` becomes an installed component: the row's own size and SHA-256 decide
// through the piper store's `acceptFile` (a file that fails either is removed), the verified file is
// renamed onto its name, and the digest that was checked is recorded beside it.
async function acceptComponent(options: { component?: any; root?: any } = {}) {
  const settings: { component?: any; root?: any } = options !== null && typeof options === 'object' ? options : {};
  const component = settings.component;
  if (!isUsableComponent(component)) throw new StoreError('component_invalid');
  ensureModelsDir(settings.root);
  const target = componentPath(settings.root, component);
  let accepted;
  try {
    accepted = await acceptFile({
      root: settings.root,
      partial: partPathOf(target),
      target,
      sizeBytes: component.bytes,
      sha256: component.sha256,
    });
  } catch (error) {
    const code = error !== null && typeof error === 'object' ? STORE_CODES[error.code] : undefined;
    throw new StoreError(code ?? 'install_write_failed');
  }
  writeMarker(target, accepted.sha256);
  return accepted;
}

// The leftovers of an earlier attempt: a `.part` file is not an installed component and the next
// install starts clean instead of appending to bytes nobody verified.
function discardPartials(value, root) {
  const entryRow = entryOf(value);
  const removed = [];
  let dir = null;
  try {
    dir = modelsDir(root);
  } catch {
    return { removed };
  }
  for (const component of componentsOf(entryRow)) {
    const part = partPathOf(path.join(dir, checkedName(component.file)));
    const stats = statsOf(part);
    if (stats === null || !stats.isFile()) continue;
    try {
      fs.unlinkSync(part);
      removed.push(component.file);
    } catch {
      throw new StoreError('install_write_failed');
    }
  }
  return { removed };
}

function removeFile(target) {
  const stats = statsOf(target);
  if (stats === null || !stats.isFile()) return 0;
  try {
    fs.unlinkSync(target);
  } catch {
    throw new StoreError('install_write_failed');
  }
  return stats.size;
}

// Remove what this entry installed, and ONLY what no other installed entry still needs. The answer
// states what was freed and what was kept, with the entry every kept file is still owed to.
function remove(value, root) {
  const entryRow = entryOf(value);
  const components = componentsOf(entryRow);
  let dir = null;
  try {
    dir = modelsDir(root);
  } catch {
    dir = null;
  }
  const freed = [];
  const kept = [];
  const others = dir === null
    ? []
    : POOL
      .filter((other) => other.id !== entryRow.id)
      .map((other) => status(other, root))
      .filter((other) => other.state === 'installed');
  for (const component of components) {
    const neededBy = others
      .filter((other) => other.components.some((row) => row.id === component.id))
      .map((other) => other.id);
    if (neededBy.length > 0) {
      kept.push({ file: component.file, bytes: component.bytes, neededBy });
      continue;
    }
    if (dir === null) continue;
    const target = path.join(dir, checkedName(component.file));
    const stats = statsOf(target);
    if (stats === null || !stats.isFile()) continue;
    const bytes = removeFile(target);
    removeFile(markerPathOf(target));
    removeFile(partPathOf(target));
    freed.push({ file: component.file, bytes });
  }
  return {
    id: entryRow.id,
    freed,
    kept,
    freedBytes: freed.reduce((sum, row) => sum + row.bytes, 0),
    keptBytes: kept.reduce((sum, row) => sum + row.bytes, 0),
  };
}

module.exports = {
  DIGEST_SUFFIX,
  MESSAGES,
  PART_SUFFIX,
  StoreError,
  acceptComponent,
  componentPath,
  discardPartials,
  ensureModelsDir,
  modelsDir,
  partPathOf,
  remove,
  status,
};
