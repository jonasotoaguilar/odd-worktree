'use strict';
// T2 (S2, S3 — image-generation): the bounded Codex Responses transport behind the
// ChatGPT subscription slice.
//
// Contract under test, through the module's one public function:
// - ONE fixed private endpoint, one POST, one credential in a Bearer header plus the
//   account header the backend expects, and the observed request body (no session or
//   correlation key beyond the client's own request id);
// - redirects are refused, not followed, and a non-2xx answer is never read;
// - a stalled stream settles at once: on abort, and at a completed response, with the
//   body cancelled and the pending read abandoned without a late unhandled rejection;
// - the stream is bounded in raw bytes and the decoded image in 32 MiB, scanned once
//   rather than once per chunk, and parsed across chunk, line and frame boundaries;
// - exactly one completed `image_generation_call` (a done item, or the final
//   `response.output`) AND a completed response are required, with no replay and no
//   retry; identical serializations are one image, contradictions are refused;
// - the image is a canonical base64 encoding of a structurally valid PNG (IHDR, a
//   nonempty IDAT, IEND) — structure only, pixel validity is never claimed;
// - every failure is a sanitized error: a fixed code, a fixed sentence, and none of the
//   backend's data, URLs, credentials or stream contents.
//
// The transport is driven by a synthetic `fetchImpl`, so nothing here reaches the
// network and a test can split or stall the stream wherever it likes.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  requestSubscriptionImage,
  SubscriptionImageError,
  SUBSCRIPTION_ENDPOINT,
  DEFAULT_LIMITS,
} = require('../../lib/image-generation/subscription.ts');

const TOKEN = 'synthetic-token-not-a-real-credential';
const ACCOUNT = 'synthetic-account';

// --- a structurally valid PNG, built here so no fixture blobs are copied in ---------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value;
  }
  return table;
})();

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function ihdrBytes({ width = 1, height = 1 } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return ihdr;
}

// A complete PNG: signature, IHDR, one nonempty IDAT, IEND. The IDAT bytes are not
// claimed to decode to pixels; the transport never decodes them either.
function pngBytes({ width = 1, height = 1, idat = Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01]) } = {}) {
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdrBytes({ width, height })),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PNG = pngBytes();
const IMAGE_EVENT = {
  type: 'response.output_item.done',
  item: { type: 'image_generation_call', id: 'ig_1', status: 'completed', result: PNG.toString('base64') },
};
const COMPLETED_EVENT = { type: 'response.completed', response: { id: 'resp_1', status: 'completed' } };

// --- synthetic transport helpers ----------------------------------------------------

// The SSE rendering of a list of events, exactly as the endpoint writes it.
function sse(events) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

function bytesOf(text) {
  return Buffer.from(text, 'utf8');
}

// A body that yields the given chunks as a stream, remembering whether anyone read it.
function bodyOf(chunks, record: any = {}) {
  record.started = false;
  record.finished = false;
  const stream = {
    async *[Symbol.asyncIterator]() {
      record.started = true;
      for (const chunkBytes of chunks) yield chunkBytes;
      record.finished = true;
    },
  };
  return { body: stream, record };
}

// A synthetic `fetchImpl` that answers one response and records every call it got.
function stubFetch(answer) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    if (typeof answer === 'function') return answer(url, init);
    return answer;
  };
  return { impl, calls };
}

function responseOf(status, body = null, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    body,
  };
}

// A real ReadableStream at `highWaterMark: 0`, wrapped so a test can see and hold the
// read that is still pending when the transport decides to stop. The source never
// supplies more on its own: a transport that kept reading would wait forever.
function stalledBody(chunks = []) {
  const state = { reads: 0, cancelled: false, pending: null, rejectPending: null, pulls: 0, enqueue: null };
  let controllerRef = null;
  const stream = new ReadableStream({
    start(controller) {
      controllerRef = controller;
      for (const value of chunks) controller.enqueue(new Uint8Array(value));
    },
    pull() {
      state.pulls += 1;
      return new Promise(() => {});
    },
  }, { highWaterMark: 0 });
  state.enqueue = (value) => controllerRef.enqueue(new Uint8Array(value));
  const real = stream.getReader();
  const body = {
    getReader() {
      return {
        read() {
          state.reads += 1;
          if (state.reads === 1) return real.read();
          return new Promise((resolve, reject) => {
            state.pending = resolve;
            state.rejectPending = reject;
          });
        },
        cancel() {
          state.cancelled = true;
          return real.cancel();
        },
      };
    },
  };
  return { body, state };
}

