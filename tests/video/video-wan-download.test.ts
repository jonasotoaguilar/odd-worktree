'use strict';
// T5 (S9, S10 — video-providers-local): installing one pool entry.
//
// Contract under test:
// - `lib/video-generation/wan/download.ts` checks the free disk FIRST, before any request, and
//   refuses with one fixed sentence naming the needed and the available amounts in GiB.
// - It downloads only the components that are not already installed, one at a time, through the
//   piper transport (bounded by the row's own size and host), verifies the exact byte count and the
//   sha256, and refuses a file that is not the catalog's with one fixed sentence naming the file.
// - Progress is TOTAL for the entry — `{ phase, component, receivedBytes, totalBytes, percent }`
//   counted across the files of THIS install — so a bar goes 0..100 once.
// - A cancel stops the stream, removes the `.part` file, keeps the components already verified and
//   throws the transport's own cancelled refusal; a second call resumes by skipping what is
//   verified (no byte-range resume).
// - No credential, cookie or auth header is ever sent, and no error ever echoes a URL query string.
//
// Every byte here comes from memory: the HTTP layer is injected, the files are tiny, and no test
// reaches the network. The scratch directories live outside the worktree and are removed here.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { formatGib, requiredFreeBytes } = require('../../lib/video-generation/wan/catalog.ts');
const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const { installEntry } = require('../../lib/video-generation/wan/download.ts');
const { acceptComponent, componentPath, modelsDir, PART_SUFFIX, DIGEST_SUFFIX, status } = require('../../lib/video-generation/wan/store.ts');

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-wan-dl-')));
  scratch.push(dir);
  return dir;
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

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// Three tiny stand-in files with the right digest, in the shape the catalog states. The URLs carry a
// query string on purpose: nothing this module says may ever echo it.
const CONTENT = Object.freeze([
  Buffer.from('fixture wan diffusion model bytes'),
  Buffer.from('fixture wan text encoder bytes'),
  Buffer.from('fixture wan vae bytes'),
]);

function fixtureRow(index, bytes) {
  const id = `fixture-${index}`;
  return {
    id,
    file: `${id}.gguf`,
    repo: 'test/fixture',
    path: `${id}.gguf`,
    url: `https://huggingface.co/test/fixture/resolve/main/${id}.gguf?download=true`,
    bytes: bytes.length,
    sha256: sha256(bytes),
    licence: 'Apache-2.0',
    digestSource: 'published',
    host: 'huggingface.co',
    redirectHosts: [],
  };
}

const ROWS = Object.freeze(CONTENT.map((bytes, index) => fixtureRow(index, bytes)));
const ENTRY = Object.freeze({ id: 'fixture-entry', tasks: Object.freeze(['text']), components: ROWS });
const NEEDED = CONTENT.reduce((sum, bytes) => sum + bytes.length, 0);

function headersOf(contentLength) {
  return {
    get(name) {
      if (String(name).toLowerCase() !== 'content-length') return null;
      return contentLength === null ? null : String(contentLength);
    },
  };
}

function bodyOf(bytes, chunkSize) {
  const chunks = [];
  for (let at = 0; at < bytes.length; at += chunkSize) {
    chunks.push(bytes.subarray(at, Math.min(bytes.length, at + chunkSize)));
  }
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        async next() {
          if (index >= chunks.length) return { done: true, value: undefined };
          const value = chunks[index];
          index += 1;
          return { done: false, value };
        },
        async return() {
          return { done: true, value: undefined };
        },
      };
    },
  };
}

/**
 * The HTTP layer, served from memory. `plan` maps a URL to `{ bytes, contentLength }`, so one test
 * can serve other bytes than the catalog states, or a short answer without a declared length.
 */
