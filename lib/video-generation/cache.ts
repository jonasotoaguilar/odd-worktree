'use strict';
// T14 (S10, S6 — video-generation): the shared, content-addressed asset cache.
//
// WHERE the cache lives is NOT decided by this module: the ROOT is an injected parameter of
// `createCache`, so the caller passes the agent directory's `video/cache` and this module names no
// home of its own and never reads an environment variable. Two roots hold the same digest under
// the same relative path:
//
//   <root>/<first two hex>/<sha256>        the bytes, named by their digest
//   <root>/<first two hex>/<sha256>.json   the sidecar: digest, size, source, licence
//
// An entry is content-addressed, so a rerun resolves the same file instead of trusting a URL (S6).
//
// Writing is atomic and never replaces a good entry. The bytes are staged in a temporary file in
// the same directory, hashed through `sha256File`, then renamed into place: a reader never sees a
// half-written entry, a failed or refused write leaves no entry and no temporary file, and two
// writers of one digest leave exactly one entry, because both staged the same bytes.
//
// Reading re-verifies. `resolve` re-hashes the entry and compares its size with the sidecar before
// it answers a path, so bytes that changed under the cache are refused, never served. `has` is the
// same check as a yes or no answer: it is true only for an entry it has just verified, and it
// answers false for anything it could not serve rather than naming a refusal.
//
// `ensure` is the fetch path: a verified entry is answered with no fetch at all; a missing, damaged
// or unrecorded one is fetched ONCE through the caller's injected `fetch(source)`, bounded by the
// caller's maximum before the first byte and while writing, hashed before it is published, and
// REFUSED with one fixed sentence when the source delivers bytes that are not the digest asked
// for. A refusal removes only the temporary file this call created.
//
// `materialize` copies a verified entry into a caller-named workspace `assets/` directory as a real
// file under ONE path segment (the rule of T1), never a link.
//
// Every refusal is a `WorkspaceError` with one fixed sentence per code (`MESSAGES`).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { WorkspaceError } = require('./errors.ts');
const { sha256File } = require('./digest.ts');
const { validateSlug } = require('./workspace.ts');

const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const SHARD_HEX = 2;
const SIDECAR_SUFFIX = '.json';
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;

// ONE fixed sentence per failure. Nothing from a response, a header or the file system is formatted
// in, and no path or source of a caller is ever part of an answer.
const MESSAGES = Object.freeze({
  root_invalid: 'The cache root must be a path to a directory.',
  digest_invalid: 'An asset digest must be one lowercase SHA-256 hex string.',
  outside_root: 'The cache path resolves outside the cache root.',
  asset_missing: 'That asset is not in the cache.',
  entry_damaged: 'A cached asset no longer matches its recorded size and digest, so it is not served.',
  entry_incomplete: 'A cached asset is missing the digest and size its sidecar records.',
  provenance_incomplete: 'A cached asset must record its source and its licence.',
  put_input_invalid: 'A cache put needs either one file or one buffer of bytes.',
  put_changed: 'A cached asset with that digest holds different bytes, so it was not replaced.',
  source_insecure: 'Refused: that asset source is not an https URL.',
  declared_too_large: 'The asset source declares more bytes than the caller allows, so nothing was downloaded.',
  too_large: 'The asset grew past the number of bytes the caller allows, so it was stopped.',
  bound_invalid: 'The caller byte bound must be a positive whole number of bytes.',
  fetch_failed: 'The asset could not be fetched from its source.',
  digest_mismatch: 'The fetched asset does not match the digest it was requested by, so nothing was kept.',
  name_invalid: 'The asset file name must be one path segment of lowercase letters, digits, dashes and dots.',
  destination_invalid: 'The materialize destination must be a path to a directory.',
  write_failed: 'The cached asset could not be written; nothing was replaced.',
});

