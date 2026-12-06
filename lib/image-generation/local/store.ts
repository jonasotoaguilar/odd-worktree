'use strict';
// image-generation T13 (S9), T18 and T29 (S33b): the on-disk half of the local catalog.
//
// What this module owns: ONE root, injected by the caller and never chosen here. Under it, four
// things and nothing else — list what is installed with the REAL byte size on disk, install one
// catalog entry from its sources, remove an installed entry, and report which catalog file names are
// already present. No suite and no test points at the person's disk, because the root is a parameter
// of every function.
//
// AN ENTRY IS A LIST OF FILES (T29). Each catalog component states its own published file name, its
// source, its byte count and its SHA-256, and this module builds every path from that name alone:
// install fetches only the components that are not already there (its requirements' files first, so
// a LoRA preset pulls its base checkpoint in the same run), verifies each one by its own digest, and
// publishes the entry as installed only when every component of the closure — its own and its
// requirements' — is present. Remove deletes only the files THIS entry owns and refuses, with one
// fixed sentence, while another installed entry requires it. A single-file entry is a one-component
// entry, and its file name is the very name it always had, so an install from before this unit is
// still seen as installed.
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
//   the confirmation S9 owes belongs to the command layer. `catalog.ts` is where the size, the
//   memory, the licence and the components a confirmation states come from.
// - Resume anything it does not own. A download lands in the `.partial` file beside its component,
//   which is the transport's own resume state; this module hands over that path and never reads it
//   first. The integrity checks it makes itself are the component's own SHA-256 — which outranks
//   everything else, because a 2% size window on a 4 GB model is ~85 MB of silently wrong weights —
//   and the rounded published size only when no digest is stated. The install result says which check
//   decided (`check: 'hash'` or `check: 'size'`).
// - Report progress as the PHASES it really enters (T36/S36): `downloading` while the transport moves
//   bytes, `verifying` while the digest is checked and `publishing` while each file takes its name,
//   with the component's own declared bytes and the whole set's. A source that declared no length
//   gets no percentage and no set total; nothing here invents a denominator.
// - Overwrite an installed entry, install over a link, or remove anything the catalog does not name.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const {
  LOCAL_MODELS,
  closureOf,
  componentsOf,
  filesOf,
} = require('./catalog.ts');

// The published figure and the served file differ only by rounding; anything further is refused.
const SIZE_TOLERANCE = 0.02;

// The download target while it is still a download. The component's own name never holds partial
// bytes.
const PARTIAL_SUFFIX = '.partial';

// ONE fixed sentence per failure. Nothing from the file system or the transport is formatted in,
// except the sizes and digests of a mismatch, which are values this module read itself, and the two
// labels of the `required_by` refusal, which are catalog data.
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
  required_by: 'That local model is needed by an installed entry; remove that one first.',
});

class LocalStoreError extends Error {
  declare code: string;

