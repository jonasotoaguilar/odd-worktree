'use strict';
// T5 (S9, S10 — video-providers-local): installing one pool entry.
//
// What this module owns: the ORDER of an install, and nothing about the wire. The bytes are moved
// by `piper/download.ts` — the one transport this package already trusts, bounded by the row's own
// size and host, appending to the caller's file, following only the pinned redirect hops and
// honouring the caller's signal — because a second transport would be a second copy of that
// integrity rule. A model file of ten gigabytes is a stream here, never a buffer, and the size cap
// the transport applies is the catalog's own byte count.
//
// The order of an install, and why:
//  1. FREE DISK FIRST. The volume is asked (through `freeBytes`, else `fs.statfsSync`) for what it
//     has, and the install is refused BEFORE any request when it cannot hold the bytes still owed
//     plus five percent. One fixed sentence names the needed and the available amounts in GiB.
//  2. What is already installed is SKIPPED: a component counts as installed only when `./store.ts`
//     finds its exact size and its digest marker, so a second call after a cancel downloads only the
//     bytes that are missing. The leftovers (`.part`) of an earlier attempt are removed first, so
//     nothing verified is appended to bytes nobody checked.
//  3. ONE component at a time, each verified by `./store.ts` against the row's own size and SHA-256
//     before it is renamed into place. A file that is not the catalog's is REFUSED with one fixed
//     sentence that names the file — never a digest value — and its part file is removed.
//  4. Progress is TOTAL for the entry: `{ phase, component, receivedBytes, totalBytes, percent }`
//     counted across the files of THIS install, with what is already on disk excluded from both
//     sides, so the bar a panel draws goes 0..100 once.
//  5. A cancel stops the stream, removes the part file, keeps the components already verified, and
//     rethrows the transport's own cancelled refusal. There is NO byte-range resume in this slice:
//     the cancelled component starts again from zero on the next call, and only verified components
//     are skipped.
//
// Nothing here sends a credential: no header of any kind is added, no URL is logged, and no refusal
// formats a URL — a Hub `Location` carries a signed query that is a bearer for one object.

const fs = require('node:fs');
const path = require('node:path');

const { WorkspaceError } = require('../errors.ts');
const { DownloadError, downloadToFile } = require('../piper/download.ts');
const { formatGib, componentsOf, entryOf, requiredFreeBytes, totalBytesOf } = require('./catalog.ts');
const {
  acceptComponent,
  componentPath,
  discardPartials,
  ensureModelsDir,
  modelsDir,
  partPathOf,
  status,
} = require('./store.ts');

// The one phase this install reports. A phase is a WORD, never a formatted message.
const PHASE_DOWNLOADING = 'Downloading';

// The two sentences this module decides NAME a file and never state a digest value: a person needs to
// know which file is not the catalog's, not what the stranger's bytes hashed to. Every other refusal
// is the transport's or the store's own, and this fallback is only the shape of the refusal class.
const FALLBACK = 'The Wan model could not be installed; nothing was installed.';

function diskShortSentence(needBytes, available) {
  return `Refused: the Wan models need ${formatGib(requiredFreeBytes(needBytes))} GiB free and ${formatGib(available)} GiB is available, so nothing was downloaded.`;
}

function digestMismatchSentence(file) {
  return `Refused: ${file} is not the file the catalog publishes (sha256), so nothing was installed and its part file was removed.`;
}

function sizeMismatchSentence(file) {
  return `Refused: ${file} is not the size the catalog publishes, so nothing was installed and its part file was removed.`;
}

// This module's own name for a refused install, so a caller can tell it from the transport's and the
// store's refusals by `name` while all remain the ONE refusal type of this slice.
class InstallError extends WorkspaceError {
  constructor(code, message) {
    super(code, message ?? FALLBACK);
    this.name = 'InstallError';
  }
}

// T6 (L10): the transport this install reuses states its refusals in the piper slice's own words, and
// a Wan install may never print "piper". Every transport code whose sentence names that slice is
// restated here in this pool's words, under the SAME code, so a caller still branches on the code it
// knew. The transport's sentences that already name nothing of piper (the size, the resume, the
// truncation and the cancel) are kept byte for byte, and the tests that pin them are untouched.
const TRANSPORT_SENTENCES = Object.freeze({
  scheme_refused: 'Refused: that Wan source is not an https URL.',
  host_refused: 'Refused: that Wan source is not the host the catalog names.',
  declared_too_large: 'The Wan source declares more bytes than the catalog states; nothing was downloaded.',
  redirect_refused: 'The Wan source answered with a redirect; nothing was downloaded.',
  redirect_unpinned: 'The Wan source redirected to a host the catalog does not pin; nothing was downloaded.',
  redirect_loop: 'The Wan source redirected in a loop; nothing was downloaded.',
  redirect_limit: 'The Wan source redirected more often than the catalog pins; nothing was downloaded.',
  request_failed: 'The Wan download could not reach its source.',
});

