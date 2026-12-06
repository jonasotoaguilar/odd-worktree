'use strict';
// T2 (S2, S3 — image-generation): the bounded Codex Responses transport behind the
// ChatGPT subscription slice.
//
// This module owns ONE outbound request and ONE inbound stream:
// - the endpoint is a fixed constant. There is no second route, no `baseUrl` and no
//   caller-supplied URL, so a backend answer can never move the credential elsewhere.
//   Redirects are refused rather than followed, for the same reason.
// - the credential is the caller's access token, placed in the one `authorization`
//   header the private route expects, beside the account header. It is never logged,
//   never returned and never part of an error: every failure is one of the fixed codes
//   below with a fixed sentence, and no backend body, URL, frame or prompt is attached.
// - the body is bounded twice: the raw stream stops the call past `maxResponseBytes`,
//   and the decoded image past `maxImageBytes` (32 MiB). The raw cap is deliberately
//   larger than the base64 of the image cap, so the image bound decides a well-formed
//   answer.
// - the read settles PROMPTLY. An abort wakes the pending read instead of waiting for a
//   frame that never comes, and a valid `response.completed` ends the read at once even
//   when the backend leaves the connection open. In both cases the body is cancelled
//   without awaiting it, and a read the transport walked away from is never allowed to
//   become an unhandled rejection.
// - the stream is the observed SSE protocol: `data:` frames carrying JSON events. Frames
//   are assembled from an array of pieces and joined once, so each decoded character is
//   scanned and normalised once no matter how many chunks carry it; partial frames,
//   partial UTF-8 sequences (one shared streaming decoder) and any chunk boundary are
//   ordinary. Exactly one completed `image_generation_call` — a done item, or the final
//   `response.output` when no done item was sent — and a completed response are required,
//   identical serializations are one image, and contradictory terminal statuses are
//   refused. Nothing is replayed or retried.
// - the image is validated before it is returned: canonical base64 (including pad bits),
//   exactly the announced decoded length, and a structurally valid PNG — signature, one
//   13-byte IHDR with sane bounded dimensions, at least one nonempty IDAT, and a final
//   IEND that ends the buffer — unless the caller asked for jpeg or webp, where the format's own
//   signature (and, for jpeg, its end marker) is all this transport claims to have read: T32 (S30)
//   puts `output_format` and `background` in the `image_generation` tool declaration, so the bytes
//   that come back are the format that was asked for. Structure only: nothing here decodes zlib or
//   claims that the pixels are valid. A URL, a data URL, an HTML error page or a second image is
//   refused as data this client does not accept.
//
// `onStage` is optional progress over three local names only ('requesting', 'streaming',
// 'complete'); a throwing callback cannot break a request that is already in flight.
// `signal` carries the caller's whole-operation deadline: the module sets no timer of
// its own, and an aborted signal answers `cancelled` without a second attempt.
//
// `limits` is a test seam for the two bounds; production callers never pass it.

const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');

// The one private route this client speaks. Fixed, never composed from input.
const SUBSCRIPTION_ENDPOINT = 'https://chatgpt.com/backend-api/codex/responses';
// The backend-selected image model the observed wire format carries, and the model a caller gets
// when it names none.
const RESPONSE_MODEL = 'gpt-6-astra';
// What the request asks the tool for; a completed call must decode to one.
const OUTPUT_FORMAT = 'png';
// T32 (S30): the formats and backgrounds the Responses `image_generation` tool declaration accepts.
// `png` is the default this transport asks for, so a caller that names neither keeps the observed body.
const OUTPUT_FORMATS = Object.freeze(['png', 'jpeg', 'webp']);
const BACKGROUNDS = Object.freeze(['transparent', 'opaque', 'auto']);
// The observed accept for a streamed Responses call.
const ACCEPT = 'text/event-stream';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR_LENGTH = 13;
const PNG_MAX_DIMENSION = 0x7fffffff;
const PNG_BIT_DEPTHS = [1, 2, 4, 8, 16];
const PNG_COLOR_TYPES = [0, 2, 3, 4, 6];
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const CHUNK_TYPE = /^[A-Za-z]{4}$/;

