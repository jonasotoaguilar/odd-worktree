'use strict';
// image-generation T3 (S1-S4): the ONE image tool, exercised through the public
// boundary a caller sees — its declared schema, `execute`, the result it answers
// and the files it leaves on disk. The login and the subscription request are
// INJECTED seams: this suite never reaches Pi's provider registry, a credential
// file or the network. The one cross-boundary block at the end runs the REAL
// resolver and transport with the registry and `fetch` faked, so the shipped wiring
// is pinned without touching either.
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const TOOL = require('../lib/image-generation/tool.js');
const { loadExtension, defaultShellApi, SHELL_SLOT } = require('./fixtures/load-extension.js');

const scratch = [];
function scratchRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-image-test-'));
  scratch.push(dir);
  return dir;
}

const savedSlot = globalThis[SHELL_SLOT];
after(() => {
  for (const dir of scratch) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the OS temp directory cleans what it cannot */ }
  }
  if (savedSlot === undefined) delete globalThis[SHELL_SLOT];
  else globalThis[SHELL_SLOT] = savedSlot;
});

// The complete 1x1 PNG the corrected transport returns: signature, IHDR, IDAT and
// IEND with real CRCs. The fixture is a real image, never "signature plus text" —
// the tool accepts only bytes that could be read as one, and this is what proves
// the path end to end. Cases that need other dimensions patch the IHDR the tool
// itself reads; nothing here re-encodes or decodes an image.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function pngBytes(width = 1, height = 1) {
  const bytes = Buffer.from(PNG_1X1);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

const tmpDirs = (root) => fs.readdirSync(root);

/**
 * Build the tool with every seam a caller may inject, and record what the seams
 * observed. `overrides` replaces any single seam, so one test changes one edge.
 */
function makeTool(overrides = {}) {
  const tempRoot = overrides.tempRoot ?? scratchRoot();
  const seen = { auth: 0, request: 0, prompts: [], payloads: [], stages: [] };
  const seams = {
    tempRoot,
    resolveAuth: async () => {
      seen.auth += 1;
      return { accessToken: 'token-value', accountId: 'acct_1' };
    },
    requestImage: async (request) => {
      seen.request += 1;
      seen.prompts.push(request.prompt);
      seen.payloads.push(request);
      seen.stages.push(typeof request.onStage);
      return { bytes: pngBytes() };
    },
  };
  Object.assign(seams, overrides);
  const tool = TOOL.createImageGenerateTool(seams);
  return { tool, seen, tempRoot, seams };
}

function run(tool, params, options = {}) {
  const ctx = options.ctx ?? { cwd: process.cwd() };
  return tool.execute('call-1', params, options.signal, options.onUpdate, ctx);
}

const textOf = (result) => result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');

describe('the image tool declares one fixed surface', () => {
  test('its name, label and description name the one model and its own login', () => {
    const { tool } = makeTool();
    assert.equal(tool.name, 'image_generate');
    assert.equal(tool.label, 'Image Generate');
    assert.match(tool.description, /chatgpt-subscription/, 'the description names the only model');
    assert.match(tool.description, /\/login openai-codex/, 'the description names the login Pi already holds');
    assert.equal(tool.prepareArguments, undefined, 'no compatibility shim: the schema is the input');
  });

  test('the schema takes a required prompt and one optional, fixed model', () => {
    const { tool } = makeTool();
    const params = tool.parameters;
    assert.equal(params.type, 'object');
    assert.deepEqual(Object.keys(params.properties).sort(), ['model', 'prompt']);
    assert.deepEqual(params.required, ['prompt'], 'the prompt is required and the model is not');
    assert.equal(params.properties.prompt.type, 'string');
    assert.equal(params.properties.prompt.maxLength, 32000);
    assert.deepEqual(params.properties.model.enum, ['chatgpt-subscription'], 'the model enum is fixed at registration and holds the one value');
    assert.equal(params.properties.model.optional, true);
    assert.equal(params.properties.model.type, 'string');
    assert.ok(params.properties.model.description.length > 0);
    assert.equal(params.additionalProperties, false, 'no parameter besides prompt and model is accepted');
  });

  test('it registers through one call and never takes a per-turn hook', () => {
    const calls = [];
    const host = { registerTool: (tool) => calls.push(tool) };
    assert.equal(TOOL.registerImageGenerateTool(host), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, 'image_generate');
    assert.deepEqual(Object.keys(host), ['registerTool'], 'nothing else is asked of the host');
    assert.equal(TOOL.registerImageGenerateTool({}), false, 'a host with no tool registry answers false, never throws');
    assert.equal(TOOL.registerImageGenerateTool(undefined), false);
  });
});