function isAborted(signal) {
  return Boolean(signal) && signal.aborted === true;
}

// The free bytes of the volume `where` lives on. A directory that does not exist yet is asked about
// through its nearest existing ancestor, and an answer the platform cannot give is `null`.
function diskFreeBytes(where) {
  let current = where;
  for (;;) {
    try {
      const stats = fs.statfsSync(current);
      const free = stats.bavail * stats.bsize;
      return Number.isSafeInteger(free) ? free : null;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

// The free bytes the caller injected, else the volume's own figure. An answer that is not a usable
// byte count means the volume could not be measured, and an unmeasurable volume is not a refusal.
function freeBytesOf(settings, where) {
  const asked = typeof settings.freeBytes === 'function' ? settings.freeBytes : diskFreeBytes;
  let answer = null;
  try {
    answer = asked(where);
  } catch {
    return null;
  }
  return typeof answer === 'number' && Number.isFinite(answer) && answer >= 0 ? answer : null;
}

// Nothing of a refused download is kept: a `.part` file is stale the moment its transfer stopped.
function discardPart(target) {
  try {
    fs.unlinkSync(target);
  } catch {
    /* a part the OS already removed is not a failure */
  }
}

// What a person is told about one failed component: the mismatch sentences name the file, a cancel
// keeps the transport's own refusal, a transport code the piper slice words is restated in this
// pool's words, and anything else is the transport's to state.
function refusalOf(error, component) {
  const code = error !== null && typeof error === 'object' ? error.code : undefined;
  if (code === 'cancelled') return error;
  if (code === 'digest_mismatch') return new InstallError('digest_mismatch', digestMismatchSentence(component.file));
  if (code === 'size_mismatch') return new InstallError('size_mismatch', sizeMismatchSentence(component.file));
  if (typeof code === 'string' && Object.hasOwn(TRANSPORT_SENTENCES, code)) {
    return new InstallError(code, TRANSPORT_SENTENCES[code]);
  }
  return error;
}

// One entry onto the disk: refuse on the free space, skip what is verified, download and verify the
// rest one at a time, and report progress across the whole install.
type InstallEntrySeam = { root?: any; signal?: any; onProgress?: (progress: any) => void; fetchImpl?: any };

async function installEntry(value, options: InstallEntrySeam = {}) {
  const settings: InstallEntrySeam = options !== null && typeof options === 'object' ? options : {};
  const entryRow = entryOf(value);
  const components = componentsOf(entryRow);
  const root = settings.root;
  // The root is read ONCE here, before anything else, so a root this store cannot use is refused
  // rather than discovered after a request.
  const where = modelsDir(root);
  const before = status(entryRow, root);
  const pendingIds = new Set(before.components.filter((row) => !row.installed).map((row) => row.id));
  const pending = components.filter((component) => pendingIds.has(component.id));
  const skipped = components.filter((component) => !pendingIds.has(component.id)).map((component) => component.file);
  if (pending.length === 0) return { id: entryRow.id, downloaded: [], skipped, bytes: 0 };

  const needBytes = totalBytesOf(pending);
  const available = freeBytesOf(settings, where);
  if (available !== null && available < requiredFreeBytes(needBytes)) {
    throw new InstallError('disk_short', diskShortSentence(needBytes, available));
  }
  // A signal the caller already aborted is answered here, before a directory or a request exists.
  if (isAborted(settings.signal)) throw new DownloadError('cancelled');

  ensureModelsDir(root);
  discardPartials(entryRow, root);

  const report = (component, receivedBytes) => {
    if (typeof settings.onProgress !== 'function') return;
    const percent = Math.min(100, Math.max(0, Math.floor((receivedBytes * 100) / needBytes)));
    try {
      settings.onProgress({
        phase: PHASE_DOWNLOADING,
        component: component.file,
        receivedBytes,
        totalBytes: needBytes,
        percent,
      });
    } catch {
      // The caller's own renderer never decides the outcome of an install.
    }
  };

  let done = 0;
  const downloaded = [];
  for (const component of pending) {
    const target = componentPath(root, component);
    const part = partPathOf(target);
    try {
      await downloadToFile({
        url: component.url,
        expectedHost: component.host,
        expectedBytes: component.bytes,
        redirectHosts: component.redirectHosts,
        target: part,
        signal: settings.signal,
        fetchImpl: settings.fetchImpl,
        onProgress: (progress) => report(component, done + progress.receivedBytes),
      });
      await acceptComponent({ root, component });
    } catch (error) {
      discardPart(part);
      throw refusalOf(error, component);
    }
    done += component.bytes;
    downloaded.push(component.file);
  }
  return { id: entryRow.id, downloaded, skipped, bytes: done };
}

module.exports = {
  InstallError,
  PHASE_DOWNLOADING,
  TRANSPORT_SENTENCES,
  installEntry,
};
