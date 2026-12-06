'use strict';
// T2 (S2, S6 — video-generation): stock retrieval from the two providers the video section offers.
//
// WHERE the provider comes from is not decided here: `provider` is an ARGUMENT, chosen by the caller
// from the `video` section (`sections.ts`), so this module never picks one and never guesses.
//
// What it owns:
// - `stockSearch({provider, kind, query, orientation?, limit?, getKey, fetch})` — ONE request to the
//   provider's OFFICIAL endpoint and the candidates it answers:
//
//       Pexels   GET https://api.pexels.com/videos/search?query=&per_page=&orientation=
//                GET https://api.pexels.com/v1/search?query=&per_page=&orientation=
//                the key in the `Authorization` header
//       Pixabay  GET https://pixabay.com/api/videos/?key=&q=&per_page=
//                GET https://pixabay.com/api/?key=&q=&per_page=&image_type=photo
//                the key in the QUERY
//
//   A candidate carries `{provider, id, kind, title?, pageUrl, downloadUrl, width, height,
//   duration?, bytes?, licence, licenceUrl, author}`. The licence is the provider's OWN named
//   licence with its URL, because a retrieved clip is recorded with the licence it is used under.
//   `title` is the provider's own label for the asset where it gives one (`alt` on a Pexels photo,
//   `tags` on a Pixabay image) and is absent otherwise; nothing is invented for it.
//   `downloadUrl` is the one file the provider offers at the best usable quality: the largest
//   `video/mp4` frame for a Pexels video, the `large` rendition for a Pixabay video, the original
//   (or `large2x`/`large`) file for a Pexels photo and `largeImageURL` (or `webformatURL`) for a
//   Pixabay image. A tie is broken by the URL's own codepoints, so the pick never depends on the
//   order the answer happened to list its files in.
// - `stockFetch({provider, candidate, cache, getKey?, fetch, maxBytes})` — ONE bounded download of
//   `candidate.downloadUrl` into the content-addressed cache of T14, and the entry
//   `{digest, path, kind, source, licence, licenceUrl, author, width, height, duration?}`. The
//   recorded `source` is the MEDIA URL, never an API URL, and the media request carries NO key and
//   no header of its own: the download link needs none, so no key is resolved for it at all
//   (`getKey` is accepted for the caller's uniform dependency object and never called).
//
// Determinism (S6). The candidate list is SORTED by provider, then id (numerically when both ids are
// digits) and then page URL, so a rerun over the same answer answers the same order; the provider's
// own relevance ranking is not preserved, because it is not stable across calls. The limit is
// bounded to 1..20 (Pixabay's own minimum page size of three is requested and then trimmed back).
// The `maxBytes` download bound defaults to 64 MiB and the search answer is read under one bound of
// its own. The digest the cache answers is a SHA-256 of the bytes, so a rerun resolves the same file.
//
// Credentials (S11). A key comes from the injected `getKey(service)` and NOWHERE else. A missing key
// refuses with ONE fixed sentence naming the provider and `/video-generation`. Pixabay's key travels
// in the request URL's QUERY, so that URL is never logged, echoed, put in an error, recorded as a
// source or written to a sidecar; the request URL is built, handed to `fetch` and then dropped.
//
// Hosts are pinned per provider, in BOTH directions. `api.pexels.com`, `videos.pexels.com` and
// `images.pexels.com` are Pexels; `pixabay.com` and `cdn.pixabay.com` are Pixabay. The API request
// is built from the package's own constant and re-checked before it is sent; a candidate whose
// media URL is not `https:` or not on the provider's pinned media hosts is DROPPED from the search
// (it could never be downloaded) and REFUSED by `stockFetch`. A redirect is decided by this module,
// never by `fetch` (`redirect: 'manual'`): it is followed only to another pinned host of the same
// provider — Pixabay answers `pixabay.com/get/…` with a hop to `cdn.pixabay.com` — at most five
// times, never in a loop and never to a host the provider does not serve.
//
// `cache.ensure` is the ONE write path, and it is called with the digest of the bytes this module
// just downloaded, through a replay fetch that answers those bytes instead of reaching the network
// again: a content-addressed entry can only be asked for by the digest of the bytes it holds, which
// nothing but the bytes themselves can tell us. `ensure` therefore still owns staging, the digest
// check, the atomic publish and the provenance sidecar, and it REPAIRS a damaged entry instead of
// refusing it. A source that is already cached is resolved by reading the cache's own sidecars for
// that source and verifying the digest through `cache.resolve`, so a second fetch of the same media
// URL answers from the cache with no network call at all.
//
// Every dependency is injected — `getKey`, `fetch` and `cache` — so no suite needs a network, a key
// or a provider. Every refusal is the ONE refusal type of this slice (`WorkspaceError`) with a
// stable code and ONE fixed sentence.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { WorkspaceError } = require('./errors.ts');
const redact = require('./redact.ts');

