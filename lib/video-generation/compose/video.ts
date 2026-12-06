'use strict';
// T5 (S5, S6 — video-generation): the ffmpeg core — one timeline in, one silent MP4 out.
//
// Two entries, one argv:
//
//   buildArgv(timeline, { assetsDir, output, subtitlesFile })   PURE: reads nothing, writes
//                                                              nothing, answers the exact array
//   renderVideo({ timeline, assetsDir, output, run, probe })    the one child that renders it
//
// The argv is the ARGUMENT array of a binary, never a shell string: the injected `run(bin, argv,
// {timeoutMs})` — the same `execFile`-shaped seam as the rest of this package (invariant 9) — is
// called with `'ffmpeg'` and that array as it is, and no element of it is ever re-parsed by a
// shell. The child is started exactly once, under a bounded timeout, and never retried.
//
// Determinism is declared, not hoped for (S6). The flags below are mandatory and their reason is
// stated beside each one, no wall clock or host name is written into the file, and one run of a
// timeline is byte-identical to the next: that is the property the integration test measures.
//
// The picture is SILENT (`-an`): narration and music are the audio half's (`compose/audio.ts`),
// which muxes onto this file. What this module owns is the cut, the still motion, the crossfades,
// the platform's own size and the ASS burn-in.
//
// One filter graph does everything, because one child does everything: every input is scaled and
// padded to the target frame, a still image gets its pan or zoom through `zoompan`, each junction
// is an `xfade` (crossfade) or a `concat` (cut), and the subtitles are burned in with the `ass`
// filter before the frame is handed to the encoder.
//
// `probe(file)` is the compose bundle's duration reader — a number of seconds or `{ duration }`,
// exactly as `compose/audio.ts` reads one. It is what proves that a video segment's in-point and
// its own length still fit inside the file it names; whether ffmpeg is INSTALLED is a doctor
// concern and is not asked here.

const fs = require('node:fs');
const path = require('node:path');

const { MESSAGES, WorkspaceError } = require('../errors.ts');
const {
  DEFAULT_MOTION_STRENGTH,
  segmentLayout,
  timelineCaptions,
  timelineDuration,
  validateTimeline,
} = require('./timeline.ts');
const { profileForSize } = require('./profiles.ts');
const { DEFAULT_STYLE, toAss } = require('./subtitles.ts');

const FFMPEG = 'ffmpeg';

// One render of a 1080p cut is minutes; the bound is what a hung child is killed by.
const RENDER_TIMEOUT_MS = 30 * 60 * 1000;

// A picture and a probed source may differ by this much before an in-point is refused: the epsilon
// absorbs floating-point subtraction, so a segment stated to end exactly at the end of its file is
// not refused by 1e-12.
const DURATION_EPSILON = 1e-6;

// The flags every render carries, each with the reason it is here:
//   -threads 1            one encoder thread, so the output does not depend on the host's core count
//   -fflags +bitexact     the demuxers read no wall clock and write no host-specific data
//   -flags:v +bitexact    the codec writes no host-specific data into the stream
//   -map_metadata -1      no input metadata (author, date, device) is copied into the output
//   -x264-params …        one fixed encoder configuration: a closed GOP of two seconds, no scene
//                         cut, no B-frames and one thread, all of which x264 would otherwise pick
//                         from the input and the host
const x264Params = (fps) => `keyint=${fps * 2}:min-keyint=${fps * 2}:scenecut=0:bframes=0:threads=1`;

// ONE fixed sentence per refusal, in the style of the workspace's own sentences, and with codes
// that do not collide with the audio half's: no path, no command output and no raw value is ever
// formatted in.
const VIDEO_MESSAGES = Object.freeze({
  render_runner_invalid: 'A render needs an injected runner to call ffmpeg.',
  render_probe_invalid: 'A video segment needs a probe that reads the duration of its file.',
  media_probe_failed: 'A video segment duration could not be read.',
  segment_past_duration: 'A video segment starts past the end of its file.',
  render_run_failed: 'The render did not finish; ffmpeg reported a failure.',
  assets_invalid: 'The assets directory must be a path to an existing directory.',
  render_output_invalid: 'The output must be a file path.',
  subtitles_invalid: 'The subtitle file must be a file path.',
  // ffmpeg's filter parser cannot carry a quote or a comma inside an option value on this build: a
  // quote opens a quoted region, a comma ends the filter, and neither can be escaped back. A colon
  // and a backslash CAN be, which is what `escapeFilterValue` does.
  subtitles_path_invalid: 'The subtitle file path must not contain a quote, a comma or a line break.',
  subtitles_write_failed: 'The subtitle file could not be written.',
});

