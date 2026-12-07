'use strict';
// T15 (S13 — video-generation): the ONE model-facing compose tool, `video_compose`.
//
// Contract under test, through the boundary a caller sees — the declared schema, `execute`, the
// result it answers and the files it leaves:
// - the schema declares two operations and NO engine, provider or option parameter, because the
//   engine is the effective option of the `engine` section;
// - `probe` reads one file inside the production's `assets/` or `renders/` through the injected
//   runner, refuses a name carrying a separator and refuses a path that leaves those two
//   directories;
// - `render` runs the `engine` section's preflight FIRST and needs ffmpeg ready in both engines,
//   answering the remedy sentence verbatim and doing nothing else;
// - the ffmpeg path verifies every referenced asset against its recorded digest, renders the cut
//   silently, mixes and muxes in that order, writes `render.json` and removes its own scratch;
// - the HyperFrames path needs `html` (and refuses it for ffmpeg), never falls back to ffmpeg and
//   declares its determinism as not guaranteed;
// - `render` takes the engine's own two options, `quality` (`draft`, `standard` or `high`) and
//   `noContrast` (a boolean), refused outside those sets with one fixed sentence each and handed to
//   the engine only when the caller names them, so the engine's defaults stay what they were;
// - the timeline's `audio` block is validated here, naming the first failing field.
//
// Everything is injected: a fake host, a fake runner and fake compose seams. No test starts
// ffmpeg, ffprobe or npx, and every fixture is a scratch OS temp directory removed below.

const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TOOL = require('../../lib/video-generation/compose-tool.ts');
const { MESSAGES } = require('../../lib/video-generation/errors.ts');
const { openWorkspace } = require('../../lib/video-generation/workspace.ts');
const resolveModule = require('../../lib/video-generation/resolve.ts');
const composeVideo = require('../../lib/video-generation/compose/video.ts');
const composeAudio = require('../../lib/video-generation/compose/audio.ts');

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-tool-')));
  scratch.push(dir);
  return dir;
}

after(() => {
  while (scratch.length > 0) {
    const dir = scratch.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // A directory the OS refuses to remove is the OS's own to clean.
    }
  }
});

// --- the sentences this tool owns ---------------------------------------------------------
// Pinned here verbatim, because a refusal is the whole answer a model gets.

const FILE_INVALID = 'The file to probe must be one file name, with no directory separator and no surrounding whitespace.';
const FILE_MISSING = 'That file is not in the production assets or renders directory.';
const FILE_REQUIRED = 'video_compose `probe` needs `file`: one file name inside the production assets or renders directory.';
const OPERATION_UNKNOWN = 'video_compose takes `operation` as one of its two declarations: `probe` or `render`.';
const PARAMETERS_REFUSED = 'video_compose takes only `operation`, `slug` and, for one operation, `file`, `html`, `quality` or `noContrast`; it has no engine, provider or option parameter, because the engine is the configured option.';
const FFMPEG_REQUIRED = 'ffmpeg is not ready, and both engines encode and mux with it; install ffmpeg and configure it with /video-generation.';
const PROBE_FAILED = 'The duration of that file could not be read with ffprobe.';
const HTML_REQUIRED = 'The hyperframes engine renders a composition, and `html` carries none: pass the composition, or set the engine to ffmpeg with /video-generation.';
const HTML_WITH_FFMPEG = 'The ffmpeg engine composes the timeline and takes no `html`: omit it, or set the engine to hyperframes with /video-generation.';
const ASSET_UNLISTED = 'The timeline references an asset the assets manifest does not list.';
const QUALITY_INVALID = 'video_compose `render` takes `quality` as one of `draft`, `standard` or `high` for the hyperframes engine.';
const NO_CONTRAST_INVALID = 'video_compose `render` takes `noContrast` as a boolean.';
const HYPERFRAMES_SENTENCE = 'HyperFrames refused the composition: lint reported a problem.';
const DETERMINISM_NOT_GUARANTEED = 'not guaranteed';

// --- the fixtures -------------------------------------------------------------------------

const SLUG = 'promo';

// The still is probed as ffprobe really answers one: a picture with no stated duration.
const STILL_STDOUT = 'codec_type=video\nwidth=320\nheight=240\nduration=N/A\n';
const DURATION_STDOUT = 'duration=2.000000\n';

const TIMELINE = Object.freeze({
  segments: Object.freeze([Object.freeze({ id: 'intro', kind: 'image', file: 'intro.png', duration: 2 })]),
  width: 1920,
  height: 1080,
  fps: 30,
});

const TIMELINE_WITH_AUDIO = Object.freeze({
  ...TIMELINE,
  audio: Object.freeze({
    narration: Object.freeze([Object.freeze({ asset: 'voice-1', start: 0.5 })]),
    music: Object.freeze({
      asset: 'music-1',
      volume: -20,
      fade_in: 0.5,
      fade_out: 0.5,
      ducking: Object.freeze({ duck_db: 9, attack_ms: 150, release_ms: 400 }),
    }),
    loudnorm_target: -16,
  }),
});

