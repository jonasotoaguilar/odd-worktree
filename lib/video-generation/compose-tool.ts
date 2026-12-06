'use strict';
// T15 (S13 — video-generation): the ONE model-facing compose tool, `video_compose`.
//
// What it is: two operations over one production workspace, and no third way to reach them.
//   probe  {slug, file}   the duration and the picture size of ONE file inside the production's
//                        `assets/` or `renders/`, read through ffprobe
//   render {slug, html?, quality?, noContrast?}
//                        the composed timeline, rendered by the engine this project configured
//
// NO operation takes an engine or a provider. The engine is the effective option of the `engine`
// section — the project's stored choice, else the global one, else the first ready option — and
// this module asks `resolve.preflight` for it instead of deciding it. ffmpeg needs no html and is
// deterministic; HyperFrames renders `html` and never guarantees the same bytes twice, which is
// why the result declares its determinism instead of implying one.
//
// The EARLY REFUSAL is the whole reason the order below matters. `render` asks the `engine`
// section's preflight FIRST and then needs ffmpeg ready as well, because ffmpeg is the encoder of
// the picture and the muxer of the sound in both engines. A section that is not ready answers its
// own remedy sentence, verbatim, and nothing else happens: no workspace is opened, no artifact is
// read and no child is started. `probe` needs ffmpeg ready and nothing else, because it reads a
// file and composes nothing.
//
// The RENDER reads the two artifacts the compose phase consumes and checks them in the order that
// leaves the file system untouched: the timeline through `compose/timeline.ts` (segments, size,
// frame rate), the timeline's own `audio` block through the validator below, every referenced
// asset against the manifest and its recorded SHA-256, and only then the engine.
//
//   timeline.json = { segments, width, height, fps, audio? }
//   audio         = { narration: [{ asset, start }], music?: { asset, volume?, fade_in?,
//                     fade_out?, ducking?: { duck_db?, attack_ms?, release_ms? } },
//                     loudnorm_target? }
//
// Every `asset` is the `id` of a manifest entry, and a segment's `file` is a manifest entry's
// `file`: both name ONE file the workspace holds, and neither is ever a path. The engine then runs
// as the compose bundle already implements it:
//
//   ffmpeg       renderVideo (silent, into a scratch name inside renders/) -> mixAudio
//                (target_duration = the timeline's length) -> muxAudio -> renders/final.mp4; with
//                no audio the silent cut IS the final file
//   hyperframes  renderHyperframes (every referenced asset, the timeline's fps, plus the caller's
//                `quality` and `noContrast` when the render names them) into a scratch name when a
//                mix follows, then the same mix and mux. Both options belong to that engine alone:
//                they are handed on only when the caller names them, so a render that asks for
//                neither is handed exactly what it was handed before they existed.
//
// `render.json` is written last, `{engine, output, duration}`, replacing the previous one: it
// describes the file that really landed. Nothing else survives a render — the scratch cut, its
// ASS burn-in, the mixed track and the engine's own workspace are all removed, and only names this
// call generated are ever removed.
//
// A HyperFrames failure is a RESULT, not a throw: the engine answers `{ok: false, step, sentence}`
// and this tool hands that `step` and its fixed `sentence` to the caller with `isError`. There is
// no fallback to ffmpeg anywhere in this module, because S5's whole point is that a missing
// runtime is refused instead of being papered over.
//
// Everything the tool reaches is injected by `createVideoComposeTool(deps)` and defaults to the
// real seam, which is what lets the suite run with no binary at all:
//   roots, run, settings, probe (or the sibling tool's `readiness.probe`), preflight, writeDefault,
//   renderVideo, mixAudio, muxAudio, renderHyperframes
// `probe` answers a section option's readiness and feeds the preflight; a media duration is read
// here from `run` with the fixed ffprobe argv the compose bundle is handed, through the same
// fixed-argv runner as everything else in this package (invariant 9).

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { MESSAGES, WorkspaceError } = require('./errors.ts');
const { openWorkspace, validateSlug } = require('./workspace.ts');
const { isSegmentFile, timelineDuration, validateTimeline } = require('./compose/timeline.ts');
const { createRunner } = require('./runner.ts');
const { videoRoots } = require('./roots.ts');
const { readVideoSettings, writeVideoSetting } = require('./settings.ts');
const { preflight: resolvePreflight } = require('./resolve.ts');
const { createReadiness } = require('./readiness.ts');
const composeVideo = require('./compose/video.ts');
const composeAudio = require('./compose/audio.ts');
const composeHyperframes = require('./compose/hyperframes.ts');

