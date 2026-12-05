'use strict';
// image-generation T14 (S12): the in-process local runtime and the tool's local route.
//
// Contract under test:
// - `lib/image-generation/local/runtime.js` owns ONE generation through an INJECTED binding shaped
//   like the package it is aligned to, `stable-diffusion-cpp-node-api` 0.15.0, whose surface was READ
//   from the registry: `StableDiffusionContext.create({ modelPath })` resolving a context,
//   `context.generateImage({ prompt, negativePrompt, width, height, sampleParams: { sampleSteps },
//   seed })` resolving an array of `{ width, height, channel, data }` with RAW pixels,
//   `context.abort()` and `context.close()`. The module never requires the binding itself, so this
//   suite proves the behaviour without a native build and without installing anything.
// - Determinism is the contract: the same prompt, size, steps and seed produce identical bytes from
//   a deterministic binding, a different seed produces different bytes, and the seed the run used is
//   echoed back — supplied as given, including 0, or derived once and never rounded or defaulted.
// - Validation runs BEFORE the binding is touched: a size the entry cannot render, steps outside its
//   range, a seed that is not an integer and a blank prompt are each one fixed sentence naming what
//   that model accepts, and nothing is loaded.
// - Cancel stops the run through the context's own abort path, closes the context, and leaves no
//   file; a binding that throws or returns nothing usable is ONE fixed failure and is never retried.
// - The tool's local route reuses the subscription route's destination and reservation rules: Pi's
//   generated-images directory scoped by session, the per-call `saveDir`, the exclusive reservation
//   and no overwrite, and the same bounded PNG check on the bytes the runtime returns.
// - `seed`, `size` and `steps` are OPTIONAL tool parameters that only a local model accepts: each is
//   refused on the subscription and provider routes with one fixed sentence, and reaches the runtime
//   exactly as given — `seed: 0` and `steps: 1` included.
// - `package.json` gains no dependency, and nothing here reaches the network or loads a model.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const runtime = require('../lib/image-generation/local/runtime.js');
const TOOL = require('../lib/image-generation/tool.js');

// Every scratch tree this suite opens lives outside the worktree and is removed here.
const scratch = [];

function scratchRoot() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-image-local-runtime-')));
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

// A complete 1x1 PNG: what an "installed" weights file holds here. The runtime never reads it — the
// injected binding decides what the pixels are — so its content only has to be a file.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// The RAW pixels the real binding answers with (`{ width, height, channel, data }`), derived from the
// seed so two runs of one seed are identical and two seeds are not. This is what the runtime has to
// turn into a PNG, so the fixture is pixels and never an encoded image.
function pixelsFor(seed, width, height, channel = 3) {
  const data = Buffer.alloc(width * height * channel);
  let state = (seed >>> 0) ^ 0x9e3779b9;
  for (let index = 0; index < data.length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[index] = state >>> 24;
  }
  return { width, height, channel, data };
}

// What a PNG says about itself: the IHDR fields the tool's own bounded check reads, so a test can
// assert the encoded image really is the size that was asked for.
function pngHeader(bytes) {
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    bitDepth: bytes[24],
    colorType: bytes[25],
  };
}

/**
 * The binding this build is aligned to — `stable-diffusion-cpp-node-api` 0.15.0 — with its calls
 * counted. `overrides` replaces one handler, so a single case can throw, hang until aborted, or
 * answer nothing usable.
 */
function fakeBinding(overrides = {}) {
  const seen = { creates: 0, generates: 0, aborts: 0, closes: 0, paths: [], contexts: [], requests: [] };
  const handlers = {
    create(options) {
      return options === null || options === undefined ? { modelPath: '' } : { modelPath: options.modelPath };
    },
    generate(request) {
      return [pixelsFor(request.seed, request.width, request.height)];
    },
    abort() {},
    close() {},
    ...overrides,
  };
  const contexts = [];
  class StableDiffusionContext {
    static create(options) {
      seen.creates += 1;
      seen.contexts.push(options === null || options === undefined ? {} : { ...options });
      seen.paths.push(options === null || options === undefined ? '' : options.modelPath);
      const described = handlers.create(options);
      const context = {
        modelPath: described === null || described === undefined ? '' : described.modelPath,
        generateImage(request) {
          seen.generates += 1;
          seen.requests.push(request);
          return Promise.resolve(handlers.generate(request));
        },
        abort() {
          seen.aborts += 1;
          return handlers.abort();
        },
        close() {
          seen.closes += 1;
          return handlers.close();
        },
      };
      contexts.push(context);
      return Promise.resolve(context);
    }
  }
  return { binding: { StableDiffusionContext }, seen, contexts };
}

// The models root the shipped command uses: Pi's agent directory plus one name. The suite points
// it at its own tree through the tool's own seam, so nothing here reads the person's disk.
const modelsRootOf = (agentRoot) => path.join(agentRoot, 'image-models');

// A model this suite "installed": the store lists a catalog entry by the file names its components
// state, and the binding reads whatever path that listing states. T29: an entry can be several files
// (a base checkpoint plus an adapter, or a diffusion model plus its VAE and text encoder), so the
// helper writes each one and answers the path of the first.
function installFiles(agentRoot, files) {
  const root = modelsRootOf(agentRoot);
  fs.mkdirSync(root, { recursive: true });
  return files.map((file) => {
    const target = path.join(root, file);
    fs.writeFileSync(target, PNG_1X1);
    return target;
  });
}

// One catalog entry's own published file names, in catalog order — the same names the store writes.
function installEntry(agentRoot, entry, extra = []) {
  const files = [...extra, ...entry.components.map((component) => component.file)];
  return installFiles(agentRoot, files);
}

