'use strict';
// T4 (S4, S6 — video-generation): the two music sources of `video_assets`.
//
// Contract under test:
// - `musicSearch` speaks the OFFICIAL Freesound API: `GET https://freesound.org/apiv2/search/text/`
//   with the query, the fixed `fields` list, a page size bounded 1..20 and an optional duration
//   filter, and the key in the `Authorization: Token <key>` HEADER — never in a URL, a result or a
//   refusal. The key is awaited from the injected `getKey(service)` for `freesound` only.
// - A candidate is `{id, title, duration, author, pageUrl, previewUrl, licence, licenceUrl,
//   attribution}`: the preview is Freesound's `preview-hq-mp3` link, the hosts are pinned to
//   `freesound.org` and `cdn.freesound.org`, a non-`https` preview is refused, and the candidates
//   are sorted deterministically.
// - The LICENCE is classified from its own URL: CC0 and CC BY are accepted; every NonCommercial,
//   NoDerivatives, ShareAlike, `Sampling+` and unknown licence is REFUSED and the candidate is
//   dropped, because the output may be published. CC BY candidates carry their attribution text.
// - `musicFetch` downloads only `candidate.previewUrl`, through the injected cache, bounded by the
//   caller's byte cap, and answers `{digest, path, kind: 'audio', source, licence, licenceUrl,
//   author, attribution, duration}`.
// - `musicSynthesize` is a NATIVE, PURE-JS synthesizer: one chord per segment between consecutive
//   cuts, an accent hit on every cut start, a soft attack and release per chord and a master
//   fade-out of `min(1.5, duration/4)`, written as a 48 kHz 16-bit stereo PCM WAV. It is fully
//   deterministic — a seeded PRNG, never `Math.random`, never the clock — so the same inputs are
//   the same SHA-256 and a different seed is a different one. The entry it answers records the
//   seed, the mood and the tempo the render CONSUMED (the defaults included), so a bed can be
//   asked for again from its own record.
//
// No test reaches the network, opens a Freesound key or runs a binary. Every directory this suite
// opens lives in a scratch OS temp directory outside the worktree and is removed here.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WorkspaceError } = require('../../lib/video-generation/errors.js');
const { createCache } = require('../../lib/video-generation/cache.js');
const { musicFetch, musicSearch, musicSynthesize } = require('../../lib/video-generation/music.js');

// Every scratch directory this suite opens lives outside the worktree and is removed here.
const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-music-')));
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

/** A cache root of its own inside the scratch directory. */
function cacheFixture() {
  const root = path.join(scratchDir(), 'cache');
  return { root, cache: createCache({ root }) };
}

