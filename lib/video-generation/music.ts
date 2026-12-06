'use strict';
// T4 (S4, S6 — video-generation): the two music sources of `video_assets`, `music_search` and
// `music_synthesize`.
//
// SOURCE ONE — `musicSearch`: royalty-free search through the OFFICIAL Freesound API.
// One request: `GET https://freesound.org/apiv2/search/text/` with the query, the fixed field list,
// a page size bounded 1..20 and an optional `filter=duration:[min TO max]`. The key travels in the
// `Authorization: Token <key>` HEADER on every request and in no URL, result, recorded source or
// sentence: this module formats no key into anything it throws, returns or keeps. The key itself is
// awaited from the INJECTED `getKey(service)`, which the caller wires to `auth.serviceKey`, so a
// test needs no host and no credential. Redirects are refused by `fetch` itself
// (`redirect: 'error'`) and again by status; the answer is read once, bounded before and after.
//
// A candidate is `{id, title, duration, author, pageUrl, previewUrl, licence, licenceUrl,
// attribution}`, built ONLY from a payload this module trusts field by field: a sound with no
// positive integer id, no name, no author, no finite duration, no `previews['preview-hq-mp3']`
// link on an `https:` URL of a PINNED host, no `https:` Freesound page, or no ACCEPTED licence is
// dropped and never offered. Hosts are pinned exactly (`freesound.org`, `cdn.freesound.org`), no
// other host and no non-default port is accepted, and the candidates are sorted deterministically
// by title then by id so the order never depends on the order a response happened to arrive in.
//
// THE LICENCE GATE: the output of this slice may be published, so the licence is classified from
// its OWN URL and never from a label a caller supplies. CC0 and CC BY are ACCEPTED; every
// NonCommercial licence, every NoDerivatives and ShareAlike licence, `Sampling+` and every licence
// this module does not recognise (including an empty or foreign URL) is REFUSED, and the candidate
// is dropped. A CC BY candidate carries the attribution text its licence requires; CC0 needs none.
//
// SOURCE TWO — `musicSynthesize`: a NATIVE, PURE-JS synthesizer with no binary, no key, no
// `minicut`, no Python and no network. It writes its own 48 kHz 16-bit stereo PCM WAV:
// - one chord per SEGMENT, the segments being the spans between consecutive cut times (the first
//   span is 0..cuts[0] and the last ends at `duration`);
// - the progression by segment index — major I-V-vi-IV, minor i-VI-III-VII — over a fixed key, one
//   triad per segment, so `mood` decides the harmony and nothing else does;
// - an ACCENT hit on every cut start: a low-passed noise burst whose length is one beat at `tempo`
//   (capped at half a second) and whose decay is a sixth of that beat, so `tempo` is audible;
// - a soft attack and release INSIDE every segment, so a chord joins the next without a click and
//   the accent covers the join;
// - a master fade-out of `min(1.5, duration/4)` seconds at the tail;
// - a SEEDED PRNG (mulberry32, one stream per channel) that is the only source of noise: never
//   `Math.random`, never the clock, never a file, so the same inputs are byte-identical bytes and
//   therefore the same SHA-256 (S6), and a different seed is different audio. The WAV header
//   carries no timestamp.
//
// The bounds: `duration` 1..600 s (which is also the sample-count bound: the frame count is
// `round(duration * 48000)` and nothing here reads a number of samples from anywhere else), at most
// 64 cuts, and cuts that must be finite numbers ascending inside `0..duration`. A refused input
// writes nothing.
//
// STORAGE IS THE CALLER'S: both functions take the cache of T14 as an injected parameter and name
// no location. `musicSynthesize` stores the WAV with `cache.put` and answers the digest and the
// verified path, with the seed, the mood and the tempo the render CONSUMED — the defaults included —
// so the request can be repeated from the entry alone. `musicFetch` stores a download in the same
// cache and answers its provenance. A
// candidate that already carries the digest an earlier run recorded goes through `cache.ensure`, so
// a missing or damaged file is fetched again and checked against that digest before it is served;
// a first download has no digest to ask the cache for, so the preview is fetched once, bounded by
// the caller's byte cap, hashed by `cache.put` and resolved — the same content-addressed entry.
//
// Every child-free dependency is injected (`getKey`, `fetch`, `cache`), no test reaches the
// network, and every refusal is one fixed sentence per code through `WorkspaceError`.
//
// NOT VERIFIED: this module was written against the published Freesound API contract and has never
// been run against the live service — no network was available while it was built, so the shape of
// `results[].previews['preview-hq-mp3']`, the field list and the licence URLs are as documented, not
// as observed. `musicSynthesize` needs no service at all.

