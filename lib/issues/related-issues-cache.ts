'use strict';
// The in-process cache of the three scoped issue
// views the rail's ONE combined read answers (`mine`, `assigned`, `involved`).
//
// Pure by contract: no imports, no child process and no clock but the one
// injected. State is process memory only — nothing is ever written to disk —
// and it is kept per repository identity (`<host>/<owner>/<repo>`), so a session
// that moves between checkouts can never show one repository's rows under
// another's name.
//
// The first sync reads up to 100 per bucket and REPLACES it. Later syncs read
// the newest 20 and MERGE by issue number. A merge cannot see an issue that was
// closed or unassigned (it simply leaves the result), so after every apply each
// bucket that is not truncated is held to one invariant: the cached row count
// must equal the `issueCount` the same response reported. A mismatch is exactly
// how a departed issue is detected, and it makes the NEXT `plan` a full re-read
// of the three buckets. A bucket whose `issueCount` exceeds `bucketCap` is
// `truncated`: the invariant is skipped for it — a bucket the cache cannot hold
// whole is never held to a count it cannot store — and the truncation is
// reported to the caller instead of being looped over.
//
// Two times are kept per entry: `fullAt` moves only when a FULL apply
// replaces the buckets, and `syncedAt` moves on every apply and is what `get`
// reports. `plan` compares `fullAt` with `fullTtlMs`, so a steady stream of
// deltas can never postpone the ten-minute full re-read.
//
// `apply` also accepts the caller's start-ordered `sequence`: a response
// whose sequence is older than the last one applied for that identity is ignored
// whole, so a full read that finishes after a newer one can never overwrite it.
//
// `get` hands out copies, so a consumer can never mutate the cache through a
// frame it rendered. It reports the entry's own `truncated` and `inconsistent`
// facts: a consumer that reports a TOTAL must not claim an exact one from
// an entry whose cached rows no longer match the count the response reported —
// that is the same fact `plan` acts on. `apply` never throws: a failed or
// malformed answer leaves the cached entry exactly as it was.

type BucketKey = 'mine' | 'assigned' | 'involved';

const BUCKET_KEYS: BucketKey[] = ['mine', 'assigned', 'involved'];
// The two read sizes: the first sync is the full one, every later one
// is the newest 20 that can still change what the rail shows.
const FULL_FIRST = 100;
const DELTA_FIRST = 20;
const DEFAULT_FULL_TTL_MS = 600000;
const DEFAULT_BUCKET_CAP = 100;

type RawObject = Record<string, unknown>;

// One cached row: the issue number it is filed under and the fields this cache reads itself.
// Every other field of the answer travels with the row untouched, because the consumer renders it.
interface IssueRow extends RawObject {
  number: number;
  updatedAt?: unknown;
  labels?: unknown;
  assignees?: unknown;
  reactions?: unknown;
}

// A value that is an object and not an array, checked before any field of it is read.
function isRecord(value: unknown): value is RawObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A row this cache can hold: a positive integer issue number is what makes it mergeable and
// countable, so a row without one never enters a bucket.
function isIssueRow(value: unknown): value is IssueRow {
  return isRecord(value) && typeof value.number === 'number' && Number.isInteger(value.number) && value.number > 0;
}