  constructor(code, message?) {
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

// The catalog's own integrity statement for one component. `null` when the component carries no hash
// (a synthetic fixture); every shipped component states one.
function declaredHash(component) {
  return typeof component.sha256 === 'string' ? component.sha256.trim().toLowerCase() : null;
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

// The published file names already under the root, and only the ones that really are regular files:
// a directory or a link at a catalog name is never a file an install may skip. Listing only: nothing
// is created, and a root that does not exist yet holds nothing.
function presentFiles(root) {
  const base = rootOf(root);
  let names = [];
  try {
    names = fs.readdirSync(base);
  } catch {
    return new Set();
  }
  const present = new Set();
  for (const name of names) {
    const stats = statsOf(path.join(base, name));
    if (stats !== null && stats.isFile()) present.add(name);
  }
  return present;
}

// One resolved file of an entry: its role, the catalog name, the path it lives at, whether that path
// really holds a regular file, and which entry's component list states it (so a reused base file is
// distinguishable from the entry's own). The resolution happens for EVERY catalog name, present or
// not, so listing applies the same containment rule install and remove do.
function describeFile(base, owner, component, present) {
  const target = resolveInsideRoot(base, component.file);
  const stats = present.has(component.file) ? statsOf(target) : null;
  const isFile = stats !== null && stats.isFile();
  return {
    role: component.role,
    file: component.file,
    path: target,
    bytes: isFile ? stats.size : 0,
    entryId: owner.id,
    present: isFile,
  };
}

// What is installed, in catalog order, with the size actually on disk. A root that does not exist yet
// holds nothing, and listing it creates nothing; a name the catalog does not state, a link and a
// directory are not installed models. An entry counts as installed only when EVERY component of its
// closure — its own and its requirements' — is present, so a preset can never be offered as installed
// while the base it needs is missing.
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
    if (entry === null || typeof entry !== 'object') continue;
    const own = componentsOf(entry);
    if (own.length === 0) continue;
    const components = own.map((component) => describeFile(base, entry, component, present));
    const files = filesOf(entry, entries).map((item) => describeFile(base, item.owner, item.component, present));
    if (!components.every((file) => file.present) || !files.every((file) => file.present)) continue;
    installed.push({
      id: entry.id,
      label: entry.label,
      focus: entry.focus,
      // The first component of an entry owns its name on disk, and its path is the one a caller that
      // only wants "the model file" reads. `files` is everything the runtime must load.
      path: components[0].path,
      bytes: components.reduce((sum, file) => sum + file.bytes, 0),
      components: components.map((file) => ({ role: file.role, file: file.file, path: file.path, bytes: file.bytes, entryId: file.entryId })),
      files: files.map((file) => ({ role: file.role, file: file.file, path: file.path, bytes: file.bytes, entryId: file.entryId })),
    });
  }
  return installed;
}

// One progress report, as the store really knows it: the phase it is in, the component it is on, the
// bytes the transport declared for it and the bytes this install has written as a whole. A fraction
// exists only where a length was declared — `totalBytes` is the transport's own number, so a source
// that declares none gets no percentage and no set total either, and nothing here invents one.
// `components` is how many files this install fetches, so a caller can tell one file's bytes from a
// set's, and `label` is the owning entry's — the component a person is really waiting for, which for
// a preset's base is that base's own name.
// One progress report, as the store really knows it. The fraction fields exist only where the
// transport declared a length, so each is optional and none is invented.
interface LocalProgressEvent {
  phase: any;
  file: any;
  label: any;
  receivedBytes: any;
  overallReceivedBytes: any;
  components: any;
  totalBytes?: any;
  percent?: any;
  overallTotalBytes?: any;
}

function progressEvent(phase, item, receivedBytes, totalBytes, writtenBytes, facts) {
  const event: LocalProgressEvent = {
    phase,
    file: item.component.file,
    label: item.owner.label,
    receivedBytes,
    overallReceivedBytes: writtenBytes + receivedBytes,
    components: facts.count,
  };
  if (totalBytes !== null) {
    event.totalBytes = totalBytes;
    event.percent = Math.min(100, Math.max(0, Math.floor((receivedBytes * 100) / totalBytes)));
    if (facts.total !== null) event.overallTotalBytes = facts.total;
  }
  return event;
}

// The catalog's own figure for every file this install fetches, or `null` when one of them states no
// size: a set's total is the sum of the sizes it was given, never a figure made up for the hole.
function plannedTotalOf(plan) {
  let total = 0;
  for (const item of plan) {
    const size = item.component.downloadBytes;
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return null;
    total += size;
  }
  return total;
}

// Install one catalog entry from its own source into the root. The transport writes the bytes; this
// module verifies them — the component's digest when it states one, the rounded size only when it
// does not — and then moves each download onto its own name. Only the missing components are fetched,
// its requirements' first.
async function installModel(options) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const transport = settings.transport;
  if (typeof transport !== 'function') throw new LocalStoreError('no_transport');

  // The root is resolved and validated before anything is created, and the entry is looked up in the
  // catalog before a single byte is fetched.
  const base = rootOf(settings.root);
  const entries = Array.isArray(settings.catalog) ? settings.catalog : LOCAL_MODELS;
  const entry = entryOf(settings.id, entries);
  makeRoot(base);

  // The plan is the closure — requirements first, the entry last — and everything already present is
  // skipped. A `.partial` beside a missing component is the transport's resume state, but only a
  // regular file is ever handed over: a link there would write outside the root.
  const closureFiles = filesOf(entry, entries);
  const plan = [];
  let ownTarget = '';
  for (const item of closureFiles) {
    const target = resolveInsideRoot(base, item.component.file);
    if (item.owner === entry && ownTarget === '') ownTarget = target;
    const existing = statsOf(target);
    if (existing !== null) {
      if (!existing.isFile()) throw new LocalStoreError('not_a_file');
      // A file already at the catalog name is not replaced by a download: the person can remove it
      // first, and nothing is downloaded over a model that already works.
      continue;
    }
    const partial = resolveInsideRoot(base, `${item.component.file}${PARTIAL_SUFFIX}`);
    const resume = statsOf(partial);
    if (resume !== null && !resume.isFile()) throw new LocalStoreError('not_a_file');
    plan.push({ ...item, target, partial });
  }
  // Nothing is missing, so the whole closure is installed and nothing may be downloaded over it.
  if (plan.length === 0) throw new LocalStoreError('already_installed');

