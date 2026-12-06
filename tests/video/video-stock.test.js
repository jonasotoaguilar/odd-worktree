'use strict';
// T2 (S2, S6 — video-generation): stock retrieval from the two providers the video section offers.
//
// Contract under test:
// - `stockSearch({provider, kind, query, orientation?, limit?, getKey, fetch})` reaches EXACTLY the
//   official endpoint of the provider it is given: `api.pexels.com` with the key in the
//   `Authorization` header, and `pixabay.com` with the key in the QUERY. It answers candidates with
//   provider, id, kind, title, page URL, download URL, dimensions, duration, bytes, the provider's
//   own named licence and its URL, and the author, in ONE deterministic order, with the limit
//   bounded to 1..20 and the response body bounded.
// - The provider is never chosen here: it is an argument. A missing key refuses with ONE fixed
//   sentence naming the provider and `/video-generation`, and no key text ever appears in an error,
//   a candidate, an entry, a sidecar or anything serialised.
// - A `401`, a `403`, a `429` and a `5xx` each map to ONE fixed sentence.
// - Media URLs are pinned per provider (`videos.pexels.com`, `images.pexels.com`, `pixabay.com`,
//   `cdn.pixabay.com`): a non-`https` URL and an unpinned host are refused, on the way in (a
//   candidate that could never be downloaded is dropped from the search) and on the way out
//   (`stockFetch` refuses it).
// - `stockFetch({provider, candidate, cache, getKey?, fetch, maxBytes})` downloads ONLY
//   `candidate.downloadUrl`, with no key and no header of its own, through the real cache of T14 and
//   answers the entry `{digest, path, kind, source, licence, licenceUrl, author, width, height,
//   duration?}` whose `source` is the MEDIA URL and never an API URL. A second fetch is served from
//   the cache with no network call, and a damaged entry is downloaded and verified again.
// - A redirect is decided here, never by `fetch`: it is followed only to another pinned host of the
//   provider, never to an unpinned one, never in a loop and never past the hop bound.
//
// Every fetch is injected, the cache is a real `createCache` over a scratch OS temp directory
// outside the worktree, and the suite removes every directory it created. Nothing here reaches the
// network, a real provider or a real credential: the keys are `synthetic-…` markers.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createCache } = require('../../lib/video-generation/cache.ts');
const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const { stockFetch, stockSearch } = require('../../lib/video-generation/stock.ts');

const KEY = 'synthetic-pexels-key-not-a-real-credential';
const PIXABAY_KEY = 'synthetic-pixabay-key-not-a-real-credential';

const PEXELS_LICENCE = 'Pexels License';
const PEXELS_LICENCE_URL = 'https://www.pexels.com/license/';
const PIXABAY_LICENCE = 'Pixabay Content License';
const PIXABAY_LICENCE_URL = 'https://pixabay.com/service/license/';

const CLIP = Buffer.from('synthetic-stock-clip-bytes-0000000001', 'utf8');

// Every scratch directory this suite opens lives outside the worktree and is removed here.
const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-stock-')));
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

/** A cache root inside the scratch directory, beside an `outside/` directory nothing may reach. */
function cacheFixture() {
  const base = scratchDir();
  const root = path.join(base, 'cache');
  fs.mkdirSync(path.join(base, 'outside'), { recursive: true });
  return { base, root, cache: createCache({ root }) };
}

/** The header reader both the cache and this slice read an answer through. */
function headers(map) {
  const normalized = new Map(Object.entries(map).map(([name, value]) => [name.toLowerCase(), String(value)]));
  return {
    get(name) {
      const key = String(name).toLowerCase();
      return normalized.has(key) ? normalized.get(key) : null;
    },
  };
}

function jsonAnswer(payload, status = 200) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  return {
    status,
    headers: headers({ 'content-type': 'application/json', 'content-length': body.length }),
    body,
  };
}

function mediaAnswer(bytes, status = 200) {
  return {
    status,
    headers: headers({ 'content-type': 'video/mp4', 'content-length': bytes.length }),
    body: bytes,
  };
}

function redirectAnswer(location, status = 302) {
  return { status, headers: headers({ location }), body: Buffer.alloc(0) };
}

/** A fetch that answers the scripted answers in order and records every call it was given. */
function scriptedFetch(...answers) {
  const calls = [];
  const queued = answers.slice();
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (queued.length === 0) throw new Error('the test fetch has no answer left');
    const next = queued.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, fetch };
}

/** A fetch this suite fails on purpose: it is only reached when a call should have been cached. */
function forbiddenFetch() {
  const calls = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      throw new Error('this suite must not reach the network here');
    },
  };
}

async function rejectsWith(action, code) {
  let thrown;
  try {
    await action();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown !== undefined, `the call should have been refused with ${code}`);
  assert.ok(thrown instanceof WorkspaceError, `expected a WorkspaceError, got ${thrown.name}: ${thrown.message}`);
  assert.equal(thrown.code, code);
  return thrown;
}