const PROVIDER_ORDER = Object.freeze(['pexels', 'pixabay']);

// The closed provider catalog: the two options of the `video` section, each with its own API
// endpoints, its pinned hosts and its own named licence. Nothing here is a preference: which one is
// used is the caller's argument.
const PROVIDERS = Object.freeze({
  pexels: Object.freeze({
    id: 'pexels',
    label: 'Pexels',
    service: 'pexels',
    api: Object.freeze({
      video: 'https://api.pexels.com/videos/search',
      image: 'https://api.pexels.com/v1/search',
    }),
    apiHost: 'api.pexels.com',
    mediaHosts: Object.freeze(['videos.pexels.com', 'images.pexels.com']),
    licence: 'Pexels License',
    licenceUrl: 'https://www.pexels.com/license/',
  }),
  pixabay: Object.freeze({
    id: 'pixabay',
    label: 'Pixabay',
    service: 'pixabay',
    api: Object.freeze({
      video: 'https://pixabay.com/api/videos/',
      image: 'https://pixabay.com/api/',
    }),
    apiHost: 'pixabay.com',
    // `pixabay.com/get/…` is a media URL of its own and answers with a hop to the CDN.
    mediaHosts: Object.freeze(['pixabay.com', 'cdn.pixabay.com']),
    licence: 'Pixabay Content License',
    licenceUrl: 'https://pixabay.com/service/license/',
  }),
});

const KINDS = Object.freeze(['video', 'image']);
const ORIENTATIONS = Object.freeze(['landscape', 'portrait', 'square']);

// Pexels speaks these words for an orientation. Pixabay's image endpoint speaks horizontal/vertical
// and has no square, and its VIDEO endpoint documents no orientation parameter at all, so the value
// is not sent there: a caller that needs one frame orientation filters on width and height.
const ORIENTATION_WORDS = Object.freeze({
  pexels: Object.freeze({ landscape: 'landscape', portrait: 'portrait', square: 'square' }),
  pixabay: Object.freeze({ landscape: 'horizontal', portrait: 'vertical' }),
});

const DEFAULT_LIMIT = 10;
const LIMIT_MIN = 1;
const LIMIT_MAX = 20;
// Pixabay answers a page size below three with an error, so three are asked for and trimmed back.
const PIXABAY_MIN_PER_PAGE = 3;
// The most a search answer may be read as. A twenty-item answer is tens of kilobytes.
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
// The default bound of ONE media download: a stock clip of a couple of minutes.
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
// Pixabay's `pixabay.com/get/…` -> `cdn.pixabay.com` hop is the one this slice has measured; the
// bound is generous, and every hop is still pinned by an exact hostname.
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = Object.freeze(new Set([301, 302, 303, 307, 308]));
const MP4 = 'video/mp4';
const PIXABAY_RENDITIONS = Object.freeze(['large', 'medium', 'small', 'tiny']);
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const SHARD_PATTERN = /^[0-9a-f]{2}$/;
const SIDECAR_SUFFIX = '.json';
const FALLBACK_SENTENCE = 'The stock request could not be completed.';