const DEFAULT_LIMITS = Object.freeze({
  // The base64 of 32 MiB plus room for the frames around it.
  maxResponseBytes: 48 * 1024 * 1024,
  maxImageBytes: 32 * 1024 * 1024,
});

// Short, fixed instructions: one image, through the tool, no prose.
const INSTRUCTIONS = 'Create exactly one image with the image_generation tool from the user prompt, and reply with no other content.';

// The only progress a caller can be told, and the only words it ever hears.
const STAGES = Object.freeze(['requesting', 'streaming', 'complete']);

// ONE fixed sentence per failure. Nothing from the request or the answer is formatted in.
const MESSAGES = Object.freeze({
  missing_auth: 'No ChatGPT subscription credentials were provided.',
  invalid_prompt: 'The image prompt must be a nonblank string.',
  invalid_model: 'The image model must be named as a nonblank string.',
  invalid_format: 'The image output format must be png, jpeg or webp.',
  invalid_background: 'The image background must be transparent, opaque or auto.',
  invalid_image: 'A reference image must carry a MIME type and its bytes as base64.',
  cancelled: 'The image request was cancelled.',
  request_failed: 'The image request could not reach the image service.',
  redirect_refused: 'The image service answered with an unexpected redirect.',
  auth_rejected: 'The ChatGPT subscription login was rejected.',
  rate_limited: 'The image service reported an exhausted quota or a rate limit.',
  model_unknown: 'The image service does not know the model this request names.',
  backend_rejected: 'The image service refused the request.',
  too_large: 'The image response exceeded the size limit.',
  malformed_response: 'The image service answered with data this client does not accept.',
  incomplete_response: 'The image service did not finish a complete image.',
  generation_failed: 'The image service reported that generation failed.',
});

class SubscriptionImageError extends Error {
  declare code: string;

  constructor(code) {
    super(MESSAGES[code]);
    this.name = 'SubscriptionImageError';
    this.code = code;
  }
}

