'use strict';
// T11 (S8 — image-generation): the OpenAI image wire.
//
// This adapter speaks the OpenAI Images API that Pi's `openai` provider already
// authenticates: the key is awaited from Pi in the request path, never read from our
// environment and never supplied by the caller. Text requests POST JSON to
// `/images/generations`; requests with input images POST multipart to `/images/edits`.
//
// Only the gpt-image family is advertised. These routes do not take `response_format`:
// gpt-image answers with base64 images by default, and sending the field would be a
// wire contract this client does not implement. `redirect: 'error'` makes fetch refuse
// a redirect before it is followed. Every failure is one fixed sentence: no body, URL,
// key, field value, raw TypeError or attacker-shaped key reaches an answer.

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
  request_failed: 'The OpenAI image request could not reach the image service.',
  redirect_refused: 'The OpenAI image service answered with an unexpected redirect.',
  auth_rejected: 'The OpenAI image key was rejected.',
  rate_limited: 'The OpenAI image service reported an exhausted quota or a rate limit.',
  model_unknown: 'The OpenAI image service does not know the model this request names.',
  backend_rejected: 'The OpenAI image service refused the request.',
  too_large: 'The OpenAI image response exceeded the size limit.',
  malformed_response: 'The OpenAI image service answered with data this client does not accept.',
  cancelled: 'The image request was cancelled.',
  unavailable: 'This runtime cannot build an image edit request.',
});

class OpenAiWireError extends Error {
  declare code: string;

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

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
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

// T26 (S20): the STATUS is the only signal read off a refused answer — never its body — and it is
// mapped to the three classes the tool must be able to tell apart: a rejected credential (401/403),
// an exhausted quota or rate limit (429) and a model the service does not know (404). Everything else
// stays the one backend refusal.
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

function imageFrom(item, format) {
  if (!isPlainObject(item)) return null;
  const revisedPrompt = typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined;
  if (typeof item.b64_json === 'string' && item.b64_json.trim().length > 0) {
    return { base64: item.b64_json, mimeType: mimeFor(format), ...(revisedPrompt ? { revisedPrompt } : {}) };
  }
  if (typeof item.url === 'string' && item.url.trim().length > 0) {
    return { url: item.url, ...(revisedPrompt ? { revisedPrompt } : {}) };
  }
  return null;
}

function bytesFor(image) {
  if (!isPlainObject(image)) return null;
  if (image.bytes instanceof Uint8Array) return image.bytes;
  if (image.data instanceof Uint8Array) return image.data;
  if (typeof image.base64 === 'string') return Buffer.from(image.base64, 'base64');
  return null;
}

function formRequest(model, params) {
  const form = new FormData();
  form.append('model', model);
  form.append('prompt', params.prompt);
  form.append('n', String(hasOwn(params, 'n') ? params.n : 1));
  if (hasOwn(params, 'size')) form.append('size', params.size);
  if (hasOwn(params, 'quality')) form.append('quality', params.quality);
  if (hasOwn(params, 'outputFormat')) form.append('output_format', params.outputFormat);
  if (hasOwn(params, 'background')) form.append('background', params.background);

  const images = params.images;
  const field = images.length > 1 ? 'image[]' : 'image';
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    const bytes = bytesFor(image);
    if (!bytes || bytes.length === 0) throw error('malformed_response');
    const mimeType = isNonblank(image.mimeType) ? image.mimeType : 'image/png';
    const name = isNonblank(image.filename)
      ? image.filename
      : `input-${index + 1}.${extensionFor(mimeType)}`;
    form.append(field, new Blob([bytes], { type: mimeType }), name);
  }
  return form;
}

function jsonRequest(model, params) {
  const body: {
    model: any;
    prompt: any;
    n: any;
    size?: any;
    quality?: any;
    output_format?: any;
    background?: any;
  } = {
    model,
    prompt: params.prompt,
    n: hasOwn(params, 'n') ? params.n : 1,
  };
  if (hasOwn(params, 'size')) body.size = params.size;
  if (hasOwn(params, 'quality')) body.quality = params.quality;
  if (hasOwn(params, 'outputFormat')) body.output_format = params.outputFormat;
  if (hasOwn(params, 'background')) body.background = params.background;
  return body;
}

// One generation through this wire: the resolved key, the stored model, the validated parameters and
// the caller's deadline and network seam. Each is checked where it is used.
interface OpenAiWireOptions {
  apiKey?: any;
  model?: any;
  params?: any;
  signal?: any;
  fetchImpl?: any;
  baseUrl?: any;
}

async function generate({ apiKey, model = DEFAULT_MODEL, params = {}, signal, fetchImpl = fetch, baseUrl }: OpenAiWireOptions = {}) {
  if (!isNonblank(apiKey)) throw error('missing_key');
  const input: any = isPlainObject(params) ? params : {};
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

  const response = await perform(fetchImpl, url, {
    method: 'POST',
    headers,
    body,
    signal,
    redirect: 'error',
  });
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