function installModel(agentRoot, id) {
  return installEntry(agentRoot, catalogEntry(id))[0];
}

function catalogEntry(id) {
  return require('../lib/image-generation/local/catalog.js').localModel(id);
}

const SESSION_ID = 'session-1';
const sessionDir = (agentRoot) => path.join(agentRoot, 'generated-images', SESSION_ID);
const createdIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

function sessionCtx(sessionId = SESSION_ID) {
  return { cwd: process.cwd(), sessionManager: { getSessionId: () => sessionId } };
}

// The agent directory is the one Pi would report: the tool's default destination and the models
// root both hang off it, so one injected environment points the whole call at this suite's tree.
function makeTool(overrides = {}) {
  const agentRoot = overrides.agentRoot ?? scratchRoot();
  const env = { PI_CODING_AGENT_DIR: agentRoot };
  const seen = { auth: 0, request: 0, prompts: [], payloads: [] };
  const seams = {
    env,
    resolveAuth: async () => {
      seen.auth += 1;
      return { accessToken: 'token-value', accountId: 'acct_1' };
    },
    requestImage: async (request) => {
      seen.request += 1;
      seen.prompts.push(request.prompt);
      seen.payloads.push(request);
      return { bytes: PNG_1X1 };
    },
  };
  const { agentRoot: _root, ...rest } = overrides;
  Object.assign(seams, rest);
  const tool = TOOL.createImageGenerateTool(seams);
  return { tool, seen, agentRoot, env, seams };
}

function run(tool, params, options = {}) {
  return tool.execute('call-1', params, options.signal, options.onUpdate, options.ctx ?? sessionCtx());
}

// T26 (S15): the provider is resolved from Pi's own local readiness, so a test that expects the
// subscription route has to report that login ready — an empty registry now means no provider.
// S32: Pi's real credential shape — a stored credential, plus the separate OAuth question.
const READY_CODEX = Object.freeze({
  getProviderAuthStatus: (provider) => (provider === 'openai-codex' ? { configured: true, source: 'stored' } : {}),
  isUsingOAuth: (model) => model.provider === 'openai-codex' || model.provider === 'codex-images',
});
const codexCtx = () => ({ ...sessionCtx(), modelRegistry: READY_CODEX });

const textOf = (result) => result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');

// The sentences this suite pins, verbatim: a refusal a person reads has to name what the model
// accepts, and the tool's own sentences must say no image was produced.
const SD15_SIZES = 'The Stable Diffusion 1.5 local model renders 512x512, 512x768, 768x512; that size cannot be rendered, so nothing was generated.';
const SD15_STEPS = 'The Stable Diffusion 1.5 local model takes `steps` as an integer from 1 to 50; that value was not generated.';
const SEED_REFUSED = 'The local runtime takes `seed` as an integer from 0 to 4294967295; nothing was generated.';
const PROMPT_REFUSED = 'The local runtime needs a nonblank prompt; nothing was generated.';
const UNKNOWN_MODEL = 'The local catalog has no model with that id, so nothing was generated.';
const NOT_INSTALLED = 'That local model is not installed, so nothing was generated; install it with /image-generation and retry.';
const FAILED = 'The local runtime did not return a usable image; nothing was saved and nothing is retried.';
const CANCELLED = 'The local generation was cancelled before it finished; nothing was saved and nothing is retried.';
// T26: a stored `local:<id>` that is not installed or has no runtime is no candidate at all, so the
// two sentences that used to name that state at the tool level are gone; the runtime's OWN refusals
// (an unknown id, a model the store cannot find) are still pinned below.
const ABORTED = 'image_generate was cancelled before it finished; nothing was saved and nothing is retried.';
const RESERVE_REFUSED = 'image generation could not reserve space for the image (EEXIST). Nothing was sent, so no quota was used.';
const LOCAL_ONLY = 'image_generate takes `seed`, `size` and `steps` only with a local model: the subscription and provider routes take `prompt` and `saveDir`, and the image is produced by the backend, which takes none of them. Nothing was sent.';
const NO_PROVIDER = 'image_generate has no image provider configured: connect one with /login or add an API key in Pi, or install a local model with /image-generation. Nothing was sent.';
const DEFAULT_SAVED_LINE = "The original is saved at that path and is never overwritten. It lives in Pi's generated-images directory, in this session's own folder; pass `saveDir` to save it somewhere else.";
const CALL_DIR_SAVED_LINE = 'The original is saved at that path and is never overwritten. It lives in the directory this call named in `saveDir`.';

// --- the runtime -------------------------------------------------------------------------