function malformed() {
  return new SubscriptionImageError('malformed_response');
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isAborted(signal) {
  return Boolean(signal) && signal.aborted === true;
}

// Progress is best effort: a caller's renderer never decides the outcome of a request.
function reportStage(onStage, stage) {
  if (typeof onStage !== 'function' || !STAGES.includes(stage)) return;
  try {
    onStage(stage);
  } catch {
    /* the caller's own failure is not ours */
  }
}

// The observed request body. No session, cache or correlation key beyond the client's
// own per-request id header: nothing here ties one generation to another. `model` is
// the routing model the caller named, or the observed default. T32 (S30): the
// `image_generation` tool declaration carries the output format the call asks for and, only when the
// caller named one, the background — both are fields that declaration documents, and neither is
// invented here. The default (png, no background field) is the body the observed wire already had.
// The caller's two options for the request body, plus the reference images it carries. Each is
// checked below: an unknown value is refused, never formatted into the wire.
interface RequestBodyOptions {
  outputFormat?: any;
  background?: any;
  images?: any;
}

function requestBody(prompt, model, options: RequestBodyOptions = {}) {
  const outputFormat = options === null || options === undefined || options.outputFormat === undefined ? OUTPUT_FORMAT : options.outputFormat;
  if (!OUTPUT_FORMATS.includes(outputFormat)) throw new SubscriptionImageError('invalid_format');
  const tool: { type: string; output_format: any; background?: any } = { type: 'image_generation', output_format: outputFormat };
  if (options !== null && options !== undefined && options.background !== undefined) {
    if (!BACKGROUNDS.includes(options.background)) throw new SubscriptionImageError('invalid_background');
    tool.background = options.background;
  }
  // Reference images follow the prompt in the same user message, as the backend's own `input_image`
  // data URLs; a call without any sends exactly the body it always sent.
  const content: any[] = [{ type: 'input_text', text: prompt }];
  const images = options === null || options === undefined || !Array.isArray(options.images) ? [] : options.images;
  for (const image of images) {
    if (image === null || typeof image !== 'object' || !isNonblankString(image.mimeType) || !isNonblankString(image.base64)) {
      throw new SubscriptionImageError('invalid_image');
    }
    content.push({ type: 'input_image', image_url: `data:${image.mimeType};base64,${image.base64}` });
  }
  return {
    model,
    store: false,
    stream: true,
    instructions: INSTRUCTIONS,
    input: [{ role: 'user', content }],
    tools: [tool],
    tool_choice: 'auto',
    parallel_tool_calls: false,
    text: { verbosity: 'low' },
  };
}

// The one header set. A test asserts this is ALL of it.
function requestHeaders(accessToken, accountId, requestId) {
  return {
    authorization: `Bearer ${accessToken}`,
    'chatgpt-account-id': accountId,
    'content-type': 'application/json',
    accept: ACCEPT,
    'openai-beta': 'responses=experimental',
    originator: 'pi',
    'user-agent': 'pi-odd-worktree',
    'x-client-request-id': requestId,
  };
}

// Best effort only: release the connection of an answer this client will not read.
function discardBody(response) {
  try {
    const cancel = response && response.body && response.body.cancel;
    if (typeof cancel !== 'function') return;
    const settled = cancel.call(response.body);
    // A refused answer's cancellation is never allowed to surface as an unhandled rejection.
    if (settled && typeof settled.then === 'function') settled.then(() => {}, () => {});
  } catch {
    /* nothing about a refused answer is worth reporting */
  }
}

// A chunk as bytes, or null when it is not bytes this parser understands.
function chunkBytes(chunk) {
  if (typeof chunk === 'string') return Buffer.from(chunk, 'utf8');
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (chunk && ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return null;
}

// The body read as a sequence of `{ done, value }` pulls, whichever protocol it speaks.
function createReader(body) {
  if (!body || typeof body !== 'object') throw malformed();
  if (typeof body.getReader === 'function') {
    let reader;
    try {
      reader = body.getReader();
    } catch {
      throw malformed();
    }
    if (!reader || typeof reader.read !== 'function') throw malformed();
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
      throw malformed();
    }
    if (!iterator || typeof iterator.next !== 'function') throw malformed();
    return {
      next: () => iterator.next(),
      cancel: () => (typeof iterator.return === 'function' ? iterator.return() : undefined),
    };
  }
  throw malformed();
}

// Cancel without awaiting: a stalled source must never delay the answer, and its own
// failure is swallowed. The promise is given a handler so a late rejection stays quiet.
function cancelReader(reader) {
  try {
    const settled = reader.cancel();
    if (settled && typeof settled.then === 'function') settled.then(() => {}, () => {});
  } catch {
    /* the answer is already decided */
  }
}

// The abort wake-up a pending read races against, with its listener removed afterwards.
const ABORTED = Symbol('aborted');

function abortGate(signal) {
  if (!signal || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function') return null;
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  const onAbort = () => release(ABORTED);
  signal.addEventListener('abort', onAbort, { once: true });
  return {
    promise,
    release: () => {
      try {
        signal.removeEventListener('abort', onAbort);
      } catch {
        /* a hostile signal object is not worth a failure */
      }
    },
  };
}

// Canonical base64: the pad bits of the last data character must be zero, so exactly one
// encoding exists for the bytes and a re-padded look-alike is refused.
function isCanonicalBase64(text) {
  if (text.endsWith('==')) return (BASE64_ALPHABET.indexOf(text[text.length - 3]) & 0x0f) === 0;
  if (text.endsWith('=')) return (BASE64_ALPHABET.indexOf(text[text.length - 2]) & 0x03) === 0;
  return true;
}

// Structural PNG only: signature, one 13-byte IHDR with sane bounded dimensions, at least
// one nonempty IDAT, and a final IEND that ends the buffer exactly. Chunk CRCs and the
// compressed pixel data are NOT decoded, so this never claims that the image is valid —
// only that it has the shape of a PNG this client is willing to hand on.
function assertPngStructure(bytes) {
  if (bytes.length <= PNG_SIGNATURE.length) throw malformed();
  if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) throw malformed();

  let offset = PNG_SIGNATURE.length;
  let sawHeader = false;
  let sawData = false;

  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const next = dataStart + length + 4; // data, then the CRC
    if (!CHUNK_TYPE.test(type) || next > bytes.length) throw malformed();

    if (!sawHeader) {
      if (type !== 'IHDR' || length !== PNG_IHDR_LENGTH) throw malformed();
      const width = bytes.readUInt32BE(dataStart);
      const height = bytes.readUInt32BE(dataStart + 4);
      if (width === 0 || height === 0 || width > PNG_MAX_DIMENSION || height > PNG_MAX_DIMENSION) throw malformed();
      const depth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      const compression = bytes[dataStart + 10];
      const filter = bytes[dataStart + 11];
      const interlace = bytes[dataStart + 12];
      if (!PNG_BIT_DEPTHS.includes(depth) || !PNG_COLOR_TYPES.includes(colorType)) throw malformed();
      if (compression !== 0 || filter !== 0 || interlace > 1) throw malformed();
      sawHeader = true;
    } else if (type === 'IEND') {
      // The buffer must end with the end chunk: nothing may follow it.
      if (!sawData || length !== 0 || next !== bytes.length) throw malformed();
      return;
    } else if (type === 'IDAT') {
      if (length === 0) throw malformed();
      sawData = true;
    }

    offset = next;
  }

  throw malformed(); // no IEND, or a truncated chunk
}

