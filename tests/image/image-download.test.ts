'use strict';
// T18 (S9 — image-generation): the HTTPS download transport the local install path needs.
//
// Contract under test:
// - `lib/image-generation/local/download.ts` owns ONE outbound download. It resumes into the
//   caller's `.partial` target from the bytes already on disk, never writes past the size the
//   catalog states, follows no redirect EXCEPT the one bounded publisher hop a digest-pinned
//   Hugging Face catalog entry needs (at most two, to an exact operator host, never retried),
//   makes ONE attempt, honours an abort signal at every await and removes nothing: a cancelled
//   download leaves the partial intact and resumable.
// - It streams to disk as the chunks arrive (a gigabyte is never held in memory), reports bytes
//   always and a total plus a percentage only when the source declares a length, and returns the
//   final byte count. The digest stays the store's check, never the transport's.
// - Only `https:` sources are fetched, and only when the URL's host is the one the catalog entry
//   names; a response that declares more bytes than the catalog figure is refused before anything
//   is written.
// - `/image-generation` hands this transport to the store, keeps its ONE cancel path, and its progress
//   line stays honest — bytes, not a percentage — when the source declares no total.
//
// Every request goes to an injected HTTP layer and every file lives in a scratch OS temp directory:
// nothing here reaches the network, prompts for anything, or downloads a gigabyte.

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const command = require('../../lib/image-generation/command.ts');
const store = require('../../lib/image-generation/local/store.ts');
const {
  DownloadError,
  MESSAGES,
  createDownloadTransport,
  downloadToFile,
} = require('../../lib/image-generation/local/download.ts');

// Every scratch directory this suite opens lives outside the worktree and is removed here.
const scratch = [];

function scratchDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-image-download-'));
  scratch.push(fs.realpathSync(dir));
  return fs.realpathSync(dir);
}

afterEach(() => {
  while (scratch.length > 0) {
    const dir = scratch.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A directory the OS refuses to remove is the OS's own to clean.
    }
  }
});

// --- the injected HTTP layer -------------------------------------------------------------

function headerBag(headers) {
  const map = new Map();
  for (const [name, value] of Object.entries(headers || {})) map.set(name.toLowerCase(), String(value));
  return {
    get(name) {
      const key = String(name).toLowerCase();
      return map.has(key) ? map.get(key) : null;
    },
  };
}

// A response body that yields the given chunks and then ends; `hangAt` is the index whose read
// never settles, which is how a stalled source is simulated without a timer.
function bodyOf(chunks, hangAt = -1) {
  let index = 0;
  return {
    getReader() {
      return {
        read() {
          if (index === hangAt) return new Promise(() => {});
          if (index >= chunks.length) return Promise.resolve({ done: true, value: undefined });
          const value = chunks[index];
          index += 1;
          return Promise.resolve({ done: false, value });
        },
        cancel() {
          return Promise.resolve();
        },
      };
    },
  };
}

function responseOf(options: any = {}) {
  return {
    status: options.status === undefined ? 200 : options.status,
    redirected: options.redirected === true,
    headers: headerBag(options.headers),
    body: bodyOf(options.chunks || [], options.hangAt === undefined ? -1 : options.hangAt),
  };
}