describe('the local runtime generates once through the injected binding (S12)', () => {
  test('the same prompt, size, steps and seed produce identical bytes', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding } = fakeBinding();
    const input = { id: 'sd15', prompt: 'a red fox', size: '512x512', steps: 12, seed: 4242 };

    const first = await runtime.generateLocal({ binding, request: runtime.readLocalRequest(input).request, modelsRoot: modelsRootOf(agentRoot) });
    const second = await runtime.generateLocal({ binding, request: runtime.readLocalRequest(input).request, modelsRoot: modelsRootOf(agentRoot) });

    assert.ok(Buffer.isBuffer(first.bytes), 'the runtime answers PNG bytes');
    assert.equal(Buffer.compare(first.bytes, second.bytes), 0, 'the same seed reproduces the same image');
    assert.equal(first.seed, 4242);
    assert.equal(second.seed, 4242);
    assert.equal(first.derived, false, 'a supplied seed is reported as supplied, never as derived');
    assert.deepEqual(pngHeader(first.bytes), { width: 512, height: 512, bitDepth: 8, colorType: 2 }, 'the encoded PNG is the size that was asked for');
  });

  test('a different seed produces different bytes', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding } = fakeBinding();
    const one = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 1 }).request, modelsRoot: modelsRootOf(agentRoot) });
    const two = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 2 }).request, modelsRoot: modelsRootOf(agentRoot) });
    assert.equal(Buffer.compare(one.bytes, two.bytes) === 0, false, 'the seed is what changes the image');
  });

  test('an omitted seed is derived once, in range, and echoed back', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    const first = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) });
    const second = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) });
    assert.equal(first.derived, true, 'the answer says the seed was derived');
    assert.ok(Number.isInteger(first.seed) && first.seed >= 0 && first.seed <= 4294967295, 'a derived seed is a real seed');
    assert.equal(seen.requests[0].seed, first.seed, 'the binding was given the seed the answer echoes');
    assert.notEqual(first.seed, second.seed, 'a derived seed is never one fixed default');
  });

  test('a seed of 0 is generated as 0, never replaced by a derived one', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    const answer = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 0 }).request, modelsRoot: modelsRootOf(agentRoot) });
    assert.equal(answer.seed, 0);
    assert.equal(answer.derived, false);
    assert.equal(seen.requests[0].seed, 0, 'the binding is given 0, not a derived seed');
  });

  test('the binding receives exactly the prompt, negative prompt, size, steps and seed', async () => {
    const agentRoot = scratchRoot();
    const weights = installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    const result = await runtime.generateLocal({
      binding,
      request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', negativePrompt: 'blurry', size: '512x768', steps: 7, seed: 9 }).request,
      modelsRoot: modelsRootOf(agentRoot),
    });
    assert.deepEqual(seen.paths, [weights], 'the installed weights path is what the context is opened with');
    assert.deepEqual(seen.requests, [{
      prompt: 'a red fox',
      negativePrompt: 'blurry',
      width: 512,
      height: 768,
      // T29: the entry's own CFG and sampler ride with the step count, and nothing else is invented.
      sampleParams: { sampleSteps: 7, guidance: { txtCfg: 7 }, sampleMethod: 'euler_a' },
      seed: 9,
    }], 'the request is the real surface\'s per-call options, with the size split into width and height');
    assert.equal(result.model, 'sd15');
    assert.equal(result.size, '512x768');
    assert.equal(result.steps, 7);
  });

  test('the steps a call names reach the sampler exactly, 1 included', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', steps: 1, seed: 4 }).request, modelsRoot: modelsRootOf(agentRoot) });
    assert.equal(seen.requests[0].sampleParams.sampleSteps, 1);
  });

  test('the catalog sizes and step ranges are the defaults the runtime uses', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 3 }).request, modelsRoot: modelsRootOf(agentRoot) });

    assert.equal(seen.requests[0].width, 512, 'SD 1.5 renders its own default size');
    assert.equal(seen.requests[0].height, 512);
    assert.equal(seen.requests[0].sampleParams.sampleSteps, 30, 'and its own default step count');
    assert.equal(seen.requests[0].negativePrompt, '', 'no negative prompt unless one is given');
  });

  test('a four-channel answer keeps its alpha as an RGBA PNG', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding } = fakeBinding({ generate: () => [pixelsFor(8, 512, 512, 4)] });
    const answer = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 8 }).request, modelsRoot: modelsRootOf(agentRoot) });
    assert.deepEqual(pngHeader(answer.bytes), { width: 512, height: 512, bitDepth: 8, colorType: 6 }, 'alpha is preserved instead of being dropped or refused');
  });

  test('the context is closed once, so no native model is left loaded', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 6 }).request, modelsRoot: modelsRootOf(agentRoot) });
    assert.equal(seen.creates, 1);
    assert.equal(seen.closes, 1, 'the native context is released after the one run');
  });
});