// T32 (S30): a non-PNG answer is checked for the signature its own format carries and nothing more.
// The tool checks the structure of what it saves, and this transport never claims more than the
// header it read; a body in no format this client asked for, or a truncated one, is refused.
function assertFormatHeader(bytes, outputFormat) {
  if (outputFormat === 'png') {
    assertPngStructure(bytes);
    return;
  }
  if (outputFormat === 'jpeg') {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw malformed();
    if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) throw malformed();
    return;
  }
  if (bytes.length < 16 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') throw malformed();
  if (bytes.readUInt32LE(4) + 8 > bytes.length) throw malformed();
}

// Strict base64 -> structurally valid image bytes, bounded before anything is allocated.
function decodeImage(result, maxImageBytes, outputFormat = OUTPUT_FORMAT) {
  if (typeof result !== 'string' || result.length === 0) throw malformed();
  if (result.length % 4 !== 0 || !BASE64.test(result) || !isCanonicalBase64(result)) throw malformed();
  const padding = result.endsWith('==') ? 2 : result.endsWith('=') ? 1 : 0;
  const decodedLength = (result.length / 4) * 3 - padding;
  if (decodedLength > maxImageBytes) throw new SubscriptionImageError('too_large');
  const bytes = Buffer.from(result, 'base64');
  if (bytes.length !== decodedLength) throw malformed();
  assertFormatHeader(bytes, outputFormat);
  return bytes;
}

