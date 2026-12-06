'use strict';
// T6 (S1, S6 — video-generation): the audio half of `video_compose`.
//
// What this module owns: the ffmpeg argv that turns a set of narration clips and one music bed
// into the single track a render is muxed with, and the mux that puts that track beside the
// picture. It composes no timeline and decides no storage location: the compose phase hands it the
// assets directory its retrieval filled and the output path it chose.
//
// `buildMixArgv(audioSpec, { assetsDir, output })` is PURE — it reads no file, starts no child and
// answers the same array for the same input — so the whole sound design below is testable as one
// fixed argv. The graph it compiles, in order:
//
//   1. Every narration clip is brought to the mix's own rate and layout (48 kHz, stereo, fltp) and
//      placed on the timeline with `adelay=<start ms>:all=1`, then the clips are summed on ONE bus
//      with `amix=normalize=0` — a sum, not an average, so a quiet clip is not made quieter by the
//      number of clips. The bus is padded and trimmed to exactly `target_duration`, because it is
//      both a mix input and the ducking key.
//   2. The music is looped to cover the whole timeline (`-stream_loop -1` on its input) and trimmed
//      to the same sample count, with its own volume and its fades. A fade-out START is
//      `target_duration - fade_out`, so it cannot run past the end. The volume is in dB and defaults
//      to -18 dB: the sound-design figure of music 18-20 dB under the dialogue.
//   3. When there is dialogue, the music is ducked by `sidechaincompress` KEYED BY THE NARRATION BUS
//      (`[music][narration]sidechaincompress=…`), 12 dB over a 200 ms attack and a 500 ms release by
//      default. The compressor's steady-state reduction is `(1 - 1/ratio) * (sidechain - threshold)`,
//      so the threshold is derived from the requested reduction for a dialogue bus at -20 dBFS: with
//      the fixed ratio of 8, `threshold = 10^((-20 - duck_db / 0.875) / 20)`. One mapping, stated
//      here and pinned by the suite, rather than a compressor setting whose duck drifts with level.
//   4. The sum of the ducked music and the dialogue goes through `loudnorm` to `loudnorm_target`
//      with a true-peak limit of -1.5 dBTP, then back to 48 kHz in the graph (`loudnorm` works at
//      192 kHz internally), and `apad`/`atrim=end_sample` make the stream EXACTLY `target_duration`
//      to the sample: the pad goes a hair past the target so rounding can never leave the mix short,
//      and the trim decides the final count. The track is written as 24-bit PCM WAV, whose header
//      carries no timestamp, so two runs over the same bytes answer the same SHA-256 (S6).
//
// `mixAudio` validates BEFORE anything runs — a missing file, a path that resolves out of the
// assets directory, a value outside its range — each with ONE fixed sentence per code, and then
// calls the INJECTED runner exactly once. The runner sits behind the same `execFile`-shaped seam as
// the rest of this package (`run(bin, argv, { timeoutMs })` resolving `{ status, stdout, stderr,
// error }`), so no suite spawns ffmpeg, and the bound below is the only timeout a child gets.
//
// `muxAudio` copies the video stream (`-c:v copy`) and encodes the audio as AAC with the same
// determinism flags the rest of the compose phase uses, and it refuses a picture and a track whose
// durations differ by more than a tenth of a second — read through the INJECTED probe, so the
// comparison is testable without ffprobe. Without that check a render would silently carry a track
// that ends early or runs past the picture.
//
// Asset paths are resolved against the injected `assetsDir` and re-checked through their REAL path,
// with the workspace's own `asset_missing`/`asset_outside` sentences: `digest.ts` owns that rule but
// does not export it, so it is restated here and not widened — the two agree on the refusal.

const fs = require('node:fs');
const path = require('node:path');

const { MESSAGES, WorkspaceError } = require('../errors.ts');