/**
 * The tool with every seam injected. `state` answers the readiness probe per option id, `stdout`
 * overrides what the runner prints, and `hyperframes` replaces the engine's own answer. The runner
 * answers the two shapes the real seams ask for: the probe's `key=value` lines and the duration
 * seam's single value.
 */
function makeTool(overrides: any = {}) {
  const root = overrides.root ?? scratchDir();
  const workspaceRoot = path.join(root, 'ws');
  const state = overrides.state ?? {};
  const calls = {
    probe: [],
    run: [],
    writeDefault: [],
    renderVideo: [],
    mixAudio: [],
    muxAudio: [],
    renderHyperframes: [],
  };
  const sequence = [];

  const seams = {
    roots: { workspaceRoot, cacheRoot: path.join(root, 'cache'), installRoot: path.join(root, 'models') },
    env: { PI_CODING_AGENT_DIR: path.join(root, 'agent') },
    settings: overrides.settings ?? { engine: 'ffmpeg' },
    probe: async (option) => {
      calls.probe.push(option);
      return state[option] ?? 'ready';
    },
    writeDefault: async (entry) => {
      calls.writeDefault.push(entry);
    },
    run: async (bin, argv, options) => {
      calls.run.push({ bin, argv, options });
      if (typeof overrides.stdout === 'function') return { status: 0, stdout: overrides.stdout(bin, argv), stderr: '', error: null };
      // The duration seam prints the value alone, and the probe operation's asks for the streams.
      const stdout = argv.includes('default=nw=1:nk=1') ? '2.000000\n' : overrides.stdout ?? STILL_STDOUT;
      return { status: 0, stdout, stderr: '', error: null };
    },
    renderVideo: async (options) => {
      sequence.push('renderVideo');
      calls.renderVideo.push(options);
      fs.writeFileSync(options.output, 'silent');
      if (typeof options.subtitlesFile === 'string') fs.writeFileSync(options.subtitlesFile, '[Script Info]\n');
      return { output: options.output, duration: 2 };
    },
    mixAudio: async (options) => {
      sequence.push('mixAudio');
      calls.mixAudio.push(options);
      fs.writeFileSync(options.output, 'track');
      return { output: options.output, duration: 2 };
    },
    muxAudio: async (options) => {
      sequence.push('muxAudio');
      calls.muxAudio.push(options);
      fs.writeFileSync(options.output, 'final');
      return { output: options.output, duration: 2 };
    },
    renderHyperframes: async (options) => {
      sequence.push('renderHyperframes');
      calls.renderHyperframes.push(options);
      const answer = overrides.hyperframes ?? {
        ok: true,
        engine: 'hyperframes',
        determinism: 'not guaranteed',
        output: options.output,
        duration: 2,
      };
      if (answer.ok === true) fs.writeFileSync(options.output, 'hyperframes');
      return answer;
    },
  };

  const tool = TOOL.createVideoComposeTool({ ...seams, ...(overrides.seams ?? {}) });
  return { root, workspaceRoot, tool, calls, sequence, seams };
}

/** A production on disk: three recorded assets with real digests, a manifest and a timeline. */
function production({ root, timeline = TIMELINE }: any) {
  const workspace = openWorkspace({ root: path.join(root, 'ws'), slug: SLUG });
  workspace.ensure();
  const bodies = { 'intro.png': 'png-bytes', 'voice.wav': 'voice-bytes', 'music.mp3': 'music-bytes' };
  const ids = { 'intro.png': 'intro-1', 'voice.wav': 'voice-1', 'music.mp3': 'music-1' };
  const assets = [];
  for (const [name, body] of Object.entries(bodies)) {
    fs.writeFileSync(path.join(workspace.assetsDir, name), body);
    const recorded = workspace.recordAsset({ file: name, source: `https://stock.example/${name}`, licence: 'CC0-1.0' });
    assets.push({ ...recorded, id: ids[name] });
  }
  workspace.write('assets', { assets });
  workspace.write('timeline', timeline);
  return { workspace, assets };
}

/** A timeline and nothing else, so a test proves what is validated before the manifest is read. */
function timelineOnly({ root, timeline }) {
  const workspace = openWorkspace({ root: path.join(root, 'ws'), slug: SLUG });
  workspace.ensure();
  workspace.write('timeline', timeline);
  return workspace;
}

async function call(tool, params) {
  return tool.execute('call-1', params, undefined, undefined, {});
}

/** The one sentence a refusal answers with, asserting it IS a refusal. */
function refusal(result) {
  assert.equal(result.isError, true, 'expected a refusal');
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0].type, 'text');
  return result.content[0].text;
}

const answer = (result) => {
  assert.equal(result.isError, undefined, `unexpected refusal: ${result.content[0].text}`);
  return result.content[0].text;
};

