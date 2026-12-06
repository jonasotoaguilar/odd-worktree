'use strict';
// T13 (S12 — video-generation): the ONE outbound download the piper install needs.
//
// What this module owns: ONE `https:` attempt, and nothing else. The store decides what is
// installed and verifies the digest; this module only moves bytes into the caller's file.
//
// How it moves them:
// - The target is the caller's `.partial` file. What is already on disk is the resume point: the
//   request asks for `bytes=<size>-` and the answer is APPENDED as the chunks arrive, so a voice
//   model is never held in memory. Nothing is created before the answer has been accepted, so a
//   refused response leaves the directory exactly as it was.
// - The bound is the size the catalog row states plus the same small window the store verifies
//   within (`SIZE_TOLERANCE`). A declared length past the cap is refused before a byte is written
//   and a stream that grows past it is stopped, so this module never writes a byte the store would
//   refuse and never truncates a legitimate file down to a rounded figure.
// - `https:` only, and only the host of the catalog row's own `source`: `createDownloadTransport`
//   resolves the row from the catalog it was given and passes that host, so a request naming another
//   URL is refused rather than fetched.
// - Redirects are followed by THIS module, never by `fetch` (`redirect: 'manual'`), and only the
//   hops that row pins: at most TWO, each an `https:` URL with no userinfo, no nondefault port and a
//   hostname the ROW names exactly. GitHub release assets answer `releases/download/…` with a hop to
//   its asset host and the Hugging Face Hub answers `resolve/…` with a hop to its CDN, so the row
//   carries those exact hostnames; nothing is fetched at runtime to learn them, no wildcard matches,
//   and a redirect is never good for a second attempt. Every refusal is decided BEFORE the next
//   request exists, and a `Location` is never formatted into a message or a progress event: it
//   carries a signed query that is a bearer for that one object. Only the standardized redirect
//   statuses may trigger another request at all — a `304` is an answer about the request already
//   made, never an invitation to make another one, whatever `Location` it carries.
// - `signal` is honoured at every await, and a cancel REMOVES NOTHING: every byte received is a
//   valid prefix, which is what makes the partial resumable.
// - Progress is bytes received, and a total with a percentage ONLY when the source declares a
//   length. Nothing here invents a total.
// - The return value is the final byte count. The digest is the store's check, not the transport's:
//   a transport that also verified digests would own a second copy of the catalog's integrity rule.
//
// The HTTP layer is injected (`fetchImpl`), so no suite reaches the network.

const fs = require('node:fs');

const { WorkspaceError } = require('../errors.ts');
const { fileEntryOf } = require('./catalog.ts');
const { SIZE_TOLERANCE } = require('./store.ts');

// ONE fixed sentence per failure. Nothing from the URL, the response or the file system is formatted
// in, and nothing here ever reports a raw path.
const MESSAGES = Object.freeze({
  scheme_refused: 'Refused: that piper source is not an https URL.',
  host_refused: 'Refused: that piper source is not the host the catalog names.',
  size_unknown: 'Refused: the catalog states no size for that file, so a download has no bound.',
  declared_too_large: 'The piper source declares more bytes than the catalog states; nothing was downloaded.',
  partial_too_large: 'The partial download is already larger than the catalog states; nothing was written.',
  redirect_refused: 'The piper source answered with a redirect; nothing was downloaded.',
  redirect_unpinned: 'The piper source redirected to a host the catalog does not pin; nothing was downloaded.',
  redirect_loop: 'The piper source redirected in a loop; nothing was downloaded.',
  redirect_limit: 'The piper source redirected more often than the catalog pins; nothing was downloaded.',
  request_failed: 'The piper download could not reach its source.',
  resume_refused: 'The source did not resume the partial download, so nothing was written.',
  too_large: 'The download grew past the size the catalog states, so it was stopped.',
  truncated: 'The download ended before the size the source declared, so it was stopped.',
  cancelled: 'The download was cancelled.',
});

// The two hops a row may pin: the measured chain on every publisher this catalog names is one.
const MAX_PINNED_REDIRECTS = 2;

// A `3xx` is a redirect only when it is one of the standardized statuses a GET may follow.
const REDIRECT_STATUSES = Object.freeze(new Set([301, 302, 303, 307, 308]));

// The transport's own name for a refused download, so a caller can tell a transport failure from a
// store one by `name` while both remain the ONE refusal type of this slice.
class DownloadError extends WorkspaceError {
  constructor(code) {
    super(code, MESSAGES[code] ?? MESSAGES.request_failed);
    this.name = 'DownloadError';
  }
}

