'use strict';
// T13 (S12 — video-generation): the local piper install, as ONE bounded sequence.
//
// What this module owns: the order. The catalog says what may be fetched, what its digest is, where
// that digest came from and how it is packed; the transport moves the bytes; the store verifies and
// promotes them — this module decides what happens in which order, and refuses the moment an order
// would matter:
//
// 1. An unsupported platform is refused before a path or a request exists (S12's fixed sentence), a
//    macOS host in its own sentence (the publisher's macOS archive ships no library to load), and so
//    is a supported platform the catalog pins no archive for.
// 2. On a linux host the C library is checked BEFORE any download, with no child process: the
//    bundled executable needs glibc 2.17 or newer, every glibc distribution from RHEL 7 / Ubuntu 14
//    on works, and Alpine (musl) does not. The runtime version comes from Node's own report; a musl
//    loader is the fallback when the report cannot answer; and a host where neither answers is NOT
//    refused on a guess — the download and the version probe speak instead.
// 3. The archive is downloaded into its `.partial`, and its SHA-256 is verified BEFORE anything is
//    read. A digest that does not match keeps nothing: the store removes the partial and no
//    installed file is written. This holds for a PUBLISHED digest and for one this project
//    MEASURED: `digestSource` decides how the confirmation describes it, never whether it is
//    checked.
// 4. Only a verified archive is read, and the archive rules are applied before a byte lands:
//      * every member lives under `piper/`, with no absolute path, no backslash path and no `..`
//        segment;
//      * a member is a directory, a regular file, or a RELATIVE link whose target, resolved against
//        the link's own directory, is another member of the same archive and still under `piper/`;
//        an absolute link, a link to a non-member, a hard link, a device, a fifo and every other
//        type are refused. A zip cannot carry a link this install can trust, so a zip entry whose
//        unix mode says link is refused as well;
//      * the declared exclusions of the catalog (`piper/pkgconfig/**`, `*.dSYM/**`) are dropped, and
//        are never even asked of the extraction;
//      * every REQUIRED member the row names must appear exactly once; everything else under the
//        prefix is extracted too (its data tree is the publisher's), so the required list is what an
//        install must PROVE, never the whole extraction list.
// 5. A gzip tar is listed with `tar -tf` / `tar -tvf` and then extracted with exactly the accepted
//    FILES AND LINKS, never a directory name: on a real archive, naming a directory member makes
//    GNU tar extract its whole subtree and then report every later name as "not found" with a
//    non-zero exit, while tar creates the parent directories of the files it does extract. The
//    directories are still checked in the listing and still present after extraction (as parents).
//    A zip is read with Node builtins only — the End Of Central Directory, then each central-directory
//    entry, then its local header and `zlib.inflateRawSync` for a deflated entry or a plain copy for
//    a stored one — and every declared uncompressed size is checked against the bytes actually
//    inflated.
// 6. The store moves the verified tree into `<root>/piper/<platform>` and makes the executable
//    runnable EXPLICITLY: mode 0755 on linux and macOS, where an extraction that does not preserve
//    modes must still produce a runnable binary, and no chmod at all on Windows, where the name
//    `piper.exe` is what runs. `piper/espeak-ng-data/` lands beside it in both cases.
// 7. A voice is installed as its complete pair: both files are downloaded and BOTH are verified
//    before EITHER is promoted, so a partial failure keeps nothing.
//
// Every child is a fixed argv with a bounded timeout, never a shell string. The HTTP layer
// (`fetchImpl`) and the tar runner (`run`) are injected, so no suite reaches the network or unpacks
// a real binary.
//
// The confirmation a person reads states the asset name, its exact byte count, the licence and
// whether the digest is the publisher's or one measured here on the day the row states; it is the
// same text from `confirmationLine`, so a test states it without performing an install. A digest
// this project measured is never described as published.
//
// `isReady(root, voice)` is the probe T10 asks: is this install usable right now, judged on the
// files on disk and never on a download, a spawn or a network call.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFile } = require('node:child_process');

const { WorkspaceError } = require('../errors.ts');
const { sha256File } = require('../digest.ts');
const { sharedConfirmationLines } = require('../install-confirmation.ts');
const {
  CATALOG,
  PLATFORMS,
  binaryEntryOf,
  currentPlatform,
  firstFieldFailure,
  isExcluded,
  isSafeMember,
  memberNameOf,
  platformOf,
  voiceEntryOf,
} = require('./catalog.ts');
const { createDownloadTransport } = require('./download.ts');
const store = require('./store.ts');

// The one binary this package runs, and the bound every listing and extraction gets. Nothing here
// ever builds a shell string: the argv array below is fixed.
const TAR_BINARY = 'tar';
const DEFAULT_TAR_TIMEOUT_MS = 120000;
const TAR_MAX_BUFFER = 16 * 1024 * 1024;