function refuses(call, message, code) {
  assert.throws(call, (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.message, message);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

async function refusesAsync(call, message, code) {
  await assert.rejects(call, (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.message, message);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

// The sentences this module refuses by, stated verbatim: one per code.
const SEARCH_INVALID = 'A music search needs a query.';
const LIMIT_INVALID = 'A music search limit must be a whole number from 1 to 20.';
const DURATION_BOUNDS_INVALID =
  'The music duration bounds must be seconds, with a minimum not above the maximum.';
const KEY_MISSING = 'No Freesound API key is configured; configure it with /video-generation.';
const KEY_REJECTED = 'The Freesound API key was rejected.';
const SEARCH_FAILED = 'The music search could not reach Freesound.';
const SERVICE_REFUSED = 'Freesound refused the music search.';
const SEARCH_REDIRECTED = 'The music search was answered with a redirect; nothing was fetched.';
const RESPONSE_TOO_LARGE = 'Freesound answered with more data than this client reads.';
const MALFORMED_RESPONSE = 'Freesound answered with data this client does not accept.';
const CANDIDATE_INVALID = 'A music candidate needs an identifier, a duration, a preview URL and its licence.';
const LICENCE_REFUSED = 'Refused: that music licence does not allow the track to be published.';
const SCHEME_REFUSED = 'Refused: that music preview is not an https URL.';
const HOST_REFUSED = 'Refused: that music preview is not on a Freesound host.';
const ATTRIBUTION_MISSING = 'A CC-BY music candidate needs its attribution text.';
const FETCH_INVALID = 'A music search or download needs a fetch function.';
const BOUND_INVALID = 'The download bound must be a positive whole number of bytes.';
const DOWNLOAD_FAILED = 'The music preview could not be fetched.';
const PREVIEW_REDIRECTED = 'The music preview answered with a redirect; nothing was kept.';
const PREVIEW_TOO_LARGE =
  'The music preview is larger than the caller allows, so nothing was kept.';
const CACHE_INVALID = 'The music needs a cache to store the audio.';
const CUTS_INVALID = 'The cuts must be an ascending list of seconds inside the duration.';
const CUTS_TOO_MANY = 'A synth music bed accepts at most 64 cuts.';
const DURATION_INVALID = 'The music duration must be between 1 and 600 seconds.';
const MOOD_INVALID = 'The music mood must be major or minor.';
const TEMPO_INVALID = 'The music tempo must be between 40 and 240 beats per minute.';
const SEED_INVALID = 'The music seed must be a whole number from 0 to 4294967295.';

// The one pinned digest of each input set below: recording the seed, the mood and the tempo is an
// additive change to the entry, so the bytes of the same request are unchanged.
const DIGEST_OF_ONE_REQUEST = '4117f4361e6382bb4582b0db0b16ed58c01840a1065eafd2d6f8a6ab1659bcce';
const DIGEST_OF_THE_DEFAULT_SEED = '90885cd3309414c10ef4131f132556d53336c37b77d2cd542fa0b2bd0564d372';

// --- the injected HTTP layer ---------------------------------------------------------------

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

// A JSON answer, as the Freesound API sends it.
function jsonResponse(json, { status = 200, headers = {} } = {}) {
  const text = typeof json === 'string' ? json : JSON.stringify(json);
  return {
    status,
    headers: headerBag(headers),
    text: async () => text,
  };
}

// A body a `getReader` caller (the cache's own `ensure`) can read once.
function bytesBody(buffer) {
  let sent = false;
  return {
    getReader() {
      return {
        read() {
          if (sent) return Promise.resolve({ done: true, value: undefined });
          sent = true;
          return Promise.resolve({ done: false, value: buffer });
        },
        cancel() {
          return Promise.resolve();
        },
      };
    },
  };
}

// A binary answer, readable whole (`arrayBuffer`) and as a stream (`body`).
function fileResponse(bytes, { status = 200, headers = {} } = {}) {
  const buffer = Buffer.from(bytes);
  return {
    status,
    headers: headerBag(headers),
    arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
    body: bytesBody(buffer),
  };
}

// The injected fetch: it records every (url, init) and answers through the callback.
function fakeFetch(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return typeof answer === 'function' ? answer(calls.length - 1, String(url)) : answer;
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function keyOf(key = KEY) {
  const calls = [];
  const getKey = async (service) => {
    calls.push(service);
    return key;
  };
  getKey.calls = calls;
  return getKey;
}

const KEY = 'fs-secret-token-1234567890';
const ENDPOINT = 'https://freesound.org/apiv2/search/text/';
const FIELDS = 'id,name,duration,license,previews,url,username,tags';

/** One sound of the Freesound search payload. */
function soundOf(overrides = {}) {
  return {
    id: 4711,
    name: 'Warm night loop',
    duration: 12.5,
    license: 'http://creativecommons.org/publicdomain/zero/1.0/',
    previews: { 'preview-hq-mp3': 'https://cdn.freesound.org/previews/4/4711_1234-hq.mp3' },
    url: 'https://freesound.org/people/lumen/sounds/4711/',
    username: 'lumen',
    tags: ['loop', 'ambient'],
    ...overrides,
  };
}

function payloadOf(sounds) {
  return { count: sounds.length, next: null, previous: null, results: sounds };
}

function urlOf(call) {
  return new URL(call.url);
}

// --- candidates ---------------------------------------------------------------------------

describe('musicSearch answers Freesound candidates', () => {
  test('redacts the key when an upstream answer echoes it, and drops a URL that carried it', async () => {
    const echo = soundOf({ name: `Warm night loop ${KEY}`, username: 'lumen' });
    const keyed = soundOf({
      id: 4712,
      url: `https://freesound.org/people/lumen/sounds/4712/?token=${encodeURIComponent(KEY)}`,
    });
    const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([echo, keyed])));

    const { candidates } = await musicSearch({ query: 'echo', getKey: keyOf(), fetch: fetchImpl });

    const text = JSON.stringify(candidates);
    assert.equal(text.includes(KEY), false, 'the key never reaches a candidate');
    assert.equal(text.includes(encodeURIComponent(KEY)), false, 'nor its percent-encoded form');
    assert.ok(candidates.some((candidate) => candidate.title.includes('[redacted]')), 'the echoed field is marked');
    assert.equal(candidates.some((candidate) => candidate.id === 4712), false,
      'a URL that carried the key is dropped, because it can no longer be fetched');
  });

  test('one CC0 sound becomes the candidate shape with a null attribution', async () => {
    const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([soundOf()])));
    const getKey = keyOf();

    const result = await musicSearch({ query: 'ambient loop', getKey, fetch: fetchImpl });

    assert.deepEqual(result, {
      candidates: [
        {
          id: 4711,
          title: 'Warm night loop',
          duration: 12.5,
          author: 'lumen',
          pageUrl: 'https://freesound.org/people/lumen/sounds/4711/',
          previewUrl: 'https://cdn.freesound.org/previews/4/4711_1234-hq.mp3',
          licence: 'CC0',
          licenceUrl: 'http://creativecommons.org/publicdomain/zero/1.0/',
          attribution: null,
        },
      ],
    });
    assert.deepEqual(getKey.calls, ['freesound'], 'the key is resolved for freesound only');
  });

  test('a CC-BY sound carries the attribution its licence requires', async () => {
    const sound = soundOf({
      license: 'http://creativecommons.org/licenses/by/4.0/',
      name: 'Slow tide',
      username: 'marea',
    });
    const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([sound])));

    const { candidates } = await musicSearch({ query: 'tide', getKey: keyOf(), fetch: fetchImpl });

    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].licence, 'CC-BY');
    assert.equal(candidates[0].licenceUrl, 'http://creativecommons.org/licenses/by/4.0/');
    assert.equal(
      candidates[0].attribution,
      '"Slow tide" by marea is licensed under CC BY 4.0: http://creativecommons.org/licenses/by/4.0/',
    );
  });

  test('candidates are sorted by title and then by id, whatever order Freesound answers in', async () => {
    const sounds = [
      soundOf({ id: 30, name: 'Zephyr' }),
      soundOf({ id: 20, name: 'Aurora' }),
      soundOf({ id: 10, name: 'Aurora' }),
    ];
    const forward = fakeFetch(() => jsonResponse(payloadOf(sounds)));
    const reversed = fakeFetch(() => jsonResponse(payloadOf([...sounds].reverse())));

    const first = await musicSearch({ query: 'x', getKey: keyOf(), fetch: forward });
    const second = await musicSearch({ query: 'x', getKey: keyOf(), fetch: reversed });

    assert.deepEqual(first.candidates.map((c) => c.id), [10, 20, 30]);
    assert.deepEqual(first, second);
  });

  test('a sound with no high-quality mp3 preview, no name, no author or no id is dropped', async () => {
    const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([
      soundOf({ id: 1, previews: { 'preview-hq-ogg': 'https://cdn.freesound.org/p.ogg' } }),
      soundOf({ id: 2, name: '' }),
      soundOf({ id: 3, username: undefined }),
      soundOf({ id: '4' }),
      soundOf({ id: 5, duration: '12' }),
      null,
    ])));

    const { candidates } = await musicSearch({ query: 'x', getKey: keyOf(), fetch: fetchImpl });

    assert.deepEqual(candidates, []);
  });
});

