'use strict';
// image-generation T14 (S12): the ONE in-process local generation, through an INJECTED binding.
//
// What this module owns: one generation of one image by one curated local model. It never requires
// the native module, never downloads, never reaches the network and never writes a file: the caller
// hands over a `binding` shaped like the native module this build is aligned to, and receives PNG
// bytes back. That is what lets the suite prove the whole contract — determinism, validation,
// cancellation and one bounded attempt — without a native build, without weights and without a real
// model.
//
// WHAT THE BINDING IS, READ FROM THE REGISTRY AND NOT INFERRED. The package is
// `stable-diffusion-cpp-node-api` 0.15.0 — "Node.js N-API bindings for stable-diffusion.cpp" (MIT),
// an in-process diffusion runtime that reads GGUF and safetensors directly — and the name
// `BINDING_MODULE` below holds. Its published `src/js/index.d.ts` and `src/js/index.js` state this
// surface, and this module reads exactly these members and nothing else:
//   StableDiffusionContext.create({ modelPath, signal })
//                            opens the installed weights ON A BACKGROUND THREAD and resolves a
//                            context. It is asynchronous; there is no synchronous `loadModel`.
//   context.generateImage({ prompt, negativePrompt, width, height,
//                           sampleParams: { sampleSteps }, seed, signal })
//                            runs ONE generation and resolves an ARRAY of
//                            `{ width, height, channel, data }`, where `data` is RAW interleaved
//                            RGB(A) pixels. The seed, the size and the step count are per-call
//                            options, so all three reach the sampler exactly as this module was
//                            asked for them.
//   context.abort()          stops the run in flight. The runtime calls it when the caller's signal
//                            aborts, and waits for nothing else.
//   context.close()          releases the native context and its loaded weights. This module ALWAYS
//                            calls it, on success, failure and abort alike: the native model is not
//                            something a refused or finished run may leave loaded.
// It is NEVER a dependency of `package.json`, and a build without it simply has no local models.
//
// WHAT THE REAL API CANNOT EXPRESS, AND WHAT THIS MODULE DOES INSTEAD — stated here rather than
// pretended:
//   - PNG. The binding answers RAW PIXELS, never an encoded image, and it ships no encoder. The PNG
//     the tool publishes is therefore encoded HERE, with Node's own `node:zlib` and no dependency:
//     eight-bit RGB (channel 3) or RGBA (channel 4), filter 0 on every scanline, default deflate
//     level, no timestamp. That is what makes the bytes a function of the pixels alone, so a
//     reproducible seed reproduces the identical file.
//   - Progress. The binding's progress callback is PROCESS-GLOBAL (`setProgressCallback`), not a
//     per-call argument, so a per-call progress report would mean stealing the host process's
//     callback. This module does not touch it, and a local generation reports no progress; the
//     tool's own answer is the only report.
//   - The three things this build needed are all expressible here: `seed` and `width`/`height` are
//     per-call options, `sampleParams.sampleSteps` is the step count, and `abort()` stops the run.
//     Nothing is refused for want of them. What does NOT exist is the shape this module was first
//     written against and must never assume again: there is no synchronous `loadModel`, no
//     `cancel(model)` without a context, and no single `'<width>x<height>'` string — the context is
//     created asynchronously, the catalog's size is split into `width` and `height`, and the stop
//     path is the context's own `abort()`, with the context always closed afterwards.
// Nothing else of the binding is read, and no adapter error message ever leaves this module: one
// fixed sentence per failure is.
//
// Determinism is the contract. The caller supplies an integer and it is passed through exactly as
// given, 0 included, or a seed is derived once and echoed, so the same prompt, size, steps and seed
// can reproduce the same image. The model's OWN sizes and step range — the fields `catalog.ts` states
// per entry — are what a call is validated against, BEFORE the binding is touched: a size that
// family cannot render, steps outside its range, a seed that is not an integer and a blank prompt are
// each one fixed sentence naming what the model accepts, and no context is opened.
//
// Where the weights are: the catalog's entry plus the models root the caller injects, resolved
// through `./store.ts`'s own `listInstalled` — the ONE place that names and validates the files an
// install wrote — so this module never derives a path of its own, and a model that is not installed
// is `not_installed` before a context is opened. T29 (S33b): the entry's components are handed to the
// binding BY ROLE (`modelPath`, `diffusionModelPath`, `vaePath`, `clipLPath`, `clipGPath`,
// `t5xxlPath`, `llmPath`), its LoRA files travel to `generateImage` as `loras: [{ path, multiplier }]`,
// its trigger words are prepended to the prompt exactly once, and its own steps, CFG and sampler are
// the defaults a call that names none gets.
//
// What it refuses to do: retry (one attempt, always), keep a partial result (it returns bytes, so
// there is no file to leave behind), print a native error, or claim an image it did not receive.