describe('the local runtime validates before it touches the binding (S12)', () => {
  const cases = [
    ['an unknown model id', { id: 'not-a-model', prompt: 'a red fox' }, UNKNOWN_MODEL],
    ['a missing prompt', { id: 'sd15' }, PROMPT_REFUSED],
    ['a blank prompt', { id: 'sd15', prompt: '   ' }, PROMPT_REFUSED],
    ['a size the entry cannot render', { id: 'sd15', prompt: 'a red fox', size: '2048x2048' }, SD15_SIZES],
    ['a size from another family', { id: 'sd15', prompt: 'a red fox', size: '1024x1024' }, SD15_SIZES],
    ['a size that is not a string', { id: 'sd15', prompt: 'a red fox', size: 512 }, SD15_SIZES],
    ['steps below the range', { id: 'sd15', prompt: 'a red fox', steps: 0 }, SD15_STEPS],
    ['steps above the range', { id: 'sd15', prompt: 'a red fox', steps: 51 }, SD15_STEPS],
    ['steps that are not an integer', { id: 'sd15', prompt: 'a red fox', steps: 1.5 }, SD15_STEPS],
    ['steps as a numeric string', { id: 'sd15', prompt: 'a red fox', steps: '30' }, SD15_STEPS],
    ['a seed that is not an integer', { id: 'sd15', prompt: 'a red fox', seed: 1.5 }, SEED_REFUSED],
    ['a negative seed', { id: 'sd15', prompt: 'a red fox', seed: -1 }, SEED_REFUSED],
    ['a seed past the range', { id: 'sd15', prompt: 'a red fox', seed: 4294967296 }, SEED_REFUSED],
    ['a seed as a numeric string', { id: 'sd15', prompt: 'a red fox', seed: '42' }, SEED_REFUSED],
    ['a NaN seed', { id: 'sd15', prompt: 'a red fox', seed: NaN }, SEED_REFUSED],
  ];
  for (const [name, input, expected] of cases) {
    test(`${name} is refused with what the model accepts`, () => {
      const read = runtime.readLocalRequest(input);
      assert.equal(read.ok, false);
      assert.equal(read.message, expected);
    });
  }

  test('a refused request never opens a model or generates', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    for (const input of [
      { id: 'sd15', prompt: 'a red fox', size: '2048x2048' },
      { id: 'sd15', prompt: 'a red fox', steps: 99 },
      { id: 'sd15', prompt: 'a red fox', seed: 1.5 },
      { id: 'sd15', prompt: '' },
    ]) {
      const read = runtime.readLocalRequest(input);
      assert.equal(read.ok, false);
      if (read.ok) continue;
      await assert.rejects(
        runtime.generateLocal({ binding, request: read.request, modelsRoot: modelsRootOf(agentRoot) }),
        (error) => error.code === 'request',
        'a request the runtime never validated is refused, not generated',
      );
    }
    assert.equal(seen.creates, 0, 'nothing is opened when validation fails');
    assert.equal(seen.generates, 0);
  });

  // T29 (S33b): the components reach the binding BY ROLE, and a LoRA reaches the generation call as
  // `loras: [{ path, multiplier }]`, never as a context option.
  test('a LoRA preset opens its base checkpoint and passes the adapter with its multiplier', async () => {
    const agentRoot = scratchRoot();
    const base = installEntry(agentRoot, catalogEntry('sdxl-base-1.0'))[0];
    const lora = installEntry(agentRoot, catalogEntry('pixel-art-xl'), ['sdxl-base-1.0.safetensors'])[1];
    const { binding, seen } = fakeBinding();

    await runtime.generateLocal({
      binding,
      request: runtime.readLocalRequest({ id: 'pixel-art-xl', prompt: 'a cute corgi', seed: 7 }).request,
      modelsRoot: modelsRootOf(agentRoot),
    });

    assert.deepEqual(seen.contexts, [{ modelPath: base }], 'the required base entry is the checkpoint the context opens');
    assert.equal(seen.requests[0].loras.length, 1, 'one adapter');
    assert.equal(seen.requests[0].loras[0].path, lora, 'the installed adapter path');
    assert.equal(seen.requests[0].loras[0].multiplier, 1, 'the multiplier the card states');
    assert.equal(seen.contexts[0].vaePath, undefined, 'an adapter is never a context option');
  });

  test('a multi-file model passes its vae and text encoder by role', async () => {
    const agentRoot = scratchRoot();
    const files = installEntry(agentRoot, catalogEntry('z-image-turbo'))[0];
    const { binding, seen } = fakeBinding();

    await runtime.generateLocal({
      binding,
      request: runtime.readLocalRequest({ id: 'z-image-turbo', prompt: 'a red fox', seed: 11 }).request,
      modelsRoot: modelsRootOf(agentRoot),
    });

    const root = path.dirname(files);
    assert.deepEqual(seen.contexts, [{
      diffusionModelPath: path.join(root, 'z_image_turbo-Q4_0.gguf'),
      vaePath: path.join(root, 'ae.safetensors'),
      llmPath: path.join(root, 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf'),
    }], 'the binding\'s own option names, read from its 0.15.0 API');
    assert.equal(seen.requests[0].loras, undefined, 'no loras are passed for a model without one');
    assert.equal(seen.requests[0].sampleParams.sampleSteps, 8, 'the card\'s 8 NFEs');
    assert.equal(seen.requests[0].sampleParams.guidance.txtCfg, 1, 'sd.cpp\'s --cfg-scale 1.0 for this variant');
    assert.equal(seen.requests[0].sampleParams.sampleMethod, 'euler');
    assert.equal(seen.requests[0].width, 1024);
    assert.equal(seen.requests[0].height, 1024);
  });

  // T29: the trigger words are prepended EXACTLY once — a prompt that already starts with them is not
  // given a second copy.
  test('a preset\'s trigger is prepended once, and never twice', () => {
    const once = runtime.readLocalRequest({ id: 'pixel-art-xl', prompt: 'a cute corgi' });
    assert.equal(once.ok, true);
    assert.equal(once.request.prompt, 'pixel art, a cute corgi');

    const already = runtime.readLocalRequest({ id: 'pixel-art-xl', prompt: 'Pixel art, a cute corgi' });
    assert.equal(already.request.prompt, 'Pixel art, a cute corgi', 'the same prefix, already there, is left alone');

    assert.equal(runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request.prompt, 'a red fox',
      'a model with no trigger leaves the prompt exactly as given');
    assert.equal(runtime.readLocalRequest({ id: 'z-image-turbo', prompt: 'a red fox' }).request.prompt, 'a red fox',
      'and so does the multipart entry, which states no trigger either');
  });

  // T34 (S34): `z-image-turbo` is the entry whose own step range and sizes differ from SD 1.5's, so
  // it is what states that the per-entry figures are read from the entry and never from a family.
  test('the Turbo entry has its own steps and the same family sizes', () => {
    assert.equal(runtime.readLocalRequest({ id: 'z-image-turbo', prompt: 'a red fox', steps: 8 }).ok, true);
    assert.equal(runtime.readLocalRequest({ id: 'z-image-turbo', prompt: 'a red fox', steps: 51 }).message,
      'The Z-Image-Turbo (GGUF Q4_0) local model takes `steps` as an integer from 1 to 50; that value was not generated.');
    assert.equal(runtime.readLocalRequest({ id: 'z-image-turbo', prompt: 'a red fox' }).request.steps, 8,
      'the card\'s 8 NFEs are that entry\'s default');
  });
});

