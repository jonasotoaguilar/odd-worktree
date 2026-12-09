'use strict';
// T14 (S10, S6 — video-generation): the shared, content-addressed asset cache.
//
// Contract under test:
// - WHERE the cache lives is the caller's decision, not this module's. `createCache({root})` takes
//   the ROOT as an injected parameter (the agent directory's `video/cache`), so two caches over two
//   roots hold the same digest under the same relative path and this module decides no location
//   and reads no environment variable.
// - An entry is `<root>/<first two hex>/<sha256>` beside the sidecar `<sha256>.json` that records
//   its digest, size, source and licence. `put` hashes the bytes it stores, lands through a
//   temporary file renamed into place, leaves no temporary file behind, and never replaces an
//   entry: the same bytes answer the same digest and keep the entry and the sidecar already there.
// - `has` and `resolve` answer only after re-verifying the entry's size against the sidecar and its
//   SHA-256 against its own name; a changed file, a changed size, a missing or lying sidecar and a
//   link that leaves the root are refused instead of served.
// - `ensure` answers a verified entry with no fetch, and otherwise fetches ONCE through the
//   injected `fetch(source)`, bounded by the caller's maximum before the first byte and while
//   writing, verified against the requested digest before it is published. Bytes that are not the
//   digest asked for are refused with one fixed sentence and nothing but this call's own temporary
//   file is removed. A missing, altered or unrecorded entry is fetched again and replaced.
// - `materialize` copies a verified entry into a caller-named workspace `assets/` directory as a
//   real file under ONE path segment (T1's rule), never a link.
//
// Every fetch is injected and every directory is a scratch OS temp directory outside the worktree,
// removed here. Nothing here reaches the network.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { MESSAGES, createCache } = require('../../lib/video-generation/cache.ts');
const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const { sha256File } = require('../../lib/video-generation/digest.ts');

// Every scratch directory this suite opens lives outside the worktree and is removed here.
const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-cache-')));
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

// --- fixtures and readers ----------------------------------------------------------------