function isAborted(signal) {
  return Boolean(signal) && signal.aborted === true;
}

// The hard cap: the row's own figure plus the window the store verifies within.
function boundOf(expectedBytes) {
  if (typeof expectedBytes !== 'number' || !Number.isFinite(expectedBytes) || expectedBytes <= 0) return null;
  return Math.floor(expectedBytes * (1 + SIZE_TOLERANCE));
}

// Progress is best effort: a caller's renderer never decides the outcome of a download.
function reportProgress(onProgress, receivedBytes, totalBytes) {
  if (typeof onProgress !== 'function') return;
  const progress: { receivedBytes: any; totalBytes?: number; percent?: number } = { receivedBytes };
  if (typeof totalBytes === 'number' && Number.isFinite(totalBytes) && totalBytes > 0) {
    progress.totalBytes = totalBytes;
    progress.percent = Math.min(100, Math.max(0, Math.floor((receivedBytes * 100) / totalBytes)));
  }
  try {
    onProgress(progress);
  } catch {
    // The caller's own failure is not the download's.
  }
}

// The source is checked before anything is fetched: `https:` only, and the host the catalog row
// names. A row with no readable host matches nothing.
function checkedSource(url, expectedHost) {
  let parsed = null;
  try {
    parsed = new URL(typeof url === 'string' ? url : '');
  } catch {
    throw new DownloadError('scheme_refused');
  }
  if (parsed.protocol !== 'https:') throw new DownloadError('scheme_refused');
  const host = typeof expectedHost === 'string' ? expectedHost.trim().toLowerCase() : '';
  if (host === '' || parsed.host.toLowerCase() !== host) throw new DownloadError('host_refused');
  return parsed;
}

// The exact hostnames one row pins, lowercased, with anything unusable dropped.
function pinnedHostsOf(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((host) => typeof host === 'string' && host.trim() !== '')
    .map((host) => host.trim().toLowerCase());
}