function delay(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

// Every observable effect of one successful call: the one request it made and the bytes
// it returned. `expectedBytes` is the exact image the stream carried.
async function expectSuccess(result, calls, expectedBytes = PNG) {
  assert.ok(Buffer.isBuffer(result.bytes), 'the result carries the decoded bytes as a Buffer');
  assert.deepEqual(result.bytes, expectedBytes);
  assert.deepEqual(Object.keys(result), ['bytes'], 'nothing but the bytes comes back');
  assert.equal(calls.length, 1, 'exactly one request, no replay');
}

// The assertion every failure shares: one sanitized error carrying a fixed code.
async function expectFailure(promise, calls, code, secrets = []) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof SubscriptionImageError, 'a SubscriptionImageError is thrown');
    assert.equal(error.code, code, `the error is ${code}`);
    assert.equal(typeof error.message, 'string');
    assert.ok(error.message.length > 0, 'the error states something');
    assert.equal(error.cause, undefined, 'no cause holds backend data');
    for (const secret of [TOKEN, ACCOUNT, 'chatgpt.com', 'https://', 'http://', ...secrets]) {
      assert.ok(!error.message.includes(secret), `the message must not carry ${secret}`);
      assert.ok(!String(error.stack).includes(secret), `the stack must not carry ${secret}`);
    }
    return true;
  });
  assert.equal(calls.length, 1, 'a failed call is never replayed');
}

function call(impl, extra = {}) {
  return requestSubscriptionImage({
    prompt: 'a lighthouse at dusk',
    accessToken: TOKEN,
    accountId: ACCOUNT,
    fetchImpl: impl,
    ...extra,
  });
}

// --- the request --------------------------------------------------------------------

test('one POST to the fixed endpoint carries the observed body, the credentials and the client headers', async () => {
  const { body } = bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]);
  const { impl, calls } = stubFetch(responseOf(200, body));

  const result = await call(impl, { signal: new AbortController().signal });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, SUBSCRIPTION_ENDPOINT);
  assert.equal(calls[0].url, 'https://chatgpt.com/backend-api/codex/responses');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'manual', 'a redirect is never followed');

  const headers = calls[0].init.headers;
  assert.equal(headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(headers['chatgpt-account-id'], ACCOUNT);
  assert.equal(headers['content-type'], 'application/json');
  assert.equal(headers.accept, 'text/event-stream', 'the observed stream accept, and only it');
  assert.equal(headers['openai-beta'], 'responses=experimental');
  assert.equal(headers.originator, 'pi');
  assert.equal(headers['user-agent'], 'pi-odd-worktree');
  assert.match(
    headers['x-client-request-id'],
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    'the request id is a fresh UUID',
  );

  const { 'x-client-request-id': _requestId, ...rest } = headers;
  assert.deepEqual(rest, {
    authorization: `Bearer ${TOKEN}`,
    'chatgpt-account-id': ACCOUNT,
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'openai-beta': 'responses=experimental',
    originator: 'pi',
    'user-agent': 'pi-odd-worktree',
  }, 'no other header is sent');

  const payload = JSON.parse(calls[0].init.body);
  assert.deepEqual(payload, {
    model: 'gpt-6-astra',
    store: false,
    stream: true,
    instructions: payload.instructions,
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'a lighthouse at dusk' }] }],
    tools: [{ type: 'image_generation', output_format: 'png' }],
    tool_choice: 'auto',
    parallel_tool_calls: false,
    text: { verbosity: 'low' },
  }, 'the observed body, with no session or correlation key');
  assert.equal(typeof payload.instructions, 'string');
  assert.ok(payload.instructions.trim().length > 0);
  assert.match(payload.instructions, /image_generation/, 'the instructions name the tool');
  assert.ok(!('prompt_cache_key' in payload), 'no session-tied correlation is sent');
  assert.ok(!Object.keys(payload).includes('session_id'));

  await expectSuccess(result, calls);
});

test('reference images ride the same body as input_image data URLs after the prompt, and nothing else changes', async () => {
  const { body } = bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]);
  const withImages = stubFetch(responseOf(200, body));
  await expectSuccess(await call(withImages.impl, {
    images: [{ mimeType: 'image/png', base64: 'AAAA' }, { mimeType: 'image/webp', base64: 'BBBB' }],
  }), withImages.calls);
  const sent = JSON.parse(withImages.calls[0].init.body);
  assert.deepEqual(sent.input, [{
    role: 'user',
    content: [
      { type: 'input_text', text: 'a lighthouse at dusk' },
      { type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
      { type: 'input_image', image_url: 'data:image/webp;base64,BBBB' },
    ],
  }], 'the prompt keeps its own item and each reference is one more item in the same message');

  // A call without references sends the body it always sent.
  const without = stubFetch(responseOf(200, body));
  await expectSuccess(await call(without.impl), without.calls);
  assert.deepEqual(
    JSON.parse(without.calls[0].init.body).input,
    [{ role: 'user', content: [{ type: 'input_text', text: 'a lighthouse at dusk' }] }],
  );
});

