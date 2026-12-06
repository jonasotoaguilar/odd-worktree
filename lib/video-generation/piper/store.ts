'use strict';
// T13 (S12 — video-generation): the on-disk half of the piper install.
//
// What this module owns: ONE root, injected by the caller and never chosen here (the caller passes
// `<agentDir>/video/models`). Under it, two things and nothing else:
//
//   <root>/piper/<platform>/<binary>     the executable, with `<binary>.json` beside it
//   <root>/voices/<voiceId>/<name>       one voice's model and its config, with `voice.json` beside
//                                        them
//
// The executable's name is the row's (`piper` on linux and macOS, `piper.exe` on Windows), and it is
// installed beside its data tree. On linux and macOS the mode is set to 0755 explicitly; on Windows
// there is no mode to set and none is attempted.
//
// How the root is read: it is resolved ONCE on entry, and every component above it must be real — a
// root that is itself a link, or reached through one, is refused rather than followed, because this
// module could not then tell which directory it writes into. The same rule holds for every path
// built beneath it, through ONE check (`inside`): a name that climbs out, an absolute name and a
// component that is a link are all the same refusal, so a lexical path can never be defeated by a
// symlink.
//
// What it refuses to do:
// - Reach the network. The transport is injected; this module moves no byte itself.
// - Keep a download it cannot verify. `acceptFile` is the ONE place a `.partial` becomes an
//   installed file: the row's own size and SHA-256 decide, and a file that fails either is removed
//   (nothing of a refused download is kept, and a rerun starts clean). A verified file is renamed
//   into place, so a reader never sees half an install.
// - Report bytes it did not read. `listInstalled` and `isInstalled` answer the size that is ON DISK
//   and only count a file whose record still matches it, so a tampered or truncated install is not
//   reported as ready.

const fs = require('node:fs');
const path = require('node:path');

const { WorkspaceError } = require('../errors.ts');
const { sha256File } = require('../digest.ts');
const { PLATFORMS } = require('./catalog.ts');

// The published figure and the served file differ only by rounding; anything further is refused.
const SIZE_TOLERANCE = 0.02;

// The download target while it is still a download. The entry's own name never holds partial bytes.
const PARTIAL_SUFFIX = '.partial';

const RECORD_NAME = 'binary.json';
const VOICE_RECORD_NAME = 'voice.json';
const EXTRACT_DIR = '.extract';
// The mode the installed executable is set to, explicitly: an extraction that does not preserve
// modes must still produce a runnable binary.
const EXECUTABLE_MODE = 0o755;

// ONE fixed sentence per failure. Nothing from the file system or the transport is formatted in.
const MESSAGES = Object.freeze({
  install_root_invalid: 'Refused: the piper install root is not a directory path this store can use.',
  install_root_unavailable: 'The piper install directory could not be created or used.',
  install_outside_root: 'Refused: that path is not directly inside the piper install directory.',
  install_not_a_file: 'Refused: that path is not a regular file.',
  install_already: 'That piper component is already installed; nothing was downloaded.',
  install_digest_mismatch: 'The downloaded file is not the one the catalog states (sha256); nothing was installed.',
  install_size_mismatch: 'The downloaded file is not the size the catalog states; nothing was installed.',
  install_write_failed: 'The piper install could not be written; nothing was installed.',
});

// The store's own name for a refused install, so a caller can tell it from a transport failure by
// `name` while both remain the ONE refusal type of this slice.
class StoreError extends WorkspaceError {
  constructor(code) {
    super(code, MESSAGES[code] ?? MESSAGES.install_write_failed);
    this.name = 'StoreError';
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function statsOf(target) {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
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
      if (parent === current) throw new StoreError('install_root_invalid');
      current = parent;
    }
  }
}

// The root every path in this module is built from, resolved ONCE on entry. A root that does not
// exist yet is allowed — install creates it — as long as everything above it is real.
function resolveRoot(root) {
  if (typeof root !== 'string' || root.trim() === '' || root.includes('\u0000')) {
    throw new StoreError('install_root_invalid');
  }
  const base = path.resolve(root);
  const { where, stats } = nearestExisting(base);
  let real = null;
  try {
    real = fs.realpathSync(where);
  } catch {
    throw new StoreError('install_root_invalid');
  }
  if (real !== where) throw new StoreError('install_root_invalid');
  if (where === base && (!stats.isDirectory() || stats.isSymbolicLink())) {
    throw new StoreError('install_root_invalid');
  }
  return base;
}

