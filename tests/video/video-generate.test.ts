'use strict';
// T7 (S11, S12 — video-providers-local): the twelfth operation of `video_assets`, `video_generate`,
// exercised through the boundary a caller sees — the tool the host receives, its declared schema,
// `execute` and the result it answers — plus the pure frame/size rules of `generate.ts`.
//
// Contract under test:
// - The operation exists as the twelfth one, takes `prompt`, `seed`, `seconds`, `size`, `from_asset`
//   and `confirm`, and takes NO model, provider, engine or option parameter.
// - Its refusals come before any work, one fixed sentence per code: the configured option is stock;
//   the pool entry is not installed (the section remedy); the binding is missing or at another
//   version; the backend is not ready (the engine's sentence, verbatim); `from_asset` names no
//   recorded still; `from_asset` on the 1.3B text-only entry; `seconds` outside the entry's range;
//   `size` outside the entry's presets.
// - A video model takes a FRAME COUNT: `seconds` is converted with the entry's own `fps` and snapped
//   to the documented `4k+1` shape, width and height snap to multiples of 16, and a value that snaps
//   below 5 frames is refused instead of rounded up.
// - The binding is loaded through a seam, never at module load; the context is created with the
//   entry's diffusion model, text encoder and VAE and no high-noise model; `generateVideo` gets the
//   prompt, the seed, the frame count and the size.
// - The raw frames go to ffmpeg through the package's runner seam with a fixed argv and a timeout
//   that scales with the frame count; a failure names ffmpeg and records nothing.
// - The clip is recorded as `source: 'generated'` with its model, binding version, backend, the seed
//   actually used, the prompt, the frame count, the size, the frame rate, the duration, its digest
//   and the ffprobe numbers — and no licence, author or provider.
// - The answer, its `details` and the recorded asset declare `determinism: 'seeded'` with ONE fixed
//   sentence: the same inputs ask for the same clip, and the bytes are NOT promised to be identical,
//   because a different driver, backend or binding version can change the pixels. The sentence says
//   `seeded` and never `deterministic`, appears once per answer, and the confirmation states it too,
//   so the person approving the generation reads it before it runs.
// - A cancellation aborts the context, kills the child, removes the temporary frames and leaves no
//   recorded asset; nothing is retried.
// - The first generation of a production answers `confirmation_required` and performs on the
//   `confirm: true` round trip, with no state kept between calls.
// - `ctx.close()` runs on success, refusal and cancellation alike.
// - The section rule both ways: stock operations refuse under a pool entry, generation refuses
//   under stock, and each direction is one fixed sentence naming `/video-generation`.
//
// Every dependency is injected and every directory is a scratch OS temp directory outside the
// worktree; no binding is installed, nothing reaches the network, a real model or a real ffmpeg.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TOOL = require('../../lib/video-generation/assets-tool.ts');
const generate = require('../../lib/video-generation/generate.ts');
const { createCache } = require('../../lib/video-generation/cache.ts');

const ENTRY = 'wan22-ti2v-5b-q4';
const TEXT_ONLY = 'wan21-t2v-1.3b-q4';

// The fixed sentences this task owns, verbatim.
const NEEDS_GENERATED = 'The video section is set to stock footage, so no clip can be generated: choose a local Wan model with /video-generation.';
const NEEDS_STOCK = 'The video section is set to a local Wan model, so stock footage cannot be used: choose Pexels or Pixabay with /video-generation.';
const BINDING_UNAVAILABLE = 'The video slice needs the stable-diffusion binding at version 0.15.0, and that version is not installed; install it with /video-generation.';
const PROMPT_REQUIRED = 'video_generate needs `prompt`: a nonblank description of the clip, and nothing was generated.';
const SEED_INVALID = 'video_generate takes `seed` as an integer from 0 to 4294967295; nothing was generated.';
const ASSET_UNKNOWN = 'video_generate takes `from_asset` as the id of a still this production already recorded, and no still has that id; nothing was generated.';
const ASSET_NEEDS_IMAGE_MODEL = 'The installed Wan model is text-only, so `from_asset` needs one of the image-to-video entries: choose one with /video-generation.';
const ENCODE_FAILED = 'The frames could not be encoded with ffmpeg; nothing was recorded and nothing is retried.';
const CANCELLED = 'The generation was cancelled before it finished; nothing was recorded and nothing is retried.';
const PROMPT = 'a paper lantern drifting over a slow river at dusk';
const DETERMINISM_NOTE = 'the same seed, prompt, size, frame count and model files ask for the same clip, and the bytes are not promised to be identical: a different driver, backend or binding version can change the pixels.';
const DETERMINISM_LINE = `determinism: seeded — ${DETERMINISM_NOTE}`;

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-generate-')));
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

