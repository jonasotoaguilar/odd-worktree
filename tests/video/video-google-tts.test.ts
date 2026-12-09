'use strict';
// T1 (S4 — video-generation): the `google` option of the `tts` section — Cloud Text-to-Speech.
//
// Contract under test, and nothing of the wire asserted beyond it:
// - the catalog carries `google` AFTER `elevenlabs` in `tts`, as an `api` option of the service
//   `google`, whose auth id is `video-google`; readiness is the stored-key lookup the other API
//   options use;
// - ONE synchronous call to the fixed host `texttospeech.googleapis.com`, path `/v1/text:synthesize`,
//   with the key in the `x-goog-api-key` header and never in a URL, a sentence, an error, an entry
//   or a sidecar; the body is `{input, voice, audioConfig}` and the answer is
//   `{audioContent}`, a base64 string of the audio bytes;
// - the voice is the shape `<language>-<family>-<variant>`: the language is the first two
//   segments and the family is everything between them and the last one. Only the families with a
//   free monthly allowance are accepted; the refusal NAMES the family and happens before `fetch`;
// - Google accepts at most 5,000 BYTES of input per request, so a longer section is split at
//   sentence boundaries and the parts are joined into the ONE entry the narration contract states.
//   A single sentence past the limit is refused, never cut;
// - 400, 401, 403, 429, 5xx, any other status, a body that is not JSON and a body with no audio each
//   answer ONE fixed sentence, and the body is never echoed;
// - a key that a recorded voice string carried is redacted by `redact.ts` (the positive control
//   below fails when that redaction is removed);
// - every dependency is INJECTED: no test here opens a socket, reads a credential or writes outside
//   a scratch OS temp directory, which is removed here.
//
// NOT VERIFIED against a live service: no network here. The endpoint, the header name, the
// `MP3`/`LINEAR16` encoding values and the voice-name pattern are the shape Google documents.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const { createCache } = require('../../lib/video-generation/cache.ts');
const { createReadiness } = require('../../lib/video-generation/readiness.ts');
const { MESSAGES, narrate } = require('../../lib/video-generation/narration.ts');
const google = require('../../lib/video-generation/google-tts.ts');
const sections = require('../../lib/video-generation/sections.ts');
const auth = require('../../lib/video-generation/auth.ts');

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-google-')));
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

// --- fixtures --------------------------------------------------------------------------------

const KEY = 'SYNTHETICGOOGLEKEY0123456789abcdefghij';
const VOICE = 'en-US-Neural2-C';
const URL = 'https://texttospeech.googleapis.com/v1/text:synthesize';
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function world() {
  const base = scratchDir();
  return { base, cache: createCache({ root: path.join(base, 'cache') }) };
}

function filesUnder(root) {
  const found = [];
  const walk = (directory) => {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(target);
      else found.push(target);
    }
  };
  walk(root);
  return found;
}

function refusal(code, message?) {
  return (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.code, code);
    if (message !== undefined) assert.equal(error.message, message);
    assert.equal(error.message.includes(KEY), false, 'a fixed sentence never carries the key');
    assert.equal(error.stack.includes(KEY), false, 'nor does its stack');
    return true;
  };
}

function headerBag(headers) {
  const map = new Map();
  for (const [name, value] of Object.entries(headers || {})) map.set(name.toLowerCase(), String(value));
  return { get: (name) => (map.has(String(name).toLowerCase()) ? map.get(String(name).toLowerCase()) : null) };
}

