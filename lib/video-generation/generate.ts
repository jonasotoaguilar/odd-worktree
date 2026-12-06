'use strict';
// T7 (S11, S12 — video-providers-local): the local Wan generation behind `video_generate`.
//
// What this module owns: ONE clip, from the configured pool entry to an `.mp4` file the assets tool
// records. It never picks the model (the `video` section's option is the model), never downloads,
// never installs and never touches the network. It reads the installed entry's own component files,
// loads the shared binding through a SEAM (`loadBinding`, never at module load), opens one context,
// generates ONE answer, encodes it through the package's runner seam and answers the provenance.
//
// THE MODEL TAKES A FRAME COUNT, NOT SECONDS. S11: a `seconds` value is converted with the entry's
// own `fps` (`wan/catalog.ts`), snapped to the documented frame shape of `4k+1` (`framesFor`, with
// the rule stated once there) and refused when it lands below five frames instead of being rounded
// up. Width and height are snapped to multiples of 16 (`snappedSide`); the presets the catalog does
// not own live here, one table per entry, because S11 defers them to the entry's own presets and the
// catalog was fixed to gain only `fps`.
//
// UNVERIFIED, stated rather than pretended (S15; no model is installed on this machine, so every
// number below comes from the binding's own document or from expectation, never from a measured
// run):
//   - the frame rate per entry (`wan/catalog.ts` marks it);
//   - the presets and the maximum frame count of each entry (`PROFILES`);
//   - the binding option names beyond `prompt`, `seed`, `videoFrames`, `width` and `height`
//     (`generationOptionsOf` — `flowShift` and, for an image-to-video entry, `initImagePath`);
//   - the pixel format the binding reports per channel count (`PIXEL_FORMATS`);
//   - the encode bound (`encodeTimeoutMs`: 60 s plus one second per frame, capped at one hour).
// The context options ARE the binding's documented ones (`diffusionModelPath`, `vaePath`,
// `t5xxlPath`, per L2 and `image-generation/local/runtime.ts`'s own role table), and no entry of the
// pool is an A14B, so `highNoiseDiffusionModelPath` is never set.
//
// Cancellation is the caller's `signal`: the context's own `abort()` stops the run in flight, the
// runner's own signal handling kills the ffmpeg child, the caller removes the temporary directory
// and NO asset is recorded. Nothing is retried anywhere, and `ctx.close()` always runs.
//
// The frames come back as raw RGB (`{ width, height, channel, data }` per frame). ffmpeg is the
// package's runner seam with a fixed argv array: the frames are written to ONE temporary raw file
// and named as ffmpeg's input, because the seam's `input` carries a STRING to a child's stdin and a
// raw pixel buffer cannot cross it without a second, non-string child path. No shell string is ever
// built, and the temporary file lives inside the directory the caller owns.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { BINDING_MODULE, BINDING_VERSION } = require('../shared/sd-binding.ts');
const { WorkspaceError } = require('./errors.ts');
const { POOL, entryOf } = require('./wan/catalog.ts');
const { agentDirOf, detectBinding, detectVulkan } = require('./wan/engine.ts');
const { componentPath } = require('./wan/store.ts');

// The source name a generated clip records. It is not a URL, a provider or a licence: the clip was
// produced here, so the record claims nothing about where it may be used.
const GENERATED_SOURCE = 'generated';

// Determinism is declared on the answer, not implied (S11): the seed and the files the request names
// ask for the same clip, and the bytes are NOT promised to be identical, because the driver, the
// backend and the binding version are what decide the pixels. The word is `seeded`, never
// `deterministic`, and the note is ONE sentence the confirmation and the answer share.
const DETERMINISM = 'seeded';
const DETERMINISM_NOTE =
  'the same seed, prompt, size, frame count and model files ask for the same clip, and the bytes are not promised to be identical: a different driver, backend or binding version can change the pixels.';

function determinismLine() {
  return `determinism: ${DETERMINISM} — ${DETERMINISM_NOTE}`;
}