const textOf = (result) => result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');

// One frame as the binding answers it: raw interleaved RGB, with every pixel a fixed value so the
// bytes are deterministic and nothing here depends on a real model.
function framesFor({ width, height, channel = 3, count = 2 }) {
  // One shared buffer, because a frame is only ever read for its bytes and a hundred copies of the
  // same pixels would cost more memory than the test needs.
  const data = Buffer.alloc(width * height * channel, 7);
  return Array.from({ length: count }, () => ({ width, height, channel, data }));
}

function fakeBinding({ generate: answer }: any = {}) {
  const seen = { created: [], generated: [], aborted: 0, closed: 0 };
  const binding = {
    StableDiffusionContext: {
      create: async (options) => {
        seen.created.push(options);
        return {
          async generateVideo(call) {
            seen.generated.push(call);
            if (typeof answer === 'function') return answer(call);
            return framesFor({ width: call.width, height: call.height, count: call.videoFrames });
          },
          abort() {
            seen.aborted += 1;
          },
          close() {
            seen.closed += 1;
          },
        };
      },
    },
  };
  return { binding, seen };
}

// The ffmpeg/ffprobe seam: every child is recorded, the encode writes the output file it names so
// the digest and the probe have a real file, and the probe answers the clip's own numbers.
function makeTool(overrides: any = {}) {
  const root = overrides.root ?? scratchDir();
  const workspaceRoot = path.join(root, 'video');
  const cacheRoot = path.join(root, 'cache');
  const tempRoot = path.join(root, 'tmp');
  fs.mkdirSync(tempRoot, { recursive: true });
  const cache = createCache({ root: cacheRoot });
  const calls = [];
  const seen = { probes: 0, loads: 0, writes: [] };
  const runnerAnswer = overrides.runnerAnswer ?? ((bin, argv) => {
    if (bin === 'ffmpeg') {
      fs.writeFileSync(argv[argv.length - 1], 'synthetic mp4 bytes');
      return { status: 0, stdout: '', stderr: '', error: null };
    }
    return {
      status: 0,
      stdout: JSON.stringify({
        streams: [{ codec_type: 'video', width: 1280, height: 704 }],
        format: { duration: '0.208333' },
      }),
      stderr: '',
      error: null,
    };
  });
  const run = async (bin, argv, options) => {
    calls.push({ bin, argv, options });
    return runnerAnswer(bin, argv, options);
  };
  const bindingState = overrides.bindingState ?? fakeBinding();
  const binding = bindingState.binding;
  const probes = overrides.probes ?? {};
  const deps: any = {
    env: {},
    roots: { workspaceRoot, cacheRoot, installRoot: path.join(root, 'models') },
    tempRoot,
    cache,
    settings: overrides.settings ?? { video: ENTRY },
    readiness: {
      probe: async (optionId) => {
        seen.probes += 1;
        return typeof probes[optionId] === 'string' ? probes[optionId] : 'ready';
      },
    },
    getKey: async () => 'synthetic-key-not-a-real-credential',
    fetch: async () => null,
    run,
    probe: async () => 1.5,
    writeDefault: async (entry) => {
      seen.writes.push(entry);
    },
    detectGpu: overrides.detectGpu ?? (() => ({
      vendor: 'amd',
      name: 'Radeon RX',
      vramBytes: 16 * 1024 ** 3,
      backend: 'vulkan',
      vulkan: { loader: true, driver: true },
    })),
    detectBinding: overrides.detectBinding ?? (() => ({ present: true, version: '0.15.0', prefix: '/agent/npm' })),
    loadBinding: overrides.loadBinding ?? (() => {
      seen.loads += 1;
      return binding;
    }),
  };
  if (overrides.detectVulkan !== undefined) deps.detectVulkan = overrides.detectVulkan;
  const tool = TOOL.createVideoAssetsTool(deps);
  return { tool, calls, seen, root, workspaceRoot, tempRoot, binding, bindingSeen: bindingState.seen };
}