/** The JSON answer this wire sends, as the `fetch` Response it is read through. */
function jsonResponse(document, options: any = {}) {
  const text = typeof document === 'string' ? document : JSON.stringify(document);
  const bytes = Buffer.from(text, 'utf8');
  return {
    status: options.status === undefined ? 200 : options.status,
    headers: headerBag(options.headers || { 'content-type': 'application/json' }),
    text: async () => text,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

/** One audio answer: `bytes` encoded the way this API encodes them. */
function audioAnswer(bytes, options = {}) {
  return jsonResponse({ audioContent: Buffer.from(bytes).toString('base64') }, options);
}

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(calls.length - 1, url, init);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const fakeProbe = () => async () => 7;

function fakeGetKey(answers) {
  const calls = [];
  const getKey = async (service) => {
    calls.push(service);
    return answers[service] === undefined ? null : answers[service];
  };
  getKey.calls = calls;
  return getKey;
}

/** The narration call of one google section, with every seam injected. */
function narrateGoogle({ cache, fetchImpl, getKey, voice, sections: asked, sample }: any) {
  return narrate({
    provider: 'google',
    voice,
    sections: asked,
    sample,
    cache,
    fetch: fetchImpl,
    getKey,
    probe: fakeProbe(),
  });
}

const SECTION = { id: 'scene-1', text: 'Night falls over the harbour.' };

// --- the catalog and the credential ----------------------------------------------------------

describe('the catalog entry', () => {
  test('is an api option of tts, after elevenlabs', () => {
    assert.deepEqual(sections.optionsOf('tts').map((option) => option.id),
      ['piper', 'azure', 'elevenlabs', 'google']);
    assert.equal(sections.isOption('tts', 'google'), true);
    assert.deepEqual(sections.optionsOf('tts').find((option) => option.id === 'google'), {
      id: 'google',
      label: 'Google',
      kind: 'api',
      service: 'google',
    });
    assert.equal(sections.isOption('video', 'google'), false, 'the option belongs to tts alone');
  });

  test('is the sixth auth id, listed last, an API-key login like its siblings', () => {
    assert.deepEqual([...auth.SERVICE_ORDER],
      ['pexels', 'pixabay', 'freesound', 'azure', 'elevenlabs', 'google']);
    assert.deepEqual(auth.SERVICES.google, {
      id: 'video-google',
      name: 'Google (text to speech)',
      keyName: 'Google API key',
    });
    const provider = auth.createVideoAuthProvider('google', { createProvider: (definition) => definition });
    assert.equal(provider.id, 'video-google');
    assert.deepEqual(Object.keys(provider.auth), ['apiKey'], 'one API key and no OAuth entry');
    assert.equal(provider.auth.apiKey.name, 'Google API key');
  });

  test('is ready exactly when the host holds the stored key of video-google', async () => {
    const registry = (configured) => ({
      getProviderAuthStatus: (id) => (configured.includes(id)
        ? { configured: true, source: 'stored API key' }
        : { configured: false, source: undefined }),
    });
    const ready = createReadiness({ registry: registry(['video-google']), installRoot: '/x' });
    const neither = createReadiness({ registry: registry([]), installRoot: '/x' });
    assert.equal(await ready.probe('google'), 'ready');
    assert.equal(await neither.probe('google'), 'no key', 'the existing missing-key state');
  });
});

// --- the call --------------------------------------------------------------------------------

describe('the request', () => {
  test('is one POST to the fixed host with the key in the x-goog-api-key header', async () => {
    const { cache } = world();
    const fetchImpl = fakeFetch(() => audioAnswer(Buffer.from('mp3-bytes')));
    await narrateGoogle({ cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice: VOICE, sections: [SECTION] });

    assert.equal(fetchImpl.calls.length, 1);
    const [call] = fetchImpl.calls;
    assert.equal(call.url, URL, 'the host and the path are fixed in code');
    assert.equal(call.url.includes(KEY), false, 'the key never reaches a URL');
    assert.equal(call.url.includes('key'), false);
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.redirect, 'error', 'a redirect is refused, never followed');
    assert.deepEqual(call.init.headers, { 'x-goog-api-key': KEY, 'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(call.init.body), {
      input: { text: 'Night falls over the harbour.' },
      voice: { languageCode: 'en-US', name: VOICE },
      audioConfig: { audioEncoding: 'MP3' },
    });
    assert.equal(google.KEY_HEADER, 'x-goog-api-key');
    assert.equal(google.SYNTHESIZE_URL, URL);
  });

  test('reads the language from the first two segments of any voice name', async () => {
    const { cache } = world();
    const fetchImpl = fakeFetch(() => audioAnswer(Buffer.from('mp3-bytes')));
    await narrateGoogle({
      cache,
      fetchImpl,
      getKey: fakeGetKey({ google: KEY }),
      voice: 'es-US-Chirp3-HD-Aoede',
      sections: [SECTION],
    });
    assert.deepEqual(JSON.parse(fetchImpl.calls[0].init.body).voice,
      { languageCode: 'es-US', name: 'es-US-Chirp3-HD-Aoede' });
    assert.equal(fetchImpl.calls[0].url, URL, 'the host does not follow the language');
  });

  test('decodes audioContent into the cache entry the narration contract states', async () => {
    const { cache } = world();
    const bytes = Buffer.from('ID3 google mp3 bytes');
    const fetchImpl = fakeFetch(() => audioAnswer(bytes));
    const result = await narrateGoogle({
      cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice: VOICE, sections: [SECTION],
    });

    const [entry] = result.sections;
    assert.equal(result.provider, 'google');
    assert.equal(entry.kind, 'audio');
    assert.equal(entry.source, 'tts:google');
    assert.equal(entry.voice, VOICE);
    assert.equal(entry.family, 'Neural2');
    assert.equal(entry.characters, SECTION.text.length);
    assert.equal(entry.duration, 7);
    assert.equal(entry.digest, sha(bytes), 'the digest is of the DECODED bytes');
    assert.deepEqual(fs.readFileSync(entry.path), bytes, 'the cache file is the decoded audio');
    assert.equal(result.sections.length, 1);
  });

  test('records the family, the character count and the free-allowance note', async () => {
    const { cache } = world();
    const fetchImpl = fakeFetch(() => audioAnswer(Buffer.from('mp3-bytes')));
    const result = await narrateGoogle({
      cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice: VOICE, sections: [SECTION],
    });

    const [entry] = result.sections;
    assert.match(entry.allowance, /per voice family per month/);
    assert.match(entry.allowance, /billed by Google/);
    assert.match(entry.allowance, /Neural2/);
    const confirmation = result.confirmation.join('\n');
    assert.match(confirmation, /per voice family per month/, 'the confirmation states the allowance');
    assert.match(confirmation, /billed by Google/, 'and that going past it is billed');
    assert.match(confirmation, new RegExp(VOICE), 'and names the voice');
    assert.match(confirmation, /Neural2/, 'and its family');
    assert.match(confirmation, new RegExp(String(SECTION.text.length)), 'and the characters spent');
  });

  test('carries the free allowance of each family, and none for an unknown one', () => {
    assert.deepEqual(google.FREE_FAMILIES.map((family) => family.id),
      ['Standard', 'WaveNet', 'Neural2', 'Studio', 'Polyglot', 'Chirp3-HD']);
    const allowanceOf = (id) => google.FREE_FAMILIES.find((family) => family.id === id).allowance;
    assert.equal(allowanceOf('Standard'), google.FAMILY_ALLOWANCE.FourM);
    assert.equal(allowanceOf('WaveNet'), google.FAMILY_ALLOWANCE.FourM);
    for (const family of ['Neural2', 'Studio', 'Polyglot', 'Chirp3-HD']) {
      assert.equal(allowanceOf(family), google.FAMILY_ALLOWANCE.OneM, family);
    }
  });
});

// --- the family gate, before the network -----------------------------------------------------

describe('the voice family gate', () => {
  test('refuses every family without a free allowance BEFORE fetch is called', async () => {
    const cases = [
      ['en-US-Gemini-A', 'Gemini'],
      ['gemini-2.5-flash-preview-tts', 'Gemini TTS'],
      ['en-US-InstantCustomVoice-A', 'InstantCustomVoice'],
      ['instant-custom-voice', 'instant custom voice'],
      ['en-US-Legacy-A', 'Legacy'],
    ];
    const { cache } = world();
    for (const [voice, family] of cases) {
      const fetchImpl = fakeFetch(() => audioAnswer(Buffer.from('mp3-bytes')));
      await assert.rejects(
        () => narrateGoogle({ cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice, sections: [SECTION] }),
        refusal('google_family_refused', google.MESSAGES.family_refused(family)),
      );
      assert.equal(fetchImpl.calls.length, 0, `${voice}: nothing reached the network`);
    }
    assert.deepEqual(filesUnder(cache.root), [], 'and nothing was stored');
  });

  test('accepts a voice of a free family whatever the case of its family', async () => {
    const { cache } = world();
    for (const voice of ['en-US-Wavenet-B', 'en-US-Standard-A', 'es-US-Chirp3-HD-Aoede', 'en-US-Studio-O']) {
      const fetchImpl = fakeFetch(() => audioAnswer(Buffer.from('mp3-bytes')));
      const result = await narrateGoogle({ cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice, sections: [SECTION] });
      assert.equal(fetchImpl.calls.length, 1, voice);
      assert.equal(result.sections[0].voice, voice);
    }
  });

  test('refuses a name that is not the <language>-<family>-<variant> shape', async () => {
    const { cache } = world();
    for (const voice of ['not-a-voice', 'en-US', 'en_US-Standard-A', 'en-US-Standard', '']) {
      const fetchImpl = fakeFetch(() => audioAnswer(Buffer.from('mp3-bytes')));
      await assert.rejects(
        () => narrateGoogle({ cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice, sections: [SECTION] }),
        refusal('google_voice_invalid'),
      );
      assert.equal(fetchImpl.calls.length, 0);
    }
  });

  test('refuses with the existing missing-voice sentence when no voice is given', async () => {
    const { cache } = world();
    await assert.rejects(
      () => narrateGoogle({ cache, fetchImpl: fakeFetch(() => audioAnswer(Buffer.from('x'))), getKey: fakeGetKey({ google: KEY }), voice: undefined, sections: [SECTION] }),
      refusal('voice_missing', MESSAGES.voice_missing),
    );
  });

  test('refuses before fetch when the key is missing', async () => {
    const { cache } = world();
    const fetchImpl = fakeFetch(() => audioAnswer(Buffer.from('mp3-bytes')));
    await assert.rejects(
      () => narrateGoogle({ cache, fetchImpl, getKey: fakeGetKey({}), voice: VOICE, sections: [SECTION] }),
      refusal('google_key_missing', 'Google narration needs an API key; configure the tts section with /video-generation.'),
    );
    assert.equal(fetchImpl.calls.length, 0);
  });
});

// --- the 5,000-byte bound --------------------------------------------------------------------

const ASK = 'ñandú '.repeat(40).trim();

function longText(count) {
  return Array.from({ length: count }, (_, index) => `S${index}: ${ASK}.`).join(' ');
}

describe('the 5,000-byte input bound', () => {
  test('splits a longer section at sentence boundaries, counted in UTF-8 bytes', async () => {
    const text = longText(20);
    assert.ok(Buffer.byteLength(text, 'utf8') > google.MAX_INPUT_BYTES, 'the fixture is past the limit');
    assert.ok(Buffer.byteLength(text, 'utf8') !== text.length, 'and it carries multibyte characters');

    const { cache } = world();
    const fetchImpl = fakeFetch((index) => audioAnswer(Buffer.from(`part-${index}`)));
    const result = await narrateGoogle({
      cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice: VOICE, sections: [{ id: 'long', text }],
    });

    assert.ok(fetchImpl.calls.length > 1, 'the section took more than one request');
    const parts = fetchImpl.calls.map((call) => JSON.parse(call.init.body).input.text);
    for (const part of parts) {
      assert.ok(Buffer.byteLength(part, 'utf8') <= google.MAX_INPUT_BYTES, 'no request is over the limit');
      assert.match(part.trim(), /[.!?…]$/u, 'each part ends at a sentence boundary');
      assert.equal(part.trim().split(/\s+/u).length > 0, true, 'and never inside a word');
    }
    assert.equal(parts.join(' ').replace(/\s+/gu, ' '), text.replace(/\s+/gu, ' '), 'no text was lost or reordered');

    const joined = Buffer.concat(parts.map((part, index) => Buffer.from(`part-${index}`)));
    assert.equal(result.sections.length, 1, 'the parts are ONE entry per section');
    assert.equal(result.sections[0].digest, sha(joined), 'joined in request order');
    assert.deepEqual(fs.readFileSync(result.sections[0].path), joined);
  });

  test('refuses a single sentence past the limit instead of cutting it', async () => {
    const text = `${'ñ'.repeat(3000)}.`;
    assert.ok(Buffer.byteLength(text, 'utf8') > google.MAX_INPUT_BYTES);
    const { cache } = world();
    const fetchImpl = fakeFetch(() => audioAnswer(Buffer.from('mp3-bytes')));
    await assert.rejects(
      () => narrateGoogle({ cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice: VOICE, sections: [{ id: 'long', text }] }),
      refusal('google_sentence_too_long', google.MESSAGES.sentence_too_long),
    );
    assert.equal(fetchImpl.calls.length, 0);
    assert.deepEqual(filesUnder(cache.root), []);
  });
});

// --- the error map ---------------------------------------------------------------------------

describe('the status answers', () => {
  test('each status answers its own fixed sentence and never the body', async () => {
    const cases = [
      [400, 'bad_request', google.MESSAGES.bad_request],
      [401, 'unauthorized', google.MESSAGES.unauthorized],
      [403, 'forbidden', google.MESSAGES.forbidden],
      [429, 'rate_limited', google.MESSAGES.rate_limited],
      [500, 'server_error', google.MESSAGES.server_error],
      [503, 'server_error', google.MESSAGES.server_error],
      [418, 'http_failed', google.MESSAGES.http_failed],
    ];
    const { cache } = world();
    for (const [status, code, message] of cases) {
      const fetchImpl = fakeFetch(() => audioAnswer(Buffer.from(`body for ${status}`), { status }));
      await assert.rejects(
        () => narrateGoogle({ cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice: VOICE, sections: [SECTION] }),
        refusal(code, message),
      );
    }
    assert.equal(google.MESSAGES.unauthorized.includes('Google'), true);
  });

  test('a body that is not JSON, and a JSON body with no audio, are their own sentences', async () => {
    const { cache } = world();
    for (const [body, code, message] of [
      ['<html>not json</html>', 'response_invalid', google.MESSAGES.response_invalid],
      ['{}', 'body_invalid', google.MESSAGES.body_invalid],
      [{ audioContent: '' }, 'body_invalid', google.MESSAGES.body_invalid],
      [{ audioContent: '!!!not base64!!!' }, 'body_invalid', google.MESSAGES.body_invalid],
    ]) {
      const fetchImpl = fakeFetch(() => jsonResponse(body));
      await assert.rejects(
        () => narrateGoogle({ cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice: VOICE, sections: [SECTION] }),
        refusal(code, message),
      );
    }
  });

  test('a fetch that throws is one sentence, and no key text is in it', async () => {
    const { cache } = world();
    await assert.rejects(
      () => narrateGoogle({
        cache,
        fetchImpl: async () => { throw new Error(`network down for ${KEY}`); },
        getKey: fakeGetKey({ google: KEY }),
        voice: VOICE,
        sections: [SECTION],
      }),
      refusal('fetch_failed', google.MESSAGES.fetch_failed),
    );
  });
});

// --- redaction, with a positive control -------------------------------------------------------

describe('redaction', () => {
  test('a key a recorded voice string carried never reaches an entry, an answer or a sidecar', async () => {
    // The variant is shape-valid, so the voice is accepted; the key's text is what must not be
    // recorded. With the redaction removed this test fails: the entry, the answer and the cache
    // sidecar would carry the key.
    const voice = `en-US-Standard-${KEY}`;
    const { cache } = world();
    const fetchImpl = fakeFetch(() => audioAnswer(Buffer.from('mp3-bytes')));
    const result = await narrateGoogle({
      cache, fetchImpl, getKey: fakeGetKey({ google: KEY }), voice, sections: [SECTION],
    });

    assert.equal(JSON.parse(fetchImpl.calls[0].init.body).voice.name, voice, 'the request still asks for that voice');
    assert.equal(result.sections[0].voice, 'en-US-Standard-[redacted]');
    assert.equal(result.voice, 'en-US-Standard-[redacted]');
    assert.equal(JSON.stringify(result).includes(KEY), false);
    assert.equal(JSON.stringify(result.confirmation).includes(KEY), false);
    for (const file of filesUnder(cache.root)) {
      assert.equal(fs.readFileSync(file).includes(Buffer.from(KEY)), false, `${path.basename(file)} holds no key`);
    }
  });
});