// One path segment of an installed component, judged by STRUCTURE and never by a character
// allowlist: the archive's own data tree legitimately holds `!`, `+`, `~`, spaces and accents, so
// only the empty segment, a separator, a control character and the two segments that leave the
// directory (`.` and `..`) are refused. The same rule as `catalog.isSafeMember`'s per-segment half.
function isSafeSegmentName(value) {
  return typeof value === 'string'
    && value !== ''
    && value !== '.'
    && value !== '..'
    && !/[\u0000-\u001f\u007f]/.test(value)
    && !value.includes('/')
    && !value.includes('\\');
}

function checkedSegment(value) {
  if (!isSafeSegmentName(value)) throw new StoreError('install_outside_root');
  return value;
}

// The ONE check every path in this module passes: the path is the root plus at least one segment,
// nothing about it climbs out, and no component between the root and it is a link.
function inside(base, target) {
  if (typeof target !== 'string' || !path.isAbsolute(target)) throw new StoreError('install_outside_root');
  const relative = path.relative(base, target);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new StoreError('install_outside_root');
  }
  let current = base;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    const stats = statsOf(current);
    if (stats === null) break;
    if (stats.isSymbolicLink()) throw new StoreError('install_outside_root');
    if (current !== target && !stats.isDirectory()) throw new StoreError('install_outside_root');
  }
  return target;
}

function targetOf(base, segments) {
  let target = base;
  for (const segment of segments) target = path.join(target, checkedSegment(segment));
  return inside(base, target);
}

// `<root>/piper/<platform>/…`: the executable, its record, the verified archive and the scratch
// directory one extraction may use.
function binaryLayout(root, platform, binary) {
  const base = resolveRoot(root);
  if (!PLATFORMS.includes(platform)) throw new StoreError('install_outside_root');
  const dir = targetOf(base, ['piper', platform]);
  return {
    base,
    dir,
    binary: targetOf(base, ['piper', platform, binary]),
    record: targetOf(base, ['piper', platform, RECORD_NAME]),
    extract: targetOf(base, ['piper', platform, EXTRACT_DIR]),
    archive: (name) => targetOf(base, ['piper', platform, name]),
  };
}

// `<root>/voices/<voiceId>/…`: one voice's own directory and the record beside its files.
function voiceLayout(root, voiceId) {
  const base = resolveRoot(root);
  const dir = targetOf(base, ['voices', voiceId]);
  return {
    base,
    dir,
    record: targetOf(base, ['voices', voiceId, VOICE_RECORD_NAME]),
    file: (name) => targetOf(base, ['voices', voiceId, name]),
  };
}

function partialPath(target) {
  return `${target}${PARTIAL_SUFFIX}`;
}

// The directory a download needs, created private the first time. The path is already checked.
function ensureDir(target) {
  try {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  } catch {
    throw new StoreError('install_root_unavailable');
  }
  return target;
}

// A directory this package creates or reuses must be a REAL directory at every level: a symlink
// planted where a directory belongs would send a later write outside the root, so each step from the
// base down is inspected with lstat, which never follows a link, and a link is refused rather than
// walked through.
function ensurePlainDir(base, target) {
  const root = resolveRoot(base);
  const where = inside(root, path.resolve(target));
  let current = root;
  for (const segment of path.relative(root, where).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let stats = null;
    try {
      stats = fs.lstatSync(current);
    } catch {
      stats = null;
    }
    if (stats === null) {
      try {
        fs.mkdirSync(current, { mode: 0o700 });
      } catch {
        throw new StoreError('install_root_unavailable');
      }
      continue;
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) throw new StoreError('install_outside_root');
  }
  return where;
}

// A FRESH scratch directory for one unpack, inside the platform's own tree. A fixed name could be
// reused by a later run, and a leftover tree is exactly where a planted link would wait, so every
// unpack gets a directory nothing else has ever written to.
type ExtractSeam = { root?: any; platform?: any };

function prepareExtract(options: ExtractSeam = {}) {
  const settings: ExtractSeam = options !== null && typeof options === 'object' ? options : {};
  const base = resolveRoot(settings.root);
  if (!PLATFORMS.includes(settings.platform)) throw new StoreError('install_outside_root');
  const parent = ensurePlainDir(base, targetOf(base, ['piper', settings.platform]));
  try {
    return fs.mkdtempSync(path.join(parent, `${EXTRACT_DIR}-`));
  } catch {
    throw new StoreError('install_root_unavailable');
  }
}