const TOOL_NAME = 'video_compose';
const TOOL_LABEL = 'Video compose';
const OPERATIONS = Object.freeze(['probe', 'render']);
const ACCEPTED_PARAMETERS = Object.freeze(['operation', 'slug', 'file', 'html', 'quality', 'noContrast']);
// The render qualities are the ENGINE's own closed set, read from the engine module rather than
// restated here: a second copy could accept a value the engine refuses, or drop one it takes.
const RENDER_QUALITIES = Object.freeze([...composeHyperframes.QUALITIES]);
const ENGINE_SECTION = 'engine';
const FFMPEG = 'ffmpeg';
const FFPROBE = 'ffprobe';
const FINAL_NAME = 'final.mp4';

// One bound for a metadata read; the encode and the mux carry their own, longer ones.
const PROBE_TIMEOUT_MS = 30_000;

// The exact argv of the two ffprobe reads. The first is the compose bundle's duration reader — the
// one `renderVideo`, `mixAudio`, `muxAudio` and `renderHyperframes` are handed — and prints the
// value alone. The second is the probe operation's, which asks the streams for the picture size
// beside the format's duration, so one child answers both.
const DURATION_ENTRIES = 'format=duration';
const INFO_ENTRIES = 'stream=codec_type,width,height:format=duration';
const durationArgv = (file) => ['-v', 'error', '-show_entries', DURATION_ENTRIES, '-of', 'default=nw=1:nk=1', file];
const infoArgv = (file) => ['-v', 'error', '-show_entries', INFO_ENTRIES, '-of', 'default=nw=1', file];

// Determinism is declared on every render (S6): the same timeline and the same verified bytes
// answer the same file through ffmpeg, and a browser render does not.
const DETERMINISM = Object.freeze({
  ffmpeg: 'guaranteed',
  hyperframes: 'not guaranteed',
});

const DETERMINISM_NOTE = Object.freeze({
  ffmpeg: 'the same timeline and the same verified assets produce the same bytes.',
  hyperframes: 'a browser renders the composition, so two runs are not byte-identical.',
});

// ONE fixed sentence per refusal, in the style of the workspace's own sentences: no path, no
// command output, no key and no raw caller value is ever formatted in, and each says what the
// caller can do about it.
const COMPOSE_MESSAGES = Object.freeze({
  operation_required: `video_compose needs \`operation\`: \`${OPERATIONS[0]}\` reads the duration of one file and \`${OPERATIONS[1]}\` composes the production.`,
  operation_unknown: 'video_compose takes `operation` as one of its two declarations: `probe` or `render`.',
  slug_required: 'video_compose needs `slug`: the one-segment name of the production it works in.',
  parameters_refused:
    'video_compose takes only `operation`, `slug` and, for one operation, `file`, `html`, `quality` or `noContrast`; it has no engine, provider or option parameter, because the engine is the configured option.',
  file_required: 'video_compose `probe` needs `file`: one file name inside the production assets or renders directory.',
  file_invalid: 'The file to probe must be one file name, with no directory separator and no surrounding whitespace.',
  file_missing: 'That file is not in the production assets or renders directory.',
  probe_runner_invalid: 'A duration probe needs a runner to call ffprobe.',
  probe_failed: 'The duration of that file could not be read with ffprobe.',
  probe_unstated: 'ffprobe reported no duration for that file.',
  ffmpeg_required:
    'ffmpeg is not ready, and both engines encode and mux with it; install ffmpeg and configure it with /video-generation.',
  engine_remedy_missing: 'The engine section has no ready option; configure one with /video-generation.',
  html_required:
    'The hyperframes engine renders a composition, and `html` carries none: pass the composition, or set the engine to ffmpeg with /video-generation.',
  html_with_ffmpeg:
    'The ffmpeg engine composes the timeline and takes no `html`: omit it, or set the engine to hyperframes with /video-generation.',
  html_invalid: 'video_compose takes `html` as a non-empty string.',
  quality_invalid:
    'video_compose `render` takes `quality` as one of `draft`, `standard` or `high` for the hyperframes engine.',
  no_contrast_invalid: 'video_compose `render` takes `noContrast` as a boolean.',
  asset_unlisted: 'The timeline references an asset the assets manifest does not list.',
  render_failed: 'The render did not finish: the engine reported a failure.',
});