const crypto = require('node:crypto');
const zlib = require('node:zlib');

const { LOCAL_MODELS, localModel } = require('./catalog.ts');
const store = require('./store.ts');

// T29 (S33b): the binding's OWN option name for each catalog role, read from
// `stable-diffusion-cpp-node-api` 0.15.0's `ContextOptions` and its `docs/API.md` ("use `modelPath`
// for single-file models (ckpt, safetensors, full gguf)", "use `diffusionModelPath` only for
// standalone diffusion-only component files", plus `vaePath`, `clipLPath`, `clipGPath`, `t5xxlPath`
// and `llmPath`). A role with no option here loads nothing, so `catalog.ts`'s validation refuses any
// role outside its list and this map stays exhaustive. `lora` is deliberately absent: it is not a
// context option but `generateImage`'s `loras`.
const ROLE_OPTION = Object.freeze({
  checkpoint: 'modelPath',
  diffusion: 'diffusionModelPath',
  vae: 'vaePath',
  'clip-l': 'clipLPath',
  'clip-g': 'clipGPath',
  t5xxl: 't5xxlPath',
  llm: 'llmPath',
});

// The native module this build is aligned to, and only probes: it is never required by this file at
// load, and it is never a dependency of the package.
const BINDING_MODULE = 'stable-diffusion-cpp-node-api';

// Stable Diffusion seeds are 32-bit unsigned: what the runtime accepts, and what a derived seed is
// drawn from. Nothing rounds, wraps or clamps a supplied seed into that range.
const MIN_SEED = 0;
const MAX_SEED = 4294967295;

// The PNG this module emits: eight-bit truecolour, with alpha when the binding answers four channels.
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_COLOR_TYPE = Object.freeze({ 3: 2, 4: 6 });
// The tool's own side limit, matched here so an answer no reader could accept is refused before it
// is encoded.
const MAX_SIDE = 16384;

// ONE fixed sentence per failure. A caller's value is never formatted in — the size and step
// sentences state what the model ACCEPTS, which is catalog data.
const MESSAGES = Object.freeze({
  binding_missing: 'The local image runtime is not installed, so no local model can generate and no generated image was produced.',
  unknown_model: 'The local catalog has no model with that id, so nothing was generated.',
  not_installed: 'That local model is not installed, so nothing was generated; install it with /image-generation and retry.',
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
  declare code: string;

  constructor(code, message?) {
    super(typeof message === 'string' ? message : MESSAGES[code] ?? MESSAGES.failed);
    this.name = 'LocalRuntimeError';
    this.code = code;
  }
}

// The shape this build is aligned to: the module's async context factory. A module that does not
// carry it is no binding — a caller that hands over half of one is the `binding_missing` refusal,
// never a raw TypeError.
function isBinding(value) {
  return value !== null
    && typeof value === 'object'
    && typeof value.StableDiffusionContext === 'function'
    && typeof value.StableDiffusionContext.create === 'function';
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
// none, and `generateLocal` derives exactly one. Every branch tests `undefined` by identity, so a
// supplied 0 is a supplied value and never "absent".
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
      // The catalog's own prefix, applied ONCE here, so every route that reaches the binding — the
      // tool included — sends the same prompt the entry asks for.
      prompt: composePrompt(entry, request.prompt),
      negativePrompt: typeof request.negativePrompt === 'string' ? request.negativePrompt : '',
      size,
      steps,
      seed,
    },
  };
}

// A request this module validated: the only shape `generateLocal` accepts, so a seed is never
// derived twice and a hand-built request is never generated. The size keeps the catalog's own
// `'<width>x<height>'` spelling, and only that shape is accepted.
function isRequest(value) {
  return value !== null
    && typeof value === 'object'
    && value.entry !== null
    && typeof value.entry === 'object'
    && typeof value.entry.id === 'string'
    && typeof value.prompt === 'string'
    && typeof value.negativePrompt === 'string'
    && typeof value.size === 'string'
    && /^[1-9][0-9]*x[1-9][0-9]*$/.test(value.size)
    && Number.isInteger(value.steps)
    && (value.seed === null || Number.isInteger(value.seed));
}