const ctx = { cwd: process.cwd() };
const call = (tool, params, signal?) => tool.execute('call-1', params, signal, undefined, ctx);

const REQUEST = Object.freeze({ operation: 'video_generate', slug: 'demo', prompt: PROMPT, confirm: true });

const manifestOf = (workspaceRoot, slug = 'demo') => JSON.parse(
  fs.readFileSync(path.join(workspaceRoot, slug, 'assets.json'), 'utf8'),
);

// A still already recorded in the production, the way `file_import` would have recorded one: the
// manifest names its id, its kind and its file, and the id is what `from_asset` takes.
function recordStill(workspaceRoot, { id = 'image-01', file = '/tmp/still.png', kind = 'image' } = {}) {
  const dir = path.join(workspaceRoot, 'demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets.json'), JSON.stringify({
    assets: [{ id, kind, file, digest: 'a'.repeat(64), source: 'supplied' }],
  }));
  return file;
}

describe('the video_generate surface', () => {
  test('is the twelfth of thirteen operations and declares its own parameters and nothing that chooses a model', () => {
    const tool = TOOL.createVideoAssetsTool({});
    const schema = tool.parameters;
    assert.equal(schema.properties.operation.enum.length, 13);
    assert.equal(schema.properties.operation.enum[11], 'video_generate');
    assert.equal(schema.properties.prompt.type, 'string');
    assert.equal(schema.properties.seed.type, 'integer');
    assert.equal(schema.properties.seconds.type, 'number');
    assert.equal(schema.properties.size.type, 'string');
    assert.equal(schema.properties.from_asset.type, 'string');
    assert.equal(schema.properties.confirm.type, 'boolean');
    for (const forbidden of ['model', 'provider', 'engine', 'option']) {
      assert.equal(forbidden in schema.properties, false, `the schema declares no ${forbidden}`);
    }
  });

  test('a model, provider, engine or option parameter is refused instead of ignored', async () => {
    for (const forbidden of ['model', 'provider', 'engine', 'option']) {
      const { tool, calls } = makeTool();
      const result = await call(tool, { ...REQUEST, [forbidden]: ENTRY });
      assert.equal(result.isError, true, forbidden);
      assert.equal(
        textOf(result),
        "video_assets takes only its declared parameters: there is no provider, engine or option parameter, because each section's option is set with /video-generation.",
        forbidden,
      );
      assert.equal(calls.length, 0, forbidden);
    }
  });
});

describe('the pure frame and size rules', () => {
  test('converts seconds to a 4k+1 frame count at the entry rate', () => {
    assert.equal(generate.framesFor(5, 24), 121);
    assert.equal(generate.framesFor(5, 16), 81);
    assert.equal(generate.framesFor(1, 24), 25);
    assert.equal(generate.framesFor(2, 16), 33);
    assert.equal(generate.framesFor(0.1, 16), 1, 'below the five-frame floor, and refused rather than rounded up');
  });

  test('snaps a side to a multiple of 16', () => {
    assert.equal(generate.snappedSide(1279), 1280);
    assert.equal(generate.snappedSide(1273), 1280);
    assert.equal(generate.snappedSide(1281), 1280);
    assert.equal(generate.snappedSide(704), 704);
  });

  test('maps the binding channel count to the rawvideo pixel format', () => {
    assert.equal(generate.pixelFormatOf(3), 'rgb24');
    assert.equal(generate.pixelFormatOf(4), 'rgba');
    assert.equal(generate.pixelFormatOf(1), 'gray');
  });

  test('scales the encode timeout with the frame count', () => {
    assert.equal(generate.encodeTimeoutMs(121), 60_000 + 121 * 1_000);
    assert.equal(generate.encodeTimeoutMs(1), 61_000);
  });
});