// ONE fixed sentence per code. The provider-named ones are built from the catalog's own label, never
// from anything a provider, a caller or a key says.
const MESSAGES = Object.freeze({
  provider_invalid: 'A stock request needs the stock provider the video section chose.',
  // T7 (S12): the stock direction of the section rule. One fixed sentence, naming the command that
  // changes the section, and never the caller's own words.
  needs_stock: 'The video section is set to a local Wan model, so stock footage cannot be used: choose Pexels or Pixabay with /video-generation.',
  kind_invalid: 'A stock search asks for video or image.',
  query_invalid: 'A stock search needs a search query.',
  orientation_invalid: 'A stock orientation is landscape, portrait or square.',
  limit_invalid: 'A stock search limit must be a whole number of results.',
  key_resolver_invalid: 'A stock search needs the key resolver of its provider.',
  fetch_invalid: 'A stock request needs a fetch implementation.',
  key_missing: (label) =>
    `The ${label} API key is not configured; configure it in /login and choose the option with /video-generation.`,
  unauthorized: (label) => `${label} refused the API key; configure it again in /login.`,
  forbidden: (label) => `${label} refused that request; check what the API key may reach.`,
  rate_limited: (label) => `${label} answered that it is rate limited; try again later.`,
  server_error: (label) => `${label} answered with a server error; try again later.`,
  request_failed: 'The stock search could not be completed.',
  response_invalid: 'The stock search could not read the answer of its provider.',
  response_too_large: 'The stock search read more bytes than it accepts, so nothing was used.',
  scheme_refused: 'Refused: that stock URL is not an https URL.',
  host_refused: (label) => `Refused: that stock URL is not a host ${label} serves.`,
  redirect_refused: 'The stock source answered with a redirect this slice does not follow.',
  redirect_unpinned: 'The stock source redirected to a host it does not serve, so nothing was downloaded.',
  redirect_loop: 'The stock source redirected in a loop, so nothing was downloaded.',
  redirect_limit: 'The stock source redirected more often than this slice follows, so nothing was downloaded.',
  declared_too_large: 'The stock media declares more bytes than the caller allows, so nothing was downloaded.',
  too_large: 'The stock media grew past the number of bytes the caller allows, so it was stopped.',
  download_failed: 'The stock media could not be downloaded from its source.',
  candidate_invalid: (label) => `A stock fetch needs a ${label} candidate that a stock search answered.`,
  cache_invalid: 'A stock fetch needs the asset cache to store what it downloads.',
  max_bytes_invalid: 'The caller byte bound must be a positive whole number of bytes.',
});

// The transport's own name for a refusal, so a caller can tell one apart by `name` while both remain
// the ONE refusal type of this slice.
class StockError extends WorkspaceError {
  constructor(code, message) {
    super(code, typeof message === 'string' && message !== '' ? message : FALLBACK_SENTENCE);
    this.name = 'StockError';
  }
}

function refuse(code: string, label?: string) {
  const template = MESSAGES[code];
  const message = typeof template === 'function' ? template(label) : template;
  return new StockError(code, message);
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// --- the arguments ------------------------------------------------------------------------

// Whether an option id is one of the two stock providers. The section rule of S12 reads this: a
// stock operation under a local Wan model, and generation under a stock one, are the two directions
// one configured option cannot satisfy at once.
function isStockOption(optionId) {
  return typeof optionId === 'string' && Object.prototype.hasOwnProperty.call(PROVIDERS, optionId);
}

function providerOf(value) {
  if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(PROVIDERS, value)) throw refuse('provider_invalid');
  return PROVIDERS[value];
}

function kindOf(value) {
  if (!KINDS.includes(value)) throw refuse('kind_invalid');
  return value;
}

function queryOf(value) {
  if (!isNonblankString(value)) throw refuse('query_invalid');
  return value.trim();
}

function orientationOf(value) {
  if (value === undefined || value === null) return undefined;
  if (!ORIENTATIONS.includes(value)) throw refuse('orientation_invalid');
  return value;
}

function limitOf(value) {
  if (value === undefined || value === null) return DEFAULT_LIMIT;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw refuse('limit_invalid');
  return Math.min(LIMIT_MAX, Math.max(LIMIT_MIN, value));
}

function fetchOf(value) {
  if (typeof value !== 'function') throw refuse('fetch_invalid');
  return value;
}

function keyResolverOf(value) {
  if (typeof value !== 'function') throw refuse('key_resolver_invalid');
  return value;
}

function maxBytesOf(value) {
  if (value === undefined || value === null) return DEFAULT_MAX_BYTES;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw refuse('max_bytes_invalid');
  return value;
}

function cacheOf(value) {
  if (!isObject(value) || typeof value.ensure !== 'function' || typeof value.resolve !== 'function') {
    throw refuse('cache_invalid');
  }
  return value;
}

// --- URLs ---------------------------------------------------------------------------------

function parsedUrl(value) {
  if (!isNonblankString(value)) return null;
  try {
    return new URL(value.trim());
  } catch {
    return null;
  }
}

// The `https:` href a provider's own answer names, or null when that answer named something this
// slice will not record: another scheme, or a URL that carries a credential.
function httpsHref(value) {
  const url = parsedUrl(value);
  if (url === null) return null;
  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  return url.href;
}

function hostnameOf(href) {
  const url = parsedUrl(href);
  return url === null ? '' : url.hostname.toLowerCase();
}

function pinnedHostsOf(provider) {
  const hosts = [provider.apiHost, ...provider.mediaHosts];
  return hosts.map((host) => host.toLowerCase()).filter((host, index) => hosts.indexOf(host) === index);
}