// The `Location` a redirect carries, or `null` when it carries none this module can read. The value
// is returned to be validated, never to be formatted into anything.
function redirectLocationOf(response) {
  const headers = response && response.headers;
  if (!headers || typeof headers.get !== 'function') return null;
  let raw = null;
  try {
    raw = headers.get('location');
  } catch {
    return null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

// The one destination a pinned hop may reach: `https:`, no userinfo, no nondefault port, and a
// hostname this row pins EXACTLY. Anything else is refused here, before a second request exists.
function nextPinnedHop(response, current, pinned) {
  const location = redirectLocationOf(response);
  if (location === null) throw new DownloadError('redirect_unpinned');
  let next = null;
  try {
    next = new URL(location, current);
  } catch {
    throw new DownloadError('redirect_unpinned');
  }
  if (next.protocol !== 'https:') throw new DownloadError('redirect_unpinned');
  if (next.username !== '' || next.password !== '') throw new DownloadError('redirect_unpinned');
  if (next.port !== '') throw new DownloadError('redirect_unpinned');
  if (!pinned.includes(next.hostname.toLowerCase())) throw new DownloadError('redirect_unpinned');
  // A fragment is not part of the object a request reads, and it is not a second destination.
  next.hash = '';
  return next;
}

// One request: the method, the Range the partial needs and the manual redirect policy, and nothing
// else — no credential, cookie, referer or other header is ever added.
function requestOf(start) {
  return {
    method: 'GET',
    headers: start > 0 ? { range: `bytes=${start}-` } : {},
    redirect: 'manual',
  };
}

// The answer this module will read, taking the hops the row pins. Every hop is decided before the
// next request is made: an excess hop, a repeated destination and a destination outside the row's
// exact hostnames all end the download with nothing fetched.
async function acceptedResponse(settings, fetchImpl, start) {
  const pinned = pinnedHostsOf(settings.redirectHosts);
  const visited = new Set([settings.url.href]);
  let current = settings.url;
  let redirects = 0;
  for (;;) {
    let response;
    try {
      response = await fetchImpl(current.href, { ...requestOf(start), signal: settings.signal });
    } catch {
      throw new DownloadError(isAborted(settings.signal) ? 'cancelled' : 'request_failed');
    }
    if (isAborted(settings.signal)) {
      discardBody(response);
      throw new DownloadError('cancelled');
    }
    // A fetch implementation that followed a redirect on its own has already left the pinned path.
    if (response && response.redirected === true) {
      discardBody(response);
      throw new DownloadError('redirect_refused');
    }

    const status = response && Number.isInteger(response.status) ? response.status : 0;
    if (!(status >= 300 && status < 400)) return response;

    // Every refused answer is released; nothing about its destination is kept. A status that is not
    // one of the standardized redirect statuses ends the download here, and so does a row that pins
    // no host at all.
    discardBody(response);
    if (!REDIRECT_STATUSES.has(status) || pinned.length === 0) throw new DownloadError('redirect_refused');
    const next = nextPinnedHop(response, current, pinned);
    if (visited.has(next.href)) throw new DownloadError('redirect_loop');
    if (redirects >= MAX_PINNED_REDIRECTS) throw new DownloadError('redirect_limit');
    visited.add(next.href);
    redirects += 1;
    current = next;
  }
}

// Best effort only: release the connection of an answer this module will not read.
function discardBody(response) {
  try {
    const cancel = response && response.body && response.body.cancel;
    if (typeof cancel !== 'function') return;
    const settled = cancel.call(response.body);
    if (settled && typeof settled.then === 'function') settled.then(() => {}, () => {});
  } catch {
    /* nothing about a refused answer is worth reporting */
  }
}

// The declared length, when the source states a usable one; `null` when it declares none.
function declaredLengthOf(response) {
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

// A chunk as bytes, or null when it is not bytes this writer understands.
function chunkBytes(chunk) {
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf8');
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (chunk && ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return null;
}

// The body as a sequence of `{ done, value }` pulls, whichever protocol it speaks.
function readerOf(body) {
  if (!body || typeof body !== 'object') throw new DownloadError('request_failed');
  if (typeof body.getReader === 'function') {
    let reader;
    try {
      reader = body.getReader();
    } catch {
      throw new DownloadError('request_failed');
    }
    if (!reader || typeof reader.read !== 'function') throw new DownloadError('request_failed');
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
      throw new DownloadError('request_failed');
    }
    if (!iterator || typeof iterator.next !== 'function') throw new DownloadError('request_failed');
    return {
      next: () => iterator.next(),
      cancel: () => (typeof iterator.return === 'function' ? iterator.return() : undefined),
    };
  }
  throw new DownloadError('request_failed');
}

// Cancel without awaiting: a stalled source must never delay the answer, and its own failure is
// swallowed. The promise is given a handler so a late rejection stays quiet.
function cancelReader(reader) {
  try {
    const settled = reader.cancel();
    if (settled && typeof settled.then === 'function') settled.then(() => {}, () => {});
  } catch {
    /* the answer is already decided */
  }
}

// The abort wake-up a pending read races against, with its listener removed afterwards.
const ABORTED = Symbol('aborted');

function abortGate(signal) {
  if (!signal || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function') return null;
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  const onAbort = () => release(ABORTED);
  signal.addEventListener('abort', onAbort, { once: true });
  return {
    promise,
    release: () => {
      try {
        signal.removeEventListener('abort', onAbort);
      } catch {
        /* a hostile signal object is not worth a failure */
      }
    },
  };
}

// One download into one file: resume, bound, refuse and stream. The only failure this module raises
// is a `DownloadError`; the caller decides what a failed download means for an install.
type DownloadSeam = {
  expectedBytes?: any;
  fetchImpl?: (url: any, options?: any) => Promise<any>;
  url?: any;
  expectedHost?: any;
  signal?: any;
  target?: any;
  redirectHosts?: any;
  onProgress?: (progress: any) => void;
};

async function downloadToFile(options: DownloadSeam = {}) {
  const settings: DownloadSeam = options !== null && typeof options === 'object' ? options : {};
  const limit = boundOf(settings.expectedBytes);
  if (limit === null) throw new DownloadError('size_unknown');
  const fetchImpl = typeof settings.fetchImpl === 'function' ? settings.fetchImpl : globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new DownloadError('request_failed');
  const url = checkedSource(settings.url, settings.expectedHost);
  if (isAborted(settings.signal)) throw new DownloadError('cancelled');
  const target = settings.target;
  if (typeof target !== 'string' || target === '') throw new DownloadError('request_failed');

  // What is already on disk is the resume point. The file is only READ here: it is created once the
  // answer has been accepted, so a refused response leaves the directory exactly as it was.
  let start = 0;
  const existing = statsOf(target);
  if (existing !== null) {
    if (!existing.isFile()) throw new DownloadError('request_failed');
    start = existing.size;
  }
  if (start > limit) throw new DownloadError('partial_too_large');

  const response = await acceptedResponse({
    url,
    signal: settings.signal,
    redirectHosts: settings.redirectHosts,
  }, fetchImpl, start);

  const status = response && Number.isInteger(response.status) ? response.status : 0;
  if (status !== 200 && status !== 206) {
    discardBody(response);
    throw new DownloadError('request_failed');
  }
  // A source that answers a Range request with the whole file would have it appended a second time.
  if (status === 200 && start > 0) {
    discardBody(response);
    throw new DownloadError('resume_refused');
  }

  const declared = declaredLengthOf(response);
  const total = declared === null ? undefined : start + declared;
  if (typeof total === 'number' && total > limit) {
    discardBody(response);
    throw new DownloadError('declared_too_large');
  }

  const reader = readerOf(response.body);
  let fd;
  try {
    fd = fs.openSync(target, 'a', 0o600);
  } catch {
    cancelReader(reader);
    throw new DownloadError('request_failed');
  }

  // The bytes actually on disk decide where the append starts, not the number read a moment ago.
  let received = start;
  try {
    received = fs.fstatSync(fd).size;
  } catch {
    closeQuietly(fd);
    cancelReader(reader);
    throw new DownloadError('request_failed');
  }
  if (received > limit) {
    closeQuietly(fd);
    cancelReader(reader);
    throw new DownloadError('partial_too_large');
  }

  const gate = abortGate(settings.signal);
  let finished = false;
  try {
    if (received > 0 || typeof total === 'number') reportProgress(settings.onProgress, received, total);
    for (;;) {
      if (isAborted(settings.signal)) throw new DownloadError('cancelled');
      const pull = Promise.resolve().then(() => reader.next());
      // A read the race walks away from must never become an unhandled rejection.
      pull.catch(() => {});
      let outcome;
      try {
        outcome = gate ? await Promise.race([pull, gate.promise]) : await pull;
      } catch {
        throw new DownloadError(isAborted(settings.signal) ? 'cancelled' : 'request_failed');
      }
      if (outcome === ABORTED) throw new DownloadError('cancelled');
      if (!outcome || outcome.done === true) {
        finished = true;
        break;
      }
      const chunk = chunkBytes(outcome.value);
      if (chunk === null) throw new DownloadError('request_failed');
      // Never write past the cap: the chunk that would cross it is refused as a whole.
      if (received + chunk.length > limit) throw new DownloadError('too_large');
      try {
        fs.writeSync(fd, chunk);
      } catch {
        throw new DownloadError('request_failed');
      }
      received += chunk.length;
      reportProgress(settings.onProgress, received, total);
    }
    if (isAborted(settings.signal)) throw new DownloadError('cancelled');
    if (typeof total === 'number' && received !== total) throw new DownloadError('truncated');
  } finally {
    if (gate) gate.release();
    // A read stopped early (an abort, a refusal) is released without waiting for it.
    if (!finished) cancelReader(reader);
    closeQuietly(fd);
  }

  return { bytes: received };
}

function statsOf(target) {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

function closeQuietly(fd) {
  try {
    fs.closeSync(fd);
  } catch {
    /* a descriptor closed twice is not a failure */
  }
}

function hostOf(entry) {
  if (!entry || typeof entry.source !== 'string') return '';
  try {
    return new URL(entry.source).host;
  } catch {
    return '';
  }
}

// The transport the store runs: its request is the caller's own (`name`, `source`, `target`,
// `signal`, `onProgress`), and everything that bounds it — the host, the size, the digest-pinned hop
// hosts — comes from the catalog row of that name and never from the request.
function createDownloadTransport(options: { fetchImpl?: (url: any, options?: any) => Promise<any>; catalog?: any } = {}) {
  const settings: { fetchImpl?: (url: any, options?: any) => Promise<any>; catalog?: any } = options !== null && typeof options === 'object' ? options : {};
  const fetchImpl = typeof settings.fetchImpl === 'function' ? settings.fetchImpl : globalThis.fetch;
  const catalog = settings.catalog;
  return async function downloadTransport(request) {
    const asked = request !== null && typeof request === 'object' ? request : {};
    const entry = fileEntryOf(asked.name, catalog);
    return downloadToFile({
      url: asked.source,
      expectedHost: hostOf(entry),
      expectedBytes: entry.sizeBytes,
      redirectHosts: entry.redirectHosts,
      target: asked.target,
      signal: asked.signal,
      onProgress: asked.onProgress,
      fetchImpl,
    });
  };
}

module.exports = {
  DownloadError,
  MESSAGES,
  createDownloadTransport,
  downloadToFile,
};