const finalPath = (workspaceRoot) => path.join(workspaceRoot, SLUG, 'renders', 'final.mp4');
const rendersOf = (workspaceRoot) => {
  const dir = path.join(workspaceRoot, SLUG, 'renders');
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};
const renderArtifact = (workspaceRoot) => {
  const file = path.join(workspaceRoot, SLUG, 'render.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
};

// --- the declared surface -----------------------------------------------------------------

describe('the declared surface', () => {
  test('registers one tool on a host that has a tool registry, and answers false without one', () => {
    const registered = [];
    const host = { registerTool: (entry) => registered.push(entry) };
    assert.equal(TOOL.registerVideoComposeTool(host), true);
    assert.equal(registered.length, 1);
    assert.equal(registered[0].name, 'video_compose');
    assert.equal(typeof registered[0].execute, 'function');
    assert.deepEqual(Object.keys(host), ['registerTool'], 'nothing else is asked of the host');
    assert.equal(TOOL.registerVideoComposeTool({}), false);
    assert.equal(TOOL.registerVideoComposeTool(undefined), false);
  });

  test('declares two operations and no engine, provider or option parameter', () => {
    const { tool } = makeTool();
    const schema = tool.parameters;
    assert.deepEqual(Object.keys(schema.properties).sort(), ['file', 'html', 'noContrast', 'operation', 'quality', 'slug']);
    for (const banned of ['engine', 'provider', 'option', 'model', 'resource', 'sections']) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(schema.properties, banned),
        false,
        `the schema takes no \`${banned}\` parameter`,
      );
    }
    assert.deepEqual(schema.properties.operation.enum, ['probe', 'render']);
    assert.deepEqual(schema.properties.quality.enum, ['draft', 'standard', 'high']);
    assert.equal(schema.properties.quality.type, 'string');
    assert.equal(schema.properties.quality.optional, true);
    assert.equal(schema.properties.noContrast.type, 'boolean');
    assert.equal(schema.properties.noContrast.optional, true);
    assert.equal(schema.properties.file.optional, true);
    assert.equal(schema.properties.html.optional, true);
    assert.deepEqual(schema.required, ['operation', 'slug']);
    assert.equal(schema.additionalProperties, false);
    assert.match(tool.description, /probe/);
    assert.match(tool.description, /render/);
  });

  test('refuses a request the schema cannot carry, naming what it takes', async () => {
    const { tool, calls } = makeTool();
    assert.equal(refusal(await call(tool, { slug: SLUG })), 'video_compose needs `operation`: `probe` reads the duration of one file and `render` composes the production.');
    assert.equal(refusal(await call(tool, { operation: 'encode', slug: SLUG })), OPERATION_UNKNOWN);
    assert.equal(refusal(await call(tool, { operation: 'probe' })), 'video_compose needs `slug`: the one-segment name of the production it works in.');
    assert.equal(refusal(await call(tool, { operation: 'probe', slug: SLUG })), FILE_REQUIRED);
    assert.equal(refusal(await call(tool, { operation: 'probe', slug: SLUG, file: 'a.png', engine: 'ffmpeg' })), PARAMETERS_REFUSED);
    assert.equal(calls.run.length, 0, 'a refused request starts nothing');
  });

  test('refuses a slug that is not one path segment before it opens the workspace', async () => {
    const { tool, calls } = makeTool();
    for (const slug of ['../escape', 'UPPER', 'with space', '.']) {
      const result = await call(tool, { operation: 'probe', slug, file: 'intro.png' });
      assert.equal(refusal(result), MESSAGES.slug_invalid);
    }
    assert.equal(calls.run.length, 0);
  });
});

// --- probe --------------------------------------------------------------------------------