// A zip's fixed signatures, the two compression methods this install reads, and the unix file-type
// bits stored in a zip entry's external attributes.
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const ZIP_EOCD_BYTES = 22;
const ZIP_MAX_COMMENT = 0xffff;
const ZIP_STORED = 0;
const ZIP_DEFLATED = 8;
const ZIP_ENCRYPTED_FLAG = 0x0001;
const ZIP_TYPE_MASK = 0o170000;
const ZIP_TYPE_DIRECTORY = 0o040000;
const ZIP_TYPE_REGULAR = 0o100000;
const ZIP_TYPE_LINK = 0o120000;

// The musl loaders a linux host may install, checked only when Node's report cannot answer. The
// install never asks a shell or spawns anything for this.
const MUSL_LOADERS = Object.freeze([
  '/lib/ld-musl-x86_64.so.1',
  '/lib/ld-musl-aarch64.so.1',
  '/lib/ld-musl-armhf.so.1',
  '/lib/ld-musl-arm.so.1',
  '/lib/ld-musl-i386.so.1',
  '/lib/ld-musl-riscv64.so.1',
  '/lib/ld-musl-ppc64le.so.1',
  '/lib/ld-musl-s390x.so.1',
]);

// ONE fixed sentence per failure. `archive_path_unsafe`, `archive_member_type` and the zip sentences
// name the archive they refuse, because a person with several rows on screen needs to know which one
// failed; nothing else is formatted in, and no path, link target or transport detail ever is.
const MESSAGES = Object.freeze({
  archive_unsafe: 'Refused: the piper archive holds an absolute path, a parent segment, a link or a device, so nothing was extracted.',
  archive_path_unsafe: 'Refused: the piper archive {asset} holds an absolute path, a parent segment, a backslash path or a member outside piper/, so nothing was extracted.',
  archive_member_type: 'Refused: the piper archive {asset} holds a member that is not a directory, a regular file or a relative link to another member of the same archive, so nothing was extracted.',
  archive_incomplete: 'Refused: the piper archive holds no such member, so nothing was extracted.',
  zip_method_unsupported: 'Refused: the piper archive {asset} holds an entry this install cannot read, because only a stored or a deflated zip entry is supported; nothing was extracted.',
  zip_size_mismatch: 'Refused: the piper archive {asset} holds an entry whose size disagrees with the size it declares, so nothing was extracted.',
  zip_entry_type: 'Refused: the piper archive {asset} holds an entry that is not a regular file or a directory, so nothing was extracted.',
  musl_unsupported: 'The local piper binary needs the glibc C library and this host does not have it, so nothing was downloaded; this check is about the C library, not the distribution.',
  tar_unavailable: 'The tar tool is needed to unpack the piper archive and could not be run, so nothing was installed.',
  extract_failed: 'The piper binary could not be unpacked from its archive, so nothing was installed.',
  voice_incomplete: 'Refused: the catalog pins no complete file pair for that piper voice.',
});

// The installer's own name for a refused install, so a caller can tell it from a transport failure
// by `name` while both remain the ONE refusal type of this slice.
class InstallError extends WorkspaceError {
  constructor(code: string, detail?: string) {
    super(code, sentenceOf(code, detail));
    this.name = 'InstallError';
  }
}