describe('the refusals before any work', () => {
  test('refuses when the video section is stock', async () => {
    const { tool, calls, seen } = makeTool({ settings: { video: 'pexels' }, probes: { pexels: 'ready' } });
    const result = await call(tool, REQUEST);
    assert.equal(result.isError, true);
    assert.equal(textOf(result), NEEDS_GENERATED);
    assert.equal(seen.loads, 0);
    assert.equal(calls.length, 0);
  });

  test('refuses when the pool entry is not installed, with the section remedy verbatim', async () => {
    const { tool, calls } = makeTool({ probes: { [ENTRY]: 'not installed' } });
    const result = await call(tool, REQUEST);
    assert.equal(result.isError, true);
    assert.equal(textOf(result), `The video section is set to ${ENTRY}, which is not ready; configure it with /video-generation.`);
    assert.equal(calls.length, 0);
  });

  test('refuses when the binding is missing', async () => {
    const { tool, calls, seen } = makeTool({ detectBinding: () => ({ present: false, version: null, prefix: '/agent/npm' }) });
    const result = await call(tool, REQUEST);
    assert.equal(result.isError, true);
    assert.equal(textOf(result), BINDING_UNAVAILABLE);
    assert.equal(seen.loads, 0);
    assert.equal(calls.length, 0);
  });

  test('refuses when the binding is at another version', async () => {
    const { tool, calls } = makeTool({ detectBinding: () => ({ present: false, version: '0.14.0', prefix: '/agent/npm', found: '0.14.0' }) });
    const result = await call(tool, REQUEST);
    assert.equal(result.isError, true);
    assert.equal(textOf(result), BINDING_UNAVAILABLE);
    assert.equal(calls.length, 0);
  });

  test('refuses with the engine\'s own sentence when the backend is not ready', async () => {
    const sentence = 'Vulkan is not ready on this AMD GPU: the Vulkan driver is missing; install the Vulkan loader and the driver for this GPU from your distribution, then try again.';
    const { tool, calls, seen } = makeTool({
      detectVulkan: () => ({ ready: false, sentence }),
      detectGpu: () => ({ vendor: 'amd', backend: 'cpu', vulkan: { loader: true, driver: false } }),
    });
    const result = await call(tool, REQUEST);
    assert.equal(result.isError, true);
    assert.equal(textOf(result), sentence);
    assert.equal(seen.loads, 0);
    assert.equal(calls.length, 0);
  });

  test('refuses a from_asset that names no recorded still', async () => {
    const { tool, calls } = makeTool();
    const result = await call(tool, { ...REQUEST, from_asset: 'image-09' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), ASSET_UNKNOWN);
    assert.equal(calls.length, 0);
  });

  test('refuses a from_asset when the installed entry is the text-only 1.3B model', async () => {
    const { tool, calls, workspaceRoot } = makeTool({
      settings: { video: TEXT_ONLY },
      probes: { [TEXT_ONLY]: 'ready' },
    });
    recordStill(workspaceRoot);
    const result = await call(tool, { ...REQUEST, from_asset: 'image-01' });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), ASSET_NEEDS_IMAGE_MODEL);
    assert.equal(calls.length, 0);
  });

  test('refuses seconds outside the entry\'s documented range, and one that snaps below five frames', async () => {
    const { tool, calls } = makeTool();
    const tooLong = await call(tool, { ...REQUEST, seconds: 30 });
    assert.equal(tooLong.isError, true);
    assert.equal(
      textOf(tooLong),
      'The installed Wan model takes `seconds` from 5 frames to 121 frames at 24 fps; that value is outside its range, so nothing was generated.',
    );
    const tooShort = await call(tool, { ...REQUEST, seconds: 0.1 });
    assert.equal(tooShort.isError, true);
    assert.equal(
      textOf(tooShort),
      'The installed Wan model takes `seconds` from 5 frames to 121 frames at 24 fps; that value is outside its range, so nothing was generated.',
    );
    assert.equal(calls.length, 0);
  });

  test('refuses a size that is not one of the entry\'s presets', async () => {
    const { tool, calls } = makeTool();
    const result = await call(tool, { ...REQUEST, size: '1024x1024' });
    assert.equal(result.isError, true);
    assert.equal(
      textOf(result),
      'The installed Wan model takes `size` as one of 1280x704, 704x1280; that size is not one of them, so nothing was generated.',
    );
    assert.equal(calls.length, 0);
  });

  test('refuses a blank prompt and a seed outside the 32-bit range', async () => {
    const { tool, calls } = makeTool();
    const noPrompt = await call(tool, { operation: 'video_generate', slug: 'demo', prompt: '   ' });
    assert.equal(noPrompt.isError, true);
    assert.equal(textOf(noPrompt), PROMPT_REQUIRED);
    for (const seed of [-1, 1.5, 4294967296]) {
      const result = await call(tool, { ...REQUEST, seed });
      assert.equal(result.isError, true, String(seed));
      assert.equal(textOf(result), SEED_INVALID, String(seed));
    }
    assert.equal(calls.length, 0);
  });
});

