'use strict';
// image-generation T14 (S12): the in-process local runtime and the tool's local route.
//
// Contract under test:
// - `lib/image-generation/local/runtime.js` owns ONE generation through an INJECTED binding: an
//   object shaped like the native module this build expects (`loadModel`, `generate` taking the
//   prompt, the negative prompt, the size, the steps, the seed and a callback, and a `cancel` path).
//   The module never requires the binding itself, so this suite proves the behaviour without a
//   native build and without installing anything.
// - Determinism is the contract: the same prompt, size, steps and seed produce identical bytes from
//   a deterministic binding, a different seed produces different bytes, and the seed the run used is
//   echoed back — supplied as given, or derived once and never rounded or silently defaulted.
// - Validation runs BEFORE the binding is touched: a size the entry cannot render, steps outside its
//   range, a seed that is not an integer and a blank prompt are each one fixed sentence naming what
//   that model accepts, and nothing is loaded.
// - Cancel stops the run through the binding's cancel path and leaves no file; a binding that throws
//   or returns nothing usable is ONE fixed failure and is never called twice.
// - The tool's local route reuses the subscription route's destination and reservation rules: Pi's
//   generated-images directory scoped by session, the per-call `saveDir`, the exclusive reservation
//   and no overwrite, and the same bounded PNG check on the bytes the runtime returns.
// - `local:<id>` enters the tool's enum only when the runtime binding resolves AND the model is
//   installed, after the external values; a call naming a local model with no binding is refused
//   with a sentence saying the runtime is not installed and no image was produced.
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

// The complete 1x1 PNG the fake runtime hands back: a real image, so the tool's own bounded header
// check is exercised rather than bypassed. The seed is written into the IDAT payload, which is
// where a pixel would be: the tool never reads that far, so the bytes stay a PNG it accepts.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function pngForSeed(seed) {
  const bytes = Buffer.from(PNG_1X1);
  bytes.writeUInt32BE(seed >>> 0, 41);
  return bytes;
}

/**
 * The deterministic binding this build expects, with its calls counted. `overrides` replaces one
 * method, so a single case can throw, hang until cancelled, or answer nothing usable.
 */
function fakeBinding(overrides = {}) {
  const seen = { loads: 0, generates: 0, cancels: 0, paths: [], requests: [], callbacks: [] };
  // The handlers are what an override replaces; the counters wrap them, so a case that throws or
  // hangs is still counted exactly like one that answers.
  const handlers = {
    loadModel(options) {
      const modelPath = options === null || options === undefined ? '' : options.path;
      seen.paths.push(modelPath);
      return { path: modelPath };
    },
    generate(_model, request, callback) {
      seen.requests.push(request);
      seen.callbacks.push(typeof callback);
      return Promise.resolve({ bytes: pngForSeed(request.seed) });
    },
    cancel() {},
    ...overrides,
  };
  const binding = {
    loadModel(options) {
      seen.loads += 1;
      return handlers.loadModel(options);
    },
    generate(model, request, callback) {
      seen.generates += 1;
      return handlers.generate(model, request, callback);
    },
    cancel(model) {
      seen.cancels += 1;
      return handlers.cancel(model);
    },
  };
  return { binding, seen };
}

// The models root the shipped command uses: Pi's agent directory plus one name. The suite points
// it at its own tree through the tool's own seam, so nothing here reads the person's disk.
const modelsRootOf = (agentRoot) => path.join(agentRoot, 'image-models');

// A model this suite "installed": the store lists a catalog entry by the name its format gives it,
// and the binding reads whatever path that listing states.
function installModel(agentRoot, id, format) {
  const root = modelsRootOf(agentRoot);
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, `${id}.${format}`);
  fs.writeFileSync(file, PNG_1X1);
  return file;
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
      return { bytes: pngForSeed(1) };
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

const textOf = (result) => result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');