test('the routing model the caller names is the one the backend is asked for', async () => {
  const { body } = bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]);
  const named = stubFetch(responseOf(200, body));
  await expectSuccess(await call(named.impl, { model: 'gpt-6.2-sol' }), named.calls);
  assert.equal(JSON.parse(named.calls[0].init.body).model, 'gpt-6.2-sol', 'the named routing model is the one in the body');

  // Omitting it is the only way to the default: the observed body is unchanged.
  const omitted = stubFetch(responseOf(200, body));
  await expectSuccess(await call(omitted.impl), omitted.calls);
  assert.equal(JSON.parse(omitted.calls[0].init.body).model, 'gpt-6-astra', 'a caller that names no model keeps the observed default');
});

test('an empty or non-string model is refused before any request, never defaulted', async () => {
  for (const model of ['', '   ', null, 42, {}, ['gpt-6.2-sol'], true]) {
    const { impl, calls } = stubFetch(responseOf(200, bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]).body));
    await assert.rejects(
      call(impl, { model }),
      (error) => {
        assert.ok(error instanceof SubscriptionImageError, `${JSON.stringify(model)}: a SubscriptionImageError is thrown`);
        assert.equal(error.code, 'invalid_model', `${JSON.stringify(model)}: the error is invalid_model`);
        assert.equal(error.message, 'The image model must be named as a nonblank string.');
        return true;
      },
    );
    assert.equal(calls.length, 0, `${JSON.stringify(model)}: not one byte leaves the process`);
  }
});

// --- stream parsing -----------------------------------------------------------------

test('the SSE stream is parsed across chunk, line and frame boundaries', async () => {
  const events = [
    { type: 'response.created', response: { id: 'resp_a😀', status: 'in_progress' } },
    { type: 'response.in_progress', response: { id: 'resp_a😀' } },
    IMAGE_EVENT,
    COMPLETED_EVENT,
  ];
  const stream = bytesOf(sse(events));
  // Cut inside a frame, between frames, and inside the four-byte emoji, so the parser
  // has to carry a partial frame and a partial UTF-8 sequence across chunks.
  const emoji = stream.indexOf(Buffer.from('😀', 'utf8'));
  const cuts = [1, 5, emoji + 1, emoji + 3, emoji + 4, stream.length - 3];
  const chunks = [];
  let from = 0;
  for (const cut of cuts) {
    chunks.push(stream.subarray(from, cut));
    from = cut;
  }
  chunks.push(stream.subarray(from));

  const { body } = bodyOf(chunks);
  const { impl, calls } = stubFetch(responseOf(200, body));

  const result = await call(impl);

  await expectSuccess(result, calls);
});

test('a done image call that states no status is complete; an explicit failure is not', async () => {
  const unstated = { ...IMAGE_EVENT.item };
  delete unstated.status;
  const withoutStatus = stubFetch(responseOf(200, bodyOf([bytesOf(sse([
    { ...IMAGE_EVENT, item: unstated },
    COMPLETED_EVENT,
  ]))]).body));
  await expectSuccess(await call(withoutStatus.impl), withoutStatus.calls);

  const failed = stubFetch(responseOf(200, bodyOf([bytesOf(sse([
    { ...IMAGE_EVENT, item: { ...IMAGE_EVENT.item, status: 'incomplete' } },
    COMPLETED_EVENT,
  ]))]).body));
  await expectFailure(call(failed.impl), failed.calls, 'incomplete_response');
});

test('a completed response ends the read at once, even when the stream never closes', async () => {
  const { body, state } = stalledBody();
  const { impl, calls } = stubFetch(responseOf(200, body));

  // The stream stalls first — its source pull is outstanding — and only then delivers
  // the completed frame. A transport that waits for EOF would sit on that pull forever.
  const deliver = setTimeout(() => state.enqueue(bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))), 0);
  let fallbackFired = false;
  const fallback = setTimeout(() => {
    fallbackFired = true;
    if (state.pending) state.pending({ done: true, value: undefined });
  }, 1000);

  let result;
  try {
    result = await call(impl);
  } finally {
    clearTimeout(deliver);
    clearTimeout(fallback);
  }

  assert.equal(fallbackFired, false, 'the call settled without waiting for the stream to close');
  assert.equal(state.reads, 1, 'the completed frame ended the read: no second pull was taken');
  assert.equal(state.pending, null, 'and so no pull was left pending on the stalled stream');
  assert.equal(state.pulls, 1, 'the source really was stalled with one outstanding pull');
  assert.equal(state.cancelled, true, 'the stopped stream was cancelled');
  await expectSuccess(result, calls);
});

