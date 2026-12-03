'use strict';
// image-generation T14 (S12): the ONE in-process local generation, through an INJECTED binding.
//
// What this module owns: one generation of one image by one curated local model. It never requires
// the native module, never downloads, never reaches the network and never writes a file: the caller
// hands over a `binding` shaped like the native module this build expects, and receives PNG bytes
// back. That is what lets the suite prove the whole contract — determinism, validation, cancel and
// one bounded attempt — without a native build, without weights and without a real model.
//
// The binding this build expects (the N-API bindings of stable-diffusion.cpp, `BINDING_MODULE`
// below; it is NOT a dependency of `package.json`, and a build without it simply has no local
// models):
//   loadModel({ path })                      opens the installed weights file, returns a handle.
//   generate(model, request, callback)       runs ONE generation. `request` is exactly
//                                            `{ prompt, negativePrompt, size, steps, seed }`, where
//                                            `size` is the catalog's own `'<width>x<height>'`
//                                            spelling; `callback` is the progress callback. It
//                                            resolves with `{ bytes }` (or `{ image }`, or the bytes
//                                            themselves) — PNG bytes, which is what the runtime
//                                            answers.
//   cancel(model)                            stops the run in flight. The runtime calls it when the
//                                            caller's signal aborts, and waits for nothing else.
// Nothing else of the binding is read, and no adapter error message ever leaves this module: one
// fixed sentence per failure is.
//
// Determinism is the contract. The seed is required: the caller supplies an integer and it is
// passed through exactly as given, or it is derived ONCE here (never rounded, never a silent 0) and
// echoed in the answer, so the same prompt, size, steps and seed can reproduce the same image. The
// model's OWN sizes and step range — the fields `catalog.js` states per entry — are what a call is
// validated against, BEFORE the binding is touched: a size that family cannot render, steps outside
// its range, a seed that is not an integer and a blank prompt are each one fixed sentence naming
// what the model accepts, and nothing is loaded.
//
// Where the weights are: the catalog's entry plus the models root the caller injects, resolved
// through `./store.js`'s own `listInstalled` — the ONE place that names and validates the file an
// install wrote — so this module never derives a path of its own, and a model that is not installed
// is `not_installed` before a load is attempted.
//
// What it refuses to do: retry (one attempt, always), keep a partial result (it returns bytes, so
// there is no file to leave behind), print a native error, or claim an image it did not receive.

const crypto = require('node:crypto');

const { LOCAL_MODELS, localModel } = require('./catalog.js');
const store = require('./store.js');

// The native module this build expects, and only probes: it is never required by this file at load,
// and it is never a dependency of the package.
const BINDING_MODULE = 'stable-diffusion-node';

// Stable Diffusion seeds are 32-bit unsigned: what the runtime accepts, and what a derived seed is
// drawn from. Nothing rounds, wraps or clamps a supplied seed into that range.
const MIN_SEED = 0;
const MAX_SEED = 4294967295;

// ONE fixed sentence per failure. A caller's value is never formatted in — the size and step
// sentences state what the model ACCEPTS, which is catalog data.
const MESSAGES = Object.freeze({
  binding_missing: 'The local image runtime is not installed, so no local model can generate and no generated image was produced.',
  unknown_model: 'The local catalog has no model with that id, so nothing was generated.',
  not_installed: 'That local model is not installed, so nothing was generated; install it with /image-model and retry.',
  prompt: 'The local runtime needs a nonblank prompt; nothing was generated.',
  seed: 'The local runtime takes `seed` as an integer from 0 to 4294967295; nothing was generated.',
  request: 'The local runtime was asked to generate a request it had not validated, so nothing was generated.',
  failed: 'The local runtime did not return a usable image; nothing was saved and nothing is retried.',
  cancelled: 'The local generation was cancelled before it finished; nothing was saved and nothing is retried.',
});