// Remove the bytes of a refused download: nothing of a file that is not the catalog's is kept.
function discardPartial(partial) {
  try {
    fs.unlinkSync(partial);
  } catch {
    /* a partial the OS already removed is not a failure */
  }
}

// The ONE place a `.partial` becomes an installed file. The rows' own sizes and SHA-256s decide —
// EVERY file is verified before ANY is promoted, so a group that fails part way keeps nothing — and
// a file that fails is REMOVED, so a refused download leaves the directory as it found it. A
// verified file is renamed onto its own name, so no reader ever sees a half-installed component.
type AcceptFilesSeam = { root?: any; files?: any };

async function acceptFiles(options: AcceptFilesSeam = {}) {
  const settings: AcceptFilesSeam = options !== null && typeof options === 'object' ? options : {};
  const base = resolveRoot(settings.root);
  const asked = Array.isArray(settings.files) ? settings.files : [];
  if (asked.length === 0) throw new StoreError('install_write_failed');
  const entries = asked.map((file) => {
    const row = file !== null && typeof file === 'object' ? file : {};
    return {
      partial: inside(base, String(row.partial)),
      target: inside(base, String(row.target)),
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
    };
  });
  const discardAll = () => { for (const entry of entries) discardPartial(entry.partial); };

  for (const entry of entries) {
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      discardAll();
      throw new StoreError('install_digest_mismatch');
    }
    if (!Number.isSafeInteger(entry.sizeBytes) || entry.sizeBytes <= 0) {
      discardAll();
      throw new StoreError('install_size_mismatch');
    }
    const stats = statsOf(entry.partial);
    if (stats === null) throw new StoreError('install_write_failed');
    if (!stats.isFile()) {
      discardAll();
      throw new StoreError('install_not_a_file');
    }
    if (stats.size !== entry.sizeBytes) {
      discardAll();
      throw new StoreError('install_size_mismatch');
    }
    let actual = null;
    try {
      actual = sha256File(entry.partial);
    } catch {
      discardAll();
      throw new StoreError('install_root_unavailable');
    }
    if (actual !== entry.sha256) {
      discardAll();
      throw new StoreError('install_digest_mismatch');
    }
    entry.sha256 = actual;
  }

  const accepted = [];
  for (const entry of entries) {
    try {
      fs.renameSync(entry.partial, entry.target);
    } catch {
      discardAll();
      throw new StoreError('install_write_failed');
    }
    const written = statsOf(entry.target);
    if (written === null || !written.isFile()) throw new StoreError('install_write_failed');
    accepted.push({ path: entry.target, bytes: written.size, sha256: entry.sha256 });
  }
  return accepted;
}

// One file, through the same check: the binary archive and each voice file are all installed by it.
type AcceptFileSeam = { root?: any; partial?: any; target?: any; sizeBytes?: any; sha256?: any };

async function acceptFile(options: AcceptFileSeam = {}) {
  const settings: AcceptFileSeam = options !== null && typeof options === 'object' ? options : {};
  const accepted = await acceptFiles({
    root: settings.root,
    files: [{
      partial: settings.partial,
      target: settings.target,
      sizeBytes: settings.sizeBytes,
      sha256: settings.sha256,
    }],
  });
  return accepted[0];
}

// The ONE place an extracted tree becomes an installed one: every accepted member is moved out of
// the scratch tree into `<root>/piper/<platform>`. Each member is a regular file or a relative link —
// the caller's extraction names nothing else, because a directory name on tar's command line breaks
// the rest — and it is renamed (a rename never follows the link) with its parent directories created
// as it lands. The executable member is made runnable EXPLICITLY — mode 0755 on linux and macOS, and
// on Windows the name is the whole mechanism, so no chmod is attempted. Every path is built through
// the same `inside` check, so nothing lands outside the root.
type PromoteSeam = { root?: any; platform?: any; tree?: any; members?: any; executable?: any };