// The installed files of one entry, through the store's own listing: the ONE place the catalog's file
// names and the root's symlink rules are decided, so this module names no path of its own. The listing
// resolves the entry's whole closure (T29), so a LoRA preset also carries its base checkpoint's file
// and a Z-Image entry carries its VAE and its text encoder. Nothing installed is `null`, which the
// caller turns into `not_installed`; a root the store refuses is the same refusal.
function installedAssets(entry, modelsRoot) {
  let installed = [];
  try {
    installed = store.listInstalled(modelsRoot, LOCAL_MODELS);
  } catch {
    return null;
  }
  const match = installed.find((candidate) => candidate.id === entry.id);
  if (match === undefined) return null;

  // The context is built BY ROLE, and the first file of a role wins: the binding takes one path per
  // option. LoRA files stay out of it and travel to the generation call instead.
  const context = {};
  const loras = [];
  for (const file of match.files) {
    if (file.role === 'lora') {
      loras.push({ path: file.path, multiplier: entry.loraMultiplier });
      continue;
    }
    const option = ROLE_OPTION[file.role];
    if (option === undefined) continue;
    if (context[option] === undefined) context[option] = file.path;
  }
  if (Object.keys(context).length === 0) return null;
  return { context, loras };
}

// The multiplier travels only when the entry states one: the binding's own default (1.0) is not
// restated here, so a LoRA with no published scale is applied at the binding's default.
function loraOptions(loras) {
  return loras.map((lora) => (typeof lora.multiplier === 'number'
    ? { path: lora.path, multiplier: lora.multiplier }
    : { path: lora.path }));
}

// T29 (S33b): the entry's own sampler and CFG reach the sampler with the step count. The binding's
// `SampleParams` (0.15.0) takes `sampleSteps`, `sampleMethod` and `guidance: { txtCfg }`, and its
// `docs/API.md` documents `txtCfg` as the "Text guidance scale (CFG)". A field the entry leaves
// `null` is not sent at all, so the binding's own default stays the binding's.
// The binding's own `SampleParams`, filled only with what the catalog entry states.
interface BindingSampleParams {
  sampleSteps: any;
  guidance?: any;
  sampleMethod?: any;
}

function sampleParamsOf(entry, steps) {
  const sampleParams: BindingSampleParams = { sampleSteps: steps };
  if (typeof entry.guidance === 'number' && Number.isFinite(entry.guidance)) {
    sampleParams.guidance = { txtCfg: entry.guidance };
  }
  if (typeof entry.sampler === 'string' && entry.sampler !== '') sampleParams.sampleMethod = entry.sampler;
  return sampleParams;
}

// T29 (S33b): the entry's trigger words or prompt prefix, prepended EXACTLY once: a prompt that
// already starts with the prefix is not given a second copy.
function composePrompt(entry, prompt) {
  const prefix = typeof entry.promptPrefix === 'string' ? entry.promptPrefix.trim() : '';
  if (prefix === '') return prompt;
  if (prompt.trimStart().toLowerCase().startsWith(prefix.toLowerCase())) return prompt;
  return `${prefix}, ${prompt}`;
}

// The catalog's own size spelling, split into the per-call `width` and `height` the binding takes.
// The shape was already validated by `readLocalRequest`, and `isRequest` re-checks it.
function dimensions(size) {
  const [width, height] = size.split('x').map((part) => Number.parseInt(part, 10));
  return { width, height };
}

// The `signal` the binding accepts on `create` and `generateImage`, forwarded only when there is one,
// so a binding that honours it stops the run itself instead of being told afterwards.
function withSignal(options, signal) {
  return signal === null || signal === undefined ? options : { ...options, signal };
}

function aborted(signal) {
  return signal !== null && signal !== undefined && signal.aborted === true;
}

function isAbortError(error, signal) {
  if (aborted(signal)) return true;
  return error !== null && typeof error === 'object' && error.name === 'AbortError';
}

// The binding's own stop path. A context that throws here is already stopping, and its message is its
// own business: the answer is the fixed `cancelled` sentence either way.
function abortQuietly(context) {
  try {
    if (typeof context.abort === 'function') context.abort();
  } catch {
    // Nothing to do with a cancel that failed: the run is stopped from this side regardless.
  }
}

// The native context is released whatever happened — an image, a refusal or an abort — so no loaded
// model outlives one call.
function closeQuietly(context) {
  try {
    if (typeof context.close === 'function') context.close();
  } catch {
    // A close that fails is the binding's own failure; nothing is retried and nothing is claimed.
  }
}

// The CRC-32 a PNG chunk carries, computed once into a table so every chunk is one pass over it.
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value;
  }
  return table;
})();

function crc32(bytes) {
  let crc = -1;
  for (let index = 0; index < bytes.length; index += 1) crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, payload) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), payload]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, crc]);
}