  let bytes = 0;
  const checks = new Set();
  const written = [];
  // T36 (S36): the install reports what a panel needs to draw it, phase by phase, and the report is
  // best effort — a caller's renderer never decides whether the install happens.
  const onProgress = typeof settings.onProgress === 'function' ? settings.onProgress : null;
  const planFacts = { count: plan.length, total: plannedTotalOf(plan) };
  const report = (event) => {
    if (onProgress === null) return;
    try {
      onProgress(event);
    } catch {
      // A renderer that fails is not a download that failed.
    }
  };
  for (const item of plan) {
    // A component's declared length is only known once its own answer arrives, so it starts unknown.
    let declared = null;
    try {
      await transport({
        id: entry.id,
        file: item.component.file,
        source: item.component.source,
        target: item.partial,
        expectedBytes: item.component.downloadBytes,
        signal: settings.signal,
        onProgress: (progress) => {
          const received = progress !== null && typeof progress === 'object' ? progress.receivedBytes : 0;
          const total = progress !== null && typeof progress === 'object' ? progress.totalBytes : undefined;
          declared = typeof total === 'number' && Number.isFinite(total) && total > 0 ? total : null;
          report(progressEvent('downloading', item, typeof received === 'number' && received >= 0 ? received : 0,
            declared, bytes, planFacts));
        },
      });
    } catch {
      // Whatever the transport said is its own business; this sentence is this module's.
      throw new LocalStoreError('download_failed');
    }

    const download = statsOf(item.partial);
    if (download === null) throw new LocalStoreError('download_failed');
    if (!download.isFile()) throw new LocalStoreError('not_a_file');

    // The two phases after the bytes: the digest check, then taking the entry's name. Both keep the
    // component's own declared fraction, so the bar holds the bytes that really are on disk instead
    // of claiming a 100% nothing has verified yet.
    report(progressEvent('verifying', item, download.size, declared, bytes, planFacts));

    // One check decides, and the result says which. A stated digest outranks the size window: the
    // digest is the exact file, while the size is a published figure rounded to the gigabyte. Only a
    // component with no digest falls back to the window.
    let check = 'size';
    const expected = declaredHash(item.component);
    if (expected !== null) {
      let actual = null;
      try {
        actual = await sha256Of(item.partial);
      } catch {
        throw new LocalStoreError('root_unavailable');
      }
      if (actual !== expected) {
        throw new LocalStoreError('hash_mismatch',
          'The downloaded file is not the one the catalog states (sha256); nothing was installed.');
      }
      check = 'hash';
    } else if (!sizeMatches(item.component.downloadBytes, download.size)) {
      throw new LocalStoreError('size_mismatch',
        `The download is ${download.size} bytes, not the ${item.component.downloadBytes} the catalog states; nothing was installed.`);
    }

    report(progressEvent('publishing', item, download.size, declared, bytes, planFacts));
    try {
      fs.renameSync(item.partial, item.target);
    } catch {
      throw new LocalStoreError('root_unavailable');
    }
    bytes += download.size;
    checks.add(check);
    written.push({ role: item.component.role, file: item.component.file, path: item.target, bytes: download.size });
  }

  return {
    id: entry.id,
    label: entry.label,
    path: ownTarget,
    bytes,
    // Every fetched component decided it the same way; a mixed run is reported by the weaker check,
    // which is the one a caller must not read as a digest proof.
    check: checks.has('size') ? 'size' : 'hash',
    components: written,
    skipped: closureFiles.length - plan.length,
  };
}

// Remove one installed catalog entry, and nothing else: the files THIS entry owns. A name the catalog
// does not state is refused before the disk is read; a link is never followed, and is removed only
// when its target is inside the root; a directory is never removed. It is refused, with one fixed
// sentence naming both labels, while another INSTALLED entry requires it — the base of a preset is not
// deleted out from under the preset.
function removeModel(options) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const base = rootOf(settings.root);
  const entries = Array.isArray(settings.catalog) ? settings.catalog : LOCAL_MODELS;
  const entry = entryOf(settings.id, entries);
  if (statsOf(base) === null) throw new LocalStoreError('not_installed');

  const components = componentsOf(entry);
  if (components.length === 0) throw new LocalStoreError('not_installed');
  const targets = components.map((component) => resolveInsideRoot(base, component.file));
  if (targets.some((target) => statsOf(target) === null)) throw new LocalStoreError('not_installed');

  // The requirement is asked of what is INSTALLED, never of the catalog alone: an entry that merely
  // lists this one costs nothing to break, because its own closure is not there to break.
  const installed = listInstalled(base, entries);
  for (const other of entries) {
    if (other === null || typeof other !== 'object' || other.id === entry.id) continue;
    if (!closureOf(other, entries).some((needed) => needed.id === entry.id)) continue;
    if (!installed.some((item) => item.id === other.id)) continue;
    throw new LocalStoreError('required_by', `${entry.label} is needed by ${other.label}: remove that first.`);
  }

  const removed = [];
  for (const target of targets) {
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
      removed.push(target);
      continue;
    }
    if (!stats.isFile()) throw new LocalStoreError('not_a_file');
    try {
      fs.unlinkSync(target);
    } catch {
      throw new LocalStoreError('not_installed');
    }
    removed.push(target);
  }
  return { id: entry.id, path: removed[0], paths: removed };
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
  presentFiles,
  removeModel,
  resolveInsideRoot,
};