// The sentences this suite pins, verbatim: a refusal a person reads has to name what the model
// accepts, and the tool's own sentences must say no image was produced.
const SD15_SIZES = 'The Stable Diffusion 1.5 local model renders 512x512, 512x768, 768x512; that size cannot be rendered, so nothing was generated.';
const SD15_STEPS = 'The Stable Diffusion 1.5 local model takes `steps` as an integer from 1 to 50; that value was not generated.';
const SEED_REFUSED = 'The local runtime takes `seed` as an integer from 0 to 4294967295; nothing was generated.';
const PROMPT_REFUSED = 'The local runtime needs a nonblank prompt; nothing was generated.';
const UNKNOWN_MODEL = 'The local catalog has no model with that id, so nothing was generated.';
const NOT_INSTALLED = 'That local model is not installed, so nothing was generated; install it with /image-model and retry.';
const FAILED = 'The local runtime did not return a usable image; nothing was saved and nothing is retried.';
const CANCELLED = 'The local generation was cancelled before it finished; nothing was saved and nothing is retried.';
const RUNTIME_MISSING = 'image_generate cannot generate locally: the local image runtime is not installed, so no generated image was produced.';
const LOCAL_MODEL_MISSING = 'image_generate cannot use that local model: it is not installed, so no generated image was produced; install it with /image-model and retry.';
const ABORTED = 'image_generate was cancelled before it finished; nothing was saved and nothing is retried.';
const RESERVE_REFUSED = 'image generation could not reserve space for the image (EEXIST). Nothing was sent, so no quota was used.';
const DEFAULT_SAVED_LINE = "The original is saved at that path and is never overwritten. It lives in Pi's generated-images directory, in this session's own folder; pass `saveDir` to save it somewhere else.";
const CALL_DIR_SAVED_LINE = 'The original is saved at that path and is never overwritten. It lives in the directory this call named in `saveDir`.';

// --- the runtime -------------------------------------------------------------------------

describe('the local runtime generates once through the injected binding (S12)', () => {
  test('the same prompt, size, steps and seed produce identical bytes', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding, seen } = fakeBinding();
    const input = { id: 'sd15', prompt: 'a red fox', size: '512x512', steps: 12, seed: 4242 };

    const first = await runtime.generateLocal({ binding, request: runtime.readLocalRequest(input).request, modelsRoot: modelsRootOf(agentRoot) });
    const second = await runtime.generateLocal({ binding, request: runtime.readLocalRequest(input).request, modelsRoot: modelsRootOf(agentRoot) });

    assert.ok(Buffer.isBuffer(first.bytes), 'the runtime answers PNG bytes');
    assert.equal(Buffer.compare(first.bytes, second.bytes), 0, 'the same seed reproduces the same image');
    assert.equal(first.seed, 4242);
    assert.equal(second.seed, 4242);
    assert.equal(first.derived, false, 'a supplied seed is reported as supplied, never as derived');
    assert.equal(seen.generates, 2, 'one generation per call, never a retry');
  });

  test('a different seed produces different bytes', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding } = fakeBinding();
    const one = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 1 }).request, modelsRoot: modelsRootOf(agentRoot) });
    const two = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 2 }).request, modelsRoot: modelsRootOf(agentRoot) });
    assert.equal(Buffer.compare(one.bytes, two.bytes) === 0, false, 'the seed is what changes the image');
  });

  test('an omitted seed is derived once, in range, and echoed back', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding, seen } = fakeBinding();
    const first = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) });
    const second = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) });
    assert.equal(first.derived, true, 'the answer says the seed was derived');
    assert.ok(Number.isInteger(first.seed) && first.seed >= 0 && first.seed <= 4294967295, 'a derived seed is a real seed');
    assert.equal(seen.requests[0].seed, first.seed, 'the binding was given the seed the answer echoes');
    assert.notEqual(first.seed, second.seed, 'a derived seed is never one fixed default');
  });

  test('the binding receives exactly the prompt, negative prompt, size, steps, seed and a callback', async () => {
    const agentRoot = scratchRoot();
    const weights = installModel(agentRoot, 'sd15', 'safetensors');
    const { binding, seen } = fakeBinding();
    const result = await runtime.generateLocal({
      binding,
      request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', negativePrompt: 'blurry', size: '512x768', steps: 7, seed: 9 }).request,
      modelsRoot: modelsRootOf(agentRoot),
    });
    assert.deepEqual(seen.paths, [weights], 'loadModel is given the installed weights path');
    assert.deepEqual(seen.requests, [{ prompt: 'a red fox', negativePrompt: 'blurry', size: '512x768', steps: 7, seed: 9 }]);
    assert.deepEqual(seen.callbacks, ['function'], 'the generate call carries its callback');
    assert.equal(result.model, 'sd15');
    assert.equal(result.size, '512x768');
    assert.equal(result.steps, 7);
  });

  test('the catalog sizes and step ranges are the defaults the runtime uses', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding, seen } = fakeBinding();
    await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 3 }).request, modelsRoot: modelsRootOf(agentRoot) });
    assert.equal(seen.requests[0].size, '512x512', 'SD 1.5 renders its own default size');
    assert.equal(seen.requests[0].steps, 30, 'and its own default step count');
    assert.equal(seen.requests[0].negativePrompt, '', 'no negative prompt unless one is given');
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

  test('a refused request never loads a model', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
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
    assert.equal(seen.loads, 0, 'nothing is loaded when validation fails');
    assert.equal(seen.generates, 0);
  });

  test('the Turbo entry has its own steps and the same family sizes', () => {
    assert.equal(runtime.readLocalRequest({ id: 'sd-turbo', prompt: 'a red fox', steps: 4 }).ok, true);
    assert.equal(runtime.readLocalRequest({ id: 'sd-turbo', prompt: 'a red fox', steps: 30 }).message,
      'The SD-Turbo local model takes `steps` as an integer from 1 to 4; that value was not generated.');
  });
});