// One SSE stream, read under both bounds until it ends or a completed response arrives.
async function readStream(response, signal, limits, outputFormat) {
  const reader = createReader(response && response.body);
  const gate = abortGate(signal);
  const decoder = new TextDecoder();

  // Frame assembly: pieces are joined once, and only one of `held`/`crHeld` "one
  // character we cannot classify yet" carries survives a chunk.
  let parts = [];
  let held = '';
  let crHeld = '';
  let received = 0;
  let completed = false;
  let images = 0;
  let imageBytes = null;
  let lastImage = null;
  let eof = false;

  const sameImage = (left, right) => Boolean(left) && Boolean(right)
    && left.id === right.id
    && left.result === right.result;

  const collect = (item) => {
    if (!item || typeof item !== 'object' || item.type !== 'image_generation_call') return;
    // `output_item.done` IS the completion event: a done item that states no status is
    // complete, and only an explicit non-completed status is refused.
    if (item.status !== undefined && item.status !== 'completed') return;
    if (images > 0 && sameImage(lastImage, item)) return; // the same image, serialized again
    images += 1;
    if (images > 1) throw malformed(); // the response carried a second image
    imageBytes = decodeImage(item.result, limits.maxImageBytes, outputFormat);
    lastImage = { id: item.id, result: item.result };
  };

  const observe = (event) => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw malformed();
    const type = typeof event.type === 'string' ? event.type : '';
    if (type === 'response.output_item.done') {
      collect(event.item);
      return;
    }
    if (type === 'error' || type === 'response.failed') throw new SubscriptionImageError('generation_failed');
    if (type === 'response.incomplete') throw new SubscriptionImageError('incomplete_response');
    if (type !== 'response.completed') return;

    const final = event.response;
    const stated = final && typeof final === 'object' ? final.status : undefined;
    if (stated !== undefined && typeof stated !== 'string') throw malformed();
    if (typeof stated === 'string' && stated !== 'completed') {
      // A terminal event that contradicts itself is refused, never read as success.
      throw new SubscriptionImageError(stated === 'incomplete' ? 'incomplete_response' : 'generation_failed');
    }
    if (images === 0 && final && Array.isArray(final.output)) {
      for (const item of final.output) collect(item);
    }
    completed = true;
  };

  const handleFrame = (frame) => {
    if (frame === '') return;
    const data = [];
    for (const line of frame.split('\n')) {
      if (line === '' || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;
      const value = line.slice(5);
      data.push(value.startsWith(' ') ? value.slice(1) : value);
    }
    if (data.length === 0) return;
    const raw = data.join('\n');
    if (raw.trim() === '[DONE]') return;
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      throw malformed();
    }
    observe(event);
  };

  // Each decoded character is normalised and scanned once: only the new text plus the
  // one held character is examined, and the frame's pieces are joined once.
  const feed = (text) => {
    if (text === '' && crHeld === '' && held === '') return;
    let value = crHeld === '' ? text : crHeld + text;
    crHeld = '';
    if (value.endsWith('\r')) {
      crHeld = '\r';
      value = value.slice(0, -1);
    }
    value = value.replace(/\r\n/g, '\n');
    if (held !== '') {
      value = held + value;
      held = '';
    }

    let from = 0;
    while (!completed) {
      const boundary = value.indexOf('\n\n', from);
      if (boundary === -1) break;
      const frame = parts.length === 0 ? value.slice(from, boundary) : parts.join('') + value.slice(from, boundary);
      parts = [];
      handleFrame(frame);
      from = boundary + 2;
    }
    if (completed) return; // the terminal frame ended the read

    let rest = value.slice(from);
    if (rest.endsWith('\n')) {
      held = '\n';
      rest = rest.slice(0, -1);
    }
    if (rest !== '') parts.push(rest);
  };

  const flush = () => {
    const tail = parts.join('') + held + crHeld;
    parts = [];
    held = '';
    crHeld = '';
    if (tail.trim() !== '') handleFrame(tail);
  };

  try {
    while (!completed) {
      if (isAborted(signal)) throw new SubscriptionImageError('cancelled');
      const read = Promise.resolve().then(() => reader.next());
      // A read the race walks away from must never become an unhandled rejection.
      read.catch(() => {});
      let outcome;
      try {
        outcome = gate ? await Promise.race([read, gate.promise]) : await read;
      } catch (error) {
        if (error instanceof SubscriptionImageError) throw error;
        throw new SubscriptionImageError(isAborted(signal) ? 'cancelled' : 'request_failed');
      }
      if (outcome === ABORTED) throw new SubscriptionImageError('cancelled');
      if (!outcome || outcome.done === true) {
        eof = true;
        break;
      }
      const bytes = chunkBytes(outcome.value);
      if (!bytes) throw malformed();
      received += bytes.byteLength;
      if (received > limits.maxResponseBytes) throw new SubscriptionImageError('too_large');
      feed(decoder.decode(bytes, { stream: true }));
    }
    if (!completed) {
      feed(decoder.decode());
      flush();
    }
  } finally {
    if (gate) gate.release();
    // A read stopped early (a completed response, an abort, a refusal) releases the body
    // without waiting for it, so a stalled source can never hold the answer.
    if (!eof) cancelReader(reader);
  }

  if (isAborted(signal)) throw new SubscriptionImageError('cancelled');
  if (!completed) throw new SubscriptionImageError('incomplete_response');
  if (images !== 1 || imageBytes === null) throw new SubscriptionImageError('incomplete_response');
  return imageBytes;
}

