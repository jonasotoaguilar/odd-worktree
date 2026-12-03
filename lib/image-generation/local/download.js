'use strict';
// image-generation T18 (S9): the HTTPS download the install path needs.
//
// What this module owns: ONE outbound download, and nothing else. S9's install is only real when
// the bytes can arrive, so this is the transport the store runs — the store decides what to
// install and verifies it; this module only moves bytes into a file.
//
// How it moves them:
// - The target is the caller's `.partial` file. What is already on disk is the resume point: the
//   request asks for `bytes=<size>-` and the answer is APPENDED as the chunks arrive, so a
//   multi-gigabyte model is never held in memory. Nothing is created before the answer has been
//   checked, so a refused response leaves no file behind.
// - The bound is the size the catalog states. That figure is a PUBLISHED, ROUNDED size, and the
//   store verifies a finished download inside the same small window (`SIZE_TOLERANCE`), so the hard
//   cap here is that same window: this module never writes a byte the store would have to refuse,
//   and never truncates a legitimate file down to a rounded figure. A declared length past the cap
//   is refused before a byte is written; a stream that grows past it is stopped.
// - `https:` only, and only the host the catalog entry names: the URL the store hands over is
//   checked against the host of that entry's own `source`, so a tampered URL is refused rather than
//   fetched. A redirect is refused and never followed, and there is ONE attempt, never a retry.
// - `signal` is honoured at every await: the pending read races the abort, so a stalled source wakes
//   at once. A cancel throws `cancelled` and REMOVES NOTHING — every byte received is a valid
//   prefix, which is what makes the partial resumable.
// - Progress is bytes received, and the total with a percentage ONLY when the source declares a
//   length; nothing here invents a total, so a caller with none shows bytes instead.
// - The return value is the final byte count. The digest is the store's check and not the
//   transport's: a transport that also verified hashes would own a second copy of the catalog's
//   integrity rule.
//
// The HTTP layer is injected (`fetchImpl`), so no suite reaches the network. `catalog` is the entry
// list the host check reads its host from, and defaults to the shipped catalog.

const fs = require('node:fs');

const { LOCAL_MODELS } = require('./catalog.js');
const { SIZE_TOLERANCE } = require('./store.js');

// ONE fixed sentence per failure. Nothing from the URL, the response or the file system is
// formatted in, except the sizes the catalog states, and nothing here reports a raw path.
const MESSAGES = Object.freeze({
  bad_source: 'Refused: that model source is not an https URL.',
  foreign_host: 'Refused: that model source is not the host the catalog names.',
  size_unknown: 'Refused: the catalog states no size for that model, so a download has no bound.',
  declared_too_large: 'The model source declares more bytes than the catalog states; nothing was downloaded.',
  partial_too_large: 'The partial download is already larger than the catalog states; nothing was written.',
  redirect_refused: 'The model source answered with a redirect; nothing was downloaded.',
  request_failed: 'The model download could not reach its source.',
  resume_refused: 'The source did not resume the partial download, so nothing was written.',
  too_large: 'The download grew past the size the catalog states, so it was stopped.',
  truncated: 'The download ended before the size the source declared, so it was stopped.',
  cancelled: 'The download was cancelled.',
});

class DownloadError extends Error {
  constructor(code) {
    super(MESSAGES[code] ?? MESSAGES.request_failed);
    this.name = 'DownloadError';
    this.code = code;
  }
}

function isAborted(signal) {
  return Boolean(signal) && signal.aborted === true;
}

// The hard cap: the catalog's own figure plus the window the store verifies within. A rounded
// published size is not a byte-exact length, so a cap at the figure itself would truncate a real
// model; a cap wider than the store's window would write bytes the store then refuses.
function boundOf(expectedBytes) {
  if (typeof expectedBytes !== 'number' || !Number.isFinite(expectedBytes) || expectedBytes <= 0) return null;
  return Math.floor(expectedBytes * (1 + SIZE_TOLERANCE));
}