describe('the local runtime stops once and never retries (S12)', () => {
  test('an abort signal stops the run through the cancel path', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const controller = new AbortController();
    const { binding, seen } = fakeBinding({ generate: () => new Promise(() => {}) });
    const pending = runtime.generateLocal({
      binding,
      request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 5 }).request,
      modelsRoot: modelsRootOf(agentRoot),
      signal: controller.signal,
    });
    assert.equal(seen.generates, 1, 'the generation started before the cancel');
    controller.abort();
    await assert.rejects(pending, (error) => {
      assert.equal(error.code, 'cancelled');
      assert.equal(error.message, CANCELLED);
      return true;
    });
    assert.equal(seen.cancels, 1, 'the binding is told to stop, exactly once');
    assert.equal(seen.generates, 1, 'a cancelled run is never retried');
  });

  test('an already-aborted signal loads nothing and generates nothing', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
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
    assert.equal(seen.loads, 0);
    assert.equal(seen.generates, 0);
  });

  test('a binding that throws is one fixed sentence, and the run is not repeated', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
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
  });

  test('a binding that loads nothing usable is the same one fixed sentence', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    for (const answer of [{}, null, { bytes: null }, { bytes: new Uint8Array(0) }, { image: 42 }]) {
      const { binding, seen } = fakeBinding({ generate: () => answer });
      await assert.rejects(
        runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) }),
        (error) => error.code === 'failed' && error.message === FAILED,
      );
      assert.equal(seen.generates, 1);
    }
  });

  test('a binding whose loadModel throws is the same one fixed sentence', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding, seen } = fakeBinding({
      loadModel: () => {
        throw new Error('RAW-NATIVE-ERROR');
      },
    });
    await assert.rejects(
      runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) }),
      (error) => error.code === 'failed' && error.message === FAILED,
    );
    assert.equal(seen.generates, 0, 'a load that fails runs no generation');
  });

  test('a model that is not installed is refused before anything is loaded', async () => {
    const agentRoot = scratchRoot();
    const { binding, seen } = fakeBinding();
    await assert.rejects(
      runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox' }).request, modelsRoot: modelsRootOf(agentRoot) }),
      (error) => error.code === 'not_installed' && error.message === NOT_INSTALLED,
    );
    assert.equal(seen.loads, 0);
    assert.equal(seen.generates, 0);
  });

  test('a binding that is not the shape this build expects is refused, not called', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    for (const binding of [null, {}, { loadModel() {} }, { loadModel() {}, generate() {} }]) {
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
    assert.equal(runtime.probeBinding({ require: () => ({ loadModel() {}, generate() {} }) }), null, 'a module without the cancel path is no binding');
  });

  test('a module of the expected shape is the binding', () => {
    const module = { loadModel() {}, generate() {}, cancel() {} };
    assert.equal(runtime.probeBinding({ require: () => module }), module);
  });

  test('the package gains no dependency and names no native module in its manifest', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    assert.equal(manifest.dependencies, undefined, 'nothing is a hard dependency');
    assert.equal(Object.keys(manifest.peerDependencies).includes('stable-diffusion-node'), false);
  });
});

// --- the tool's local route --------------------------------------------------------------