function sha(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/** A cache root that does not exist yet, beside an `outside/` directory the tests try to reach. */
function cacheFixture() {
  const base = scratchDir();
  const root = path.join(base, 'cache');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(outside);
  return { base, root, outside, cache: createCache({ root }) };
}

function listed(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function tempsIn(dir) {
  return listed(dir).filter((name) => name.endsWith('.tmp'));
}

function shardOf(root, digest) {
  return path.join(root, digest.slice(0, 2));
}

function sidecarOf(root, digest) {
  return path.join(root, digest.slice(0, 2), `${digest}.json`);
}

function readSidecar(root, digest) {
  return JSON.parse(fs.readFileSync(sidecarOf(root, digest), 'utf8'));
}

function assertRefusal(error, code) {
  assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
  assert.equal(error.name, 'WorkspaceError');
  assert.equal(error.code, code);
  assert.equal(error.message, MESSAGES[code]);
}

function throwsRefusal(run, code) {
  let caught = null;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  assert.notEqual(caught, null, `expected ${code}`);
  assertRefusal(caught, code);
}

async function rejectsRefusal(promise, code) {
  await assert.rejects(promise, (error) => {
    assertRefusal(error, code);
    return true;
  });
}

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

// A body that yields the given chunks and then ends.
function bodyOf(chunks) {
  let index = 0;
  return {
    getReader() {
      return {
        read() {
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
  const response: any = {
    status: options.status === undefined ? 200 : options.status,
    headers: headerBag(options.headers),
  };
  if (options.body !== undefined) response.body = options.body;
  else if (options.chunks !== undefined) response.body = bodyOf(options.chunks);
  return response;
}

// The injected fetch: it records every call and answers with the scripted response.
function fakeFetch(answer) {
  const calls = [];
  const fetchImpl = async (source) => {
    calls.push(source);
    return answer(calls.length - 1, source);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const SOURCE = 'https://example.test/clip.mp4';
const BODY = Buffer.from('the bytes of one stock clip\n');

// --- createCache: the injected root -------------------------------------------------------

describe('the cache root is injected', () => {
  test('refuses a root that is not a path to a directory', () => {
    throwsRefusal(() => createCache({}), 'root_invalid');
    throwsRefusal(() => createCache({ root: '' }), 'root_invalid');
    throwsRefusal(() => createCache({ root: '   ' }), 'root_invalid');
    throwsRefusal(() => createCache({ root: 42 }), 'root_invalid');
    const fixture = cacheFixture();
    const file = path.join(fixture.base, 'a-file');
    fs.writeFileSync(file, 'x');
    throwsRefusal(() => createCache({ root: file }), 'root_invalid');
  });

  test('names every entry under the injected root and nowhere else', () => {
    const one = cacheFixture();
    const two = cacheFixture();
    const digest = one.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const other = two.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });

    // Content addressing is root-independent: the same bytes, the same digest and relative path.
    assert.equal(digest, sha(BODY));
    assert.equal(other, digest);
    assert.equal(fs.readFileSync(path.join(one.root, digest.slice(0, 2), digest), 'utf8'), BODY.toString());
    assert.equal(fs.readFileSync(path.join(two.root, digest.slice(0, 2), digest), 'utf8'), BODY.toString());
    // Two separate roots, never one shared location, and no entry in the `outside/` directory.
    assert.notEqual(one.root, two.root);
    assert.deepEqual(listed(one.outside), []);
    assert.deepEqual(listed(two.outside), []);
  });

  test('a missing root is created by the first write and never by a read', () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);

    throwsRefusal(() => fixture.cache.resolve(digest), 'asset_missing');
    assert.equal(fs.existsSync(fixture.root), false);
    assert.equal(fixture.cache.has(digest), false);
    assert.equal(fs.existsSync(fixture.root), false);

    assert.equal(fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' }), digest);
    assert.equal(fixture.cache.resolve(digest), path.join(shardOf(fixture.root, digest), digest));
  });
});

// --- put ----------------------------------------------------------------------------------

describe('put stores the content under its digest', () => {
  test('stores bytes atomically beside a sidecar and returns the digest', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const shard = shardOf(fixture.root, digest);

    assert.equal(digest, sha(BODY));
    assert.equal(path.basename(shard), digest.slice(0, 2));
    assert.equal(fs.readFileSync(path.join(shard, digest), 'utf8'), BODY.toString());
    assert.deepEqual(readSidecar(fixture.root, digest), {
      digest,
      size: BODY.length,
      source: SOURCE,
      licence: 'CC0',
    });
    // Atomicity: the entry and its sidecar are the only two files a put leaves behind.
    assert.deepEqual(listed(shard), [`${digest}.json`, digest].sort());
    assert.deepEqual(tempsIn(shard), []);
    assert.deepEqual(tempsIn(fixture.root), []);
  });

  test('stores the bytes of a file, hashed through digest.ts', () => {
    const fixture = cacheFixture();
    const file = path.join(fixture.base, 'local.mp4');
    fs.writeFileSync(file, BODY);

    const digest = fixture.cache.put({ file, source: SOURCE, licence: 'CC-BY' });

    assert.equal(digest, sha256File(file));
    assert.equal(fixture.cache.resolve(digest), path.join(shardOf(fixture.root, digest), digest));
    assert.equal(readSidecar(fixture.root, digest).licence, 'CC-BY');
  });

  test('two contents are two entries, each in its own shard', () => {
    const fixture = cacheFixture();
    const first = fixture.cache.put({ bytes: Buffer.from('one'), source: SOURCE, licence: 'CC0' });
    const second = fixture.cache.put({ bytes: Buffer.from('two'), source: SOURCE, licence: 'CC0' });

    assert.notEqual(first, second);
    assert.notEqual(shardOf(fixture.root, first), shardOf(fixture.root, second));
    assert.equal(fixture.cache.has(first), true);
    assert.equal(fixture.cache.has(second), true);
  });

  test('never replaces an entry that is already there', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const file = path.join(shardOf(fixture.root, digest), digest);
    const before = fs.statSync(file).ino;

    assert.equal(fixture.cache.put({ bytes: BODY, source: 'https://other.test/x.mp4', licence: 'MIT' }), digest);

    assert.equal(fs.statSync(file).ino, before);
    assert.equal(fs.readFileSync(file, 'utf8'), BODY.toString());
    // The entry already there keeps the provenance it was put with.
    assert.deepEqual(readSidecar(fixture.root, digest), {
      digest,
      size: BODY.length,
      source: SOURCE,
      licence: 'CC0',
    });
    assert.deepEqual(tempsIn(path.dirname(file)), []);
  });

  test('never replaces an entry whose bytes changed', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const file = path.join(shardOf(fixture.root, digest), digest);
    const changed = Buffer.from('the bytes of one stock clap\n');
    assert.equal(changed.length, BODY.length);
    fs.writeFileSync(file, changed);

    throwsRefusal(() => fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' }), 'put_changed');

    assert.equal(fs.readFileSync(file, 'utf8'), changed.toString());
    assert.deepEqual(tempsIn(path.dirname(file)), []);
    assert.deepEqual(tempsIn(fixture.root), []);
  });

  test('refuses a put without a source and a licence, writing nothing', () => {
    const fixture = cacheFixture();

    throwsRefusal(() => fixture.cache.put({ bytes: BODY, licence: 'CC0' }), 'provenance_incomplete');
    throwsRefusal(() => fixture.cache.put({ bytes: BODY, source: SOURCE }), 'provenance_incomplete');
    throwsRefusal(() => fixture.cache.put({ bytes: BODY, source: '', licence: 'CC0' }), 'provenance_incomplete');
    throwsRefusal(() => fixture.cache.put({ bytes: BODY, source: SOURCE, licence: ' ' }), 'provenance_incomplete');
    throwsRefusal(() => fixture.cache.put(), 'provenance_incomplete');

    // Nothing was staged, so nothing of this cache exists at all.
    assert.deepEqual(listed(fixture.root), []);
  });

  test('refuses a put that names no content, or two contents', () => {
    const fixture = cacheFixture();
    const file = path.join(fixture.base, 'local.mp4');
    fs.writeFileSync(file, BODY);

    throwsRefusal(() => fixture.cache.put({ source: SOURCE, licence: 'CC0' }), 'put_input_invalid');
    throwsRefusal(() => fixture.cache.put({ file, bytes: BODY, source: SOURCE, licence: 'CC0' }), 'put_input_invalid');
    throwsRefusal(() => fixture.cache.put({ bytes: 7, source: SOURCE, licence: 'CC0' }), 'put_input_invalid');
    throwsRefusal(() => fixture.cache.put({ file: '', source: SOURCE, licence: 'CC0' }), 'put_input_invalid');

    assert.deepEqual(listed(fixture.root), []);
  });

  test('a partial temporary file from an interrupted write is never served', () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const shard = shardOf(fixture.root, digest);
    fs.mkdirSync(shard, { recursive: true });
    const partial = path.join(shard, `.${digest}.999.deadbeef.tmp`);
    fs.writeFileSync(partial, 'half a clip');

    // Nothing is cached, the put lands beside the file it did not create, and that file stays.
    assert.equal(fixture.cache.has(digest), false);
    throwsRefusal(() => fixture.cache.resolve(digest), 'asset_missing');
    assert.equal(fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' }), digest);
    assert.equal(fs.readFileSync(fixture.cache.resolve(digest), 'utf8'), BODY.toString());
    assert.equal(fs.readFileSync(partial, 'utf8'), 'half a clip');
  });

  test('refuses a file that cannot be read, leaving no entry and no temporary file', () => {
    const fixture = cacheFixture();

    throwsRefusal(
      () => fixture.cache.put({ file: path.join(fixture.base, 'absent.mp4'), source: SOURCE, licence: 'CC0' }),
      'write_failed',
    );

    assert.deepEqual(listed(fixture.root), []);
  });
});

// --- has and resolve ----------------------------------------------------------------------

describe('has and resolve answer only after re-verifying the entry', () => {
  test('reports an absent entry and answers its absolute path once it is there', () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);

    assert.equal(fixture.cache.has(digest), false);
    throwsRefusal(() => fixture.cache.resolve(digest), 'asset_missing');

    fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });

    assert.equal(fixture.cache.has(digest), true);
    const resolved = fixture.cache.resolve(digest);
    assert.equal(path.isAbsolute(resolved), true);
    assert.equal(resolved, path.join(shardOf(fixture.root, digest), digest));
    assert.equal(fs.lstatSync(resolved).isFile(), true);
  });

  test('refuses a digest string that is not one lowercase SHA-256', () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const bad = [
      undefined,
      null,
      42,
      '',
      'abc',
      digest.slice(0, 63),
      `${digest}0`,
      digest.toUpperCase(),
      `../${digest}`,
      `${digest}\n`,
    ];

    for (const value of bad) {
      throwsRefusal(() => fixture.cache.resolve(value), 'digest_invalid');
      throwsRefusal(() => fixture.cache.has(value), 'digest_invalid');
      throwsRefusal(() => fixture.cache.materialize(value, fixture.outside, 'clip.mp4'), 'digest_invalid');
    }
    assert.deepEqual(listed(fixture.outside), []);
  });

  test('refuses an entry whose bytes changed', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const file = path.join(shardOf(fixture.root, digest), digest);
    const changed = Buffer.from('the bytes of one stock clap\n');
    fs.writeFileSync(file, changed);

    throwsRefusal(() => fixture.cache.resolve(digest), 'entry_damaged');
    assert.equal(fixture.cache.has(digest), false);
  });

  test('refuses an entry whose size changed', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const file = path.join(shardOf(fixture.root, digest), digest);
    fs.appendFileSync(file, Buffer.from('!'));

    throwsRefusal(() => fixture.cache.resolve(digest), 'entry_damaged');
    assert.equal(fixture.cache.has(digest), false);
  });

  test('refuses an entry whose sidecar lies about its size, is absent or is not JSON', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const sidecar = sidecarOf(fixture.root, digest);

    const meta = readSidecar(fixture.root, digest);
    fs.writeFileSync(sidecar, JSON.stringify({ ...meta, size: meta.size + 1 }));
    throwsRefusal(() => fixture.cache.resolve(digest), 'entry_damaged');

    fs.writeFileSync(sidecar, JSON.stringify({ ...meta, digest: sha(Buffer.from('other')) }));
    throwsRefusal(() => fixture.cache.resolve(digest), 'entry_incomplete');

    fs.writeFileSync(sidecar, '{not json');
    throwsRefusal(() => fixture.cache.resolve(digest), 'entry_incomplete');

    fs.unlinkSync(sidecar);
    throwsRefusal(() => fixture.cache.resolve(digest), 'entry_incomplete');
    assert.equal(fixture.cache.has(digest), false);
  });

  test('refuses an entry, or a sidecar, that is a link out of the root', () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const shard = shardOf(fixture.root, digest);
    const elsewhere = path.join(fixture.outside, digest);
    fs.writeFileSync(elsewhere, BODY);

    // The entry itself is a link to a file outside the root.
    fs.mkdirSync(fixture.root);
    fs.mkdirSync(shard);
    fs.symlinkSync(elsewhere, path.join(shard, digest));
    throwsRefusal(() => fixture.cache.resolve(digest), 'outside_root');
    assert.equal(fs.readFileSync(elsewhere, 'utf8'), BODY.toString());

    // A real entry whose sidecar is a link to a file outside the root.
    fs.unlinkSync(path.join(shard, digest));
    fs.writeFileSync(path.join(shard, digest), BODY);
    const outsideMeta = path.join(fixture.outside, 'meta.json');
    fs.writeFileSync(outsideMeta, JSON.stringify({ digest, size: BODY.length, source: SOURCE, licence: 'CC0' }));
    fs.symlinkSync(outsideMeta, path.join(shard, `${digest}.json`));
    throwsRefusal(() => fixture.cache.resolve(digest), 'outside_root');

    // The shard directory itself is a link out of the root.
    fs.unlinkSync(path.join(shard, `${digest}.json`));
    const moved = path.join(fixture.base, 'moved');
    fs.mkdirSync(moved);
    fs.renameSync(path.join(shard, digest), path.join(moved, digest));
    fs.writeFileSync(path.join(moved, `${digest}.json`), JSON.stringify({ digest, size: BODY.length, source: SOURCE, licence: 'CC0' }));
    fs.rmdirSync(shard);
    fs.symlinkSync(moved, shard);
    throwsRefusal(() => fixture.cache.resolve(digest), 'outside_root');
  });

  test('refuses a put through a shard directory that leaves the root', () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const shard = shardOf(fixture.root, digest);
    fs.mkdirSync(fixture.root);
    fs.symlinkSync(fixture.outside, shard);

    throwsRefusal(() => fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' }), 'outside_root');

    assert.deepEqual(listed(fixture.outside), []);
    assert.deepEqual(tempsIn(fixture.root), []);
  });
});