describe('the confirmation round trip', () => {
  test('answers confirmation_required first and generates on confirm: true, with no state kept', async () => {
    const { tool, seen, bindingSeen } = makeTool();
    const { confirm, ...withoutConfirm } = REQUEST;
    const first = await call(tool, withoutConfirm);
    assert.equal(first.isError, undefined, 'a confirmation is a report, not a failed call');
    assert.equal(first.details.ok, false);
    assert.equal(first.details.code, 'confirmation_required');
    assert.equal(first.details.model, ENTRY);
    assert.equal(first.details.frames, 121);
    assert.equal(first.details.size, '1280x704');
    assert.match(textOf(first), /121 frames/);
    assert.match(textOf(first), /1280x704/);
    assert.match(textOf(first), /runs locally and is slow/);
    assert.equal(seen.loads, 0, 'no binding is loaded before the approval');
    assert.equal(bindingSeen.created.length, 0);

    const second = await call(tool, REQUEST);
    assert.equal(second.isError, undefined, textOf(second));
    assert.equal(seen.loads, 1);
    assert.equal(bindingSeen.created.length, 1);
    // Nothing is remembered between the two calls: the confirmation is the caller's own flag.
    const third = await call(tool, withoutConfirm);
    assert.equal(third.details.code, 'confirmation_required');
  });
});

describe('the determinism line (S11)', () => {
  test('declares seeded in the answer, in details and on the recorded asset, with one fixed sentence', async () => {
    const { tool, workspaceRoot } = makeTool();
    const result = await call(tool, { ...REQUEST, seed: 424242, seconds: 0.2 });
    assert.equal(result.isError, undefined, textOf(result));
    const text = textOf(result);
    assert.equal(result.details.determinism, 'seeded');
    assert.ok(text.includes(DETERMINISM_LINE), text);
    assert.equal(text.split(DETERMINISM_NOTE).length - 1, 1, 'the note appears once in the answer');
    assert.equal(text.includes('deterministic'), false, 'the line says seeded, never deterministic');
    const [asset] = manifestOf(workspaceRoot).assets;
    assert.equal(asset.determinism, 'seeded');
    assert.equal(asset.seed, 424242, 'the seed a rerun asks for again is recorded beside the determinism');
  });

  test('states the same sentence once in the confirmation, before anything runs', async () => {
    const { tool, seen } = makeTool();
    const { confirm, ...withoutConfirm } = REQUEST;
    const first = await call(tool, withoutConfirm);
    assert.equal(first.details.code, 'confirmation_required');
    assert.equal(first.details.determinism, 'seeded');
    const text = textOf(first);
    assert.ok(text.includes(DETERMINISM_LINE), text);
    assert.equal(text.split(DETERMINISM_NOTE).length - 1, 1, 'the note appears once in the confirmation');
    assert.equal(seen.loads, 0, 'the sentence is read before the approval, not after it');
  });

  test('adds that one line and nothing else to the two answers', async () => {
    const { tool, workspaceRoot } = makeTool();
    const { confirm, ...withoutConfirm } = REQUEST;
    const first = await call(tool, withoutConfirm);
    assert.equal(
      textOf(first),
      [
        `video_generate will generate 121 frames at 1280x704 with ${ENTRY}: this Wan model runs locally and is slow, so approve it and call the operation again with \`confirm: true\`.`,
        DETERMINISM_LINE,
      ].join('\n'),
    );

    const second = await call(tool, { ...REQUEST, seed: 424242, seconds: 0.2 });
    assert.equal(second.isError, undefined, textOf(second));
    const [asset] = manifestOf(workspaceRoot).assets;
    assert.deepEqual(Object.keys(second.details).sort(), ['assets', 'determinism', 'option', 'provenance', 'section']);
    assert.equal(
      textOf(second),
      [
        `video_assets · video_generate · video: ${ENTRY}`,
        `- ${asset.id} · video · 0.208333 s · 1280x704`,
        `  file: ${asset.file}`,
        `  digest: ${asset.digest}`,
        `  model: ${ENTRY} · binding 0.15.0 · vulkan · seed 424242 · 5 frames · 24 fps`,
        `  prompt: ${JSON.stringify(PROMPT)}`,
        DETERMINISM_LINE,
        'The clip is generated locally: report the seed, the model and the frame count beside it, and claim no licence it does not have.',
      ].join('\n'),
    );
  });
});