// The media URL of a candidate, re-checked before ONE byte is asked for: `https:`, no credential and
// a hostname this provider actually serves.
function checkedMediaUrl(provider, value) {
  const url = parsedUrl(value);
  if (url === null || url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
    throw refuse('scheme_refused');
  }
  if (!provider.mediaHosts.includes(url.hostname.toLowerCase())) throw refuse('host_refused', provider.label);
  return url;
}

// --- answers ------------------------------------------------------------------------------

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

function chunkBytes(chunk) {
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf8');
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (chunk && ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return null;
}

// The body as a sequence of `{ done, value }` pulls, whichever protocol it speaks; bytes handed over
// whole are one pull.
function readerOf(body) {
  if (body === undefined || body === null) return null;
  if (Buffer.isBuffer(body) || body instanceof Uint8Array || body instanceof ArrayBuffer || typeof body === 'string') {
    const chunk = chunkBytes(body);
    let pulled = false;
    return {
      next: () => {
        if (pulled) return Promise.resolve({ done: true, value: undefined });
        pulled = true;
        return Promise.resolve({ done: false, value: chunk });
      },
      cancel: () => undefined,
    };
  }
  if (typeof body !== 'object') return null;
  if (typeof body.getReader === 'function') {
    let reader;
    try {
      reader = body.getReader();
    } catch {
      return null;
    }
    if (!reader || typeof reader.read !== 'function') return null;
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
      return null;
    }
    if (!iterator || typeof iterator.next !== 'function') return null;
    return {
      next: () => iterator.next(),
      cancel: () => (typeof iterator.return === 'function' ? iterator.return() : undefined),
    };
  }
  return null;
}

function cancelQuiet(reader) {
  try {
    const settled = reader.cancel();
    if (settled && typeof settled.then === 'function') settled.then(() => {}, () => {});
  } catch {
    /* nothing about a discarded answer is worth reporting */
  }
}

// Best effort only: release the connection of an answer this module will not read.
function discardBody(response) {
  const body = response && response.body;
  if (!body || typeof body.cancel !== 'function') return;
  cancelQuiet({ cancel: () => body.cancel() });
}