function refuse(code) {
  return new WorkspaceError(code, VIDEO_MESSAGES[code]);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim() !== '' && !value.includes('\u0000');
}

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function num(value) {
  // The graph is text: a value that prints as `0.15000000000000002` would make the same cut print
  // two different arguments. Four decimals is more precision than any of these fields carries.
  return Number(Number(value).toFixed(4));
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

// A filter option value survives FFmpeg's two parsers: the graph parser strips one level of
// escaping, the option parser strips the next. A literal backslash therefore needs four, and a
// colon — the option separator — two.
function escapeFilterValue(value) {
  return String(value)
    .replace(/\\/g, () => '\\'.repeat(4))
    .replace(/:/g, () => `${'\\'.repeat(2)}:`);
}

// --- the filter graph --------------------------------------------------------------------

// The still motion, as one `zoompan` filter. The expressions are absolute — they read the output
// frame counter `on` and the segment's own last frame, never the accumulated zoom — so the frame
// at a given time does not depend on how many frames came before it in another run.
function motionFilter(motion, index, timeline) {
  const { width, height, fps } = timeline;
  const segment = timeline.segments[index];
  const strength = num(motion.strength === undefined ? DEFAULT_MOTION_STRENGTH : motion.strength);
  const delta = num(strength - 1);
  const frames = Math.round(segment.duration * fps);
  const last = frames > 1 ? frames - 1 : 1;
  const size = `s=${width}x${height}:fps=${fps}`;
  const centred = 'x=iw/2-(iw/zoom/2):y=ih/2-(ih/zoom/2)';
  switch (motion.type) {
    case 'zoom_in':
      return `zoompan=z=1+${delta}*on/${last}:${centred}:d=1:${size}`;
    case 'zoom_out':
      return `zoompan=z=${strength}-${delta}*on/${last}:${centred}:d=1:${size}`;
    case 'pan_left':
      return `zoompan=z=${strength}:x=(iw-iw/zoom)*(1-on/${last}):y=(ih-ih/zoom)/2:d=1:${size}`;
    case 'pan_right':
      return `zoompan=z=${strength}:x=(iw-iw/zoom)*on/${last}:y=(ih-ih/zoom)/2:d=1:${size}`;
    default:
      return null;
  }
}

// Both resamples of a still — the fit to the frame and the upsampling a motion crops from — carry
// lanczos rather than the kernel ffmpeg picks when no flag is given. MEASURED (T19) on a 1080p
// interface frame against the native render at twice its size: an upsampled still answers 43.02 dB
// PSNR and 0.998797 SSIM with lanczos against 42.53 dB and 0.998769 without, and a still brought
// down to the frame 50.97 dB against 49.50 dB. The sharp kernel keeps the edges of fine detail,
// which is what the text of an interface is, instead of softening them.
const RESAMPLE = 'flags=lanczos';

// One segment's branch: scale and pad to the target frame, the motion if it has one, then exactly
// `duration` seconds at exactly `fps` and the pixel format `xfade` and `concat` both accept.
function segmentChain(timeline, index) {
  const segment = timeline.segments[index];
  const { width, height, fps } = timeline;
  const parts = [
    `[${index}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease:${RESAMPLE}`,
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,
    'setsar=1',
  ];
  const motion = segment.motion && segment.motion.type !== 'none' ? motionFilter(segment.motion, index, timeline) : null;
  if (motion) {
    // A motion crops from a larger frame, so the still is upsampled first and the zoom never
    // magnifies the source's own pixels past the frame it is scaled to.
    parts.push(`scale=${width * 2}:${height * 2}:${RESAMPLE}`, motion);
  } else {
    parts.push(`fps=${fps}`);
  }
  parts.push(`trim=duration=${num(segment.duration)}`, 'setpts=PTS-STARTPTS', 'format=yuv420p', 'settb=AVTB');
  return `${parts.join(',')}[v${index}]`;
}

function inputArgs(timeline, index, dir) {
  const segment = timeline.segments[index];
  const file = path.join(dir, segment.file);
  if (segment.kind === 'video') {
    const args = [];
    if (segment.in_seconds !== undefined) args.push('-ss', String(num(segment.in_seconds)));
    args.push('-t', String(num(segment.duration)), '-i', file);
    return args;
  }
  return ['-loop', '1', '-framerate', String(timeline.fps), '-t', String(num(segment.duration)), '-i', file];
}

// --- the argv ---------------------------------------------------------------------------

/**
 * The exact ffmpeg ARGUMENT array one cut is rendered with — the binary is the runner's own first
 * parameter, as everywhere else in this package. Pure: nothing is read, nothing is written, and the
 * same inputs answer the same array.
 */
type ArgvOptions = { assetsDir?: any; output?: any; subtitlesFile?: any };

function buildArgv(timeline, options: ArgvOptions = {}) {
  validateTimeline(timeline);
  const supplied: ArgvOptions = options !== null && typeof options === 'object' ? options : {};
  if (!isNonblankString(supplied.assetsDir)) throw refuse('assets_invalid');
  if (!isNonblankString(supplied.output)) throw refuse('render_output_invalid');

  const dir = path.resolve(supplied.assetsDir);
  const output = path.resolve(supplied.output);
  const profile = profileForSize(timeline.width, timeline.height);

  let subtitlesFile;
  if (supplied.subtitlesFile !== undefined) {
    if (!isNonblankString(supplied.subtitlesFile)) throw refuse('subtitles_invalid');
    subtitlesFile = path.resolve(supplied.subtitlesFile);
    if (/['",\n\r]/.test(subtitlesFile)) throw refuse('subtitles_path_invalid');
  }

  const inputs = [];
  const chains = [];
  timeline.segments.forEach((segment, index) => {
    inputs.push(...inputArgs(timeline, index, dir));
    chains.push(segmentChain(timeline, index));
  });

  // Each junction joins the stream built so far with the next segment: a crossfade starts where
  // `segmentLayout` says that segment starts, and a cut appends it whole.
  const layout = segmentLayout(timeline);
  let last = 'v0';
  for (let index = 1; index < timeline.segments.length; index += 1) {
    const transition = timeline.segments[index].transition_in;
    const label = `x${index}`;
    if (transition && transition.type === 'crossfade') {
      chains.push(
        `[${last}][v${index}]xfade=transition=fade:duration=${num(transition.duration)}:offset=${num(
          layout[index].start,
        )}[${label}]`,
      );
    } else {
      chains.push(`[${last}][v${index}]concat=n=2:v=1:a=0[${label}]`);
    }
    last = label;
  }

  const burn = subtitlesFile === undefined ? '' : `ass=filename=${escapeFilterValue(subtitlesFile)},`;
  chains.push(`[${last}]${burn}format=yuv420p[vout]`);

  return [
    '-hide_banner',
    '-loglevel',
    'error',
    // A child that never reads the terminal cannot be asked a question, and can never eat the
    // host's input while it waits for one.
    '-nostdin',
    '-y',
    '-threads',
    '1',
    '-fflags',
    '+bitexact',
    ...inputs,
    '-filter_complex',
    chains.join(';'),
    '-map',
    '[vout]',
    // The picture is silent: the audio half owns narration, music and the mux.
    '-an',
    '-c:v',
    profile.codec,
    '-crf',
    String(profile.crf),
    '-pix_fmt',
    profile.pixFmt,
    '-x264-params',
    x264Params(timeline.fps),
    '-flags:v',
    '+bitexact',
    '-map_metadata',
    '-1',
    '-f',
    'mp4',
    output,
  ];
}

// --- the render ---------------------------------------------------------------------------

function assetsDirOf(value) {
  if (!isNonblankString(value)) throw refuse('assets_invalid');
  let real;
  try {
    real = fs.realpathSync(path.resolve(value));
  } catch {
    throw refuse('assets_invalid');
  }
  if (!fs.statSync(real).isDirectory()) throw refuse('assets_invalid');
  return real;
}

// Every asset a segment names, resolved through its REAL path: a file that is not there is refused
// with the workspace's own sentence, and one behind a link that leaves the assets directory is
// refused as outside it. The name is one path segment by validation, so nothing below is reached
// from outside.
function assertAssets(timeline, dir) {
  for (const segment of timeline.segments) {
    const candidate = path.join(dir, segment.file);
    if (!fs.existsSync(candidate)) throw new WorkspaceError('asset_missing', MESSAGES.asset_missing);
    let real;
    try {
      real = fs.realpathSync(candidate);
    } catch {
      throw new WorkspaceError('asset_missing', MESSAGES.asset_missing);
    }
    if (!inside(dir, real)) throw new WorkspaceError('asset_outside', MESSAGES.asset_outside);
    if (!fs.statSync(real).isFile()) throw new WorkspaceError('asset_missing', MESSAGES.asset_missing);
  }
}

// One duration through the injected probe: a number of seconds, or an object carrying one, which
// is the shape `compose/audio.ts` reads its mux durations in.
async function readDuration(probe, file) {
  let answer;
  try {
    answer = await probe(file);
  } catch {
    throw refuse('media_probe_failed');
  }
  const value = answer !== null && typeof answer === 'object' ? answer.duration : answer;
  if (!isNumber(value)) throw refuse('media_probe_failed');
  return value;
}

// A video segment that asks for more frames than its file holds would silently shorten the cut, so
// the in-point and the length are checked against the probed duration before the child exists.
async function checkInPoints(timeline, dir, probe) {
  for (const segment of timeline.segments) {
    if (segment.kind !== 'video') continue;
    const available = await readDuration(probe, path.join(dir, segment.file));
    const start = segment.in_seconds === undefined ? 0 : segment.in_seconds;
    if (start + segment.duration > available + DURATION_EPSILON) throw refuse('segment_past_duration');
  }
}

function subtitlesPathFor(output) {
  return path.join(path.dirname(output), `${path.basename(output, path.extname(output))}.ass`);
}

function writeSubtitles(file, text) {
  if (/['",\n\r]/.test(file)) throw refuse('subtitles_path_invalid');
  try {
    fs.writeFileSync(file, text, { encoding: 'utf8' });
  } catch {
    throw refuse('subtitles_write_failed');
  }
  return file;
}

// The one child call: the fixed argv, the bound, and never a retry. Success is a resolved outcome
// with status 0 and no error, exactly as the audio half reads its own child; anything else — a
// throw, a non-zero status, a runner that answers nothing — is the same one sentence.
async function runOnce(run, argv) {
  let outcome;
  try {
    outcome = await run(FFMPEG, argv, { timeoutMs: RENDER_TIMEOUT_MS });
  } catch {
    throw refuse('render_run_failed');
  }
  const error = outcome && typeof outcome === 'object' ? outcome.error : undefined;
  if (!outcome || typeof outcome !== 'object' || outcome.status !== 0 || (error !== null && error !== undefined)) {
    throw refuse('render_run_failed');
  }
  return outcome;
}

/**
 * Render one timeline. Everything the render reaches is injected: `run(bin, argv, {timeoutMs})`
 * starts the child — exactly once, with the array `buildArgv` answered — and `probe(file)` answers
 * a media duration in seconds. Missing inputs, an escaping asset, a video segment that runs past
 * its file, and a burn-in path ffmpeg cannot carry are all refused before the child is started.
 */
type RenderOptions = { timeline?: any; run?: (...args: any[]) => any; assetsDir?: any; output?: any; subtitlesFile?: any; probe?: (...args: any[]) => any };

async function renderVideo(input: RenderOptions = {}) {
  const options: RenderOptions = input !== null && typeof input === 'object' ? input : {};
  const timeline = options.timeline;
  validateTimeline(timeline);
  if (typeof options.run !== 'function') throw refuse('render_runner_invalid');

  const dir = assetsDirOf(options.assetsDir);
  if (!isNonblankString(options.output)) throw refuse('render_output_invalid');
  const output = path.resolve(options.output);
  assertAssets(timeline, dir);

  const needsProbe = timeline.segments.some((segment) => segment.kind === 'video');
  if (options.probe !== undefined && typeof options.probe !== 'function') throw refuse('render_probe_invalid');
  if (needsProbe) {
    if (typeof options.probe !== 'function') throw refuse('render_probe_invalid');
    await checkInPoints(timeline, dir, options.probe);
  }

  const captions = timelineCaptions(timeline);
  let subtitlesFile;
  if (options.subtitlesFile !== undefined && isNonblankString(options.subtitlesFile)) {
    subtitlesFile = path.resolve(options.subtitlesFile);
  }
  if (captions.length > 0) {
    const target = subtitlesFile === undefined ? subtitlesPathFor(output) : subtitlesFile;
    subtitlesFile = writeSubtitles(
      target,
      toAss(captions, DEFAULT_STYLE, { width: timeline.width, height: timeline.height }),
    );
  } else {
    // Nothing to burn in: a path the caller named would be a file nobody wrote, and libass cannot open it.
    subtitlesFile = undefined;
  }

  const argv = buildArgv(timeline, { assetsDir: dir, output, subtitlesFile });
  await runOnce(options.run, argv);

  return Object.freeze({ output, duration: timelineDuration(timeline), subtitlesFile });
}

module.exports = {
  RENDER_TIMEOUT_MS,
  buildArgv,
  renderVideo,
};