// Raw pixels in, one PNG out: filter 0 on every scanline and the default deflate level, so the bytes
// are a function of the pixels alone and of nothing else — no timestamp, no random chunk, no
// platform-dependent encoder. This is what makes "the same seed reproduces the same file" true.
function encodePng({ width, height, channel, data }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = PNG_COLOR_TYPE[channel];
  // Bytes 10-12 stay 0: compression, filter and interlace methods, which PNG fixes at 0.
  const stride = width * channel;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let row = 0; row < height; row += 1) {
    raw[row * (stride + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + row * stride, stride).copy(raw, row * (stride + 1) + 1);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// The PNG of the first image in the answer, or nothing. The binding answers `SdImage[]` with raw
// pixels, so anything that is not exactly filled RGB or RGBA of a sane size is no image at all, and
// says so with the one fixed `failed` sentence instead of a half-encoded file.
function pngOf(images) {
  const first = Array.isArray(images) ? images[0] : null;
  if (first === null || typeof first !== 'object') return null;
  const { width, height, channel, data } = first;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null;
  if (width > MAX_SIDE || height > MAX_SIDE) return null;
  if (channel !== 3 && channel !== 4) return null;
  if (!(data instanceof Uint8Array)) return null;
  if (data.byteLength !== width * height * channel) return null;
  return encodePng({ width, height, channel, data });
}

// ONE generation. The order is the contract: the binding, the request this module validated, the
// installed weights, the context, the ONE run, the close — and the seed the run used is in the
// answer. An abort stops the run through the context's own abort path, closes it, and rejects with
// the fixed `cancelled` sentence; a throw, a rejected create included, and an answer with no usable
// pixels are the same fixed `failed` sentence, and nothing is ever called a second time.
async function generateLocal(options) {
  const input = options !== null && typeof options === 'object' ? options : {};
  const binding = input.binding;
  if (!isBinding(binding)) throw new LocalRuntimeError('binding_missing');
  const request = input.request;
  if (!isRequest(request)) throw new LocalRuntimeError('request');
  const signal = input.signal;
  if (aborted(signal)) throw new LocalRuntimeError('cancelled');

  const assets = installedAssets(request.entry, input.modelsRoot);
  if (assets === null) throw new LocalRuntimeError('not_installed');

  const seed = request.seed === null ? crypto.randomInt(MIN_SEED, MAX_SEED + 1) : request.seed;
  const derived = request.seed === null;
  const { width, height } = dimensions(request.size);

  let context = null;
  try {
    context = await binding.StableDiffusionContext.create(withSignal(assets.context, signal));
  } catch (error) {
    throw isAbortError(error, signal) ? new LocalRuntimeError('cancelled') : new LocalRuntimeError('failed');
  }
  if (context === null || typeof context !== 'object' || typeof context.generateImage !== 'function') {
    throw new LocalRuntimeError('failed');
  }
  // The abort may have landed while the weights were opening: nothing runs after it.
  if (aborted(signal)) {
    closeQuietly(context);
    throw new LocalRuntimeError('cancelled');
  }

  let onAbort = null;
  const stopped = new Promise((_, fail) => {
    onAbort = () => {
      abortQuietly(context);
      fail(new LocalRuntimeError('cancelled'));
    };
  });
  if (signal !== null && signal !== undefined && typeof signal.addEventListener === 'function') {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    // `generateImage` is called here, synchronously, so an abort that arrives after this call really
    // does stop a run in flight. A synchronous throw becomes a rejection like any other failure.
    const generation: { prompt: any; negativePrompt: any; width: any; height: any; sampleParams: any; seed: any; loras?: any } = {
      prompt: request.prompt,
      negativePrompt: request.negativePrompt,
      width,
      height,
      sampleParams: sampleParamsOf(request.entry, request.steps),
      seed,
    };
    if (assets.loras.length > 0) generation.loras = loraOptions(assets.loras);
    const running = (async () => context.generateImage(withSignal(generation, signal)))();
    running.catch(() => {});
    const answer = await Promise.race([running, stopped]);
    const bytes = pngOf(answer);
    if (bytes === null) throw new LocalRuntimeError('failed');
    return { bytes, seed, derived, model: request.entry.id, size: request.size, steps: request.steps };
  } catch (error) {
    if (error instanceof LocalRuntimeError) throw error;
    throw isAbortError(error, signal) ? new LocalRuntimeError('cancelled') : new LocalRuntimeError('failed');
  } finally {
    if (signal !== null && signal !== undefined && typeof signal.removeEventListener === 'function' && onAbort !== null) {
      signal.removeEventListener('abort', onAbort);
    }
    closeQuietly(context);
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