// The subscription slice's one request: the prompt in, one image out — the format the call asks for
// (png by default), and the background only when the call or the settings block named one.
// The whole request this client is handed: what to generate, the credential the caller resolved, the
// caller's deadline and progress sink, and the seam it reaches the network through. Nothing here is
// trusted — each field is checked where it is used.
interface SubscriptionRequestOptions {
  prompt?: any;
  model?: any;
  accessToken?: any;
  accountId?: any;
  signal?: any;
  onStage?: any;
  fetchImpl?: any;
  limits?: any;
  outputFormat?: any;
  background?: any;
  images?: any;
}

async function requestSubscriptionImage(options: SubscriptionRequestOptions = {}) {
  const {
    prompt,
    model = RESPONSE_MODEL,
    accessToken,
    accountId,
    signal,
    onStage,
    fetchImpl = globalThis.fetch,
    limits,
    outputFormat,
    background,
    images,
  } = options;

  if (!isNonblankString(prompt)) throw new SubscriptionImageError('invalid_prompt');
  // Only an omitted model falls back to the default: an empty or non-string one is refused, never
  // silently replaced with a model the caller did not ask for.
  if (!isNonblankString(model)) throw new SubscriptionImageError('invalid_model');
  if (!isNonblankString(accessToken) || !isNonblankString(accountId)) {
    throw new SubscriptionImageError('missing_auth');
  }
  if (isAborted(signal)) throw new SubscriptionImageError('cancelled');
  if (typeof fetchImpl !== 'function') throw new SubscriptionImageError('request_failed');

  const bounds = { ...DEFAULT_LIMITS, ...(limits && typeof limits === 'object' ? limits : {}) };
  // T32 (S30): the body is built here, before the request, so an option this tool declares but this
  // client cannot send is refused without spending a request.
  const body = requestBody(prompt, model, { outputFormat, background, images });
  const format = outputFormat === undefined ? OUTPUT_FORMAT : outputFormat;

  reportStage(onStage, 'requesting');

  let response;
  try {
    response = await fetchImpl(SUBSCRIPTION_ENDPOINT, {
      method: 'POST',
      headers: requestHeaders(accessToken, accountId, crypto.randomUUID()),
      body: JSON.stringify(body),
      redirect: 'manual',
      signal,
    });
  } catch {
    throw new SubscriptionImageError(isAborted(signal) ? 'cancelled' : 'request_failed');
  }

  // Only an integer HTTP status is a status; anything else is refused, never read.
  // T26 (S20): the status is the ONLY signal taken from a refused answer, and it is mapped to the
  // classes the tool reports: a rejected login (401/403), an exhausted quota or rate limit (429) and a
  // routing model the service does not know (404). The body is never inspected.
  const status = response && Number.isInteger(response.status) ? response.status : 0;
  if (status >= 300 && status < 400) {
    discardBody(response);
    throw new SubscriptionImageError('redirect_refused');
  }
  if (status === 401 || status === 403) {
    discardBody(response);
    throw new SubscriptionImageError('auth_rejected');
  }
  if (status === 429) {
    discardBody(response);
    throw new SubscriptionImageError('rate_limited');
  }
  if (status === 404) {
    discardBody(response);
    throw new SubscriptionImageError('model_unknown');
  }
  if (status < 200 || status >= 300) {
    discardBody(response);
    throw new SubscriptionImageError('backend_rejected');
  }
  if (isAborted(signal)) {
    discardBody(response);
    throw new SubscriptionImageError('cancelled');
  }

  reportStage(onStage, 'streaming');
  const bytes = await readStream(response, signal, bounds, format);
  reportStage(onStage, 'complete');
  return { bytes };
}

module.exports = {
  requestSubscriptionImage,
  SubscriptionImageError,
  SUBSCRIPTION_ENDPOINT,
  DEFAULT_LIMITS,
  // The model this transport asks the backend for. Exported because it is also the routing id
  // `/image-generation` prefers as the codex default (S13), and one id with two spellings is one too many.
  RESPONSE_MODEL,
};