// The bytes of one answer, read under the caller's bound. A declared length past the bound is
// refused before anything is read, and a body that grows past it is stopped and released.
async function readBounded(response, { bound, declared: declaredCode, grown, unreadable }) {
  const declared = declaredLengthOf(response);
  if (declared !== null && declared > bound) {
    discardBody(response);
    throw refuse(declaredCode);
  }
  const reader = readerOf(response.body);
  if (reader === null) {
    discardBody(response);
    throw refuse(unreadable);
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    let pulled;
    try {
      pulled = await reader.next();
    } catch {
      cancelQuiet(reader);
      throw refuse(unreadable);
    }
    if (pulled === null || typeof pulled !== 'object') {
      cancelQuiet(reader);
      throw refuse(unreadable);
    }
    if (pulled.done === true) break;
    const chunk = chunkBytes(pulled.value);
    if (chunk === null) {
      cancelQuiet(reader);
      throw refuse(unreadable);
    }
    if (chunk.length === 0) continue;
    total += chunk.length;
    if (total > bound) {
      cancelQuiet(reader);
      throw refuse(grown);
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

function statusFailure(provider, status) {
  if (status === 401) return refuse('unauthorized', provider.label);
  if (status === 403) return refuse('forbidden', provider.label);
  if (status === 429) return refuse('rate_limited', provider.label);
  if (status >= 500 && status <= 599) return refuse('server_error', provider.label);
  return refuse('request_failed');
}

// --- candidates ---------------------------------------------------------------------------

function idOf(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (isNonblankString(value)) return value.trim();
  return null;
}

function wholeNumber(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function byteSizeOf(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function secondsOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function objectAuthor(user) {
  return isObject(user) && isNonblankString(user.name) ? user.name : '';
}

function textAuthor(user) {
  return isNonblankString(user) ? user : '';
}

function titleOf(value) {
  return isNonblankString(value) ? value : null;
}

function frameOf(file) {
  const width = wholeNumber(file.width);
  const height = wholeNumber(file.height);
  if (width === null || height === null) return 0;
  return width * height;
}

// The one file of a Pexels video: the largest `video/mp4` frame, with the URL's own codepoints
// breaking a tie so the pick never depends on the order the answer listed its files in.
function pexelsVideoFile(item) {
  const files = Array.isArray(item.video_files) ? item.video_files : [];
  let best = null;
  for (const file of files) {
    if (!isObject(file) || file.file_type !== MP4 || !isNonblankString(file.link)) continue;
    if (best === null) {
      best = file;
      continue;
    }
    const difference = frameOf(file) - frameOf(best);
    if (difference > 0) best = file;
    else if (difference === 0 && String(file.link) < String(best.link)) best = file;
  }
  return best;
}

function baseCandidate(provider, id, kind) {
  return { provider: provider.id, id, kind };
}

function licensed(provider, candidate, author) {
  const finished = { ...candidate, licence: provider.licence, licenceUrl: provider.licenceUrl, author };
  if (finished.title === undefined) delete finished.title;
  if (finished.duration === null || finished.duration === undefined) delete finished.duration;
  if (finished.bytes === null || finished.bytes === undefined) delete finished.bytes;
  return finished;
}

function pexelsVideoCandidate(provider, item) {
  const id = idOf(item.id);
  const pageUrl = httpsHref(item.url);
  const file = pexelsVideoFile(item);
  if (id === null || pageUrl === null || file === null) return null;
  const downloadUrl = httpsHref(file.link);
  if (downloadUrl === null) return null;
  const width = wholeNumber(file.width) ?? wholeNumber(item.width);
  const height = wholeNumber(file.height) ?? wholeNumber(item.height);
  if (width === null || height === null) return null;
  return licensed(
    provider,
    {
      ...baseCandidate(provider, id, 'video'),
      pageUrl,
      downloadUrl,
      width,
      height,
      duration: secondsOf(item.duration),
    },
    objectAuthor(item.user),
  );
}

function pexelsImageCandidate(provider, item) {
  const id = idOf(item.id);
  const pageUrl = httpsHref(item.url);
  const width = wholeNumber(item.width);
  const height = wholeNumber(item.height);
  const src = isObject(item.src) ? item.src : {};
  const downloadUrl = httpsHref(src.original) ?? httpsHref(src.large2x) ?? httpsHref(src.large);
  if (id === null || pageUrl === null || width === null || height === null || downloadUrl === null) return null;
  return licensed(
    provider,
    {
      ...baseCandidate(provider, id, 'image'),
      title: titleOf(item.alt) ?? undefined,
      pageUrl,
      downloadUrl,
      width,
      height,
    },
    textAuthor(item.photographer),
  );
}

// The one rendition of a Pixabay video, in the provider's own order of quality.
function pixabayRendition(videos) {
  if (!isObject(videos)) return null;
  for (const name of PIXABAY_RENDITIONS) {
    const rendition = videos[name];
    if (!isObject(rendition)) continue;
    const url = httpsHref(rendition.url);
    const width = wholeNumber(rendition.width);
    const height = wholeNumber(rendition.height);
    if (url === null || width === null || height === null) continue;
    return { url, width, height, bytes: byteSizeOf(rendition.size) };
  }
  return null;
}

function pixabayVideoCandidate(provider, item) {
  const id = idOf(item.id);
  const pageUrl = httpsHref(item.pageURL);
  const rendition = pixabayRendition(item.videos);
  if (id === null || pageUrl === null || rendition === null) return null;
  return licensed(
    provider,
    {
      ...baseCandidate(provider, id, 'video'),
      pageUrl,
      downloadUrl: rendition.url,
      width: rendition.width,
      height: rendition.height,
      duration: secondsOf(item.duration),
      bytes: rendition.bytes,
    },
    textAuthor(item.user),
  );
}

function pixabayImageCandidate(provider, item) {
  const id = idOf(item.id);
  const pageUrl = httpsHref(item.pageURL);
  const width = wholeNumber(item.imageWidth);
  const height = wholeNumber(item.imageHeight);
  const downloadUrl = httpsHref(item.largeImageURL) ?? httpsHref(item.webformatURL);
  if (id === null || pageUrl === null || width === null || height === null || downloadUrl === null) return null;
  return licensed(
    provider,
    {
      ...baseCandidate(provider, id, 'image'),
      title: titleOf(item.tags) ?? undefined,
      pageUrl,
      downloadUrl,
      width,
      height,
    },
    textAuthor(item.user),
  );
}

function candidateOfItem(provider, kind, item) {
  if (!isObject(item)) return null;
  if (provider.id === 'pexels') return kind === 'video' ? pexelsVideoCandidate(provider, item) : pexelsImageCandidate(provider, item);
  return kind === 'video' ? pixabayVideoCandidate(provider, item) : pixabayImageCandidate(provider, item);
}

// The items of one answer. Pexels answers `videos` or `photos`; Pixabay answers `hits`. Anything else
// is an answer this module does not read.
function itemsOf(provider, kind, payload) {
  if (!isObject(payload)) throw refuse('response_invalid');
  const items = provider.id === 'pexels' ? (kind === 'video' ? payload.videos : payload.photos) : payload.hits;
  if (!Array.isArray(items)) throw refuse('response_invalid');
  return items;
}

function compareIds(left, right) {
  const digits = /^[0-9]+$/;
  if (digits.test(left) && digits.test(right)) {
    const a = BigInt(left);
    const b = BigInt(right);
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

// The ONE order of a candidate list: provider, then id, then page URL. Nothing depends on the order
// a provider ranked its answer in, because that ranking is not stable across calls.
function compareCandidates(left, right) {
  const providers = PROVIDER_ORDER.indexOf(left.provider) - PROVIDER_ORDER.indexOf(right.provider);
  if (providers !== 0) return providers;
  const ids = compareIds(left.id, right.id);
  if (ids !== 0) return ids;
  if (left.pageUrl < right.pageUrl) return -1;
  return left.pageUrl > right.pageUrl ? 1 : 0;
}

// --- the search request --------------------------------------------------------------------

function orientationParameter(provider, kind, orientation) {
  if (orientation === undefined) return null;
  if (provider.id === 'pixabay' && kind === 'video') return null;
  const word = ORIENTATION_WORDS[provider.id][orientation];
  return word === undefined ? null : word;
}

// The request URL of ONE search, built from the package's own constant endpoint. The result is
// re-checked against the provider's API host before it is used, and it is never recorded anywhere:
// Pixabay's key is in its query.
function searchUrl(provider, kind, { query, orientation, limit, apiKey }) {
  const url = new URL(provider.api[kind]);
  const word = orientationParameter(provider, kind, orientation);
  if (provider.id === 'pexels') {
    url.searchParams.set('query', query);
    url.searchParams.set('per_page', String(limit));
    if (word !== null) url.searchParams.set('orientation', word);
  } else {
    url.searchParams.set('key', apiKey);
    url.searchParams.set('q', query);
    url.searchParams.set('per_page', String(Math.max(limit, PIXABAY_MIN_PER_PAGE)));
    if (kind === 'image') url.searchParams.set('image_type', 'photo');
    if (word !== null) url.searchParams.set('orientation', word);
  }
  if (url.protocol !== 'https:' || url.host.toLowerCase() !== provider.apiHost) throw refuse('host_refused', provider.label);
  return url;
}

// The key goes in the header for Pexels and in the query for Pixabay, and nowhere else: no cookie,
// no referer and no other header is ever added.
function requestOf(provider, apiKey) {
  return provider.id === 'pexels'
    ? { method: 'GET', headers: { authorization: apiKey }, redirect: 'manual' }
    : { method: 'GET', headers: {}, redirect: 'manual' };
}

async function searchAnswer(provider, url, request, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url.href, request);
  } catch {
    throw refuse('request_failed');
  }
  if (!isObject(response)) throw refuse('request_failed');
  if (response.redirected === true) {
    discardBody(response);
    throw refuse('redirect_refused');
  }
  const status = Number.isInteger(response.status) ? response.status : 0;
  if (status >= 300 && status < 400) {
    discardBody(response);
    throw refuse('redirect_refused');
  }
  if (status < 200 || status > 299) {
    discardBody(response);
    throw statusFailure(provider, status);
  }
  return readBounded(response, {
    bound: MAX_RESPONSE_BYTES,
    declared: 'response_too_large',
    grown: 'response_too_large',
    unreadable: 'response_invalid',
  });
}

/**
 * Search one provider for video clips or still images.
 *
 * @returns {Promise<Array<object>>} the candidates, in one deterministic order, at most `limit`.
 */
type StockSearchSeam = {
  provider?: any;
  kind?: any;
  query?: any;
  orientation?: any;
  limit?: any;
  fetch?: (url: string, request: any) => Promise<any>;
  getKey?: (service: any) => Promise<any>;
};

async function stockSearch(options: StockSearchSeam = {}) {
  const settings: StockSearchSeam = isObject(options) ? options : {};
  const provider = providerOf(settings.provider);
  const kind = kindOf(settings.kind);
  const query = queryOf(settings.query);
  const orientation = orientationOf(settings.orientation);
  const limit = limitOf(settings.limit);
  const fetchImpl = fetchOf(settings.fetch);
  const getKey = keyResolverOf(settings.getKey);

  // The ONE resolution of the credential, and only here. A failed lookup is no key rather than an
  // error of its own, so nothing about the lookup can be repeated.
  let resolved = null;
  try {
    resolved = await getKey(provider.service);
  } catch {
    resolved = null;
  }
  const apiKey = typeof resolved === 'string' ? resolved.trim() : '';
  if (apiKey === '') throw refuse('key_missing', provider.label);

  const url = searchUrl(provider, kind, { query, orientation, limit, apiKey });
  const body = await searchAnswer(provider, url, requestOf(provider, apiKey), fetchImpl);

  let payload;
  try {
    payload = JSON.parse(body.toString('utf8'));
  } catch {
    throw refuse('response_invalid');
  }

  const candidates = [];
  for (const item of itemsOf(provider, kind, payload)) {
    const candidate = candidateOfItem(provider, kind, item);
    // A candidate whose media URL this provider does not serve could never be downloaded, so it is
    // not offered rather than offered and refused later.
    if (candidate === null) continue;
    if (!provider.mediaHosts.includes(hostnameOf(candidate.downloadUrl))) continue;
    candidates.push(candidate);
  }
  candidates.sort(compareCandidates);
  // Nothing an upstream answer contributes leaves this function unredacted: a provider that echoed the
  // key would otherwise put it in the model's hands, in `assets.json` and in the cache sidecar. A
  // projected URL that changed under redaction is dropped, because it can no longer be fetched.
  const forms = redact.secretForms(apiKey);
  const safe = [];
  for (const candidate of candidates) {
    const projected = redact.redactValue(candidate, forms);
    if (redact.changed(candidate, projected, ['downloadUrl'])) continue;
    safe.push(projected);
  }
  return safe.slice(0, limit);
}

// --- the media download --------------------------------------------------------------------

function checkedCandidate(provider, candidate) {
  if (!isObject(candidate)) throw refuse('candidate_invalid', provider.label);
  if (candidate.provider !== provider.id) throw refuse('candidate_invalid', provider.label);
  if (!KINDS.includes(candidate.kind)) throw refuse('candidate_invalid', provider.label);
  if (!isNonblankString(candidate.downloadUrl)) throw refuse('candidate_invalid', provider.label);
  return candidate;
}

// The `Location` a redirect carries, or null. It is returned to be validated, never formatted into
// anything: it can carry a signature that is a bearer for one object.
function redirectLocationOf(response) {
  const headers = response && response.headers;
  if (!headers || typeof headers.get !== 'function') return null;
  let raw = null;
  try {
    raw = headers.get('location');
  } catch {
    return null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

// The one destination a redirect may reach: `https:`, no credential, no nondefault port, and a
// hostname the provider pins EXACTLY. Anything else is refused before a second request exists.
function pinnedHop(response, current, pinned) {
  const location = redirectLocationOf(response);
  if (location === null) throw refuse('redirect_unpinned');
  let resolved = null;
  try {
    resolved = new URL(location, current.href).href;
  } catch {
    throw refuse('redirect_unpinned');
  }
  const next = parsedUrl(resolved);
  if (next === null || next.protocol !== 'https:') throw refuse('redirect_unpinned');
  if (next.username !== '' || next.password !== '') throw refuse('redirect_unpinned');
  if (next.port !== '') throw refuse('redirect_unpinned');
  if (!pinned.includes(next.hostname.toLowerCase())) throw refuse('redirect_unpinned');
  next.hash = '';
  return next;
}

// ONE bounded download of the media URL, with every redirect decided here. The media request adds no
// header at all: the download link needs no key, so nothing of the caller's is sent with it.
async function downloadMedia({ provider, url, fetchImpl, maxBytes }) {
  const pinned = pinnedHostsOf(provider);
  const visited = new Set([url.href]);
  let current = url;
  let hops = 0;
  for (;;) {
    let response;
    try {
      response = await fetchImpl(current.href, { method: 'GET', headers: {}, redirect: 'manual' });
    } catch {
      throw refuse('download_failed');
    }
    if (!isObject(response)) throw refuse('download_failed');
    // A fetch implementation that followed a redirect on its own has already left the pinned path.
    if (response.redirected === true) {
      discardBody(response);
      throw refuse('redirect_refused');
    }
    const status = Number.isInteger(response.status) ? response.status : 0;
    if (status >= 300 && status < 400) {
      discardBody(response);
      if (!REDIRECT_STATUSES.has(status)) throw refuse('redirect_refused');
      const next = pinnedHop(response, current, pinned);
      if (visited.has(next.href)) throw refuse('redirect_loop');
      if (hops >= MAX_REDIRECTS) throw refuse('redirect_limit');
      visited.add(next.href);
      hops += 1;
      current = next;
      continue;
    }
    if (status < 200 || status > 299) {
      discardBody(response);
      throw refuse('download_failed');
    }
    return readBounded(response, {
      bound: maxBytes,
      declared: 'declared_too_large',
      grown: 'too_large',
      unreadable: 'download_failed',
    });
  }
}

// The answer `cache.ensure` is given: the bytes this call already downloaded, so the cache verifies,
// publishes and records the provenance without a second network request.
function replayedAnswer(bytes) {
  return {
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-length' ? String(bytes.length) : null) },
    body: bytes,
  };
}

// Every digest the cache already records for one source URL, lowest first. The cache is
// content-addressed, so its own sidecars are the only way to ask "is this URL already here"; the
// answer is used only as a digest to hand to `cache.resolve`, which re-hashes the entry itself.
function cachedDigestsForSource(root, source) {
  const found = [];
  let shards;
  try {
    shards = fs.readdirSync(root);
  } catch {
    return found;
  }
  for (const shard of shards) {
    if (!SHARD_PATTERN.test(shard)) continue;
    let names;
    try {
      names = fs.readdirSync(path.join(root, shard));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(SIDECAR_SUFFIX)) continue;
      const digest = name.slice(0, -SIDECAR_SUFFIX.length);
      if (!DIGEST_PATTERN.test(digest) || digest.slice(0, 2) !== shard) continue;
      let meta;
      try {
        meta = JSON.parse(fs.readFileSync(path.join(root, shard, name), 'utf8'));
      } catch {
        continue;
      }
      if (!isObject(meta) || meta.source !== source) continue;
      found.push(digest);
    }
  }
  return found.sort();
}

// What one downloaded asset records: its bytes on disk and the provenance of where they came from.
type FetchedAsset = {
  digest: any;
  path: any;
  kind: any;
  source: any;
  licence: any;
  licenceUrl: any;
  author: any;
  width: any;
  height: any;
  duration?: any;
};

function entryOf(candidate, { digest, path: file }) {
  const entry: FetchedAsset = {
    digest,
    path: file,
    kind: candidate.kind,
    source: candidate.downloadUrl,
    licence: candidate.licence,
    licenceUrl: candidate.licenceUrl,
    author: candidate.author,
    width: candidate.width,
    height: candidate.height,
  };
  if (candidate.duration !== undefined) entry.duration = candidate.duration;
  return entry;
}

function sha256OfBytes(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/**
 * Download ONE candidate's media file into the shared cache.
 *
 * @returns {Promise<{digest: string, path: string, kind: string, source: string, licence: string,
 *   licenceUrl: string, author: string, width: number, height: number, duration?: number}>}
 */
type StockFetchSeam = {
  provider?: any;
  candidate?: any;
  cache?: { ensure: (...args: any[]) => any; resolve: (...args: any[]) => any };
  fetch?: (url: string, request: any) => Promise<any>;
  maxBytes?: any;
};

async function stockFetch(options: StockFetchSeam = {}) {
  const settings: StockFetchSeam = isObject(options) ? options : {};
  const provider = providerOf(settings.provider);
  const candidate = checkedCandidate(provider, settings.candidate);
  const cache = cacheOf(settings.cache);
  const fetchImpl = fetchOf(settings.fetch);
  const maxBytes = maxBytesOf(settings.maxBytes);
  const url = checkedMediaUrl(provider, candidate.downloadUrl);

  const provided = {
    ...candidate,
    downloadUrl: url.href,
    // A candidate that names no licence is still recorded under the provider's own named licence,
    // so provenance is never empty and never invented by the caller.
    licence: isNonblankString(candidate.licence) ? candidate.licence : provider.licence,
    licenceUrl: isNonblankString(candidate.licenceUrl) ? candidate.licenceUrl : provider.licenceUrl,
    author: typeof candidate.author === 'string' ? candidate.author : '',
  };

  // An entry the cache already holds for this exact source answers with no network call at all.
  const root = typeof cache.root === 'string' && cache.root !== '' ? cache.root : null;
  if (root !== null) {
    for (const digest of cachedDigestsForSource(root, url.href)) {
      try {
        return entryOf(provided, { digest, path: cache.resolve(digest) });
      } catch {
        // A damaged or unservable entry is downloaded and verified again below.
      }
    }
  }

  const bytes = await downloadMedia({ provider, url, fetchImpl, maxBytes });
  const digest = sha256OfBytes(bytes);
  const stored = await cache.ensure({
    digest,
    source: url.href,
    licence: provided.licence,
    fetch: async () => replayedAnswer(bytes),
  });
  return entryOf(provided, { digest, path: stored });
}

module.exports = {
  MESSAGES,
  PROVIDER_ORDER,
  PROVIDERS,
  StockError,
  isStockOption,
  stockFetch,
  stockSearch,
};