// --- ensure -------------------------------------------------------------------------------

describe('ensure answers a cached file or fetches it once', () => {
  test('answers a verified entry without any fetch', async () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const fetchImpl = fakeFetch(() => {
      throw new Error('the cache must not fetch a verified entry');
    });

    const resolved = await fixture.cache.ensure({ digest, source: SOURCE, size: 1024, fetch: fetchImpl });

    assert.equal(resolved, path.join(shardOf(fixture.root, digest), digest));
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('fetches a missing entry once and records where it came from', async () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const fetchImpl = fakeFetch(() => responseOf({ chunks: [BODY.subarray(0, 8), BODY.subarray(8)] }));

    const resolved = await fixture.cache.ensure({ digest, source: SOURCE, size: 4096, fetch: fetchImpl });

    assert.equal(fetchImpl.calls.length, 1);
    assert.deepEqual(fetchImpl.calls, [SOURCE]);
    assert.equal(resolved, path.join(shardOf(fixture.root, digest), digest));
    assert.equal(fs.readFileSync(resolved, 'utf8'), BODY.toString());
    const meta = readSidecar(fixture.root, digest);
    assert.equal(meta.digest, digest);
    assert.equal(meta.size, BODY.length);
    assert.equal(meta.source, SOURCE);
    assert.deepEqual(tempsIn(shardOf(fixture.root, digest)), []);
    assert.deepEqual(tempsIn(fixture.root), []);
  });

  test('fetches a missing entry again when the cached file is altered', async () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const file = path.join(shardOf(fixture.root, digest), digest);
    fs.writeFileSync(file, Buffer.from('the bytes of one stock clap\n'));
    const fetchImpl = fakeFetch(() => responseOf({ chunks: [BODY] }));

    const resolved = await fixture.cache.ensure({ digest, source: SOURCE, size: 4096, fetch: fetchImpl });

    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(resolved, file);
    assert.equal(fs.readFileSync(file, 'utf8'), BODY.toString());
    assert.equal(fixture.cache.has(digest), true);
    assert.deepEqual(tempsIn(path.dirname(file)), []);
  });

  test('fetches a missing entry again when its sidecar is gone', async () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    fs.unlinkSync(sidecarOf(fixture.root, digest));
    const fetchImpl = fakeFetch(() => responseOf({ chunks: [BODY] }));

    const resolved = await fixture.cache.ensure({ digest, source: SOURCE, size: 4096, fetch: fetchImpl });

    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(resolved, path.join(shardOf(fixture.root, digest), digest));
    assert.equal(readSidecar(fixture.root, digest).size, BODY.length);
    assert.deepEqual(tempsIn(path.dirname(resolved)), []);
  });

  test('refuses bytes that are not the digest asked for and keeps nothing it did not create', async () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const kept = fixture.cache.put({ bytes: Buffer.from('another asset'), source: SOURCE, licence: 'CC0' });
    const wrong = Buffer.from('the bytes of one stock clot\n');
    assert.equal(wrong.length, BODY.length);
    const fetchImpl = fakeFetch(() => responseOf({ chunks: [wrong] }));

    await rejectsRefusal(
      fixture.cache.ensure({ digest, source: SOURCE, size: 4096, fetch: fetchImpl }),
      'digest_mismatch',
    );

    // No retry, no entry, no sidecar and no temporary file: only the fetch that was asked for.
    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(fixture.cache.has(digest), false);
    assert.equal(fs.existsSync(path.join(shardOf(fixture.root, digest), digest)), false);
    assert.equal(fs.existsSync(sidecarOf(fixture.root, digest)), false);
    assert.deepEqual(tempsIn(shardOf(fixture.root, digest)), []);
    assert.deepEqual(tempsIn(fixture.root), []);
    // The entry that was already there is untouched.
    assert.equal(fixture.cache.has(kept), true);
    assert.equal(fs.readFileSync(path.join(shardOf(fixture.root, kept), kept), 'utf8'), 'another asset');
  });

  test('refuses a body that declares more bytes than the caller allows, before writing', async () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const fetchImpl = fakeFetch(() =>
      responseOf({ chunks: [BODY], headers: { 'content-length': String(BODY.length) } }),
    );

    await rejectsRefusal(
      fixture.cache.ensure({ digest, source: SOURCE, size: BODY.length - 1, fetch: fetchImpl }),
      'declared_too_large',
    );

    assert.equal(fetchImpl.calls.length, 1);
    assert.deepEqual(listed(fixture.root), []);
    assert.equal(fs.existsSync(shardOf(fixture.root, digest)), false);
  });

  test('stops a body that grows past the caller maximum while writing', async () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const fetchImpl = fakeFetch(() => responseOf({ chunks: [BODY.subarray(0, 4), BODY, BODY] }));

    await rejectsRefusal(
      fixture.cache.ensure({ digest, source: SOURCE, size: BODY.length + 4, fetch: fetchImpl }),
      'too_large',
    );

    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(fs.existsSync(path.join(shardOf(fixture.root, digest), digest)), false);
    assert.equal(fs.existsSync(sidecarOf(fixture.root, digest)), false);
    assert.deepEqual(tempsIn(shardOf(fixture.root, digest)), []);
    assert.deepEqual(tempsIn(fixture.root), []);
  });

  test('refuses a source that is not https, without fetching it', async () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const bad = [
      undefined,
      '',
      'clip.mp4',
      'not a url',
      'http://example.test/clip.mp4',
      'ftp://example.test/clip.mp4',
      'file:///etc/passwd',
      'https://user:secret@example.test/clip.mp4',
    ];

    for (const source of bad) {
      const fetchImpl = fakeFetch(() => responseOf({ chunks: [BODY] }));
      await rejectsRefusal(
        fixture.cache.ensure({ digest, source, size: 4096, fetch: fetchImpl }),
        'source_insecure',
      );
      assert.equal(fetchImpl.calls.length, 0);
    }
    assert.equal(fs.existsSync(fixture.root), false);
  });

  test('refuses a fetch that fails or answers outside 2xx, once', async () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);

    const failing = fakeFetch(() => {
      throw new Error('offline');
    });
    await rejectsRefusal(
      fixture.cache.ensure({ digest, source: SOURCE, size: 4096, fetch: failing }),
      'fetch_failed',
    );
    assert.equal(failing.calls.length, 1);

    const notFound = fakeFetch(() => responseOf({ status: 404, chunks: [Buffer.from('missing')] }));
    await rejectsRefusal(
      fixture.cache.ensure({ digest, source: SOURCE, size: 4096, fetch: notFound }),
      'fetch_failed',
    );
    assert.equal(notFound.calls.length, 1);

    const noBody = fakeFetch(() => responseOf({ status: 200 }));
    await rejectsRefusal(
      fixture.cache.ensure({ digest, source: SOURCE, size: 4096, fetch: noBody }),
      'fetch_failed',
    );
    assert.equal(noBody.calls.length, 1);
    assert.equal(fs.existsSync(shardOf(fixture.root, digest)), false);
  });

  test('refuses a caller maximum that is not a positive whole number of bytes', async () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const fetchImpl = fakeFetch(() => responseOf({ chunks: [BODY] }));

    for (const size of [0, -1, 1.5, '4096', Number.NaN]) {
      await rejectsRefusal(
        fixture.cache.ensure({ digest, source: SOURCE, size, fetch: fetchImpl }),
        'bound_invalid',
      );
    }
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('reports the entry it could not serve when there is no fetch to run', async () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const file = path.join(shardOf(fixture.root, digest), digest);
    fs.writeFileSync(file, Buffer.from('the bytes of one stock clap\n'));

    await rejectsRefusal(fixture.cache.ensure({ digest, source: SOURCE, size: 4096 }), 'entry_damaged');
    await rejectsRefusal(
      fixture.cache.ensure({ digest: sha(Buffer.from('absent')), source: SOURCE, size: 4096 }),
      'asset_missing',
    );
  });

  test('refuses an entry that is a link out of the root instead of fetching over it', async () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const elsewhere = path.join(fixture.outside, digest);
    fs.writeFileSync(elsewhere, BODY);
    fs.mkdirSync(fixture.root);
    fs.mkdirSync(shardOf(fixture.root, digest));
    fs.symlinkSync(elsewhere, path.join(shardOf(fixture.root, digest), digest));
    const fetchImpl = fakeFetch(() => responseOf({ chunks: [BODY] }));

    await rejectsRefusal(
      fixture.cache.ensure({ digest, source: SOURCE, size: 4096, fetch: fetchImpl }),
      'outside_root',
    );

    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(fs.readFileSync(elsewhere, 'utf8'), BODY.toString());
  });

  test('two concurrent ensures of the same digest leave one uncorrupted entry', async () => {
    const fixture = cacheFixture();
    const digest = sha(BODY);
    const first = fakeFetch(() => responseOf({ chunks: [BODY.subarray(0, 10), BODY.subarray(10)] }));
    const second = fakeFetch(() => responseOf({ chunks: [BODY] }));

    const answers = await Promise.all([
      fixture.cache.ensure({ digest, source: SOURCE, size: 4096, fetch: first }),
      fixture.cache.ensure({ digest, source: SOURCE, size: 4096, fetch: second }),
    ]);

    const file = path.join(shardOf(fixture.root, digest), digest);
    assert.deepEqual(answers, [file, file]);
    assert.equal(fs.readFileSync(file, 'utf8'), BODY.toString());
    assert.equal(fixture.cache.has(digest), true);
    assert.deepEqual(listed(path.dirname(file)), [`${digest}.json`, digest].sort());
    assert.deepEqual(tempsIn(path.dirname(file)), []);
    assert.deepEqual(tempsIn(fixture.root), []);
  });
});

