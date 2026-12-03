'use strict';
// T11 (S8 — image-generation): the OpenAI image wire.
//
// This adapter speaks the OpenAI Images API that Pi's `openai` provider already
// authenticates: the API key is resolved by Pi, never read from our environment. Text
// requests POST JSON to `/images/generations`; requests with input images POST
// multipart to `/images/edits`. The endpoint and every failure are fixed here, so a
// backend answer cannot move the credential or put a response body in an error.
//
// `generate()` builds one request from already-validated parameters. The roster in
// `./index.js` owns parameter refusal, model choice and readiness; this module does
// not probe or list anything.

const ID = 'openai';
const LABEL = 'OpenAI';
const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-image-1';
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

const GPT_IMAGE_PARAMETERS = Object.freeze([
  'prompt',
  'size',
  'quality',
  'n',
  'images',
  'outputFormat',
  'background',
]);

const MODELS = Object.freeze([
  Object.freeze({
    id: 'gpt-image-1',
    label: 'GPT Image 1',
    capabilities: Object.freeze(['text-to-image', 'image-edit']),
    parameters: GPT_IMAGE_PARAMETERS,
  }),
  Object.freeze({
    id: 'gpt-image-1-mini',
    label: 'GPT Image 1 Mini',
    capabilities: Object.freeze(['text-to-image', 'image-edit']),
    parameters: GPT_IMAGE_PARAMETERS,
  }),
]);
const PARAMETERS = GPT_IMAGE_PARAMETERS;

const MESSAGES = Object.freeze({
  missing_key: 'The OpenAI image request has no API key from Pi.',
  request_failed: 'The OpenAI image request could not reach the image service.',
  redirect_refused: 'The OpenAI image service answered with an unexpected redirect.',
  auth_rejected: 'The OpenAI image key was rejected.',
  backend_rejected: 'The OpenAI image service refused the request.',
  too_large: 'The OpenAI image response exceeded the size limit.',
  malformed_response: 'The OpenAI image service answered with data this client does not accept.',
  cancelled: 'The image request was cancelled.',
  unavailable: 'This runtime cannot build an image edit request.',
});

class OpenAiWireError extends Error {
  constructor(code) {
    super(MESSAGES[code] ?? MESSAGES.malformed_response);
    this.name = 'OpenAiWireError';
    this.code = code;
  }
}

function error(code) {
  return new OpenAiWireError(code);
}

function isNonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function endpoint(baseUrl, route) {
  const base = isNonblank(baseUrl) ? baseUrl.trim().replace(/\/+$/, '') : DEFAULT_BASE_URL;
  return `${base}${route}`;
}

function mimeFor(format) {
  if (format === 'jpeg') return 'image/jpeg';
  if (format === 'webp') return 'image/webp';
  return 'image/png';
}

function extensionFor(mimeType) {
  if (mimeType === 'image/jpeg') return 'jpg';
  if (mimeType === 'image/webp') return 'webp';
  return 'png';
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
    throw error('request-failed');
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

function imageFrom(item, format) {
  if (!item || typeof item !== 'object') return null;
  const revisedPrompt = typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined;
  if (typeof item.b64_json === 'string' && item.b64_json.trim().length > 0) {
    return { base64: item.b64_json, mimeType: mimeFor(format), ...(revisedPrompt ? { revisedPrompt } : {}) };
  }
  if (typeof item.url === 'string' && item.url.trim().length > 0) {
    return { url: item.url, ...(revisedPrompt ? { revisedPrompt } : {}) };
  }
  return null;
}

function contentTypeFor(image) {
  return isNonblank(image.mimeType) ? image.mimeType : 'image/png';
}

function bytesFor(image) {
  if (image.bytes instanceof Uint8Array) return image.bytes;
  if (image.data instanceof Uint8Array) return image.data;
  if (typeof image.base64 === 'string') return Buffer.from(image.base64, 'base64');
  return null;
}

function formRequest(model, params) {
  const form = new FormData();
  form.append('model', model);
  form.append('prompt', params.prompt);
  form.append('n', String(Number.isInteger(params.n) && params.n > 0 ? params.n : 1));
  form.append('response_format', 'b64_json');
  if (isNonblank(params.size)) form.append('size', params.size);
  if (isNonblank(params.quality)) form.append('quality', params.quality);
  if (isNonblank(params.outputFormat)) form.append('output_format', params.outputFormat);
  if (isNonblank(params.background)) form.append('background', params.background);

  const images = params.images;
  const field = images.length > 1 ? 'image[]' : 'image';
  for (let index = 0; index < images.length; index += 1) {
    const bytes = bytesFor(images[index]);
    if (!bytes || bytes.length === 0) throw error('malformed_response');
    const mimeType = contentTypeFor(images[index]);
    const name = isNonblank(images[index].filename)
      ? images[index].filename
      : `input-${index + 1}.${extensionFor(mimeType)}`;
    form.append(field, new Blob([bytes], { type: mimeType }), name);
  }
  return form;
}

function jsonRequest(model, params) {
  const body = {
    model,
    prompt: params.prompt,
    n: Number.isInteger(params.n) && params.n > 0 ? params.n : 1,
    response_format: 'b64_json',
  };
  if (isNonblank(params.size)) body.size = params.size;
  if (isNonblank(params.quality)) body.quality = params.quality;
  if (isNonblank(params.outputFormat)) body.output_format = params.outputFormat;
  if (isNonblank(params.background)) body.background = params.background;
  return body;
}

async function generate({ apiKey, model = DEFAULT_MODEL, params = {}, signal, fetchImpl = fetch, baseUrl } = {}) {
  if (!isNonblank(apiKey)) throw error('missing_key');
  const input = params !== null && typeof params === 'object' ? params : {};
  if (!isNonblank(input.prompt)) throw error('malformed_response');

  const edits = Array.isArray(input.images) && input.images.length > 0;
  if (edits && typeof FormData !== 'function') throw error('unavailable');

  const headers = { authorization: `Bearer ${apiKey}` };
  let body;
  let url;
  if (edits) {
    url = endpoint(baseUrl, '/images/edits');
    body = formRequest(model, input);
  } else {
    url = endpoint(baseUrl, '/images/generations');
    headers['content-type'] = 'application/json';
    body = JSON.stringify(jsonRequest(model, input));
  }

  const response = await perform(fetchImpl, url, { method: 'POST', headers, body, signal });
  const json = await readJson(response);
  const items = Array.isArray(json.data) ? json.data : [];
  const images = items.map((item) => imageFrom(item, input.outputFormat)).filter(Boolean);
  if (images.length === 0) throw error('malformed_response');
  return { images };
}

module.exports = {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  ID,
  LABEL,
  MAX_RESPONSE_BYTES,
  MODELS,
  PARAMETERS,
  OpenAiWireError,
  generate,
};
