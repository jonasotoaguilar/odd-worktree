'use strict';
// T18 (S9 — image-generation): the HTTPS download transport the local install path needs.
//
// Contract under test:
// - `lib/image-generation/local/download.js` owns ONE outbound download. It resumes into the
//   caller's `.partial` target from the bytes already on disk, never writes past the size the
//   catalog states, follows no redirect, makes ONE attempt, honours an abort signal at every await
//   and removes nothing: a cancelled download leaves the partial intact and resumable.
// - It streams to disk as the chunks arrive (a gigabyte is never held in memory), reports bytes
//   always and a total plus a percentage only when the source declares a length, and returns the
//   final byte count. The digest stays the store's check, never the transport's.
// - Only `https:` sources are fetched, and only when the URL's host is the one the catalog entry
//   names; a response that declares more bytes than the catalog figure is refused before anything
//   is written.
// - `/image-model` hands this transport to the store, keeps its ONE cancel path, and its progress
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

const command = require('../lib/image-generation/command.js');
const store = require('../lib/image-generation/local/store.js');
const {
  DownloadError,
  MESSAGES,
  createDownloadTransport,
  downloadToFile,
} = require('../lib/image-generation/local/download.js');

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

function responseOf(options = {}) {
  return {
    status: options.status === undefined ? 200 : options.status,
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
  license: 'MIT',
  format: 'gguf',
  downloadBytes: WEIGHTS_BYTES,
  minRamBytes: 1000000,
  ramBasis: 'estimate',
  cpuPractical: null,
  source: SOURCE,
});

test('10. a completed download whose bytes are wrong is refused by the store\'s digest check', async () => {
  const root = scratchDir();
  const correct = bytesOf(WEIGHTS_BYTES, 1);
  const wrong = bytesOf(WEIGHTS_BYTES, 9);
  const entry = Object.freeze({
    ...TINY,
    sha256: crypto.createHash('sha256').update(correct).digest('hex'),
  });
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

test('11. the transport refuses a request whose source is not the catalog entry\'s own host', async () => {
  const root = scratchDir();
  const fetchImpl = fakeFetch(() => responseOf({ chunks: [bytesOf(WEIGHTS_BYTES, 1)] }));
  const transport = createDownloadTransport({ catalog: [TINY], fetchImpl });

  const error = await refusalOf(transport({
    id: 'tiny',
    source: 'https://evil.test/tiny.gguf',
    target: path.join(root, 'tiny.gguf.partial'),
    expectedBytes: WEIGHTS_BYTES,
  }));

  assert.equal(error.code, 'foreign_host', 'the catalog entry names example.test, and nothing else is fetched');
  assert.equal(fetchImpl.calls.length, 0);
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
function picker(script = {}) {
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

test('12. /image-model downloads through this transport, with progress and an install that completes', async () => {
  const f = fixture();
  const ui = picker({
    selects: [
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
    fetchImpl,
    ui,
  });

  assert.equal(fetchImpl.calls.length, 1, 'the install went through the shipped transport');
  assert.equal(fetchImpl.calls[0].url, SOURCE);
  assert.deepEqual(fs.readFileSync(path.join(f.modelsRoot, 'tiny.gguf')), Buffer.concat([bytesOf(2048, 1), bytesOf(2048, 2)]));
  const progress = ui.statuses.filter((entry) => entry.text !== undefined).map((entry) => entry.text);
  assert.equal(progress[0], 'image-model: downloading Tiny Model 0%', 'progress starts at zero');
  assert.equal(progress[progress.length - 1], 'image-model: downloading Tiny Model 100%', 'and ends at the whole file');
  assert.deepEqual(ui.notifications.map((entry) => entry.text), ['Tiny Model is installed.']);
});

test('13. the progress line shows bytes, not a percentage, when the source declares no total', async () => {
  const f = fixture();
  const ui = picker({
    selects: [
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
    fetchImpl,
    ui,
  });

  const progress = ui.statuses.filter((entry) => entry.text !== undefined).map((entry) => entry.text);
  const afterFirst = progress.slice(1);
  assert.ok(afterFirst.length >= 2, 'progress is still reported while the bytes arrive');
  for (const line of afterFirst) {
    assert.match(line, /^image-model: downloading Tiny Model 1024 B downloaded$|^image-model: downloading Tiny Model 4096 B downloaded$/,
      'the line counts bytes and never claims a percentage it cannot know');
  }
  assert.equal(progress.some((line) => /%$/.test(line) && line !== progress[0]), false,
    'no percentage after the catalogue figure stops being a total');
  assert.deepEqual(fs.readdirSync(f.modelsRoot), ['tiny.gguf'], 'the download completed and was installed');
});