// --- the licence gate ---------------------------------------------------------------------

describe('the music licence is classified from its own URL', () => {
  const ACCEPTED = [
    ['http://creativecommons.org/publicdomain/zero/1.0/', 'CC0'],
    ['https://creativecommons.org/publicdomain/zero/1.0/', 'CC0'],
    ['http://creativecommons.org/licenses/by/3.0/', 'CC-BY'],
    ['https://creativecommons.org/licenses/by/4.0/', 'CC-BY'],
  ];
  const REFUSED = [
    ['NonCommercial', 'http://creativecommons.org/licenses/by-nc/4.0/'],
    ['NonCommercial 3.0', 'http://creativecommons.org/licenses/by-nc/3.0/'],
    ['NoDerivatives', 'http://creativecommons.org/licenses/by-nd/4.0/'],
    ['NonCommercial-NoDerivatives', 'http://creativecommons.org/licenses/by-nc-nd/4.0/'],
    ['ShareAlike', 'http://creativecommons.org/licenses/by-sa/4.0/'],
    ['Sampling+', 'http://creativecommons.org/licenses/sampling+/1.0/'],
    ['another host', 'https://example.test/licenses/by/4.0/'],
    ['another scheme', 'ftp://creativecommons.org/licenses/by/4.0/'],
    ['a blank licence', ''],
    ['an unknown licence', 'https://freesound.org/help/faq/'],
  ];

  for (const [url, expected] of ACCEPTED) {
    test(`${url} is accepted`, async () => {
      const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([soundOf({ license: url })])));
      const { candidates } = await musicSearch({ query: 'x', getKey: keyOf(), fetch: fetchImpl });
      assert.equal(candidates.length, 1, `${url} must be offered`);
      assert.equal(candidates[0].licence, expected);
      assert.equal(candidates[0].licenceUrl, url);
    });
  }

  for (const [label, license] of REFUSED) {
    test(`${label} is dropped, never offered`, async () => {
      const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([
        soundOf({ id: 7, license }),
        soundOf({ id: 8 }),
      ])));
      const { candidates } = await musicSearch({ query: 'x', getKey: keyOf(), fetch: fetchImpl });
      assert.deepEqual(candidates.map((c) => c.id), [8], `${license} must not be offered`);
    });
  }
});

// --- host pinning -------------------------------------------------------------------------

describe('the music hosts are pinned', () => {
  test('a preview on another host is dropped, a non-https preview is dropped', async () => {
    const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([
      soundOf({ id: 1, previews: { 'preview-hq-mp3': 'https://evil.test/x.mp3' } }),
      soundOf({ id: 2, previews: { 'preview-hq-mp3': 'http://cdn.freesound.org/x.mp3' } }),
      soundOf({ id: 3, previews: { 'preview-hq-mp3': 'https://cdn.freesound.org.evil.test/x.mp3' } }),
      soundOf({ id: 4, previews: { 'preview-hq-mp3': 'https://freesound.org/data/previews/4/4-hq.mp3' } }),
    ])));

    const { candidates } = await musicSearch({ query: 'x', getKey: keyOf(), fetch: fetchImpl });

    assert.deepEqual(candidates.map((c) => c.id), [4]);
    assert.equal(candidates[0].previewUrl, 'https://freesound.org/data/previews/4/4-hq.mp3');
  });

  test('a sound whose own page is not a Freesound https page is dropped', async () => {
    const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([
      soundOf({ id: 1, url: 'https://evil.test/sound/1' }),
      soundOf({ id: 2, url: 'http://freesound.org/people/x/sounds/2/' }),
      soundOf({ id: 3 }),
    ])));

    const { candidates } = await musicSearch({ query: 'x', getKey: keyOf(), fetch: fetchImpl });

    assert.deepEqual(candidates.map((c) => c.id), [3]);
  });
});

// --- the request --------------------------------------------------------------------------