describe('the generation call and its record', () => {
  test('creates the context from the entry components and no high-noise model, and generates', async () => {
    const { tool, bindingSeen } = makeTool();
    const result = await call(tool, { ...REQUEST, seed: 424242, size: '704x1280', seconds: 0.2 });
    assert.equal(result.isError, undefined, textOf(result));
    const context = bindingSeen.created[0];
    assert.deepEqual(Object.keys(context).sort(), ['diffusionModelPath', 't5xxlPath', 'vaePath'].sort());
    assert.ok(context.diffusionModelPath.endsWith('Wan2.2-TI2V-5B-Q4_K_M.gguf'));
    assert.ok(context.t5xxlPath.endsWith('umt5-xxl-encoder-Q4_K_M.gguf'));
    assert.ok(context.vaePath.endsWith('wan2.2_vae.safetensors'));
    assert.equal('highNoiseDiffusionModelPath' in context, false);
    const generation = bindingSeen.generated[0];
    assert.equal(generation.prompt, PROMPT);
    assert.equal(generation.seed, 424242);
    assert.equal(generation.videoFrames, 5);
    assert.equal(generation.width, 704);
    assert.equal(generation.height, 1280);
  });

  test('encodes the raw frames with a fixed argv through the runner seam', async () => {
    const { tool, calls, bindingSeen } = makeTool();
    const result = await call(tool, { ...REQUEST, size: '704x1280', seconds: 0.2 });
    assert.equal(result.isError, undefined, textOf(result));
    const encode = calls.find((entry) => entry.bin === 'ffmpeg');
    assert.ok(encode, 'the encode is one ffmpeg child');
    // Fixed argv: no element is a shell string, the input is rawvideo at the reported format and
    // size, and the rate is the entry's own frame rate.
    assert.equal(encode.argv.indexOf('-f') >= 0, true);
    assert.equal(encode.argv[encode.argv.indexOf('-f') + 1], 'rawvideo');
    assert.equal(encode.argv[encode.argv.indexOf('-pix_fmt') + 1], 'rgb24');
    assert.equal(encode.argv[encode.argv.indexOf('-s') + 1], '704x1280');
    assert.equal(encode.argv[encode.argv.indexOf('-r') + 1], '24');
    assert.equal(encode.argv.indexOf('-i') > 0, true);
    assert.ok(encode.argv[encode.argv.length - 1].endsWith('.mp4'), 'the last argument is the output file');
    assert.equal(encode.options.timeoutMs, generate.encodeTimeoutMs(5));
    assert.equal(bindingSeen.closed, 1, 'the context is closed after the frames came back');

    const probe = calls.find((entry) => entry.bin === 'ffprobe');
    assert.ok(probe, 'the encoded clip is measured');
    assert.notEqual(probe.argv[probe.argv.length - 1], result.details.assets[0].file, 'the probe reads the encoded temporary clip');
    assert.ok(probe.argv[probe.argv.length - 1].endsWith('.mp4'));
  });

  test('answers rgba for four channels', async () => {
    const bindingState = fakeBinding({ generate: (call) => framesFor({ width: call.width, height: call.height, channel: 4, count: call.videoFrames }) });
    const { tool, calls } = makeTool({ bindingState });
    const result = await call(tool, { ...REQUEST, size: '704x1280', seconds: 0.2 });
    assert.equal(result.isError, undefined, textOf(result));
    const encode = calls.find((entry) => entry.bin === 'ffmpeg');
    assert.equal(encode.argv[encode.argv.indexOf('-pix_fmt') + 1], 'rgba');
  });

  test('records the clip with generated provenance and no licence, author or provider', async () => {
    const { tool, workspaceRoot, tempRoot } = makeTool();
    const result = await call(tool, { ...REQUEST, seed: 424242, seconds: 0.2 });
    assert.equal(result.isError, undefined, textOf(result));
    const manifest = manifestOf(workspaceRoot);
    assert.equal(manifest.assets.length, 1);
    const asset = manifest.assets[0];
    assert.equal(asset.id, 'video-01');
    assert.equal(asset.kind, 'video');
    assert.equal(asset.file, path.join(workspaceRoot, 'demo', 'assets', 'video-01.mp4'));
    assert.ok(fs.existsSync(asset.file), 'the clip is materialized into the production');
    assert.equal(asset.source, 'generated');
    assert.equal(asset.model, ENTRY);
    assert.equal(asset.bindingVersion, '0.15.0');
    assert.equal(asset.backend, 'vulkan');
    assert.equal(asset.seed, 424242);
    assert.equal(asset.prompt, PROMPT);
    assert.equal(asset.frames, 5);
    assert.equal(asset.size, '1280x704');
    assert.equal(asset.fps, 24);
    assert.equal(asset.duration, 0.208333);
    assert.equal(asset.width, 1280);
    assert.equal(asset.height, 704);
    assert.match(asset.digest, /^[0-9a-f]{64}$/);
    for (const forbidden of ['licence', 'author', 'provider']) {
      assert.equal(asset[forbidden], undefined, `no ${forbidden} is recorded`);
    }
    assert.equal(asset.path, undefined, 'the temporary path is never recorded');
    assert.equal(JSON.stringify(result).includes(tempRoot), false, 'no temporary path in the answer');
    assert.equal(fs.readdirSync(tempRoot).length, 0, 'the temporary frames are removed');
  });

  test('answers the asset id and the provenance, and draws a seed when none was given', async () => {
    const { tool, workspaceRoot } = makeTool();
    const result = await call(tool, { ...REQUEST, seconds: 0.2 });
    assert.equal(result.isError, undefined, textOf(result));
    const [asset] = manifestOf(workspaceRoot).assets;
    assert.ok(Number.isInteger(asset.seed) && asset.seed >= 0 && asset.seed <= 4294967295);
    assert.equal(result.details.provenance.seed, asset.seed);
    assert.equal(result.details.provenance.model, ENTRY);
    assert.equal(result.details.provenance.bindingVersion, '0.15.0');
    assert.equal(result.details.provenance.backend, 'vulkan');
    assert.equal(result.details.provenance.prompt, PROMPT);
    assert.equal(result.details.provenance.frames, 5);
    assert.equal(result.details.provenance.size, '1280x704');
    assert.equal(result.details.provenance.fps, 24);
    assert.equal(result.details.provenance.width, 1280);
    assert.equal(result.details.provenance.height, 704);
    assert.equal(result.details.assets[0].id, 'video-01');
    assert.ok(textOf(result).includes('video-01'));
    assert.ok(textOf(result).includes(`seed ${asset.seed}`));
  });

  test('records the metal backend on a Mac and keeps a second generation as its own entry', async () => {
    const { tool, workspaceRoot } = makeTool({
      detectGpu: () => ({ vendor: 'apple', name: 'Apple M2', vramBytes: null, backend: 'metal', vulkan: { loader: false, driver: false } }),
    });
    const first = await call(tool, { ...REQUEST, seconds: 0.2 });
    assert.equal(first.isError, undefined, textOf(first));
    const second = await call(tool, { ...REQUEST, seconds: 0.2 });
    assert.equal(second.isError, undefined, textOf(second));
    const manifest = manifestOf(workspaceRoot);
    assert.deepEqual(manifest.assets.map((asset) => asset.id), ['video-01', 'video-02']);
    assert.deepEqual(manifest.assets.map((asset) => asset.backend), ['metal', 'metal']);
    assert.ok(fs.existsSync(manifest.assets[0].file));
    assert.ok(fs.existsSync(manifest.assets[1].file));
  });

  test('passes the recorded still of a from_asset to the generation call', async () => {
    const { tool, workspaceRoot, bindingSeen } = makeTool();
    const still = recordStill(workspaceRoot);
    const result = await call(tool, { ...REQUEST, from_asset: 'image-01', seconds: 0.2 });
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(bindingSeen.generated[0].initImagePath, still);
    const manifest = manifestOf(workspaceRoot);
    assert.deepEqual(manifest.assets.map((asset) => asset.id), ['image-01', 'video-02'], 'the still the production already had is kept');
    assert.equal(manifest.assets[0].file, still);
  });
});