// The timeline audio block's one sentence SHAPE: it names the first failing field, so a caller
// reads which key to fix instead of a path into a JSON blob. The RANGES of these values (music
// volume, ducking, the loudness target) belong to `compose/audio.ts`, which refuses them before it
// starts a child; this validator owns the document's shape and nothing else.
function audioInvalid(field, expectation) {
  return new WorkspaceError('audio_invalid', `The timeline audio is invalid: \`${field}\` must be ${expectation}.`);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\u0000');
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function holds(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key) && object[key] !== undefined;
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

// A number as a sentence prints it: no exponent and no float noise, so `12.5` never becomes
// `12.500000000000002` in an answer a person reads.
function seconds(value) {
  return Number(value.toFixed(3));
}

// --- the declared surface -----------------------------------------------------------------

const DESCRIPTION = [
  'Compose ONE production in the video workspace: `probe` reads the duration and the picture size of a file inside its `assets/` or `renders/` directory, and `render` turns its `timeline.json` into `renders/final.mp4` and `render.json`.',
  'There is no engine parameter: the render uses the engine this project configured in `/video-generation` — `ffmpeg`, which composes the timeline deterministically, or `hyperframes`, which renders a composition and does not guarantee the same bytes twice.',
  '`render` refuses before doing anything when the `engine` section or ffmpeg is not ready, naming the remedy; pass `html` only for a hyperframes render, and `quality` or `noContrast` only to change what that engine does by default.',
].join(' ');

const OPERATION_DESCRIPTION = '`probe` reads one file\'s duration and size; `render` composes the timeline of the production with the configured engine.';
const SLUG_DESCRIPTION = 'The production slug: one path segment of lowercase letters, digits, dashes and dots, the name of its directory in the video workspace.';
const FILE_DESCRIPTION = 'For `probe`: one file name inside the production\'s `assets/` or `renders/` directory — no directory, no separator.';
const HTML_DESCRIPTION = 'For a `render` with the hyperframes engine: the composition HTML. ffmpeg takes none, because it composes the timeline itself.';
const QUALITY_DESCRIPTION = 'For a `render` with the hyperframes engine: `draft`, `standard` or `high`. Omit it and the engine renders at `standard`.';
const NO_CONTRAST_DESCRIPTION = 'For a `render` with the hyperframes engine: `true` skips the contrast check of `validate`. Omit it and the check runs.';

const PARAMETERS = Object.freeze({
  type: 'object',
  properties: {
    operation: { type: 'string', enum: [...OPERATIONS], description: OPERATION_DESCRIPTION },
    slug: { type: 'string', description: SLUG_DESCRIPTION },
    file: { type: 'string', optional: true, description: FILE_DESCRIPTION },
    html: { type: 'string', optional: true, description: HTML_DESCRIPTION },
    quality: { type: 'string', enum: [...RENDER_QUALITIES], optional: true, description: QUALITY_DESCRIPTION },
    noContrast: { type: 'boolean', optional: true, description: NO_CONTRAST_DESCRIPTION },
  },
  required: ['operation', 'slug'],
  additionalProperties: false,
});

// What the request declares, before anything is opened: the operation, the slug, and the one
// parameter that operation takes. A key outside the six is refused rather than dropped, because
// an accepted `engine` would silently compose with another engine than the caller asked for, and the
// two hyperframes options are checked against the engine's own closed sets instead of being passed
// through to it.
function readRequest(params) {
  const input = isObject(params) ? params : {};
  const extra = Object.keys(input).filter((key) => !ACCEPTED_PARAMETERS.includes(key));
  if (extra.length > 0) return { ok: false, message: COMPOSE_MESSAGES.parameters_refused };
  const operation = input.operation;
  if (operation === undefined) return { ok: false, message: COMPOSE_MESSAGES.operation_required };
  if (typeof operation !== 'string' || !OPERATIONS.includes(operation)) {
    return { ok: false, message: COMPOSE_MESSAGES.operation_unknown };
  }
  if (!isNonblankString(input.slug)) return { ok: false, message: COMPOSE_MESSAGES.slug_required };
  if (input.quality !== undefined && !RENDER_QUALITIES.includes(input.quality)) {
    return { ok: false, message: COMPOSE_MESSAGES.quality_invalid };
  }
  if (input.noContrast !== undefined && typeof input.noContrast !== 'boolean') {
    return { ok: false, message: COMPOSE_MESSAGES.no_contrast_invalid };
  }
  if (operation === 'probe') {
    if (input.file === undefined) return { ok: false, message: COMPOSE_MESSAGES.file_required };
    // ONE file name, measured by the same rule the timeline applies to a segment's `file`: no
    // separator of either kind, no `.`/`..`, no NUL and no surrounding whitespace.
    if (!isSegmentFile(input.file)) return { ok: false, message: COMPOSE_MESSAGES.file_invalid };
    return { ok: true, operation, slug: input.slug, file: input.file };
  }
  if (input.html !== undefined && !isNonblankString(input.html)) {
    return { ok: false, message: COMPOSE_MESSAGES.html_invalid };
  }
  return {
    ok: true,
    operation,
    slug: input.slug,
    html: input.html,
    quality: input.quality,
    noContrast: input.noContrast,
  };
}

// --- the timeline audio block --------------------------------------------------------------

// The narration clips and the optional music bed, validated in document order so the FIRST failing
// field is the one reported. `null` is the whole block absent; an `audio` object that declares
// neither is a valid timeline with nothing to mix, and the render stays silent.
function readTimelineAudio(audio) {
  if (audio === undefined || audio === null) return null;
  if (!isObject(audio)) throw audioInvalid('audio', 'an object');

  const narration = [];
  if (holds(audio, 'narration')) {
    if (!Array.isArray(audio.narration)) throw audioInvalid('audio.narration', 'an array of narration clips');
    audio.narration.forEach((clip, index) => {
      const at = `audio.narration[${index}]`;
      if (!isObject(clip)) throw audioInvalid(at, 'an object');
      if (!isNonblankString(clip.asset)) throw audioInvalid(`${at}.asset`, 'a non-empty asset id');
      if (!isFiniteNumber(clip.start) || clip.start < 0) {
        throw audioInvalid(`${at}.start`, 'a number of seconds greater than or equal to zero');
      }
      narration.push({ asset: clip.asset, start: clip.start });
    });
  }

  let music = null;
  if (holds(audio, 'music') && audio.music !== null) {
    if (!isObject(audio.music)) throw audioInvalid('audio.music', 'an object');
    if (!isNonblankString(audio.music.asset)) throw audioInvalid('audio.music.asset', 'a non-empty asset id');
    music = { asset: audio.music.asset };
    if (holds(audio.music, 'volume')) {
      if (!isFiniteNumber(audio.music.volume)) throw audioInvalid('audio.music.volume', 'a number');
      music.volume = audio.music.volume;
    }
    for (const key of ['fade_in', 'fade_out']) {
      if (!holds(audio.music, key)) continue;
      if (!isFiniteNumber(audio.music[key]) || audio.music[key] < 0) {
        throw audioInvalid(`audio.music.${key}`, 'a non-negative number of seconds');
      }
      music[key] = audio.music[key];
    }
    if (holds(audio.music, 'ducking')) {
      if (!isObject(audio.music.ducking)) throw audioInvalid('audio.music.ducking', 'an object');
      music.ducking = {};
      for (const key of ['duck_db', 'attack_ms', 'release_ms']) {
        if (!holds(audio.music.ducking, key)) continue;
        if (!isFiniteNumber(audio.music.ducking[key])) {
          throw audioInvalid(`audio.music.ducking.${key}`, 'a number');
        }
        music.ducking[key] = audio.music.ducking[key];
      }
    }
  }

  let loudnormTarget;
  if (holds(audio, 'loudnorm_target')) {
    if (!isFiniteNumber(audio.loudnorm_target)) throw audioInvalid('audio.loudnorm_target', 'a number');
    loudnormTarget = audio.loudnorm_target;
  }

  if (narration.length === 0 && music === null) return null;
  return { narration, music, loudnormTarget };
}

// The mix spec `compose/audio.ts` takes, with every asset id resolved to the file the workspace
// holds and the timeline's own length as the target duration.
// The mix specification this module builds for `compose/audio.ts`: the target length and the
// narration clips, plus the music block and the loudness target when the timeline names them.
type AudioSpec = {
  target_duration: any;
  narration: any[];
  music?: any;
  loudnorm_target?: any;
};

function audioSpecFor({ audio, entryById, targetDuration }) {
  const spec: AudioSpec = {
    target_duration: targetDuration,
    narration: audio.narration.map((clip) => ({ file: entryById(clip.asset).file, start: clip.start })),
  };
  if (audio.music !== null) {
    const music = { file: entryById(audio.music.asset).file };
    for (const key of ['volume', 'fade_in', 'fade_out', 'ducking']) {
      if (audio.music[key] !== undefined) music[key] = audio.music[key];
    }
    spec.music = music;
  }
  if (audio.loudnormTarget !== undefined) spec.loudnorm_target = audio.loudnormTarget;
  return spec;
}

// --- ffprobe ------------------------------------------------------------------------------

// One child through the injected runner: the fixed argv, the bound, and never a retry. Success is
// a resolved outcome with status 0 and no error, exactly as the compose bundle reads its own child.
async function runChild(run, argv) {
  if (typeof run !== 'function') {
    throw new WorkspaceError('probe_runner_invalid', COMPOSE_MESSAGES.probe_runner_invalid);
  }
  let outcome;
  try {
    outcome = await run(FFPROBE, argv, { timeoutMs: PROBE_TIMEOUT_MS });
  } catch {
    throw new WorkspaceError('probe_failed', COMPOSE_MESSAGES.probe_failed);
  }
  const error = outcome !== null && typeof outcome === 'object' ? outcome.error : undefined;
  if (!isObject(outcome) || outcome.status !== 0 || (error !== null && error !== undefined)) {
    throw new WorkspaceError('probe_failed', COMPOSE_MESSAGES.probe_failed);
  }
  return typeof outcome.stdout === 'string' ? outcome.stdout : '';
}

// The duration the compose bundle reads: the one value the duration argv prints.
async function readDuration(run, file) {
  const stdout = await runChild(run, durationArgv(file));
  const line = stdout.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => entry.length > 0);
  const value = line === undefined ? Number.NaN : Number(line);
  if (!isFiniteNumber(value) || value < 0) {
    throw new WorkspaceError('probe_unstated', COMPOSE_MESSAGES.probe_unstated);
  }
  return value;
}