function memoryFetch(plan: any = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const asked = plan[url];
    const served = asked === undefined ? { bytes: CONTENT[ROWS.findIndex((row) => row.url === url)] } : asked;
    if (served.failure === true) throw new Error('the fixture source is unreachable');
    const length = served.contentLength === undefined ? served.bytes.length : served.contentLength;
    return {
      status: 200,
      redirected: false,
      headers: headersOf(length),
      body: bodyOf(served.bytes, served.chunkSize === undefined ? 8 : served.chunkSize),
    };
  };
  return { calls, fetchImpl };
}

const planOfAll = (): any => Object.fromEntries(ROWS.map((row, index) => [row.url, { bytes: CONTENT[index] }]));
const freeEnough = () => 10 * 1024 ** 3;

function collected() {
  const events = [];
  return {
    events,
    onProgress: (event) => {
      events.push(event);
    },
  };
}

const installedFiles = (root) => {
  const dir = modelsDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort();
};

describe('the free-disk check', () => {
  test('refuses BEFORE any request when the volume cannot hold the entry (S10)', async () => {
    const root = scratchDir();
    // The figures are tiny on purpose: the sentence is the same one a ten-gigabyte install prints,
    // and its two numbers are the one-decimal GiB of what is needed and what is there.
    const available = 1;
    const { calls, fetchImpl } = memoryFetch(planOfAll());
    let askedFor = null;
    await assert.rejects(
      () => installEntry(ENTRY, {
        root,
        fetchImpl,
        freeBytes: (where) => {
          askedFor = where;
          return available;
        },
      }),
      (error) => {
        assert.ok(error instanceof WorkspaceError);
        assert.equal(error.code, 'disk_short');
        assert.equal(
          error.message,
          `Refused: the Wan models need ${formatGib(requiredFreeBytes(NEEDED))} GiB free and ${formatGib(available)} GiB is available, so nothing was downloaded.`,
        );
        return true;
      },
    );
    assert.equal(calls.length, 0, 'nothing was requested');
    assert.equal(askedFor, path.join(root, 'wan'), 'the volume asked about is the models directory');
    assert.deepEqual(installedFiles(root), [], 'nothing was written');
  });

  test('proceeds when the volume holds the bytes plus five percent', async () => {
    const root = scratchDir();
    const { calls, fetchImpl } = memoryFetch(planOfAll());
    let askedFor = null;
    await installEntry(ENTRY, {
      root,
      fetchImpl,
      freeBytes: (where) => {
        askedFor = where;
        return requiredFreeBytes(NEEDED);
      },
    });
    assert.equal(calls.length, 3);
    assert.equal(askedFor, path.join(root, 'wan'));
    assert.equal(status(ENTRY, root).state, 'installed');
  });
});