// The mix's own rate and layout: one target for every input, and the layout an AAC stream wants.
const SAMPLE_RATE = 48000;
const CHANNELS = 2;
const SAMPLE_FORMAT = 'fltp';
const CHANNEL_LAYOUT = 'stereo';
// The true-peak limit every mix is written with, in dBTP. Fixed by the sound design, not a knob:
// only the integrated loudness target is the caller's.
const TRUE_PEAK_DBTP = '-1.5';
const DEFAULT_LOUDNORM_TARGET = -14;
const LOUDNORM_MIN = -24;
const LOUDNORM_MAX = -9;
// Music 18 dB under the dialogue is the sound-design figure.
const DEFAULT_MUSIC_VOLUME_DB = -18;
const MUSIC_VOLUME_MIN = -60;
const MUSIC_VOLUME_MAX = 0;
// Ducking: 12 dB over a 200 ms attack and a 500 ms release.
const DEFAULT_DUCK_DB = 12;
const DUCK_DB_MIN = 0;
const DUCK_DB_MAX = 40;
const DEFAULT_ATTACK_MS = 200;
const ATTACK_MS_MIN = 1;
const ATTACK_MS_MAX = 2000;
const DEFAULT_RELEASE_MS = 500;
const RELEASE_MS_MIN = 1;
const RELEASE_MS_MAX = 8000;
// The sidechain ratio the duck is derived at, and the dialogue level that reduction is stated
// against: `threshold = 10^((NOMINAL_DIALOGUE_DB - duck_db / (1 - 1/RATIO)) / 20)`.
const SIDECHAIN_RATIO = 8;
const NOMINAL_DIALOGUE_DB = -20;
// The pad goes past the target by this much and the trim decides the final sample count, so no
// rounding in `apad` can leave the mix a sample short.
const PAD_MARGIN_SECONDS = 0.05;
// A picture and a track may differ by this much before the mux refuses; the epsilon absorbs
// floating-point subtraction so a difference stated as a tenth is not refused by 1e-15.
const MAX_DURATION_DELTA = 0.1;
const DURATION_EPSILON = 1e-9;
// The one bound a child gets: ten minutes covers a feature-length mix and still ends.
const RUN_TIMEOUT_MS = 600000;
const FFMPEG = 'ffmpeg';

// ONE fixed sentence per refusal, in the style of the workspace's own sentences: no path, no
// command output and no raw value is ever formatted in.
const AUDIO_MESSAGES = Object.freeze({
  spec_invalid: 'An audio mix needs a target duration in seconds.',
  spec_empty: 'An audio mix needs narration or music to mix.',
  narration_invalid: 'A narration clip needs a file and a start in seconds.',
  narration_start_outside: 'A narration start must fall inside the target duration.',
  music_invalid: 'The music needs a file to mix.',
  music_volume_invalid: 'The music volume must be between -60 and 0 dB.',
  music_fade_invalid: 'The music fades must stay inside the target duration.',
  ducking_invalid:
    'Ducking needs a reduction of 0 to 40 dB, an attack of 1 to 2000 ms and a release of 1 to 8000 ms.',
  loudnorm_invalid: 'The loudness target must be between -24 and -9 LUFS.',
  output_invalid: 'The audio output must be a file path.',
  runner_invalid: 'The audio mix needs a runner to call ffmpeg.',
  probe_invalid: 'The mux needs a probe that reads a duration.',
  run_failed: 'The audio mix could not be written; ffmpeg reported a failure.',
  mux_input_invalid: 'The mux needs a video, an audio and an output file path.',
  probe_failed: 'The audio or the video duration could not be read.',
  mux_duration_mismatch: 'The audio and the video differ in duration by more than a tenth of a second.',
});