// What the info argv states about one file: `key=value` lines of the streams and the format. A
// still image is a picture with no duration at all, which is why `duration` may be `null` here
// while a picture WITHOUT one is still a complete answer.
async function readInfo(run, file) {
  const stdout = await runChild(run, infoArgv(file));
  let duration = null;
  let width;
  let height;
  for (const line of stdout.split(/\r?\n/)) {
    const text = line.trim();
    const at = text.indexOf('=');
    if (at <= 0) continue;
    const key = text.slice(0, at);
    const value = Number(text.slice(at + 1));
    if (!isFiniteNumber(value)) continue;
    if (key === 'duration' && duration === null) duration = value;
    if (key === 'width' && width === undefined && Number.isInteger(value) && value > 0) width = value;
    if (key === 'height' && height === undefined && Number.isInteger(value) && value > 0) height = value;
  }
  return { duration, width, height };
}

// --- the probe operation ------------------------------------------------------------------

// ONE file inside the production: `assets/` first, then `renders/`. The name is already one path
// segment, and the real path is checked again, because a link inside either directory may lead
// somewhere this tool has no business reading.
function locateFile({ workspace, file }) {
  for (const [label, dir] of [['assets', workspace.assetsDir], ['renders', workspace.rendersDir]]) {
    const candidate = path.join(dir, file);
    if (!fs.existsSync(candidate)) continue;
    let baseReal;
    let targetReal;
    let stats;
    try {
      baseReal = fs.realpathSync(dir);
      targetReal = fs.realpathSync(candidate);
      stats = fs.statSync(targetReal);
    } catch {
      continue;
    }
    if (!inside(baseReal, targetReal) || targetReal === baseReal) {
      throw new WorkspaceError('asset_outside', MESSAGES.asset_outside);
    }
    if (!stats.isFile()) continue;
    return { file: `${label}/${file}`, path: targetReal };
  }
  throw new WorkspaceError('asset_missing', COMPOSE_MESSAGES.file_missing);
}