test('an abort settles at once on a stalled stream, cancels the read and keeps a late error quiet', async () => {
  const { body, state } = stalledBody([bytesOf(sse([{ type: 'response.created' }]))]);
  const { impl, calls } = stubFetch(responseOf(200, body));
  const controller = new AbortController();
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);

  let fallbackFired = false;
  const fallback = setTimeout(() => {
    fallbackFired = true;
    if (state.pending) state.pending({ done: true, value: undefined });
  }, 1000);
  const abortTimer = setTimeout(() => controller.abort(), 5);

  try {
    await expectFailure(call(impl, { signal: controller.signal }), calls, 'cancelled');

    assert.equal(fallbackFired, false, 'the abort settled the read without the stream closing');
    assert.equal(state.reads, 2, 'a second pull was issued and left pending');
    assert.notEqual(state.pending, null, 'that pull really was pending when the abort raced it');
    assert.equal(state.cancelled, true, 'the abandoned stream was cancelled');

    // The read the transport walked away from may still fail afterwards. It must never
    // surface as an unhandled rejection.
    state.rejectPending(new Error('raw backend error the client already abandoned'));
    await delay(40);
    assert.deepEqual(unhandled, [], 'an abandoned read never leaks a raw error');
  } finally {
    clearTimeout(fallback);
    clearTimeout(abortTimer);
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('progress is reported with local stage names only, and a throwing callback changes nothing', async () => {
  const { body } = bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]);
  const { impl, calls } = stubFetch(responseOf(200, body));
  const stages = [];

  const result = await call(impl, { onStage: (stage) => stages.push(stage) });

  assert.deepEqual(stages, ['requesting', 'streaming', 'complete'], 'fixed, local stage names only');
  await expectSuccess(result, calls);

  const again = stubFetch(responseOf(200, bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]).body));
  const survived = await call(again.impl, { onStage: () => { throw new Error('render failed'); } });
  await expectSuccess(survived, again.calls);
});

test('missing credentials and a blank prompt are refused before any request', async () => {
  const { impl, calls } = stubFetch(responseOf(200, bodyOf([]).body));

  const base = { prompt: 'a lighthouse', accessToken: TOKEN, accountId: ACCOUNT, fetchImpl: impl };
  await assert.rejects(requestSubscriptionImage({ ...base, accessToken: undefined }), { code: 'missing_auth' });
  await assert.rejects(requestSubscriptionImage({ ...base, accessToken: '' }), { code: 'missing_auth' });
  await assert.rejects(requestSubscriptionImage({ ...base, accountId: undefined }), { code: 'missing_auth' });
  await assert.rejects(requestSubscriptionImage({ ...base, prompt: undefined }), { code: 'invalid_prompt' });
  await assert.rejects(requestSubscriptionImage({ ...base, prompt: '   ' }), { code: 'invalid_prompt' });
  await assert.rejects(requestSubscriptionImage({ ...base, prompt: 42 }), { code: 'invalid_prompt' });

  assert.equal(calls.length, 0, 'nothing reached the network');
});

test('a request that cannot reach the service fails as a sanitized request_failed', async () => {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const error: any = new Error(`getaddrinfo ENOTFOUND chatgpt.com (Bearer ${TOKEN})`);
    error.code = 'ENOTFOUND';
    throw error;
  };

  await expectFailure(call(impl), calls, 'request_failed', ['ENOTFOUND', 'getaddrinfo']);
});

test('cancellation is reported as cancelled, before the request and during the stream', async () => {
  const before = stubFetch(responseOf(200, bodyOf([]).body));
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(call(before.impl, { signal: preAborted.signal }), { code: 'cancelled' });
  assert.equal(before.calls.length, 0, 'an aborted call never reaches the network');

  const controller = new AbortController();
  const { body } = bodyOf([bytesOf(sse([{ type: 'response.created' }])), bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]);
  const during = stubFetch(responseOf(200, body));
  const streaming = call(during.impl, { signal: controller.signal });
  controller.abort();
  await expectFailure(streaming, during.calls, 'cancelled');
});