describe('installing an entry', () => {
  test('downloads, verifies and records every component of the entry', async () => {
    const root = scratchDir();
    const { calls, fetchImpl } = memoryFetch(planOfAll());
    const result = await installEntry(ENTRY, { root, fetchImpl, freeBytes: freeEnough });
    assert.deepEqual(result.downloaded, ROWS.map((row) => row.file));
    assert.deepEqual(result.skipped, []);
    assert.equal(result.bytes, NEEDED);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls.map((call) => call.url), ROWS.map((row) => row.url));
    for (const [index, row] of ROWS.entries()) {
      const target = componentPath(root, row);
      assert.deepEqual(fs.readFileSync(target), CONTENT[index], 'the verified bytes are on disk');
      assert.equal(fs.readFileSync(`${target}${DIGEST_SUFFIX}`, 'utf8').trim(), row.sha256);
      assert.equal(fs.existsSync(`${target}${PART_SUFFIX}`), false, 'no part file is left behind');
    }
    assert.equal(status(ENTRY, root).state, 'installed');
  });

  test('reports TOTAL progress for the entry, monotonic and ending at 100 (S10)', async () => {
    const root = scratchDir();
    const { fetchImpl } = memoryFetch(planOfAll());
    const { events, onProgress } = collected();
    await installEntry(ENTRY, { root, fetchImpl, freeBytes: freeEnough, onProgress });
    assert.ok(events.length >= ROWS.length);
    for (const event of events) {
      assert.equal(event.phase, 'Downloading');
      assert.ok(ROWS.some((row) => row.file === event.component), 'the event names the file it is on');
      assert.equal(event.totalBytes, NEEDED, 'the total is the whole install, not one file');
      assert.equal(typeof event.receivedBytes, 'number');
      assert.equal(event.percent, Math.min(100, Math.floor((event.receivedBytes * 100) / NEEDED)));
    }
    for (let index = 1; index < events.length; index += 1) {
      assert.ok(events[index].receivedBytes >= events[index - 1].receivedBytes, 'bytes never go backwards');
      assert.ok(events[index].percent >= events[index - 1].percent, 'the percentage never goes backwards');
    }
    const last = events[events.length - 1];
    assert.equal(last.receivedBytes, NEEDED);
    assert.equal(last.percent, 100, 'the bar ends at 100 exactly once per install');
    assert.deepEqual([...new Set(events.map((event) => event.component))], ROWS.map((row) => row.file),
      'the files are downloaded one at a time, in catalog order');
  });

  test('skips the components already on disk and counts only what it downloads', async () => {
    const root = scratchDir();
    const target = componentPath(root, ROWS[0]);
    fs.mkdirSync(modelsDir(root), { recursive: true });
    fs.writeFileSync(`${target}${PART_SUFFIX}`, CONTENT[0]);
    await acceptComponent({ root, component: ROWS[0] });
    const { calls, fetchImpl } = memoryFetch(planOfAll());
    const { events, onProgress } = collected();
    const result = await installEntry(ENTRY, { root, fetchImpl, freeBytes: freeEnough, onProgress });
    assert.deepEqual(result.skipped, [ROWS[0].file]);
    assert.deepEqual(result.downloaded, [ROWS[1].file, ROWS[2].file]);
    assert.equal(result.bytes, CONTENT[1].length + CONTENT[2].length);
    assert.deepEqual(calls.map((call) => call.url), [ROWS[1].url, ROWS[2].url]);
    assert.equal(events[events.length - 1].totalBytes, result.bytes);
    assert.equal(events[events.length - 1].percent, 100);
    assert.equal(status(ENTRY, root).state, 'installed');
  });

  test('answers at once when every component is already installed', async () => {
    const root = scratchDir();
    const { fetchImpl } = memoryFetch(planOfAll());
    await installEntry(ENTRY, { root, fetchImpl, freeBytes: freeEnough });
    const { calls, fetchImpl: second } = memoryFetch(planOfAll());
    const result = await installEntry(ENTRY, { root, fetchImpl: second, freeBytes: freeEnough });
    assert.deepEqual(result.downloaded, []);
    assert.equal(result.bytes, 0);
    assert.equal(calls.length, 0);
  });

  test('sends no credential, cookie or auth header (S10)', async () => {
    const root = scratchDir();
    const { calls, fetchImpl } = memoryFetch(planOfAll());
    await installEntry(ENTRY, { root, fetchImpl, freeBytes: freeEnough });
    assert.equal(calls.length, 3);
    for (const call of calls) {
      assert.deepEqual(call.init.headers, {}, 'a fresh download sends no header at all');
      for (const name of Object.keys(call.init.headers)) {
        assert.ok(!/authorization|cookie|token|key/i.test(name), 'no credential header is ever added');
      }
      assert.equal(call.init.redirect, 'manual', 'the transport follows only the pinned hops');
    }
  });
});