async function performProbe({ request, seams }) {
  try {
    const state = await seams.probe(FFMPEG);
    if (state !== 'ready') return failure(COMPOSE_MESSAGES.ffmpeg_required);
    const workspace = openWorkspace({ root: seams.roots.workspaceRoot, slug: request.slug });
    const located = locateFile({ workspace, file: request.file });
    const info = await readInfo(seams.run, located.path);
    return probeResult(located.file, info);
  } catch (error) {
    return failure(refusalMessage(error, 'probe'));
  }
}

const probeResult = (file, info) => ({
  content: [{ type: 'text', text: probeText(file, info) }],
  details: {
    operation: 'probe',
    file,
    duration: info.duration,
    ...(info.width === undefined || info.height === undefined ? {} : { width: info.width, height: info.height }),
  },
});

function probeText(file, info) {
  const lines = [`video_compose · probe · ${file}`];
  lines.push(`duration: ${info.duration === null ? 'not stated by ffprobe' : `${seconds(info.duration)} s`}`);
  if (info.width !== undefined && info.height !== undefined) lines.push(`size: ${info.width}x${info.height}`);
  return lines.join('\n');
}

// --- the render operation -----------------------------------------------------------------

// The manifest entries the timeline really references — a segment by its `file`, the audio by its
// asset `id` — each one VERIFIED against its recorded digest before an engine sees it. An entry the
// manifest does not list is refused instead of being looked for on disk, so a render can never pick
// up a file nobody recorded.
function referencedAssets({ workspace, timeline, audio, assets }) {
  const byFile = new Map();
  const byId = new Map();
  for (const entry of assets) {
    if (!isObject(entry)) continue;
    if (typeof entry.file === 'string' && !byFile.has(entry.file)) byFile.set(entry.file, entry);
    if (typeof entry.id === 'string' && !byId.has(entry.id)) byId.set(entry.id, entry);
  }
  const entryById = (id) => {
    const entry = byId.get(id);
    if (entry === undefined) throw new WorkspaceError('asset_unlisted', COMPOSE_MESSAGES.asset_unlisted);
    return entry;
  };

  const referenced = [];
  const ids = new Set();
  const keep = (entry) => {
    const key = typeof entry.id === 'string' ? `id:${entry.id}` : `file:${entry.file}`;
    if (ids.has(key)) return;
    ids.add(key);
    referenced.push(entry);
  };
  for (const segment of timeline.segments) {
    const entry = byFile.get(segment.file);
    if (entry === undefined) throw new WorkspaceError('asset_unlisted', COMPOSE_MESSAGES.asset_unlisted);
    keep(entry);
  }
  if (audio !== null) {
    for (const clip of audio.narration) keep(entryById(clip.asset));
    if (audio.music !== null) keep(entryById(audio.music.asset));
  }
  for (const entry of referenced) workspace.verifyAsset({ asset: entry });
  return { referenced, entryById };
}