describe('a request is validated before any directory or quota is spent', () => {
  test('a missing or blank prompt is refused with nothing else called', async () => {
    const { tool, seen, tempRoot } = makeTool();
    const message = "image_generate needs a prompt: pass the user's request in `prompt`.";
    for (const prompt of [undefined, null, '', '   ', '\n\t ', 42, {}]) {
      const result = await run(tool, { prompt });
      assert.equal(result.isError, true, `prompt ${JSON.stringify(prompt)} is refused`);
      assert.equal(textOf(result), message);
    }
    assert.equal(seen.auth, 0, 'no login is resolved');
    assert.equal(seen.request, 0, 'nothing is dispatched');
    assert.deepEqual(tmpDirs(tempRoot), [], 'no temporary directory is opened');
  });

  test('the prompt is bounded at 32,000 characters, counted inclusively', async () => {
    const { tool, seen, tempRoot } = makeTool();
    const tooLong = 'x'.repeat(32001);
    const refused = await run(tool, { prompt: tooLong });
    assert.equal(refused.isError, true);
    assert.equal(textOf(refused), 'image_generate takes at most 32000 characters in `prompt`; this one has 32001.');
    assert.equal(seen.request, 0);
    assert.deepEqual(tmpDirs(tempRoot), []);
  });

  test('exactly 32,000 characters is accepted, and the prompt travels verbatim', async () => {
    const { tool, seen } = makeTool();
    const prompt = 'y'.repeat(32000);
    const result = await run(tool, { prompt });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(seen.payloads[0].prompt, prompt, 'the prompt is not trimmed, rewritten or shortened');
  });

  test('an unknown or non-string model is refused, naming the one model, and never echoes the value', async () => {
    const cases = [
      ['dall-e', 'image_generate has one model, chatgpt-subscription; omit it, or name that one.'],
      [null, 'image_generate takes `model` as a string: omit it, or name chatgpt-subscription.'],
      [42, 'image_generate takes `model` as a string: omit it, or name chatgpt-subscription.'],
      [['chatgpt-subscription'], 'image_generate takes `model` as a string: omit it, or name chatgpt-subscription.'],
    ];
    for (const [model, expected] of cases) {
      const { tool, seen, tempRoot } = makeTool();
      const result = await run(tool, { prompt: 'a red fox', model });
      assert.equal(result.isError, true, JSON.stringify(model));
      assert.equal(textOf(result), expected);
      assert.equal(seen.auth, 0);
      assert.equal(seen.request, 0);
      assert.deepEqual(tmpDirs(tempRoot), []);
    }
  });

  test('the declared model is the one that runs, and the default is the same one', async () => {
    const { tool } = makeTool();
    for (const params of [{ prompt: 'a red fox' }, { prompt: 'a red fox', model: 'chatgpt-subscription' }]) {
      const result = await run(tool, params);
      assert.notEqual(result.isError, true, textOf(result));
      assert.equal(result.details.model, 'chatgpt-subscription');
    }
  });

  test('an unsupported parameter is refused, never silently ignored', async () => {
    const refused = 'image_generate takes only `prompt` and `model`; it has no size, quality, count or aspect-ratio control.';
    const cases = [
      [{ prompt: 'a red fox', size: '1536x1024' }, '1536x1024'],
      [{ prompt: 'a red fox', n: 2 }, '2'],
      [{ prompt: 'a red fox', quality: 'high' }, 'high'],
      [{ prompt: 'a red fox', aspectRatio: '16:9' }, '16:9'],
      [{ prompt: 'a red fox', arbitraryKey: 'anything' }, 'anything'],
    ];
    for (const [params, echoed] of cases) {
      const { tool, seen, tempRoot } = makeTool();
      const result = await run(tool, params);
      assert.equal(result.isError, true, Object.keys(params).join(','));
      assert.equal(textOf(result), refused);
      assert.equal(textOf(result).includes(echoed), false, `${Object.keys(params).join(',')}: the rejected value is never echoed`);
      assert.equal(seen.auth, 0, 'no login is resolved');
      assert.equal(seen.request, 0, 'nothing is dispatched');
      assert.deepEqual(tmpDirs(tempRoot), [], 'no directory is opened');
    }
  });
});