// The sentence of one code, with the archive's own name in the one placeholder a sentence has.
function sentenceOf(code, detail) {
  const sentence = MESSAGES[code] ?? MESSAGES.extract_failed;
  if (!sentence.includes('{asset}')) return sentence;
  const asset = typeof detail === 'string' ? detail.trim() : '';
  return sentence.replace('{asset}', asset === '' ? '(unnamed)' : asset);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A row the caller's catalog handed over is checked for the fields this module needs — the SHA-256
// and its provenance among them, which is why nothing unpinned can reach a download — with the
// sentence that names the first missing one: a catalog edited later fails by name, not by surprise.
function checkedRow(shape, row) {
  const failure = firstFieldFailure(shape, row);
  if (failure !== null) throw new WorkspaceError('entry_invalid', failure);
  return row;
}

// --- the C library of a linux host -----------------------------------------------------------

// glibc, musl, or nothing this can tell (`unknown`). No child process and no shell: the runtime
// version is Node's own report, and a musl host is recognized by the loader its libc installs when
// the report cannot answer.
// The seam a C-library check reads: Node's own report and the file-existence probe, both
// injectable so a suite states a musl host without one.
type LibrarySeam = { report?: () => any; exists?: (target: string) => boolean };

// The seam an install reads: the catalog, the platform it targets, the install root, and the
// injected transport, tar runner and progress renderer. Every member is optional, so a caller that
// hands over only `root` and `catalog` installs with this host's own defaults.
type InstallSeam = {
  catalog?: any;
  platform?: any;
  root?: string;
  voice?: any;
  hostPlatform?: string;
  report?: () => any;
  exists?: (target: string) => boolean;
  run?: (args: string[], options?: { timeoutMs?: number }) => Promise<any>;
  timeoutMs?: number;
  transport?: (request: any) => Promise<any>;
  fetchImpl?: any;
  onProgress?: (progress: any) => void;
  signal?: any;
};

// The two seams the readiness probe reads beyond the install itself.
type ReadinessSeam = { platform?: any; engine?: any };

function cLibraryState(options: LibrarySeam = {}) {
  const settings: LibrarySeam = isPlainObject(options) ? options : {};
  const loadReport = typeof settings.report === 'function'
    ? settings.report
    : () => (process.report !== undefined && typeof process.report.getReport === 'function' ? process.report.getReport() : null);
  const exists = typeof settings.exists === 'function'
    ? settings.exists
    : (target) => {
      try {
        return fs.existsSync(target);
      } catch {
        return false;
      }
    };
  let report = null;
  try {
    report = loadReport();
  } catch {
    report = null;
  }
  const header = isPlainObject(report) && isPlainObject(report.header) ? report.header : null;
  if (header !== null) {
    const glibc = header.glibcVersionRuntime;
    if (typeof glibc === 'string' && glibc.trim() !== '') return 'glibc';
    // The report answered and stated no glibc version: that is not a glibc host.
    return 'musl';
  }
  for (const loader of MUSL_LOADERS) {
    if (exists(loader)) return 'musl';
  }
  return 'unknown';
}

// The guard, before a download on a linux host: a musl host cannot run the bundled executable, and
// a host where the check cannot answer is not refused on a guess.
function assertCLibrary(hostPlatform, options = {}) {
  if (hostPlatform !== 'linux') return;
  if (cLibraryState(options) === 'musl') throw new InstallError('musl_unsupported');
}

// --- the tar runner --------------------------------------------------------------------------

// The real tar, fixed argv, no shell, bounded timeout, bounded output. Any spawn failure and any
// non-zero exit is the caller's refusal, mapped by `tarOutput`.
function defaultTarRunner(args, options: { timeoutMs?: number } = {}) {
  const settings: { timeoutMs?: number } = options !== null && typeof options === 'object' ? options : {};
  const timeout = Number.isFinite(settings.timeoutMs) && settings.timeoutMs > 0
    ? Math.floor(settings.timeoutMs)
    : DEFAULT_TAR_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    execFile(TAR_BINARY, args, { timeout, maxBuffer: TAR_MAX_BUFFER, windowsHide: true }, (error, stdout) => {
      if (error) {
        reject(new InstallError('tar_unavailable'));
        return;
      }
      resolve({ stdout: typeof stdout === 'string' ? stdout : '' });
    });
  });
}

// One tar run, and the sentence its failure carries: a listing that cannot run makes an install
// impossible, and an extraction that cannot run is a binary that was not unpacked.
async function tarOutput(run, args, code, timeoutMs) {
  let result = null;
  try {
    result = await run(args, { timeoutMs });
  } catch {
    throw new InstallError(code);
  }
  const stdout = isPlainObject(result) ? result.stdout : undefined;
  if (typeof stdout !== 'string') throw new InstallError(code);
  return stdout;
}

// A listing as entries: one line, one member. Nothing is trimmed, because a name is a name.
function entriesOf(text) {
  return text.split('\n').filter((line) => line !== '');
}

// The target a verbose listing prints after the member name, or `null` when the line carries none.
function linkTargetOf(line, name) {
  const start = line.indexOf(name);
  if (start < 0) return null;
  const marker = line.indexOf(' -> ', start + name.length);
  if (marker < 0) return null;
  const target = line.slice(marker + 4);
  return target === '' ? null : target;
}

// A link is a member only when its target is RELATIVE and, resolved against the link's own
// directory, is another member of this archive and still under `piper/`.
function isMemberLink(name, target, members) {
  if (typeof target !== 'string' || target === '') return false;
  if (target.includes('\u0000') || target.includes('\\')) return false;
  if (target.startsWith('/') || /^[A-Za-z]:/.test(target)) return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(memberNameOf(name)), target));
  if (resolved === '.' || resolved === '..' || resolved.startsWith('../') || resolved.startsWith('/')) return false;
  if (!resolved.startsWith('piper/')) return false;
  return members.has(resolved);
}

// One path inside `dir`, or the refusal: the member is resolved a second time here, so even a
// listing that passed cannot place a file outside the scratch directory.
function pathInside(dir, member) {
  const target = path.resolve(dir, member);
  const relative = path.relative(dir, target);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new InstallError('archive_unsafe');
  }
  return target;
}