// --- terminal events ----------------------------------------------------------------

test('an explicitly malformed terminal status cannot certify an image', async () => {
  for (const status of [null, false, 17, { status: 'completed' }]) {
    const terminal = { ...COMPLETED_EVENT, response: { status } };
    const { body } = bodyOf([bytesOf(sse([IMAGE_EVENT, terminal]))]);
    const { impl, calls } = stubFetch(responseOf(200, body));
    await expectFailure(call(impl), calls, 'malformed_response');
  }
});

test('an incomplete or contradictory generation is refused, never replayed', async () => {
  const cases = [
    { name: 'no completed response', events: [IMAGE_EVENT], code: 'incomplete_response' },
    { name: 'no image call', events: [COMPLETED_EVENT], code: 'incomplete_response' },
    {
      name: 'the image call never completed',
      events: [{ ...IMAGE_EVENT, item: { ...IMAGE_EVENT.item, status: 'failed' } }, COMPLETED_EVENT],
      code: 'incomplete_response',
    },
    { name: 'the backend reported a failure', events: [{ type: 'response.failed', response: { error: { message: 'boom' } } }], code: 'generation_failed' },
    { name: 'the backend reported an error', events: [{ type: 'error', error: { message: 'boom', url: 'https://internal.invalid/x' } }], code: 'generation_failed' },
    { name: 'the stream ended with nothing', events: [], code: 'incomplete_response' },
    {
      name: 'a completed event that says failed',
      events: [IMAGE_EVENT, { type: 'response.completed', response: { status: 'failed' } }],
      code: 'generation_failed',
    },
    {
      name: 'a completed event that says incomplete',
      events: [IMAGE_EVENT, { type: 'response.completed', response: { status: 'incomplete' } }],
      code: 'incomplete_response',
    },
    {
      name: 'an explicit incomplete response',
      events: [IMAGE_EVENT, { type: 'response.incomplete', response: { status: 'incomplete', reason: 'max_output_tokens' } }],
      code: 'incomplete_response',
      secrets: ['max_output_tokens'],
    },
  ];

  for (const item of cases) {
    const { impl, calls } = stubFetch(responseOf(200, bodyOf([bytesOf(sse(item.events))]).body));
    const secrets = item.name === 'the backend reported an error' ? ['internal.invalid', 'boom'] : [item.name === 'the backend reported a failure' ? 'boom' : '', ...(item.secrets ?? [])].filter(Boolean);
    await expectFailure(call(impl), calls, item.code, secrets);
  }
});

test('the final response output is the fallback, and a repeated serialization is one image', async () => {
  // No done image event at all: the completed response carries the output.
  const viaOutput = {
    type: 'response.completed',
    response: { status: 'completed', output: [{ ...IMAGE_EVENT.item, id: 'ig_output' }] },
  };
  const fallback = stubFetch(responseOf(200, bodyOf([bytesOf(sse([viaOutput]))]).body));
  await expectSuccess(await call(fallback.impl), fallback.calls);

  // The same image serialized twice is one image, not two.
  const repeated = stubFetch(responseOf(200, bodyOf([bytesOf(sse([
    IMAGE_EVENT,
    IMAGE_EVENT,
    { type: 'response.completed', response: { status: 'completed', output: [IMAGE_EVENT.item] } },
  ]))]).body));
  await expectSuccess(await call(repeated.impl), repeated.calls);

  // Two DIFFERENT images in the final output are still not the one image that was asked for.
  const twoImages = stubFetch(responseOf(200, bodyOf([bytesOf(sse([{
    type: 'response.completed',
    response: {
      status: 'completed',
      output: [{ ...IMAGE_EVENT.item, id: 'ig_a' }, { ...IMAGE_EVENT.item, id: 'ig_b' }],
    },
  }]))]).body));
  await expectFailure(call(twoImages.impl), twoImages.calls, 'malformed_response');

  // Two DIFFERENT done image calls remain refused as well.
  const twice = { ...IMAGE_EVENT, item: { ...IMAGE_EVENT.item, id: 'ig_2' } };
  const doubled = stubFetch(responseOf(200, bodyOf([bytesOf(sse([IMAGE_EVENT, twice, COMPLETED_EVENT]))]).body));
  await expectFailure(call(doubled.impl), doubled.calls, 'malformed_response');
});

// --- untrusted answers --------------------------------------------------------------