describe('the search request speaks the official API', () => {
  test('the key is in the authorization header and never in a URL or a serialised value', async () => {
    const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([soundOf()])));

    const result = await musicSearch({ query: 'ambient loop', getKey: keyOf(), fetch: fetchImpl });

    assert.equal(fetchImpl.calls.length, 1);
    const [call] = fetchImpl.calls;
    assert.equal(call.url, `${ENDPOINT}?query=ambient+loop&fields=${FIELDS.replaceAll(',', '%2C')}&page_size=10`);
    assert.equal(call.url.includes(KEY), false);
    assert.equal(call.url.includes('api_key'), false);
    assert.equal(call.url.includes('token'), false);
    assert.deepEqual(call.init, {
      method: 'GET',
      headers: { Authorization: `Token ${KEY}`, Accept: 'application/json' },
      redirect: 'error',
    });
    assert.equal(JSON.stringify(call.init.headers).split(KEY).length, 2, 'the key is one header value');
    assert.equal(JSON.stringify(result).includes(KEY), false);
  });

  test('the page size is the limit, bounded 1..20', async () => {
    for (const limit of [1, 7, 20]) {
      const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([])));
      await musicSearch({ query: 'x', limit, getKey: keyOf(), fetch: fetchImpl });
      assert.equal(urlOf(fetchImpl.calls[0]).searchParams.get('page_size'), String(limit));
    }
    for (const limit of [0, 21, 100, 1.5, '10']) {
      await refusesAsync(
        musicSearch({ query: 'x', limit, getKey: keyOf(), fetch: fakeFetch(() => jsonResponse(payloadOf([]))) }),
        LIMIT_INVALID,
        'limit_invalid',
      );
    }
  });

  test('the duration bounds become the Freesound duration filter', async () => {
    const answer = () => jsonResponse(payloadOf([]));
    const filterOf = async (options) => {
      const fetchImpl = fakeFetch(answer);
      await musicSearch({ query: 'x', ...options, getKey: keyOf(), fetch: fetchImpl });
      return urlOf(fetchImpl.calls[0]).searchParams.get('filter');
    };

    assert.equal(await filterOf({ minDuration: 10, maxDuration: 30 }), 'duration:[10 TO 30]');
    assert.equal(await filterOf({ minDuration: 10 }), 'duration:[10 TO *]');
    assert.equal(await filterOf({ maxDuration: 30 }), 'duration:[* TO 30]');
    assert.equal(await filterOf({ minDuration: 0.5, maxDuration: 7.25 }), 'duration:[0.5 TO 7.25]');
    assert.equal(await filterOf({}), null);
  });

  test('a search without a query, or with crossed bounds, is refused', async () => {
    for (const query of [undefined, '', '   ', 7]) {
      await refusesAsync(
        musicSearch({ query, getKey: keyOf(), fetch: fakeFetch(() => jsonResponse(payloadOf([]))) }),
        SEARCH_INVALID,
        'search_invalid',
      );
    }
    for (const bounds of [
      { minDuration: 10, maxDuration: 5 },
      { minDuration: -1 },
      { maxDuration: 0 },
      { minDuration: '10' },
    ]) {
      await refusesAsync(
        musicSearch({ query: 'x', ...bounds, getKey: keyOf(), fetch: fakeFetch(() => jsonResponse(payloadOf([]))) }),
        DURATION_BOUNDS_INVALID,
        'duration_bounds_invalid',
      );
    }
  });

  test('a missing or rejected key is one fixed sentence that repeats nothing', async () => {
    const fetchImpl = fakeFetch(() => jsonResponse(payloadOf([])));

    await refusesAsync(
      musicSearch({ query: 'x', getKey: keyOf(null), fetch: fetchImpl }),
      KEY_MISSING,
      'key_missing',
    );
    assert.equal(fetchImpl.calls.length, 0, 'no request is made without a key');

    const rejected = fakeFetch(() => jsonResponse({ detail: `Invalid token ${KEY}` }, { status: 401 }));
    await refusesAsync(
      musicSearch({ query: 'x', getKey: keyOf(), fetch: rejected }),
      KEY_REJECTED,
      'key_rejected',
    );
    assert.equal(KEY_REJECTED.includes(KEY), false);
  });

  test('a transport failure, a service refusal, a redirect and a malformed answer are refused', async () => {
    await refusesAsync(
      musicSearch({ query: 'x', getKey: keyOf(), fetch: () => { throw new Error(`refused ${KEY}`); } }),
      SEARCH_FAILED,
      'search_failed',
    );
    await refusesAsync(
      musicSearch({ query: 'x', getKey: keyOf(), fetch: fakeFetch(() => jsonResponse({}, { status: 500 })) }),
      SERVICE_REFUSED,
      'service_refused',
    );
    await refusesAsync(
      musicSearch({ query: 'x', getKey: keyOf(), fetch: fakeFetch(() => jsonResponse({}, { status: 302 })) }),
      SEARCH_REDIRECTED,
      'search_redirected',
    );
    for (const answer of [
      () => jsonResponse('not json at all'),
      () => jsonResponse({ count: 1 }),
      () => jsonResponse({ results: 'none' }),
      () => jsonResponse([]),
      () => ({ status: 200, headers: headerBag({}), text: async () => { throw new Error('reset'); } }),
    ]) {
      await refusesAsync(
        musicSearch({ query: 'x', getKey: keyOf(), fetch: fakeFetch(answer) }),
        MALFORMED_RESPONSE,
        'malformed_response',
      );
    }
  });

  test('an answer that declares more bytes than this client reads is refused', async () => {
    const declared = { 'content-length': String(5 * 1024 * 1024) };
    await refusesAsync(
      musicSearch({ query: 'x', getKey: keyOf(), fetch: fakeFetch(() => jsonResponse(payloadOf([]), { headers: declared })) }),
      RESPONSE_TOO_LARGE,
      'response_too_large',
    );
  });
});

// --- the download -------------------------------------------------------------------------

const PREVIEW = 'https://cdn.freesound.org/previews/4/4711_1234-hq.mp3';
const AUDIO = Buffer.from('ID3 the bytes of one freesound preview\n');