// --- the preflight report and the early refusal -------------------------------------------

// `resolve.preflight` reads each option's state SYNCHRONOUSLY, while the readiness probe of this
// slice answers a promise. So one pass asks which options the report needs — answered
// `unconfigured`, resolve walks exactly the options it would otherwise have probed, and validates
// the section list itself — and a second pass answers those with the states the probe reported.
// Section validation, the stored-first rule, the first-ready rule, the remedy sentences and the
// first-run default all stay in `resolve.ts`; this module owns neither of them.
//
// The walk stops at the FIRST ready option, which is exactly where `resolve.ts` would stop, because
// the engine section's second option is reached through `npx` and probing it can install a package:
// a host that renders with ffmpeg never asks HyperFrames anything.
async function runPreflight({ seams }) {
  const asked = [];
  await seams.preflight({
    sections: [ENGINE_SECTION],
    settings: seams.settings,
    probe: (optionId) => {
      if (!asked.includes(optionId)) asked.push(optionId);
      return 'unconfigured';
    },
  });
  const states = new Map();
  for (const optionId of asked) {
    const state = await seams.probe(optionId);
    states.set(optionId, state);
    if (state === 'ready') break;
  }
  return seams.preflight({
    sections: [ENGINE_SECTION],
    settings: seams.settings,
    probe: (optionId) => (states.has(optionId) ? states.get(optionId) : 'unconfigured'),
    writeDefault: seams.writeDefault,
  });
}

async function performRender({ request, seams }) {
  const created = [];
  const directories = [];
  try {
    const report = await runPreflight({ seams });
    const asked = isObject(report) && Array.isArray(report.sections) ? report.sections[0] : undefined;
    if (!isObject(report) || report.ok !== true || !isObject(asked) || !isNonblankString(asked.option)) {
      const remedy = isObject(asked) && isNonblankString(asked.remedy) ? asked.remedy : '';
      return failure(remedy === '' ? COMPOSE_MESSAGES.engine_remedy_missing : remedy);
    }
    const engine = asked.option;
    const ffmpegState = await seams.probe(FFMPEG);
    if (ffmpegState !== 'ready') return failure(COMPOSE_MESSAGES.ffmpeg_required);
    if (engine === 'ffmpeg' && request.html !== undefined) return failure(COMPOSE_MESSAGES.html_with_ffmpeg);
    if (engine !== 'ffmpeg' && engine !== 'hyperframes') return failure(COMPOSE_MESSAGES.engine_remedy_missing);
    if (engine === 'hyperframes' && request.html === undefined) return failure(COMPOSE_MESSAGES.html_required);

    const workspace = openWorkspace({ root: seams.roots.workspaceRoot, slug: request.slug });
    const timeline = validateTimeline(workspace.read('timeline'));
    const audio = readTimelineAudio(timeline.audio);
    const manifest = workspace.read('assets');
    const assets = Array.isArray(manifest.assets) ? manifest.assets : [];
    const { referenced, entryById } = referencedAssets({ workspace, timeline, audio, assets });

    const duration = timelineDuration(timeline);
    const output = path.join(workspace.rendersDir, FINAL_NAME);
    const requested = { duration, output };
    workspace.ensure();

    let rendered;
    if (engine === 'ffmpeg') {
      rendered = await ffmpegRender({ workspace, timeline, audio, requested, seams, created, entryById });
    } else {
      rendered = await hyperframesRender({
        workspace,
        timeline,
        audio,
        referenced,
        requested,
        html: request.html,
        quality: request.quality,
        noContrast: request.noContrast,
        seams,
        created,
        directories,
        entryById,
      });
      if (rendered.failure !== undefined) return rendered.failure;
    }

    workspace.write('render', { engine, output, duration: rendered.duration }, { replace: true });
    return renderResult({ engine, output, duration: rendered.duration });
  } catch (error) {
    return failure(refusalMessage(error, 'render'));
  } finally {
    // Only names this call generated, and only after the answer is decided: the final file, the
    // manifest and every artifact the workspace already held are never touched.
    for (const file of created) removeQuietly(file);
    for (const directory of directories) removeTreeQuietly(directory);
  }
}