describe('the local runtime stops once and never retries (S12)', () => {
  test('an abort signal stops the run through the context\'s abort path and closes it', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const controller = new AbortController();
    let started = () => {};
    const began = new Promise((resolve) => { started = resolve; });
    const { binding, seen } = fakeBinding({
      generate: () => {
        started();
        return new Promise(() => {});
      },
    });
    const pending = runtime.generateLocal({
      binding,
      request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 5 }).request,
      modelsRoot: modelsRootOf(agentRoot),
      signal: controller.signal,
    });
    // The context is opened on a background thread, so the generation starts after that promise
    // settles: wait for it instead of assuming it is already running.
    await began;
    assert.equal(seen.generates, 1, 'the generation started before the abort');
    controller.abort();
    await assert.rejects(pending, (error) => {
      assert.equal(error.code, 'cancelled');
      assert.equal(error.message, CANCELLED);
      return true;
    });
    assert.equal(seen.aborts, 1, 'the context is told to stop, exactly once');
    assert.equal(seen.generates, 1, 'an aborted run is never retried');
    assert.equal(seen.closes, 1, 'and the context is released');
  });

  test('an already-aborted signal opens nothing and generates nothing', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const controller = new AbortController();
    controller.abort();
    const { binding, seen } = fakeBinding();
    await assert.rejects(
      runtime.generateLocal({
        binding,
        request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request,
        modelsRoot: modelsRootOf(agentRoot),
        signal: controller.signal,
      }),
      (error) => error.code === 'cancelled',
    );
    assert.equal(seen.creates, 0);
    assert.equal(seen.generates, 0);
  });

  test('a context that throws is one fixed sentence, and the run is not repeated', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding({
      generate: () => {
        throw new Error('RAW-NATIVE-ERROR-THAT-MUST-NEVER-BE-PRINTED');
      },
    });
    await assert.rejects(
      runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) }),
      (error) => {
        assert.equal(error.code, 'failed');
        assert.equal(error.message, FAILED);
        return true;
      },
    );
    assert.equal(seen.generates, 1, 'one attempt, never a retry');
    assert.equal(seen.closes, 1, 'a failed run still releases the context');
  });

  test('an answer that is not a usable image is the same one fixed sentence', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const unusable = [
      [],
      null,
      [{}],
      [pixelsFor(1, 512, 512, 1)],
      [{ width: 512, height: 512, channel: 3, data: Buffer.alloc(0) }],
      [{ width: 512, height: 512, channel: 3, data: Buffer.alloc(512 * 512 * 3 - 1) }],
    ];
    for (const answer of unusable) {
      const { binding, seen } = fakeBinding({ generate: () => answer });
      await assert.rejects(
        runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) }),
        (error) => error.code === 'failed' && error.message === FAILED,
      );
      assert.equal(seen.generates, 1);
    }
  });

  test('a context that cannot be opened is the same one fixed sentence', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding({
      create: () => {
        throw new Error('RAW-NATIVE-ERROR');
      },
    });
    await assert.rejects(
      runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) }),
      (error) => error.code === 'failed' && error.message === FAILED,
    );
    assert.equal(seen.generates, 0, 'a load that fails runs no generation');
  });

  test('a model that is not installed is refused before anything is opened', async () => {
    const agentRoot = scratchRoot();
    const { binding, seen } = fakeBinding();
    await assert.rejects(
      runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) }),
      (error) => error.code === 'not_installed' && error.message === NOT_INSTALLED,
    );
    assert.equal(seen.creates, 0);
    assert.equal(seen.generates, 0);
  });

  test('a binding that is not the shape this build expects is refused, not called', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const half = { StableDiffusionContext: {} };
    const noCreate = { StableDiffusionContext: class {} };
    for (const binding of [null, {}, half, noCreate, { loadModel() {}, generate() {}, cancel() {} }]) {
      await assert.rejects(
        runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) }),
        (error) => error.code === 'binding_missing' && error.message === 'The local image runtime is not installed, so no local model can generate and no generated image was produced.',
      );
    }
  });
});

describe('the binding is optional and probed, never required (S12)', () => {
  test('a build without the native module resolves to nothing, and does not throw', () => {
    assert.equal(runtime.probeBinding(), null, 'this build has no native binding installed');
    assert.equal(runtime.probeBinding({ require: () => { throw new Error('MODULE_NOT_FOUND'); } }), null);
    assert.equal(runtime.probeBinding({ require: () => ({}) }), null, 'a module that is not the expected shape is no binding');
    assert.equal(runtime.probeBinding({ require: () => ({ StableDiffusionContext: {} }) }), null, 'a module without the async context factory is no binding');
    assert.equal(runtime.probeBinding({ require: () => ({ StableDiffusionContext: class {} }) }), null, 'a class without `create` is no binding');
  });

  test('a module of the expected shape is the binding', () => {
    const module = { StableDiffusionContext: class { static create() {} } };
    assert.equal(runtime.probeBinding({ require: () => module }), module);
  });

  test('the probe names the package this build is aligned to, and not an invented one', () => {
    assert.equal(runtime.BINDING_MODULE, 'stable-diffusion-cpp-node-api', 'the real registry name, aligned to 0.15.0');
    const required = [];
    runtime.probeBinding({ require: (name) => { required.push(name); throw new Error('MODULE_NOT_FOUND'); } });
    assert.deepEqual(required, ['stable-diffusion-cpp-node-api'], 'the probe asks the registry for that one name');
  });

  test('the package gains no dependency and names no native module in its manifest', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    assert.equal(manifest.dependencies, undefined, 'nothing is a hard dependency');
    assert.equal(Object.keys(manifest.peerDependencies).includes('stable-diffusion-cpp-node-api'), false);
  });
});

// --- the tool's local route --------------------------------------------------------------