// The two sentences that depend on WHICH model refused: both name what that entry states, so a
// person learns what to pass instead of being told only that something was wrong.
function sizeMessage(entry) {
  return `The ${entry.label} local model renders ${entry.sizes.join(', ')}; that size cannot be rendered, so nothing was generated.`;
}

function stepsMessage(entry) {
  return `The ${entry.label} local model takes \`steps\` as an integer from ${entry.steps.min} to ${entry.steps.max}; that value was not generated.`;
}

class LocalRuntimeError extends Error {
  constructor(code, message) {
    super(typeof message === 'string' ? message : MESSAGES[code] ?? MESSAGES.failed);
    this.name = 'LocalRuntimeError';
    this.code = code;
  }
}

// The shape this build expects. A module that does not carry all three is no binding: a caller that
// hands over half of one is the `binding_missing` refusal, never a raw TypeError.
function isBinding(value) {
  return value !== null
    && typeof value === 'object'
    && typeof value.loadModel === 'function'
    && typeof value.generate === 'function'
    && typeof value.cancel === 'function';
}

// Whether this build can generate locally AT ALL: one `require` in a `try`. `require` is injectable
// so a suite proves both states without installing anything. Nothing is cached, so no probe arms a
// hook or a background read, and the answer is only ever `null` or a binding.
function probeBinding(options) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const load = typeof opts.require === 'function' ? opts.require : require;
  try {
    const candidate = load(BINDING_MODULE);
    return isBinding(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

// Validation and derivation, and nothing else: it is synchronous, reads no file, requires no
// binding and draws no random number when a seed is supplied. `seed: null` means the caller supplied
// none, and `generateLocal` derives exactly one.
function readLocalRequest(input) {
  const request = input !== null && typeof input === 'object' ? input : {};
  const entry = localModel(request.id);
  if (entry === null) return { ok: false, code: 'unknown_model', message: MESSAGES.unknown_model };
  if (typeof request.prompt !== 'string' || request.prompt.trim().length === 0) {
    return { ok: false, code: 'prompt', message: MESSAGES.prompt };
  }

  const size = request.size === undefined ? entry.defaultSize : request.size;
  if (typeof size !== 'string' || !entry.sizes.includes(size)) {
    return { ok: false, code: 'size', message: sizeMessage(entry) };
  }

  const steps = request.steps === undefined ? entry.steps.default : request.steps;
  if (!Number.isInteger(steps) || steps < entry.steps.min || steps > entry.steps.max) {
    return { ok: false, code: 'steps', message: stepsMessage(entry) };
  }

  let seed = null;
  if (request.seed !== undefined) {
    if (!Number.isInteger(request.seed) || request.seed < MIN_SEED || request.seed > MAX_SEED) {
      return { ok: false, code: 'seed', message: MESSAGES.seed };
    }
    seed = request.seed;
  }

  return {
    ok: true,
    request: {
      entry,
      prompt: request.prompt,
      negativePrompt: typeof request.negativePrompt === 'string' ? request.negativePrompt : '',
      size,
      steps,
      seed,
    },
  };
}

// A request this module validated: the only shape `generateLocal` accepts, so a seed is never
// derived twice and a hand-built request is never generated.
function isRequest(value) {
  return value !== null
    && typeof value === 'object'
    && value.entry !== null
    && typeof value.entry === 'object'
    && typeof value.entry.id === 'string'
    && typeof value.prompt === 'string'
    && typeof value.negativePrompt === 'string'
    && typeof value.size === 'string'
    && Number.isInteger(value.steps)
    && (value.seed === null || Number.isInteger(value.seed));
}

// The installed weights file, through the store's own listing: the ONE place the catalog's file name
// and the root's symlink rules are decided, so this module names no path of its own. Nothing
// installed is `not_installed`; a root the store refuses is the same refusal.
function installedWeights(entry, modelsRoot) {
  try {
    const installed = store.listInstalled(modelsRoot, LOCAL_MODELS);
    const match = installed.find((candidate) => candidate.id === entry.id);
    return match === undefined ? '' : match.path;
  } catch {
    return '';
  }
}

// The bytes of one answer, or nothing. A binding may hand the image back directly, as `bytes` or as
// `image`; anything else, empty included, is no image at all.
function bytesOf(answer) {
  if (answer instanceof Uint8Array) return Buffer.from(answer.buffer, answer.byteOffset, answer.byteLength);
  if (answer === null || typeof answer !== 'object') return null;
  for (const candidate of [answer.bytes, answer.image]) {
    if (candidate instanceof Uint8Array && candidate.byteLength > 0) {
      return Buffer.from(candidate.buffer, candidate.byteOffset, candidate.byteLength);
    }
  }
  return null;
}

// ONE generation. The order is the contract: the binding, then the request this module validated,
// then the installed weights, then the load, then the ONE run — and the seed the run used is in the
// answer. A cancel stops the run through the binding's own path and rejects with the fixed
// `cancelled` sentence; a throw, a synchronous throw included, and an answer with no bytes are the
// same fixed `failed` sentence, and nothing is ever called a second time.
async function generateLocal(options) {
  const input = options !== null && typeof options === 'object' ? options : {};
  const binding = input.binding;
  if (!isBinding(binding)) throw new LocalRuntimeError('binding_missing');
  const request = input.request;
  if (!isRequest(request)) throw new LocalRuntimeError('request');
  const signal = input.signal;
  if (signal !== null && signal !== undefined && signal.aborted) throw new LocalRuntimeError('cancelled');

  const modelPath = installedWeights(request.entry, input.modelsRoot);
  if (modelPath === '') throw new LocalRuntimeError('not_installed');

  const seed = request.seed === null ? crypto.randomInt(MIN_SEED, MAX_SEED + 1) : request.seed;
  const derived = request.seed === null;
  const payload = { prompt: request.prompt, negativePrompt: request.negativePrompt, size: request.size, steps: request.steps, seed };

  let model = null;
  try {
    model = binding.loadModel({ path: modelPath });
  } catch {
    throw new LocalRuntimeError('failed');
  }
  // The cancel may have landed while the weights were opening: nothing runs after it.
  if (signal !== null && signal !== undefined && signal.aborted) {
    cancelQuietly(binding, model);
    throw new LocalRuntimeError('cancelled');
  }

  const progress = typeof input.onProgress === 'function' ? input.onProgress : () => {};
  let onAbort = null;
  const stopped = new Promise((_, fail) => {
    onAbort = () => {
      cancelQuietly(binding, model);
      fail(new LocalRuntimeError('cancelled'));
    };
  });
  if (signal !== null && signal !== undefined && typeof signal.addEventListener === 'function') {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    // `generate` is called here, synchronously, so a cancel that arrives after this call really does
    // stop a run in flight. A synchronous throw becomes a rejection like any other failure.
    const running = (async () => binding.generate(model, payload, progress))();
    running.catch(() => {});
    const answer = await Promise.race([running, stopped]);
    const bytes = bytesOf(answer);
    if (bytes === null) throw new LocalRuntimeError('failed');
    return { bytes, seed, derived, model: request.entry.id, size: request.size, steps: request.steps };
  } catch (error) {
    if (error instanceof LocalRuntimeError) throw error;
    throw new LocalRuntimeError('failed');
  } finally {
    if (signal !== null && signal !== undefined && typeof signal.removeEventListener === 'function' && onAbort !== null) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

// The binding's own stop path. A binding that throws here is already stopping, and its message is
// its own business: the answer is the fixed `cancelled` sentence either way.
function cancelQuietly(binding, model) {
  try {
    binding.cancel(model);
  } catch {
    // Nothing to do with a cancel that failed: the run is stopped from this side regardless.
  }
}

module.exports = {
  BINDING_MODULE,
  LocalRuntimeError,
  MESSAGES,
  generateLocal,
  isBinding,
  probeBinding,
  readLocalRequest,
};