// The ffmpeg path: one silent cut, and — only when the timeline declares narration or music — the
// mix and the mux that put the track beside it.
async function ffmpegRender({ workspace, timeline, audio, requested, seams, created, entryById }) {
  const silent = audio === null ? requested.output : scratchPath(workspace.rendersDir, 'silent', '.mp4');
  const captions = scratchPath(workspace.rendersDir, 'captions', '.ass');
  // The final file is never a scratch name: only the silent intermediate is pushed for removal, and
  // the burn-in always is, because it exists to be read once by the encoder.
  created.push(captions);
  if (silent !== requested.output) created.push(silent);

  await seams.renderVideo({
    timeline,
    assetsDir: workspace.assetsDir,
    output: silent,
    // The burn-in is derived from the timeline, so it is written beside the cut it belongs to and
    // released with it: `renders/` keeps the final file alone.
    subtitlesFile: captions,
    run: seams.run,
    probe: seams.probeDuration,
  });

  if (audio !== null) {
    const track = scratchPath(workspace.rendersDir, 'track', '.wav');
    created.push(track);
    await seams.mixAudio({
      audioSpec: audioSpecFor({ audio, entryById, targetDuration: requested.duration }),
      assetsDir: workspace.assetsDir,
      output: track,
      run: seams.run,
      probe: seams.probeDuration,
    });
    await seams.muxAudio({
      video: silent,
      audio: track,
      output: requested.output,
      run: seams.run,
      probe: seams.probeDuration,
    });
  }
  return { duration: requested.duration };
}

// The HyperFrames path: the imported composition rendered in a workspace of its own, with the
// caller's render quality and contrast flag when it named them. When a mix follows, the engine writes
// a scratch file inside `renders/` and the mux decides the final one; without one, the engine's output
// IS the render. A refused step is handed back as a result, step `inspect` included.
async function hyperframesRender({ workspace, timeline, audio, referenced, requested, html, quality, noContrast, seams, created, directories, entryById }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-hyperframes-'));
  directories.push(directory);
  const target = audio === null ? requested.output : scratchPath(workspace.rendersDir, 'hyperframes', '.mp4');
  if (target !== requested.output) created.push(target);

  const engineInput: { directory: any; html: any; files: any[]; assetsDir: any; output: any; fps: any; run: any; probe: any; quality?: any; noContrast?: any } = {
    directory,
    html,
    files: referenced.map((entry) => ({ name: entry.file, from: entry.file })),
    assetsDir: workspace.assetsDir,
    output: target,
    fps: timeline.fps,
    run: seams.run,
    probe: seams.probeDuration,
  };
  // The two engine options are handed on ONLY when the caller names them, so a render that names
  // neither reaches the engine with exactly the input it had before these options existed.
  if (quality !== undefined) engineInput.quality = quality;
  if (noContrast !== undefined) engineInput.noContrast = noContrast;

  const answer = await seams.renderHyperframes(engineInput);

  if (!isObject(answer) || answer.ok !== true) {
    const step = isObject(answer) && typeof answer.step === 'string' ? answer.step : 'render';
    const sentence = isObject(answer) && typeof answer.sentence === 'string' ? answer.sentence : COMPOSE_MESSAGES.render_failed;
    return { failure: engineFailure(step, sentence) };
  }

  if (audio !== null) {
    const track = scratchPath(workspace.rendersDir, 'track', '.wav');
    created.push(track);
    await seams.mixAudio({
      audioSpec: audioSpecFor({ audio, entryById, targetDuration: requested.duration }),
      assetsDir: workspace.assetsDir,
      output: track,
      run: seams.run,
      probe: seams.probeDuration,
    });
    await seams.muxAudio({
      video: target,
      audio: track,
      output: requested.output,
      run: seams.run,
      probe: seams.probeDuration,
    });
  }
  return { duration: isFiniteNumber(answer.duration) ? answer.duration : requested.duration };
}

// --- the answers --------------------------------------------------------------------------

function failure(message, details?) {
  return { content: [{ type: 'text', text: message }], details: details ?? {}, isError: true };
}

// A HyperFrames step that stopped is a RESULT a model can act on: the step, its fixed sentence and
// the determinism the engine declares, with no second engine tried anywhere.
function engineFailure(step, sentence) {
  return failure(sentence, {
    operation: 'render',
    engine: 'hyperframes',
    step,
    sentence,
    determinism: DETERMINISM.hyperframes,
  });
}

function renderResult({ engine, output, duration }) {
  const determinism = DETERMINISM[engine];
  return {
    content: [{ type: 'text', text: renderText({ engine, output, duration, determinism }) }],
    details: { operation: 'render', engine, output, duration, determinism },
  };
}

function renderText({ engine, output, duration, determinism }) {
  return [
    `video_compose · ${engine} · ${seconds(duration)} s`,
    `output: ${output}`,
    `determinism: ${determinism} — ${DETERMINISM_NOTE[engine]}`,
  ].join('\n');
}

// The fixed sentence a thrown refusal answers with. Anything that is not one of this slice's own
// refusals is reported by the operation it broke, never by its own text.
function refusalMessage(error, operation) {
  if (error instanceof WorkspaceError) return error.message;
  return operation === 'probe' ? COMPOSE_MESSAGES.probe_failed : COMPOSE_MESSAGES.render_failed;
}