const { WorkspaceError } = require('./errors.ts');
const redact = require('./redact.ts');

// ONE fixed sentence per refusal. Nothing from a URL, a response, a payload or a key is formatted
// in, and no path of a caller is ever part of an answer.
const MESSAGES = Object.freeze({
  search_invalid: 'A music search needs a query.',
  limit_invalid: 'A music search limit must be a whole number from 1 to 20.',
  duration_bounds_invalid: 'The music duration bounds must be seconds, with a minimum not above the maximum.',
  key_missing: 'No Freesound API key is configured; configure it with /video-generation.',
  key_rejected: 'The Freesound API key was rejected.',
  search_failed: 'The music search could not reach Freesound.',
  service_refused: 'Freesound refused the music search.',
  search_redirected: 'The music search was answered with a redirect; nothing was fetched.',
  response_too_large: 'Freesound answered with more data than this client reads.',
  malformed_response: 'Freesound answered with data this client does not accept.',
  candidate_invalid: 'A music candidate needs an identifier, a duration, a preview URL and its licence.',
  licence_refused: 'Refused: that music licence does not allow the track to be published.',
  attribution_missing: 'A CC-BY music candidate needs its attribution text.',
  scheme_refused: 'Refused: that music preview is not an https URL.',
  host_refused: 'Refused: that music preview is not on a Freesound host.',
  fetch_invalid: 'A music search or download needs a fetch function.',
  bound_invalid: 'The download bound must be a positive whole number of bytes.',
  download_failed: 'The music preview could not be fetched.',
  preview_redirected: 'The music preview answered with a redirect; nothing was kept.',
  preview_too_large: 'The music preview is larger than the caller allows, so nothing was kept.',
  cache_invalid: 'The music needs a cache to store the audio.',
  cuts_invalid: 'The cuts must be an ascending list of seconds inside the duration.',
  cuts_too_many: 'A synth music bed accepts at most 64 cuts.',
  duration_invalid: 'The music duration must be between 1 and 600 seconds.',
  mood_invalid: 'The music mood must be major or minor.',
  tempo_invalid: 'The music tempo must be between 40 and 240 beats per minute.',
  seed_invalid: 'The music seed must be a whole number from 0 to 4294967295.',
});

function refuse(code) {
  return new WorkspaceError(code, MESSAGES[code]);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// --- the Freesound search -----------------------------------------------------------------

const SEARCH_ENDPOINT = 'https://freesound.org/apiv2/search/text/';
// The one field list this client asks for. `tags` is read for nothing here: the candidate shape
// below is the contract this slice offers, and a field nobody carries is a field nobody may depend
// on.
const SEARCH_FIELDS = 'id,name,duration,license,previews,url,username,tags';
// The preview this slice downloads: the high-quality MP3 of the official payload.
const PREVIEW_FIELD = 'preview-hq-mp3';
// A page is at most the API's own small page; the search is a picker, not a catalogue dump.
const MIN_LIMIT = 1;
const MAX_LIMIT = 20;
const DEFAULT_LIMIT = 10;
// The search answer is a page of metadata: anything past this is not one.
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

// The two hosts a music URL may name, exactly. A subdomain, another host or a non-default port is
// not one of them.
const FREESOUND_HOSTS = Object.freeze(['freesound.org', 'cdn.freesound.org']);
// The only host a licence page may name.
const LICENCE_HOST = 'creativecommons.org';
// The licence URL paths this slice accepts. Everything else — NonCommercial, NoDerivatives,
// ShareAlike, `Sampling+`, an unknown path, another host — is refused, because a published video
// cannot carry a track those licences do not allow.
const LICENCE_PATHS = Object.freeze({
  cc0: /^\/publicdomain\/zero\/1\.0$/,
  by: /^\/licenses\/by\/([0-9]+\.[0-9]+)$/,
});

// The licence a search or a fetch accepts, and nothing else: the closed set the gate above leaves.
const ACCEPTED_LICENCES = Object.freeze(new Set(['CC0', 'CC-BY']));

function checkedQuery(query) {
  if (!isNonblankString(query)) throw refuse('search_invalid');
  return query.trim();
}

function checkedLimit(limit) {
  if (limit === undefined || limit === null) return DEFAULT_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < MIN_LIMIT || limit > MAX_LIMIT) throw refuse('limit_invalid');
  return limit;
}