// --- materialize --------------------------------------------------------------------------

describe('materialize copies an entry into a workspace assets directory', () => {
  test('copies a real file under one path segment and leaves the entry in place', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const assets = path.join(fixture.outside, 'project', 'video', 'demo', 'assets');

    const copied = fixture.cache.materialize(digest, assets, 'clip.mp4');

    assert.equal(copied, path.join(fs.realpathSync(assets), 'clip.mp4'));
    assert.equal(path.isAbsolute(copied), true);
    assert.equal(fs.lstatSync(copied).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(copied, 'utf8'), BODY.toString());
    assert.equal(fixture.cache.resolve(digest), path.join(shardOf(fixture.root, digest), digest));
    assert.deepEqual(tempsIn(assets), []);
  });

  test('replaces a link at the destination with a real file, never following it', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const assets = path.join(fixture.base, 'assets');
    fs.mkdirSync(assets);
    const reachable = path.join(fixture.outside, 'secret.txt');
    fs.writeFileSync(reachable, 'outside bytes');
    fs.symlinkSync(reachable, path.join(assets, 'clip.mp4'));

    const copied = fixture.cache.materialize(digest, assets, 'clip.mp4');

    assert.equal(copied, path.join(fs.realpathSync(assets), 'clip.mp4'));
    assert.equal(fs.lstatSync(copied).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(copied, 'utf8'), BODY.toString());
    assert.equal(fs.readFileSync(reachable, 'utf8'), 'outside bytes');
  });

  test('refuses an entry it cannot verify, writing nothing into the destination', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const file = path.join(shardOf(fixture.root, digest), digest);
    fs.writeFileSync(file, Buffer.from('the bytes of one stock clap\n'));
    const assets = path.join(fixture.base, 'assets');

    throwsRefusal(() => fixture.cache.materialize(digest, assets, 'clip.mp4'), 'entry_damaged');
    throwsRefusal(() => fixture.cache.materialize(sha(Buffer.from('absent')), assets, 'clip.mp4'), 'asset_missing');

    assert.deepEqual(listed(assets), []);
  });

  test('refuses a file name that is not one path segment', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const assets = path.join(fixture.base, 'assets');
    const bad = ['', ' ', '../clip.mp4', 'a/b.mp4', '..', '.', 'Clip.mp4', ' clip.mp4', 'clip.mp4 '];

    for (const name of bad) {
      throwsRefusal(() => fixture.cache.materialize(digest, assets, name), 'name_invalid');
    }

    assert.deepEqual(listed(assets), []);
    assert.deepEqual(listed(fixture.base).includes('clip.mp4'), false);
  });

  test('accepts the one-segment names T1 accepts', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const assets = path.join(fixture.base, 'assets');

    assert.equal(fixture.cache.materialize(digest, assets, 'clip.mp4'), path.join(fs.realpathSync(assets), 'clip.mp4'));
    assert.equal(
      fixture.cache.materialize(digest, assets, 'my-clip-01.v2.mp4'),
      path.join(fs.realpathSync(assets), 'my-clip-01.v2.mp4'),
    );
  });

  test('refuses a destination that is not a directory path', () => {
    const fixture = cacheFixture();
    const digest = fixture.cache.put({ bytes: BODY, source: SOURCE, licence: 'CC0' });
    const file = path.join(fixture.base, 'a-file');
    fs.writeFileSync(file, 'x');

    throwsRefusal(() => fixture.cache.materialize(digest, '', 'clip.mp4'), 'destination_invalid');
    throwsRefusal(() => fixture.cache.materialize(digest, '  ', 'clip.mp4'), 'destination_invalid');
    throwsRefusal(() => fixture.cache.materialize(digest, 42, 'clip.mp4'), 'destination_invalid');
    throwsRefusal(() => fixture.cache.materialize(digest, file, 'clip.mp4'), 'destination_invalid');
  });
});