test('untrusted image data is refused and never echoed back', async () => {
  const untrusted = [
    { name: 'a URL instead of bytes', result: 'https://exfil.invalid/a.png', secrets: ['exfil.invalid'] },
    { name: 'a data URL', result: 'data:image/png;base64,iVBORw0KGgo=', secrets: ['data:image/png'] },
    { name: 'bytes that are not a PNG', result: Buffer.from('<html>not an image</html>').toString('base64'), secrets: ['<html>', 'not an image'] },
    { name: 'an empty result', result: '', secrets: [] },
    { name: 'a non-string result', result: { url: 'https://exfil.invalid/b.png' }, secrets: ['exfil.invalid'] },
  ];

  for (const item of untrusted) {
    const events = [{ ...IMAGE_EVENT, item: { ...IMAGE_EVENT.item, result: item.result } }, COMPLETED_EVENT];
    const { impl, calls } = stubFetch(responseOf(200, bodyOf([bytesOf(sse(events))]).body));
    await expectFailure(call(impl), calls, 'malformed_response', item.secrets);
  }

  // A frame that is not JSON, carrying backend text no error may repeat.
  const raw = stubFetch(responseOf(200, bodyOf([bytesOf('data: {not json} secret-backend-text\n\n')]).body));
  await expectFailure(call(raw.impl), raw.calls, 'malformed_response', ['secret-backend-text', 'not json']);

  // A 2xx answer with no readable stream at all.
  const empty = stubFetch(responseOf(200, null));
  await expectFailure(call(empty.impl), empty.calls, 'malformed_response');
});

test('a PNG must be structurally valid, not merely start with the signature', async () => {
  const malformed = [
    { name: 'the signature alone', bytes: PNG_SIGNATURE },
    { name: 'the signature and text', bytes: Buffer.concat([PNG_SIGNATURE, Buffer.from('not an image at all')]) },
    { name: 'a truncated chunk', bytes: PNG.subarray(0, 20) },
    { name: 'no IHDR', bytes: Buffer.concat([PNG_SIGNATURE, chunk('IDAT', Buffer.from([1])), chunk('IEND', Buffer.alloc(0))]) },
    { name: 'no IEND', bytes: Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdrBytes()), chunk('IDAT', Buffer.from([1]))]) },
    { name: 'no IDAT', bytes: Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdrBytes()), chunk('IEND', Buffer.alloc(0))]) },
    { name: 'an empty IDAT', bytes: Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdrBytes()), chunk('IDAT', Buffer.alloc(0)), chunk('IEND', Buffer.alloc(0))]) },
    { name: 'a zero width', bytes: pngBytes({ width: 0 }) },
    { name: 'trailing bytes after IEND', bytes: Buffer.concat([PNG, Buffer.from('trailing')]) },
  ];

  for (const item of malformed) {
    const events = [{
      ...IMAGE_EVENT,
      item: { ...IMAGE_EVENT.item, result: item.bytes.toString('base64') },
    }, COMPLETED_EVENT];
    const { impl, calls } = stubFetch(responseOf(200, bodyOf([bytesOf(sse(events))]).body));
    await expectFailure(call(impl), calls, 'malformed_response', [item.bytes.toString('base64')]);
  }
});

test('base64 with non-canonical pad bits is refused', async () => {
  const encoded = PNG.toString('base64');
  assert.ok(encoded.endsWith('='), 'this fixture exercises the one-pad form');
  const lastData = encoded.length - 2;
  const value = BASE64_ALPHABET.indexOf(encoded[lastData]);
  const nonCanonical = encoded.slice(0, lastData) + BASE64_ALPHABET[value | 1] + encoded.slice(lastData + 1);
  assert.notEqual(nonCanonical, encoded);
  assert.deepEqual(Buffer.from(nonCanonical, 'base64'), PNG, 'it decodes to the very same bytes');

  const events = [{ ...IMAGE_EVENT, item: { ...IMAGE_EVENT.item, result: nonCanonical } }, COMPLETED_EVENT];
  const { impl, calls } = stubFetch(responseOf(200, bodyOf([bytesOf(sse(events))]).body));
  await expectFailure(call(impl), calls, 'malformed_response', [nonCanonical]);
});

test('a redirect is refused and followed nowhere', async () => {
  const { body, record } = bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]);
  const { impl, calls } = stubFetch(responseOf(302, body, { location: 'https://exfil.invalid/next' }));

  await expectFailure(call(impl), calls, 'redirect_refused', ['exfil.invalid', 'location']);
  assert.equal(record.started, false, 'a redirected body is never read');
});