describe('a failed or cancelled generation', () => {
  test('names ffmpeg and records nothing when the encode fails', async () => {
    const { tool, workspaceRoot, tempRoot, bindingSeen, calls } = makeTool({
      runnerAnswer: (bin) => (bin === 'ffmpeg'
        ? { status: 1, stdout: '', stderr: 'boom', error: null }
        : { status: 0, stdout: '{}', stderr: '', error: null }),
    });
    const result = await call(tool, { ...REQUEST, seconds: 0.2 });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), ENCODE_FAILED);
    assert.equal(bindingSeen.closed, 1, 'the context is closed even when the encode fails');
    assert.equal(calls.some((entry) => entry.bin === 'ffprobe'), false, 'nothing is probed');
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'demo', 'assets.json')), false);
    assert.equal(fs.readdirSync(tempRoot).length, 0, 'the frames and the failed clip are discarded');
  });

  test('names the model when it answers no usable frames', async () => {
    const bindingState = fakeBinding({ generate: () => [] });
    const { tool, workspaceRoot, bindingSeen } = makeTool({ bindingState });
    const result = await call(tool, { ...REQUEST, seconds: 0.2 });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), 'The Wan model did not return usable frames; nothing was recorded and nothing is retried.');
    assert.equal(bindingSeen.closed, 1);
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'demo', 'assets.json')), false);
  });

  test('hands the abort signal to the encode so the child is killed', async () => {
    const controller = new AbortController();
    const { tool, calls, workspaceRoot } = makeTool({
      runnerAnswer: (bin) => {
        if (bin === 'ffmpeg') {
          controller.abort();
          return { status: null, stdout: '', stderr: '', error: new Error('aborted') };
        }
        return { status: 0, stdout: '{}', stderr: '', error: null };
      },
    });
    const result = await call(tool, { ...REQUEST, seconds: 0.2 }, controller.signal);
    assert.equal(result.isError, true);
    assert.equal(textOf(result), CANCELLED);
    const encode = calls.find((entry) => entry.bin === 'ffmpeg');
    assert.equal(encode.options.signal, controller.signal, 'the runner gets the caller signal and kills its child');
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'demo', 'assets.json')), false);
  });

  test('aborts the context, kills the child and leaves no asset when the signal aborts', async () => {
    const controller = new AbortController();
    const { binding, seen: bindingSeen } = fakeBinding({
      generate: () => {
        controller.abort();
        return new Promise(() => {});
      },
    });
    const { tool, calls, workspaceRoot, tempRoot } = makeTool({ bindingState: { binding } });
    const result = await call(tool, REQUEST, controller.signal);
    assert.equal(result.isError, true);
    assert.equal(textOf(result), CANCELLED);
    assert.equal(bindingSeen.aborted, 1, 'the context\'s own abort stops the run');
    assert.equal(bindingSeen.closed, 1);
    assert.equal(calls.some((entry) => entry.bin === 'ffmpeg'), false, 'no child is started after the abort');
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'demo', 'assets.json')), false);
    assert.equal(fs.readdirSync(tempRoot).length, 0, 'the temporary frames are removed');
  });

  test('starts nothing when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { tool, calls, seen, bindingSeen } = makeTool();
    const result = await call(tool, REQUEST, controller.signal);
    assert.equal(result.isError, true);
    assert.equal(textOf(result), CANCELLED);
    assert.equal(seen.loads, 0, 'the binding is not even loaded');
    assert.equal(bindingSeen.created.length, 0);
    assert.equal(calls.length, 0);
  });
});