// --- canned provider answers ---------------------------------------------------------------

const PEXELS_VIDEO_PAYLOAD = Object.freeze({
  page: 1,
  per_page: 2,
  videos: [
    {
      id: 2499611,
      width: 1920,
      height: 1080,
      duration: 14,
      url: 'https://www.pexels.com/video/a-train-2499611/',
      user: { id: 11, name: 'Ada Lovelace', url: 'https://www.pexels.com/@ada' },
      video_files: [
        {
          id: 1,
          quality: 'hd',
          file_type: 'video/mp4',
          width: 1280,
          height: 720,
          link: 'https://videos.pexels.com/video-files/2499611/2499611-hd_1280_720_25fps.mp4',
        },
        {
          id: 2,
          quality: 'uhd',
          file_type: 'video/mp4',
          width: 1920,
          height: 1080,
          link: 'https://videos.pexels.com/video-files/2499611/2499611-uhd_1920_1080_25fps.mp4',
        },
      ],
    },
  ],
});

const PEXELS_VIDEO_CANDIDATE = Object.freeze({
  provider: 'pexels',
  id: '2499611',
  kind: 'video',
  pageUrl: 'https://www.pexels.com/video/a-train-2499611/',
  downloadUrl: 'https://videos.pexels.com/video-files/2499611/2499611-uhd_1920_1080_25fps.mp4',
  width: 1920,
  height: 1080,
  duration: 14,
  licence: PEXELS_LICENCE,
  licenceUrl: PEXELS_LICENCE_URL,
  author: 'Ada Lovelace',
});

const PEXELS_IMAGE_PAYLOAD = Object.freeze({
  page: 1,
  per_page: 1,
  photos: [
    {
      id: 3573351,
      width: 4000,
      height: 6000,
      url: 'https://www.pexels.com/photo/a-lighthouse-at-dusk-3573351/',
      photographer: 'Grace Hopper',
      alt: 'a lighthouse at dusk',
      src: {
        original: 'https://images.pexels.com/photos/3573351/pexels-photo-3573351.jpeg',
        large2x: 'https://images.pexels.com/photos/3573351/pexels-photo-3573351.jpeg?auto=compress&dpr=2',
        large: 'https://images.pexels.com/photos/3573351/pexels-photo-3573351.jpeg?auto=compress',
      },
    },
  ],
});

const PEXELS_IMAGE_CANDIDATE = Object.freeze({
  provider: 'pexels',
  id: '3573351',
  kind: 'image',
  title: 'a lighthouse at dusk',
  pageUrl: 'https://www.pexels.com/photo/a-lighthouse-at-dusk-3573351/',
  downloadUrl: 'https://images.pexels.com/photos/3573351/pexels-photo-3573351.jpeg',
  width: 4000,
  height: 6000,
  licence: PEXELS_LICENCE,
  licenceUrl: PEXELS_LICENCE_URL,
  author: 'Grace Hopper',
});

const PIXABAY_VIDEO_PAYLOAD = Object.freeze({
  total: 1,
  totalHits: 1,
  hits: [
    {
      id: 12345,
      pageURL: 'https://pixabay.com/videos/id-12345/',
      duration: 21,
      user: 'Kurt Godel',
      videos: {
        large: { url: 'https://cdn.pixabay.com/video/2020/01/01/12345_large.mp4', width: 1920, height: 1080, size: 1234567 },
        medium: { url: 'https://cdn.pixabay.com/video/2020/01/01/12345_medium.mp4', width: 1280, height: 720, size: 456789 },
        small: { url: 'https://cdn.pixabay.com/video/2020/01/01/12345_small.mp4', width: 640, height: 360, size: 12345 },
        tiny: { url: 'https://cdn.pixabay.com/video/2020/01/01/12345_tiny.mp4', width: 320, height: 180, size: 4321 },
      },
    },
  ],
});

const PIXABAY_VIDEO_CANDIDATE = Object.freeze({
  provider: 'pixabay',
  id: '12345',
  kind: 'video',
  pageUrl: 'https://pixabay.com/videos/id-12345/',
  downloadUrl: 'https://cdn.pixabay.com/video/2020/01/01/12345_large.mp4',
  width: 1920,
  height: 1080,
  duration: 21,
  bytes: 1234567,
  licence: PIXABAY_LICENCE,
  licenceUrl: PIXABAY_LICENCE_URL,
  author: 'Kurt Godel',
});

const PIXABAY_IMAGE_PAYLOAD = Object.freeze({
  total: 1,
  totalHits: 1,
  hits: [
    {
      id: 98765,
      pageURL: 'https://pixabay.com/photos/id-98765/',
      user: 'Alan Turing',
      imageWidth: 4000,
      imageHeight: 3000,
      largeImageURL: 'https://pixabay.com/get/gabc/lighthouse.jpg',
      webformatURL: 'https://pixabay.com/get/gdef/lighthouse_640.jpg',
    },
  ],
});