function refuse(code) {
  return new WorkspaceError(code, AUDIO_MESSAGES[code]);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bounded(value, min, max) {
  return isNumber(value) && value >= min && value <= max;
}

// How a number is written into the graph: no exponent, no trailing zeros, and precision past a
// millisecond of audio is dropped so the argv is the same string everywhere.
function num(value) {
  return String(Number(value.toFixed(3)));
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

// One file inside the injected assets directory, resolved through its REAL path so a link that
// leaves the directory is refused instead of mixed. The workspace's two sentences are reused.
function assetPath(assetsDir, file) {
  if (!isNonblankString(assetsDir) || !isNonblankString(file)) {
    throw new WorkspaceError('asset_missing', MESSAGES.asset_missing);
  }
  const base = path.resolve(assetsDir);
  const target = path.resolve(base, file);
  if (!inside(base, target) || target === base) {
    throw new WorkspaceError('asset_outside', MESSAGES.asset_outside);
  }
  let baseReal;
  let targetReal;
  try {
    baseReal = fs.realpathSync(base);
    targetReal = fs.realpathSync(target);
  } catch {
    throw new WorkspaceError('asset_missing', MESSAGES.asset_missing);
  }
  if (!inside(baseReal, targetReal) || targetReal === baseReal) {
    throw new WorkspaceError('asset_outside', MESSAGES.asset_outside);
  }
  let stats;
  try {
    stats = fs.statSync(targetReal);
  } catch {
    throw new WorkspaceError('asset_missing', MESSAGES.asset_missing);
  }
  if (!stats.isFile()) throw new WorkspaceError('asset_missing', MESSAGES.asset_missing);
  return targetReal;
}

// The ducking settings of one music bed, defaults included: 12 dB over 200/500 ms.
function readDucking(ducking) {
  if (!isObject(ducking)) throw refuse('ducking_invalid');
  const duckDb = ducking.duck_db === undefined ? DEFAULT_DUCK_DB : ducking.duck_db;
  const attackMs = ducking.attack_ms === undefined ? DEFAULT_ATTACK_MS : ducking.attack_ms;
  const releaseMs = ducking.release_ms === undefined ? DEFAULT_RELEASE_MS : ducking.release_ms;
  if (
    !bounded(duckDb, DUCK_DB_MIN, DUCK_DB_MAX)
    || !bounded(attackMs, ATTACK_MS_MIN, ATTACK_MS_MAX)
    || !bounded(releaseMs, RELEASE_MS_MIN, RELEASE_MS_MAX)
  ) {
    throw refuse('ducking_invalid');
  }
  return { duckDb, attackMs, releaseMs };
}

function readMusic(music, targetDuration) {
  if (!isObject(music) || !isNonblankString(music.file)) throw refuse('music_invalid');
  const volume = music.volume === undefined ? DEFAULT_MUSIC_VOLUME_DB : music.volume;
  if (!bounded(volume, MUSIC_VOLUME_MIN, MUSIC_VOLUME_MAX)) throw refuse('music_volume_invalid');
  const fadeIn = music.fade_in === undefined ? 0 : music.fade_in;
  const fadeOut = music.fade_out === undefined ? 0 : music.fade_out;
  if (!isNumber(fadeIn) || !isNumber(fadeOut) || fadeIn < 0 || fadeOut < 0 || fadeIn + fadeOut > targetDuration) {
    throw refuse('music_fade_invalid');
  }
  return {
    file: music.file,
    volume,
    fadeIn,
    fadeOut,
    ducking: readDucking(music.ducking === undefined ? {} : music.ducking),
  };
}

// One audio spec with every default applied. Pure: it answers what the argv is built from and
// refuses a value outside its range; whether a named file exists is the caller's own check.
function readMix(audioSpec) {
  const spec = isObject(audioSpec) ? audioSpec : {};
  const targetDuration = spec.target_duration;
  if (!isNumber(targetDuration) || targetDuration <= 0) throw refuse('spec_invalid');

  const loudnormTarget = spec.loudnorm_target === undefined ? DEFAULT_LOUDNORM_TARGET : spec.loudnorm_target;
  if (!bounded(loudnormTarget, LOUDNORM_MIN, LOUDNORM_MAX)) throw refuse('loudnorm_invalid');

  const declared = spec.narration === undefined ? [] : spec.narration;
  if (!Array.isArray(declared)) throw refuse('narration_invalid');
  const narration = declared.map((clip) => {
    if (!isObject(clip) || !isNonblankString(clip.file) || !isNumber(clip.start)) {
      throw refuse('narration_invalid');
    }
    if (clip.start < 0 || clip.start >= targetDuration) throw refuse('narration_start_outside');
    return { file: clip.file, start: clip.start };
  });

  const music = spec.music === undefined || spec.music === null ? null : readMusic(spec.music, targetDuration);
  if (narration.length === 0 && music === null) throw refuse('spec_empty');

  return { narration, music, loudnormTarget, targetDuration };
}

// The linear threshold that ducks by exactly `duckDb` for a sidechain at the nominal dialogue
// level, at the one ratio this module compresses with.
function duckThreshold(duckDb) {
  const dB = NOMINAL_DIALOGUE_DB - duckDb / (1 - 1 / SIDECHAIN_RATIO);
  return (10 ** (dB / 20)).toFixed(6);
}

// Every input of the mix is brought to the same rate, format and layout before it is placed: a
// clip at 44.1 kHz mono and one at 48 kHz stereo have to add up, so one chain states both.
const NORMALISE = `aresample=osr=${SAMPLE_RATE},aformat=sample_fmts=${SAMPLE_FORMAT}:channel_layouts=${CHANNEL_LAYOUT}`;

// The whole filter graph of one mix, as one string: the narration bus, the music bed, the duck and
// the loudness stage, in that order.
function mixGraph(mix) {
  const samples = Math.round(mix.targetDuration * SAMPLE_RATE);
  const padTo = num(mix.targetDuration + PAD_MARGIN_SECONDS);
  const chains = [];

  mix.narration.forEach((clip, index) => {
    const label = mix.narration.length === 1 ? 'bus' : `narr${index}`;
    chains.push(`[${index}:a]${NORMALISE},adelay=${Math.round(clip.start * 1000)}:all=1[${label}]`);
  });
  if (mix.narration.length > 1) {
    const inputs = mix.narration.map((clip, index) => `[narr${index}]`).join('');
    chains.push(`${inputs}amix=inputs=${mix.narration.length}:normalize=0:dropout_transition=0[bus]`);
  }
  if (mix.narration.length > 0) {
    chains.push(`[bus]apad=whole_dur=${padTo},atrim=end_sample=${samples},asetpts=N/SR/TB[narration]`);
  }

  if (mix.music) {
    const index = mix.narration.length;
    const fades = [`volume=${num(mix.music.volume)}dB`];
    if (mix.music.fadeIn > 0) fades.push(`afade=t=in:st=0:d=${num(mix.music.fadeIn)}`);
    if (mix.music.fadeOut > 0) {
      const start = Math.max(0, mix.targetDuration - mix.music.fadeOut);
      fades.push(`afade=t=out:st=${num(start)}:d=${num(mix.music.fadeOut)}`);
    }
    chains.push(
      `[${index}:a]${NORMALISE},atrim=end_sample=${samples},asetpts=N/SR/TB,${fades.join(',')}[music]`,
    );
  }

  if (mix.music && mix.narration.length > 0) {
    const { duckDb, attackMs, releaseMs } = mix.music.ducking;
    chains.push(
      `[music][narration]sidechaincompress=threshold=${duckThreshold(duckDb)}:ratio=${SIDECHAIN_RATIO}`
        + `:attack=${num(attackMs)}:release=${num(releaseMs)}:makeup=1[ducked]`,
    );
    chains.push('[ducked][narration]amix=inputs=2:normalize=0:dropout_transition=0[mixed]');
  } else if (mix.music) {
    chains.push('[music]anull[mixed]');
  } else {
    chains.push('[narration]anull[mixed]');
  }

  chains.push(
    `[mixed]loudnorm=I=${num(mix.loudnormTarget)}:TP=${TRUE_PEAK_DBTP},aresample=osr=${SAMPLE_RATE}`
      + `,apad=whole_dur=${padTo},atrim=end_sample=${samples},asetpts=N/SR/TB[aout]`,
  );
  return chains.join(';');
}

// The fixed argv of one mix: the caller's narration and music in, one WAV out. Pure — the paths are
// resolved lexically against `assetsDir` and nothing is opened.
type MixArgvOptions = { assetsDir?: any; output?: any };

function buildMixArgv(audioSpec, { assetsDir, output }: MixArgvOptions = {}) {
  const mix = readMix(audioSpec);
  if (!isNonblankString(output)) throw refuse('output_invalid');
  const base = isNonblankString(assetsDir) ? assetsDir : '';

  const argv = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error'];
  for (const clip of mix.narration) argv.push('-i', path.resolve(base, clip.file));
  // A music bed shorter than the timeline is looped, never stretched: `-stream_loop -1` repeats the
  // file and the graph trims the result to the target duration.
  if (mix.music) argv.push('-stream_loop', '-1', '-i', path.resolve(base, mix.music.file));
  argv.push(
    '-filter_complex', mixGraph(mix),
    '-map', '[aout]',
    // 24-bit PCM in a WAV: a lossless intermediate the mux encodes once, and a header that carries
    // no timestamp, which is what makes two runs over the same bytes the same file. The rate and the
    // layout are pinned to the graph's own, so the sample count the trim decided reaches the file.
    '-c:a', 'pcm_s24le',
    '-ar', String(SAMPLE_RATE),
    '-ac', String(CHANNELS),
    '-threads', '1',
    '-fflags', '+bitexact',
    '-flags:a', '+bitexact',
    '-map_metadata', '-1',
    output,
  );
  return argv;
}

// The one child call: the fixed argv, the bound, and never a retry. Success is a resolved outcome
// with status 0 and no error; anything else — a throw, a non-zero status, a runner that answers
// nothing — is the same one sentence.
async function runOnce(run, argv) {
  let outcome;
  try {
    outcome = await run(FFMPEG, argv, { timeoutMs: RUN_TIMEOUT_MS });
  } catch {
    throw refuse('run_failed');
  }
  const error = outcome && typeof outcome === 'object' ? outcome.error : undefined;
  if (!outcome || typeof outcome !== 'object' || outcome.status !== 0 || (error !== null && error !== undefined)) {
    throw refuse('run_failed');
  }
  return outcome;
}

// Mix one production's narration and music into the track a render is muxed with. Every asset is
// resolved inside `assetsDir` first, so a missing file or a path that leaves the directory is
// refused before a child runs. `probe` belongs to the same injected bundle the compose tool wires,
// so it is checked here too; the mix's own duration is the filter graph's guarantee and is not
// re-read from the file.
type MixOptions = { audioSpec?: any; assetsDir?: any; output?: any; run?: (...args: any[]) => any; probe?: (...args: any[]) => any };

async function mixAudio({ audioSpec, assetsDir, output, run, probe }: MixOptions = {}) {
  const mix = readMix(audioSpec);
  for (const clip of mix.narration) assetPath(assetsDir, clip.file);
  if (mix.music) assetPath(assetsDir, mix.music.file);
  if (!isNonblankString(output)) throw refuse('output_invalid');
  if (typeof run !== 'function') throw refuse('runner_invalid');
  if (probe !== undefined && typeof probe !== 'function') throw refuse('probe_invalid');

  const argv = buildMixArgv(audioSpec, { assetsDir, output });
  await runOnce(run, argv);
  return { output, duration: mix.targetDuration };
}

// One duration through the injected probe: a number of seconds, or an object carrying one.
async function readDuration(probe, file) {
  let answer;
  try {
    answer = await probe(file);
  } catch {
    throw refuse('probe_failed');
  }
  const value = isObject(answer) ? answer.duration : answer;
  if (!isNumber(value)) throw refuse('probe_failed');
  return value;
}

// Put the mixed track beside the picture: the video stream is copied, never re-encoded, and the
// audio is encoded once as AAC. A pair whose durations differ by more than a tenth of a second is
// refused BEFORE the mux runs, because a render whose track ends early is not a render to hand over.
type MuxOptions = { video?: any; audio?: any; output?: any; run?: (...args: any[]) => any; probe?: (...args: any[]) => any };

async function muxAudio({ video, audio, output, run, probe }: MuxOptions = {}) {
  if (!isNonblankString(video) || !isNonblankString(audio) || !isNonblankString(output)) {
    throw refuse('mux_input_invalid');
  }
  if (typeof run !== 'function') throw refuse('runner_invalid');
  if (typeof probe !== 'function') throw refuse('probe_invalid');

  const videoDuration = await readDuration(probe, video);
  const audioDuration = await readDuration(probe, audio);
  if (Math.abs(videoDuration - audioDuration) > MAX_DURATION_DELTA + DURATION_EPSILON) {
    throw refuse('mux_duration_mismatch');
  }

  await runOnce(run, [
    '-hide_banner', '-nostdin', '-y', '-loglevel', 'error',
    '-i', video,
    '-i', audio,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-c:v', 'copy',
    // The bitrate is pinned: an encoder default would make the output bytes depend on the ffmpeg
    // build, and S6 declares that the same inputs produce the same output.
    '-c:a', 'aac', '-b:a', '192k',
    '-threads', '1',
    '-fflags', '+bitexact',
    '-flags:a', '+bitexact',
    '-map_metadata', '-1',
    output,
  ]);
  return { output, duration: videoDuration };
}

module.exports = {
  buildMixArgv,
  mixAudio,
  muxAudio,
};