describe('the login is resolved on invocation and never guessed', () => {
  const loginHint = '/login openai-codex';

  test('no resolved login is a login failure, before any directory or dispatch', async () => {
    for (const resolveAuth of [async () => null, async () => ({}), async () => ({ accessToken: '' })]) {
      const { tool, seen, tempRoot } = makeTool({ resolveAuth });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true);
      assert.equal(textOf(result), 'image generation needs the ChatGPT subscription login. Run /login openai-codex and retry; no other billing is used.');
      assert.equal(seen.request, 0, 'nothing was dispatched, so no quota was used');
      assert.deepEqual(tmpDirs(tempRoot), []);
    }
  });

  test('the login adapter says which login failure it is, and every one of them names the command', async () => {
    const authError = (code, message) => Object.assign(new Error(message), { name: 'ImageAuthError', code });
    const cases = [
      [authError('login_required', 'Image login required. Sign in with the Codex login Pi offers (/login openai-codex).'),
        'image generation needs the ChatGPT subscription login. Run /login openai-codex and retry; no other billing is used.'],
      [authError('relogin_required', 'The Codex login Pi holds could not be resolved. Run /login openai-codex again.'),
        'image generation needs the Codex login renewed. Run /login openai-codex again and retry; no other billing is used.'],
      [authError('account_missing', 'This Codex login does not identify a ChatGPT subscription account. Run /login openai-codex again.'),
        'image generation cannot use the stored Codex token: it carries no subscription account. Run /login openai-codex again and retry; no other billing is used. Nothing was sent.'],
      [new Error('no codex credentials'),
        'image generation could not resolve the ChatGPT subscription login. Run /login openai-codex and retry; no other billing is used.'],
    ];
    for (const [error, expected] of cases) {
      const { tool, seen, tempRoot } = makeTool({ resolveAuth: async () => { throw error; } });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true);
      assert.equal(textOf(result), expected);
      assert.ok(textOf(result).includes(loginHint));
      assert.equal(textOf(result).includes('no codex credentials'), false, 'the adapter\'s own text is never printed');
      assert.equal(seen.request, 0);
      assert.deepEqual(tmpDirs(tempRoot), []);
    }
  });

  test('a token without the provider account id is refused before dispatch, as a re-login', async () => {
    // T1 owns the primary rejection of a token without the routing claim; this is the
    // injected-contract boundary the tool keeps because T2 refuses a blank account id.
    // The request never reaches the wire, and it is NOT a missing login: the token exists.
    for (const accountId of [undefined, null, '', '   ']) {
      const { tool, seen, tempRoot } = makeTool({ resolveAuth: async () => ({ accessToken: 'token-value', accountId }) });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true);
      assert.equal(
        textOf(result),
        'image generation cannot use the stored Codex token: it carries no subscription account. Run /login openai-codex again and retry; no other billing is used. Nothing was sent.',
      );
      assert.equal(/needs the ChatGPT subscription login/.test(textOf(result)), false, 'never labelled a missing login');
      assert.equal(seen.request, 0, 'no request and no borrowed account: nothing was sent');
      assert.deepEqual(tmpDirs(tempRoot), [], 'and no directory was opened');
    }
  });

  test('a rejected login or backend is its own failure, never the indeterminate one', async () => {
    const { tool, seen, tempRoot } = makeTool({
      requestImage: async () => {
        seen.request += 1;
        const error = new Error('the subscription refused this token');
        error.kind = 'rejected';
        throw error;
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'image generation was rejected. Run /login openai-codex again and retry; no other billing is used.');
    assert.ok(textOf(result).includes(loginHint));
    assert.equal(textOf(result).includes('the subscription refused this token'), false, 'no transport text reaches the result');
    assert.equal(seen.request, 1, 'one request, no retry');
    assert.deepEqual(tmpDirs(tempRoot), [], 'the incomplete directory is gone');
  });

  test('an error nobody classified is indeterminate, and still nothing is retried', async () => {
    const { tool, seen, tempRoot } = makeTool({
      requestImage: async () => {
        seen.request += 1;
        throw new Error('the stream ended early');
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(textOf(result), 'image generation could not confirm an image. Nothing was saved and nothing is retried.');
    assert.equal(textOf(result).includes('the stream ended early'), false, 'no transport text reaches the result');
    assert.equal(seen.request, 1);
    assert.deepEqual(tmpDirs(tempRoot), []);
  });

  test('the transport codes land in the three failures the design requires', async () => {
    const transportError = (code, message) => Object.assign(new Error(message), { name: 'SubscriptionImageError', code });
    const cases = [
      ['auth_rejected', /^image generation was rejected\. Run \/login openai-codex again and retry; no other billing is used\.$/],
      ['backend_rejected', /^image generation was refused by the backend\. Nothing was saved and nothing is retried\.$/],
      ['generation_failed', /^image generation was refused by the backend\./],
      ['malformed_response', /^image generation could not confirm an image\. Nothing was saved and nothing is retried\.$/],
      ['incomplete_response', /^image generation could not confirm an image\./],
      ['too_large', /^image generation could not confirm an image\./],
      ['redirect_refused', /^image generation could not confirm an image\./],
      ['cancelled', /^image_generate was cancelled before it finished/],
    ];
    for (const [code, expected] of cases) {
      const { tool, seen, tempRoot } = makeTool({
        requestImage: async () => {
          seen.request += 1;
          throw transportError(code, `RAW-${code}-BODY`);
        },
      });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true, code);
      assert.match(textOf(result), expected, code);
      assert.equal(textOf(result).includes(`RAW-${code}-BODY`), false, `${code}: no transport text reaches the result`);
      assert.equal(seen.request, 1, `${code}: one request, never a retry`);
      assert.deepEqual(tmpDirs(tempRoot), [], `${code}: the directory is gone`);
    }
  });
});

describe('the original is saved once, privately, and returned twice', () => {
  test('one private directory, one exact basename, the true MIME and the bytes on disk', async () => {
    const bytes = pngBytes(320, 200);
    const { tool, seen, tempRoot } = makeTool({ requestImage: async (request) => { seen.request += 1; seen.payloads.push(request); seen.stages.push(typeof request.onStage); return { bytes }; } });
    const result = await run(tool, { prompt: 'a red fox in snow' });

    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(result.content.length, 2, 'one text part and the image itself');
    assert.equal(result.content[0].type, 'text');
    assert.equal(result.content[1].type, 'image');
    assert.equal(result.content[1].mimeType, 'image/png', 'the MIME follows the signature the bytes carry');
    assert.equal(result.content[1].data, bytes.toString('base64'), 'the inline image is exactly what was saved');

    const file = result.details.path;
    assert.ok(path.isAbsolute(file), 'the path is absolute');
    assert.equal(path.dirname(path.dirname(file)), path.resolve(tempRoot), 'it lives in a fresh directory under the private root');
    assert.match(path.basename(file), /^image-\d{8}T\d{6}-[0-9a-f]{8}\.png$/, 'the basename is the generated name, nothing else');
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700, 'the directory is private');
    assert.deepEqual(fs.readFileSync(file), bytes, 'the file holds exactly the bytes the backend returned');
    assert.equal(fs.statSync(file).size, bytes.length, 'the reserved placeholder was truncated to the real image');
    assert.equal(result.details.mimeType, 'image/png');
    assert.equal(result.details.bytes, bytes.length);
    assert.ok(textOf(result).includes(file), 'the text names the saved path');
    assert.match(textOf(result), /temporary/i, 'the text says where it lives');
    assert.match(textOf(result), /not project storage/, 'and never implies durable project storage');

    const payload = seen.payloads[0];
    assert.equal(payload.accessToken, 'token-value');
    assert.equal(payload.accountId, 'acct_1');
    assert.equal(seen.stages[0], 'function', 'the stage seam is handed to the transport');
    assert.equal(seen.request, 1);
    // The tool's 8 MiB display/storage cap is forwarded, so T2's 32 MiB default never
    // downloads bytes this tool would refuse.
    assert.deepEqual(payload.limits, { maxImageBytes: 8 * 1024 * 1024, maxResponseBytes: payload.limits.maxResponseBytes });
    assert.ok(payload.limits.maxResponseBytes > payload.limits.maxImageBytes, 'room for the base64 and the frames around it');
    assert.ok(payload.limits.maxResponseBytes < 32 * 1024 * 1024 + 16 * 1024 * 1024, 'and still under the transport defaults');
  });

  test('a second request writes a new original and never overwrites the first', async () => {
    const { tool, tempRoot } = makeTool();
    const first = await run(tool, { prompt: 'a red fox' });
    const second = await run(tool, { prompt: 'a blue fox' });
    assert.notEqual(first.details.path, second.details.path);
    assert.notEqual(path.dirname(first.details.path), path.dirname(second.details.path), 'each request gets its own directory');
    assert.ok(fs.existsSync(first.details.path), 'the first original is still there');
    assert.ok(fs.existsSync(second.details.path));
    assert.equal(tmpDirs(tempRoot).length, 2);
  });
});

describe('the bytes are bounded and only a truthful PNG is accepted', () => {
  const cases = [
    ['an empty body', () => Buffer.alloc(0), /empty/],
    ['bytes that are not bytes', () => ({}), /something other than image bytes/],
    ['a signature that is not PNG', () => Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40)]), /PNG/],
    ['a truncated header', () => pngBytes().subarray(0, 20), /shorter/],
    ['a header that declares no pixels', () => pngBytes(0, 0), /no pixels/],
    ['a header over the side limit', () => pngBytes(20000, 12), /side limit/],
    ['a body over the byte limit', () => Buffer.concat([pngBytes(), Buffer.alloc(8 * 1024 * 1024)]), /over the 8388608-byte cap/],
  ];

  for (const [name, produce, expected] of cases) {
    test(`${name} is refused as indeterminate, with the directory cleaned up and no retry`, async () => {
      let requests = 0;
      const { tool, tempRoot } = makeTool({
        requestImage: async () => {
          requests += 1;
          return { bytes: produce() };
        },
      });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true);
      assert.match(textOf(result), /^image generation could not confirm an image: /);
      assert.match(textOf(result), expected);
      assert.equal(requests, 1, 'one request: a rejection is never retried');
      assert.deepEqual(tmpDirs(tempRoot), [], 'the empty or incomplete directory is removed');
    });
  }
});

