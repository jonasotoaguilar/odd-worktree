'use strict';
// T11 (S8 — image-generation): the Google Gemini image wire.
//
// This adapter speaks the Google image endpoint Pi's `google` provider already
// authenticates: the key is awaited from Pi in the request path, never read from our
// environment and never supplied by the caller. Requests POST to
// `/models/<id>:generateImages` with an aspect ratio and an optional `1K`/`2K`/`4K`
// size. Only Gemini image ids are advertised here; Imagen has its own `:predict`
// contract and is not claimed by this wire.
//
// The key travels in `x-goog-api-key`, never in a URL. `redirect: 'error'` makes fetch
// refuse a redirect before it is followed. Every failure is one fixed sentence: no
// body, URL, key, field value, raw TypeError or attacker-shaped key reaches an answer.

const ID = 'google';
const LABEL = 'Google Gemini';
const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_MODEL = 'gemini-2.5-flash-image';
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const IMAGE_SIZES = Object.freeze(['1K', '2K', '4K']);
const ASPECT_RATIO = /^[0-9]{1,2}:[0-9]{1,2}$/;

const PARAMETERS = Object.freeze(['prompt', 'aspectRatio', 'imageSize', 'n']);
const MODELS = Object.freeze([
  Object.freeze({
    id: 'gemini-2.5-flash-image',
    label: 'Gemini 2.5 Flash Image',
    capabilities: Object.freeze(['text-to-image']),
    parameters: PARAMETERS,
  }),
  Object.freeze({
    id: 'gemini-3-pro-image-preview',
    label: 'Gemini 3 Pro Image',
    capabilities: Object.freeze(['text-to-image']),
    parameters: PARAMETERS,
  }),
  Object.freeze({
    id: 'gemini-3.1-flash-image-preview',
    label: 'Gemini 3.1 Flash Image',
    capabilities: Object.freeze(['text-to-image']),
    parameters: PARAMETERS,
  }),
]);

const MESSAGES = Object.freeze({
  request_failed: 'The Google image request could not reach the image service.',
  redirect_refused: 'The Google image service answered with an unexpected redirect.',
  auth_rejected: 'The Google image key was rejected.',
  rate_limited: 'The Google image service reported an exhausted quota or a rate limit.',
  model_unknown: 'The Google image service does not know the model this request names.',
  backend_rejected: 'The Google image service refused the request.',
  too_large: 'The Google image response exceeded the size limit.',
  malformed_response: 'The Google image service answered with data this client does not accept.',
  invalid_parameter: 'The Google image request has a parameter value this client does not accept.',
  cancelled: 'The image request was cancelled.',
});

class GeminiImageError extends Error {
  declare code: string;

  constructor(code) {
    super(MESSAGES[code] ?? MESSAGES.malformed_response);
    this.name = 'GeminiImageError';
    this.code = code;
  }
}

function error(code) {
  return new GeminiImageError(code);
}

function isNonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function endpoint(baseUrl, model) {
  const base = isNonblank(baseUrl) ? baseUrl.trim().replace(/\/+$/, '') : DEFAULT_BASE_URL;
  return `${base}/models/${encodeURIComponent(model)}:generateImages`;
}

function discard(response) {
  try {
    const cancel = response && response.body && response.body.cancel;
    if (typeof cancel !== 'function') return;
    const settled = cancel.call(response.body);
    if (settled && typeof settled.then === 'function') settled.then(() => {}, () => {});
  } catch {
    /* a refused answer is already decided */
  }
}

// T26 (S20): only the STATUS of a refused answer is read, never its body, and it is mapped to the
// classes the tool reports: a rejected key (401/403), an exhausted quota or rate limit (429, which is
// Gemini's own `RESOURCE_EXHAUSTED` status) and a model the service does not know (404).
const REFUSAL_CODES = Object.freeze({
  401: 'auth_rejected',
  403: 'auth_rejected',
  404: 'model_unknown',
  429: 'rate_limited',
});

async function perform(fetchImpl, url, init) {
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch {
    if (init && init.signal && init.signal.aborted === true) throw error('cancelled');
    throw error('request_failed');
  }
  if (!response || typeof response !== 'object') throw error('malformed_response');
  if (response.status >= 300 && response.status < 400) {
    discard(response);
    throw error('redirect_refused');
  }
  if (response.ok !== true) {
    discard(response);
    throw error(REFUSAL_CODES[response.status] ?? 'backend_rejected');
  }
  return response;
}

async function readJson(response) {
  let text;
  try {
    text = await response.text();
  } catch {
    throw error('malformed_response');
  }
  if (typeof text !== 'string') throw error('malformed_response');
  if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) throw error('too_large');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw error('malformed_response');
  }
  if (!isPlainObject(parsed)) throw error('malformed_response');
  return parsed;
}

function requestBody(params) {
  if (hasOwn(params, 'imageSize') && !IMAGE_SIZES.includes(params.imageSize)) throw error('invalid_parameter');
  if (hasOwn(params, 'aspectRatio') && !ASPECT_RATIO.test(params.aspectRatio)) throw error('invalid_parameter');
  const imageGenerationConfig: { numberOfImages: any; aspectRatio: any; imageSize?: any } = {
    numberOfImages: hasOwn(params, 'n') ? params.n : 1,
    aspectRatio: hasOwn(params, 'aspectRatio') ? params.aspectRatio : '1:1',
  };
  if (hasOwn(params, 'imageSize')) imageGenerationConfig.imageSize = params.imageSize;
  return { prompt: params.prompt, imageGenerationConfig };
}

function imageFrom(item) {
  if (!isPlainObject(item) || !isPlainObject(item.image)) return null;
  const base64 = item.image.imageBytes;
  if (typeof base64 !== 'string' || base64.trim().length === 0) return null;
  const mimeType = isNonblank(item.image.mimeType) ? item.image.mimeType : 'image/png';
  return { base64, mimeType };
}

// One generation through this wire: the resolved key, the stored model, the validated parameters and
// the caller's deadline and network seam. Each is checked where it is used.
interface GeminiWireOptions {
  apiKey?: any;
  model?: any;
  params?: any;
  signal?: any;
  fetchImpl?: any;
  baseUrl?: any;
}

async function generate({ apiKey, model = DEFAULT_MODEL, params = {}, signal, fetchImpl = fetch, baseUrl }: GeminiWireOptions = {}) {
  if (!isNonblank(apiKey)) throw error('missing_key');
  const input: any = isPlainObject(params) ? params : {};
  if (!isNonblank(input.prompt)) throw error('malformed_response');

  const response = await perform(fetchImpl, endpoint(baseUrl, model), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(requestBody(input)),
    signal,
    redirect: 'error',
  });
  const json = await readJson(response);
  const items = Array.isArray(json.generatedImages) ? json.generatedImages : [];
  const images = items.map(imageFrom).filter(Boolean);
  if (images.length === 0) throw error('malformed_response');
  return { images };
}

module.exports = {
  ASPECT_RATIO,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  ID,
  IMAGE_SIZES,
  LABEL,
  MAX_RESPONSE_BYTES,
  MODELS,
  PARAMETERS,
  GeminiImageError,
  generate,
};