const PIXABAY_IMAGE_CANDIDATE = Object.freeze({
  provider: 'pixabay',
  id: '98765',
  kind: 'image',
  pageUrl: 'https://pixabay.com/photos/id-98765/',
  downloadUrl: 'https://pixabay.com/get/gabc/lighthouse.jpg',
  width: 4000,
  height: 3000,
  licence: PIXABAY_LICENCE,
  licenceUrl: PIXABAY_LICENCE_URL,
  author: 'Alan Turing',
});

/** A key resolver that answers the same key for both providers and records what it was asked. */
function keyFor(value) {
  const asked = [];
  return {
    asked,
    getKey: async (service) => {
      asked.push(service);
      return value;
    },
  };
}

function listedShards(root) {
  try {
    return fs.readdirSync(root).sort();
  } catch {
    return [];
  }
}

// --- search ---------------------------------------------------------------------------------

describe('stock search', () => {
  test('redacts the key from a candidate a provider echoed it into, and drops a keyed media URL', async () => {
    // A hostile or careless provider, in its OWN shape: the key appears in the uploader's name and in
    // the link of the file. Both are the cases this boundary exists for, so both are exercised here.
    const hostile = {
      page: 1,
      per_page: 2,
      videos: [
        {
          id: 900001,
          width: 1920,
          height: 1080,
          duration: 12,
          url: 'https://www.pexels.com/video/echoed-900001/',
          user: { id: 11, name: `Echo ${KEY}`, url: 'https://www.pexels.com/@echo' },
          video_files: [{ id: 1, quality: 'hd', file_type: 'video/mp4', width: 1280, height: 720, link: 'https://videos.pexels.com/video-files/900001/900001-hd.mp4' }],
        },
        {
          id: 900002,
          width: 1920,
          height: 1080,
          duration: 12,
          url: 'https://www.pexels.com/video/keyed-900002/',
          user: { id: 12, name: 'Keyed', url: 'https://www.pexels.com/@keyed' },
          video_files: [{
            id: 2,
            quality: 'hd',
            file_type: 'video/mp4',
            width: 1280,
            height: 720,
            link: `https://videos.pexels.com/video-files/900002/900002-hd.mp4?key=${encodeURIComponent(KEY)}`,
          }],
        },
      ],
    };
    const transport = scriptedFetch(jsonAnswer(hostile));
    const candidates = await stockSearch({
      provider: 'pexels',
      kind: 'video',
      query: 'city',
      getKey: keyFor(KEY).getKey,
      fetch: transport.fetch,
    });

    const text = JSON.stringify(candidates);
    assert.equal(text.includes(KEY), false, 'the key never reaches a candidate');
    assert.equal(text.includes(encodeURIComponent(KEY)), false, 'nor its percent-encoded form');
    assert.ok(candidates.some((candidate) => JSON.stringify(candidate).includes('[redacted]')),
      'the field the provider echoed it into is marked, so this test cannot pass by finding nothing');
    assert.equal(candidates.some((candidate) => candidate.downloadUrl.includes('?key=')), false,
      'a media URL that carried the key is dropped, because it can no longer be fetched');
  });

  test('reads Pexels video search through its official API with the key in the header', async () => {
    const keys = keyFor(KEY);
    const transport = scriptedFetch(jsonAnswer(PEXELS_VIDEO_PAYLOAD));

    const candidates = await stockSearch({
      provider: 'pexels',
      kind: 'video',
      query: 'city night',
      orientation: 'landscape',
      limit: 2,
      getKey: keys.getKey,
      fetch: transport.fetch,
    });

    assert.deepEqual(keys.asked, ['pexels']);
    assert.equal(transport.calls.length, 1);
    const sent = new URL(transport.calls[0].url);
    assert.equal(`${sent.origin}${sent.pathname}`, 'https://api.pexels.com/videos/search');
    assert.equal(sent.searchParams.get('query'), 'city night');
    assert.equal(sent.searchParams.get('per_page'), '2');
    assert.equal(sent.searchParams.get('orientation'), 'landscape');
    assert.deepEqual(transport.calls[0].init.headers, { authorization: KEY });
    assert.equal(transport.calls[0].init.method, 'GET');
    assert.equal(transport.calls[0].init.redirect, 'manual');
    assert.deepEqual(candidates, [PEXELS_VIDEO_CANDIDATE]);
  });

  test('reads Pexels image search, keeping the alt text, the photographer and the original file', async () => {
    const transport = scriptedFetch(jsonAnswer(PEXELS_IMAGE_PAYLOAD));

    const candidates = await stockSearch({
      provider: 'pexels',
      kind: 'image',
      query: 'lighthouse',
      limit: 1,
      getKey: keyFor(KEY).getKey,
      fetch: transport.fetch,
    });

    const sent = new URL(transport.calls[0].url);
    assert.equal(`${sent.origin}${sent.pathname}`, 'https://api.pexels.com/v1/search');
    assert.equal(sent.searchParams.get('query'), 'lighthouse');
    assert.equal(sent.searchParams.get('per_page'), '1');
    assert.equal(sent.searchParams.get('orientation'), null);
    assert.deepEqual(candidates, [PEXELS_IMAGE_CANDIDATE]);
  });

  test('reads Pixabay video search through its official API with the key in the query', async () => {
    const transport = scriptedFetch(jsonAnswer(PIXABAY_VIDEO_PAYLOAD));

    const candidates = await stockSearch({
      provider: 'pixabay',
      kind: 'video',
      query: 'sea',
      orientation: 'portrait',
      limit: 2,
      getKey: keyFor(PIXABAY_KEY).getKey,
      fetch: transport.fetch,
    });

    const sent = new URL(transport.calls[0].url);
    assert.equal(`${sent.origin}${sent.pathname}`, 'https://pixabay.com/api/videos/');
    assert.equal(sent.searchParams.get('key'), PIXABAY_KEY);
    assert.equal(sent.searchParams.get('q'), 'sea');
    // Pixabay's own minimum page size is three, which this slice trims back to the limit.
    assert.equal(sent.searchParams.get('per_page'), '3');
    assert.equal(sent.searchParams.get('orientation'), null);
    assert.deepEqual(transport.calls[0].init.headers, {});
    assert.deepEqual(candidates, [PIXABAY_VIDEO_CANDIDATE]);
  });

  test('reads Pixabay image search with image_type=photo and the largest file', async () => {
    const transport = scriptedFetch(jsonAnswer(PIXABAY_IMAGE_PAYLOAD));

    const candidates = await stockSearch({
      provider: 'pixabay',
      kind: 'image',
      query: 'lighthouse',
      orientation: 'landscape',
      limit: 1,
      getKey: keyFor(PIXABAY_KEY).getKey,
      fetch: transport.fetch,
    });

    const sent = new URL(transport.calls[0].url);
    assert.equal(`${sent.origin}${sent.pathname}`, 'https://pixabay.com/api/');
    assert.equal(sent.searchParams.get('image_type'), 'photo');
    assert.equal(sent.searchParams.get('q'), 'lighthouse');
    assert.equal(sent.searchParams.get('orientation'), 'horizontal');
    assert.deepEqual(candidates, [PIXABAY_IMAGE_CANDIDATE]);
  });

  test('sorts candidates deterministically and trims them to the limit', async () => {
    const payload = {
      videos: [
        { ...PEXELS_VIDEO_PAYLOAD.videos[0], id: 30 },
        { ...PEXELS_VIDEO_PAYLOAD.videos[0], id: 4 },
        { ...PEXELS_VIDEO_PAYLOAD.videos[0], id: 100 },
      ],
    };

    const first = await stockSearch({
      provider: 'pexels',
      kind: 'video',
      query: 'city',
      limit: 20,
      getKey: keyFor(KEY).getKey,
      fetch: scriptedFetch(jsonAnswer(payload)).fetch,
    });
    const second = await stockSearch({
      provider: 'pexels',
      kind: 'video',
      query: 'city',
      limit: 20,
      getKey: keyFor(KEY).getKey,
      fetch: scriptedFetch(jsonAnswer(payload)).fetch,
    });

    assert.deepEqual(first.map((candidate) => candidate.id), ['4', '30', '100']);
    assert.deepEqual(second, first);

    const trimmed = await stockSearch({
      provider: 'pexels',
      kind: 'video',
      query: 'city',
      limit: 2,
      getKey: keyFor(KEY).getKey,
      fetch: scriptedFetch(jsonAnswer(payload)).fetch,
    });
    assert.deepEqual(trimmed.map((candidate) => candidate.id), ['4', '30']);
  });

  test('bounds the limit to 1..20 and refuses one that is not a whole number', async () => {
    const low = scriptedFetch(jsonAnswer({ videos: [] }));
    await stockSearch({
      provider: 'pexels',
      kind: 'video',
      query: 'city',
      limit: 0,
      getKey: keyFor(KEY).getKey,
      fetch: low.fetch,
    });
    assert.equal(new URL(low.calls[0].url).searchParams.get('per_page'), '1');

    const high = scriptedFetch(jsonAnswer({ videos: [] }));
    await stockSearch({
      provider: 'pexels',
      kind: 'video',
      query: 'city',
      limit: 500,
      getKey: keyFor(KEY).getKey,
      fetch: high.fetch,
    });
    assert.equal(new URL(high.calls[0].url).searchParams.get('per_page'), '20');

    const transport = scriptedFetch(jsonAnswer({ videos: [] }));
    await rejectsWith(
      () =>
        stockSearch({
          provider: 'pexels',
          kind: 'video',
          query: 'city',
          limit: 2.5,
          getKey: keyFor(KEY).getKey,
          fetch: transport.fetch,
        }),
      'limit_invalid',
    );
    assert.deepEqual(transport.calls, []);
  });

  test('refuses an unknown provider, an unknown kind, a missing query and an unknown orientation', async () => {
    const transport = scriptedFetch(jsonAnswer({ videos: [] }));
    const getKey = keyFor(KEY).getKey;

    await rejectsWith(() => stockSearch({ kind: 'video', query: 'x', getKey, fetch: transport.fetch }), 'provider_invalid');
    await rejectsWith(
      () => stockSearch({ provider: 'freesound', kind: 'video', query: 'x', getKey, fetch: transport.fetch }),
      'provider_invalid',
    );
    await rejectsWith(
      () => stockSearch({ provider: 'pexels', kind: 'audio', query: 'x', getKey, fetch: transport.fetch }),
      'kind_invalid',
    );
    await rejectsWith(
      () => stockSearch({ provider: 'pexels', kind: 'video', query: '  ', getKey, fetch: transport.fetch }),
      'query_invalid',
    );
    await rejectsWith(
      () =>
        stockSearch({
          provider: 'pexels',
          kind: 'video',
          query: 'x',
          orientation: 'diagonal',
          getKey,
          fetch: transport.fetch,
        }),
      'orientation_invalid',
    );
    await rejectsWith(
      () => stockSearch({ provider: 'pexels', kind: 'video', query: 'x', fetch: transport.fetch }),
      'key_resolver_invalid',
    );
    await rejectsWith(() => stockSearch({ provider: 'pexels', kind: 'video', query: 'x', getKey }), 'fetch_invalid');

    assert.deepEqual(transport.calls, []);
  });

  test('refuses with one sentence naming the provider and /video-generation when no key is configured', async () => {
    for (const provider of ['pexels', 'pixabay']) {
      const transport = scriptedFetch(jsonAnswer({ videos: [] }));
      const error = await rejectsWith(
        () =>
          stockSearch({
            provider,
            kind: 'video',
            query: 'city',
            getKey: async () => null,
            fetch: transport.fetch,
          }),
        'key_missing',
      );
      const label = provider === 'pexels' ? 'Pexels' : 'Pixabay';
      assert.equal(
        error.message,
        `The ${label} API key is not configured; configure it in /login and choose the option with /video-generation.`,
      );
      assert.deepEqual(transport.calls, []);
    }

    const failed = await rejectsWith(
      () =>
        stockSearch({
          provider: 'pexels',
          kind: 'video',
          query: 'city',
          getKey: async () => {
            throw new Error(`the host answered ${KEY}`);
          },
          fetch: scriptedFetch(jsonAnswer({ videos: [] })).fetch,
        }),
      'key_missing',
    );
    assert.equal(failed.message.includes(KEY), false);
  });

  test('maps 401, 403, 429 and 5xx to one fixed sentence each', async () => {
    const cases = [
      { provider: 'pexels', status: 401, code: 'unauthorized', sentence: 'Pexels refused the API key; configure it again in /login.' },
      { provider: 'pexels', status: 403, code: 'forbidden', sentence: 'Pexels refused that request; check what the API key may reach.' },
      { provider: 'pixabay', status: 429, code: 'rate_limited', sentence: 'Pixabay answered that it is rate limited; try again later.' },
      { provider: 'pexels', status: 500, code: 'server_error', sentence: 'Pexels answered with a server error; try again later.' },
      { provider: 'pixabay', status: 503, code: 'server_error', sentence: 'Pixabay answered with a server error; try again later.' },
    ];

    for (const entry of cases) {
      const error = await rejectsWith(
        () =>
          stockSearch({
            provider: entry.provider,
            kind: 'video',
            query: 'city',
            getKey: keyFor(entry.provider === 'pexels' ? KEY : PIXABAY_KEY).getKey,
            fetch: scriptedFetch(jsonAnswer({}, entry.status)).fetch,
          }),
        entry.code,
      );
      assert.equal(error.message, entry.sentence);
    }
  });

  test('refuses any other answer and a body it cannot read', async () => {
    const notFound = await rejectsWith(
      () =>
        stockSearch({
          provider: 'pexels',
          kind: 'video',
          query: 'city',
          getKey: keyFor(KEY).getKey,
          fetch: scriptedFetch(jsonAnswer({}, 404)).fetch,
        }),
      'request_failed',
    );
    assert.equal(notFound.message.includes(KEY), false);

    await rejectsWith(
      () =>
        stockSearch({
          provider: 'pexels',
          kind: 'video',
          query: 'city',
          getKey: keyFor(KEY).getKey,
          fetch: scriptedFetch({ status: 200, headers: headers({}), body: Buffer.from('not json', 'utf8') }).fetch,
        }),
      'response_invalid',
    );

    await rejectsWith(
      () =>
        stockSearch({
          provider: 'pexels',
          kind: 'video',
          query: 'city',
          getKey: keyFor(KEY).getKey,
          fetch: scriptedFetch(jsonAnswer({ page: 1 })).fetch,
        }),
      'response_invalid',
    );

    await rejectsWith(
      () =>
        stockSearch({
          provider: 'pexels',
          kind: 'video',
          query: 'city',
          getKey: keyFor(KEY).getKey,
          fetch: scriptedFetch(new Error('the connection dropped')).fetch,
        }),
      'request_failed',
    );

    await rejectsWith(
      () =>
        stockSearch({
          provider: 'pexels',
          kind: 'video',
          query: 'city',
          getKey: keyFor(KEY).getKey,
          fetch: scriptedFetch(redirectAnswer('https://api.pexels.com/videos/search?page=2')).fetch,
        }),
      'redirect_refused',
    );
  });

  test('bounds the response body it reads', async () => {
    const declared = {
      status: 200,
      headers: headers({ 'content-length': 50 * 1024 * 1024 }),
      body: Buffer.from('{}', 'utf8'),
    };

    const error = await rejectsWith(
      () =>
        stockSearch({
          provider: 'pixabay',
          kind: 'image',
          query: 'sea',
          getKey: keyFor(PIXABAY_KEY).getKey,
          fetch: scriptedFetch(declared).fetch,
        }),
      'response_too_large',
    );
    assert.equal(error.message.includes(PIXABAY_KEY), false);
  });

  test('drops a candidate whose media URL is not https or not on a pinned host', async () => {
    const pins = {
      videos: [
        PEXELS_VIDEO_PAYLOAD.videos[0],
        {
          ...PEXELS_VIDEO_PAYLOAD.videos[0],
          id: 2,
          url: 'https://www.pexels.com/video/off-host-2/',
          video_files: [
            { file_type: 'video/mp4', width: 640, height: 360, link: 'https://evil.example/clip.mp4' },
          ],
        },
        {
          ...PEXELS_VIDEO_PAYLOAD.videos[0],
          id: 3,
          url: 'https://www.pexels.com/video/insecure-3/',
          video_files: [
            { file_type: 'video/mp4', width: 640, height: 360, link: 'http://videos.pexels.com/clip.mp4' },
          ],
        },
      ],
    };

    const candidates = await stockSearch({
      provider: 'pexels',
      kind: 'video',
      query: 'city',
      getKey: keyFor(KEY).getKey,
      fetch: scriptedFetch(jsonAnswer(pins)).fetch,
    });

    assert.deepEqual(candidates.map((candidate) => candidate.id), ['2499611']);
  });

  test('never puts the Pixabay key in a candidate, an error or anything serialised', async () => {
    const candidates = await stockSearch({
      provider: 'pixabay',
      kind: 'video',
      query: 'sea',
      getKey: keyFor(PIXABAY_KEY).getKey,
      fetch: scriptedFetch(jsonAnswer(PIXABAY_VIDEO_PAYLOAD)).fetch,
    });
    assert.deepEqual(candidates, [PIXABAY_VIDEO_CANDIDATE]);
    assert.equal(JSON.stringify(candidates).includes(PIXABAY_KEY), false);

    const error = await rejectsWith(
      () =>
        stockSearch({
          provider: 'pixabay',
          kind: 'video',
          query: 'sea',
          getKey: keyFor(PIXABAY_KEY).getKey,
          fetch: scriptedFetch(jsonAnswer({}, 429)).fetch,
        }),
      'rate_limited',
    );
    const serialised = JSON.stringify({ ...error, name: error.name, code: error.code, message: error.message });
    assert.equal(serialised.includes(PIXABAY_KEY), false);
  });
});