describe('probe', () => {
  test('reads a duration and a size through ffprobe from the production assets directory', async () => {
    const { root, workspaceRoot, tool, calls } = makeTool({ stdout: STILL_STDOUT });
    production({ root });
    const result = await call(tool, { operation: 'probe', slug: SLUG, file: 'intro.png' });
    const text = answer(result);
    assert.deepEqual(result.details, { operation: 'probe', file: 'assets/intro.png', duration: null, width: 320, height: 240 });
    assert.equal(calls.run.length, 1);
    const [child] = calls.run;
    assert.equal(child.bin, 'ffprobe');
    assert.deepEqual(child.argv, [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,width,height:format=duration',
      '-of',
      'default=nw=1',
      path.join(workspaceRoot, SLUG, 'assets', 'intro.png'),
    ]);
    assert.deepEqual(child.options, { timeoutMs: 30000 });
    assert.match(text, /probe · assets\/intro\.png/);
    assert.match(text, /size: 320x240/);
    assert.match(text, /duration: not stated by ffprobe/);
  });

  test('reads a stated duration, and a file that lives in the production renders directory', async () => {
    const { root, workspaceRoot, tool, calls } = makeTool({ stdout: DURATION_STDOUT });
    production({ root });
    const rendersDir = path.join(workspaceRoot, SLUG, 'renders');
    fs.writeFileSync(path.join(rendersDir, 'final.mp4'), 'final');
    const result = await call(tool, { operation: 'probe', slug: SLUG, file: 'final.mp4' });
    assert.match(answer(result), /duration: 2 s/);
    assert.deepEqual(result.details, { operation: 'probe', file: 'renders/final.mp4', duration: 2 });
    assert.equal(calls.run[0].argv.at(-1), path.join(rendersDir, 'final.mp4'));
  });

  test('refuses a name with a separator before the runner is asked', async () => {
    const { root, tool, calls } = makeTool();
    production({ root });
    for (const file of ['../plan.json', 'assets/intro.png', 'sub/intro.png', '..', '.', ' intro.png', 'intro.png\n']) {
      assert.equal(refusal(await call(tool, { operation: 'probe', slug: SLUG, file })), FILE_INVALID, `refuses ${JSON.stringify(file)}`);
    }
    assert.equal(calls.run.length, 0);
  });

  test('refuses a file that is in neither directory', async () => {
    const { root, tool, calls } = makeTool();
    production({ root });
    assert.equal(refusal(await call(tool, { operation: 'probe', slug: SLUG, file: 'missing.mp4' })), FILE_MISSING);
    assert.equal(calls.run.length, 0);
  });

  test('refuses a link that leaves the assets directory', async () => {
    const { root, tool, calls } = makeTool();
    const { workspace } = production({ root });
    const outside = path.join(root, 'outside.mp4');
    fs.writeFileSync(outside, 'not this production');
    fs.symlinkSync(outside, path.join(workspace.assetsDir, 'link.mp4'));
    assert.equal(refusal(await call(tool, { operation: 'probe', slug: SLUG, file: 'link.mp4' })), MESSAGES.asset_outside);
    assert.equal(calls.run.length, 0);
  });

  test('needs ffmpeg ready, and starts nothing when it is not', async () => {
    const { root, tool, calls } = makeTool({ state: { ffmpeg: 'not installed' } });
    production({ root });
    assert.equal(refusal(await call(tool, { operation: 'probe', slug: SLUG, file: 'intro.png' })), FFMPEG_REQUIRED);
    assert.deepEqual(calls.probe, ['ffmpeg']);
    assert.equal(calls.run.length, 0);
  });

  test('refuses a file ffprobe could not read', async () => {
    const root = scratchDir();
    const { tool } = makeTool({
      root,
      seams: { run: async () => ({ status: 1, stdout: '', stderr: 'Invalid data found', error: null }) },
    });
    production({ root });
    assert.equal(refusal(await call(tool, { operation: 'probe', slug: SLUG, file: 'intro.png' })), PROBE_FAILED);
  });
});

// --- the early refusal of a render -------------------------------------------------------

describe('render: the early refusal', () => {
  test('answers the preflight remedy verbatim and does nothing else', async () => {
    const { root, workspaceRoot, tool, calls, sequence } = makeTool({
      settings: { engine: 'ffmpeg' },
      state: { ffmpeg: 'not installed' },
    });
    production({ root });
    // The sentence the preflight of the engine section really reports for this state.
    const probe = async (option) => (option === 'ffmpeg' ? 'not installed' : 'ready');
    const report = await resolveModule.preflight({ sections: ['engine'], settings: { engine: 'ffmpeg' }, probe });
    const remedy = report.sections[0].remedy;
    assert.equal(report.ok, false);
    assert.match(remedy, /\/video-generation/);

    const result = await call(tool, { operation: 'render', slug: SLUG });
    assert.equal(refusal(result), remedy, 'the remedy sentence is returned verbatim');
    assert.deepEqual(calls.probe, ['ffmpeg'], 'the readiness of the chosen option is the only probe');
    assert.deepEqual(sequence, []);
    assert.equal(calls.run.length, 0);
    assert.deepEqual(rendersOf(workspaceRoot), []);
    assert.equal(renderArtifact(workspaceRoot), null);
  });

  test('needs ffmpeg ready in both engines, and names the remedy when it is not', async () => {
    const { root, workspaceRoot, tool, calls, sequence } = makeTool({
      settings: { engine: 'hyperframes' },
      state: { hyperframes: 'ready', ffmpeg: 'not installed' },
    });
    production({ root });
    const result = await call(tool, { operation: 'render', slug: SLUG, html: '<html></html>' });
    assert.equal(refusal(result), FFMPEG_REQUIRED);
    assert.deepEqual(sequence, []);
    assert.equal(calls.run.length, 0);
    assert.equal(renderArtifact(workspaceRoot), null);
  });
});

// --- the configured engine ---------------------------------------------------------------

describe('the configured engine', () => {
  test('keeps the ready engine as the global default when no choice is stored, and never asks HyperFrames about it', async () => {
    const { root, workspaceRoot, tool, calls } = makeTool({ settings: {} });
    production({ root });

    answer(await call(tool, { operation: 'render', slug: SLUG }));

    assert.deepEqual(calls.probe, ['ffmpeg', 'ffmpeg'], 'the preflight and the ffmpeg requirement ask the same option');
    assert.equal(calls.probe.includes('hyperframes'), false, 'the walk stops at the first ready option, so npx is never reached');
    assert.deepEqual(calls.writeDefault, [{ document: 'global', key: 'engine', value: 'ffmpeg' }]);
    assert.deepEqual(renderArtifact(workspaceRoot), { engine: 'ffmpeg', output: finalPath(workspaceRoot), duration: 2 });
  });

  test('takes the readiness probe of the sibling video_assets tool when that is what it is given', async () => {
    const { root, workspaceRoot, seams, calls } = makeTool({ settings: { engine: 'ffmpeg' } });
    production({ root });
    const { probe, ...rest } = seams;
    const tool = TOOL.createVideoComposeTool({ ...rest, readiness: { probe } });

    answer(await call(tool, { operation: 'render', slug: SLUG }));

    assert.deepEqual(calls.probe, ['ffmpeg', 'ffmpeg'], 'the readiness probe answered the preflight and the ffmpeg check');
    assert.deepEqual(renderArtifact(workspaceRoot), { engine: 'ffmpeg', output: finalPath(workspaceRoot), duration: 2 });
  });
});

