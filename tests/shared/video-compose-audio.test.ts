'use strict';
// T6 (S1 — video-generation): the audio half of `video_compose`.
//
// Contract under test:
// - `buildMixArgv(audioSpec, { assetsDir, output })` is PURE: it reads no file, starts no child
//   and returns ONE fixed ffmpeg argv. The narration clips are placed on the timeline with
//   `adelay` and summed on one bus; the music is looped with `-stream_loop -1` and trimmed to
//   `target_duration`; the music is ducked by `sidechaincompress` KEYED BY THE NARRATION BUS; the
//   result goes through `loudnorm` to `loudnorm_target` with a true-peak limit of -1.5 dBTP; and
//   `apad`/`atrim` make the stream EXACTLY `target_duration`, sample for sample.
// - The defaults are the sound-design numbers: a 12 dB duck, a 200 ms attack, a 500 ms release and
//   music 18 dB under the dialogue. `loudnorm_target` defaults to -14 LUFS and is allowed in
//   -24..-9; every other range is refused with ONE fixed sentence per code.
// - `mixAudio` validates before anything runs — a missing file, a path that resolves out of the
//   assets directory, an out-of-range value — and calls the INJECTED runner exactly once. The
//   runner and the probe are seams: no suite spawns ffmpeg to test the argv or a refusal.
// - `muxAudio` copies the video stream, encodes AAC with the same determinism flags
//   (`-threads 1`, `-fflags +bitexact`, `-flags:a +bitexact`, `-map_metadata -1`) and refuses a
//   pair whose durations differ by more than a tenth of a second, read through the injected probe.
// - ONE integration test runs the real ffmpeg twice over synthetic sines and requires identical
//   SHA-256 bytes, which is the determinism S6 declares.
//
// Every fixture lives in a scratch OS temp directory outside the worktree and is removed here.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const { sha256File } = require('../../lib/video-generation/digest.ts');
const { whichCommand } = require('../../lib/shared/which-command.ts');
const { buildMixArgv, mixAudio, muxAudio } = require('../../lib/video-generation/compose/audio.ts');

// Every scratch directory this suite opens lives outside the worktree and is removed here.
const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-audio-')));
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

/**
 * An assets directory holding the narration and music files the fixtures name, beside the
 * `outside.wav` its parent holds — the file the path-escape cases try to reach.
 */
function assetsFixture() {
  const base = scratchDir();
  const dir = path.join(base, 'assets');
  fs.mkdirSync(path.join(dir, 'voice'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'music'), { recursive: true });
  for (const file of ['voice/scene-1.wav', 'voice/scene-2.wav', 'music/theme.wav']) {
    fs.writeFileSync(path.join(dir, file), '');
  }
  fs.writeFileSync(path.join(base, 'outside.wav'), '');
  return dir;
}

/** The file just outside the assets directory: real, so only the boundary can refuse it. */
function outsideFile(assetsDir) {
  return path.join(path.dirname(assetsDir), 'outside.wav');
}

/** The injected runner: records every call and answers with `outcome`. */
function fakeRun(outcome: any = { status: 0, stdout: '', stderr: '', error: null }) {
  const calls = [];
  const run = async (bin, argv, opts) => {
    calls.push({ bin, argv, opts });
    if (typeof outcome === 'function') return outcome(bin, argv, opts);
    return outcome;
  };
  run.calls = calls;
  return run;
}

/** The injected probe: one duration per path, and the paths it was asked about. */
function fakeProbe(durations) {
  const calls = [];
  const probe = async (file) => {
    calls.push(file);
    const answer = durations[path.basename(file)];
    if (typeof answer === 'function') return answer(file);
    return answer;
  };
  probe.calls = calls;
  return probe;
}