// The tar listings as one archive description: what may be extracted (`accepted`, directories
// included), what the `files` argv names (regular files and links only), what the catalog excludes,
// and every member name the link targets are resolved against. The archive's own top-level `piper/`
// directory is the extraction root, not a member the install counts.
//
// `files` exists because GNU tar matches a DIRECTORY name on its own command line by extracting the
// whole subtree and then reporting every name after it as "not found", with a non-zero exit — so a
// real 406-member archive fails if its 39 directories are named. Naming only the files and links is
// what the real tar accepts, and tar creates the parent directories itself.
function archiveListingOf(asset, names, lines) {
  if (names.length !== lines.length) throw new InstallError('archive_unsafe');
  const members = new Set(names.map(memberNameOf));
  const accepted = [];
  const files = [];
  const excluded = [];
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index];
    const line = lines[index];
    // Rule 1: every member lives under `piper/`, never absolute, never escaping.
    if (!isSafeMember(name)) throw new InstallError('archive_path_unsafe', asset);
    if (memberNameOf(name) === 'piper') continue;
    // Rule 3: the declared exclusions are dropped before their type matters, and never extracted.
    if (isExcluded(name)) {
      excluded.push(name);
      continue;
    }
    // Rule 2: three member types, and a link only to another member of the same archive.
    const type = line.charAt(0);
    if (type === '-') {
      accepted.push(name);
      files.push(name);
      continue;
    }
    if (type === 'd') {
      accepted.push(name);
      continue;
    }
    if (type === 'l') {
      const target = linkTargetOf(line, name);
      if (target === null || !isMemberLink(name, target, members)) throw new InstallError('archive_member_type', asset);
      accepted.push(name);
      files.push(name);
      continue;
    }
    throw new InstallError('archive_member_type', asset);
  }
  return { accepted, files, excluded, members };
}

// Best effort cleanup of what an install does not keep: the verified archive and the extraction
// scratch directory. Both are inside the install root this module was given.
function discard(target, options) {
  try {
    fs.rmSync(target, options);
  } catch {
    /* what the OS already removed needs no second removal */
  }
}

// --- the gzip tar ----------------------------------------------------------------------------

async function tarListing(settings) {
  const { archivePath, row, run, timeoutMs } = settings;
  const names = entriesOf(await tarOutput(run, ['-tf', archivePath], 'tar_unavailable', timeoutMs));
  const lines = entriesOf(await tarOutput(run, ['-tvf', archivePath], 'tar_unavailable', timeoutMs));
  return archiveListingOf(row.asset, names, lines);
}

// The extracted members are checked AGAIN: the listing is a description, these are the bytes. A
// link's target is resolved against the whole listing rather than trusted from its line. Only the
// files and links are named, because a directory name on tar's command line breaks the rest.
async function extractTar(settings) {
  const { archivePath, listing, layout, row, run, timeoutMs } = settings;
  await tarOutput(
    run,
    ['-xf', archivePath, '-C', layout.extract, '--', ...listing.files],
    'extract_failed',
    timeoutMs,
  );
  for (const name of listing.files) {
    const extracted = pathInside(layout.extract, memberNameOf(name));
    let stats = null;
    try {
      stats = fs.lstatSync(extracted);
    } catch {
      throw new InstallError('extract_failed');
    }
    if (stats.isDirectory() || stats.isFile()) continue;
    if (!stats.isSymbolicLink()) throw new InstallError('archive_member_type', row.asset);
    let target = null;
    try {
      target = fs.readlinkSync(extracted);
    } catch {
      throw new InstallError('extract_failed');
    }
    if (!isMemberLink(name, target, listing.members)) throw new InstallError('archive_member_type', row.asset);
  }
}

// --- the zip ---------------------------------------------------------------------------------
//
// Node builtins only. The archive is read whole (the catalog bounds it), the central directory says
// what it holds, and each local header says where that entry's bytes start.

// The End Of Central Directory, searched from the end within the longest comment a zip may carry.
function endOfCentralDirectory(buffer) {
  const lowest = Math.max(0, buffer.length - (ZIP_MAX_COMMENT + ZIP_EOCD_BYTES));
  for (let offset = buffer.length - ZIP_EOCD_BYTES; offset >= lowest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIGNATURE) return offset;
  }
  return -1;
}