// --- fetch ----------------------------------------------------------------------------------

describe('stock fetch', () => {
  test('downloads the media once through the cache and records the media URL as its source', async () => {
    const fixture = cacheFixture();
    const keys = keyFor(KEY);
    const transport = scriptedFetch(mediaAnswer(CLIP));
    const digest = sha(CLIP);

    const entry = await stockFetch({
      provider: 'pexels',
      candidate: PEXELS_VIDEO_CANDIDATE,
      cache: fixture.cache,
      getKey: keys.getKey,
      fetch: transport.fetch,
    });

    assert.deepEqual(entry, {
      digest,
      path: path.join(fixture.root, digest.slice(0, 2), digest),
      kind: 'video',
      source: PEXELS_VIDEO_CANDIDATE.downloadUrl,
      licence: PEXELS_LICENCE,
      licenceUrl: PEXELS_LICENCE_URL,
      author: 'Ada Lovelace',
      width: 1920,
      height: 1080,
      duration: 14,
    });

    // The media request asks for the media URL and nothing else: no key is resolved or sent.
    assert.deepEqual(keys.asked, []);
    assert.equal(transport.calls.length, 1);
    assert.equal(transport.calls[0].url, PEXELS_VIDEO_CANDIDATE.downloadUrl);
    assert.deepEqual(transport.calls[0].init.headers, {});
    assert.equal(transport.calls[0].init.redirect, 'manual');
    assert.equal(transport.calls[0].init.method, 'GET');

    assert.deepEqual(fs.readFileSync(entry.path), CLIP);
    const sidecar = JSON.parse(fs.readFileSync(path.join(fixture.root, digest.slice(0, 2), `${digest}.json`), 'utf8'));
    assert.equal(sidecar.source, PEXELS_VIDEO_CANDIDATE.downloadUrl);
    assert.equal(sidecar.licence, PEXELS_LICENCE);
    assert.equal(sidecar.digest, digest);
    assert.equal(sidecar.size, CLIP.length);
  });

  test('serves a second fetch from the cache with no network call', async () => {
    const fixture = cacheFixture();
    const first = await stockFetch({
      provider: 'pixabay',
      candidate: PIXABAY_VIDEO_CANDIDATE,
      cache: fixture.cache,
      fetch: scriptedFetch(mediaAnswer(CLIP)).fetch,
    });

    const forbidden = forbiddenFetch();
    const second = await stockFetch({
      provider: 'pixabay',
      candidate: PIXABAY_VIDEO_CANDIDATE,
      cache: fixture.cache,
      fetch: forbidden.fetch,
    });

    assert.deepEqual(second, first);
    assert.deepEqual(forbidden.calls, []);
  });

  test('downloads and verifies a damaged entry again', async () => {
    const fixture = cacheFixture();
    const first = await stockFetch({
      provider: 'pexels',
      candidate: PEXELS_IMAGE_CANDIDATE,
      cache: fixture.cache,
      fetch: scriptedFetch(mediaAnswer(CLIP)).fetch,
    });

    fs.writeFileSync(first.path, Buffer.from('tampered bytes', 'utf8'));

    const transport = scriptedFetch(mediaAnswer(CLIP));
    const repaired = await stockFetch({
      provider: 'pexels',
      candidate: PEXELS_IMAGE_CANDIDATE,
      cache: fixture.cache,
      fetch: transport.fetch,
    });

    assert.equal(transport.calls.length, 1);
    assert.equal(repaired.digest, first.digest);
    assert.deepEqual(fs.readFileSync(repaired.path), CLIP);
  });

  test('records the licence and dimensions of an image and no duration', async () => {
    const fixture = cacheFixture();
    const entry = await stockFetch({
      provider: 'pixabay',
      candidate: PIXABAY_IMAGE_CANDIDATE,
      cache: fixture.cache,
      fetch: scriptedFetch(mediaAnswer(CLIP)).fetch,
    });

    assert.deepEqual(entry, {
      digest: sha(CLIP),
      path: entry.path,
      kind: 'image',
      source: PIXABAY_IMAGE_CANDIDATE.downloadUrl,
      licence: PIXABAY_LICENCE,
      licenceUrl: PIXABAY_LICENCE_URL,
      author: 'Alan Turing',
      width: 4000,
      height: 3000,
    });
    assert.equal('duration' in entry, false);
  });

  test('follows a redirect only between the pinned hosts of the provider', async () => {
    const fixture = cacheFixture();
    const transport = scriptedFetch(
      redirectAnswer('https://cdn.pixabay.com/photo/2020/01/01/lighthouse.jpg'),
      mediaAnswer(CLIP),
    );

    const entry = await stockFetch({
      provider: 'pixabay',
      candidate: PIXABAY_IMAGE_CANDIDATE,
      cache: fixture.cache,
      fetch: transport.fetch,
    });

    assert.equal(transport.calls.length, 2);
    assert.equal(entry.source, PIXABAY_IMAGE_CANDIDATE.downloadUrl);
    assert.deepEqual(fs.readFileSync(entry.path), CLIP);
  });

  test('refuses a redirect to an unpinned host and keeps the cache empty', async () => {
    const fixture = cacheFixture();
    const transport = scriptedFetch(redirectAnswer('https://evil.example/clip.mp4'));

    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pexels',
          candidate: PEXELS_VIDEO_CANDIDATE,
          cache: fixture.cache,
          fetch: transport.fetch,
        }),
      'redirect_unpinned',
    );

    assert.equal(transport.calls.length, 1);
    assert.deepEqual(listedShards(fixture.root), []);
  });

  test('refuses a redirect that never lands on pinned bytes', async () => {
    const fixture = cacheFixture();

    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pixabay',
          candidate: PIXABAY_IMAGE_CANDIDATE,
          cache: fixture.cache,
          fetch: scriptedFetch(
            redirectAnswer('https://cdn.pixabay.com/photo/lighthouse.jpg'),
            redirectAnswer('https://cdn.pixabay.com/photo/lighthouse.jpg'),
          ).fetch,
        }),
      'redirect_loop',
    );

    const loop = { status: 302, redirected: true, headers: headers({ location: 'https://cdn.pixabay.com/x.jpg' }), body: Buffer.alloc(0) };
    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pixabay',
          candidate: PIXABAY_IMAGE_CANDIDATE,
          cache: fixture.cache,
          fetch: scriptedFetch(loop).fetch,
        }),
      'redirect_refused',
    );

    assert.deepEqual(listedShards(fixture.root), []);
  });

  test('bounds the download by the caller bytes before and while writing', async () => {
    const fixture = cacheFixture();

    const declarer = { status: 200, headers: headers({ 'content-length': 4096 }), body: CLIP };
    const declared = await rejectsWith(
      () =>
        stockFetch({
          provider: 'pexels',
          candidate: PEXELS_VIDEO_CANDIDATE,
          cache: fixture.cache,
          maxBytes: 1024,
          fetch: scriptedFetch(declarer).fetch,
        }),
      'declared_too_large',
    );
    assert.equal(declared.message.includes('1024'), false);

    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pexels',
          candidate: PEXELS_VIDEO_CANDIDATE,
          cache: fixture.cache,
          maxBytes: 8,
          fetch: scriptedFetch({ status: 200, headers: headers({}), body: CLIP }).fetch,
        }),
      'too_large',
    );

    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pexels',
          candidate: PEXELS_VIDEO_CANDIDATE,
          cache: fixture.cache,
          maxBytes: 0,
          fetch: scriptedFetch(mediaAnswer(CLIP)).fetch,
        }),
      'max_bytes_invalid',
    );

    assert.deepEqual(listedShards(fixture.root), []);
  });

  test('refuses a non-https or unpinned candidate URL before any request', async () => {
    const fixture = cacheFixture();
    const transport = forbiddenFetch();

    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pexels',
          candidate: { ...PEXELS_VIDEO_CANDIDATE, downloadUrl: 'http://videos.pexels.com/clip.mp4' },
          cache: fixture.cache,
          fetch: transport.fetch,
        }),
      'scheme_refused',
    );

    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pexels',
          candidate: { ...PEXELS_VIDEO_CANDIDATE, downloadUrl: 'https://evil.example/clip.mp4' },
          cache: fixture.cache,
          fetch: transport.fetch,
        }),
      'host_refused',
    );

    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pexels',
          candidate: { ...PEXELS_VIDEO_CANDIDATE, downloadUrl: 'https://cdn.pixabay.com/clip.mp4' },
          cache: fixture.cache,
          fetch: transport.fetch,
        }),
      'host_refused',
    );

    assert.deepEqual(transport.calls, []);
  });

  test('refuses a candidate of another provider, a missing cache and a missing fetch', async () => {
    const fixture = cacheFixture();

    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pexels',
          candidate: PIXABAY_VIDEO_CANDIDATE,
          cache: fixture.cache,
          fetch: scriptedFetch(mediaAnswer(CLIP)).fetch,
        }),
      'candidate_invalid',
    );

    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pexels',
          candidate: PEXELS_VIDEO_CANDIDATE,
          fetch: scriptedFetch(mediaAnswer(CLIP)).fetch,
        }),
      'cache_invalid',
    );

    await rejectsWith(
      () => stockFetch({ provider: 'pexels', candidate: PEXELS_VIDEO_CANDIDATE, cache: fixture.cache }),
      'fetch_invalid',
    );

    await rejectsWith(() => stockFetch({ candidate: PEXELS_VIDEO_CANDIDATE, cache: fixture.cache }), 'provider_invalid');
  });

  test('refuses a media answer that is not the bytes it asked for', async () => {
    const fixture = cacheFixture();

    await rejectsWith(
      () =>
        stockFetch({
          provider: 'pexels',
          candidate: PEXELS_VIDEO_CANDIDATE,
          cache: fixture.cache,
          fetch: scriptedFetch({ status: 404, headers: headers({}), body: Buffer.alloc(0) }).fetch,
        }),
      'download_failed',
    );

    assert.deepEqual(listedShards(fixture.root), []);
  });

  test('keeps the Pixabay key out of the entry and out of the sidecar', async () => {
    const fixture = cacheFixture();
    const entry = await stockFetch({
      provider: 'pixabay',
      candidate: PIXABAY_VIDEO_CANDIDATE,
      cache: fixture.cache,
      fetch: scriptedFetch(mediaAnswer(CLIP)).fetch,
    });

    assert.equal(JSON.stringify(entry).includes(PIXABAY_KEY), false);
    const sidecar = fs.readFileSync(
      path.join(fixture.root, entry.digest.slice(0, 2), `${entry.digest}.json`),
      'utf8',
    );
    assert.equal(sidecar.includes(PIXABAY_KEY), false);
    assert.equal(sidecar.includes(PIXABAY_VIDEO_CANDIDATE.downloadUrl), true);
  });
});