/** The candidate a search would have answered, with an optional recorded digest. */
function candidateOf(overrides = {}) {
  return {
    id: 4711,
    title: 'Warm night loop',
    duration: 12.5,
    author: 'lumen',
    pageUrl: 'https://freesound.org/people/lumen/sounds/4711/',
    previewUrl: PREVIEW,
    licence: 'CC0',
    licenceUrl: 'http://creativecommons.org/publicdomain/zero/1.0/',
    attribution: null,
    ...overrides,
  };
}

describe('musicFetch downloads one preview through the cache', () => {
  test('a first download keeps the bytes in the cache and answers their provenance', async () => {
    const { root, cache } = cacheFixture();
    const fetchImpl = fakeFetch(() => fileResponse(AUDIO));

    const result = await musicFetch({ candidate: candidateOf(), cache, fetch: fetchImpl });

    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(fetchImpl.calls[0].url, PREVIEW, 'only the preview URL is fetched');
    assert.deepEqual(Object.keys(result).sort(), [
      'attribution', 'author', 'digest', 'duration', 'kind', 'licence', 'licenceUrl', 'path', 'source',
    ]);
    assert.equal(result.kind, 'audio');
    assert.equal(result.source, PREVIEW);
    assert.equal(result.licence, 'CC0');
    assert.equal(result.licenceUrl, 'http://creativecommons.org/publicdomain/zero/1.0/');
    assert.equal(result.author, 'lumen');
    assert.equal(result.attribution, null);
    assert.equal(result.duration, 12.5);
    assert.match(result.digest, /^[0-9a-f]{64}$/);
    assert.equal(fs.readFileSync(result.path).toString(), AUDIO.toString());
    assert.equal(path.dirname(result.path), path.join(root, result.digest.slice(0, 2)));
    const sidecar = JSON.parse(fs.readFileSync(path.join(path.dirname(result.path), `${result.digest}.json`), 'utf8'));
    assert.equal(sidecar.digest, result.digest);
    assert.equal(sidecar.size, AUDIO.length);
    assert.equal(sidecar.source, PREVIEW);
    assert.equal(sidecar.licence, 'CC0');
    assert.equal(cache.has(result.digest), true);
  });

  test('a candidate that records its digest is served from the cache without a fetch', async () => {
    const { cache } = cacheFixture();
    const first = await musicFetch({ candidate: candidateOf(), cache, fetch: fakeFetch(() => fileResponse(AUDIO)) });
    const fetchImpl = fakeFetch(() => {
      throw new Error('a verified entry must not be fetched again');
    });

    const second = await musicFetch({
      candidate: candidateOf({ digest: first.digest }),
      cache,
      fetch: fetchImpl,
    });

    assert.equal(fetchImpl.calls.length, 0);
    assert.equal(second.digest, first.digest);
    assert.equal(second.path, first.path);
  });

  test('a recorded digest whose cached file is gone is refetched and verified', async () => {
    const { cache } = cacheFixture();
    const first = await musicFetch({ candidate: candidateOf(), cache, fetch: fakeFetch(() => fileResponse(AUDIO)) });
    fs.unlinkSync(first.path);
    const fetchImpl = fakeFetch(() => fileResponse(AUDIO));

    const second = await musicFetch({ candidate: candidateOf({ digest: first.digest }), cache, fetch: fetchImpl });

    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(fetchImpl.calls[0].url, PREVIEW);
    assert.equal(second.digest, first.digest);
    assert.equal(fs.readFileSync(second.path).toString(), AUDIO.toString());
  });

  test('a recorded digest the source no longer delivers is refused, not kept', async () => {
    const { cache } = cacheFixture();
    const first = await musicFetch({ candidate: candidateOf(), cache, fetch: fakeFetch(() => fileResponse(AUDIO)) });
    fs.unlinkSync(first.path);

    await refusesAsync(
      musicFetch({
        candidate: candidateOf({ digest: first.digest }),
        cache,
        fetch: fakeFetch(() => fileResponse(Buffer.from('ID3 another pressing of that sound\n'))),
      }),
      'The fetched asset does not match the digest it was requested by, so nothing was kept.',
      'digest_mismatch',
    );
    assert.equal(cache.has(first.digest), false);
  });

  test('a CC-BY candidate downloads only with its attribution text', async () => {
    const { cache } = cacheFixture();
    const attribution = '"Warm night loop" by lumen is licensed under CC BY 4.0: '
      + 'http://creativecommons.org/licenses/by/4.0/';
    const candidate = candidateOf({
      licence: 'CC-BY',
      licenceUrl: 'http://creativecommons.org/licenses/by/4.0/',
      attribution,
    });

    const result = await musicFetch({ candidate, cache, fetch: fakeFetch(() => fileResponse(AUDIO)) });

    assert.equal(result.licence, 'CC-BY');
    assert.equal(result.attribution, attribution);

    await refusesAsync(
      musicFetch({ candidate: { ...candidate, attribution: null }, cache, fetch: fakeFetch(() => fileResponse(AUDIO)) }),
      ATTRIBUTION_MISSING,
      'attribution_missing',
    );
  });

  test('a licence that forbids publication is refused before anything is fetched', async () => {
    const { cache } = cacheFixture();
    const fetchImpl = fakeFetch(() => fileResponse(AUDIO));

    for (const candidate of [
      candidateOf({ licence: 'CC-BY-NC', licenceUrl: 'http://creativecommons.org/licenses/by-nc/4.0/' }),
      candidateOf({ licence: 'CC-BY-ND' }),
      candidateOf({ licence: 'unknown' }),
      candidateOf({ licence: 'CC-BY', licenceUrl: 'http://creativecommons.org/licenses/by-nc/4.0/', attribution: 'x' }),
      candidateOf({ licence: 'CC0', licenceUrl: 'http://creativecommons.org/licenses/by-nd/4.0/' }),
    ]) {
      await refusesAsync(musicFetch({ candidate, cache, fetch: fetchImpl }), LICENCE_REFUSED, 'licence_refused');
    }
    assert.equal(fetchImpl.calls.length, 0, 'a refused licence is never downloaded');
  });

  test('the preview URL is pinned to https and to the Freesound hosts', async () => {
    const { cache } = cacheFixture();
    const fetchImpl = fakeFetch(() => fileResponse(AUDIO));

    for (const previewUrl of [
      'https://cdn.freesound.org.evil.test/x.mp3',
      'https://evil.test/x.mp3',
      'https://cdn.freesound.org:8443/x.mp3',
    ]) {
      await refusesAsync(
        musicFetch({ candidate: candidateOf({ previewUrl }), cache, fetch: fetchImpl }),
        HOST_REFUSED,
        'host_refused',
      );
    }
    for (const previewUrl of [
      'http://cdn.freesound.org/x.mp3',
      'ftp://cdn.freesound.org/x.mp3',
      'not a url',
      undefined,
    ]) {
      await refusesAsync(
        musicFetch({ candidate: candidateOf({ previewUrl }), cache, fetch: fetchImpl }),
        SCHEME_REFUSED,
        'scheme_refused',
      );
    }
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('a candidate without an id or a duration, a missing fetch and a bad bound are refused', async () => {
    const { cache } = cacheFixture();
    const fetchImpl = fakeFetch(() => fileResponse(AUDIO));

    for (const candidate of [null, candidateOf({ id: '4711' }), candidateOf({ duration: '12' }), candidateOf({ id: 0 })]) {
      await refusesAsync(
        musicFetch({ candidate, cache, fetch: fetchImpl }),
        CANDIDATE_INVALID,
        'candidate_invalid',
      );
    }
    await refusesAsync(
      musicFetch({ candidate: candidateOf(), cache, fetch: undefined }),
      FETCH_INVALID,
      'fetch_invalid',
    );
    for (const maxBytes of [0, -1, 1.5, '1024']) {
      await refusesAsync(
        musicFetch({ candidate: candidateOf(), cache, fetch: fetchImpl, maxBytes }),
        BOUND_INVALID,
        'bound_invalid',
      );
    }
    await refusesAsync(musicFetch({ candidate: candidateOf(), cache: null, fetch: fetchImpl }), CACHE_INVALID, 'cache_invalid');
    assert.equal(fetchImpl.calls.length, 0);
  });

  test('a failed, refused or redirected preview is one fixed sentence and keeps nothing', async () => {
    const { root, cache } = cacheFixture();
    const listed = () => {
      try {
        return fs.readdirSync(root).flatMap((entry) => fs.readdirSync(path.join(root, entry)));
      } catch {
        return [];
      }
    };

    await refusesAsync(
      musicFetch({ candidate: candidateOf(), cache, fetch: () => { throw new Error('offline'); } }),
      DOWNLOAD_FAILED,
      'download_failed',
    );
    await refusesAsync(
      musicFetch({ candidate: candidateOf(), cache, fetch: fakeFetch(() => fileResponse(Buffer.from('no'), { status: 404 })) }),
      DOWNLOAD_FAILED,
      'download_failed',
    );
    await refusesAsync(
      musicFetch({ candidate: candidateOf(), cache, fetch: fakeFetch(() => fileResponse(AUDIO, { status: 307 })) }),
      PREVIEW_REDIRECTED,
      'preview_redirected',
    );
    assert.deepEqual(listed(), [], 'a refused preview leaves no entry');
  });

  test('the caller byte bound is enforced before and during the read', async () => {
    const { cache } = cacheFixture();
    const declared = { 'content-length': String(AUDIO.length + 1) };

    await refusesAsync(
      musicFetch({ candidate: candidateOf(), cache, maxBytes: AUDIO.length, fetch: fakeFetch(() => fileResponse(AUDIO, { headers: declared })) }),
      PREVIEW_TOO_LARGE,
      'preview_too_large',
    );
    await refusesAsync(
      musicFetch({ candidate: candidateOf(), cache, maxBytes: AUDIO.length - 1, fetch: fakeFetch(() => fileResponse(AUDIO)) }),
      PREVIEW_TOO_LARGE,
      'preview_too_large',
    );
  });
});

// --- the synthesiser ----------------------------------------------------------------------

/** The parsed WAV of a synth result: its header fields and its interleaved samples. */
function readWav(file) {
  const buffer = fs.readFileSync(file);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const frames = view.getUint32(40, true) / 4;
  return {
    buffer,
    riffSize: view.getUint32(4, true),
    wave: buffer.toString('ascii', 8, 12),
    fmt: buffer.toString('ascii', 12, 16),
    fmtSize: view.getUint32(16, true),
    format: view.getUint16(20, true),
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    byteRate: view.getUint32(28, true),
    blockAlign: view.getUint16(32, true),
    bitsPerSample: view.getUint16(34, true),
    data: buffer.toString('ascii', 36, 40),
    dataSize: view.getUint32(40, true),
    frames,
    view,
    sample(frame, channel) {
      return view.getInt16(44 + (frame * 2 + channel) * 2, true);
    },
  };
}

/** The root-mean-square of the two channels over a frame range, as a fraction of full scale. */
function rms(wav, startFrame, endFrame) {
  let sum = 0;
  let count = 0;
  for (let frame = Math.max(0, startFrame); frame < Math.min(endFrame, wav.frames); frame += 1) {
    for (let channel = 0; channel < 2; channel += 1) {
      const value = wav.sample(frame, channel) / 32768;
      sum += value * value;
      count += 1;
    }
  }
  return count === 0 ? 0 : Math.sqrt(sum / count);
}

const RATE = 48000;

function synthFixture() {
  const { root, cache } = cacheFixture();
  return { root, cache };
}

async function synth(options = {}) {
  const { cache } = synthFixture();
  return musicSynthesize({ cuts: [0.5, 1.5, 2.5], duration: 4, mood: 'major', cache, ...options });
}

describe('musicSynthesize writes a native, deterministic WAV', () => {
  test('the result is a cache entry named by its digest and described by its provenance', async () => {
    const { root, cache } = synthFixture();

    const result = await musicSynthesize({ cuts: [0.5, 1.5], duration: 3, mood: 'minor', cache });

    assert.deepEqual(Object.keys(result).sort(), [
      'cuts',
      'digest',
      'duration',
      'kind',
      'licence',
      'mood',
      'path',
      'seed',
      'source',
      'tempo',
    ]);
    assert.match(result.digest, /^[0-9a-f]{64}$/);
    assert.equal(result.path, path.join(root, result.digest.slice(0, 2), result.digest));
    assert.equal(result.kind, 'audio');
    assert.equal(result.source, 'synth');
    assert.equal(result.licence, 'generated locally');
    assert.equal(result.duration, 3);
    assert.deepEqual(result.cuts, [0.5, 1.5]);
    assert.equal(result.mood, 'minor');
    assert.equal(result.tempo, 120, 'the default tempo is the one the render consumed');
    assert.equal(result.seed, 1, 'the default seed is the one the render consumed');
    const sidecar = JSON.parse(fs.readFileSync(path.join(root, result.digest.slice(0, 2), `${result.digest}.json`), 'utf8'));
    assert.equal(sidecar.source, 'synth');
    assert.equal(sidecar.licence, 'generated locally');
    assert.equal(sidecar.size, fs.statSync(result.path).size);
  });

  test('the entry records the seed, the mood and the tempo that were really rendered with', async () => {
    const defaults = await synth({ cuts: [0.5, 1.5], duration: 3, mood: 'major' });
    assert.equal(defaults.seed, 1);
    assert.equal(defaults.mood, 'major');
    assert.equal(defaults.tempo, 120);

    const explicit = await synth({ cuts: [0.5, 1.5], duration: 3, mood: 'minor', tempo: 96.5, seed: 4294967295 });
    assert.equal(explicit.seed, 4294967295);
    assert.equal(explicit.mood, 'minor');
    assert.equal(explicit.tempo, 96.5);

    const zero = await synth({ seed: 0 });
    assert.equal(zero.seed, 0, 'seed 0 is a seed, not the default');
  });

  test('the same request is the same pinned bytes, so recording the seed changes no audio', async () => {
    const { cache } = synthFixture();

    const asked = await musicSynthesize({ cuts: [0.5, 1.5], duration: 3, mood: 'major', tempo: 96, seed: 7, cache });
    assert.equal(asked.digest, DIGEST_OF_ONE_REQUEST);

    const defaults = await musicSynthesize({ cuts: [0, 2], duration: 4, mood: 'minor', cache });
    assert.equal(defaults.digest, DIGEST_OF_THE_DEFAULT_SEED);
  });

  test('the WAV header is the fixed 48 kHz 16-bit stereo PCM header', async () => {
    const result = await synth({ cuts: [1], duration: 2 });
    const wav = readWav(result.path);

    assert.equal(wav.riffSize, 36 + wav.dataSize);
    assert.equal(wav.wave, 'WAVE');
    assert.equal(wav.fmt, 'fmt ');
    assert.equal(wav.fmtSize, 16);
    assert.equal(wav.format, 1, 'PCM');
    assert.equal(wav.channels, 2, 'stereo');
    assert.equal(wav.sampleRate, 48000);
    assert.equal(wav.byteRate, 48000 * 4);
    assert.equal(wav.blockAlign, 4);
    assert.equal(wav.bitsPerSample, 16);
    assert.equal(wav.data, 'data');
  });

  test('the file holds exactly duration * 48000 frames', async () => {
    for (const duration of [1, 2.5, 4]) {
      const result = await synth({ cuts: [], duration });
      const wav = readWav(result.path);
      assert.equal(wav.frames, duration * RATE);
      assert.equal(wav.dataSize, duration * RATE * 4);
      assert.equal(wav.buffer.length, 44 + duration * RATE * 4);
    }
  });

  test('an accent hit lands on every cut start', async () => {
    const cuts = [0.5, 1.5, 2.5];
    const result = await synth({ cuts, duration: 4 });
    const wav = readWav(result.path);
    const window = Math.round(0.005 * RATE);

    for (const cut of cuts) {
      const at = Math.round(cut * RATE);
      const before = rms(wav, at - window, at);
      const after = rms(wav, at, at + window);
      assert.ok(after > before * 2, `expected an accent at ${cut}s: before=${before}, after=${after}`);
      assert.ok(after > 0.01, `expected audible energy after ${cut}s, got ${after}`);
    }
  });

  test('every segment holds a chord, and the mood changes which one', async () => {
    const cuts = [1, 2, 3];
    const major = await synth({ cuts, duration: 4, mood: 'major' });
    const minor = await synth({ cuts, duration: 4, mood: 'minor' });
    const wav = readWav(major.path);
    const window = Math.round(0.1 * RATE);

    for (const start of [0, 1, 2, 3]) {
      const middle = Math.round((start + 0.5) * RATE);
      assert.ok(rms(wav, middle, middle + window) > 0.02, `expected a chord in the segment at ${start}s`);
    }
    assert.notEqual(major.digest, minor.digest, 'I-V-vi-IV and i-VI-III-VII are different audio');
  });

  test('the master fade-out is min(1.5, duration / 4) of the tail', async () => {
    const result = await synth({ cuts: [5, 10, 15], duration: 20 });
    const wav = readWav(result.path);
    const window = Math.round(0.1 * RATE);
    const middle = rms(wav, Math.round(5.5 * RATE), Math.round(6.5 * RATE));
    const nearEnd = rms(wav, wav.frames - Math.round(0.1 * RATE), wav.frames);
    // 1.6 s before the end a 1.5 s fade is still at full level; a duration / 4 (5 s) fade would
    // already be at 32% there, so this window separates the two rules.
    const beforeFade = rms(wav, Math.round(18.3 * RATE), Math.round(18.4 * RATE));

    assert.ok(nearEnd < middle * 0.2, `expected a faded tail: middle=${middle}, end=${nearEnd}`);
    assert.ok(beforeFade > middle * 0.5, `expected full level before the fade: ${beforeFade} vs ${middle}`);
  });

  test('no sample leaves the 16-bit range and nothing is clipped', async () => {
    const result = await synth({ cuts: [0.5, 1, 1.5, 2], duration: 3, tempo: 240 });
    const wav = readWav(result.path);
    let peak = 0;
    for (let frame = 0; frame < wav.frames; frame += 1) {
      for (let channel = 0; channel < 2; channel += 1) {
        const value = wav.sample(frame, channel);
        assert.ok(value >= -32768 && value <= 32767, `sample out of range at frame ${frame}`);
        peak = Math.max(peak, Math.abs(value));
      }
    }
    assert.ok(peak > 1000, `expected audible audio, peak=${peak}`);
    assert.ok(peak < 32767, `expected no clipping, peak=${peak}`);
  });

  test('the same inputs are byte-identical and a different seed is different audio', async () => {
    const { cache: shared } = synthFixture();
    const options = { cuts: [0.5, 1.5], duration: 3, mood: 'major', tempo: 96, seed: 7, cache: shared };

    const first = await musicSynthesize(options);
    const second = await musicSynthesize(options);
    const other = await musicSynthesize({ ...options, seed: 8 });

    assert.equal(first.digest, second.digest);
    assert.deepEqual(fs.readFileSync(first.path), fs.readFileSync(second.path));
    assert.notEqual(first.digest, other.digest);

    const { cache: fresh } = synthFixture();
    const again = await musicSynthesize({ ...options, cache: fresh });
    assert.equal(again.digest, first.digest, 'the cache root does not change the bytes');
  });

  test('nothing consults Math.random or the clock', async () => {
    const original = Math.random;
    Math.random = () => {
      throw new Error('the synthesizer must not use Math.random');
    };
    try {
      const first = await synth({ seed: 3 });
      const second = await synth({ seed: 3 });
      assert.equal(first.digest, second.digest);
    } finally {
      Math.random = original;
    }
  });

  test('cuts that are not ascending or not inside the duration are refused', async () => {
    const cache = synthFixture().cache;
    for (const cuts of [
      [2, 1],
      [1, 1],
      [-0.5, 1],
      [4],
      [5],
      ['1'],
      [Number.NaN],
      'x',
      null,
    ]) {
      await refusesAsync(musicSynthesize({ cuts, duration: 4, mood: 'major', cache }), CUTS_INVALID, 'cuts_invalid');
    }
  });

  test('the duration, the cut count, the mood, the tempo, the seed and the cache are bounded', async () => {
    const cache = synthFixture().cache;

    for (const duration of [0.5, 0, 601, Number.NaN, '4']) {
      await refusesAsync(
        musicSynthesize({ cuts: [], duration, mood: 'major', cache }),
        DURATION_INVALID,
        'duration_invalid',
      );
    }
    await refusesAsync(
      musicSynthesize({ cuts: Array.from({ length: 65 }, (_, index) => index * 0.05), duration: 4, mood: 'major', cache }),
      CUTS_TOO_MANY,
      'cuts_too_many',
    );
    for (const mood of ['dorian', undefined, 'MAJOR']) {
      await refusesAsync(musicSynthesize({ cuts: [], duration: 4, mood, cache }), MOOD_INVALID, 'mood_invalid');
    }
    for (const tempo of [39, 241, 0, '120']) {
      await refusesAsync(
        musicSynthesize({ cuts: [], duration: 4, mood: 'major', tempo, cache }),
        TEMPO_INVALID,
        'tempo_invalid',
      );
    }
    for (const seed of [-1, 4294967296, 1.5, '7']) {
      await refusesAsync(
        musicSynthesize({ cuts: [], duration: 4, mood: 'major', seed, cache }),
        SEED_INVALID,
        'seed_invalid',
      );
    }
    for (const store of [null, {}, { put: () => 'x' }]) {
      await refusesAsync(
        musicSynthesize({ cuts: [], duration: 4, mood: 'major', cache: store }),
        CACHE_INVALID,
        'cache_invalid',
      );
    }
  });
});
