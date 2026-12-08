'use strict';
// The determinism plumbing for bytes that came from a network fetch.
//
// A fetched asset is recorded with where it came from, the licence it is used under and the
// SHA-256 of the bytes that landed in the workspace, so a rerun resolves the same file instead of
// trusting a URL. The digest is computed here in bounded chunks — a stock clip is tens of
// megabytes, so nothing is read whole — a recorded entry is checked against the file on disk, and
// a mismatch is refused rather than served.
//
// `sha256File` is the helper. `recordAsset` and `verifyAsset` own the entry, and both resolve the
// file inside ONE injected directory: a path or a link that leaves it is refused, so provenance
// can never be recorded for bytes this workspace does not hold.
//
// The directory is a parameter of every entry, like the workspace root: this module decides no
// storage location of its own.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { WorkspaceError } = require('./errors.ts');

const CHUNK_BYTES = 64 * 1024;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function isNonblankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

// The SHA-256 of one file's bytes, read in bounded chunks. Two runs over the same bytes answer the
// same hex string; that is the whole determinism the caller needs from it.
function sha256File(file: string): string {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(file, 'r');
    for (;;) {
      const read = fs.readSync(descriptor, buffer, 0, CHUNK_BYTES, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // A descriptor the OS already released needs no second release.
      }
    }
  }
  return hash.digest('hex');
}

// The one file inside `dir` that the entry names, resolved through its REAL path, so a download
// recorded behind a link that leaves the directory is refused instead of hashed.
// The caller's directory and the one file name it names: both are validated below, so the seam
// takes whatever it was handed.
type AssetSeam = { dir?: unknown; file?: unknown };

function resolveAsset({ dir, file }: AssetSeam = {}): { file: string; path: string } {
  if (!isNonblankString(dir) || !isNonblankString(file)) throw new WorkspaceError('asset_missing');
  // Both are non-blank strings once the guard above returned.
  const base = path.resolve(dir);
  const target = path.resolve(base, file);
  if (!inside(base, target) || target === base) throw new WorkspaceError('asset_outside');
  let baseReal;
  let targetReal;
  try {
    baseReal = fs.realpathSync(base);
    targetReal = fs.realpathSync(target);
  } catch {
    throw new WorkspaceError('asset_missing');
  }
  if (!inside(baseReal, targetReal) || targetReal === baseReal) throw new WorkspaceError('asset_outside');
  let stats;
  try {
    stats = fs.statSync(targetReal);
  } catch {
    throw new WorkspaceError('asset_missing');
  }
  if (!stats.isFile()) throw new WorkspaceError('asset_missing');
  return { file: path.relative(baseReal, targetReal), path: targetReal };
}

// The entry a fetched asset is stored with: where it came from, the licence it is used under and
// the digest of the bytes on disk. A source or a licence that is missing is refused, never
// recorded as an empty string.
function recordAsset({
  dir,
  file,
  source,
  licence,
}: AssetSeam & { source?: unknown; licence?: unknown } = {}): { file: string; source: string; licence: string; digest: string } {
  if (!isNonblankString(source) || !isNonblankString(licence)) {
    throw new WorkspaceError('provenance_incomplete');
  }
  const asset = resolveAsset({ dir, file });
  return { file: asset.file, source, licence, digest: sha256File(asset.path) };
}

// The recorded digest checked against the file the entry names. A digest that is not a SHA-256
// digest, and a recorded one that no longer matches the bytes on disk, are both refused.
function verifyAsset({ dir, asset }: { dir?: unknown; asset?: { file?: string; digest?: unknown } | null } = {}): string {
  const entry = asset !== null && typeof asset === 'object' ? asset : null;
  const digest = entry === null ? undefined : entry.digest;
  if (entry === null || typeof digest !== 'string' || !DIGEST_PATTERN.test(digest)) throw new WorkspaceError('digest_invalid');
  const resolved = resolveAsset({ dir, file: entry.file });
  if (sha256File(resolved.path) !== digest) throw new WorkspaceError('digest_mismatch');
  return digest;
}

module.exports = {
  recordAsset,
  sha256File,
  verifyAsset,
};
