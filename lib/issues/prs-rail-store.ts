'use strict';
// The DISK half of the rail's pull-request read.
//
// `lib/issues/issues-section.ts` stays PURE — no imports, no child process, no disk —
// and owns what a read MEANS: the two buckets, the `pr` count they are painted
// as and the bucket a click is routed by. This module owns only where one entry
// sleeps between processes, exactly like `lib/issues/issues-cache-store.ts` owns the
// issues cache's: ONE small versioned JSON document under
// `$XDG_CACHE_HOME/odd-worktree/` (falling back to `~/.cache/odd-worktree/`), one
// entry per repository identity, keyed exactly as the rail keys its own reads
// (`<host>/<owner>/<repo>`), so a hydrated entry can never be painted under
// another repository's name. A cold start paints `N issues · M pr` at once
// instead of waiting for the child that answers the read.
//
// An entry holds the two bucket rows the rail reads — `mine` and `review`, each
// row its `number` and the `linkedIssues` it carries — the bucket's own TOTAL
// (the exact `issueCount` the read reported, which its window of rows may
// under-represent), and `syncedAt`, the moment the read that produced them
// landed. It deliberately stores NO count: the header's `M` is the distinct
// numbers in mine ∪ review PLUS the remainder of each bucket's total, so it is
// DERIVED here from what the document holds. A stored number can never
// contradict the rows it is painted from, and persistence can never turn a stale
// entry into a fresh one — the loader is the only thing that decides whether
// `syncedAt` is still inside the rail's window.
//
// The totals are why an entry survives a restart without
// changing a number. A read that carried 50 rows with `issueCount` 52 painted
// `52 pr`; without the total the cold start painted `50 pr`. A total below the
// rows it came with, or one that is not a count at all, is IGNORED (`null`),
// exactly like the rail's own read ignores it, so the rows stay the floor.
//
// Best effort by contract: nothing here throws, and nothing here is on a session
// or paint path — the extension calls it from its async loader alone. A malformed
// document, a version this module does not know, an entry whose shape is wrong,
// an unreadable directory or a write that cannot be committed are all SILENCE
// (`null` / `false`), never an exception and never a half-written document: the
// write is a temp file in the same directory plus a rename, so a failure leaves
// the previous document exactly as it was.
//
// The `fs` seam and the directory are injectable, so a test never touches a real
// cache directory and a host whose `fs` is broken simply gets an in-process rail.

const path = require('node:path');
const os = require('node:os');

// The document carries its own version: a reader that does not recognize one
// answers nothing instead of guessing at a shape it never wrote. It is 2, the version
// that carries the bucket totals beside the rows; a version 1 document never carried
// them, so it is SILENCE (a read, as if the cache were cold), never
// an error and never a count derived from a shape this module does not write.
const DOC_VERSION = 2;
const DIR_NAME = 'odd-worktree';
const FILE_NAME = 'prs-rail.json';
const BUCKET_KEYS = ['mine', 'review'];
// The document is bounded exactly like the issues cache: the oldest identities
// are dropped past this cap, so a long-lived machine never grows a file nobody
// asked for.
const DEFAULT_IDENTITY_LIMIT = 8;

// The promise-returning filesystem surface this module reads and writes
// through: the real `fs.promises`, or a caller's fake.
type FsSeam = Pick<typeof import('node:fs').promises, 'readFile' | 'writeFile' | 'rename' | 'mkdir'> & {
  unlink?: typeof import('node:fs').promises.unlink;
};

interface PrsRailStoreOptions {
  fs?: FsSeam | null;
  env?: Record<string, string | undefined> | null;
  limit?: number;
  dir?: string;
  home?: string;
}