describe('the section rule both ways (S12)', () => {
  test('the stock operations refuse under a local Wan model', async () => {
    const { tool, calls } = makeTool({ settings: { video: ENTRY }, probes: { [ENTRY]: 'ready' } });
    const search = await call(tool, { operation: 'stock_search', slug: 'demo', kind: 'video', query: 'a river at dusk' });
    assert.equal(search.isError, true);
    assert.equal(textOf(search), NEEDS_STOCK);
    const fetch = await call(tool, {
      operation: 'stock_fetch',
      slug: 'demo',
      candidate: { provider: 'pexels', kind: 'video', downloadUrl: 'https://videos.pexels.com/video-files/1/a.mp4' },
    });
    assert.equal(fetch.isError, true);
    assert.equal(textOf(fetch), NEEDS_STOCK);
    assert.equal(calls.length, 0);
  });

  test('the artwork and import operations are unaffected by the direction', async () => {
    const { tool, workspaceRoot } = makeTool({ settings: { video: ENTRY }, probes: { [ENTRY]: 'ready' } });
    const written = await call(tool, {
      operation: 'artifact_write',
      slug: 'demo',
      name: 'plan',
      content: { title: 'T', platform: 'youtube', target_duration: 10 },
    });
    assert.equal(written.isError, undefined, textOf(written));
    assert.ok(fs.existsSync(path.join(workspaceRoot, 'demo', 'plan.json')));
  });
});