// --- the injected seams -------------------------------------------------------------------

// A scratch name inside `renders/`: generated here, never a name an artifact declares, and the
// only kind of file a render removes afterwards.
function scratchPath(directory, purpose, extension) {
  return path.join(directory, `.${purpose}-${crypto.randomBytes(6).toString('hex')}${extension}`);
}

function removeQuietly(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // A file the OS refuses to remove is its own to clean.
  }
}

function removeTreeQuietly(directory) {
  try {
    fs.rmSync(directory, { recursive: true, force: true });
  } catch {
    // The engine's own workspace is the OS's to clean when it refuses.
  }
}

// The settings block the sections are read from. An unreadable document selects nothing, which the
// preflight answers with the first ready option — never with a guessed value.
function readSettings({ pi, ctx, env }) {
  try {
    return readVideoSettings({ pi, ctx, env });
  } catch {
    return {};
  }
}

// The deps of one call, each defaulting to the real seam. `roots` and `settings` are read per call
// because both depend on the invocation — the project's cwd and the host's own settings view.
function realSeams({ deps, ctx }) {
  const env = isObject(deps.env) ? deps.env : process.env;
  const roots = isObject(deps.roots) ? deps.roots : videoRoots({ ctx, env });
  const run = typeof deps.run === 'function' ? deps.run : createRunner();
  const settings = isObject(deps.settings) ? deps.settings : readSettings({ pi: deps.pi, ctx, env });
  return {
    roots,
    run,
    settings,
    // The section readiness probe. `readiness.probe` is the spelling the sibling `video_assets`
    // tool of this slice uses, so ONE deps object wires both tools; `probe` is this tool's own.
    probe: readinessProbe({ deps, ctx, roots, run }),
    preflight: typeof deps.preflight === 'function' ? deps.preflight : resolvePreflight,
    // The first-run default of S8: the section that had no stored choice keeps the option that was
    // found ready. It is `resolve.ts`'s write, with the host's own settings document behind it.
    writeDefault: typeof deps.writeDefault === 'function'
      ? deps.writeDefault
      : (entry) => writeVideoSetting({ ...entry, ctx, env }),
    // A media duration is read here and nowhere else: the same fixed ffprobe argv the compose bundle
    // is handed, so the picture, the mix and the mux agree on how long a file is.
    probeDuration: (file) => readDuration(run, file),
    renderVideo: typeof deps.renderVideo === 'function' ? deps.renderVideo : composeVideo.renderVideo,
    mixAudio: typeof deps.mixAudio === 'function' ? deps.mixAudio : composeAudio.mixAudio,
    muxAudio: typeof deps.muxAudio === 'function' ? deps.muxAudio : composeAudio.muxAudio,
    renderHyperframes: typeof deps.renderHyperframes === 'function'
      ? deps.renderHyperframes
      : composeHyperframes.renderHyperframes,
  };
}

// Which option of the `engine` section can be used right now, from the host's own state.
function readinessProbe({ deps, ctx, roots, run }) {
  if (isObject(deps.readiness) && typeof deps.readiness.probe === 'function') return deps.readiness.probe;
  if (typeof deps.probe === 'function') return deps.probe;
  return createReadiness({
    registry: isObject(ctx) ? ctx.modelRegistry : undefined,
    installRoot: roots.installRoot,
    run,
  }).probe;
}

// --- the tool -----------------------------------------------------------------------------

async function executeVideoCompose({ deps, params, ctx }) {
  const request = readRequest(params);
  if (!request.ok) return failure(request.message);
  let seams;
  try {
    validateSlug(request.slug);
    seams = realSeams({ deps, ctx });
  } catch (error) {
    return failure(refusalMessage(error, request.operation));
  }
  return request.operation === 'probe'
    ? performProbe({ request, seams })
    : performRender({ request, seams });
}

// One tool, one registration, and no switch: the schema is fixed when the tool registers, and
// nothing is read, probed or started until a call arrives.
function createVideoComposeTool(options) {
  const deps = isObject(options) ? options : {};
  return {
    name: TOOL_NAME,
    label: TOOL_LABEL,
    description: DESCRIPTION,
    parameters: PARAMETERS,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      return executeVideoCompose({ deps, params, ctx });
    },
  };
}

function registerVideoComposeTool(pi, options) {
  if (pi === null || typeof pi !== 'object' || typeof pi.registerTool !== 'function') return false;
  const base = isObject(options) ? options : {};
  try {
    // Pi itself is handed on, so the settings read can use its own merged view when it offers one.
    pi.registerTool(createVideoComposeTool({ ...base, pi }));
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  createVideoComposeTool,
  registerVideoComposeTool,
};