// --- the ffmpeg pipeline -----------------------------------------------------------------

describe('render: the ffmpeg pipeline', () => {
  test('renders silently, mixes and muxes in that order, and writes render.json', async () => {
    const { root, workspaceRoot, tool, calls, sequence } = makeTool();
    const { workspace } = production({ root, timeline: TIMELINE_WITH_AUDIO });

    const text = answer(await call(tool, { operation: 'render', slug: SLUG }));

    assert.deepEqual(sequence, ['renderVideo', 'mixAudio', 'muxAudio'], 'the exact seams, in order');
    const [render] = calls.renderVideo;
    assert.equal(render.output.startsWith(path.join(workspaceRoot, SLUG, 'renders')), true, 'the silent cut lands inside renders/');
    assert.notEqual(render.output, finalPath(workspaceRoot), 'the silent cut is a scratch file, not the final one');
    assert.equal(render.assetsDir, workspace.assetsDir);
    assert.equal(typeof render.probe, 'function', 'the render reads media durations through the compose probe');

    const [mix] = calls.mixAudio;
    assert.equal(mix.output.startsWith(path.join(workspaceRoot, SLUG, 'renders')), true);
    assert.notEqual(mix.output, finalPath(workspaceRoot));
    assert.deepEqual(mix.audioSpec, {
      target_duration: 2,
      narration: [{ file: 'voice.wav', start: 0.5 }],
      music: { file: 'music.mp3', volume: -20, fade_in: 0.5, fade_out: 0.5, ducking: { duck_db: 9, attack_ms: 150, release_ms: 400 } },
      loudnorm_target: -16,
    });

    const [mux] = calls.muxAudio;
    assert.equal(mux.video, render.output, 'the mux puts the track beside the silent cut');
    assert.equal(mux.audio, mix.output);
    assert.equal(mux.output, finalPath(workspaceRoot));

    assert.deepEqual(renderArtifact(workspaceRoot), {
      engine: 'ffmpeg',
      output: finalPath(workspaceRoot),
      duration: 2,
    });
    assert.match(text, /video_compose · ffmpeg · 2 s/);
    assert.match(text, /determinism: guaranteed/);
  });

  test('keeps the silent render as the final file when the timeline declares no audio', async () => {
    const { root, workspaceRoot, tool, calls, sequence } = makeTool();
    production({ root });

    answer(await call(tool, { operation: 'render', slug: SLUG }));

    assert.deepEqual(sequence, ['renderVideo'], 'no mix and no mux without audio');
    assert.deepEqual(calls.mixAudio, []);
    assert.deepEqual(calls.muxAudio, []);
    assert.equal(calls.renderVideo[0].output, finalPath(workspaceRoot));
    assert.deepEqual(renderArtifact(workspaceRoot), { engine: 'ffmpeg', output: finalPath(workspaceRoot), duration: 2 });
    assert.equal(fs.readFileSync(finalPath(workspaceRoot), 'utf8'), 'silent');
  });

  test('removes every scratch file it created and keeps only the final render', async () => {
    const { root, workspaceRoot, tool, calls } = makeTool();
    production({ root, timeline: TIMELINE_WITH_AUDIO });

    answer(await call(tool, { operation: 'render', slug: SLUG }));

    assert.deepEqual(rendersOf(workspaceRoot), ['final.mp4'], 'the scratch cut, its captions and the track are gone');
    for (const scratchName of [calls.renderVideo[0].output, calls.renderVideo[0].subtitlesFile, calls.mixAudio[0].output]) {
      assert.equal(fs.existsSync(scratchName), false, `${scratchName} was removed`);
    }
  });

  test('replaces an existing render.json', async () => {
    const { root, workspaceRoot, tool } = makeTool();
    const { workspace } = production({ root });
    workspace.write('render', { engine: 'hyperframes', output: '/previous/final.mp4', duration: 99 });

    answer(await call(tool, { operation: 'render', slug: SLUG }));

    assert.deepEqual(renderArtifact(workspaceRoot), { engine: 'ffmpeg', output: finalPath(workspaceRoot), duration: 2 });
  });

  test('reads every media duration with ffprobe when the pipeline asks it for one', async () => {
    const { root, workspaceRoot, calls, seams } = makeTool();
    production({ root, timeline: TIMELINE_WITH_AUDIO });
    const probed = [];
    const tool = TOOL.createVideoComposeTool({
      ...seams,
      muxAudio: async (options) => {
        probed.push(await options.probe(options.video), await options.probe(options.audio));
        fs.writeFileSync(options.output, 'final');
        return { output: options.output, duration: 2 };
      },
    });

    answer(await call(tool, { operation: 'render', slug: SLUG }));

    assert.deepEqual(probed, [2, 2]);
    assert.equal(calls.run.length, 2);
    const rendersDir = path.join(workspaceRoot, SLUG, 'renders');
    const files = [];
    for (const child of calls.run) {
      assert.equal(child.bin, 'ffprobe', 'every media duration is read with ffprobe');
      assert.deepEqual(
        child.argv.slice(0, 6),
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1'],
      );
      assert.equal(path.dirname(child.argv[6]), rendersDir, 'the scratch files are read inside renders/');
      files.push(child.argv[6]);
    }
    assert.notDeepEqual(files[0], files[1], 'the picture and the track are two different files');
  });

  test('hands the REAL compose seams an argv they accept and a mix spec they validate', async () => {
    // The only test that keeps the real encoders: the runner is fake, so this proves the wiring —
    // the timeline, the assets directory, the mix spec and the probe the compose bundle is handed.
    const { root, workspaceRoot, tool, calls } = makeTool({
      seams: {
        renderVideo: composeVideo.renderVideo,
        mixAudio: composeAudio.mixAudio,
        muxAudio: composeAudio.muxAudio,
      },
    });
    production({ root, timeline: TIMELINE_WITH_AUDIO });

    answer(await call(tool, { operation: 'render', slug: SLUG }));

    const ffmpeg = calls.run.filter((child) => child.bin === 'ffmpeg').map((child) => child.argv);
    assert.equal(ffmpeg.length, 3, 'one silent cut, one mix and one mux');
    assert.match(ffmpeg[0].at(-1), /\.silent-[0-9a-f]+\.mp4$/, 'the cut is written under a scratch name');
    assert.deepEqual(ffmpeg[0].slice(-3, -1), ['-f', 'mp4'], 'the cut is encoded with the argv of compose/video.ts');
    assert.equal(ffmpeg[0].includes('-an'), true, 'the cut carries no audio');
    assert.match(ffmpeg[1].at(-1), /\.track-[0-9a-f]+\.wav$/, 'the mix is the WAV the mux reads');
    assert.equal(ffmpeg[1].includes('pcm_s24le'), true, 'the argv of compose/audio.ts accepted the mix spec');
    assert.equal(ffmpeg[2].at(-1), finalPath(workspaceRoot), 'the mux writes the final render');
    assert.equal(ffmpeg[2].includes('-c:v'), true, 'the mux copies the picture');
    assert.deepEqual(renderArtifact(workspaceRoot), { engine: 'ffmpeg', output: finalPath(workspaceRoot), duration: 2 });
    assert.deepEqual(rendersOf(workspaceRoot), [], 'the fake runner wrote no file, and the scratch names are gone');
  });

  test('refuses an asset whose recorded digest no longer matches the file', async () => {
    const { root, workspaceRoot, tool, calls, sequence } = makeTool();
    const { workspace } = production({ root });
    fs.writeFileSync(path.join(workspace.assetsDir, 'intro.png'), 'tampered bytes');

    assert.equal(refusal(await call(tool, { operation: 'render', slug: SLUG })), MESSAGES.digest_mismatch);
    assert.deepEqual(sequence, [], 'nothing is rendered for bytes the manifest does not describe');
    assert.equal(calls.run.length, 0);
    assert.equal(renderArtifact(workspaceRoot), null);
  });

  test('refuses an asset the manifest does not list, in the picture and in the audio', async () => {
    const first = makeTool();
    const { workspace, assets } = production({ root: first.root });
    workspace.write('assets', { assets: assets.filter((entry) => entry.file !== 'intro.png') }, { replace: true });
    assert.equal(refusal(await call(first.tool, { operation: 'render', slug: SLUG })), ASSET_UNLISTED);
    assert.deepEqual(first.sequence, []);

    const second = makeTool();
    const withAudio = production({ root: second.root, timeline: TIMELINE_WITH_AUDIO });
    withAudio.workspace.write('assets', { assets: withAudio.assets.filter((entry) => entry.id !== 'voice-1') }, { replace: true });
    assert.equal(refusal(await call(second.tool, { operation: 'render', slug: SLUG })), ASSET_UNLISTED);
    assert.deepEqual(second.sequence, []);
  });

  test('validates the timeline segments before anything is verified or rendered', async () => {
    const { root, tool, calls, sequence } = makeTool();
    const timeline = { ...TIMELINE, segments: [{ id: 'intro', kind: 'image', file: '../escape.png', duration: 2 }] };
    production({ root, timeline });
    assert.equal(
      refusal(await call(tool, { operation: 'render', slug: SLUG })),
      'The timeline artifact is invalid: `segments[0].file` must be one file name inside the assets directory.',
    );
    assert.deepEqual(sequence, []);
    assert.equal(calls.run.length, 0);
  });

  test('refuses a production with no timeline yet', async () => {
    const { root, tool } = makeTool();
    const workspace = openWorkspace({ root: path.join(root, 'ws'), slug: SLUG });
    workspace.ensure();
    workspace.write('assets', { assets: [] });
    assert.equal(refusal(await call(tool, { operation: 'render', slug: SLUG })), 'The timeline artifact has not been written yet.');
  });
});