function promoteTree(options: PromoteSeam = {}) {
  const settings: PromoteSeam = options !== null && typeof options === 'object' ? options : {};
  const base = resolveRoot(settings.root);
  if (!PLATFORMS.includes(settings.platform)) throw new StoreError('install_outside_root');
  if (typeof settings.tree !== 'string' || settings.tree === '') throw new StoreError('install_outside_root');
  const tree = inside(base, path.resolve(settings.tree));
  const members = Array.isArray(settings.members) ? settings.members : [];
  if (members.length === 0) throw new StoreError('install_write_failed');
  const executable = typeof settings.executable === 'string' ? settings.executable : '';
  const dir = ensurePlainDir(base, targetOf(base, ['piper', settings.platform]));

  let installed = 0;
  let executablePath = null;
  // Every member that lands is remembered, because a promotion that fails part way must leave the
  // tree as it was: half an install with no record is worse than no install at all.
  const promoted = [];
  try {
  for (const member of members) {
    const name = typeof member === 'string' ? member.replace(/\/+$/, '') : '';
    const segments = name.split('/');
    if (segments[0] !== 'piper') throw new StoreError('install_outside_root');
    const rel = segments.slice(1);
    if (rel.length === 0) throw new StoreError('install_write_failed');
    // The scratch tree keeps the archive's own `piper/` prefix; the installed tree does not.
    let source = tree;
    for (const segment of segments) source = path.join(source, checkedSegment(segment));
    const target = targetOf(base, ['piper', settings.platform, ...rel]);
    const stats = statsOf(source);
    if (stats === null) throw new StoreError('install_write_failed');
    if (!stats.isFile() && !stats.isSymbolicLink()) throw new StoreError('install_write_failed');
    ensurePlainDir(base, path.dirname(target));
    try {
      fs.renameSync(source, target);
    } catch {
      throw new StoreError('install_write_failed');
    }
    promoted.push(target);
    installed += 1;
    if (rel.length === 1 && rel[0] === executable && stats.isFile()) executablePath = target;
  }
  if (executablePath === null) throw new StoreError('install_write_failed');
  } catch (error) {
    for (const target of promoted.reverse()) {
      try {
        fs.unlinkSync(target);
      } catch {
        // The rollback is best effort by nature: it runs only after a write already failed.
      }
    }
    throw error;
  }
  // Windows has no executable bit: the name `piper.exe` is what runs, so no chmod is attempted
  // there. Everywhere else the mode is set EXPLICITLY, because an extraction that does not preserve
  // modes must still produce a runnable binary.
  if (!settings.platform.startsWith('win32')) {
    try {
      fs.chmodSync(executablePath, EXECUTABLE_MODE);
    } catch {
      throw new StoreError('install_write_failed');
    }
  }
  return { members: installed, executable: executablePath };
}