function refuse(code) {
  return new WorkspaceError(code, MESSAGES[code] ?? MESSAGES.write_failed);
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function unlinkQuiet(file) {
  try {
    fs.unlinkSync(file);
  } catch {
    // A file that is already gone needs no second removal.
  }
}

function closeQuiet(descriptor) {
  try {
    fs.closeSync(descriptor);
  } catch {
    // A descriptor the OS already released needs no second release.
  }
}

// A same-directory temporary file. Every write lands through one of these, so a reader never sees
// a partially written entry and a failed write leaves nothing but its own removal to do.
function temporaryPath(directory, label) {
  return path.join(directory, `.${label}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
}

// The injected root, resolved but not required to exist yet: the first write creates it, and a
// read of a root that is not there answers that nothing is cached. An existing non-directory is
// refused here, because entries can never be built under a file.
function checkedRoot(root) {
  if (typeof root !== 'string' || root.trim() === '' || root.includes('\u0000')) throw refuse('root_invalid');
  const named = path.resolve(root);
  let stats;
  try {
    stats = fs.statSync(named);
  } catch {
    return named;
  }
  if (!stats.isDirectory()) throw refuse('root_invalid');
  return named;
}

function checkedDigest(digest) {
  if (typeof digest !== 'string' || !DIGEST_PATTERN.test(digest)) throw refuse('digest_invalid');
  return digest;
}

// The caller's maximum. A bound that is not a whole number of bytes would silently stop bounding,
// so it is refused instead.
function checkedBound(size) {
  if (size === undefined || size === null) return null;
  if (!Number.isSafeInteger(size) || size <= 0) throw refuse('bound_invalid');
  return size;
}

// `https:` only, and no userinfo: the source is recorded in the sidecar and reported, so a
// credential inside one is never accepted into the cache.
function checkedSource(source) {
  let parsed = null;
  try {
    parsed = new URL(typeof source === 'string' ? source : '');
  } catch {
    throw refuse('source_insecure');
  }
  if (parsed.protocol !== 'https:') throw refuse('source_insecure');
  if (parsed.username !== '' || parsed.password !== '') throw refuse('source_insecure');
  return parsed;
}

// The shard directory, created on demand, resolved through its REAL path so a link that leaves the
// root is refused before a single byte is written under it.
function shardDirectory(root, shard) {
  try {
    fs.mkdirSync(shard, { recursive: true, mode: DIRECTORY_MODE });
  } catch {
    throw refuse('write_failed');
  }
  let realRoot;
  let realShard;
  try {
    realRoot = fs.realpathSync(root);
    realShard = fs.realpathSync(shard);
  } catch {
    throw refuse('write_failed');
  }
  if (!inside(realRoot, realShard)) throw refuse('outside_root');
  let stats;
  try {
    stats = fs.statSync(realShard);
  } catch {
    throw refuse('write_failed');
  }
  if (!stats.isDirectory()) throw refuse('outside_root');
  return realShard;
}

function writeJsonAtomic(file, value) {
  const temporary = temporaryPath(path.dirname(file), path.basename(file));
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: FILE_MODE, flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch {
    unlinkQuiet(temporary);
    throw refuse('write_failed');
  }
}

// A sidecar the cache can verify against: it must name this digest and record a whole size. Its
// source and licence are provenance for a caller, not part of the size-and-digest check.
function readSidecar(sidecar, digest) {
  let text;
  try {
    text = fs.readFileSync(sidecar, 'utf8');
  } catch {
    throw refuse('entry_incomplete');
  }
  let meta;
  try {
    meta = JSON.parse(text);
  } catch {
    throw refuse('entry_incomplete');
  }
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) throw refuse('entry_incomplete');
  if (meta.digest !== digest) throw refuse('entry_incomplete');
  if (!Number.isSafeInteger(meta.size) || meta.size < 0) throw refuse('entry_incomplete');
  return meta;
}

function entryExists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

// One entry, verified: its real path must stay inside the real root, its size must be the one the
// sidecar records, and its bytes must hash to its own name. Anything else is refused here, so no
// caller ever receives a path to bytes this cache cannot vouch for.
function openVerified(root, digest) {
  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    throw refuse('asset_missing');
  }
  const shard = path.join(root, digest.slice(0, SHARD_HEX));
  const file = path.join(shard, digest);
  let fileReal;
  try {
    fileReal = fs.realpathSync(file);
  } catch {
    throw refuse('asset_missing');
  }
  if (!inside(realRoot, fileReal) || fileReal === realRoot) throw refuse('outside_root');
  let stats;
  try {
    stats = fs.statSync(fileReal);
  } catch {
    throw refuse('asset_missing');
  }
  if (!stats.isFile()) throw refuse('asset_missing');
  let sidecarReal;
  try {
    sidecarReal = fs.realpathSync(path.join(shard, `${digest}${SIDECAR_SUFFIX}`));
  } catch {
    throw refuse('entry_incomplete');
  }
  if (!inside(realRoot, sidecarReal) || sidecarReal === realRoot) throw refuse('outside_root');
  const meta = readSidecar(sidecarReal, digest);
  if (stats.size !== meta.size) throw refuse('entry_damaged');
  if (sha256File(fileReal) !== digest) throw refuse('entry_damaged');
  return { path: fileReal, meta };
}

function bytesOf(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
  if (typeof value === 'string' && value.length > 0) return Buffer.from(value, 'utf8');
  return null;
}

// The digest of ONE put, staged in a temporary file this call owns and then hashed with
// `sha256File`. A `file` source is copied before it is hashed, so the digest always names the
// bytes that are about to be stored, even if the source changes while it is copied.
function stagedOf(root, bytes, file) {
  try {
    fs.mkdirSync(root, { recursive: true, mode: DIRECTORY_MODE });
  } catch {
    throw refuse('write_failed');
  }
  const temporary = temporaryPath(root, 'put');
  try {
    if (bytes !== null) fs.writeFileSync(temporary, bytes, { mode: FILE_MODE, flag: 'wx' });
    else {
      fs.copyFileSync(path.resolve(file), temporary, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(temporary, FILE_MODE);
    }
    return { temporary, digest: sha256File(temporary), size: fs.statSync(temporary).size };
  } catch {
    unlinkQuiet(temporary);
    throw refuse('write_failed');
  }
}

function putEntry(root, request) {
  const input = request !== null && typeof request === 'object' ? request : {};
  if (!isNonblankString(input.source) || !isNonblankString(input.licence)) throw refuse('provenance_incomplete');
  let bytes = null;
  if (input.bytes !== undefined && input.bytes !== null) bytes = bytesOf(input.bytes);
  const fromFile = isNonblankString(input.file);
  if (fromFile === (bytes !== null)) throw refuse('put_input_invalid');

  const staged = stagedOf(root, bytes, input.file);
  let directory;
  let file;
  try {
    directory = shardDirectory(root, path.join(root, staged.digest.slice(0, SHARD_HEX)));
    file = path.join(directory, staged.digest);
  } catch (error) {
    unlinkQuiet(staged.temporary);
    throw error;
  }

  // An entry already there is never replaced: the same bytes answer the same digest and keep the
  // entry and the provenance they were stored with, and bytes that changed are refused, not
  // overwritten.
  if (entryExists(file)) {
    let served = false;
    try {
      openVerified(root, staged.digest);
      served = true;
    } catch {
      served = false;
    }
    unlinkQuiet(staged.temporary);
    if (!served) throw refuse('put_changed');
    return staged.digest;
  }

  try {
    fs.renameSync(staged.temporary, file);
  } catch {
    unlinkQuiet(staged.temporary);
    throw refuse('write_failed');
  }
  writeJsonAtomic(path.join(directory, `${staged.digest}${SIDECAR_SUFFIX}`), {
    digest: staged.digest,
    size: staged.size,
    source: input.source,
    licence: input.licence,
  });
  return staged.digest;
}

function declaredLength(response) {
  const headers = response && response.headers;
  if (!headers || typeof headers.get !== 'function') return null;
  let raw = null;
  try {
    raw = headers.get('content-length');
  } catch {
    return null;
  }
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  return Number.isSafeInteger(value) ? value : null;
}

function chunkBytes(chunk) {
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf8');
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (chunk && ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return null;
}

// The body as a sequence of `{ done, value }` pulls, whichever protocol it speaks; bytes handed
// over whole are one pull. `null` means this cache cannot read that answer.
function readerOf(body) {
  if (body === undefined || body === null) return null;
  if (Buffer.isBuffer(body) || body instanceof Uint8Array || typeof body === 'string') {
    const chunk = chunkBytes(body);
    let pulled = false;
    return {
      next: () => {
        if (pulled) return Promise.resolve({ done: true, value: undefined });
        pulled = true;
        return Promise.resolve({ done: false, value: chunk });
      },
      cancel: () => undefined,
    };
  }
  if (typeof body !== 'object') return null;
  if (typeof body.getReader === 'function') {
    let reader;
    try {
      reader = body.getReader();
    } catch {
      return null;
    }
    if (!reader || typeof reader.read !== 'function') return null;
    return {
      next: () => reader.read(),
      cancel: () => (typeof reader.cancel === 'function' ? reader.cancel() : undefined),
    };
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    let iterator;
    try {
      iterator = body[Symbol.asyncIterator]();
    } catch {
      return null;
    }
    if (!iterator || typeof iterator.next !== 'function') return null;
    return {
      next: () => iterator.next(),
      cancel: () => (typeof iterator.return === 'function' ? iterator.return() : undefined),
    };
  }
  return null;
}

function cancelQuiet(reader) {
  try {
    const settled = reader.cancel();
    if (settled && typeof settled.then === 'function') settled.then(() => {}, () => {});
  } catch {
    /* nothing about a discarded answer is worth reporting */
  }
}

// Best effort only: release the connection of an answer this cache will not read.
function discardBody(response) {
  const body = response && response.body;
  if (!body || typeof body.cancel !== 'function') return;
  cancelQuiet({ cancel: () => body.cancel() });
}

// The bytes of one answer, into the temporary file this call owns, bounded while writing.
async function writtenBody(descriptor, reader, bound) {
  let total = 0;
  for (;;) {
    let pulled;
    try {
      pulled = await reader.next();
    } catch {
      throw refuse('fetch_failed');
    }
    if (pulled === null || typeof pulled !== 'object') throw refuse('fetch_failed');
    if (pulled.done === true) return total;
    const chunk = chunkBytes(pulled.value);
    if (chunk === null) throw refuse('fetch_failed');
    if (chunk.length === 0) continue;
    total += chunk.length;
    if (bound !== null && total > bound) throw refuse('too_large');
    try {
      fs.writeSync(descriptor, chunk);
    } catch {
      throw refuse('write_failed');
    }
  }
}

async function ensureEntry(root, request) {
  const input = request !== null && typeof request === 'object' ? request : {};
  const digest = checkedDigest(input.digest);
  const bound = checkedBound(input.size);

  let unservable;
  try {
    return openVerified(root, digest).path;
  } catch (error) {
    // An entry that is a link out of the root is refused, never fetched over.
    if (error.code === 'outside_root') throw error;
    unservable = error;
  }
  // Without a fetch there is nothing to refetch with, so the entry's own refusal is the answer.
  if (typeof input.fetch !== 'function') throw unservable;

  const url = checkedSource(input.source);
  let response;
  try {
    response = await input.fetch(url.href);
  } catch {
    throw refuse('fetch_failed');
  }
  if (response === null || typeof response !== 'object') throw refuse('fetch_failed');
  const status = Number.isInteger(response.status) ? response.status : null;
  if (status !== null && (status < 200 || status > 299)) {
    discardBody(response);
    throw refuse('fetch_failed');
  }
  const declared = declaredLength(response);
  if (bound !== null && declared !== null && declared > bound) {
    discardBody(response);
    throw refuse('declared_too_large');
  }
  const reader = readerOf(response.body);
  if (reader === null) {
    discardBody(response);
    throw refuse('fetch_failed');
  }

  const directory = shardDirectory(root, path.join(root, digest.slice(0, SHARD_HEX)));
  const file = path.join(directory, digest);
  const temporary = temporaryPath(directory, digest);
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', FILE_MODE);
  } catch {
    cancelQuiet(reader);
    throw refuse('write_failed');
  }

  let total = 0;
  let failure = null;
  try {
    total = await writtenBody(descriptor, reader, bound);
  } catch (error) {
    failure = error instanceof WorkspaceError ? error : refuse('fetch_failed');
  } finally {
    closeQuiet(descriptor);
  }
  if (failure !== null) {
    cancelQuiet(reader);
    unlinkQuiet(temporary);
    throw failure;
  }

  // The digest is checked BEFORE anything is published, and a mismatch removes only this call's
  // own temporary file: an entry that was already cached stays exactly as it was.
  let actual;
  try {
    actual = sha256File(temporary);
  } catch {
    unlinkQuiet(temporary);
    throw refuse('write_failed');
  }
  if (actual !== digest) {
    unlinkQuiet(temporary);
    throw refuse('digest_mismatch');
  }

  // The rename replaces the damaged or unrecorded entry this call was asked to refetch, and is
  // atomic, so two writers of one digest leave one entry with those bytes.
  try {
    fs.renameSync(temporary, file);
  } catch {
    unlinkQuiet(temporary);
    throw refuse('write_failed');
  }
  writeJsonAtomic(path.join(directory, `${digest}${SIDECAR_SUFFIX}`), {
    digest,
    size: total,
    source: url.href,
    ...(isNonblankString(input.licence) ? { licence: input.licence } : {}),
  });
  return file;
}

// The one-segment file name rule of T1, with this module's own sentence: nothing a caller names can
// climb out of the assets directory it materializes into.
function checkedFileName(fileName) {
  try {
    return validateSlug(fileName);
  } catch {
    throw refuse('name_invalid');
  }
}

function materializeEntry(root, digest, directory, fileName) {
  const name = checkedDigest(digest);
  const target = checkedFileName(fileName);
  if (typeof directory !== 'string' || directory.trim() === '' || directory.includes('\u0000')) {
    throw refuse('destination_invalid');
  }
  // Verified before the destination exists, so a refusal never leaves an empty directory behind.
  const entry = openVerified(root, name);
  let base;
  try {
    fs.mkdirSync(path.resolve(directory), { recursive: true, mode: DIRECTORY_MODE });
    base = fs.realpathSync(path.resolve(directory));
  } catch {
    throw refuse('destination_invalid');
  }
  let stats;
  try {
    stats = fs.statSync(base);
  } catch {
    throw refuse('destination_invalid');
  }
  if (!stats.isDirectory()) throw refuse('destination_invalid');
  const destination = path.join(base, target);
  if (!inside(base, destination) || destination === base) throw refuse('name_invalid');

  // A copy of the bytes, never a link: the temporary file is a real file in the destination, and
  // the rename replaces whatever a link at that name pointed at instead of following it.
  const temporary = temporaryPath(base, target);
  try {
    fs.copyFileSync(entry.path, temporary, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(temporary, FILE_MODE);
    fs.renameSync(temporary, destination);
  } catch {
    unlinkQuiet(temporary);
    throw refuse('write_failed');
  }
  let copied;
  try {
    copied = fs.lstatSync(destination);
  } catch {
    throw refuse('write_failed');
  }
  if (!copied.isFile()) throw refuse('write_failed');
  return destination;
}

function createCache({ root }: { root?: string } = {}) {
  const base = checkedRoot(root);
  const cache = {
    root: base,
    put(request) {
      return putEntry(base, request);
    },
    has(digest) {
      const name = checkedDigest(digest);
      try {
        openVerified(base, name);
        return true;
      } catch {
        return false;
      }
    },
    resolve(digest) {
      return openVerified(base, checkedDigest(digest)).path;
    },
    ensure(request) {
      return ensureEntry(base, request);
    },
    materialize(digest, directory, fileName) {
      return materializeEntry(base, digest, directory, fileName);
    },
  };
  return Object.freeze(cache);
}

module.exports = {
  MESSAGES,
  createCache,
};