// How a number is written into a Freesound filter: no exponent and no trailing zeros.
function num(value) {
  return String(Number(value.toFixed(3)));
}

// The duration bounds, as the one `filter` value the API reads. Both bounds are optional, and a
// bound that is not a number of seconds is refused rather than silently dropped.
function durationFilter(bounds) {
  const min = bounds.minDuration === undefined ? null : bounds.minDuration;
  const max = bounds.maxDuration === undefined ? null : bounds.maxDuration;
  if (min !== null && (!isNumber(min) || min < 0)) throw refuse('duration_bounds_invalid');
  if (max !== null && (!isNumber(max) || max <= 0)) throw refuse('duration_bounds_invalid');
  if (min !== null && max !== null && min > max) throw refuse('duration_bounds_invalid');
  if (min === null && max === null) return null;
  if (min === null) return `duration:[* TO ${num(max)}]`;
  if (max === null) return `duration:[${num(min)} TO *]`;
  return `duration:[${num(min)} TO ${num(max)}]`;
}

// The URL of one search. The key is deliberately absent from it: this function cannot add a
// credential even by accident.
function searchUrl(query, limit, bounds) {
  const url = new URL(SEARCH_ENDPOINT);
  url.searchParams.set('query', query);
  url.searchParams.set('fields', SEARCH_FIELDS);
  url.searchParams.set('page_size', String(limit));
  const filter = durationFilter(bounds);
  if (filter !== null) url.searchParams.set('filter', filter);
  return url.href;
}

// An `https:` URL on one of the pinned hosts, with no credential and no non-default port, or null.
function pinnedUrl(value) {
  let parsed = null;
  try {
    parsed = new URL(typeof value === 'string' ? value : '');
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.port !== '') return null;
  if (!FREESOUND_HOSTS.includes(parsed.hostname.toLowerCase())) return null;
  return parsed.href;
}

// The licence a licence URL states, or null when this slice does not accept it. The URL is the
// truth: a label a caller passes is never trusted over this classification.
function classifyLicence(licenseUrl) {
  let parsed = null;
  try {
    parsed = new URL(typeof licenseUrl === 'string' ? licenseUrl : '');
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.hostname.toLowerCase() !== LICENCE_HOST) return null;
  const pathname = parsed.pathname.toLowerCase().replace(/\/+$/, '');
  if (LICENCE_PATHS.cc0.test(pathname)) {
    return { licence: 'CC0', url: parsed.href, version: null, attributionRequired: false };
  }
  const by = LICENCE_PATHS.by.exec(pathname);
  if (by) return { licence: 'CC-BY', url: parsed.href, version: by[1], attributionRequired: true };
  return null;
}

// The attribution text a CC BY track must carry, built once and returned with the candidate. It
// names the work, its author, the licence with its version and the licence URL.
function attributionOf(title, author, licence) {
  return `"${title}" by ${author} is licensed under CC BY ${licence.version}: ${licence.url}`;
}

// One candidate of a payload this module trusts field by field, or null when the sound is not one
// this slice may offer.
function candidateOf(item) {
  if (!isObject(item)) return null;
  if (!Number.isSafeInteger(item.id) || item.id <= 0) return null;
  if (!isNonblankString(item.name)) return null;
  if (!isNumber(item.duration) || item.duration < 0) return null;
  if (!isNonblankString(item.username)) return null;
  const pageUrl = pinnedUrl(item.url);
  if (pageUrl === null) return null;
  const previews = isObject(item.previews) ? item.previews : {};
  const previewUrl = pinnedUrl(previews[PREVIEW_FIELD]);
  if (previewUrl === null) return null;
  const licence = classifyLicence(item.license);
  if (licence === null || !ACCEPTED_LICENCES.has(licence.licence)) return null;

  const title = item.name.trim();
  const author = item.username.trim();
  return {
    id: item.id,
    title,
    duration: item.duration,
    author,
    pageUrl,
    previewUrl,
    licence: licence.licence,
    licenceUrl: licence.url,
    attribution: licence.attributionRequired ? attributionOf(title, author, licence) : null,
  };
}