// Every central-directory entry, in the order the archive states.
function zipEntriesOf(buffer) {
  const eocd = endOfCentralDirectory(buffer);
  if (eocd < 0) throw new InstallError('extract_failed');
  const total = buffer.readUInt16LE(eocd + 10);
  const size = buffer.readUInt32LE(eocd + 12);
  const start = buffer.readUInt32LE(eocd + 16);
  // A Zip64 archive states 0xffff/0xffffffff here, and this reader does not parse the Zip64 records:
  // it refuses rather than misreads.
  if (total === 0xffff || size === 0xffffffff || start === 0xffffffff) throw new InstallError('extract_failed');
  if (start + size > buffer.length) throw new InstallError('extract_failed');
  const entries = [];
  let offset = start;
  for (let index = 0; index < total; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== ZIP_CENTRAL_SIGNATURE) {
      throw new InstallError('extract_failed');
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const externalAttributes = buffer.readUInt32LE(offset + 38);
    const localOffset = buffer.readUInt32LE(offset + 42);
    if (offset + 46 + nameLength > buffer.length) throw new InstallError('extract_failed');
    entries.push({
      name: buffer.toString('utf8', offset + 46, offset + 46 + nameLength),
      flags,
      method,
      compressedSize,
      uncompressedSize,
      mode: (externalAttributes >>> 16) & 0xffff,
      localOffset,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

// The zip's entries checked against the catalog's member rules, and nothing written yet.
function zipListing(archivePath, asset) {
  let buffer = null;
  try {
    buffer = fs.readFileSync(archivePath);
  } catch {
    throw new InstallError('extract_failed');
  }
  const entries = zipEntriesOf(buffer);
  const members = new Set(entries.map((entry) => memberNameOf(entry.name)));
  const accepted = [];
  const files = [];
  const excluded = [];
  for (const entry of entries) {
    if (!isSafeMember(entry.name)) throw new InstallError('archive_path_unsafe', asset);
    if (memberNameOf(entry.name) === 'piper') continue;
    if (isExcluded(entry.name)) {
      excluded.push(entry.name);
      continue;
    }
    if ((entry.flags & ZIP_ENCRYPTED_FLAG) !== 0) throw new InstallError('zip_method_unsupported', asset);
    if (entry.method !== ZIP_STORED && entry.method !== ZIP_DEFLATED) {
      throw new InstallError('zip_method_unsupported', asset);
    }
    const type = entry.mode & ZIP_TYPE_MASK;
    if (type === ZIP_TYPE_LINK) throw new InstallError('zip_entry_type', asset);
    const directory = entry.name.endsWith('/');
    if (directory) {
      if (type !== 0 && type !== ZIP_TYPE_DIRECTORY) throw new InstallError('zip_entry_type', asset);
    } else if (type !== 0 && type !== ZIP_TYPE_REGULAR) {
      throw new InstallError('zip_entry_type', asset);
    }
    accepted.push(entry);
    if (!directory) files.push(entry.name);
  }
  return { buffer, asset, accepted, files, excluded, members, names: entries.map((entry) => entry.name) };
}

// Write the accepted entries into the scratch tree, refusing an entry whose bytes disagree with the
// size it declares. Only this install's own accepted members are ever written.
function extractZip(listing, dest) {
  for (const entry of listing.accepted) {
    const target = pathInside(dest, memberNameOf(entry.name));
    if (entry.name.endsWith('/')) {
      try {
        fs.mkdirSync(target, { recursive: true, mode: 0o755 });
      } catch {
        throw new InstallError('extract_failed');
      }
      continue;
    }
    const buffer = listing.buffer;
    if (entry.localOffset + 30 > buffer.length || buffer.readUInt32LE(entry.localOffset) !== ZIP_LOCAL_SIGNATURE) {
      throw new InstallError('extract_failed');
    }
    const nameLength = buffer.readUInt16LE(entry.localOffset + 26);
    const extraLength = buffer.readUInt16LE(entry.localOffset + 28);
    const start = entry.localOffset + 30 + nameLength + extraLength;
    const end = start + entry.compressedSize;
    if (end > buffer.length) throw new InstallError('extract_failed');
    const raw = buffer.subarray(start, end);
    let bytes = null;
    if (entry.method === ZIP_DEFLATED) {
      try {
        bytes = zlib.inflateRawSync(raw);
      } catch {
        throw new InstallError('extract_failed');
      }
    } else {
      bytes = Buffer.from(raw);
    }
    if (bytes.length !== entry.uncompressedSize) throw new InstallError('zip_size_mismatch', listing.asset);
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
      fs.writeFileSync(target, bytes, { mode: 0o644 });
    } catch {
      throw new InstallError('extract_failed');
    }
  }
}

// --- the shared unpack ------------------------------------------------------------------------

// Steps 4 to 6 for one verified archive: read the listing, refuse what the catalog does not allow,
// require every required member, unpack every permitted file and link, and hand the store a verified
// tree.
type ArchiveListing = { accepted: any[]; files: any[]; excluded: any[]; members: Set<any>; names?: string[] };

async function unpackVerified(settings) {
  const { archivePath, platform, row, run, timeoutMs } = settings;
  // A fresh scratch tree per unpack: a fixed `.extract` could be reused, and a leftover tree is where
  // a planted link would wait. `layout` carries the same paths, with this directory in place of it.
  const layout = { ...settings.layout, extract: store.prepareExtract({ root: settings.layout.base, platform }) };
  const listing: ArchiveListing = row.format === 'zip'
    ? zipListing(archivePath, row.asset)
    : await tarListing({ archivePath, row, run, timeoutMs });

  // Rule 1's other half: every REQUIRED member the row names must be there, exactly once. The rest of
  // the archive is extracted as well: the data tree is the publisher's.
  for (const member of row.requiredMembers) {
    const wanted = memberNameOf(member);
    // A zip lists every entry it holds; a tar lists the members the catalog accepted.
    const members = listing.names ?? listing.accepted;
    const found = members.filter((name) => memberNameOf(name) === wanted).length;
    if (found !== 1) throw new InstallError('archive_incomplete');
  }

  // Rule 3: only the accepted members are unpacked, so an excluded tree is never written at all.
  if (row.format === 'zip') extractZip(listing, layout.extract);
  else await extractTar({ archivePath, listing, layout, row, run, timeoutMs });

  // The store moves the verified files and links into place and makes the executable runnable itself.
  // Directories are created as the parents of what they hold, which is also all tar gives us when it
  // is not asked to extract a directory name.
  store.promoteTree({
    root: layout.base,
    platform,
    tree: layout.extract,
    members: listing.files,
    executable: row.binary,
  });

  let written = null;
  try {
    written = fs.lstatSync(layout.binary);
  } catch {
    throw new InstallError('extract_failed');
  }
  if (!written.isFile()) throw new InstallError('extract_failed');
  let binarySha256 = null;
  try {
    binarySha256 = sha256File(layout.binary);
  } catch {
    throw new InstallError('extract_failed');
  }
  return {
    path: layout.binary,
    bytes: written.size,
    sha256: binarySha256,
    members: listing.files.length,
    excluded: listing.excluded.length,
  };
}

// How one row's digest is described to a person: the publisher's own, or one this project measured
// on the day the row states. A measured digest is never described as published.
function digestSentence(row) {
  if (row.digestSource === 'published') return 'sha256 published by the publisher';
  if (row.digestSource === 'measured') {
    const day = typeof row.measuredOn === 'string' && row.measuredOn !== '' ? row.measuredOn : 'an unstated date';
    return `sha256 measured by this project on ${day} (not published by the publisher)`;
  }
  return 'sha256 origin not stated';
}

// The lines a person reads BEFORE an install: the asset's own name, its exact byte count, the
// licence, and whose digest it is. T12 (S20): the shape is the ONE shared formatter's, so the
// measured-versus-published wording and the licence are stated in exactly one place for every
// engine, and a caller that lists several files states them through that same formatter once.
function confirmationLines(row) {
  const entry = isPlainObject(row) ? row : {};
  const name = typeof entry.asset === 'string' ? entry.asset : (typeof entry.name === 'string' ? entry.name : 'the asset');
  return sharedConfirmationLines({
    files: [{
      name,
      bytes: entry.sizeBytes,
      licence: entry.licence,
      digestSource: entry.digestSource,
      measuredOn: entry.measuredOn,
    }],
  });
}

// The confirmation a person reads after an install: the asset name, its exact byte count, the
// licence, where the component landed, and whose digest it is.
function confirmationLine(result) {
  const answer = isPlainObject(result) ? result : {};
  if (answer.kind === 'binary') {
    const bytes = Number.isSafeInteger(answer.archiveBytes) ? `${answer.archiveBytes} bytes` : 'an unstated number of bytes';
    return `piper ${answer.platform}: ${answer.asset}, ${bytes}, licence ${answer.licence}, ${digestSentence(answer)}, installed at ${answer.path}`;
  }
  if (answer.kind === 'voice') {
    const files = Array.isArray(answer.files) ? answer.files : [];
    const described = files.map((file) => {
      const bytes = Number.isSafeInteger(file.bytes) ? `${file.bytes} bytes` : 'an unstated number of bytes';
      return `${file.name}, ${bytes}, ${digestSentence(file)}`;
    });
    return `voice ${answer.id}: ${described.join('; ')}, licence ${answer.licence}, installed at ${answer.path}`;
  }
  return '';
}

// The transport an install runs: the caller's own when it gave one, else the catalog-bounded one.
function transportOf(settings, catalog) {
  if (typeof settings.transport === 'function') return settings.transport;
  return createDownloadTransport({ fetchImpl: settings.fetchImpl, catalog });
}

// The three words a progress renderer shows. A phase is a WORD, never a formatted message.
const PHASE_DOWNLOADING = 'Downloading';
const PHASE_EXTRACTING = 'Extracting';
const PHASE_FINISHING = 'Finishing';

// Progress is best effort and additive: the caller's renderer gets the component and the item being
// worked on, the phase it is in, the byte total the catalog pins and the bytes received so far — and
// `receivedBytes` keeps its original meaning, so a caller that only reads that one field still works.
// The catalog's own total always wins over a transport's content length: the row is what was pinned.
function progressReporter(onProgress, base) {
  if (typeof onProgress !== 'function') return () => {};
  const fixedTotal = Number.isFinite(base.totalBytes) && base.totalBytes > 0 ? base.totalBytes : null;
  return (progress) => {
    const answer = { ...base, ...(isPlainObject(progress) ? progress : {}) };
    if (fixedTotal !== null) answer.totalBytes = fixedTotal;
    if (Number.isFinite(answer.receivedBytes) && Number.isFinite(answer.totalBytes) && answer.totalBytes > 0) {
      answer.percent = Math.min(100, Math.max(0, Math.floor((answer.receivedBytes * 100) / answer.totalBytes)));
    }
    try {
      onProgress(answer);
    } catch {
      /* The caller's renderer never decides the outcome of an install. */
    }
  };
}

// S12: the piper binary for one platform, pinned by its archive digest, unpacked only after that
// digest passes, installed runnable with its data tree beside it, and with everything it landed
// recorded in `binary.json`.
//
// `hostPlatform` (default: this host) and the `report` / `exists` injections are the seam the
// C-library check is read through, so a suite can state a musl host without one.
// What an install answers: the component it landed and, beside it, the confirmation line a person
// reads. `confirmation` is filled in at the end of the install, from the same text a caller prints.
type InstalledBinary = {
  kind: string;
  platform: any;
  path: string;
  bytes: number;
  sha256: string;
  asset: any;
  archiveBytes: number;
  archive: any;
  archiveSha256: string;
  format: any;
  digestSource: any;
  measuredOn: any;
  members: number;
  licence: any;
  confirmation?: string;
};

async function installBinary(options: InstallSeam = {}) {
  const settings: InstallSeam = isPlainObject(options) ? options : {};
  const catalog = settings.catalog;
  const platform = platformOf(settings.platform === undefined ? currentPlatform() : settings.platform);
  const row = checkedRow('binary', binaryEntryOf(platform, catalog));
  // The row check above is what makes this digest a pinned, whole SHA-256: an unpinned row never
  // reaches a request, and a measured one is checked exactly like a published one.
  const archiveSha256 = row.sha256;
  const root = settings.root;
  const hostPlatform = typeof settings.hostPlatform === 'string' ? settings.hostPlatform : process.platform;
  // Step 2: before a path is created or a byte is fetched, a linux host's C library is checked.
  assertCLibrary(hostPlatform, { report: settings.report, exists: settings.exists });

  const layout = store.binaryLayout(root, platform, row.binary);
  if (store.isInstalled(root, { platform }) !== null) throw new store.StoreError('install_already');

  const transport = transportOf(settings, catalog);
  const run = typeof settings.run === 'function' ? settings.run : defaultTarRunner;
  const timeoutMs = Number.isFinite(settings.timeoutMs) && settings.timeoutMs > 0
    ? Math.floor(settings.timeoutMs)
    : DEFAULT_TAR_TIMEOUT_MS;

  store.ensureDir(layout.dir);
  const archivePath = layout.archive(row.asset);
  const partial = store.partialPath(archivePath);
  const report = progressReporter(settings.onProgress, {
    phase: PHASE_DOWNLOADING,
    component: 'Piper',
    item: row.asset,
    totalBytes: row.sizeBytes,
  });
  // The verified archive is the only thing this module keeps while it works, and never after.
  try {
    await transport({
      name: row.asset,
      source: row.source,
      target: partial,
      signal: settings.signal,
      onProgress: report,
    });
    // Step 3: the digest decides BEFORE the archive is read. A mismatch removes the partial and
    // nothing was installed.
    await store.acceptFile({
      root,
      partial,
      target: archivePath,
      sizeBytes: row.sizeBytes,
      sha256: archiveSha256,
    });

    report({ phase: PHASE_EXTRACTING });
    const unpacked = await unpackVerified({ archivePath, layout, platform, row, run, timeoutMs });
    report({ phase: PHASE_FINISHING, receivedBytes: row.sizeBytes });
    const measuredOn = row.digestSource === 'measured' ? row.measuredOn : null;
    store.writeRecord(root, layout.record, {
      platform,
      archive: row.asset,
      format: row.format,
      archiveSha256,
      binary: row.binary,
      binarySha256: unpacked.sha256,
      bytes: unpacked.bytes,
      digestSource: row.digestSource,
      measuredOn,
      required: [...row.requiredMembers],
      members: unpacked.members,
      excluded: unpacked.excluded,
    });
    const result: InstalledBinary = {
      kind: 'binary',
      platform,
      path: unpacked.path,
      bytes: unpacked.bytes,
      sha256: unpacked.sha256,
      asset: row.asset,
      archiveBytes: row.sizeBytes,
      archive: row.asset,
      archiveSha256,
      format: row.format,
      digestSource: row.digestSource,
      measuredOn: measuredOn === null ? undefined : measuredOn,
      members: unpacked.members,
      licence: row.licence,
    };
    result.confirmation = confirmationLine(result);
    return result;
  } finally {
    discard(archivePath, { force: true });
    discard(layout.extract, { recursive: true, force: true });
  }
}

// S12: one voice as its complete pinned pair — the model and its config — verified together so a
// failure part way keeps nothing.
type InstalledVoiceFile = { name: any; kind: any; bytes: any; sha256: any; digestSource: any; measuredOn?: any };

type InstalledVoice = {
  kind: string;
  id: any;
  label: any;
  language: any;
  licence: any;
  path: string;
  bytes: number;
  files: any[];
  confirmation?: string;
};

async function installVoice(options: InstallSeam = {}) {
  const settings: InstallSeam = isPlainObject(options) ? options : {};
  const catalog = settings.catalog;
  const voice = checkedRow('voice', voiceEntryOf(settings.voice, catalog));
  const files = Array.isArray(voice.files) ? voice.files.filter(isPlainObject) : [];
  const models = files.filter((file) => file.kind === 'model');
  const configs = files.filter((file) => file.kind === 'config');
  if (models.length !== 1 || configs.length !== 1) throw new InstallError('voice_incomplete');
  const pair = [checkedRow('file', models[0]), checkedRow('file', configs[0])];
  const digests = pair.map((file) => file.sha256);

  const root = settings.root;
  const layout = store.voiceLayout(root, voice.id);
  if (store.isInstalled(root, { voice: voice.id }) !== null) throw new store.StoreError('install_already');

  const transport = transportOf(settings, catalog);
  store.ensureDir(layout.dir);

  const totalBytes = pair.reduce((total, file) => total + file.sizeBytes, 0);
  const report = progressReporter(settings.onProgress, {
    phase: PHASE_DOWNLOADING,
    component: 'Voice',
    item: voice.id,
    totalBytes,
  });

  const downloads = [];
  let completedBytes = 0;
  for (let index = 0; index < pair.length; index += 1) {
    const file = pair[index];
    const target = layout.file(file.name);
    const partial = store.partialPath(target);
    await transport({
      name: file.name,
      source: file.source,
      target: partial,
      signal: settings.signal,
      onProgress: (progress) => {
        const received = isPlainObject(progress) && Number.isFinite(progress.receivedBytes) ? progress.receivedBytes : 0;
        report({ ...(isPlainObject(progress) ? progress : {}), receivedBytes: completedBytes + received });
      },
    });
    completedBytes += file.sizeBytes;
    downloads.push({ partial, target, sizeBytes: file.sizeBytes, sha256: digests[index] });
  }

  // Both files are verified before either is promoted.
  const accepted = await store.acceptFiles({ root, files: downloads });
  report({ phase: PHASE_FINISHING, receivedBytes: totalBytes });
  const recorded = accepted.map((file, index) => {
    const entry: InstalledVoiceFile = {
      name: pair[index].name,
      kind: pair[index].kind,
      bytes: file.bytes,
      sha256: file.sha256,
      digestSource: pair[index].digestSource,
    };
    if (pair[index].digestSource === 'measured') entry.measuredOn = pair[index].measuredOn;
    return entry;
  });
  store.writeRecord(root, layout.record, {
    id: voice.id,
    label: voice.label,
    language: voice.language,
    licence: voice.licence,
    files: recorded,
  });

  const result: InstalledVoice = {
    kind: 'voice',
    id: voice.id,
    label: voice.label,
    language: voice.language,
    licence: voice.licence,
    path: layout.dir,
    bytes: accepted.reduce((total, file) => total + file.bytes, 0),
    files: recorded.map((file, index) => ({ ...file, path: accepted[index].path })),
  };
  result.confirmation = confirmationLine(result);
  return result;
}

// The probe T10 asks for: is the local voice usable on this host right now? It reads the files on
// disk and nothing else — no download, no spawn, no network — and any doubt answers `false`, because
// a readiness probe reports and never refuses.
//
// It is engine-aware through the `engine` seam: when the caller hands over an engine it resolved
// (`options.engine`), that engine is what makes the install usable, and no binary this package
// installed is required. When no engine seam is given the package's own install is what is read, so
// every existing caller keeps its meaning. A named voice is asked about only when it is named.
function isReady(root, voice, options: ReadinessSeam = {}) {
  const settings: ReadinessSeam = isPlainObject(options) ? options : {};
  const platform = settings.platform === undefined ? currentPlatform() : settings.platform;
  if (settings.engine === undefined) {
    // The legacy answer: this package's own install for a pinned platform.
    if (typeof platform !== 'string' || !PLATFORMS.includes(platform)) return false;
    if (store.isInstalled(root, { platform }) === null) return false;
  } else if (settings.engine === null) {
    // The caller resolved an engine and there is none.
    return false;
  }
  if (voice === undefined || voice === null || voice === '') return true;
  return store.isInstalled(root, { voice }) !== null;
}

// Whether ANY voice is installed under the root: the second half of "the engine is there and a voice
// is too", kept in one place so readiness does not restate the catalog walk itself.
function voiceInstalled(root, catalog = CATALOG) {
  try {
    const installed = store.listInstalled(root, catalog);
    return Array.isArray(installed.voices) && installed.voices.length > 0;
  } catch {
    return false;
  }
}

module.exports = {
  InstallError,
  MESSAGES,
  cLibraryState,
  confirmationLine,
  confirmationLines,
  currentPlatform,
  installBinary,
  installVoice,
  isReady,
  voiceInstalled,
};