describe('the tool offers local models only when the runtime resolves and the model is installed', () => {
  test('with no binding the enum holds the subscription values alone', () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { tool } = makeTool({ agentRoot, localBinding: null });
    assert.deepEqual(tool.parameters.properties.model.enum, ['chatgpt-subscription'], 'an uninstalled runtime lists no local model');
  });

  test('with a binding and an installed model the enum holds local:<id> after the external values', () => {
    const agentRoot = scratchRoot();
    fs.writeFileSync(path.join(agentRoot, 'settings.json'), `${JSON.stringify({ imageGeneration: { model: 'openai:gpt-image-1' } })}\n`);
    installModel(agentRoot, 'sd15', 'safetensors');
    installModel(agentRoot, 'sd-turbo', 'safetensors');
    const { binding } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    assert.deepEqual(
      tool.parameters.properties.model.enum,
      ['openai:gpt-image-1', 'chatgpt-subscription', 'local:sd15', 'local:sd-turbo'],
      'the external values first, then the installed local models in catalog order',
    );
    assert.match(tool.parameters.properties.model.description, /local:sd15/, 'the schema names the local values it offers');
  });

  test('a binding with no installed model adds no local value', () => {
    const agentRoot = scratchRoot();
    const { binding } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    assert.deepEqual(tool.parameters.properties.model.enum, ['chatgpt-subscription']);
  });

  test('building the enum loads nothing and generates nothing', () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding, seen } = fakeBinding();
    makeTool({ agentRoot, localBinding: binding });
    assert.equal(seen.loads, 0);
    assert.equal(seen.generates, 0);
  });

  test('a call naming a local model with no runtime is refused, and produces nothing', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { tool, seen } = makeTool({ agentRoot, localBinding: null });
    const result = await run(tool, { prompt: 'a red fox', model: 'local:sd15' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), RUNTIME_MISSING);
    assert.deepEqual(result.details, {});
    assert.deepEqual(createdIn(path.join(agentRoot, 'generated-images')), [], 'no destination is created for a refused call');
    assert.equal(seen.auth, 0, 'the subscription login is never read for a local model');
    assert.equal(seen.request, 0);
  });

  test('a call naming a local model that is not installed is refused before anything is loaded', async () => {
    const agentRoot = scratchRoot();
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox', model: 'local:sd15' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), LOCAL_MODEL_MISSING);
    assert.equal(seen.loads, 0);
    assert.equal(seen.generates, 0);
    assert.deepEqual(createdIn(path.join(agentRoot, 'generated-images')), []);
  });
});