// One record per installed component, written atomically: a same-directory temporary file renamed
// into place, so a reader never sees half a record.
function writeRecord(root, target, record) {
  const base = resolveRoot(root);
  const where = inside(base, String(target));
  const temporary = `${where}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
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

// A record, or `null` for anything that is not one: a link, a directory, unreadable bytes and a
// document of another shape all read as "nothing is recorded here".
function readRecord(target) {
  if (typeof target !== 'string' || target === '') return null;
  const stats = statsOf(target);
  if (stats === null || !stats.isFile()) return null;
  let text = null;
  try {
    text = fs.readFileSync(target, 'utf8');
  } catch {
    return null;
  }
  let document = null;
  try {
    document = JSON.parse(text);
  } catch {
    return null;
  }
  return isPlainObject(document) ? document : null;
}

// The stats of one declared member inside `<root>/piper/<platform>`, or `null` when it is not
// there. An intermediate segment must be a real directory, so a link can never stand in for one;
// the member itself may be a directory, a regular file or the archive's own relative symlink.
function memberStatsOf(base, platform, member) {
  const name = typeof member === 'string' ? member.replace(/\/+$/, '') : '';
  const segments = name.split('/');
  if (segments[0] !== 'piper' || segments.length < 2) return null;
  let current = path.join(base, 'piper', platform);
  let found = null;
  for (let index = 1; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!isSafeSegmentName(segment)) return null;
    current = path.join(current, segment);
    found = statsOf(current);
    if (found === null) return null;
    if (index < segments.length - 1 && (!found.isDirectory() || found.isSymbolicLink())) return null;
  }
  return found;
}

// An installed binary judged by its record AND by the file on disk: the executable is a regular file
// of exactly the byte count the record states, every member the record declares is still there, and
// the answer carries the size that is really there. A binary without its data tree beside it cannot
// run, so that is not an installed binary.
function installedBinary(base, platform) {
  if (!PLATFORMS.includes(platform)) return null;
  const dir = targetOf(base, ['piper', platform]);
  const record = readRecord(path.join(dir, RECORD_NAME));
  if (record === null || typeof record.binary !== 'string') return null;
  if (record.platform !== platform || typeof record.binarySha256 !== 'string') return null;
  let target = null;
  try {
    target = targetOf(base, ['piper', platform, record.binary]);
  } catch {
    return null;
  }
  const stats = statsOf(target);
  if (stats === null || !stats.isFile()) return null;
  if (record.bytes !== stats.size) return null;
  if (Array.isArray(record.required)) {
    for (const member of record.required) {
      const memberStats = memberStatsOf(base, platform, member);
      if (memberStats === null) return null;
      if (!memberStats.isFile() && !memberStats.isDirectory() && !memberStats.isSymbolicLink()) return null;
    }
  }
  return {
    path: target,
    bytes: stats.size,
    sha256: record.binarySha256,
    platform,
    archive: record.archive,
    archiveSha256: record.archiveSha256,
  };
}

// An installed voice judged the same way: every file its record names is a regular file of exactly
// the recorded byte count, and the answer carries the total that is really on disk.
function installedVoice(base, voiceId) {
  let dir = null;
  let recordTarget = null;
  try {
    dir = targetOf(base, ['voices', voiceId]);
    recordTarget = targetOf(base, ['voices', voiceId, VOICE_RECORD_NAME]);
  } catch {
    return null;
  }
  const record = readRecord(recordTarget);
  if (record === null || record.id !== voiceId) return null;
  if (!Array.isArray(record.files) || record.files.length === 0) return null;
  const files = [];
  let bytes = 0;
  for (const file of record.files) {
    if (!isPlainObject(file) || typeof file.name !== 'string') return null;
    let target = null;
    try {
      target = targetOf(base, ['voices', voiceId, file.name]);
    } catch {
      return null;
    }
    const stats = statsOf(target);
    if (stats === null || !stats.isFile()) return null;
    if (file.bytes !== stats.size) return null;
    bytes += stats.size;
    files.push({ name: file.name, path: target, bytes: stats.size, sha256: file.sha256 });
  }
  return { id: record.id, path: dir, bytes, files, licence: record.licence };
}

// The one probe both `listInstalled` and the T10 readiness answer use: `{ platform }` or `{ voice }`,
// answered with the real bytes on disk, or `null` when that component is not installed. It never
// throws: a probe reports, and an unusable root is simply not an installed one.
function isInstalled(root, spec) {
  const asked = spec !== null && typeof spec === 'object' ? spec : {};
  let base = null;
  try {
    base = resolveRoot(root);
  } catch {
    return null;
  }
  try {
    if (typeof asked.platform === 'string') return installedBinary(base, asked.platform);
    if (typeof asked.voice === 'string') return installedVoice(base, asked.voice);
  } catch {
    return null;
  }
  return null;
}

// What is installed, in catalog order, with the size actually on disk. A root that does not exist
// yet holds nothing, and listing it creates nothing; a name the catalog does not state, a link and a
// directory are not installed components.
function listInstalled(root, catalog) {
  const base = resolveRoot(root);
  const binaries = [];
  const voices = [];
  const archiveLists = isPlainObject(catalog) && isPlainObject(catalog.binaries) ? catalog.binaries : {};
  for (const platform of PLATFORMS) {
    const rows = archiveLists[platform];
    if (!Array.isArray(rows)) continue;
    // ONE row per platform, read the same way `binaryEntryOf` reads it, so a second row can never
    // list the same installed executable twice.
    const row = rows.find((entry) => isPlainObject(entry) && entry.platform === platform);
    if (row === undefined) continue;
    const found = installedBinary(base, platform);
    if (found === null) continue;
    binaries.push({ ...found, id: row.asset, licence: row.licence });
  }
  const catalogVoices = isPlainObject(catalog) && Array.isArray(catalog.voices) ? catalog.voices : [];
  for (const voice of catalogVoices) {
    if (!isPlainObject(voice) || typeof voice.id !== 'string') continue;
    const found = installedVoice(base, voice.id);
    if (found === null) continue;
    voices.push({ ...found, label: voice.label, licence: voice.licence });
  }
  return { binaries, voices };
}

module.exports = {
  ensurePlainDir,
  prepareExtract,
  MESSAGES,
  PARTIAL_SUFFIX,
  SIZE_TOLERANCE,
  StoreError,
  acceptFile,
  acceptFiles,
  binaryLayout,
  ensureDir,
  isInstalled,
  listInstalled,
  partialPath,
  promoteTree,
  resolveRoot,
  voiceLayout,
  writeRecord,
};