describe('the tool offers a local model only when the runtime resolves and the model is installed', () => {
  test('with no binding the schema is unchanged and nothing local can be selected', () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { tool } = makeTool({ agentRoot, localBinding: null });
    // T26 (S16): there is no enum to hold a local value any more; what decides is the resolution.
    assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['background', 'outputFormat', 'prompt', 'saveDir', 'seed', 'size', 'steps']);
    assert.match(tool.description, /local model/, 'and the description still names the local route');
  });

  test('with a binding and an installed model the local model is what the resolution picks', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    installModel(agentRoot, 'sdxl-base-1.0');
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(result.details.model, 'local:sd15', 'the first installed model, in catalog order');
    assert.equal(seen.generates, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(agentRoot, 'settings.json'), 'utf8')).imageGeneration.provider, 'local:sd15',
      'and the resolved provider is persisted');
  });

  test('a binding with no installed model selects nothing', async () => {
    const agentRoot = scratchRoot();
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), NO_PROVIDER);
    assert.equal(seen.generates, 0);
  });

  test('building the tool loads nothing and generates nothing', () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    makeTool({ agentRoot, localBinding: binding });
    assert.equal(seen.creates, 0);
    assert.equal(seen.generates, 0);
  });

  test('a stored local model with no runtime is not a candidate, so nothing is configured', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    fs.writeFileSync(path.join(agentRoot, 'settings.json'), `${JSON.stringify({ imageGeneration: { provider: 'local:sd15' } })}\n`);
    const { tool, seen } = makeTool({ agentRoot, localBinding: null });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), NO_PROVIDER);
    assert.deepEqual(result.details, {});
    assert.deepEqual(createdIn(path.join(agentRoot, 'generated-images')), [], 'no destination is created for a refused call');
    assert.equal(seen.auth, 0, 'the subscription login is never read');
    assert.equal(seen.request, 0);
  });

  test('a stored local model that is not installed is not a candidate either', async () => {
    const agentRoot = scratchRoot();
    fs.writeFileSync(path.join(agentRoot, 'settings.json'), `${JSON.stringify({ imageGeneration: { provider: 'local:sd15' } })}\n`);
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), NO_PROVIDER);
    assert.equal(seen.creates, 0);
    assert.equal(seen.generates, 0);
    assert.deepEqual(createdIn(path.join(agentRoot, 'generated-images')), []);
  });
});

describe('the three generation options are optional and only a local model takes them (S12)', () => {
  const options = [
    ['seed', 11],
    ['size', '512x768'],
    ['steps', 3],
  ];
  for (const [name, value] of options) {
    test(`${name} is refused on the subscription route with the route's own sentence, and nothing is sent`, async () => {
      const agentRoot = scratchRoot();
      const { tool, seen } = makeTool({ agentRoot });
      const result = await run(tool, { prompt: 'a red fox', [name]: value }, { ctx: codexCtx() });
      assert.equal(result.isError, true);
      assert.equal(textOf(result), LOCAL_ONLY);
      assert.equal(seen.auth, 0, 'the login is never read');
      assert.equal(seen.request, 0, 'nothing is dispatched');
      assert.deepEqual(createdIn(path.join(agentRoot, 'generated-images')), [], 'no directory is opened');
    });
  }

  test('a provider route refuses them the same way, before its readiness is read', async () => {
    const agentRoot = scratchRoot();
    fs.writeFileSync(path.join(agentRoot, 'settings.json'), `${JSON.stringify({ imageGeneration: { provider: 'openai', openaiModel: 'gpt-image-1' } })}\n`);
    // `openai` is ready in the resolution, and its own dispatch is never reached: the option wins.
    const registry = {
      getProviderAuthStatus: (provider) => (provider === 'openai' ? { configured: true, source: 'environment' } : {}),
      isUsingOAuth: () => false,
      getProviderAuth: async () => { throw new Error('a refused option must not resolve a credential'); },
    };
    for (const [name, value] of options) {
      const { tool, seen } = makeTool({ agentRoot });
      const result = await run(tool, { prompt: 'a red fox', [name]: value }, { ctx: { ...sessionCtx(), modelRegistry: registry } });
      assert.equal(result.isError, true, name);
      assert.equal(textOf(result), LOCAL_ONLY);
      assert.equal(seen.auth, 0);
      assert.equal(seen.request, 0);
      assert.deepEqual(createdIn(path.join(agentRoot, 'generated-images')), []);
    }
  });

  test('the schema declares them optional and says which models accept them', () => {
    const agentRoot = scratchRoot();
    const { tool } = makeTool({ agentRoot });
    const properties = tool.parameters.properties;
    assert.deepEqual(Object.keys(properties).sort(), ['background', 'outputFormat', 'prompt', 'saveDir', 'seed', 'size', 'steps'], 'and no model parameter: the provider is selected in /image-generation');
    for (const name of ['seed', 'size', 'steps']) {
      assert.equal(properties[name].optional, true, `${name} is optional`);
      assert.match(properties[name].description, /local model/, `${name} says which models take it`);
    }
    assert.equal(properties.seed.type, 'integer');
    assert.equal(properties.size.type, 'string');
    assert.equal(properties.steps.type, 'integer');
    assert.deepEqual(tool.parameters.required, ['prompt'], 'only the prompt is required');
  });

  test('the three options reach the runtime exactly as given, seed 0 and steps 1 included', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox', seed: 0, size: '512x768', steps: 1 });
    assert.notEqual(result.isError, true, textOf(result));
    const request = seen.requests[0];
    assert.equal(request.prompt, 'a red fox');
    assert.equal(request.negativePrompt, '');
    assert.equal(request.width, 512);
    assert.equal(request.height, 768);
    assert.deepEqual(request.sampleParams, { sampleSteps: 1, guidance: { txtCfg: 7 }, sampleMethod: 'euler_a' },
      'a one-step run is passed through, never replaced by the default, and the entry\'s own CFG and sampler ride along');
    assert.equal(request.seed, 0, 'a falsy seed is passed through, never replaced by a derived one');
    assert.equal(typeof request.signal, 'object', 'the call\'s own deadline signal reaches the binding');
    assert.equal(result.details.seed, 0, 'seed 0 is reported as 0');
    assert.match(textOf(result), /^seed: 0 — /m, 'and the echoed line says 0');
  });

  test('an omitted option keeps the catalog default and a derived seed that the answer names', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(seen.requests[0].width, 512);
    assert.equal(seen.requests[0].height, 512);
    assert.equal(seen.requests[0].sampleParams.sampleSteps, 30);
    assert.ok(Number.isInteger(result.details.seed), 'the derived seed is reported');
    assert.equal(seen.requests[0].seed, result.details.seed);
    assert.match(textOf(result), new RegExp(`seed: ${result.details.seed} — the same prompt, size, steps and seed reproduce this image`));
  });

  test('an option a local model cannot take keeps its own sentence, and nothing is generated', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    for (const [params, expected] of [
      [{ size: '2048x2048' }, SD15_SIZES],
      [{ steps: 51 }, SD15_STEPS],
      [{ seed: -1 }, SEED_REFUSED],
    ]) {
      const result = await run(tool, { prompt: 'a red fox', ...params });
      assert.equal(result.isError, true, JSON.stringify(params));
      assert.equal(textOf(result), expected);
      assert.equal(seen.generates, 0);
      assert.deepEqual(createdIn(path.join(agentRoot, 'generated-images')), []);
    }
  });
});