// Progress is best effort: a caller's renderer never decides the outcome of a download. The total
// and the percentage exist only when the source declared a length.
function reportProgress(onProgress, receivedBytes, totalBytes) {
  if (typeof onProgress !== 'function') return;
  const progress = { receivedBytes };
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

// The source is checked before anything is fetched: `https:` only, and the host must be the one the
// catalog entry names. An entry that names no readable host matches nothing.
function checkedSource(url, expectedHost) {
  let parsed = null;
  try {
    parsed = new URL(typeof url === 'string' ? url : '');
  } catch {
    throw new DownloadError('bad_source');
  }
  if (parsed.protocol !== 'https:') throw new DownloadError('bad_source');
  const host = typeof expectedHost === 'string' ? expectedHost.trim().toLowerCase() : '';
  if (host === '' || parsed.host.toLowerCase() !== host) throw new DownloadError('foreign_host');
  return parsed;
}

// Best effort only: release the connection of an answer this module will not read.
function discardBody(response) {
  try {
    const cancel = response && response.body && response.body.cancel;
    if (typeof cancel !== 'function') return;
    const settled = cancel.call(response.body);
    // A refused answer's cancellation is never allowed to surface as an unhandled rejection.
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
// is a `DownloadError`; the store decides what a failed download means for an install.
async function downloadToFile(options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const limit = boundOf(settings.expectedBytes);
  if (limit === null) throw new DownloadError('size_unknown');
  const fetchImpl = typeof settings.fetchImpl === 'function' ? settings.fetchImpl : globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new DownloadError('request_failed');
  const url = checkedSource(settings.url, settings.expectedHost);
  if (isAborted(settings.signal)) throw new DownloadError('cancelled');
  const target = settings.target;
  if (typeof target !== 'string' || target === '') throw new DownloadError('request_failed');

  // What is already on disk is the resume point. The file is only read here: it is created once the
  // answer has been accepted, so a refused response leaves the directory exactly as it was.
  let start = 0;
  const existing = statsOf(target);
  if (existing !== null) {
    if (!existing.isFile()) throw new DownloadError('request_failed');
    start = existing.size;
  }
  if (start > limit) throw new DownloadError('partial_too_large');

  let response;
  try {
    response = await fetchImpl(url.href, {
      method: 'GET',
      headers: start > 0 ? { range: `bytes=${start}-` } : {},
      redirect: 'manual',
      signal: settings.signal,
    });
  } catch {
    throw new DownloadError(isAborted(settings.signal) ? 'cancelled' : 'request_failed');
  }
  if (isAborted(settings.signal)) {
    discardBody(response);
    throw new DownloadError('cancelled');
  }

  const status = response && Number.isInteger(response.status) ? response.status : 0;
  if (status >= 300 && status < 400) {
    discardBody(response);
    throw new DownloadError('redirect_refused');
  }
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
    // What was already on disk is reported; a fresh file with no declared total has nothing to say,
    // so no line claims anything about a download that has not started.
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

// The transport the store runs: its request is the store's own (`id`, `source`, `target`,
// `expectedBytes`, `signal`, `onProgress`), and the host it accepts is the one its catalog entry
// names. A request for an id this catalog does not name has no host to match, and is refused.
function entryOf(id, entries) {
  for (const entry of entries) {
    if (entry !== null && typeof entry === 'object' && entry.id === id) return entry;
  }
  return null;
}

function hostOf(entry) {
  if (!entry || typeof entry.source !== 'string') return '';
  try {
    return new URL(entry.source).host;
  } catch {
    return '';
  }
}

function createDownloadTransport(options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const fetchImpl = typeof settings.fetchImpl === 'function' ? settings.fetchImpl : globalThis.fetch;
  const entries = Array.isArray(settings.catalog) ? settings.catalog : LOCAL_MODELS;
  return async function downloadTransport(request) {
    const asked = request !== null && typeof request === 'object' ? request : {};
    return downloadToFile({
      url: asked.source,
      expectedHost: hostOf(entryOf(asked.id, entries)),
      target: asked.target,
      expectedBytes: asked.expectedBytes,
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
