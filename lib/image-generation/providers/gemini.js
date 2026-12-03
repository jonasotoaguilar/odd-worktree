'use strict';
// T11 (S8 — image-generation): the Google Gemini image wire.
//
// This adapter speaks the Google image endpoint Pi's `google` provider already
// authenticates: the API key is resolved by Pi, never read from our environment.
// Requests POST to `/models/<id>:generateImages` with `aspectRatio` and an optional
// `1K`/`2K`/`4K` image size. The key travels in `x-goog-api-key`, never in a URL, and
// every failure is fixed here so no response body or key can reach an error.
//
// `generate()` builds one request from already-validated parameters. The roster in
// `./index.js` owns parameter refusal, model choice and readiness; this module does
// not probe or list anything.

const ID = 'google';
const LABEL = 'Google Gemini';
const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_MODEL = 'imagen-4.0-generate-001';
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const IMAGE_SIZES = Object.freeze(['1K', '2K', '4K']);
const ASPECT_RATIO = /^[0-9]{1,2}:[0-9]{1,2}$/;

const PARAMETERS = Object.freeze(['prompt', 'aspectRatio', 'imageSize', 'n']);
const MODELS = Object.freeze([
  Object.freeze({
    id: 'imagen-4.0-generate-001',
    label: 'Imagen 4',
    capabilities: Object.freeze(['text-to-image']),
    parameters: PARAMETERS,
  }),
  Object.freeze({
    id: 'imagen-4.0-fast-generate-001',
    label: 'Imagen 4 Fast',
    capabilities: Object.freeze(['text-to-image']),
    parameters: PARAMETERS,
  }),
  Object.freeze({
    id: 'imagen-4.0-ultra-generate-001',
    label: 'Imagen 4 Ultra',
    capabilities: Object.freeze(['text-to-image']),
    parameters: PARAMETERS,
  }),
]);

const MESSAGES = Object.freeze({
  missing_key: 'The Google image request has no API key from Pi.',
  request_failed: 'The Google image request could not reach the image service.',
  redirect_refused: 'The Google image service answered with an unexpected redirect.',
  auth_rejected: 'The Google image key was rejected.',
  backend_rejected: 'The Google image service refused the request.',
  too_large: 'The Google image response exceeded the size limit.',
  malformed_response: 'The Google image service answered with data this client does not accept.',
  invalid_parameter: 'The Google image request has a parameter value this client does not accept.',
  cancelled: 'The image request was cancelled.',
});

class GeminiImageError extends Error {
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
    throw error(response.status === 401 || response.status === 403 ? 'auth_rejected' : 'backend_rejected');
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
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
    throw error('too_large');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw error('malformed_response');
  }
}

function requestBody(params) {
  if (isNonblank(params.imageSize) && !IMAGE_SIZES.includes(params.imageSize)) throw error('invalid_parameter');
  if (isNonblank(params.aspectRatio) && !ASPECT_RATIO.test(params.aspectRatio)) throw error('invalid_parameter');
  const imageGenerationConfig = {
    numberOfImages: Number.isInteger(params.n) && params.n > 0 ? params.n : 1,
    aspectRatio: isNonblank(params.aspectRatio) ? params.aspectRatio : '1:1',
  };
  if (isNonblank(params.imageSize)) imageGenerationConfig.imageSize = params.imageSize;
  return { prompt: params.prompt, imageGenerationConfig };
}

function imageFrom(item) {
  if (!item || typeof item !== 'object' || !item.image || typeof item.image !== 'object') return null;
  const base64 = item.image.imageBytes;
  if (typeof base64 !== 'string' || base64.trim().length === 0) return null;
  const mimeType = isNonblank(item.image.mimeType) ? item.image.mimeType : 'image/png';
  return { base64, mimeType };
}

async function generate({ apiKey, model = DEFAULT_MODEL, params = {}, signal, fetchImpl = fetch, baseUrl } = {}) {
  if (!isNonblank(apiKey)) throw error('missing_key');
  const input = params !== null && typeof params === 'object' ? params : {};
  if (!isNonblank(input.prompt)) throw error('malformed_response');

  const response = await perform(fetchImpl, endpoint(baseUrl, model), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(requestBody(input)),
    signal,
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