const FFMPEG = 'ffmpeg';
const FFPROBE = 'ffprobe';

// The frame shape the model accepts: a count of the form `4k+1`, and never fewer than five frames.
// Source: S11 states the documented shape, and the upstream Wan requirement is that the frame count
// be one more than a multiple of four.
const FRAME_STEP = 4;
const MIN_FRAMES = 5;
// A side is a multiple of 16 pixels: the documented shape S11 names for the frame size.
const SIZE_STEP = 16;
// The clip length a call that names no `seconds` gets. UNVERIFIED: five seconds is the length both
// Wan families document, and their own frame caps land on the same 5 s at their own rate.
const DEFAULT_SECONDS = 5;
// A Wan seed is 32-bit unsigned, the same range the image slice hands its runtime.
const MIN_SEED = 0;
const MAX_SEED = 4294967295;
// The Wan sampling shift. UNVERIFIED option name and value, from the binding's API document (L2).
const FLOW_SHIFT = 5;

// The encode bound: a minute to start the encoder plus a second per frame, capped at the runner's own
// hard maximum. A 121-frame 1280x704 clip is ~181 s of bound, which is generous for a local encode.
const ENCODE_BASE_TIMEOUT_MS = 60_000;
const ENCODE_FRAME_TIMEOUT_MS = 1_000;
const MAX_ENCODE_TIMEOUT_MS = 3_600_000;
// One metadata read of the encoded clip, the bound the composer's own probe carries.
const PROBE_TIMEOUT_MS = 30_000;

// The channel count the binding reports, and the rawvideo pixel format ffmpeg reads it as.
// UNVERIFIED: read from the `{ width, height, channel, data }` shape and ffmpeg's own format names.
const PIXEL_FORMATS = Object.freeze({ 1: 'gray', 3: 'rgb24', 4: 'rgba' });

// What each pool entry documents for itself. UNVERIFIED, as the module header states: the presets and
// the frame cap come from the Wan model cards and not from a measured run, and the catalog owns only
// the frame rate.
const PROFILES = Object.freeze({
  'wan21-t2v-1.3b-q4': Object.freeze({ presets: Object.freeze(['832x480', '480x832']), maxFrames: 81 }),
  'wan22-ti2v-5b-q3': Object.freeze({ presets: Object.freeze(['1280x704', '704x1280']), maxFrames: 121 }),
  'wan22-ti2v-5b-q4': Object.freeze({ presets: Object.freeze(['1280x704', '704x1280']), maxFrames: 121 }),
  'wan22-ti2v-5b-q8': Object.freeze({ presets: Object.freeze(['1280x704', '704x1280']), maxFrames: 121 }),
});

// ONE fixed sentence per code. The range and preset sentences are built from the entry's own data, so
// a person learns what this model accepts; no caller string, path, seed or native message is
// formatted in.
const MESSAGES = Object.freeze({
  needs_generated: 'The video section is set to stock footage, so no clip can be generated: choose a local Wan model with /video-generation.',
  option_unknown: 'The video section is set to an option this slice cannot generate with; choose a local Wan model with /video-generation.',
  not_installed: 'That Wan model is not installed, so nothing was generated; install it with /video-generation and retry.',
  binding_unavailable: `The video slice needs the stable-diffusion binding at version ${BINDING_VERSION}, and that version is not installed; install it with /video-generation.`,
  prompt_required: 'video_generate needs `prompt`: a nonblank description of the clip, and nothing was generated.',
  seed_invalid: 'video_generate takes `seed` as an integer from 0 to 4294967295; nothing was generated.',
  asset_unknown: 'video_generate takes `from_asset` as the id of a still this production already recorded, and no still has that id; nothing was generated.',
  asset_needs_image_model: 'The installed Wan model is text-only, so `from_asset` needs one of the image-to-video entries: choose one with /video-generation.',
  generation_failed: 'The Wan model did not return usable frames; nothing was recorded and nothing is retried.',
  encode_failed: 'The frames could not be encoded with ffmpeg; nothing was recorded and nothing is retried.',
  probe_failed: 'The encoded clip could not be measured with ffprobe; nothing was recorded.',
  runner_required: 'video_generate needs a runner to call ffmpeg.',
  cancelled: 'The generation was cancelled before it finished; nothing was recorded and nothing is retried.',
});