describe('the tool generates locally through the runtime and the subscription route\'s rules', () => {
  test('one local generation returns the image inline, saves it in the session folder and echoes the seed', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox' });

    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(result.details.model, 'local:sd15');
    assert.equal(path.dirname(result.details.path), sessionDir(agentRoot), "Pi's generated-images directory, scoped by session");
    assert.ok(textOf(result).includes(DEFAULT_SAVED_LINE), 'the destination sentence is the subscription route\'s own');
    const image = result.content.find((part) => part.type === 'image');
    assert.equal(image.mimeType, 'image/png');
    const saved = fs.readFileSync(result.details.path);
    assert.equal(image.data, saved.toString('base64'), 'the inline image is the bytes that were saved');
    assert.deepEqual(pngHeader(saved), { width: 512, height: 512, bitDepth: 8, colorType: 2 }, 'a real PNG of the requested size');
    assert.equal(result.details.seed, seen.requests[0].seed, 'the seed the binding used is the seed the answer reports');
    assert.match(textOf(result), new RegExp(`seed: ${result.details.seed}`), 'the seed is echoed so the image can be reproduced');
    assert.equal(seen.creates, 1);
    assert.equal(seen.generates, 1);
    assert.equal(seen.closes, 1);
  });

  test('the same seed run twice through the tool writes the same bytes', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const one = await run(tool, { prompt: 'a red fox', seed: 77 });
    const two = await run(tool, { prompt: 'a red fox', seed: 77 });
    assert.notEqual(one.isError, true, textOf(one));
    assert.notEqual(two.isError, true, textOf(two));
    assert.notEqual(one.details.path, two.details.path, 'a generated name is never reused');
    assert.equal(Buffer.compare(fs.readFileSync(one.details.path), fs.readFileSync(two.details.path)), 0, 'the same seed reproduces the image');
  });

  test('saveDir wins on the local route, exactly as it does on the subscription route', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const project = scratchRoot();
    const { binding } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox', saveDir: path.join(project, 'assets') });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(path.dirname(result.details.path), path.join(project, 'assets'));
    assert.ok(textOf(result).includes(CALL_DIR_SAVED_LINE));
    assert.deepEqual(createdIn(path.join(agentRoot, 'generated-images')), [], 'the default tree is not created when a directory is named');
  });

  test('the reservation and no-overwrite rules are the same sentence on both routes', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding } = fakeBinding();
    const eexist = Object.assign(new Error('EEXIST: raw OS text'), { code: 'EEXIST' });
    const io = {
      reserve() {
        throw eexist;
      },
    };
    const local = makeTool({ agentRoot, localBinding: binding, io });
    const localResult = await run(local.tool, { prompt: 'a red fox' });
    assert.equal(localResult.isError, true);
    assert.equal(textOf(localResult), RESERVE_REFUSED);
    assert.equal(textOf(localResult).includes('raw OS text'), false, 'no OS message reaches the answer');

    const { tool: subscription } = makeTool({ agentRoot, io });
    const subscriptionResult = await run(subscription, { prompt: 'a red fox' }, { ctx: codexCtx() });
    assert.equal(subscriptionResult.isError, true);
    assert.equal(textOf(subscriptionResult), RESERVE_REFUSED, 'the subscription route answers the same sentence');
  });

  test('both routes land in the same directory for the same input', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding } = fakeBinding();
    const local = makeTool({ agentRoot, localBinding: binding });
    const subscription = makeTool({ agentRoot });
    const localResult = await run(local.tool, { prompt: 'a red fox' });
    const subscriptionResult = await run(subscription.tool, { prompt: 'a red fox' }, { ctx: codexCtx() });
    assert.notEqual(localResult.isError, true, textOf(localResult));
    assert.notEqual(subscriptionResult.isError, true, textOf(subscriptionResult));
    assert.equal(path.dirname(localResult.details.path), path.dirname(subscriptionResult.details.path));
    assert.equal(localResult.details.mimeType, subscriptionResult.details.mimeType);
  });

  test('raw pixels that are not an image are one fixed sentence, and nothing is kept', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    // The runtime is now the only thing that encodes, so a binding cannot hand the tool an
    // unencoded image: what it can hand over is pixels that are not an image at all, and the
    // runtime's own fixed sentence is what the tool answers with.
    const { binding } = fakeBinding({ generate: () => [{ width: 512, height: 512, channel: 5, data: Buffer.alloc(10) }] });
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), FAILED);
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'the placeholder is cleaned up and no file is kept');
  });

  test('a cancelled local call stops the run and leaves no file or partial', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const controller = new AbortController();
    let started = () => {};
    const began = new Promise((resolve) => { started = resolve; });
    const { binding, seen } = fakeBinding({
      generate: () => {
        started();
        return new Promise(() => {});
      },
    });
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const pending = run(tool, { prompt: 'a red fox' }, { signal: controller.signal });
    await began;
    assert.equal(seen.generates, 1, 'the run started');
    controller.abort();
    const result = await pending;
    assert.equal(result.isError, true);
    assert.equal(textOf(result), ABORTED);
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'no file and no partial file are left behind');
    assert.equal(seen.aborts, 1, 'the context is told to stop');
    assert.equal(seen.closes, 1);
  });

  test('a throwing binding is one fixed sentence through the tool, never a retry', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding({
      generate: () => {
        throw new Error('RAW-NATIVE-ERROR-THAT-MUST-NEVER-BE-PRINTED');
      },
    });
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), FAILED);
    assert.equal(textOf(result).includes('RAW-NATIVE-ERROR'), false, 'no native error text reaches the answer');
    assert.equal(seen.generates, 1);
    assert.deepEqual(createdIn(sessionDir(agentRoot)), []);
  });

  test('a local call never touches the subscription login or its transport', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding } = fakeBinding();
    const { tool, seen } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox' }, { ctx: { ...sessionCtx(), modelRegistry: { getProviderAuthStatus() { throw new Error('no provider is read locally'); } } } });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(seen.auth, 0);
    assert.equal(seen.request, 0);
  });

  test('a stored local model that is no longer installed is not dispatched', async () => {
    const agentRoot = scratchRoot();
    fs.writeFileSync(path.join(agentRoot, 'settings.json'), `${JSON.stringify({ imageGeneration: { provider: 'local:sd15' } })}\n`);
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), NO_PROVIDER);
    assert.equal(seen.creates, 0);
  });
});