// --- the HyperFrames engine ---------------------------------------------------------------

describe('render: the HyperFrames engine', () => {
  const hyperframes = (overrides = {}) => makeTool({ settings: { engine: 'hyperframes' }, ...overrides });

  test('needs the composition html', async () => {
    const { root, tool, calls, sequence } = hyperframes();
    production({ root });
    assert.equal(refusal(await call(tool, { operation: 'render', slug: SLUG })), HTML_REQUIRED);
    assert.deepEqual(sequence, []);
    assert.deepEqual(calls.renderHyperframes, []);
  });

  test('refuses html when the engine is ffmpeg', async () => {
    const { root, tool, calls, sequence } = makeTool({ settings: { engine: 'ffmpeg' } });
    production({ root });
    assert.equal(refusal(await call(tool, { operation: 'render', slug: SLUG, html: '<html></html>' })), HTML_WITH_FFMPEG);
    assert.deepEqual(sequence, []);
    assert.deepEqual(calls.renderVideo, []);
  });

  test('renders the composition with every referenced asset at the timeline frame rate', async () => {
    const { root, workspaceRoot, tool, calls } = hyperframes();
    const { workspace } = production({ root, timeline: TIMELINE_WITH_AUDIO });

    const result = await call(tool, { operation: 'render', slug: SLUG, html: '<html>composed</html>' });
    const text = answer(result);

    assert.deepEqual(calls.renderHyperframes.length, 1);
    const [engine] = calls.renderHyperframes;
    assert.equal(engine.html, '<html>composed</html>');
    assert.equal(engine.assetsDir, workspace.assetsDir);
    assert.equal(engine.fps, 30);
    assert.deepEqual(engine.files.map((file) => file.name), ['intro.png', 'voice.wav', 'music.mp3']);
    assert.deepEqual(engine.files.map((file) => file.from), ['intro.png', 'voice.wav', 'music.mp3']);
    assert.equal(engine.output.startsWith(path.join(workspaceRoot, SLUG, 'renders')), true);
    assert.notEqual(engine.output, finalPath(workspaceRoot), 'the engine writes a scratch file when a mix follows');
    assert.deepEqual(calls.mixAudio.length, 1);
    assert.equal(calls.mixAudio[0].audioSpec.target_duration, 2);
    assert.equal(calls.muxAudio[0].output, finalPath(workspaceRoot));
    assert.deepEqual(renderArtifact(workspaceRoot), { engine: 'hyperframes', output: finalPath(workspaceRoot), duration: 2 });
    assert.equal(result.details.determinism, DETERMINISM_NOT_GUARANTEED);
    assert.equal(result.details.engine, 'hyperframes');
    assert.match(text, /determinism: not guaranteed/);
    assert.deepEqual(rendersOf(workspaceRoot), ['final.mp4'], 'the engine workspace and its scratch are gone');
    assert.equal(fs.existsSync(engine.directory), false, 'the engine workspace outside the project is removed');
  });

  test('renders straight to the final file when the timeline declares no audio', async () => {
    const { root, workspaceRoot, tool, calls } = hyperframes();
    production({ root });
    answer(await call(tool, { operation: 'render', slug: SLUG, html: '<html>composed</html>' }));
    assert.equal(calls.renderHyperframes[0].output, finalPath(workspaceRoot));
    assert.deepEqual(calls.mixAudio, []);
    assert.deepEqual(calls.muxAudio, []);
  });

  test('passes the render quality and the contrast flag only when the caller asks', async () => {
    const plain = hyperframes();
    production({ root: plain.root });
    answer(await call(plain.tool, { operation: 'render', slug: SLUG, html: '<html>composed</html>' }));
    const [defaulted] = plain.calls.renderHyperframes;
    assert.equal(Object.prototype.hasOwnProperty.call(defaulted, 'quality'), false, 'the engine keeps its own quality');
    assert.equal(Object.prototype.hasOwnProperty.call(defaulted, 'noContrast'), false, 'and its own contrast check');

    const asked = hyperframes();
    production({ root: asked.root });
    answer(await call(asked.tool, {
      operation: 'render',
      slug: SLUG,
      html: '<html>composed</html>',
      quality: 'high',
      noContrast: true,
    }));
    const [chosen] = asked.calls.renderHyperframes;
    assert.equal(chosen.quality, 'high');
    assert.equal(chosen.noContrast, true);

    // A caller who names neither keeps the settings the engine had before these two existed.
    const both = hyperframes();
    production({ root: both.root });
    answer(await call(both.tool, { operation: 'render', slug: SLUG, html: '<html>composed</html>', quality: 'draft' }));
    assert.equal(both.calls.renderHyperframes[0].quality, 'draft');
    assert.equal(Object.prototype.hasOwnProperty.call(both.calls.renderHyperframes[0], 'noContrast'), false);
  });

  test('refuses a quality outside the engine closed set and a contrast flag that is not a boolean', async () => {
    const { root, tool, calls, sequence } = hyperframes();
    production({ root });
    for (const quality of ['ultra', 'STANDARD', 'best', 2, null, true]) {
      assert.equal(
        refusal(await call(tool, { operation: 'render', slug: SLUG, html: '<html></html>', quality })),
        QUALITY_INVALID,
        `refuses quality ${JSON.stringify(quality)}`,
      );
    }
    for (const noContrast of ['true', 1, 0, null, {}]) {
      assert.equal(
        refusal(await call(tool, { operation: 'render', slug: SLUG, html: '<html></html>', noContrast })),
        NO_CONTRAST_INVALID,
        `refuses noContrast ${JSON.stringify(noContrast)}`,
      );
    }
    assert.deepEqual(sequence, [], 'a refused option starts nothing');
    assert.deepEqual(calls.renderHyperframes, []);
    assert.equal(calls.run.length, 0);

    // Every quality the engine declares is taken, and each one reaches the engine unchanged.
    for (const quality of ['draft', 'standard', 'high']) {
      const one = hyperframes();
      production({ root: one.root });
      answer(await call(one.tool, { operation: 'render', slug: SLUG, html: '<html></html>', quality }));
      assert.equal(one.calls.renderHyperframes[0].quality, quality);
    }
  });

  test('returns the engine failure as its structured refusal and never falls back to ffmpeg', async () => {
    const { root, workspaceRoot, tool, calls } = hyperframes({
      hyperframes: { ok: false, step: 'lint', sentence: HYPERFRAMES_SENTENCE, determinism: 'not guaranteed' },
    });
    production({ root, timeline: TIMELINE_WITH_AUDIO });

    const result = await call(tool, { operation: 'render', slug: SLUG, html: '<html>composed</html>' });

    assert.equal(refusal(result), HYPERFRAMES_SENTENCE);
    assert.equal(result.details.step, 'lint');
    assert.equal(result.details.sentence, HYPERFRAMES_SENTENCE);
    assert.equal(result.details.engine, 'hyperframes');
    assert.deepEqual(calls.renderVideo, [], 'no render engine is substituted');
    assert.deepEqual(calls.mixAudio, []);
    assert.deepEqual(calls.muxAudio, []);
    assert.equal(renderArtifact(workspaceRoot), null);
    assert.deepEqual(rendersOf(workspaceRoot), [], 'the scratch names it took are released');
    assert.equal(fs.existsSync(calls.renderHyperframes[0].directory), false);
  });
});