function secondsMessage(entry, profile) {
  return `The installed Wan model takes \`seconds\` from ${MIN_FRAMES} frames to ${profile.maxFrames} frames at ${entry.fps} fps; that value is outside its range, so nothing was generated.`;
}

function sizeMessage(profile) {
  return `The installed Wan model takes \`size\` as one of ${profile.presets.join(', ')}; that size is not one of them, so nothing was generated.`;
}

class GenerateError extends WorkspaceError {
  constructor(code: string, message?: string) {
    super(code, typeof message === 'string' && message !== '' ? message : MESSAGES[code] ?? MESSAGES.generation_failed);
    this.name = 'GenerateError';
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isAborted(signal) {
  return Boolean(signal) && signal.aborted === true;
}

// --- the rules ---------------------------------------------------------------------------

// Whether a configured option is one of the pool entries. The generation direction of S12 reads it:
// stock footage under a Wan model, and generation under stock, are the two directions one option
// cannot satisfy at once.
function isPoolOption(optionId) {
  return typeof optionId === 'string' && POOL.some((entry) => entry.id === optionId);
}

// The entry's own presets and frame cap. A pool entry without a profile is a catalog this module was
// not written for, and it is refused rather than guessed at.
function profileOf(entry) {
  const profile = isObject(entry) ? PROFILES[entry.id] : undefined;
  if (!isObject(profile)) throw new GenerateError('option_unknown');
  return profile;
}

// The model takes a frame COUNT. The documented shape is `4k+1` (S11), so a raw `seconds * fps` is
// snapped to the nearest count of that shape, the closest legal value rather than a floor.
function framesFor(seconds, fps) {
  const raw = seconds * fps;
  const steps = Math.round((raw - 1) / FRAME_STEP);
  return steps * FRAME_STEP + 1;
}

// A side of the frame is a multiple of 16 (S11), and never zero.
function snappedSide(value) {
  return Math.max(SIZE_STEP, Math.round(value / SIZE_STEP) * SIZE_STEP);
}

function pixelFormatOf(channel) {
  const format = PIXEL_FORMATS[channel];
  return typeof format === 'string' ? format : null;
}

// The bound of the one encode: it grows with the work, and it never exceeds the runner's own maximum.
function encodeTimeoutMs(frames) {
  return Math.min(MAX_ENCODE_TIMEOUT_MS, ENCODE_BASE_TIMEOUT_MS + frames * ENCODE_FRAME_TIMEOUT_MS);
}

// The fixed argv of the encode. The frames are the INPUT, as rawvideo at the reported pixel format,
// size and rate; the output is H.264 yuv420p with the determinism flags the composer's own render
// carries. No element is ever re-parsed by a shell.
function encodeArgv({ pixelFormat, width, height, fps, input, output }) {
  return [
    '-v', 'error',
    '-f', 'rawvideo',
    '-pix_fmt', pixelFormat,
    '-s', `${width}x${height}`,
    '-r', String(fps),
    '-i', input,
    '-an',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-threads', '1',
    '-fflags', '+bitexact',
    '-flags:v', '+bitexact',
    '-map_metadata', '-1',
    '-y',
    output,
  ];
}

function confirmationText(request) {
  return [
    `video_generate will generate ${request.frames} frames at ${request.size} with ${request.entry.id}: this Wan model runs locally and is slow, so approve it and call the operation again with \`confirm: true\`.`,
    determinismLine(),
  ].join('\n');
}

// --- the request -------------------------------------------------------------------------

// The prompt, the seed, the frame count and the size the call asked for, validated BEFORE the binding
// is touched. `seed: null` means the caller gave none and one is drawn later; a supplied 0 is
// supplied. `fromAssetPath` is the recorded still an image-to-video entry conditions on.
function readRequest(input) {
  const entry = input.entry;
  const profile = input.profile;

  if (!isNonblankString(input.prompt)) throw new GenerateError('prompt_required');

  let fromAssetPath;
  if (input.fromAsset !== undefined && input.fromAsset !== null) {
    const fromAsset = input.fromAsset;
    const asset = isNonblankString(fromAsset) && typeof input.assetOf === 'function' ? input.assetOf(fromAsset) : null;
    if (!isObject(asset) || asset.kind !== 'image' || !isNonblankString(asset.file)) {
      throw new GenerateError('asset_unknown');
    }
    if (!Array.isArray(entry.tasks) || !entry.tasks.includes('image')) {
      throw new GenerateError('asset_needs_image_model');
    }
    fromAssetPath = asset.file;
  }

  const seconds = input.seconds === undefined ? DEFAULT_SECONDS : input.seconds;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    throw new GenerateError('seconds_out_of_range', secondsMessage(entry, profile));
  }
  const frames = framesFor(seconds, entry.fps);
  if (frames < MIN_FRAMES || frames > profile.maxFrames) {
    throw new GenerateError('seconds_out_of_range', secondsMessage(entry, profile));
  }

  const size = input.size === undefined ? profile.presets[0] : input.size;
  if (typeof size !== 'string' || !profile.presets.includes(size)) {
    throw new GenerateError('size_invalid', sizeMessage(profile));
  }
  const [rawWidth, rawHeight] = size.split('x').map((part) => Number.parseInt(part, 10));
  const width = snappedSide(rawWidth);
  const height = snappedSide(rawHeight);

  let seed = null;
  if (input.seed !== undefined && input.seed !== null) {
    if (!Number.isInteger(input.seed) || input.seed < MIN_SEED || input.seed > MAX_SEED) {
      throw new GenerateError('seed_invalid');
    }
    seed = input.seed;
  }

  return {
    entry,
    profile,
    prompt: input.prompt,
    seconds,
    frames,
    size,
    width,
    height,
    fps: entry.fps,
    duration: frames / entry.fps,
    seed,
    fromAssetPath,
  };
}

// --- the binding -------------------------------------------------------------------------

// The shape this build is aligned to: a module whose `StableDiffusionContext` answers an async
// `create` (the published binding declares it as a class, and an object with the same static works
// too), and a context that can generate video. Anything else is no binding, never a raw TypeError.
function isBinding(value) {
  if (!isObject(value)) return false;
  const context = value.StableDiffusionContext;
  if (typeof context !== 'function' && !isObject(context)) return false;
  return typeof context.create === 'function';
}

// The seam the binding is loaded through: ONE `require` in a `try`, never at module load, and
// injectable so no suite needs the native package installed.
function loadBinding(options) {
  const settings = isObject(options) ? options : {};
  const load = typeof settings.require === 'function' ? settings.require : require;
  try {
    const candidate = load(BINDING_MODULE);
    return isBinding(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

// The installed state of one entry is the section gate's own check (the `video` section is ready
// only when every component file is on disk), so this module trusts it and turns a path it cannot
// build into the same not-installed refusal instead of probing a second time.

// The three component paths of the entry, in the order the catalog states them (S9): the diffusion
// model, the umt5 text encoder and the VAE. No entry of the pool is an A14B, so no high-noise model
// is named.
function contextOptionsOf(entry, installRoot) {
  const rows = Array.isArray(entry.components) ? entry.components : [];
  if (rows.length !== 3) throw new GenerateError('not_installed');
  try {
    return {
      diffusionModelPath: componentPath(installRoot, rows[0]),
      t5xxlPath: componentPath(installRoot, rows[1]),
      vaePath: componentPath(installRoot, rows[2]),
    };
  } catch {
    throw new GenerateError('not_installed');
  }
}

// The generation call's own object. `prompt`, `seed`, `videoFrames`, `width` and `height` are the
// documented ones; the rest live here, in ONE place, with the header's UNVERIFIED note above them.
// The options the native binding takes for one clip. A frame source is added only when the caller
// supplied one, so an absent key and an empty path stay different.
type GenerationOptions = {
  prompt: any;
  seed: any;
  videoFrames: any;
  width: any;
  height: any;
  flowShift: any;
  initImagePath?: string;
};

function generationOptionsOf({ prompt, seed, frames, width, height, fromAssetPath }) {
  const options: GenerationOptions = {
    prompt,
    seed,
    videoFrames: frames,
    width,
    height,
    flowShift: FLOW_SHIFT,
  };
  if (isNonblankString(fromAssetPath)) options.initImagePath = fromAssetPath;
  return options;
}

function abortQuietly(context) {
  try {
    if (isObject(context) && typeof context.abort === 'function') context.abort();
  } catch {
    // A stop that failed on the binding's side is still a stop from this side.
  }
}

function closeQuietly(context) {
  try {
    if (isObject(context) && typeof context.close === 'function') context.close();
  } catch {
    // The native context is the binding's own to release; nothing is retried and nothing is claimed.
  }
}

function factsOf(detect, agentDir) {
  const check = typeof detect === 'function' ? detect : detectBinding;
  try {
    const facts = check({ agentDir });
    return isObject(facts) ? facts : {};
  } catch {
    return {};
  }
}

// --- the frames and the encode ------------------------------------------------------------

// The frames the binding answered, checked: an array of raw frames of the size and channel count the
// request asked for, every one filled exactly. Anything else is no clip and gets the fixed sentence.
function checkedFrames(answer, request) {
  const list = Array.isArray(answer) ? answer : (isObject(answer) && Array.isArray(answer.frames) ? answer.frames : null);
  if (list === null || list.length !== request.frames) throw new GenerateError('generation_failed');
  const first = list[0];
  if (!isObject(first)) throw new GenerateError('generation_failed');
  const { width, height, channel } = first;
  if (width !== request.width || height !== request.height) throw new GenerateError('generation_failed');
  if (pixelFormatOf(channel) === null) throw new GenerateError('generation_failed');
  for (const frame of list) {
    if (!isObject(frame) || frame.width !== width || frame.height !== height || frame.channel !== channel) {
      throw new GenerateError('generation_failed');
    }
    if (!(frame.data instanceof Uint8Array)) throw new GenerateError('generation_failed');
    if (frame.data.byteLength !== width * height * channel) throw new GenerateError('generation_failed');
  }
  return { width, height, channel, frames: list };
}

// Every frame's bytes, in order, into ONE file. The frames are written as they are, never re-encoded
// here, so ffmpeg is the only thing that touches the pixels.
function writeFrames(file, frames) {
  const descriptor = fs.openSync(file, 'w', 0o600);
  try {
    for (const frame of frames) {
      const bytes = Buffer.isBuffer(frame.data)
        ? frame.data
        : Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
      fs.writeSync(descriptor, bytes);
    }
  } finally {
    fs.closeSync(descriptor);
  }
}

// What ffprobe reads from the encoded clip: its picture size when the stream states one, and its
// duration when the format states a finite one. A field nobody measured is ABSENT, never zero.
async function probeClip({ file, run }) {
  let outcome;
  try {
    outcome = await run(
      FFPROBE,
      ['-v', 'error', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file],
      { timeoutMs: PROBE_TIMEOUT_MS },
    );
  } catch {
    throw new GenerateError('probe_failed');
  }
  if (!isObject(outcome) || outcome.status !== 0 || (outcome.error !== null && outcome.error !== undefined)) {
    throw new GenerateError('probe_failed');
  }
  let parsed;
  try {
    parsed = JSON.parse(String(outcome.stdout ?? ''));
  } catch {
    throw new GenerateError('probe_failed');
  }
  const streams = isObject(parsed) && Array.isArray(parsed.streams) ? parsed.streams : [];
  const stream = streams.find((row) => isObject(row) && row.codec_type === 'video') ?? streams[0];
  const format = isObject(parsed) && isObject(parsed.format) ? parsed.format : {};
  const duration = Number.parseFloat(String(format.duration));
  const probed: { width?: number; height?: number; duration?: number } = {};
  if (isObject(stream) && isPositiveInteger(stream.width)) probed.width = stream.width;
  if (isObject(stream) && isPositiveInteger(stream.height)) probed.height = stream.height;
  if (Number.isFinite(duration) && duration >= 0) probed.duration = duration;
  return probed;
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A scratch directory the OS keeps is the OS's own to clean.
  }
}

// --- the one generation -------------------------------------------------------------------

/**
 * One clip, or the confirmation that asks for one.
 *
 * Answers `{ status: 'confirmation', text, details }` when `confirm` is not `true` — no binding is
 * loaded and nothing runs — and `{ status: 'generated', record, provenance, tempDir }` after the
 * encode. Every refusal is a `GenerateError` with one fixed sentence, thrown before that work.
 */
async function generateClip(options) {
  const input = isObject(options) ? options : {};
  if (!isPoolOption(input.option)) throw new GenerateError('needs_generated');
  if (isAborted(input.signal)) throw new GenerateError('cancelled');

  const entry = entryOf(input.option);
  const profile = profileOf(entry);
  if (typeof input.run !== 'function') throw new GenerateError('runner_required');

  const bindingFacts = factsOf(input.detectBinding, agentDirOf(input.installRoot));
  if (bindingFacts.present !== true) throw new GenerateError('binding_unavailable');

  const gpu = isObject(input.gpu) ? input.gpu : {};
  const backend = (typeof input.detectVulkan === 'function' ? input.detectVulkan : detectVulkan)({ gpu });
  if (!isObject(backend) || backend.ready !== true) {
    throw new GenerateError('backend_not_ready', isObject(backend) ? backend.sentence : '');
  }

  const request = readRequest({
    entry,
    profile,
    prompt: input.prompt,
    seed: input.seed,
    seconds: input.seconds,
    size: input.size,
    fromAsset: input.fromAsset,
    assetOf: input.assetOf,
  });

  // The confirmation is the caller's own flag and no state is kept between calls (S11): the first
  // call answers the fixed sentence and the second, with `confirm: true`, does the work.
  if (input.confirm !== true) {
    return {
      status: 'confirmation',
      text: confirmationText(request),
      details: {
        ok: false,
        code: 'confirmation_required',
        model: entry.id,
        frames: request.frames,
        size: request.size,
        fps: request.fps,
        determinism: DETERMINISM,
      },
    };
  }

  const load = typeof input.loadBinding === 'function' ? input.loadBinding : loadBinding;
  const binding = input.binding !== undefined && input.binding !== null ? input.binding : load();
  if (!isBinding(binding)) throw new GenerateError('binding_unavailable');
  const contextOptions = contextOptionsOf(entry, input.installRoot);
  const seed = request.seed === null ? crypto.randomInt(MIN_SEED, MAX_SEED + 1) : request.seed;

  let context = null;
  try {
    context = await binding.StableDiffusionContext.create(contextOptions);
  } catch {
    throw new GenerateError('generation_failed');
  }
  if (!isObject(context) || typeof context.generateVideo !== 'function') {
    closeQuietly(context);
    throw new GenerateError('generation_failed');
  }
  if (isAborted(input.signal)) {
    closeQuietly(context);
    throw new GenerateError('cancelled');
  }

  // The context's own stop path, wired to the caller's signal before the run starts, so an abort
  // reaches the native run in flight instead of being noticed afterwards.
  const signal = input.signal;
  let onAbort = null;
  const stopped = new Promise((resolve, reject) => {
    onAbort = () => {
      abortQuietly(context);
      reject(new GenerateError('cancelled'));
    };
  });
  stopped.catch(() => {});
  if (signal !== null && signal !== undefined && typeof signal.addEventListener === 'function') {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  let answer;
  try {
    const generation = generationOptionsOf({
      prompt: request.prompt,
      seed,
      frames: request.frames,
      width: request.width,
      height: request.height,
      fromAssetPath: request.fromAssetPath,
    });
    const running = Promise.resolve().then(() => context.generateVideo(generation));
    running.catch(() => {});
    answer = await Promise.race([running, stopped]);
  } catch (error) {
    if (error instanceof GenerateError) throw error;
    throw new GenerateError('generation_failed');
  } finally {
    if (signal !== null && signal !== undefined && typeof signal.removeEventListener === 'function' && onAbort !== null) {
      signal.removeEventListener('abort', onAbort);
    }
    // The native context and its weights are released as soon as the frames are here: the encode is
    // plain CPU work and the model must not stay loaded behind it.
    closeQuietly(context);
  }
  if (isAborted(signal)) throw new GenerateError('cancelled');

  const checked = checkedFrames(answer, request);
  const pixelFormat = pixelFormatOf(checked.channel);

  // The temporary frames and the encoded clip live in the directory the caller owns, so a cancelled
  // or failed generation leaves nothing behind once the caller removes it.
  let workDir = isNonblankString(input.tempDir) ? input.tempDir : null;
  let owned = null;
  if (workDir === null) {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-generate-'));
    owned = workDir;
  }
  try {
    const rawFile = path.join(workDir, 'frames.rgb');
    const clipFile = path.join(workDir, 'clip.mp4');
    writeFrames(rawFile, checked.frames);
    let outcome;
    try {
      outcome = await input.run(
        FFMPEG,
        encodeArgv({
          pixelFormat,
          width: checked.width,
          height: checked.height,
          fps: request.fps,
          input: rawFile,
          output: clipFile,
        }),
        { timeoutMs: encodeTimeoutMs(request.frames), signal },
      );
    } catch {
      throw new GenerateError('encode_failed');
    }
    if (isAborted(signal)) throw new GenerateError('cancelled');
    if (!isObject(outcome) || outcome.status !== 0 || (outcome.error !== null && outcome.error !== undefined)) {
      throw new GenerateError('encode_failed');
    }

    const probe = await probeClip({ file: clipFile, run: input.run });
    const record = {
      source: GENERATED_SOURCE,
      path: clipFile,
      kind: 'video',
      model: entry.id,
      bindingVersion: isNonblankString(bindingFacts.version) ? bindingFacts.version : BINDING_VERSION,
      backend: gpu.backend === 'metal' ? 'metal' : 'vulkan',
      seed,
      prompt: request.prompt,
      frames: request.frames,
      size: request.size,
      fps: request.fps,
      duration: typeof probe.duration === 'number' && Number.isFinite(probe.duration) ? probe.duration : request.duration,
      width: probe.width ?? request.width,
      height: probe.height ?? request.height,
      determinism: DETERMINISM,
    };
    const provenance = {
      model: record.model,
      bindingVersion: record.bindingVersion,
      backend: record.backend,
      seed: record.seed,
      prompt: record.prompt,
      frames: record.frames,
      size: record.size,
      fps: record.fps,
      duration: record.duration,
      width: record.width,
      height: record.height,
    };
    return { status: 'generated', record, provenance, tempDir: workDir };
  } catch (error) {
    // A directory this module created itself is removed on a failure; the caller's own directory is
    // the caller's to remove, and the assets tool always does.
    if (owned !== null) removeDir(owned);
    throw error;
  }
}

module.exports = {
  DEFAULT_SECONDS,
  DETERMINISM,
  DETERMINISM_NOTE,
  FRAME_STEP,
  GENERATED_SOURCE,
  MESSAGES,
  MIN_FRAMES,
  GenerateError,
  encodeArgv,
  determinismLine,
  encodeTimeoutMs,
  framesFor,
  generateClip,
  isBinding,
  isPoolOption,
  loadBinding,
  pixelFormatOf,
  snappedSide,
};