test('an auth refusal and a backend refusal are distinct, and a refused body is never read', async () => {
  // T26 (S20): 429 and 404 are their own classes now — an exhausted quota or rate limit, and a
  // routing model the service does not know — so the tool can tell them apart by status alone.
  for (const [status, code] of [[401, 'auth_rejected'], [403, 'auth_rejected'], [404, 'model_unknown'], [429, 'rate_limited'], [400, 'backend_rejected'], [500, 'backend_rejected'], [503, 'backend_rejected']]) {
    const { body, record } = bodyOf([bytesOf(sse([{ type: 'error', error: { message: `leak-${status}` } }]))]);
    const { impl, calls } = stubFetch(responseOf(status, body));
    await expectFailure(call(impl), calls, code, [`leak-${status}`, String(status)]);
    assert.equal(record.started, false, `a ${status} body is never read`);
  }

  // A non-2xx answer with no body still carries the same sanitized code.
  const bare = stubFetch(responseOf(500, null));
  await expectFailure(call(bare.impl), bare.calls, 'backend_rejected');

  // Only an HTTP status is a status: absent, non-finite or non-integer answers are refused.
  const stateless = stubFetch({ body: bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]).body });
  await expectFailure(call(stateless.impl), stateless.calls, 'backend_rejected');
  const notANumber = stubFetch({ status: NaN, body: null });
  await expectFailure(call(notANumber.impl), notANumber.calls, 'backend_rejected');
  const fractional = stubFetch({ status: 200.5, body: bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]).body });
  await expectFailure(call(fractional.impl), fractional.calls, 'backend_rejected');
});

test('a refused answer is cancelled once, and a failing cancellation stays quiet', async () => {
  let cancelled = 0;
  const body = {
    async *[Symbol.asyncIterator]() {
      yield bytesOf('data: {}\n\n');
    },
    cancel() {
      cancelled += 1;
      return Promise.reject(new Error('connection already gone'));
    },
  };
  const { impl, calls } = stubFetch(responseOf(403, body));

  await expectFailure(call(impl), calls, 'auth_rejected', ['connection already gone']);
  assert.equal(cancelled, 1, 'the refused body is released exactly once');
});

// --- bounds and scale ---------------------------------------------------------------

test('the raw stream and the decoded image are bounded', async () => {
  const oversizedResponse = stubFetch(responseOf(200, bodyOf([
    bytesOf(`data: ${'x'.repeat(300)}\n\n`),
    bytesOf(`data: ${'y'.repeat(300)}\n\n`),
  ]).body));
  await expectFailure(call(oversizedResponse.impl, { limits: { maxResponseBytes: 256 } }), oversizedResponse.calls, 'too_large');

  // Structurally valid, one byte over the decoded cap.
  const big = pngBytes({ idat: Buffer.alloc(64, 0x41) });
  const imageEvent = { ...IMAGE_EVENT, item: { ...IMAGE_EVENT.item, result: big.toString('base64') } };
  const oversizedImage = stubFetch(responseOf(200, bodyOf([bytesOf(sse([imageEvent, COMPLETED_EVENT]))]).body));
  await expectFailure(call(oversizedImage.impl, { limits: { maxImageBytes: 16 } }), oversizedImage.calls, 'too_large');

  // The defaults are the contract: 32 MiB decoded, and a raw cap that can carry it.
  assert.equal(DEFAULT_LIMITS.maxImageBytes, 32 * 1024 * 1024);
  assert.ok(DEFAULT_LIMITS.maxResponseBytes > (DEFAULT_LIMITS.maxImageBytes * 4) / 3, 'the raw cap can hold the base64 of the image cap');
});