describe('refusing a component that is not the catalog\'s', () => {
  test('removes the part file when the digest does not match (S10)', async () => {
    const root = scratchDir();
    const plan = planOfAll();
    plan[ROWS[1].url] = { bytes: Buffer.from('fixture wan text encoder BYTES') };
    assert.equal(plan[ROWS[1].url].bytes.length, CONTENT[1].length, 'the wrong file has the right size');
    const { calls, fetchImpl } = memoryFetch(plan);
    await assert.rejects(() => installEntry(ENTRY, { root, fetchImpl, freeBytes: freeEnough }), (error) => {
      assert.ok(error instanceof WorkspaceError);
      assert.equal(error.code, 'digest_mismatch');
      assert.ok(error.message.includes(ROWS[1].file), 'the sentence names the file');
      assert.ok(!error.message.includes(ROWS[1].sha256), 'it never prints a digest');
      assert.ok(!error.message.includes('?') && !error.message.includes('download=true'),
        'it never echoes a URL query string');
      return true;
    });
    assert.equal(calls.length, 2, 'the third component was never requested');
    assert.equal(fs.existsSync(componentPath(root, ROWS[0])), true, 'the verified component stays');
    const failed = componentPath(root, ROWS[1]);
    assert.equal(fs.existsSync(failed), false);
    assert.equal(fs.existsSync(`${failed}${PART_SUFFIX}`), false);
    assert.equal(fs.existsSync(`${failed}${DIGEST_SUFFIX}`), false);
  });

  test('removes the part file when the size does not match', async () => {
    const root = scratchDir();
    const plan = planOfAll();
    plan[ROWS[1].url] = { bytes: CONTENT[1].subarray(1), contentLength: null };
    const { fetchImpl } = memoryFetch(plan);
    await assert.rejects(() => installEntry(ENTRY, { root, fetchImpl, freeBytes: freeEnough }), (error) => {
      assert.equal(error.code, 'size_mismatch');
      assert.ok(error.message.includes(ROWS[1].file));
      return true;
    });
    const failed = componentPath(root, ROWS[1]);
    assert.equal(fs.existsSync(failed), false);
    assert.equal(fs.existsSync(`${failed}${PART_SUFFIX}`), false);
  });
});

describe('cancelling an install', () => {
  test('stops the stream, removes the part and keeps the verified components', async () => {
    const root = scratchDir();
    const { calls, fetchImpl } = memoryFetch(planOfAll());
    const controller = new AbortController();
    const { events, onProgress } = collected();
    await assert.rejects(
      () => installEntry(ENTRY, {
        root,
        fetchImpl,
        freeBytes: freeEnough,
        signal: controller.signal,
        onProgress: (event) => {
          onProgress(event);
          if (event.component === ROWS[1].file) controller.abort();
        },
      }),
      (error) => {
        assert.ok(error instanceof WorkspaceError);
        assert.equal(error.code, 'cancelled');
        assert.equal(error.message, 'The download was cancelled.');
        assert.ok(!error.message.includes('?'), 'a refusal never echoes a URL query string');
        return true;
      },
    );
    assert.ok(events.length > 0);
    assert.equal(calls.length, 2, 'the third component was never requested');
    const kept = componentPath(root, ROWS[0]);
    assert.deepEqual(fs.readFileSync(kept), CONTENT[0], 'the component verified before the cancel stays');
    assert.equal(fs.existsSync(`${kept}${DIGEST_SUFFIX}`), true);
    const stopped = componentPath(root, ROWS[1]);
    assert.equal(fs.existsSync(stopped), false);
    assert.equal(fs.existsSync(`${stopped}${PART_SUFFIX}`), false, 'the half file is removed');
    assert.equal(fs.existsSync(componentPath(root, ROWS[2])), false);
    assert.equal(status(ENTRY, root).state, 'not installed');
  });

  test('a second call after a cancel downloads only what is missing', async () => {
    const root = scratchDir();
    const first = memoryFetch(planOfAll());
    const controller = new AbortController();
    await assert.rejects(() => installEntry(ENTRY, {
      root,
      fetchImpl: first.fetchImpl,
      freeBytes: freeEnough,
      signal: controller.signal,
      onProgress: (event) => {
        if (event.component === ROWS[1].file) controller.abort();
      },
    }), (error) => error.code === 'cancelled');
    const second = memoryFetch(planOfAll());
    const { events, onProgress } = collected();
    const result = await installEntry(ENTRY, { root, fetchImpl: second.fetchImpl, freeBytes: freeEnough, onProgress });
    assert.deepEqual(result.downloaded, [ROWS[1].file, ROWS[2].file]);
    assert.deepEqual(result.skipped, [ROWS[0].file]);
    assert.deepEqual(second.calls.map((call) => call.url), [ROWS[1].url, ROWS[2].url],
      'nothing already verified is fetched a second time');
    assert.equal(events[events.length - 1].percent, 100);
    assert.equal(status(ENTRY, root).state, 'installed');
  });

  test('cleans the part file of a previous attempt before downloading again', async () => {
    const root = scratchDir();
    fs.mkdirSync(modelsDir(root), { recursive: true });
    const leftover = `${componentPath(root, ROWS[1])}${PART_SUFFIX}`;
    fs.writeFileSync(leftover, 'half a download from an earlier run');
    const { fetchImpl } = memoryFetch(planOfAll());
    await installEntry(ENTRY, { root, fetchImpl, freeBytes: freeEnough });
    assert.equal(fs.existsSync(leftover), false);
    assert.deepEqual(fs.readFileSync(componentPath(root, ROWS[1])), CONTENT[1]);
  });

  test('refuses at once when the signal is already aborted', async () => {
    const root = scratchDir();
    const { calls, fetchImpl } = memoryFetch(planOfAll());
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () => installEntry(ENTRY, { root, fetchImpl, freeBytes: freeEnough, signal: controller.signal }),
      (error) => error.code === 'cancelled',
    );
    assert.equal(calls.length, 0);
  });
});