function refusesSync(call, message, code?: any) {
  assert.throws(call, (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.message, message);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

async function refuses(call, message, code) {
  await assert.rejects(call, (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.message, message);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

// The sentences this module refuses by, stated verbatim: one per code.
const SPEC_INVALID = 'An audio mix needs a target duration in seconds.';
const SPEC_EMPTY = 'An audio mix needs narration or music to mix.';
const NARRATION_INVALID = 'A narration clip needs a file and a start in seconds.';
const NARRATION_START_OUTSIDE = 'A narration start must fall inside the target duration.';
const MUSIC_INVALID = 'The music needs a file to mix.';
const MUSIC_VOLUME_INVALID = 'The music volume must be between -60 and 0 dB.';
const MUSIC_FADE_INVALID = 'The music fades must stay inside the target duration.';
const DUCKING_INVALID =
  'Ducking needs a reduction of 0 to 40 dB, an attack of 1 to 2000 ms and a release of 1 to 8000 ms.';
const LOUDNORM_INVALID = 'The loudness target must be between -24 and -9 LUFS.';
const OUTPUT_INVALID = 'The audio output must be a file path.';
const RUNNER_INVALID = 'The audio mix needs a runner to call ffmpeg.';
const PROBE_INVALID = 'The mux needs a probe that reads a duration.';
const RUN_FAILED = 'The audio mix could not be written; ffmpeg reported a failure.';
const MUX_INPUT_INVALID = 'The mux needs a video, an audio and an output file path.';
const PROBE_FAILED = 'The audio or the video duration could not be read.';
const MUX_DURATION_MISMATCH =
  'The audio and the video differ in duration by more than a tenth of a second.';
const ASSET_MISSING = 'That asset file does not exist.';
const ASSET_OUTSIDE = 'The asset path resolves outside the workspace assets directory.';

/** The production every argv case starts from: two narration clips over one music bed. */
function mixSpec(overrides = {}) {
  return {
    narration: [
      { file: 'voice/scene-1.wav', start: 0 },
      { file: 'voice/scene-2.wav', start: 1.5 },
    ],
    music: { file: 'music/theme.wav', volume: -18, fade_in: 1, fade_out: 1 },
    loudnorm_target: -14,
    target_duration: 12.5,
    ...overrides,
  };
}

/** The filter graph the default mix compiles to, stated once so every piece is pinned. */
const DEFAULT_GRAPH = [
  '[0:a]aresample=osr=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=0:all=1[narr0]',
  '[1:a]aresample=osr=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=1500:all=1[narr1]',
  '[narr0][narr1]amix=inputs=2:normalize=0:dropout_transition=0[bus]',
  '[bus]apad=whole_dur=12.55,atrim=end_sample=600000,asetpts=N/SR/TB[narration]',
  '[2:a]aresample=osr=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,'
    + 'atrim=end_sample=600000,asetpts=N/SR/TB,volume=-18dB,'
    + 'afade=t=in:st=0:d=1,afade=t=out:st=11.5:d=1[music]',
  '[music][narration]sidechaincompress=threshold=0.020620:ratio=8:attack=200:release=500:makeup=1[ducked]',
  '[ducked][narration]amix=inputs=2:normalize=0:dropout_transition=0[mixed]',
  '[mixed]loudnorm=I=-14:TP=-1.5,aresample=osr=48000,apad=whole_dur=12.55,'
    + 'atrim=end_sample=600000,asetpts=N/SR/TB[aout]',
].join(';');

describe('the mix argument vector', () => {
  test('the default mix is one fixed ffmpeg argv', () => {
    const assetsDir = assetsFixture();
    const output = path.join(scratch[0], 'mix.wav');
    assert.deepEqual(buildMixArgv(mixSpec(), { assetsDir, output }), [
      '-hide_banner', '-nostdin', '-y', '-loglevel', 'error',
      '-i', path.join(assetsDir, 'voice/scene-1.wav'),
      '-i', path.join(assetsDir, 'voice/scene-2.wav'),
      '-stream_loop', '-1', '-i', path.join(assetsDir, 'music/theme.wav'),
      '-filter_complex', DEFAULT_GRAPH,
      '-map', '[aout]',
      '-c:a', 'pcm_s24le', '-ar', '48000', '-ac', '2',
      '-threads', '1', '-fflags', '+bitexact', '-flags:a', '+bitexact', '-map_metadata', '-1',
      output,
    ]);
  });

  test('the argv is built without touching the file system', () => {
    const assetsDir = path.join(os.tmpdir(), 'odd-video-audio-no-such-assets-dir');
    const output = 'renders/mix.wav';
    // No file exists under `assetsDir`; a pure builder still answers the same argv.
    assert.deepEqual(
      buildMixArgv(mixSpec(), { assetsDir, output }),
      buildMixArgv(mixSpec(), { assetsDir, output }),
    );
    const argv = buildMixArgv(mixSpec(), { assetsDir, output });
    assert.equal(argv[argv.indexOf('-i') + 1], path.join(assetsDir, 'voice/scene-1.wav'));
    assert.equal(argv[argv.length - 1], output);
  });

  test('one narration clip needs no sum, and a mix with no music is not ducked', () => {
    const assetsDir = assetsFixture();
    const argv = buildMixArgv(
      { narration: [{ file: 'voice/scene-1.wav', start: 0.25 }], target_duration: 6 },
      { assetsDir, output: 'mix.wav' },
    );
    const graph = argv[argv.indexOf('-filter_complex') + 1];
    assert.equal(graph.split(';').filter((chain) => chain.includes('amix')).length, 0);
    assert.equal(graph.includes('sidechaincompress'), false);
    assert.equal(graph.includes('[0:a]aresample=osr=48000'), true);
    assert.equal(graph.includes('adelay=250:all=1'), true);
    assert.equal(graph.includes('atrim=end_sample=288000'), true);
    assert.equal(graph.includes('apad=whole_dur=6.05'), true);
    assert.equal(graph.includes('loudnorm=I=-14:TP=-1.5'), true);
    assert.equal(argv.includes('-stream_loop'), false);
    assert.deepEqual(argv.slice(5, 7), ['-i', path.join(assetsDir, 'voice/scene-1.wav')]);
  });

  test('music alone is looped to the target duration and mixed without a duck', () => {
    const assetsDir = assetsFixture();
    const argv = buildMixArgv(
      { music: { file: 'music/theme.wav' }, target_duration: 6 },
      { assetsDir, output: 'mix.wav' },
    );
    const graph = argv[argv.indexOf('-filter_complex') + 1];
    assert.equal(graph.includes('sidechaincompress'), false);
    assert.equal(graph.includes('atrim=end_sample=288000'), true);
    assert.equal(graph.includes('volume=-18dB'), true);
    assert.equal(graph.includes('afade'), false);
    assert.deepEqual(argv.slice(5, 9), ['-stream_loop', '-1', '-i', path.join(assetsDir, 'music/theme.wav')]);
    assert.equal(graph.split(';').length, 3);
  });

  test('the music fades out so it ends with the target duration', () => {
    const assetsDir = assetsFixture();
    const argv = buildMixArgv(
      { music: { file: 'music/theme.wav', fade_in: 0.5, fade_out: 2 }, target_duration: 6 },
      { assetsDir, output: 'mix.wav' },
    );
    const graph = argv[argv.indexOf('-filter_complex') + 1];
    assert.equal(graph.includes('afade=t=in:st=0:d=0.5'), true);
    assert.equal(graph.includes('afade=t=out:st=4:d=2'), true);
  });

  test('the loudness target reaches loudnorm, and the true peak is always -1.5 dBTP', () => {
    const assetsDir = assetsFixture();
    const argv = buildMixArgv(mixSpec({ loudnorm_target: -24 }), { assetsDir, output: 'mix.wav' });
    const graph = argv[argv.indexOf('-filter_complex') + 1];
    assert.equal(graph.includes('loudnorm=I=-24:TP=-1.5'), true);
    const other = buildMixArgv(mixSpec({ loudnorm_target: -9 }), { assetsDir, output: 'mix.wav' });
    assert.equal(other[other.indexOf('-filter_complex') + 1].includes('loudnorm=I=-9:TP=-1.5'), true);
  });

  test('the ducking defaults are 12 dB over a 200 ms attack and a 500 ms release', () => {
    const assetsDir = assetsFixture();
    const argv = buildMixArgv(mixSpec(), { assetsDir, output: 'mix.wav' });
    const graph = argv[argv.indexOf('-filter_complex') + 1];
    assert.equal(
      graph.includes('sidechaincompress=threshold=0.020620:ratio=8:attack=200:release=500:makeup=1'),
      true,
    );
    const ducked = buildMixArgv(
      mixSpec({ music: { file: 'music/theme.wav', ducking: { duck_db: 6, attack_ms: 150, release_ms: 300 } } }),
      { assetsDir, output: 'mix.wav' },
    );
    const graph2 = ducked[ducked.indexOf('-filter_complex') + 1];
    assert.equal(
      graph2.includes('sidechaincompress=threshold=0.045409:ratio=8:attack=150:release=300:makeup=1'),
      true,
    );
    // Ducking is keyed by the narration bus itself, never by a second copy of it.
    assert.equal(graph2.includes('[music][narration]sidechaincompress='), true);
    assert.equal(graph2.includes('sidechaincompress=level_sc='), false);
  });

  test('a mix that mixes no dialogue leaves the track unducked', () => {
    const assetsDir = assetsFixture();
    const argv = buildMixArgv(
      { music: { file: 'music/theme.wav', ducking: { duck_db: 12 } }, narration: [], target_duration: 4 },
      { assetsDir, output: 'mix.wav' },
    );
    assert.equal(argv[argv.indexOf('-filter_complex') + 1].includes('sidechain'), false);
  });
});

describe('the mix validation', () => {
  test('a target duration is required', async () => {
    const assetsDir = assetsFixture();
    const run = fakeRun();
    await refuses(mixAudio({ audioSpec: mixSpec({ target_duration: undefined }), assetsDir, output: 'mix.wav', run }), SPEC_INVALID, 'spec_invalid');
    await refuses(mixAudio({ audioSpec: mixSpec({ target_duration: 0 }), assetsDir, output: 'mix.wav', run }), SPEC_INVALID, 'spec_invalid');
    await refuses(mixAudio({ audioSpec: mixSpec({ target_duration: -2 }), assetsDir, output: 'mix.wav', run }), SPEC_INVALID, 'spec_invalid');
    await refuses(mixAudio({ audioSpec: mixSpec({ target_duration: Number.NaN }), assetsDir, output: 'mix.wav', run }), SPEC_INVALID, 'spec_invalid');
    assert.equal(run.calls.length, 0);
    refusesSync(() => buildMixArgv({ narration: [], target_duration: undefined }, { assetsDir, output: 'mix.wav' }), SPEC_INVALID);
  });

  test('a mix with nothing to mix is refused instead of written silent', async () => {
    const assetsDir = assetsFixture();
    const run = fakeRun();
    await refuses(mixAudio({ audioSpec: { narration: [], target_duration: 4 }, assetsDir, output: 'mix.wav', run }), SPEC_EMPTY, 'spec_empty');
    await refuses(mixAudio({ audioSpec: { target_duration: 4, music: null }, assetsDir, output: 'mix.wav', run }), SPEC_EMPTY, 'spec_empty');
    assert.equal(run.calls.length, 0);
  });

  test('a narration clip needs a file and a start in seconds', async () => {
    const assetsDir = assetsFixture();
    const run = fakeRun();
    for (const narration of [
      [{ file: '', start: 0 }],
      [{ start: 0 }],
      [{ file: 'voice/scene-1.wav' }],
      [{ file: 'voice/scene-1.wav', start: 'soon' }],
      ['voice/scene-1.wav'],
    ]) {
      await refuses(
        mixAudio({ audioSpec: { narration, target_duration: 6 }, assetsDir, output: 'mix.wav', run }),
        NARRATION_INVALID,
        'narration_invalid',
      );
    }
    await refuses(
      mixAudio({ audioSpec: { narration: 'voice/scene-1.wav', target_duration: 6 }, assetsDir, output: 'mix.wav', run }),
      NARRATION_INVALID,
      'narration_invalid',
    );
    assert.equal(run.calls.length, 0);
  });

  test('a narration start must fall inside the target duration', async () => {
    const assetsDir = assetsFixture();
    const run = fakeRun();
    for (const start of [-0.5, 6, 12.5]) {
      await refuses(
        mixAudio({
          audioSpec: { narration: [{ file: 'voice/scene-1.wav', start }], target_duration: 6 },
          assetsDir,
          output: 'mix.wav',
          run,
        }),
        NARRATION_START_OUTSIDE,
        'narration_start_outside',
      );
    }
    assert.equal(run.calls.length, 0);
  });

  test('a narration file that is missing, or that escapes the assets directory, is refused', async () => {
    const assetsDir = assetsFixture();
    const run = fakeRun();
    await refuses(
      mixAudio({
        audioSpec: { narration: [{ file: 'voice/gone.wav', start: 0 }], target_duration: 6 },
        assetsDir,
        output: 'mix.wav',
        run,
      }),
      ASSET_MISSING,
      'asset_missing',
    );
    await refuses(
      mixAudio({
        audioSpec: { narration: [{ file: '../outside.wav', start: 0 }], target_duration: 6 },
        assetsDir,
        output: 'mix.wav',
        run,
      }),
      ASSET_OUTSIDE,
      'asset_outside',
    );
    const absolute = outsideFile(assetsDir);
    await refuses(
      mixAudio({
        audioSpec: { narration: [{ file: absolute, start: 0 }], target_duration: 6 },
        assetsDir,
        output: 'mix.wav',
        run,
      }),
      ASSET_OUTSIDE,
      'asset_outside',
    );
    assert.equal(run.calls.length, 0);
  });

  test('the music needs a file, a volume between -60 and 0 dB and fades inside the duration', async () => {
    const assetsDir = assetsFixture();
    const run = fakeRun();
    const spec = (music) => ({ audioSpec: { music, target_duration: 6 }, assetsDir, output: 'mix.wav', run });
    await refuses(mixAudio(spec({ volume: -18 })), MUSIC_INVALID, 'music_invalid');
    await refuses(mixAudio(spec('music/theme.wav')), MUSIC_INVALID, 'music_invalid');
    await refuses(mixAudio(spec({ file: 'music/gone.wav' })), ASSET_MISSING, 'asset_missing');
    await refuses(mixAudio(spec({ file: '../outside.wav' })), ASSET_OUTSIDE, 'asset_outside');
    for (const volume of [1, -61, Number.NaN, 'loud']) {
      await refuses(mixAudio(spec({ file: 'music/theme.wav', volume })), MUSIC_VOLUME_INVALID, 'music_volume_invalid');
    }
    for (const fades of [{ fade_in: -1 }, { fade_out: -0.5 }, { fade_in: 4, fade_out: 3 }, { fade_in: Number.NaN }]) {
      await refuses(
        mixAudio(spec({ file: 'music/theme.wav', ...fades })),
        MUSIC_FADE_INVALID,
        'music_fade_invalid',
      );
    }
    assert.equal(run.calls.length, 0);
  });

  test('ducking is bounded to a 0..40 dB reduction and 1..2000 / 1..8000 ms', async () => {
    const assetsDir = assetsFixture();
    const run = fakeRun();
    const spec = (ducking) => ({
      audioSpec: { music: { file: 'music/theme.wav', ducking }, target_duration: 6 },
      assetsDir,
      output: 'mix.wav',
      run,
    });
    for (const ducking of [
      { duck_db: 41 },
      { duck_db: -1 },
      { duck_db: 12, attack_ms: 0 },
      { duck_db: 12, attack_ms: 2001 },
      { duck_db: 12, release_ms: 0 },
      { duck_db: 12, release_ms: 8001 },
      'hard',
    ]) {
      await refuses(mixAudio(spec(ducking)), DUCKING_INVALID, 'ducking_invalid');
    }
    assert.equal(run.calls.length, 0);
  });

  test('the loudness target is allowed in -24..-9 LUFS and defaults to -14', async () => {
    const assetsDir = assetsFixture();
    const run = fakeRun();
    for (const loudnorm_target of [-25, -8.9, Number.NaN, 'loud']) {
      await refuses(
        mixAudio({ audioSpec: mixSpec({ loudnorm_target }), assetsDir, output: 'mix.wav', run }),
        LOUDNORM_INVALID,
        'loudnorm_invalid',
      );
    }
    assert.equal(run.calls.length, 0);
    const argv = buildMixArgv(mixSpec({ loudnorm_target: undefined }), { assetsDir, output: 'mix.wav' });
    assert.equal(argv[argv.indexOf('-filter_complex') + 1].includes('loudnorm=I=-14:TP=-1.5'), true);
  });

  test('the seams and the output are validated before anything runs', async () => {
    const assetsDir = assetsFixture();
    const run = fakeRun();
    await refuses(mixAudio({ audioSpec: mixSpec(), assetsDir, output: undefined, run }), OUTPUT_INVALID, 'output_invalid');
    await refuses(mixAudio({ audioSpec: mixSpec(), assetsDir, output: '   ', run }), OUTPUT_INVALID, 'output_invalid');
    await refuses(mixAudio({ audioSpec: mixSpec(), assetsDir, output: 'mix.wav' }), RUNNER_INVALID, 'runner_invalid');
    await refuses(mixAudio({ audioSpec: mixSpec(), assetsDir, output: 'mix.wav', run: 'ffmpeg' }), RUNNER_INVALID, 'runner_invalid');
    await refuses(
      mixAudio({ audioSpec: mixSpec(), assetsDir, output: 'mix.wav', run, probe: 'ffprobe' }),
      PROBE_INVALID,
      'probe_invalid',
    );
    assert.equal(run.calls.length, 0);
  });
});

describe('the mix run', () => {
  test('mixAudio calls the injected runner once with the fixed argv', async () => {
    const assetsDir = assetsFixture();
    const run = fakeRun();
    const output = path.join(scratch[0], 'mix.wav');
    const result = await mixAudio({ audioSpec: mixSpec(), assetsDir, output, run });
    assert.deepEqual(result, { output, duration: 12.5 });
    assert.equal(run.calls.length, 1);
    assert.equal(run.calls[0].bin, 'ffmpeg');
    assert.deepEqual(run.calls[0].argv, buildMixArgv(mixSpec(), { assetsDir, output }));
    assert.deepEqual(run.calls[0].opts, { timeoutMs: 600000 });
  });

  test('a failing ffmpeg is one sentence and is never retried', async () => {
    const assetsDir = assetsFixture();
    const failed = fakeRun({ status: 1, stdout: '', stderr: 'Conversion failed!', error: null });
    await refuses(
      mixAudio({ audioSpec: mixSpec(), assetsDir, output: 'mix.wav', run: failed }),
      RUN_FAILED,
      'run_failed',
    );
    assert.equal(failed.calls.length, 1);
    const thrown = fakeRun(() => {
      throw new Error('spawn ffmpeg ENOENT');
    });
    await refuses(
      mixAudio({ audioSpec: mixSpec(), assetsDir, output: 'mix.wav', run: thrown }),
      RUN_FAILED,
      'run_failed',
    );
    assert.equal(thrown.calls.length, 1);
    const empty = fakeRun();
    await refuses(
      mixAudio({ audioSpec: mixSpec(), assetsDir, output: 'mix.wav', run: async () => undefined }),
      RUN_FAILED,
      'run_failed',
    );
    assert.equal(empty.calls.length, 0);
  });
});

describe('the mux', () => {
  const VIDEO = '/renders/production.mp4';
  const AUDIO = '/renders/mix.wav';
  const OUTPUT = '/renders/final.mp4';

  test('the mux copies the video stream and encodes AAC with the determinism flags', async () => {
    const run = fakeRun();
    const probe = fakeProbe({ 'production.mp4': 12.5, 'mix.wav': 12.5 });
    const result = await muxAudio({ video: VIDEO, audio: AUDIO, output: OUTPUT, run, probe });
    assert.deepEqual(result, { output: OUTPUT, duration: 12.5 });
    assert.equal(run.calls.length, 1);
    assert.equal(run.calls[0].bin, 'ffmpeg');
    assert.deepEqual(run.calls[0].argv, [
      '-hide_banner', '-nostdin', '-y', '-loglevel', 'error',
      '-i', VIDEO,
      '-i', AUDIO,
      '-map', '0:v:0', '-map', '1:a:0',
      '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', '192k',
      '-threads', '1', '-fflags', '+bitexact', '-flags:a', '+bitexact', '-map_metadata', '-1',
      OUTPUT,
    ]);
    assert.deepEqual(run.calls[0].opts, { timeoutMs: 600000 });
    assert.deepEqual(probe.calls, [VIDEO, AUDIO]);
  });

  test('a duration difference over a tenth of a second is refused', async () => {
    const run = fakeRun();
    const probe = fakeProbe({ 'production.mp4': 12.5, 'mix.wav': 12.61 });
    await refuses(muxAudio({ video: VIDEO, audio: AUDIO, output: OUTPUT, run, probe }), MUX_DURATION_MISMATCH, 'mux_duration_mismatch');
    assert.equal(run.calls.length, 0);
  });

  test('a duration difference of exactly a tenth of a second is accepted', async () => {
    const run = fakeRun();
    const probe = fakeProbe({ 'production.mp4': 12.5, 'mix.wav': 12.6 });
    await muxAudio({ video: VIDEO, audio: AUDIO, output: OUTPUT, run, probe });
    assert.equal(run.calls.length, 1);
  });

  test('a probe that throws or answers nothing usable is one sentence', async () => {
    const run = fakeRun();
    for (const durations of [
      { 'production.mp4': () => { throw new Error('ffprobe missing'); }, 'mix.wav': 12.5 },
      { 'production.mp4': 12.5, 'mix.wav': undefined },
      { 'production.mp4': 12.5, 'mix.wav': Number.NaN },
      { 'production.mp4': 12.5, 'mix.wav': 'long' },
    ]) {
      await refuses(
        muxAudio({ video: VIDEO, audio: AUDIO, output: OUTPUT, run, probe: fakeProbe(durations) }),
        PROBE_FAILED,
        'probe_failed',
      );
    }
    assert.equal(run.calls.length, 0);
  });

  test('the mux inputs and its seams are validated before the probe is called', async () => {
    const run = fakeRun();
    const probe = fakeProbe({ 'production.mp4': 12.5, 'mix.wav': 12.5 });
    for (const args of [
      { video: '', audio: AUDIO, output: OUTPUT },
      { video: VIDEO, audio: undefined, output: OUTPUT },
      { video: VIDEO, audio: AUDIO, output: '  ' },
    ]) {
      await refuses(muxAudio({ ...args, run, probe }), MUX_INPUT_INVALID, 'mux_input_invalid');
    }
    await refuses(muxAudio({ video: VIDEO, audio: AUDIO, output: OUTPUT, probe }), RUNNER_INVALID, 'runner_invalid');
    await refuses(muxAudio({ video: VIDEO, audio: AUDIO, output: OUTPUT, run }), PROBE_INVALID, 'probe_invalid');
    assert.equal(probe.calls.length, 0);
    assert.equal(run.calls.length, 0);
  });

  test('a failing mux is one sentence and is never retried', async () => {
    const failed = fakeRun({ status: 1, stdout: '', stderr: 'Invalid data found', error: null });
    await refuses(
      muxAudio({ video: VIDEO, audio: AUDIO, output: OUTPUT, run: failed, probe: fakeProbe({ 'production.mp4': 3, 'mix.wav': 3 }) }),
      RUN_FAILED,
      'run_failed',
    );
    assert.equal(failed.calls.length, 1);
  });
});

// The real thing: two runs of the same mix of the same bytes must land the same SHA-256, which is
// what S6 declares. The inputs are synthesized natively, so the only child is ffmpeg itself.
const FFMPEG = whichCommand('ffmpeg', { env: process.env });
const FFPROBE = whichCommand('ffprobe', { env: process.env });

/** A mono 16-bit PCM sine wave, written natively so the inputs need no ffmpeg. */
function sineWav(file, seconds, hz, amplitude = 0.25) {
  const rate = 44100;
  const samples = Math.round(seconds * rate);
  const data = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    const value = Math.round(amplitude * 32767 * Math.sin((2 * Math.PI * hz * index) / rate));
    data.writeInt16LE(value, index * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

/** The real runner: a bounded `execFile`, never a shell string. */
function realRun() {
  const run = (bin, argv, opts: any = {}) => new Promise((resolve) => {
    execFile(bin, argv, {
      timeout: opts.timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ status: 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: null });
        return;
      }
      resolve({
        status: typeof error.code === 'number' ? error.code : null,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: error.message,
      });
    });
  });
  return run;
}

/** The real probe: ffprobe's own duration for one file, in seconds. */
function realProbe() {
  return (file) => new Promise((resolve, reject) => {
    execFile('ffprobe', [
      '-v', 'error', '-show_entries', 'stream=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file,
    ], { timeout: 120_000, encoding: 'utf8', windowsHide: true }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(Number(String(stdout).trim().split('\n')[0]));
    });
  });
}

describe('the real ffmpeg', () => {
  test('two runs of one mix write identical bytes and exactly the target duration', {
    skip: FFMPEG === null || FFPROBE === null ? 'requires ffmpeg and ffprobe on PATH' : false,
  }, async () => {
    const assetsDir = scratchDir();
    const outputDir = scratchDir();
    sineWav(path.join(assetsDir, 'scene-1.wav'), 2, 220);
    sineWav(path.join(assetsDir, 'scene-2.wav'), 1.5, 330);
    sineWav(path.join(assetsDir, 'theme.wav'), 3, 440, 0.2);

    const audioSpec = {
      narration: [{ file: 'scene-1.wav', start: 0 }, { file: 'scene-2.wav', start: 2.5 }],
      music: { file: 'theme.wav', volume: -18, fade_in: 1, fade_out: 1 },
      target_duration: 6,
    };
    const first = path.join(outputDir, 'mix-1.wav');
    const second = path.join(outputDir, 'mix-2.wav');
    const run = realRun();

    await mixAudio({ audioSpec, assetsDir, output: first, run });
    await mixAudio({ audioSpec, assetsDir, output: second, run, probe: realProbe() });

    assert.equal(fs.existsSync(first), true);
    assert.equal(sha256File(first), sha256File(second));
    assert.equal(await realProbe()(first), 6);
  });
});