// --- T32 (S30): the two output options on the local route -----------------------------------------

describe('the local route has no alpha option and writes png, and says so before it generates', () => {
  const TRANSPARENT_UNSUPPORTED = 'image_generate cannot make a transparent background on this provider: generate on a flat key colour (default #FF00FF) with `background` omitted and run scripts/key_to_alpha.py from the image-generation skill. Nothing was sent.';
  const FORMAT_UNSUPPORTED = 'image_generate cannot produce webp on this provider: it returns png. Nothing was sent.';

  test('transparent is refused with the key-colour remedy, before the binding is touched', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox', background: 'transparent' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), TRANSPARENT_UNSUPPORTED);
    assert.equal(seen.creates, 0, 'no model is loaded');
    assert.equal(seen.generates, 0, 'and nothing is generated');
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'no directory is opened');
  });

  test('jpeg and webp are refused with the format sentence, and nothing is generated', async () => {
    for (const outputFormat of ['jpeg', 'webp']) {
      const agentRoot = scratchRoot();
      installModel(agentRoot, 'sd15');
      const { binding, seen } = fakeBinding();
      const { tool } = makeTool({ agentRoot, localBinding: binding });
      const result = await run(tool, { prompt: 'a red fox', outputFormat });
      assert.equal(result.isError, true, outputFormat);
      assert.equal(textOf(result), FORMAT_UNSUPPORTED.replace('webp', outputFormat));
      assert.equal(seen.creates, 0);
      assert.equal(seen.generates, 0);
      assert.deepEqual(createdIn(sessionDir(agentRoot)), []);
    }
  });

  test('opaque and auto are accepted, and the answer names the png the runtime wrote', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');
    for (const background of ['opaque', 'auto']) {
      const { binding } = fakeBinding();
      const { tool } = makeTool({ agentRoot, localBinding: binding });
      const result = await run(tool, { prompt: 'a red fox', background });
      assert.notEqual(result.isError, true, textOf(result));
      assert.equal(result.details.background, background);
      assert.equal(result.details.outputFormat, 'png');
      assert.match(result.details.path, /\.png$/);
    }
  });

  test('the header read answers the pixels the runtime encoded: RGB is absent, RGBA is present', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15');

    const rgb = fakeBinding();
    const rgbTool = makeTool({ agentRoot, localBinding: rgb.binding }).tool;
    const absent = await run(rgbTool, { prompt: 'a red fox' });
    assert.notEqual(absent.isError, true, textOf(absent));
    assert.equal(absent.details.alpha, 'absent', 'channel 3 is encoded as a PNG without an alpha channel');

    const rgba = fakeBinding({ generate: (request) => [pixelsFor(request.seed, request.width, request.height, 4)] });
    const rgbaTool = makeTool({ agentRoot, localBinding: rgba.binding }).tool;
    const present = await run(rgbaTool, { prompt: 'a red fox' });
    assert.notEqual(present.isError, true, textOf(present));
    assert.equal(present.details.alpha, 'present', 'channel 4 is encoded as RGBA, whose header carries alpha');
    assert.equal(textOf(present).includes('asset_report.py'), false, 'and no transparent background was requested, so nothing is claimed');
  });
});