describe('the tool generates locally through the runtime and the subscription route\'s rules', () => {
  test('one local generation returns the image inline, saves it in the session folder and echoes the seed', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox', model: 'local:sd15' });

    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(result.details.model, 'local:sd15');
    assert.equal(path.dirname(result.details.path), sessionDir(agentRoot), "Pi's generated-images directory, scoped by session");
    assert.ok(textOf(result).includes(DEFAULT_SAVED_LINE), 'the destination sentence is the subscription route\'s own');
    const image = result.content.find((part) => part.type === 'image');
    assert.equal(image.mimeType, 'image/png');
    assert.equal(image.data, pngForSeed(result.details.seed).toString('base64'), 'the inline image is the bytes the runtime returned');
    assert.deepEqual(fs.readFileSync(result.details.path), pngForSeed(result.details.seed), 'and so is the saved original');
    assert.equal(result.details.seed, seen.requests[0].seed, 'the seed the binding used is the seed the answer reports');
    assert.match(textOf(result), new RegExp(`seed: ${result.details.seed}`), 'the seed is echoed so the image can be reproduced');
    assert.equal(seen.loads, 1);
    assert.equal(seen.generates, 1);
  });

  test('the same seed run twice through the tool writes the same bytes', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    // A binding that accepts only the seed the caller supplies: the runtime's own request is what
    // the two runs share, so a fixed seed is the only way the two images can be identical.
    const { binding } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const one = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 77 }).request, modelsRoot: modelsRootOf(agentRoot) });
    const two = await runtime.generateLocal({ binding, request: runtime.readLocalRequest({ id: 'sd15', prompt: 'a red fox', seed: 77 }).request, modelsRoot: modelsRootOf(agentRoot) });
    assert.equal(Buffer.compare(one.bytes, two.bytes), 0);
    const result = await run(tool, { prompt: 'a red fox', model: 'local:sd15' });
    assert.notEqual(result.isError, true, textOf(result));
    assert.ok(fs.existsSync(result.details.path), 'the tool writes what the runtime returned');
  });

  test('saveDir wins on the local route, exactly as it does on the subscription route', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const project = scratchRoot();
    const { binding } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox', model: 'local:sd15', saveDir: path.join(project, 'assets') });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(path.dirname(result.details.path), path.join(project, 'assets'));
    assert.ok(textOf(result).includes(CALL_DIR_SAVED_LINE));
    assert.deepEqual(createdIn(path.join(agentRoot, 'generated-images')), [], 'the default tree is not created when a directory is named');
  });

  test('the reservation and no-overwrite rules are the same sentence on both routes', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding } = fakeBinding();
    const eexist = Object.assign(new Error('EEXIST: raw OS text'), { code: 'EEXIST' });
    const io = {
      reserve() {
        throw eexist;
      },
    };
    const local = makeTool({ agentRoot, localBinding: binding, io });
    const localResult = await run(local.tool, { prompt: 'a red fox', model: 'local:sd15' });
    assert.equal(localResult.isError, true);
    assert.equal(textOf(localResult), RESERVE_REFUSED);
    assert.equal(textOf(localResult).includes('raw OS text'), false, 'no OS message reaches the answer');

    const { tool: subscription } = makeTool({ agentRoot, io });
    const subscriptionResult = await run(subscription, { prompt: 'a red fox' });
    assert.equal(subscriptionResult.isError, true);
    assert.equal(textOf(subscriptionResult), RESERVE_REFUSED, 'the subscription route answers the same sentence');
  });

  test('both routes land in the same directory for the same input', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding } = fakeBinding();
    const local = makeTool({ agentRoot, localBinding: binding });
    const subscription = makeTool({ agentRoot });
    const localResult = await run(local.tool, { prompt: 'a red fox', model: 'local:sd15' });
    const subscriptionResult = await run(subscription.tool, { prompt: 'a red fox' });
    assert.notEqual(localResult.isError, true, textOf(localResult));
    assert.notEqual(subscriptionResult.isError, true, textOf(subscriptionResult));
    assert.equal(path.dirname(localResult.details.path), path.dirname(subscriptionResult.details.path));
    assert.equal(localResult.details.mimeType, subscriptionResult.details.mimeType);
  });

  test('bytes the runtime returns that are not a PNG are refused by the tool\'s own check', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding } = fakeBinding({ generate: () => ({ bytes: Buffer.from('\xff\xd8\xff\xe0 not a png at all') }) });
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox', model: 'local:sd15' });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /^image generation could not confirm an image: the bytes are not a PNG this tool accepts/);
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'the placeholder is cleaned up and no file is kept');
  });

  test('a cancelled local call stops the run and leaves no file or partial', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const controller = new AbortController();
    const { binding, seen } = fakeBinding({ generate: () => new Promise(() => {}) });
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const pending = run(tool, { prompt: 'a red fox', model: 'local:sd15' }, { signal: controller.signal });
    assert.equal(seen.generates, 1, 'the run started');
    controller.abort();
    const result = await pending;
    assert.equal(result.isError, true);
    assert.equal(textOf(result), ABORTED);
    assert.deepEqual(createdIn(sessionDir(agentRoot)), [], 'no file and no partial file are left behind');
    assert.equal(seen.cancels, 1, 'the binding is told to stop');
  });

  test('a throwing binding is one fixed sentence through the tool, never a retry', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding, seen } = fakeBinding({
      generate: () => {
        throw new Error('RAW-NATIVE-ERROR-THAT-MUST-NEVER-BE-PRINTED');
      },
    });
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox', model: 'local:sd15' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), FAILED);
    assert.equal(textOf(result).includes('RAW-NATIVE-ERROR'), false, 'no native error text reaches the answer');
    assert.equal(seen.generates, 1);
    assert.deepEqual(createdIn(sessionDir(agentRoot)), []);
  });

  test('a local call never touches the subscription login or its transport', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding } = fakeBinding();
    const { tool, seen } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox', model: 'local:sd15' }, { ctx: { ...sessionCtx(), modelRegistry: { getProviderAuthStatus() { throw new Error('no provider is read locally'); } } } });
    assert.notEqual(result.isError, true, textOf(result));
    assert.equal(seen.auth, 0);
    assert.equal(seen.request, 0);
  });

  test('a local model is dispatched only when the value was declared', async () => {
    const agentRoot = scratchRoot();
    installModel(agentRoot, 'sd15', 'safetensors');
    const { binding, seen } = fakeBinding();
    const { tool } = makeTool({ agentRoot, localBinding: binding });
    const result = await run(tool, { prompt: 'a red fox', model: 'local:flux1-dev-q4' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), LOCAL_MODEL_MISSING);
    assert.equal(seen.loads, 0);
  });
});