function updatedAtValue(row: IssueRow) {
  const raw = row.updatedAt;
  const parsed = typeof raw === 'string' ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function copyIssue(row: IssueRow): IssueRow {
  const copy = { ...row };
  if (Array.isArray(row.labels)) copy.labels = row.labels.map((label: unknown) => (isRecord(label) ? { ...label } : label));
  if (Array.isArray(row.assignees)) copy.assignees = row.assignees.slice();
  if (row.reactions && typeof row.reactions === 'object') copy.reactions = { ...row.reactions };
  return copy;
}

// The rows of one bucket, deduplicated by issue number (a later occurrence
// replaces an earlier one) and stored as copies. A row without a usable number
// cannot be merged or counted, so it never enters the cache.
function normalizeRows(rows: unknown): IssueRow[] {
  const byNumber = new Map<number, IssueRow>();
  if (!Array.isArray(rows)) return [];
  for (const row of rows) {
    if (!isIssueRow(row)) continue;
    byNumber.set(row.number, copyIssue(row));
  }
  return [...byNumber.values()];
}

// A delta MERGES by issue number. The freshly read row is the newer one, so it
// replaces the stored row; a stored row whose number the delta did not mention
// stays exactly as it was (which is what lets the count invariant notice an
// issue that left the result).
function mergeRows(previous: IssueRow[] | undefined, incoming: IssueRow[]): IssueRow[] {
  const byNumber = new Map<number, IssueRow>();
  for (const row of previous || []) byNumber.set(row.number, copyIssue(row));
  for (const row of incoming) {
    const existing = byNumber.get(row.number);
    if (existing === undefined || updatedAtValue(row) >= updatedAtValue(existing)) {
      byNumber.set(row.number, row);
    }
  }
  return [...byNumber.values()];
}

function sortAndTrim(rows: IssueRow[], cap: number): IssueRow[] {
  return rows
    .slice()
    .sort((left, right) => updatedAtValue(right) - updatedAtValue(left))
    .slice(0, cap);
}

interface IssuesCacheOptions {
  now?: () => number;
  fullTtlMs?: number;
  bucketCap?: number;
}

interface IssuesCacheApplyOptions {
  full?: boolean;
  sequence?: number;
}

// One identity's stored buckets, the counts the answers reported, and the two times
// `plan` and `get` answer from.
interface IssuesCacheEntry {
  buckets: Record<string, IssueRow[]>;
  counts: Record<string, number>;
  truncated: Record<string, boolean>;
  inconsistent: boolean;
  fullAt: number;
  syncedAt: number;
  lastApplied: number | null;
}

function createIssuesCache(options: IssuesCacheOptions = {}) {
  const opts: IssuesCacheOptions = options && typeof options === 'object' ? options : {};
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const fullTtlMs = typeof opts.fullTtlMs === 'number' && Number.isFinite(opts.fullTtlMs) && opts.fullTtlMs >= 0
    ? opts.fullTtlMs
    : DEFAULT_FULL_TTL_MS;
  const bucketCap = typeof opts.bucketCap === 'number' && Number.isInteger(opts.bucketCap) && opts.bucketCap > 0
    ? opts.bucketCap
    : DEFAULT_BUCKET_CAP;
  const entries = new Map<string, IssuesCacheEntry>();

  // The injected clock is the module's only notion of time; a clock that throws
  // or answers nonsense costs the staleness window, never a caller.
  function clock() {
    try {
      const value = now();
      return Number.isFinite(value) ? value : 0;
    } catch {
      return 0;
    }
  }

  function plan(identity: string) {
    const entry = entries.get(identity);
    if (!entry) return { full: true, first: FULL_FIRST };
    if (entry.inconsistent === true) return { full: true, first: FULL_FIRST };
    // The ten-minute bound is measured from the last FULL
    // read. Every delta stamps `syncedAt`, but only a full apply moves `fullAt`,
    // so a steady stream of deltas can never postpone the full re-read forever.
    const age = clock() - entry.fullAt;
    if (!Number.isFinite(age) || age >= fullTtlMs) return { full: true, first: FULL_FIRST };
    return { full: false, first: DELTA_FIRST };
  }

  function apply(identity: string, response: unknown, applyOptions: IssuesCacheApplyOptions = {}) {
    const buckets = isRecord(response) && response.ok === true && isRecord(response.buckets)
      ? response.buckets
      : null;
    if (buckets === null) {
      return { consistent: false, truncated: { mine: false, assigned: false, involved: false } };
    }
    const full = Boolean(applyOptions && applyOptions.full === true);
    // The caller numbers a read when it STARTS. An answer
    // older than the last one applied for this identity is ignored whole — a
    // full read that finishes after a newer one can never overwrite it.
    const requestedSequence = applyOptions && applyOptions.sequence;
    const sequence = typeof requestedSequence === 'number' && Number.isFinite(requestedSequence) ? requestedSequence : null;
    const previous = entries.get(identity);
    if (sequence !== null && previous && Number.isFinite(previous.lastApplied)
      && sequence <= previous.lastApplied) {
      return { consistent: false, truncated: { ...previous.truncated } };
    }
    const at = clock();
    const next: IssuesCacheEntry = {
      buckets: {},
      counts: {},
      truncated: {},
      inconsistent: false,
      fullAt: full || !previous ? at : previous.fullAt,
      syncedAt: at,
      lastApplied: sequence !== null
        ? sequence
        : (previous && Number.isFinite(previous.lastApplied) ? previous.lastApplied : null),
    };
    for (const key of BUCKET_KEYS) {
      const answer = buckets[key];
      if (!isRecord(answer)) {
        // A malformed answer is not a state change: the cached entry stays as
        // it was and the caller is told the result is not trustworthy.
        return { consistent: false, truncated: { mine: false, assigned: false, involved: false } };
      }
      const issueCount = answer.issueCount;
      const issues = answer.issues;
      if (typeof issueCount !== 'number' || !Number.isInteger(issueCount) || issueCount < 0
        || !Array.isArray(issues)) {
        return { consistent: false, truncated: { mine: false, assigned: false, involved: false } };
      }
      const incoming = normalizeRows(issues);
      const merged = full || !previous ? incoming : mergeRows(previous.buckets[key], incoming);
      next.buckets[key] = sortAndTrim(merged, bucketCap);
      next.counts[key] = issueCount;
      next.truncated[key] = issueCount > bucketCap;
      if (!next.truncated[key] && next.buckets[key].length !== issueCount) {
        next.inconsistent = true;
      }
    }
    entries.set(identity, next);
    return {
      consistent: next.inconsistent === false,
      truncated: { ...next.truncated },
    };
  }

  function get(identity: string) {
    const entry = entries.get(identity);
    if (!entry) return null;
    const buckets: Record<string, IssueRow[]> = {};
    for (const key of BUCKET_KEYS) {
      buckets[key] = entry.buckets[key].map(copyIssue);
    }
    return {
      buckets,
      truncated: { ...entry.truncated },
      inconsistent: entry.inconsistent === true,
      syncedAt: entry.syncedAt,
    };
  }

  function drop(identity: string) {
    entries.delete(identity);
  }

  function clear() {
    entries.clear();
  }

  return { get, plan, apply, drop, clear };
}

module.exports = { createIssuesCache };