// --- the timeline audio contract ----------------------------------------------------------

describe('the timeline audio contract', () => {
  const cases = [
    {
      name: 'audio is not an object',
      audio: 'narration',
      sentence: 'The timeline audio is invalid: `audio` must be an object.',
    },
    {
      name: 'narration is not an array',
      audio: { narration: 'voice-1' },
      sentence: 'The timeline audio is invalid: `audio.narration` must be an array of narration clips.',
    },
    {
      name: 'a narration clip names no asset',
      audio: { narration: [{ start: 0 }] },
      sentence: 'The timeline audio is invalid: `audio.narration[0].asset` must be a non-empty asset id.',
    },
    {
      name: 'a narration start is negative',
      audio: { narration: [{ asset: 'voice-1', start: -1 }] },
      sentence: 'The timeline audio is invalid: `audio.narration[0].start` must be a number of seconds greater than or equal to zero.',
    },
    {
      name: 'the music names no asset',
      audio: { music: { volume: -18 } },
      sentence: 'The timeline audio is invalid: `audio.music.asset` must be a non-empty asset id.',
    },
    {
      name: 'a ducking field is not a number',
      audio: { music: { asset: 'music-1', ducking: { duck_db: '9' } } },
      sentence: 'The timeline audio is invalid: `audio.music.ducking.duck_db` must be a number.',
    },
    {
      name: 'a fade is negative',
      audio: { music: { asset: 'music-1', fade_out: -0.5 } },
      sentence: 'The timeline audio is invalid: `audio.music.fade_out` must be a non-negative number of seconds.',
    },
    {
      name: 'the loudness target is not a number',
      audio: { narration: [{ asset: 'voice-1', start: 0 }], loudnorm_target: 'loud' },
      sentence: 'The timeline audio is invalid: `audio.loudnorm_target` must be a number.',
    },
  ];

  for (const entry of cases) {
    test(`names the first failing field: ${entry.name}`, async () => {
      const { root, tool, calls, sequence } = makeTool();
      timelineOnly({ root, timeline: { ...TIMELINE, audio: entry.audio } });
      assert.equal(refusal(await call(tool, { operation: 'render', slug: SLUG })), entry.sentence);
      assert.deepEqual(sequence, [], 'no engine is reached for a timeline it cannot read');
      assert.equal(calls.run.length, 0);
    });
  }

  test('accepts a timeline with no audio block at all', async () => {
    const { root, workspaceRoot, tool } = makeTool();
    production({ root });
    answer(await call(tool, { operation: 'render', slug: SLUG }));
    assert.deepEqual(renderArtifact(workspaceRoot), { engine: 'ffmpeg', output: finalPath(workspaceRoot), duration: 2 });
  });
});