// --- T6 (L10): the reused transport's refusals in THIS pool's words -------------------------------

describe('the transport sentences a Wan install prints never say "piper"', () => {
  test('every transport sentence that names the piper slice is restated here', () => {
    const piper = require('../../lib/video-generation/piper/download.ts');
    const { TRANSPORT_SENTENCES } = require('../../lib/video-generation/wan/download.ts');

    for (const [code, sentence] of Object.entries(TRANSPORT_SENTENCES) as [string, string][]) {
      assert.equal(typeof piper.MESSAGES[code], 'string', `${code} is a code the transport really raises`);
      assert.equal(/piper/iu.test(sentence), false, `${code}: ${sentence}`);
      assert.equal(typeof sentence, 'string');
      assert.notEqual(sentence, '', code);
    }
    for (const [code, sentence] of Object.entries(piper.MESSAGES) as [string, string][]) {
      if (!/piper/iu.test(sentence)) continue;
      assert.ok(code in TRANSPORT_SENTENCES, `${code} is stated in the Wan install's own words`);
    }
  });

  test('a redirect the row does not pin reaches the person as a Wan refusal', async () => {
    const root = scratchDir();
    const row = { ...ROWS[0], redirectHosts: ['cdn-lfs.hf.co'] };
    const entry = { id: 'fixture-entry', tasks: ['text'], components: [row] };
    const fetchImpl = async () => ({
      status: 302,
      redirected: false,
      headers: {
        get(name) {
          return String(name).toLowerCase() === 'location' ? 'https://elsewhere.example/object' : null;
        },
      },
      body: { cancel: async () => {} },
    });

    await assert.rejects(() => installEntry(entry, { root, fetchImpl, freeBytes: freeEnough }), (error) => {
      assert.ok(error instanceof WorkspaceError);
      assert.equal(error.code, 'redirect_unpinned');
      assert.equal(error.message, 'The Wan source redirected to a host the catalog does not pin; nothing was downloaded.');
      assert.equal(/piper/iu.test(error.message), false, 'no sentence of a Wan install says piper');
      return true;
    });
    assert.deepEqual(installedFiles(root), [], 'nothing was written');
  });
});