// The injected HTTP layer: it records every request and answers with the scripted response.
function fakeFetch(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return answer(calls.length - 1, url, init);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

// --- the download ------------------------------------------------------------------------

const SOURCE = 'https://example.test/tiny.gguf';
const HOST = 'example.test';
const WEIGHTS_BYTES = 4096;

function downloadRequest(target, overrides = {}) {
  return {
    url: SOURCE,
    expectedHost: HOST,
    target,
    expectedBytes: WEIGHTS_BYTES,
    ...overrides,
  };
}

function bytesOf(length, fill) {
  return Buffer.alloc(length, fill);
}

// The refusal a call made, asserted as the class with one fixed sentence of its own.
async function refusalOf(pending) {
  try {
    await pending;
  } catch (error) {
    assert.equal(error instanceof DownloadError, true, 'a refusal is a DownloadError');
    assert.equal(error.message, MESSAGES[error.code], 'one fixed sentence per code');
    return error;
  }
  throw new Error('expected the download to be refused');
}

// --- 1. streaming to the caller's .partial target ----------------------------------------

test('1. streams the bytes to disk in the caller\'s .partial target and returns the byte count', async () => {
  const root = scratchDir();
  const target = path.join(root, 'tiny.gguf.partial');
  const chunks = [bytesOf(1024, 1), bytesOf(1024, 2), bytesOf(2048, 3)];
  const fetchImpl = fakeFetch(() => responseOf({ headers: { 'content-length': String(WEIGHTS_BYTES) }, chunks }));
  const progress = [];

  const result = await downloadToFile(downloadRequest(target, {
    fetchImpl,
    onProgress: (event) => progress.push(event),
  }));

  assert.equal(result.bytes, WEIGHTS_BYTES, 'the store is told the final byte count');
  assert.equal(fetchImpl.calls.length, 1, 'one attempt, never a retry');
  assert.equal(fetchImpl.calls[0].url, SOURCE, 'the catalog entry\'s own source is fetched');
  assert.equal(fetchImpl.calls[0].init.redirect, 'manual', 'a redirect is never followed automatically');
  assert.equal(fetchImpl.calls[0].init.headers.range, undefined, 'an empty target asks for no range');
  assert.deepEqual(fs.readFileSync(target), Buffer.concat(chunks), 'the bytes are on disk, in order');
  assert.deepEqual(progress.map((event) => event.receivedBytes), [0, 1024, 2048, 4096],
    'progress counts the bytes actually on disk');
});

test('2. resumes from an existing partial: the Range starts where the file ends', async () => {
  const root = scratchDir();
  const target = path.join(root, 'tiny.gguf.partial');
  const first = bytesOf(1024, 1);
  const rest = [bytesOf(1024, 2), bytesOf(2048, 3)];
  fs.writeFileSync(target, first);
  const fetchImpl = fakeFetch(() => responseOf({
    status: 206,
    headers: { 'content-length': String(WEIGHTS_BYTES - first.length) },
    chunks: rest,
  }));
  const progress = [];

  const result = await downloadToFile(downloadRequest(target, {
    fetchImpl,
    onProgress: (event) => progress.push(event),
  }));

  assert.equal(fetchImpl.calls[0].init.headers.range, 'bytes=1024-', 'the partial is resumed, not restarted');
  assert.equal(result.bytes, WEIGHTS_BYTES);
  assert.deepEqual(fs.readFileSync(target), Buffer.concat([first, ...rest]), 'the partial is completed in place');
  assert.equal(progress[0].receivedBytes, 1024, 'the first report is what was already on disk');
  assert.equal(progress[progress.length - 1].receivedBytes, WEIGHTS_BYTES);
});

test('3. refuses a source that ignores the range instead of appending a second copy', async () => {
  const root = scratchDir();
  const target = path.join(root, 'tiny.gguf.partial');
  const first = bytesOf(1024, 1);
  fs.writeFileSync(target, first);
  const fetchImpl = fakeFetch(() => responseOf({
    status: 200,
    headers: { 'content-length': String(WEIGHTS_BYTES) },
    chunks: [bytesOf(WEIGHTS_BYTES, 2)],
  }));

  const error = await refusalOf(downloadToFile(downloadRequest(target, { fetchImpl })));

  assert.equal(error.code, 'resume_refused');
  assert.equal(fetchImpl.calls.length, 1, 'one attempt');
  assert.deepEqual(fs.readFileSync(target), first, 'the partial is untouched — no second copy was appended');
});

// --- 2. the size bound -------------------------------------------------------------------

test('4. refuses a declared length past the catalog figure before writing anything', async () => {
  const root = scratchDir();
  const target = path.join(root, 'tiny.gguf.partial');
  const fetchImpl = fakeFetch(() => responseOf({
    status: 200,
    headers: { 'content-length': '8192' },
    chunks: [bytesOf(8192, 1)],
  }));
  const progress = [];

  const error = await refusalOf(downloadToFile(downloadRequest(target, {
    fetchImpl,
    onProgress: (event) => progress.push(event),
  })));

  assert.equal(error.code, 'declared_too_large');
  assert.equal(fetchImpl.calls.length, 1, 'one attempt');
  assert.equal(fs.existsSync(target), false, 'no file is even created');
  assert.deepEqual(progress, [], 'nothing is reported as downloaded');
});

test('5. stops a stream that grows past the catalog figure, never writing past the cap', async () => {
  const root = scratchDir();
  const target = path.join(root, 'tiny.gguf.partial');
  const fetchImpl = fakeFetch(() => responseOf({ chunks: [bytesOf(1024, 1), bytesOf(1024, 2), bytesOf(1024, 3), bytesOf(1024, 4), bytesOf(1024, 5)] }));

  const error = await refusalOf(downloadToFile(downloadRequest(target, { fetchImpl })));

  assert.equal(error.code, 'too_large');
  assert.equal(fetchImpl.calls.length, 1, 'one attempt');
  assert.equal(fs.statSync(target).size, WEIGHTS_BYTES, 'the file holds exactly the bytes that fit under the cap');
});

// --- 3. the HTTPS and host boundary ------------------------------------------------------

test('6. refuses a non-HTTPS source and a host the catalog does not name, without a request', async () => {
  const root = scratchDir();
  const fetchImpl = fakeFetch(() => responseOf({ chunks: [bytesOf(WEIGHTS_BYTES, 1)] }));

  const plain = await refusalOf(downloadToFile(downloadRequest(path.join(root, 'a.partial'), {
    url: 'http://example.test/tiny.gguf',
    fetchImpl,
  })));
  assert.equal(plain.code, 'bad_source', 'plain http is refused');

  const file = await refusalOf(downloadToFile(downloadRequest(path.join(root, 'b.partial'), {
    url: 'file:///tmp/tiny.gguf',
    fetchImpl,
  })));
  assert.equal(file.code, 'bad_source', 'a local file is not a download');

  const foreign = await refusalOf(downloadToFile(downloadRequest(path.join(root, 'c.partial'), {
    url: 'https://evil.test/tiny.gguf',
    fetchImpl,
  })));
  assert.equal(foreign.code, 'foreign_host', 'another host is refused');

  const unnamed = await refusalOf(downloadToFile(downloadRequest(path.join(root, 'd.partial'), {
    expectedHost: '',
    fetchImpl,
  })));
  assert.equal(unnamed.code, 'foreign_host', 'a catalog entry that names no host never fetches');

  assert.equal(fetchImpl.calls.length, 0, 'not one refused source reached the HTTP layer');
  assert.deepEqual(fs.readdirSync(root), [], 'and no file was created');
});

test('7. refuses a redirect and never follows it', async () => {
  const root = scratchDir();
  const target = path.join(root, 'tiny.gguf.partial');
  const fetchImpl = fakeFetch((index) => (index === 0
    ? responseOf({ status: 302, headers: { location: 'https://elsewhere.test/tiny.gguf' } })
    : responseOf({ chunks: [bytesOf(WEIGHTS_BYTES, 1)] })));

  const error = await refusalOf(downloadToFile(downloadRequest(target, { fetchImpl })));

  assert.equal(error.code, 'redirect_refused');
  assert.equal(fetchImpl.calls.length, 1, 'the redirect is not followed and not retried');
  assert.equal(fs.existsSync(target), false, 'and nothing is written');
});

// --- 4. cancel keeps the partial ---------------------------------------------------------

test('8. aborts mid-download, leaving the partial intact and resumable', async () => {
  const root = scratchDir();
  const target = path.join(root, 'tiny.gguf.partial');
  const chunks = [bytesOf(1024, 1), bytesOf(1024, 2), bytesOf(2048, 3)];
  const stalled = fakeFetch(() => responseOf({
    headers: { 'content-length': String(WEIGHTS_BYTES) },
    chunks,
    hangAt: 1,
  }));
  const controller = new AbortController();
  let written;
  const firstChunkOnDisk = new Promise((resolve) => {
    written = resolve;
  });

  const pending = downloadToFile(downloadRequest(target, {
    fetchImpl: stalled,
    signal: controller.signal,
    onProgress: (event) => {
      if (event.receivedBytes === 1024) written();
    },
  }));
  await firstChunkOnDisk;
  controller.abort();

  const error = await refusalOf(pending);
  assert.equal(error.code, 'cancelled');
  assert.equal(fs.existsSync(target), true, 'the partial is not removed on cancel');
  assert.deepEqual(fs.readFileSync(target), chunks[0], 'a valid prefix of the model is on disk');
  assert.equal(stalled.calls.length, 1, 'a cancel is never retried');

  // The same partial, resumed: the download finishes where the cancel stopped it.
  const resumed = fakeFetch(() => responseOf({
    status: 206,
    headers: { 'content-length': String(WEIGHTS_BYTES - chunks[0].length) },
    chunks: [chunks[1], chunks[2]],
  }));
  const result = await downloadToFile(downloadRequest(target, { fetchImpl: resumed }));

  assert.equal(resumed.calls[0].init.headers.range, 'bytes=1024-', 'resumed from exactly the bytes left');
  assert.equal(result.bytes, WEIGHTS_BYTES);
  assert.deepEqual(fs.readFileSync(target), Buffer.concat(chunks), 'the resumed download completes the file');
});

// --- 5. progress --------------------------------------------------------------------------

test('9. reports bytes always, and a total and percentage only when the source declares one', async () => {
  const root = scratchDir();
  const declaredProgress = [];
  await downloadToFile(downloadRequest(path.join(root, 'declared.partial'), {
    fetchImpl: fakeFetch(() => responseOf({ headers: { 'content-length': '4096' }, chunks: [bytesOf(4096, 1)] })),
    onProgress: (event) => declaredProgress.push(event),
  }));

  for (const event of declaredProgress) {
    assert.equal(typeof event.receivedBytes, 'number', 'bytes are always reported');
    assert.equal(event.totalBytes, WEIGHTS_BYTES, 'the declared length is the total');
    assert.equal(typeof event.percent, 'number', 'and a percentage can be shown from it');
  }
  assert.deepEqual(declaredProgress.map((event) => event.percent), [0, 100], 'honest percentages, nothing invented');

  const undeclaredProgress = [];
  const result = await downloadToFile(downloadRequest(path.join(root, 'undeclared.partial'), {
    fetchImpl: fakeFetch(() => responseOf({ chunks: [bytesOf(1024, 1), bytesOf(3072, 2)] })),
    onProgress: (event) => undeclaredProgress.push(event),
  }));

  assert.equal(result.bytes, WEIGHTS_BYTES, 'a source that declares no length still completes');
  assert.deepEqual(undeclaredProgress.map((event) => event.receivedBytes), [1024, 4096],
    'a start with nothing received and no total has nothing to report');
  for (const event of undeclaredProgress) {
    assert.equal(event.totalBytes, undefined, 'no total is invented');
    assert.equal(event.percent, undefined, 'and no percentage either');
  }
});

// --- 6. the store's checks stay the store's ----------------------------------------------

const TINY = Object.freeze({
  id: 'tiny',
  label: 'Tiny Model',
  family: 'test',
  focus: 'general',
  license: 'MIT',
  components: Object.freeze([
    Object.freeze({
      role: 'checkpoint',
      file: 'tiny.gguf',
      source: SOURCE,
      downloadBytes: WEIGHTS_BYTES,
    }),
  ]),
  requires: Object.freeze([]),
  minRamBytes: 1000000,
  ramBasis: 'estimate',
  cpuPractical: null,
});

// The same entry with one component field replaced — the only way a test tampers with a source, a
// digest or a name now that a file IS a component.
function tinyWith(component = {}) {
  return Object.freeze({
    ...TINY,
    components: Object.freeze([Object.freeze({ ...TINY.components[0], ...component })]),
  });
}

test('10. a completed download whose bytes are wrong is refused by the store\'s digest check', async () => {
  const root = scratchDir();
  const correct = bytesOf(WEIGHTS_BYTES, 1);
  const wrong = bytesOf(WEIGHTS_BYTES, 9);
  const entry = tinyWith({ sha256: crypto.createHash('sha256').update(correct).digest('hex') });
  const transport = createDownloadTransport({
    catalog: [entry],
    fetchImpl: fakeFetch(() => responseOf({ headers: { 'content-length': String(WEIGHTS_BYTES) }, chunks: [wrong] })),
  });

  await assert.rejects(
    store.installModel({ root, id: 'tiny', catalog: [entry], transport }),
    (error) => error instanceof store.LocalStoreError && error.code === 'hash_mismatch',
    'the transport delivered every byte and the store refused the file',
  );
  assert.deepEqual(store.listInstalled(root, [entry]), [], 'nothing was installed');
  assert.equal(fs.existsSync(path.join(root, 'tiny.gguf')), false, 'the wrong file never took the model name');
  assert.equal(fs.statSync(path.join(root, 'tiny.gguf.partial')).size, WEIGHTS_BYTES, 'the download it refused is still there');

  // The same transport, the same store, the bytes the catalog states: the install completes. A
  // fresh root, because the partial the store refused is that root's own resume state.
  const fresh = scratchDir();
  const good = createDownloadTransport({
    catalog: [entry],
    fetchImpl: fakeFetch(() => responseOf({ headers: { 'content-length': String(WEIGHTS_BYTES) }, chunks: [correct] })),
  });
  const installed = await store.installModel({ root: fresh, id: 'tiny', catalog: [entry], transport: good });
  assert.equal(installed.check, 'hash', 'the digest decided');
  assert.deepEqual(store.listInstalled(fresh, [entry]).map((item) => item.id), ['tiny']);
});

// T29 (S33b): the URL fetched is the CATALOG COMPONENT's own published source, and a caller's source
// is never read — so a tampered request cannot redirect a download anywhere. A file the catalog does
// not state for that entry is refused before any request exists.
test('11. the transport fetches the catalog component\'s source, never a URL the caller supplies', async () => {
  const root = scratchDir();
  const fetchImpl = fakeFetch(() => responseOf({
    headers: { 'content-length': String(WEIGHTS_BYTES) },
    chunks: [bytesOf(WEIGHTS_BYTES, 1)],
  }));
  const transport = createDownloadTransport({ catalog: [TINY], fetchImpl });

  await transport({
    id: 'tiny',
    file: 'tiny.gguf',
    source: 'https://evil.test/tiny.gguf',
    target: path.join(root, 'tiny.gguf.partial'),
    expectedBytes: WEIGHTS_BYTES,
  });

  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, SOURCE, 'the catalog component decides the URL, not the request');

  const unknown = await refusalOf(transport({
    id: 'tiny',
    file: 'not-in-the-catalog.gguf',
    target: path.join(root, 'other.gguf.partial'),
    expectedBytes: WEIGHTS_BYTES,
  }));
  assert.equal(unknown.code, 'unknown_component', 'a file name the catalog does not state is refused');
  assert.equal(fetchImpl.calls.length, 1, 'and nothing else is fetched');
});