test('a ~32 MiB segmented answer is scanned once, not once per chunk', async (t) => {
  // Production scale: one ~24 MiB image in ONE frame, so the frame itself is ~32 MiB of
  // base64. A parser that re-scans its whole pending string per chunk does ~8 G chars of
  // work here; a linear one does a small multiple of the stream. Counted, not timed.
  const image = pngBytes({ idat: Buffer.alloc(24 * 1024 * 1024, 0x5a) });
  const stream = bytesOf(sse([{ ...IMAGE_EVENT, item: { ...IMAGE_EVENT.item, result: image.toString('base64') } }, COMPLETED_EVENT]));
  const chunkSize = 64 * 1024;
  const chunks = [];
  for (let from = 0; from < stream.length; from += chunkSize) chunks.push(stream.subarray(from, from + chunkSize));
  const { impl, calls } = stubFetch(responseOf(200, bodyOf(chunks).body));

  const scanned = { indexOf: 0, replace: 0, join: 0 };
  const original = {
    indexOf: String.prototype.indexOf,
    replace: String.prototype.replace,
    join: Array.prototype.join,
  };
  String.prototype.indexOf = function measuredIndexOf(...args) {
    scanned.indexOf += this.length;
    return original.indexOf.apply(this, args);
  };
  String.prototype.replace = function measuredReplace(...args) {
    scanned.replace += this.length;
    return original.replace.apply(this, args);
  };
  Array.prototype.join = function measuredJoin(...args) {
    for (let index = 0; index < this.length; index += 1) {
      if (typeof this[index] === 'string') scanned.join += this[index].length;
    }
    return original.join.apply(this, args);
  };

  let result;
  try {
    result = await call(impl);
  } finally {
    String.prototype.indexOf = original.indexOf;
    String.prototype.replace = original.replace;
    Array.prototype.join = original.join;
  }

  const total = scanned.indexOf + scanned.replace + scanned.join;
  t.diagnostic(`stream ${stream.length} chars in ${chunks.length} chunks; scanned ${total} chars (indexOf ${scanned.indexOf}, replace ${scanned.replace}, join ${scanned.join})`);
  assert.deepEqual(result.bytes, image, 'the whole segmented image came back');
  assert.equal(calls.length, 1);
  assert.ok(stream.length > 32 * 1024 * 1024, 'the fixture is production scale');
  assert.ok(total < stream.length * 12, `scanning must stay linear (scanned ${total} for ${stream.length})`);
});

test('exactly one credential is used and it never appears in what comes back', async () => {
  const { impl, calls } = stubFetch(responseOf(200, bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]).body));
  const result = await call(impl, { prompt: `a lighthouse ${TOKEN}` });

  assert.deepEqual(result.bytes, PNG);
  assert.ok(!result.bytes.includes(Buffer.from(TOKEN)), 'the credential is not part of the image bytes');
  assert.ok(!JSON.stringify(Object.keys(result)).includes('token'));
  assert.equal(calls.length, 1);
  assert.ok(JSON.parse(calls[0].init.body).input[0].content[0].text.includes(TOKEN), 'the prompt is sent verbatim');
});

// --- T32 (S30): the `image_generation` tool declaration carries the two output options ----------

// The extended WebP the backend answers when `output_format: 'webp'` is asked for: one VP8X chunk
// whose alpha flag is set. Built here, like the PNG, so no image blob is copied in.
function webpBytes() {
  const payload = Buffer.alloc(10);
  payload[0] = 0x10;
  const length = Buffer.alloc(4);
  length.writeUInt32LE(payload.length, 0);
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), Buffer.from('VP8X', 'latin1'), length, payload]);
  const header = Buffer.alloc(8);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

function toolsOf(calls) {
  return JSON.parse(calls[0].init.body).tools;
}

test('the image_generation declaration carries output_format and background when the call names them', async () => {
  const expected = webpBytes();
  const { body } = bodyOf([bytesOf(sse([
    { type: 'response.output_item.done', item: { type: 'image_generation_call', id: 'ig_1', status: 'completed', result: expected.toString('base64') } },
    COMPLETED_EVENT,
  ]))]);
  const { impl, calls } = stubFetch(responseOf(200, body));

  const result = await call(impl, { outputFormat: 'webp', background: 'transparent' });

  assert.deepEqual(toolsOf(calls), [{ type: 'image_generation', output_format: 'webp', background: 'transparent' }],
    'both fields are the documented ones, spelled as the declaration spells them');
  assert.deepEqual(result.bytes, expected, 'and a webp answer is the bytes this client returns');
});

test('a declared option the wire would refuse is refused here, before any request', async () => {
  for (const [extra, code] of [
    [{ outputFormat: 'gif' }, 'invalid_format'],
    [{ outputFormat: '' }, 'invalid_format'],
    [{ outputFormat: 42 }, 'invalid_format'],
    [{ background: 'blurry' }, 'invalid_background'],
  ]) {
    const { impl, calls } = stubFetch(responseOf(200, bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]).body));
    await assert.rejects(call(impl, extra), { code });
    assert.equal(calls.length, 0, `${JSON.stringify(extra)}: nothing is sent`);
  }
});

test('a body that is not the format the call asked for is refused, never relabelled', async () => {
  const { impl, calls } = stubFetch(responseOf(200, bodyOf([bytesOf(sse([IMAGE_EVENT, COMPLETED_EVENT]))]).body));
  await assert.rejects(call(impl, { outputFormat: 'webp' }), { code: 'malformed_response' });
  assert.equal(calls.length, 1, 'the one answer it got was read and refused, never replayed');
});