// The candidates of one payload, in the one order this slice reports: by title, then by id. Two
// runs over the same sounds answer the same order whatever order the response listed them in.
function candidatesOf(results) {
  const candidates = [];
  for (const item of results) {
    const candidate = candidateOf(item);
    if (candidate !== null) candidates.push(candidate);
  }
  return candidates.sort((left, right) => {
    if (left.title !== right.title) return left.title < right.title ? -1 : 1;
    return left.id - right.id;
  });
}

function discard(response) {
  try {
    const cancel = response && response.body && response.body.cancel;
    if (typeof cancel !== 'function') return;
    const settled = cancel.call(response.body);
    if (settled && typeof settled.then === 'function') settled.then(() => undefined, () => undefined);
  } catch {
    // A refused answer is already decided.
  }
}

function declaredLength(response) {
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

// The key of one search: awaited from the injected resolver for `freesound` only. A resolver that
// is missing, throws or answers nothing usable is no key at all, and nothing about its failure —
// which may quote what was stored — is repeated.
async function searchKey(getKey) {
  if (typeof getKey !== 'function') throw refuse('key_missing');
  let answer;
  try {
    answer = await getKey('freesound');
  } catch {
    throw refuse('key_missing');
  }
  if (!isNonblankString(answer)) throw refuse('key_missing');
  return answer.trim();
}

// The one request of a search, and the payload it answers. The key goes into the header and
// nowhere else; the answer is checked before it is read and bounded while it is read.
async function searchPayload(fetchImpl, url, key) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Token ${key}`, Accept: 'application/json' },
      redirect: 'error',
    });
  } catch {
    throw refuse('search_failed');
  }
  if (!isObject(response)) throw refuse('malformed_response');
  const status = Number.isInteger(response.status) ? response.status : 0;
  if (response.redirected === true || (status >= 300 && status < 400)) {
    discard(response);
    throw refuse('search_redirected');
  }
  if (status === 401 || status === 403) {
    discard(response);
    throw refuse('key_rejected');
  }
  if (status < 200 || status > 299) {
    discard(response);
    throw refuse('service_refused');
  }
  const declared = declaredLength(response);
  if (declared !== null && declared > MAX_RESPONSE_BYTES) {
    discard(response);
    throw refuse('response_too_large');
  }

  let text;
  try {
    text = await response.text();
  } catch {
    throw refuse('malformed_response');
  }
  if (typeof text !== 'string') throw refuse('malformed_response');
  if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) throw refuse('response_too_large');
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw refuse('malformed_response');
  }
  if (!isObject(payload) || !Array.isArray(payload.results)) throw refuse('malformed_response');
  return payload;
}

// `musicSearch({query, minDuration, maxDuration, limit, getKey, fetch})` — the candidates of one
// Freesound search, with the licence gate above applied and nothing else invented. NOT VERIFIED
// against the live service: see the header.
type MusicSearchSeam = {
  query?: any;
  minDuration?: any;
  maxDuration?: any;
  limit?: any;
  getKey?: (service: any) => Promise<any>;
  fetch?: (url: string, request?: any) => Promise<any>;
};

async function musicSearch({
  query,
  minDuration,
  maxDuration,
  limit,
  getKey,
  fetch: fetchImpl,
}: MusicSearchSeam = {}) {
  const text = checkedQuery(query);
  const pageSize = checkedLimit(limit);
  const bounds = { minDuration, maxDuration };
  const url = searchUrl(text, pageSize, bounds);
  if (typeof fetchImpl !== 'function') throw refuse('fetch_invalid');
  const key = await searchKey(getKey);
  const payload = await searchPayload(fetchImpl, url, key);
  // Nothing an upstream answer contributes leaves this function unredacted. The key travels in the
  // Authorization header and in no URL, so an echo of it in a title, an author or a licence URL is
  // exactly the case to catch. A projected URL that changed under redaction is dropped, because it
  // can no longer be fetched.
  const forms = redact.secretForms(key);
  const safe = [];
  for (const candidate of candidatesOf(payload.results)) {
    const projected = redact.redactValue(candidate, forms);
    if (redact.changed(candidate, projected, ['pageUrl', 'previewUrl'])) continue;
    safe.push(projected);
  }
  return { candidates: safe };
}

// --- the one download ---------------------------------------------------------------------

// The byte cap of one preview when the caller names none: a music preview is a few megabytes.
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;

function checkedBound(maxBytes) {
  if (maxBytes === undefined || maxBytes === null) return DEFAULT_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw refuse('bound_invalid');
  return maxBytes;
}

function checkedCache(cache) {
  if (!isObject(cache) || typeof cache.put !== 'function' || typeof cache.resolve !== 'function') {
    throw refuse('cache_invalid');
  }
  return cache;
}

// The preview of one candidate, pinned to `https:` on a Freesound host before anything is fetched.
function checkedPreview(previewUrl) {
  let parsed = null;
  try {
    parsed = new URL(typeof previewUrl === 'string' ? previewUrl : '');
  } catch {
    throw refuse('scheme_refused');
  }
  if (parsed.protocol !== 'https:') throw refuse('scheme_refused');
  if (parsed.username !== '' || parsed.password !== '') throw refuse('scheme_refused');
  if (parsed.port !== '' || !FREESOUND_HOSTS.includes(parsed.hostname.toLowerCase())) {
    throw refuse('host_refused');
  }
  return parsed.href;
}

// One candidate, re-checked at the boundary: the licence is classified from the licence URL it
// carries (never from its label), a refused licence never reaches a fetch, and a CC BY candidate
// without its attribution text is not downloaded, because the beat could not be credited.
function checkedCandidate(candidate) {
  if (!isObject(candidate)) throw refuse('candidate_invalid');
  if (!Number.isSafeInteger(candidate.id) || candidate.id <= 0) throw refuse('candidate_invalid');
  if (!isNumber(candidate.duration) || candidate.duration < 0) throw refuse('candidate_invalid');
  const previewUrl = checkedPreview(candidate.previewUrl);
  const licence = classifyLicence(candidate.licenceUrl);
  if (licence === null || licence.licence !== candidate.licence || !ACCEPTED_LICENCES.has(licence.licence)) {
    throw refuse('licence_refused');
  }
  let attribution = null;
  if (isNonblankString(candidate.attribution)) attribution = candidate.attribution.trim();
  else if (licence.attributionRequired) throw refuse('attribution_missing');
  const digest = typeof candidate.digest === 'string' && candidate.digest !== '' ? candidate.digest : null;
  return { previewUrl, licence: licence.licence, licenceUrl: licence.url, attribution, duration: candidate.duration, digest };
}

// The preview bytes, fetched ONCE through the injected fetch and bounded by the caller's cap before
// the read is asked for and again after it: a declared length past the cap is refused before a byte
// is read, and a body past it is not kept.
async function previewBytes(fetchImpl, previewUrl, bound) {
  let response;
  try {
    response = await fetchImpl(previewUrl, { method: 'GET', redirect: 'error' });
  } catch {
    throw refuse('download_failed');
  }
  if (!isObject(response)) throw refuse('download_failed');
  const status = Number.isInteger(response.status) ? response.status : 0;
  if (response.redirected === true || (status >= 300 && status < 400)) {
    discard(response);
    throw refuse('preview_redirected');
  }
  if (status < 200 || status > 299) {
    discard(response);
    throw refuse('download_failed');
  }
  const declared = declaredLength(response);
  if (declared !== null && declared > bound) {
    discard(response);
    throw refuse('preview_too_large');
  }
  let body;
  try {
    body = await response.arrayBuffer();
  } catch {
    throw refuse('download_failed');
  }
  let bytes;
  try {
    bytes = Buffer.from(body);
  } catch {
    throw refuse('download_failed');
  }
  if (bytes.length === 0) throw refuse('download_failed');
  if (bytes.length > bound) throw refuse('preview_too_large');
  return bytes;
}

function fetchResult({ digest, file, checked, author }) {
  return {
    digest,
    path: file,
    kind: 'audio',
    source: checked.previewUrl,
    licence: checked.licence,
    licenceUrl: checked.licenceUrl,
    author,
    attribution: checked.attribution,
    duration: checked.duration,
  };
}

// `musicFetch({candidate, cache, fetch, maxBytes})` — the one preview of one candidate, stored by
// its digest in the caller's cache, with the provenance the assets manifest records.
type MusicFetchSeam = {
  candidate?: any;
  cache?: { ensure: (...args: any[]) => any; resolve: (...args: any[]) => any };
  fetch?: (url: string, request?: any) => Promise<any>;
  maxBytes?: any;
};

async function musicFetch({ candidate, cache, fetch: fetchImpl, maxBytes }: MusicFetchSeam = {}) {
  const checked = checkedCandidate(candidate);
  const store = checkedCache(cache);
  const bound = checkedBound(maxBytes);
  if (typeof fetchImpl !== 'function') throw refuse('fetch_invalid');

  const author = isNonblankString(candidate.author) ? candidate.author.trim() : null;
  if (checked.digest !== null) {
    // A digest an earlier run recorded: the cache answers a verified entry at once, or fetches the
    // source again and refuses bytes that are not that digest.
    const file = await store.ensure({
      digest: checked.digest,
      source: checked.previewUrl,
      size: bound,
      fetch: fetchImpl,
      licence: checked.licence,
    });
    return fetchResult({ digest: checked.digest, file, checked, author });
  }

  const bytes = await previewBytes(fetchImpl, checked.previewUrl, bound);
  const digest = await store.put({ bytes, source: checked.previewUrl, licence: checked.licence });
  const file = await store.resolve(digest);
  return fetchResult({ digest, file, checked, author });
}

// --- the synthesizer ----------------------------------------------------------------------

const SAMPLE_RATE = 48000;
const CHANNELS = 2;
const BITS_PER_SAMPLE = 16;
const BYTES_PER_SAMPLE = BITS_PER_SAMPLE / 8;
const BYTES_PER_FRAME = CHANNELS * BYTES_PER_SAMPLE;
const WAV_HEADER_BYTES = 44;
const PCM_FORMAT = 1;

const MIN_DURATION = 1;
const MAX_DURATION = 600;
const MAX_CUTS = 64;
const DEFAULT_TEMPO = 120;
const MIN_TEMPO = 40;
const MAX_TEMPO = 240;
const DEFAULT_SEED = 1;
const MAX_SEED = 0xffffffff;

// The envelope of one chord, in seconds: an attack that never clicks and a release that hands over
// to the next segment.
const ATTACK_SECONDS = 0.03;
const RELEASE_SECONDS = 0.06;
// The level of the pad (a three-note triad) and of the accent, chosen so the sum can never reach
// full scale: 0.16 + 0.32 stays a third of the way below it.
const PAD_GAIN = 0.16;
const ACCENT_GAIN = 0.32;
// The accent is one beat at the tempo, capped at half a second, and it decays over a sixth of it.
const MAX_ACCENT_SECONDS = 0.5;
const ACCENT_DECAY_DIVISOR = 6;
// The low-pass the accent's noise runs through, so the hit is a filtered burst and not a click.
const NOISE_CUTOFF_HZ = 1800;
// The master fade-out: min(1.5, duration / 4) seconds.
const MAX_FADE_SECONDS = 1.5;

// The two progressions, one triad per segment, over a fixed key: C major for `major`, A minor for
// `minor`. MIDI numbers, so the frequencies are derived and never typed.
const PROGRESSIONS = Object.freeze({
  major: Object.freeze([
    Object.freeze([60, 64, 67]), // I    C major
    Object.freeze([55, 59, 62]), // V    G major
    Object.freeze([57, 60, 64]), // vi   A minor
    Object.freeze([53, 57, 60]), // IV   F major
  ]),
  minor: Object.freeze([
    Object.freeze([57, 60, 64]), // i    A minor
    Object.freeze([53, 57, 60]), // VI   F major
    Object.freeze([60, 64, 67]), // III  C major
    Object.freeze([55, 59, 62]), // VII  G major
  ]),
});

const TWO_PI = 2 * Math.PI;

function noteFrequency(note) {
  return 440 * 2 ** ((note - 69) / 12);
}

// The PRNG: mulberry32, one stream per channel, seeded by the caller. It is the only noise source in
// this module, so the same seed is the same bytes on every machine and on every run.
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function checkedDuration(duration) {
  if (!isNumber(duration) || duration < MIN_DURATION || duration > MAX_DURATION) throw refuse('duration_invalid');
  return duration;
}

// The cuts, ascending and strictly inside `0..duration`. `duration` bounds the frame count too, so
// this is also the sample bound of the request.
function checkedCuts(cuts, duration) {
  if (!Array.isArray(cuts)) throw refuse('cuts_invalid');
  if (cuts.length > MAX_CUTS) throw refuse('cuts_too_many');
  let previous = -1;
  for (const cut of cuts) {
    if (!isNumber(cut) || cut < 0 || cut >= duration) throw refuse('cuts_invalid');
    if (cut <= previous) throw refuse('cuts_invalid');
    previous = cut;
  }
  return [...cuts];
}

function checkedMood(mood) {
  if (mood !== 'major' && mood !== 'minor') throw refuse('mood_invalid');
  return mood;
}

function checkedTempo(tempo) {
  if (tempo === undefined || tempo === null) return DEFAULT_TEMPO;
  if (!isNumber(tempo) || tempo < MIN_TEMPO || tempo > MAX_TEMPO) throw refuse('tempo_invalid');
  return tempo;
}

function checkedSeed(seed) {
  if (seed === undefined || seed === null) return DEFAULT_SEED;
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > MAX_SEED) throw refuse('seed_invalid');
  return seed;
}

// The segments of one timeline: the spans between consecutive cut frames, each with the chord its
// own ordinal picks out of the progression. A span of no frames (two cuts that round together) is
// not a segment.
function segmentsOf(cutFrames, frames, progression) {
  const boundaries = [0, ...cutFrames, frames];
  const segments = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    if (end <= start) continue;
    segments.push({ start, end, notes: progression[segments.length % progression.length] });
  }
  return segments;
}

// The 44-byte header of a PCM WAV: no timestamp, no extra chunk, so two runs over the same samples
// are the same file.
function writeWavHeader(buffer, frames) {
  const dataSize = frames * BYTES_PER_FRAME;
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(PCM_FORMAT, 20);
  buffer.writeUInt16LE(CHANNELS, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * BYTES_PER_FRAME, 28);
  buffer.writeUInt16LE(BYTES_PER_FRAME, 32);
  buffer.writeUInt16LE(BITS_PER_SAMPLE, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
}

function writeSample(buffer, frame, channel, value) {
  const clamped = Math.max(-1, Math.min(1, value));
  buffer.writeInt16LE(Math.round(clamped * 32767), WAV_HEADER_BYTES + frame * BYTES_PER_FRAME + channel * BYTES_PER_SAMPLE);
}

// One whole WAV, sample by sample. Everything it reads is one of its arguments: the seeded streams,
// the progression and the envelopes, so it is a pure function of the request.
function renderWav({ cuts, duration, mood, tempo, seed }) {
  const frames = Math.round(duration * SAMPLE_RATE);
  const cutFrames = cuts.map((cut) => Math.round(cut * SAMPLE_RATE));
  const segments = segmentsOf(cutFrames, frames, PROGRESSIONS[mood]);

  const beat = 60 / tempo;
  const accentSeconds = Math.min(beat, MAX_ACCENT_SECONDS);
  const accentFrames = Math.max(1, Math.round(accentSeconds * SAMPLE_RATE));
  const accentDecay = accentSeconds / ACCENT_DECAY_DIVISOR;
  const accents = cutFrames.map((start) => ({ start, end: start + accentFrames }));

  const fadeFrames = Math.max(1, Math.round(Math.min(MAX_FADE_SECONDS, duration / 4) * SAMPLE_RATE));
  const fadeStart = frames - fadeFrames;
  const fadeSpan = fadeFrames > 1 ? fadeFrames - 1 : 1;

  // The noise: two seeded streams, each through its own one-pole low-pass, scaled so the filtered
  // signal is about unit RMS before the tanh keeps it inside the accent's level whatever it reads.
  const leftStream = prng(seed);
  const rightStream = prng(seed ^ 0x9e3779b9);
  const smoothing = 1 - Math.exp(-TWO_PI * NOISE_CUTOFF_HZ / SAMPLE_RATE);
  const noiseGain = 1 / Math.sqrt(smoothing / (2 - smoothing));
  let filteredLeft = 0;
  let filteredRight = 0;

  const buffer = Buffer.alloc(WAV_HEADER_BYTES + frames * BYTES_PER_FRAME);
  writeWavHeader(buffer, frames);

  const active = [];
  let nextAccent = 0;
  let segmentIndex = 0;

  for (let frame = 0; frame < frames; frame += 1) {
    while (segmentIndex < segments.length - 1 && frame >= segments[segmentIndex].end) segmentIndex += 1;
    const segment = segments[segmentIndex];
    const elapsed = (frame - segment.start) / SAMPLE_RATE;
    const remaining = (segment.end - frame) / SAMPLE_RATE;
    const envelope = Math.min(1, elapsed / ATTACK_SECONDS) * Math.min(1, remaining / RELEASE_SECONDS);
    let pad = 0;
    for (const note of segment.notes) pad += Math.sin(TWO_PI * noteFrequency(note) * elapsed);
    pad = (pad / segment.notes.length) * PAD_GAIN * envelope;

    filteredLeft += smoothing * ((leftStream() * 2 - 1) - filteredLeft);
    filteredRight += smoothing * ((rightStream() * 2 - 1) - filteredRight);

    while (nextAccent < accents.length && accents[nextAccent].start <= frame) {
      active.push(accents[nextAccent]);
      nextAccent += 1;
    }
    for (let index = active.length - 1; index >= 0; index -= 1) {
      if (frame >= active[index].end) active.splice(index, 1);
    }
    let accentEnvelope = 0;
    if (active.length > 0) {
      for (const accent of active) {
        accentEnvelope += Math.exp(-(((frame - accent.start) / SAMPLE_RATE) / accentDecay));
      }
    }
    const accentLevel = ACCENT_GAIN * accentEnvelope;
    const accentLeft = accentLevel === 0 ? 0 : Math.tanh(filteredLeft * noiseGain) * accentLevel;
    const accentRight = accentLevel === 0 ? 0 : Math.tanh(filteredRight * noiseGain) * accentLevel;

    const gain = frame < fadeStart ? 1 : (frames - 1 - frame) / fadeSpan;
    writeSample(buffer, frame, 0, (pad + accentLeft) * gain);
    writeSample(buffer, frame, 1, (pad + accentRight) * gain);
  }
  return buffer;
}

// `musicSynthesize({cuts, duration, mood, tempo, seed, cache})` — the cut-aligned bed, written into
// the caller's cache and answered as the entry the assets manifest records.
type MusicSynthesizeSeam = {
  cuts?: any;
  duration?: any;
  mood?: any;
  tempo?: any;
  seed?: any;
  cache?: { ensure: (...args: any[]) => any; resolve: (...args: any[]) => any };
};

async function musicSynthesize({ cuts, duration, mood, tempo, seed, cache }: MusicSynthesizeSeam = {}) {
  const length = checkedDuration(duration);
  const timeline = checkedCuts(cuts, length);
  const key = checkedMood(mood);
  const bpm = checkedTempo(tempo);
  const state = checkedSeed(seed);
  const store = checkedCache(cache);

  const bytes = renderWav({ cuts: timeline, duration: length, mood: key, tempo: bpm, seed: state });
  const digest = await store.put({ bytes, source: 'synth', licence: 'generated locally' });
  const file = await store.resolve(digest);
  return {
    digest,
    path: file,
    kind: 'audio',
    source: 'synth',
    licence: 'generated locally',
    duration: length,
    cuts: timeline,
    // What the render really consumed: a caller that passes no seed, no tempo or a mood is told the
    // value that was used, so a second call can be built from this entry and nothing else.
    seed: state,
    mood: key,
    tempo: bpm,
  };
}

module.exports = {
  musicFetch,
  musicSearch,
  musicSynthesize,
};