function promisesSeam(): FsSeam | null {
  try {
    const fs = require('node:fs');
    return fs && fs.promises ? fs.promises : null;
  } catch {
    return null;
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A pull request number, or `null` for anything that is not one. Only a positive
// integer identifies a pull request, exactly as the rail's own read decides it.
function pullRequestNumber(value) {
  return Number.isInteger(value) && value > 0 ? value : null;
}

// The linked issues of one row, in order, without repeats: a link the rail could
// not draw is not a link here either.
function linkedIssues(value) {
  if (!Array.isArray(value)) return [];
  const kept = [];
  for (const linked of value) {
    const number = pullRequestNumber(linked);
    if (number === null || kept.includes(number)) continue;
    kept.push(number);
  }
  return kept;
}

// One bucket, or `null` when it is not a list at all. A row without a usable
// number cannot be counted or routed to, so it is not a row here either — but one
// bad row never costs the bucket the rows beside it.
function normalizeRows(rows) {
  if (!Array.isArray(rows)) return null;
  const kept = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const number = pullRequestNumber(row.number);
    if (number === null) continue;
    kept.push({ ...row, number, linkedIssues: linkedIssues(row.linkedIssues) });
  }
  return kept;
}

// One bucket's TOTAL, or `null` when it proves nothing. The header's remainder is
// the numbers a total names that the rows never carried, so a total below the
// rows it came with cannot be one of them: it is ignored rather than trusted,
// exactly like the rail's own count ignores it.
function bucketTotal(value, rows) {
  if (!Number.isInteger(value) || value < 0) return null;
  return value >= rows.length ? value : null;
}

function normalizeTotals(candidate, buckets) {
  const claimed = isObject(candidate) ? candidate : {};
  const totals = {};
  for (const key of BUCKET_KEYS) totals[key] = bucketTotal(claimed[key], buckets[key]);
  return totals;
}

// The count the header paints, DERIVED from what the document holds: the distinct
// numbers the rows carried plus, per bucket, the rows each total says its window
// cut. Two buckets that both carry a number still count it once.
function derivedCount(buckets, totals) {
  const numbers = new Set();
  for (const key of BUCKET_KEYS) {
    for (const row of buckets[key]) numbers.add(row.number);
  }
  let count = numbers.size;
  for (const key of BUCKET_KEYS) {
    const total = totals[key];
    if (total !== null && total > buckets[key].length) count += total - buckets[key].length;
  }
  return count;
}

// One stored entry, or `null` when its shape is not the one this module writes.
// A hostile entry is never repaired into something a caller would then trust.
// One stored rail row: the number the click routes by and the linked issues it
// carries. Every other field of the document row travels with it untouched.
interface RailRow {
  number: number;
  linkedIssues: number[];
}

function normalizeEntry(candidate) {
  if (!isObject(candidate)) return null;
  const identity = candidate.identity;
  if (typeof identity !== 'string' || identity.length === 0) return null;
  const buckets: { mine?: RailRow[]; review?: RailRow[] } = {};
  for (const key of BUCKET_KEYS) {
    const rows = normalizeRows(candidate[key]);
    if (rows === null) return null;
    buckets[key] = rows;
  }
  if (!Number.isFinite(candidate.syncedAt)) return null;
  // The totals travel beside the rows and the count is derived from both;
  // whatever a document says about the count itself is never read.
  const counts = normalizeTotals(candidate.counts, buckets);
  return {
    identity,
    mine: buckets.mine,
    review: buckets.review,
    counts,
    count: derivedCount(buckets, counts),
    syncedAt: candidate.syncedAt,
  };
}

function copyEntry(entry) {
  const normalized = normalizeEntry(entry);
  if (normalized === null) return null;
  const mine = normalized.mine.map((row) => ({ ...row, linkedIssues: row.linkedIssues.slice() }));
  const review = normalized.review.map((row) => ({ ...row, linkedIssues: row.linkedIssues.slice() }));
  return { ...normalized, mine, review, counts: { ...normalized.counts } };
}

function createPrsRailStore(options: PrsRailStoreOptions = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  // `fs` is the promise-returning seam this module writes and reads through; the
  // default is the real filesystem, and a test passes fakes.
  const fsSeam = isObject(opts.fs) ? opts.fs : promisesSeam();
  const env = isObject(opts.env) ? opts.env : process.env;
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : DEFAULT_IDENTITY_LIMIT;
  let writes = 0;

  // The directory the document lives in, resolved ONCE for the life of this store:
  // a store owns ONE document, and a write is FIRE AND FORGET — the read that
  // queued it has already answered — so resolving the environment again when the
  // write lands would put that entry in whichever document the caller (or a test)
  // had moved to by then, under its own identity as the key. `null` is a resolved
  // answer too (a machine with no home and no XDG), so only `undefined` means "not
  // asked yet".
  let resolvedDir: string | null | undefined;
  function directory(): string | null {
    if (resolvedDir === undefined) resolvedDir = resolveDirectory();
    return resolvedDir;
  }

  // `dir` names the directory itself; otherwise `$XDG_CACHE_HOME/odd-worktree/`,
  // else `~/.cache/odd-worktree/`. No home and no XDG means no directory at all —
  // silence, not a guess.
  function resolveDirectory(): string | null {
    try {
      if (typeof opts.dir === 'string' && opts.dir.length > 0) return path.resolve(opts.dir);
      const xdg = env ? env.XDG_CACHE_HOME : null;
      if (typeof xdg === 'string' && xdg.trim() !== '') return path.join(path.resolve(xdg), DIR_NAME);
      if (opts && 'home' in opts) {
        const home = opts.home;
        if (typeof home !== 'string' || home.length === 0) return null;
        return path.join(path.resolve(home), '.cache', DIR_NAME);
      }
      const home = os.homedir();
      if (typeof home !== 'string' || home.length === 0) return null;
      return path.join(home, '.cache', DIR_NAME);
    } catch {
      return null;
    }
  }

  function file() {
    const dir = directory();
    return dir === null ? null : path.join(dir, FILE_NAME);
  }

  // The document as a list of entries, oldest first. Anything this module cannot
  // read is `null`; any entry whose shape is wrong is dropped on its own, so one
  // hostile entry never costs the identity written beside it.
  async function readIdentities() {
    const target = file();
    if (target === null || fsSeam === null) return null;
    let text;
    try {
      text = await fsSeam.readFile(target, 'utf8');
    } catch {
      return null;
    }
    let doc;
    try {
      doc = JSON.parse(text);
    } catch {
      return null;
    }
    if (!isObject(doc) || doc.version !== DOC_VERSION || !Array.isArray(doc.identities)) return null;
    const identities = [];
    for (const candidate of doc.identities) {
      const entry = normalizeEntry(candidate);
      if (entry !== null) identities.push(entry);
    }
    return identities;
  }

  async function load(identity) {
    if (typeof identity !== 'string' || identity.length === 0) return null;
    try {
      const identities = await readIdentities();
      if (identities === null) return null;
      for (let index = identities.length - 1; index >= 0; index -= 1) {
        if (identities[index].identity === identity) return copyEntry(identities[index]);
      }
      return null;
    } catch {
      return null;
    }
  }

  // One rail read, stored as one entry: the two buckets, each bucket's total and
  // when they were read. The identity is the one the loader just proved, so an
  // entry is never written under a name the read did not come from.
  function normalizeSnapshot(identity, snapshot) {
    if (typeof identity !== 'string' || identity.length === 0) return null;
    if (!isObject(snapshot)) return null;
    return normalizeEntry({
      identity,
      mine: snapshot.mine,
      review: snapshot.review,
      counts: snapshot.counts,
      syncedAt: Number.isFinite(snapshot.syncedAt) ? snapshot.syncedAt : Date.now(),
    });
  }

  async function save(identity, snapshot) {
    const dir = directory();
    const target = file();
    if (dir === null || target === null || fsSeam === null) return false;
    const entry = normalizeSnapshot(identity, snapshot);
    if (entry === null) return false;
    try {
      const existing = await readIdentities();
      const identities = existing === null ? [] : existing;
      const kept = identities.filter((candidate) => candidate.identity !== identity);
      kept.push(entry);
      // The document holds rows and totals only: the count is DERIVED on load, so
      // no stored number can ever be painted or contradict what is. The whole
      // entry is written through one projection, so a later field cannot slip in
      // by being normalized here.
      const written = kept.slice(-limit).map((stored) => ({
        identity: stored.identity,
        mine: stored.mine,
        review: stored.review,
        counts: stored.counts,
        syncedAt: stored.syncedAt,
      }));
      const body = JSON.stringify({ version: DOC_VERSION, identities: written });
      await fsSeam.mkdir(dir, { recursive: true });
      writes += 1;
      // Atomic: the temp file lives in the SAME directory (a rename across
      // devices is not atomic, and a reader must never see half a document), and
      // the rename is what makes the new one readable.
      const temp = path.join(dir, `.${FILE_NAME}.${process.pid}.${writes}.tmp`);
      try {
        await fsSeam.writeFile(temp, body, 'utf8');
        await fsSeam.rename(temp, target);
      } catch {
        // Its own just-created temp file: removed so a failed write leaves the
        // directory exactly as it was. Best effort — the failure is already
        // silence to the caller.
        try {
          if (typeof fsSeam.unlink === 'function') await fsSeam.unlink(temp);
        } catch {
          // A temp file that cannot be removed is still not the document.
        }
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  return { load, save, directory };
}

module.exports = { createPrsRailStore };