// --- 7. the command hands this transport to the store ------------------------------------

function fixture() {
  const root = scratchDir();
  const agent = path.join(root, 'agent');
  const project = path.join(root, 'project');
  fs.mkdirSync(agent, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  return {
    root,
    agent,
    project,
    env: { PI_CODING_AGENT_DIR: agent },
    ctx: { cwd: project, isProjectTrusted: () => false },
    modelsRoot: path.join(agent, 'image-models'),
  };
}

// The host's picker, scripted: one answer per call, in order.
function picker(script: any = {}) {
  const selects = Array.isArray(script.selects) ? [...script.selects] : [];
  const confirms = Array.isArray(script.confirms) ? [...script.confirms] : [];
  const selectCalls = [];
  const notifications = [];
  const statuses = [];
  return {
    selectCalls,
    notifications,
    statuses,
    notify(text, level) {
      notifications.push({ text, level });
    },
    setStatus(key, text) {
      statuses.push({ key, text });
    },
    async select(title, options) {
      selectCalls.push({ title, options: [...options] });
      const next = selects.shift();
      return typeof next === 'function' ? next([...options]) : next;
    },
    async confirm(_title, message) {
      const next = confirms.shift();
      return typeof next === 'function' ? next(message) : next;
    },
    onTerminalInput() {
      return () => {};
    },
  };
}

const TINY_CATALOG = Object.freeze([TINY]);

test('12. /image-generation downloads through this transport, with progress and an install that completes', async () => {
  const f = fixture();
  const ui = picker({
    selects: [
      'Local models',
      (options) => options.find((line) => line.includes('Tiny Model')),
      undefined,
    ],
    confirms: [true],
  });
  const fetchImpl = fakeFetch(() => responseOf({ headers: { 'content-length': String(WEIGHTS_BYTES) }, chunks: [bytesOf(2048, 1), bytesOf(2048, 2)] }));

  await command.runImageModelCommand({
    ctx: f.ctx,
    env: f.env,
    modelsRoot: f.modelsRoot,
    catalog: TINY_CATALOG,
    binding: null,
    // T35: the runtime install is a seam, so this suite never runs npm; the download is what it proves.
    ensureRuntime: async () => ({ ok: true }),
    fetchImpl,
    ui,
  });

  assert.equal(fetchImpl.calls.length, 1, 'the install went through the shipped transport');
  assert.equal(fetchImpl.calls[0].url, SOURCE);
  assert.deepEqual(fs.readFileSync(path.join(f.modelsRoot, 'tiny.gguf')), Buffer.concat([bytesOf(2048, 1), bytesOf(2048, 2)]));
  const progress = ui.statuses.filter((entry) => entry.text !== undefined).map((entry) => entry.text);
  assert.equal(progress[0], 'image-generation: downloading Tiny Model 0%', 'progress starts at zero');
  assert.equal(progress[progress.length - 1], 'image-generation: downloading Tiny Model 100%', 'and ends at the whole file');
  assert.deepEqual(ui.notifications.map((entry) => entry.text), ['Tiny Model is installed.']);
});

test('13. the progress line shows bytes, not a percentage, when the source declares no total', async () => {
  const f = fixture();
  const ui = picker({
    selects: [
      'Local models',
      (options) => options.find((line) => line.includes('Tiny Model')),
      undefined,
    ],
    confirms: [true],
  });
  const fetchImpl = fakeFetch(() => responseOf({ chunks: [bytesOf(1024, 1), bytesOf(3072, 2)] }));

  await command.runImageModelCommand({
    ctx: f.ctx,
    env: f.env,
    modelsRoot: f.modelsRoot,
    catalog: TINY_CATALOG,
    binding: null,
    // T35: the runtime install is a seam, so this suite never runs npm; the download is what it proves.
    ensureRuntime: async () => ({ ok: true }),
    fetchImpl,
    ui,
  });

  const progress = ui.statuses.filter((entry) => entry.text !== undefined).map((entry) => entry.text);
  const afterFirst = progress.slice(1);
  assert.ok(afterFirst.length >= 2, 'progress is still reported while the bytes arrive');
  for (const line of afterFirst) {
    assert.match(line, /^image-generation: downloading Tiny Model 1024 B downloaded$|^image-generation: downloading Tiny Model 4096 B downloaded$/,
      'the line counts bytes and never claims a percentage it cannot know');
  }
  assert.equal(progress.some((line) => /%$/.test(line) && line !== progress[0]), false,
    'no percentage after the catalogue figure stops being a total');
  assert.deepEqual(fs.readdirSync(f.modelsRoot), ['tiny.gguf'], 'the download completed and was installed');
});

// --- 8. the publisher CDN hop ------------------------------------------------------------
//
// Every shipped local model is a Hugging Face LFS/Xet file, and the Hub answers `resolve/` with an
// HTTPS 302 to its operator CDN — measured on this tree's five entries: all five answered 302 to
// `us.aws.cdn.hf.co`, whose own answer was 200/206 and never a second redirect. A download that
// refuses every redirect can therefore never complete a shipped install, and the no-arbitrary-
// redirect policy is kept by narrowing the exception to exactly that: a digest-pinned Hugging Face
// catalog entry, at most two explicit hops, only to an exact host the operator publishes, checked
// before the next request is made.

const HUB_HOST = 'huggingface.co';
const CDN_HOST = 'us.aws.cdn.hf.co';
const PINNED = 'a'.repeat(64);
// The signed destination the operator answers with: its query is a bearer for that one object, so
// nothing here may put it in a message or a diagnostic.
const CDN_SIGNED = `https://${CDN_HOST}/x/tiny.gguf?Policy=eyJhbGciOiJIUzI1NiJ9&Signature=SECRETSIGNATURE&Key-Pair-Id=K2PUB`;

// A catalog entry shaped like a shipped one: the Hub URL the component names, and the digest that
// makes the finished file the store's exact check.
function hubEntry(component = {}) {
  return Object.freeze({
    ...TINY,
    id: 'hub-tiny',
    components: Object.freeze([Object.freeze({
      ...TINY.components[0],
      source: `https://${HUB_HOST}/example/tiny/resolve/main/tiny.gguf`,
      sha256: PINNED,
      ...component,
    })]),
  });
}

function hopRequest(root, entry, overrides = {}) {
  return {
    id: entry.id,
    file: entry.components[0].file,
    target: path.join(root, `${entry.id}.gguf.partial`),
    expectedBytes: WEIGHTS_BYTES,
    ...overrides,
  };
}

test('14. follows ONE publisher CDN hop for a digest-pinned Hugging Face entry, and nothing more', async () => {
  const root = scratchDir();
  const entry = hubEntry();
  const chunks = [bytesOf(2048, 1), bytesOf(2048, 2)];
  const fetchImpl = fakeFetch((index) => (index === 0
    ? responseOf({ status: 302, headers: { location: CDN_SIGNED } })
    : responseOf({ headers: { 'content-length': String(WEIGHTS_BYTES) }, chunks })));
  const transport = createDownloadTransport({ catalog: [entry], fetchImpl });

  const result = await transport(hopRequest(root, entry));

  assert.equal(result.bytes, WEIGHTS_BYTES, 'the download the install needs now completes');
  assert.equal(fetchImpl.calls.length, 2, 'one redirect, and neither request is retried');
  assert.equal(fetchImpl.calls[0].url, entry.components[0].source, 'the catalog component\'s own source is asked first');
  assert.equal(fetchImpl.calls[1].url, CDN_SIGNED, 'the destination is the one the publisher named');
  for (const call of fetchImpl.calls) {
    assert.equal(call.init.method, 'GET');
    assert.equal(call.init.redirect, 'manual', 'the hop is this module\'s, never fetch\'s own');
    assert.deepEqual(Object.keys(call.init.headers), [], 'no credential, cookie, referer or other header is invented');
  }
  assert.deepEqual(fs.readFileSync(path.join(root, `${entry.id}.gguf.partial`)), Buffer.concat(chunks),
    'the bytes land in the caller\'s .partial file');
});

test('15. refuses a publisher hop to any destination the operator does not publish, before the next request', async () => {
  const root = scratchDir();
  const entry = hubEntry();
  const refused = [
    ['https://evil.test/tiny.gguf', 'a host the operator does not publish'],
    ['https://cdn-lfs.hf.co.evil.test/tiny.gguf', 'a host that merely ends in an operator name'],
    ['https://us.aws.cdn.hf.co.evil.test/tiny.gguf', 'a sibling-looking host'],
    ['http://us.aws.cdn.hf.co/tiny.gguf', 'plain http'],
    ['https://user:secret@us.aws.cdn.hf.co/tiny.gguf', 'userinfo'],
    ['https://us.aws.cdn.hf.co:8443/tiny.gguf', 'a nondefault port'],
    ['https://us.aws.cdn.hf.co@evil.test/tiny.gguf', 'a destination hidden behind userinfo'],
    ['', 'an empty Location'],
    ['', 'a missing Location'],
  ];

  for (const [location, reason] of refused) {
    const fetchImpl = fakeFetch(() => responseOf({
      status: 302,
      headers: reason === 'a missing Location' ? {} : { location },
    }));
    const transport = createDownloadTransport({ catalog: [entry], fetchImpl });
    const error = await refusalOf(transport(hopRequest(root, entry)));

    assert.equal(error.code, 'redirect_target_refused', `refused: ${reason}`);
    assert.equal(fetchImpl.calls.length, 1, `nothing is requested for ${reason}`);
    assert.equal(fs.existsSync(path.join(root, `${entry.id}.gguf.partial`)), false, `no file is created for ${reason}`);
    for (const fragment of ['SECRETSIGNATURE', 'Signature', 'Policy', 'cdn.hf.co', 'evil.test', 'secret']) {
      assert.equal(error.message.includes(fragment), false, `the refusal never repeats the destination (${fragment})`);
    }
  }
});

test('16. refuses a redirect loop, and stops at the hop limit before the next request', async () => {
  const root = scratchDir();
  const entry = hubEntry();

  // The destination redirects back to itself.
  const looping = fakeFetch(() => responseOf({ status: 302, headers: { location: CDN_SIGNED } }));
  const loop = await refusalOf(createDownloadTransport({ catalog: [entry], fetchImpl: looping })(
    hopRequest(root, entry)));
  assert.equal(loop.code, 'redirect_loop', 'a destination that names itself is a loop');
  assert.equal(looping.calls.length, 2, 'the loop is detected before the third request');

  // The destination redirects back to the source: the Hub is no hop destination, so it is refused
  // as one rather than followed back to where the request started.
  const back = fakeFetch((index) => responseOf({
    status: 302,
    headers: { location: index === 0 ? CDN_SIGNED : entry.components[0].source },
  }));
  const bounced = await refusalOf(createDownloadTransport({ catalog: [entry], fetchImpl: back })(
    hopRequest(root, entry)));
  assert.equal(bounced.code, 'redirect_target_refused', 'a redirect back to the Hub is a destination it never follows');
  assert.equal(back.calls.length, 2);

  // Two operator hosts pointing at each other, which is a loop between allowed destinations.
  const first = `https://aws.cdn.hf.co/x`;
  const second = `https://us.aws.cdn.hf.co/x`;
  const around = fakeFetch((index) => responseOf({
    status: 302,
    headers: { location: index === 0 ? first : (index === 1 ? second : first) },
  }));
  const circular = await refusalOf(createDownloadTransport({ catalog: [entry], fetchImpl: around })(
    hopRequest(root, entry)));
  assert.equal(circular.code, 'redirect_loop', 'a destination already visited is a loop');
  assert.equal(around.calls.length, 3, 'the loop is detected before the fourth request');

  // A chain of operator hosts longer than the two hops this module follows.
  const chain = [
    'https://aws.cdn.hf.co/a',
    'https://us.aws.cdn.hf.co/b',
    'https://eu-west-3.aws.cdn.hf.co/c',
  ];
  const chained = fakeFetch((index) => (index < chain.length
    ? responseOf({ status: 302, headers: { location: chain[index] } })
    : responseOf({ chunks: [bytesOf(WEIGHTS_BYTES, 1)] })));
  const limit = await refusalOf(createDownloadTransport({ catalog: [entry], fetchImpl: chained })(
    hopRequest(root, entry)));
  assert.equal(limit.code, 'redirect_limit');
  assert.equal(chained.calls.length, 3, 'the source and the two hops, and the third redirect is never requested');
  assert.equal(chained.calls.some((call) => call.url === chain[2]), false, 'the excess hop is never fetched');
  assert.deepEqual(fs.readdirSync(root), [], 'a refused chain leaves no file');
});

test('17. resumes across the hop: the Range survives it and the partial completes', async () => {
  const root = scratchDir();
  const entry = hubEntry();
  const target = path.join(root, `${entry.id}.gguf.partial`);
  const first = bytesOf(1024, 1);
  const rest = bytesOf(WEIGHTS_BYTES - first.length, 2);
  fs.writeFileSync(target, first);
  const fetchImpl = fakeFetch((index) => (index === 0
    ? responseOf({ status: 302, headers: { location: CDN_SIGNED } })
    : responseOf({
      status: 206,
      headers: { 'content-length': String(rest.length) },
      chunks: [rest],
    })));
  const transport = createDownloadTransport({ catalog: [entry], fetchImpl });

  const result = await transport(hopRequest(root, entry));

  assert.equal(fetchImpl.calls[0].init.headers.range, 'bytes=1024-', 'the Hub is asked for the resume point');
  assert.equal(fetchImpl.calls[1].init.headers.range, 'bytes=1024-', 'and the destination is asked for the same one');
  assert.equal(result.bytes, WEIGHTS_BYTES);
  assert.deepEqual(fs.readFileSync(target), Buffer.concat([first, rest]), 'the partial is completed, not restarted');
});

test('18. aborts after the hop, leaving the partial intact and never retried', async () => {
  const root = scratchDir();
  const entry = hubEntry();
  const target = path.join(root, `${entry.id}.gguf.partial`);
  const chunks = [bytesOf(1024, 1), bytesOf(1024, 2), bytesOf(2048, 3)];
  const stalled = fakeFetch((index) => (index === 0
    ? responseOf({ status: 302, headers: { location: CDN_SIGNED } })
    : responseOf({ headers: { 'content-length': String(WEIGHTS_BYTES) }, chunks, hangAt: 1 })));
  const controller = new AbortController();
  let written;
  const firstChunkOnDisk = new Promise((resolve) => {
    written = resolve;
  });

  const pending = createDownloadTransport({ catalog: [entry], fetchImpl: stalled })(hopRequest(root, entry, {
    signal: controller.signal,
    onProgress: (event) => {
      if (event.receivedBytes === 1024) written();
    },
  }));
  await firstChunkOnDisk;
  controller.abort();

  const error = await refusalOf(pending);
  assert.equal(error.code, 'cancelled');
  assert.equal(stalled.calls.length, 2, 'the source and the one hop, and a cancel is never a retry');
  assert.deepEqual(fs.readFileSync(target), chunks[0], 'a valid prefix of the model survives the cancel');

  // The same partial, resumed: the Hop happens again and the download finishes where the cancel left it.
  const resumed = fakeFetch((index) => (index === 0
    ? responseOf({ status: 302, headers: { location: CDN_SIGNED } })
    : responseOf({
      status: 206,
      headers: { 'content-length': String(WEIGHTS_BYTES - chunks[0].length) },
      chunks: [chunks[1], chunks[2]],
    })));
  const result = await createDownloadTransport({ catalog: [entry], fetchImpl: resumed })(hopRequest(root, entry));

  assert.equal(resumed.calls[0].init.headers.range, 'bytes=1024-', 'resumed from exactly the bytes left');
  assert.equal(result.bytes, WEIGHTS_BYTES);
  assert.deepEqual(fs.readFileSync(target), Buffer.concat(chunks));
});

test('19. every other entry keeps the no-redirect policy: no digest, another publisher, or a followed redirect', async () => {
  const root = scratchDir();
  const redirecting = () => fakeFetch(() => responseOf({ status: 302, headers: { location: CDN_SIGNED } }));

  // The catalog's published host, but no pinned digest: the store checks a size window, so a
  // destination is never trusted for it.
  const unpinned = hubEntry({ sha256: undefined });
  const withoutDigest = redirecting();
  const noDigest = await refusalOf(createDownloadTransport({ catalog: [unpinned], fetchImpl: withoutDigest })(
    hopRequest(root, unpinned)));
  assert.equal(noDigest.code, 'redirect_refused');
  assert.equal(withoutDigest.calls.length, 1, 'a component without a digest follows nothing');

  const shortDigest = hubEntry({ id: 'hub-short', sha256: 'abc123' });
  const badDigest = redirecting();
  const notPinned = await refusalOf(createDownloadTransport({ catalog: [shortDigest], fetchImpl: badDigest })(
    hopRequest(root, shortDigest)));
  assert.equal(notPinned.code, 'redirect_refused', 'a digest that is not a pinned SHA-256 is not a pin');

  // A pinned digest, but another publisher's host: only the Hub's own entries get the hop.
  const otherPublisher = tinyWith({ sha256: PINNED });
  const foreignFetch = redirecting();
  const elsewhere = await refusalOf(createDownloadTransport({ catalog: [otherPublisher], fetchImpl: foreignFetch })(
    hopRequest(root, otherPublisher)));
  assert.equal(elsewhere.code, 'redirect_refused');
  assert.equal(foreignFetch.calls.length, 1);

  // A fetch implementation that follows a redirect on its own is refused rather than trusted.
  const followed = fakeFetch(() => responseOf({ chunks: [bytesOf(WEIGHTS_BYTES, 1)], redirected: true }));
  const silently = await refusalOf(createDownloadTransport({ catalog: [hubEntry()], fetchImpl: followed })(
    hopRequest(root, hubEntry())));
  assert.equal(silently.code, 'redirect_refused', 'a redirect that was already followed is refused');
  assert.equal(followed.calls.length, 1);

  assert.deepEqual(fs.readdirSync(root), [], 'not one refused redirect wrote a file');
});

test('20. a 3xx that is not a redirect status is never followed, whatever Location it names', async () => {
  const root = scratchDir();
  const entry = hubEntry();

  // 304 Not Modified, 300 Multiple Choices and 305 Use Proxy are not the standardized redirect
  // statuses a GET follows, so an eligible entry must refuse them exactly like an ineligible one:
  // one request, no file, the body released, and nothing of the destination in the refusal.
  for (const status of [304, 300, 305]) {
    const fetchImpl = fakeFetch((index) => (index === 0
      ? responseOf({ status, headers: { location: CDN_SIGNED } })
      : responseOf({ chunks: [bytesOf(WEIGHTS_BYTES, 1)] })));
    const transport = createDownloadTransport({ catalog: [entry], fetchImpl });
    const progress = [];

    const error = await refusalOf(transport(hopRequest(root, entry, {
      onProgress: (event) => progress.push(event),
    })));

    assert.equal(error.code, 'redirect_refused', `${status} is not a redirect to follow`);
    assert.equal(fetchImpl.calls.length, 1, `${status} dispatches no second request`);
    assert.equal(fs.existsSync(path.join(root, `${entry.id}.gguf.partial`)), false, `${status} writes no file`);
    assert.deepEqual(progress, [], `${status} reports nothing downloaded`);
    for (const fragment of ['SECRETSIGNATURE', 'Signature', 'Policy', 'cdn.hf.co']) {
      assert.equal(error.message.includes(fragment), false, `the ${status} refusal never repeats the destination`);
    }
  }

  // The other side of the same boundary: a status that IS a redirect is still followed.
  const followed = fakeFetch((index) => (index === 0
    ? responseOf({ status: 307, headers: { location: CDN_SIGNED } })
    : responseOf({ headers: { 'content-length': String(WEIGHTS_BYTES) }, chunks: [bytesOf(WEIGHTS_BYTES, 1)] })));
  const result = await createDownloadTransport({ catalog: [entry], fetchImpl: followed })(hopRequest(root, entry));

  assert.equal(result.bytes, WEIGHTS_BYTES, 'a 307 is still the hop the install needs');
  assert.equal(followed.calls.length, 2);
  assert.deepEqual(fs.readdirSync(root), [`${entry.id}.gguf.partial`], 'and only the successful hop wrote a file');
});