describe('storage is reserved before dispatch, so a retry never costs quota', () => {
  const waiting = 'image generation could not reserve space for the image (ENOSPC). Nothing was sent, so no quota was used.';

  test('a refused reservation stops before the request and says no quota was used', async () => {
    const tempRoot = scratchRoot();
    const { tool, seen } = makeTool({
      tempRoot,
      io: {
        reserve() {
          const error = new Error('an adapter-looking message that is never printed');
          error.code = 'ENOSPC';
          throw error;
        },
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), waiting);
    assert.equal(textOf(result).includes('adapter-looking'), false, 'only the ERRNO code is printed, never the message');
    assert.equal(seen.request, 0, 'the backend was never called, so no quota was spent');
    assert.deepEqual(tmpDirs(tempRoot), [], 'the placeholder directory is removed');
  });

  test('a directory that cannot be created is the same sanitized refusal, never a TypeError', async () => {
    for (const code of ['ENOSPC', 'ENOENT', 'EACCES']) {
      const tempRoot = scratchRoot();
      const expected = `image generation could not reserve space for the image (${code}). Nothing was sent, so no quota was used.`;
      const { tool, seen } = makeTool({
        tempRoot,
        io: {
          createDir() {
            const error = new Error(`the OS said ${code} and this text must never be printed`);
            error.code = code;
            throw error;
          },
        },
      });
      const result = await run(tool, { prompt: 'a red fox' });
      assert.equal(result.isError, true, code);
      assert.equal(textOf(result), expected, code);
      assert.equal(/TypeError/.test(textOf(result)), false, code);
      assert.equal(textOf(result).includes('the OS said'), false, `${code}: the OS message is never printed`);
      assert.deepEqual(result.details, {}, 'the details carry nothing from the failure');
      assert.equal(seen.request, 0, `${code}: nothing is dispatched`);
      assert.deepEqual(tmpDirs(tempRoot), [], `${code}: no directory is left behind`);
    }
  });

  test('a directory that cannot be created without a usable code still answers the same class', async () => {
    const tempRoot = scratchRoot();
    const { tool, seen } = makeTool({
      tempRoot,
      io: {
        createDir() {
          throw new Error('the OS said nothing usable');
        },
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'image generation could not reserve space for the image (no space available). Nothing was sent, so no quota was used.');
    assert.equal(seen.request, 0);
    assert.deepEqual(tmpDirs(tempRoot), []);
  });

  test('a write that fails after the image arrived is a storage refusal, not a TypeError', async () => {
    const tempRoot = scratchRoot();
    const { tool, seen } = makeTool({
      tempRoot,
      io: {
        write() {
          const error = new Error('EIO and this text must never be printed');
          error.code = 'EIO';
          throw error;
        },
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'image generation could not keep the image it received (EIO). Nothing is saved and nothing is retried.');
    assert.match(textOf(result), /nothing is saved/i, 'a write that never landed may say so');
    assert.equal(textOf(result).includes('kept'), false, 'and it names no file, because none survived');
    assert.equal(textOf(result).includes('must never be printed'), false);
    assert.equal(seen.request, 1, 'one request, never a retry');
    assert.deepEqual(tmpDirs(tempRoot), [], 'the incomplete directory is removed');
  });

  test('a written image that survives a failed cleanup is named, never denied', async () => {
    const tempRoot = scratchRoot();
    const bytes = pngBytes();
    let dispatched = 0;
    const { tool } = makeTool({
      tempRoot,
      io: {
        // The verifier's regression, adapted to this file's seam: the reservation is a
        // no-op, the write really writes, the verification throws, and cleanup throws.
        reserve() {},
        write(file, data) {
          fs.writeFileSync(file, data, { mode: 0o600 });
        },
        size() {
          const error = new Error('EIO and this OS text must never be printed');
          error.code = 'EIO';
          throw error;
        },
        removeDir() {
          const error = new Error('EACCES and this OS text must never be printed');
          error.code = 'EACCES';
          throw error;
        },
      },
      requestImage: async () => {
        dispatched += 1;
        return { bytes };
      },
    });
    const result = await run(tool, { prompt: 'a red fox' });
    const answer = textOf(result);
    assert.equal(result.isError, true);
    assert.equal(dispatched, 1, 'exactly one dispatch');
    const saved = answer.match(/(\/[^\s:]+\.png)/);
    assert.ok(saved, `the answer names the file it kept: ${answer}`);
    assert.equal(fs.existsSync(saved[1]), true, 'and that file is really there');
    assert.deepEqual(fs.readFileSync(saved[1]), bytes, 'byte-identical to what the backend returned');
    assert.doesNotMatch(answer, /nothing (?:is|was) saved/i, 'a kept file is never denied');
    assert.match(answer, /\(EIO\)/, 'the sanitized ERRNO code is still named');
    assert.equal(answer.includes('OS text'), false, 'never the OS message');
    assert.match(answer, /kept/i);
  });

  test('a cleanup that fails never changes the result and never throws', async () => {
    let removals = 0;
    const tempRoot = scratchRoot();
    const failing = makeTool({
      tempRoot,
      io: {
        removeDir() {
          removals += 1;
          throw new Error('EACCES while removing');
        },
      },
      requestImage: async () => ({ bytes: Buffer.from('not a png') }),
    });
    const result = await run(failing.tool, { prompt: 'a red fox' });
    assert.equal(removals, 1, 'cleanup was attempted');
    assert.equal(result.isError, true);
    assert.equal(
      textOf(result),
      'image generation could not confirm an image: the bytes are not a PNG this tool accepts: the body is shorter than a PNG header. Nothing was saved and nothing is retried.',
    );
    assert.equal(textOf(result).includes('EACCES'), false, 'a cleanup failure never changes the classification');

    let keptRemovals = 0;
    const keeping = makeTool({
      tempRoot: scratchRoot(),
      io: {
        removeDir() {
          keptRemovals += 1;
        },
      },
    });
    const saved = await run(keeping.tool, { prompt: 'a red fox' });
    assert.notEqual(saved.isError, true, textOf(saved));
    assert.equal(keptRemovals, 0, 'a successful original is never cleaned up');
  });
});

describe('one deadline covers the whole operation, and an abort is safe', () => {
  test('the deadline includes the login and closes the pending operation', async () => {
    const tempRoot = scratchRoot();
    const { tool, seen } = makeTool({
      tempRoot,
      deadlineMs: 30,
      resolveAuth: (_ctx, signal) => new Promise((_resolve, reject) => {
        seen.auth += 1;
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    });
    const started = Date.now();
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'image_generate timed out after 30 ms, the login included; nothing was saved and nothing is retried.');
    assert.ok(Date.now() - started < 5000, 'the call answers on the deadline instead of waiting for the login');
    assert.equal(seen.request, 0);
    assert.deepEqual(tmpDirs(tempRoot), []);
  });

  test('a signal the caller already aborted spends nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    const { tool, seen, tempRoot } = makeTool();
    const result = await run(tool, { prompt: 'a red fox' }, { signal: controller.signal });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'image_generate was cancelled before it finished; nothing was saved and nothing is retried.');
    assert.equal(seen.auth, 0);
    assert.equal(seen.request, 0);
    assert.deepEqual(tmpDirs(tempRoot), []);
  });

  test('an abort while the request is in flight ends the call and removes the directory', async () => {
    const controller = new AbortController();
    const tempRoot = scratchRoot();
    const { tool, seen } = makeTool({
      tempRoot,
      requestImage: (request) => {
        seen.request += 1;
        seen.payloads.push(request);
        request.signal.addEventListener('abort', () => {}, { once: true });
        return new Promise(() => {});
      },
    });
    const pending = run(tool, { prompt: 'a red fox' }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    const result = await pending;
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'image_generate was cancelled before it finished; nothing was saved and nothing is retried.');
    assert.equal(seen.request, 1);
    assert.equal(seen.payloads[0].signal.aborted, true, 'the transport is told to stop');
    assert.deepEqual(tmpDirs(tempRoot), [], 'the reserved directory does not survive the abort');
  });
});

// The independent verifier's public-boundary regression: the REAL credential resolver
// (`lib/image-generation/auth.js`) and the REAL transport (`lib/image-generation/subscription.js`)
// behind the tool, with Pi's provider registry and `fetch` as the only fakes. Nothing below injects
// `resolveAuth` or `requestImage`, so what these cases observe is the shipped wiring: which provider
// is asked, how often, whether anything leaves the process at all, and the exact sentence the person
// reads. The credential is sent once, to the one fixed route, and only to `openai-codex`.
describe('the tool fails closed or sends the Codex credential exactly once', () => {
  const ACCOUNT_CLAIM = 'https://api.openai.com/auth';
  const ENDPOINT = 'https://chatgpt.com/backend-api/codex/responses';
  const ACCOUNT_ID = 'acct-boundary-1';
  // The one token shape the resolver accepts: a JWT carrying the account claim. The second shape
  // is the same token with the claim removed.
  const claim = (claims) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${Buffer.from('sig').toString('base64url')}`;
  const ACCESS_TOKEN = claim({ sub: 'user-1', [ACCOUNT_CLAIM]: { chatgpt_account_id: ACCOUNT_ID } });
  const CLAIMLESS_TOKEN = claim({ sub: 'user-1' });
  const IMAGE_RESULT = pngBytes().toString('base64');

  // Pi's registry, faked: every provider id it is asked about is recorded.
  function registry({ apiKey, source, throws, configured }) {
    const asked = [];
    const authReads = [];
    return {
      asked,
      authReads,
      getProviderAuth(provider) {
        asked.push(provider);
        authReads.push(provider);
        if (throws !== undefined) return Promise.reject(throws);
        return Promise.resolve({ auth: { apiKey }, source });
      },
      getProviderAuthStatus(provider) {
        asked.push(provider);
        return { configured };
      },
    };
  }

  // Which provider was asked, and only that one. A path that must report a re-login asks the
  // same provider twice (its credential, then its status): no second provider is ever consulted.
  function assertOnlyProvider(modelRegistry) {
    assert.deepEqual([...new Set(modelRegistry.asked)], ['openai-codex'],
      'the only provider asked is the Codex login Pi holds');
    assert.deepEqual(modelRegistry.authReads, ['openai-codex'], 'and its credential is read once');
  }

  // The one outbound seam: `fetch` is faked and every call is recorded.
  function stubFetch(answer) {
    const calls = [];
    const impl = async (url, init) => {
      calls.push({ url, init });
      return answer;
    };
    return { impl, calls };
  }

  function sseBody(events) {
    const text = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
    return { async *[Symbol.asyncIterator]() { yield Buffer.from(text, 'utf8'); } };
  }

  const completedImage = () => ({
    status: 200,
    body: sseBody([
      { type: 'response.output_item.done', item: { type: 'image_generation_call', id: 'ig_1', status: 'completed', result: IMAGE_RESULT } },
      { type: 'response.completed', response: { id: 'resp_1', status: 'completed' } },
    ]),
  });

  // The credential's placement, asserted the same way on every path that sends one.
  function assertOneCredentialSend(calls, expectedToken) {
    assert.equal(calls.length, 1, 'the credential is sent by exactly one request');
    const [{ url, init }] = calls;
    assert.equal(url, ENDPOINT, 'and only to the one fixed route');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.authorization, `Bearer ${expectedToken}`, 'the credential is a Bearer token');
    assert.equal(init.headers['chatgpt-account-id'], ACCOUNT_ID, 'beside the account id the token claims');
    assert.deepEqual(
      Object.entries(init.headers).filter(([, value]) => value.includes(expectedToken)).map(([name]) => name),
      ['authorization'],
      'no second header carries it',
    );
    assert.equal(JSON.stringify(init.body).includes(expectedToken), false, 'and the body carries neither the token nor the account');
    assert.equal(JSON.stringify(init.body).includes(ACCOUNT_ID), false);
  }

  // Nothing an adapter knows reaches the person: not its sentence, not the token, not the account,
  // not the host's own error text.
  function assertNoAdapterText(answer, extra = []) {
    for (const secret of [
      ACCESS_TOKEN,
      CLAIMLESS_TOKEN,
      ACCOUNT_ID,
      'Image login required',
      'The Codex login Pi holds could not be resolved',
      'does not identify a ChatGPT subscription account',
      'The ChatGPT subscription login was rejected',
      'registry-internal-detail',
      ...extra,
    ]) {
      assert.equal(answer.includes(secret), false, `the answer never carries ${secret}`);
    }
  }

  test('a resolved Codex OAuth token becomes one request and one image', async () => {
    const tempRoot = scratchRoot();
    const fetched = stubFetch(completedImage());
    const modelRegistry = registry({ apiKey: ACCESS_TOKEN, source: 'OAuth', configured: true });
    const tool = TOOL.createImageGenerateTool({ tempRoot, fetchImpl: fetched.impl });

    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
    assert.notEqual(result.isError, true, textOf(result));
    assertOnlyProvider(modelRegistry);
    assertOneCredentialSend(fetched.calls, ACCESS_TOKEN);
    assert.deepEqual(fs.readFileSync(result.details.path), pngBytes(), 'the saved original is the image the stream carried');
    assert.equal(result.content[1].mimeType, 'image/png');
    assertNoAdapterText(textOf(result));
  });

  test('a source that is not the literal OAuth string fails closed with nothing sent', async () => {
    const expected = 'image generation needs the ChatGPT subscription login. Run /login openai-codex and retry; no other billing is used.';
    for (const source of ['OAuth ', ' oauth', 'oauth', 'oAuth']) {
      const tempRoot = scratchRoot();
      const fetched = stubFetch(completedImage());
      const modelRegistry = registry({ apiKey: ACCESS_TOKEN, source, configured: true });
      const tool = TOOL.createImageGenerateTool({ tempRoot, fetchImpl: fetched.impl });

      const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
      assert.equal(result.isError, true, JSON.stringify(source));
      assert.equal(textOf(result), expected, JSON.stringify(source));
      assert.deepEqual(result.details, {});
      assertOnlyProvider(modelRegistry);
      assert.equal(fetched.calls.length, 0, `${JSON.stringify(source)}: not one byte leaves the process`);
      assert.deepEqual(tmpDirs(tempRoot), [], `${JSON.stringify(source)}: no directory is opened`);
      assertNoAdapterText(textOf(result), [source]);
    }
  });

  test('a resolver that throws is sanitized into the re-login sentence, with nothing sent', async () => {
    const tempRoot = scratchRoot();
    const fetched = stubFetch(completedImage());
    const modelRegistry = registry({ throws: new Error('registry-internal-detail'), configured: true });
    const tool = TOOL.createImageGenerateTool({ tempRoot, fetchImpl: fetched.impl });

    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'image generation needs the Codex login renewed. Run /login openai-codex again and retry; no other billing is used.');
    assertOnlyProvider(modelRegistry);
    assert.equal(fetched.calls.length, 0, 'nothing is sent');
    assert.deepEqual(tmpDirs(tempRoot), [], 'and no directory is opened');
    assertNoAdapterText(textOf(result));
  });

  test('a token without the account claim fails closed as no account, with nothing sent', async () => {
    const tempRoot = scratchRoot();
    const fetched = stubFetch(completedImage());
    const modelRegistry = registry({ apiKey: CLAIMLESS_TOKEN, source: 'OAuth', configured: true });
    const tool = TOOL.createImageGenerateTool({ tempRoot, fetchImpl: fetched.impl });

    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
    assert.equal(result.isError, true);
    assert.equal(
      textOf(result),
      'image generation cannot use the stored Codex token: it carries no subscription account. Run /login openai-codex again and retry; no other billing is used. Nothing was sent.',
    );
    assertOnlyProvider(modelRegistry);
    assert.equal(fetched.calls.length, 0, 'no account is borrowed and nothing is sent');
    assert.deepEqual(tmpDirs(tempRoot), [], 'and no directory is opened');
    assertNoAdapterText(textOf(result));
  });

  test('a rejected request is sent once with the one credential and never retried', async () => {
    const tempRoot = scratchRoot();
    const fetched = stubFetch({ status: 401, body: sseBody([]) });
    const modelRegistry = registry({ apiKey: ACCESS_TOKEN, source: 'OAuth', configured: true });
    const tool = TOOL.createImageGenerateTool({ tempRoot, fetchImpl: fetched.impl });

    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { cwd: process.cwd(), modelRegistry } });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'image generation was rejected. Run /login openai-codex again and retry; no other billing is used.');
    assertOnlyProvider(modelRegistry);
    assertOneCredentialSend(fetched.calls, ACCESS_TOKEN);
    assert.deepEqual(tmpDirs(tempRoot), [], 'the reserved directory is gone');
    assertNoAdapterText(textOf(result));
  });
});

describe('the extension registers it inside the shell API gate, outside the switches', () => {
  // The login lives in a Pi provider, so only a host that can register one gets the tool:
  // this is the fixture override that makes the image half observable, exactly like a
  // real Pi host.
  test('with no published shell API NOTHING registers, the image tool included', async () => {
    delete globalThis[SHELL_SLOT];
    const { tools, commands, hooks } = await loadExtension({}, { shellApi: false });
    assert.deepEqual([...tools.keys()], [], 'no registration without a compatible shell API');
    assert.deepEqual([...commands.keys()], [], 'not even a command');
    assert.deepEqual(hooks, [], 'and no hook');
  });

  test('every module switch off still leaves the image tool', async () => {
    const shell = defaultShellApi();
    shell.api.createStore = () => ({
      get: (key) => (key === 'modules' ? { codegraph: false, worktrees: false, skills: false } : undefined),
      set: () => {},
      delete: () => {},
    });
    const previous = globalThis[SHELL_SLOT];
    globalThis[SHELL_SLOT] = shell.api;
    try {
      const { tools } = await loadExtension({});
      assert.deepEqual([...tools.keys()], ['image_generate'], 'Worktrees+ Off does not take image generation away');
    } finally {
      if (previous === undefined) delete globalThis[SHELL_SLOT];
      else globalThis[SHELL_SLOT] = previous;
    }
  });

  // image-generation T5 (S6): the tool owns no login, so a host without `registerProvider`
  // is a host it registers on like any other.
  test('a host without a provider registry still gets the image tool', async () => {
    delete globalThis[SHELL_SLOT];
    const { tools } = await loadExtension({});
    assert.deepEqual([...tools.keys()].sort(), ['image_generate', 'worktree_create', 'worktree_list'],
      'the tool needs no provider of its own');
  });

  test('registers no provider and no login command of its own', async () => {
    delete globalThis[SHELL_SLOT];
    const providers = [];
    const { tools, commands } = await loadExtension({
      registerProvider: (provider) => providers.push(provider),
    });
    assert.deepEqual(providers, [], 'the package registers no provider any more');
    assert.equal(tools.has('image_generate'), true, 'the tool is there without one');
    assert.equal(commands.has('login'), false, 'and it adds no login command');
  });

  test('the registered tool keeps the module declaration', async () => {
    delete globalThis[SHELL_SLOT];
    const { tools } = await loadExtension({});
    const registered = tools.get('image_generate');
    const moduleTool = TOOL.createImageGenerateTool({});
    assert.equal(registered.label, moduleTool.label);
    assert.deepEqual(registered.parameters, moduleTool.parameters);
    assert.equal(typeof registered.execute, 'function');
  });
});
