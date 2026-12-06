'use strict';
// T15 (S13 — video-generation): the model-facing `video_assets` tool.
//
// What it is: ONE tool with ten operations — `preflight`, `status`, `artifact_write`,
// `artifact_read`, `stock_search`, `stock_fetch`, `narrate`, `music_search`, `music_fetch` and
// `music_synthesize`. It is the assets half of the workflow of S1: it writes the three documents a
// person edits before pixels exist (`plan`, `script`, `scene_plan`, `timeline`), retrieves the stock
// and music this slice may publish, narrates the script and records every media file it obtained in
// the production's `assets.json`. Pixel composition is the other tool (`compose-tool.js`).
//
// What it never takes: a provider, an engine or an option. S13: the effective option of a section is
// the one stored for this project, else the global one, else the first ready one, and
// `/video-generation` is where a person sets it. A caller that passes one of those three is REFUSED
// by name instead of silently ignored, so a model can never pick a provider the person did not.
//
// The early refusal (S13, the rule the user asked for): every operation except `preflight`, `status`
// and `artifact_read` first runs `resolve.preflight` for ITS OWN section only — `video` for the two
// stock operations, `tts` for narration, `music` for the three music operations — and, when that
// section is not ready, answers `isError: true` with the preflight remedy sentence VERBATIM and does
// nothing else: no handler, no child, no fetch, no file. A missing option therefore can never surface
// in a later phase, which is the whole point. `artifact_write` checks no section: writing the plan of
// a production needs no provider. The two music sources are exclusive — the search and the fetch need
// `freesound`, the synthesizer needs `synth` — and the mismatch is one fixed sentence naming the
// section, the configured option and `/video-generation`.
//
// `preflight` answers `{ok, sections:[{section, option, state, remedy}]}` as text plus `details`, and
// is a REPORT: `isError` stays false when `ok` is false. It reads state only and its one write is the
// first-run global default of S8, which `resolve.js` owns and this module passes on as
// `writeDefault`.
//
// Recording (S6, S10): after a successful `stock_fetch`, `music_fetch`, `narrate` (every section) or
// `music_synthesize`, every entry the producer answered is copied out of the shared cache into
// `<workspaceRoot>/<slug>/assets/` under a STABLE one-segment name — `<kind>-<NN><ext>`, numbered by
// the entry's position in the manifest so an earlier recording keeps the name it already has — and
// merged into `assets.json` (created as `{assets: [...]}` when absent) with its digest, source and
// licence, through the T1 workspace writer with `replace: true`. The manifest is validated by T1's
// own validator before it is written, the cache path is never recorded, and the entry a caller sees
// carries no absolute cache path either. Audio is `.wav` when its own bytes start with `RIFF` and
// `.mp3` otherwise, video is `.mp4`, and an image keeps its URL's extension or falls back to `.jpg`.
//
// Every dependency is injected and every one of them is overridable, so no suite needs a host, a
// credential, a child process, the network or a real cache. The defaults wire the finished modules:
// `videoRoots`, `createRunner`, `createCache`, `auth.serviceKey`, `globalThis.fetch`, a duration probe
// through `ffprobe`, `readVideoSettings`/`writeVideoSetting` and `createReadiness`. The literal bin
// `piper` becomes the engine that answered — this package's install, `piper` on PATH, or
// `python3 -m piper_tts` with its argv prefix — and stays the literal `piper` when nothing answers.
//
// Every refusal is the ONE refusal type of this slice (`WorkspaceError`) with a fixed sentence, and
// no key, token or cache path is ever part of one. The child seam is invariant 9's: a fixed argv with
// a bounded timeout, never a shell string.

const fs = require('node:fs');
const path = require('node:path');

const { ARTIFACT_NAMES, findArtifact, validateArtifact } = require('./artifacts.js');
const auth = require('./auth.js');
const { createCache } = require('./cache.js');
const { WorkspaceError } = require('./errors.js');
const music = require('./music.js');
const narration = require('./narration.js');
const piperCatalog = require('./piper/catalog.js');
const piperEngine = require('./piper/engine.js');
const { createReadiness } = require('./readiness.js');
const { preflight } = require('./resolve.js');
const { videoRoots } = require('./roots.js');
const { createRunner } = require('./runner.js');
const { sectionIds } = require('./sections.js');
const { readVideoSettings, writeVideoSetting } = require('./settings.js');
const stock = require('./stock.js');
const { openWorkspace, validateSlug } = require('./workspace.js');

const TOOL_NAME = 'video_assets';
const TOOL_LABEL = 'Video Assets';

const OPERATIONS = Object.freeze([
  'preflight',
  'status',
  'artifact_write',
  'artifact_read',
  'stock_search',
  'stock_fetch',
  'narrate',
  'music_search',
  'music_fetch',
  'music_synthesize',
]);

// The section each operation needs before it does any work. `null` is an operation that checks none:
// `preflight` reports, `status` and `artifact_read` only read, and `artifact_write` writes a document
// no provider produces.
const SECTION_OF = Object.freeze({
  preflight: null,
  status: null,
  artifact_write: null,
  artifact_read: null,
  stock_search: 'video',
  stock_fetch: 'video',
  narrate: 'tts',
  music_search: 'music',
  music_fetch: 'music',
  music_synthesize: 'music',
});

// The music section holds two exclusive sources, so each music operation names the one it runs on.
const REQUIRED_MUSIC_OPTION = Object.freeze({
  music_search: 'freesound',
  music_fetch: 'freesound',
  music_synthesize: 'synth',
});

// The two artifacts only tools write: this module records `assets.json` itself, and `render.json` is
// the composer's. A hand-written one would claim a file nothing backs.
const TOOL_WRITTEN_ARTIFACTS = Object.freeze(['assets', 'render']);
const WRITABLE_ARTIFACTS = Object.freeze(ARTIFACT_NAMES.filter((name) => !TOOL_WRITTEN_ARTIFACTS.includes(name)));

// The parameters this tool declares, and nothing else.
const ACCEPTED_PARAMETERS = new Set([
  'operation',
  'sections',
  'slug',
  'name',
  'content',
  'replace',
  'kind',
  'query',
  'orientation',
  'limit',
  'candidate',
  'voice',
  'sample',
  'minDuration',
  'maxDuration',
  'cuts',
  'duration',
  'mood',
  'tempo',
  'seed',
]);

// How many productions a listing shows before it says how many it left out.
const MAX_LISTED_SLUGS = 100;
// The bound of the one child call this module makes: reading a duration.
const PROBE_TIMEOUT_MS = 30_000;
const PIPER_BIN = 'piper';
const FFPROBE_BIN = 'ffprobe';
const RIFF_MAGIC = 'RIFF';
// An image keeps the extension its URL states, among the ones a still from either provider may be.
const IMAGE_EXTENSIONS = Object.freeze(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif']);
// The fields an asset record owns, so the producer's own copy of them is never written twice, plus
// `path`: the absolute cache location is the one thing a manifest must never carry.
const RECORDED_ASSET_KEYS = new Set(['id', 'kind', 'file', 'digest', 'source', 'licence', 'path']);

const MESSAGES = Object.freeze({
  operation_invalid: 'video_assets takes `operation` as one of preflight, status, artifact_write, artifact_read, stock_search, stock_fetch, narrate, music_search, music_fetch and music_synthesize.',
  parameter_unknown: "video_assets takes only its declared parameters: there is no provider, engine or option parameter, because each section's option is set with /video-generation.",
  replace_invalid: 'video_assets takes `replace` as a boolean: pass true only to replace an artifact that already exists.',
  artifact_tool_written: 'The assets and render artifacts are written by tools, so artifact_write does not take them.',
  artifact_not_writable: 'video_assets writes the plan, script, scene_plan and timeline artifacts; that name is not one of them.',
  asset_invalid: 'A recorded asset must carry a content digest and be a video, an image or an audio file.',
  readiness_invalid: 'video_assets needs a readiness probe to check the configured options.',
  roots_invalid: 'video_assets needs the workspace, cache and install roots of this project.',
  preflight_unreported: 'video_assets could not confirm that a section is ready; configure it with /video-generation and retry.',
  probe_failed: 'video_assets could not read the duration of that file with ffprobe.',
  failed: 'video_assets could not complete that operation.',
});

// The sentences that name the value they are about are built from this module's own vocabulary only:
// a section, an option and the command that sets it, never a caller's string.
function musicOptionMessage(option, needed) {
  return `The music section is set to ${option}, and this operation needs ${needed}: choose ${needed} with /video-generation.`;
}

const DESCRIPTION = [
  'Prepare the assets of one video production and check that its configured options are ready before any work starts.',
  `\`operation\` selects the work: \`preflight\` reports whether the asked sections have a ready option; \`status\` lists this project's productions or resumes one; \`artifact_write\` and \`artifact_read\` read and write the plan, script, scene_plan and timeline documents; \`stock_search\` and \`stock_fetch\` find and download free stock footage and stills; \`narrate\` turns script sections into voice audio; \`music_search\`, \`music_fetch\` and \`music_synthesize\` find a royalty-free track or synthesize a cut-aligned bed.`,
  'No operation takes a provider, an engine or an option: the option of each section is the one configured for this project or globally, else the first ready one, and `/video-generation` is where a person sets it. Every operation except `preflight`, `status` and `artifact_read` checks its own section first and refuses with the remedy sentence when that section is not ready, so a missing option never surfaces in a later phase.',
  'Retrieved files are recorded in the production workspace under `<project>/.pi/video/<slug>/assets/` and listed in `assets.json` with their digest, source and licence; the shared cache is never named in an answer.',
].join(' ');

// The descriptions the schema declares. They say what each operation reads and nothing about a
// provider, because no parameter here can choose one.
const OPERATION_DESCRIPTION = `What to do: one of ${OPERATIONS.map((operation) => `\`${operation}\``).join(', ')}.`;
const SECTIONS_DESCRIPTION = `With \`preflight\`, the sections to check, in any order: ${sectionIds.map((id) => `\`${id}\``).join(', ')}; omit the parameter to check all of them. With \`narrate\`, the script sections to narrate, each \`{ id, text, delivery? }\`, where \`delivery\` may carry \`rate\`, \`intensity\`, \`stress_words\`, \`lead_in_seconds\`, \`tail_seconds\` or \`markup_text\`.`;
const SLUG_DESCRIPTION = 'The production, one path segment: lowercase letters, digits, dashes and dots. Required by every operation except `preflight`, and optional for `status`, which resumes that production when it is given.';
const NAME_DESCRIPTION = 'The artifact name: `plan`, `script`, `scene_plan` or `timeline` when writing, and any of the six artifacts when reading. `assets` and `render` are written by tools and cannot be written here.';
const CONTENT_DESCRIPTION = 'The artifact document, a JSON object. `plan` carries `title`, `platform` and `target_duration`; `script` carries `title` and `scenes`; `scene_plan` carries `scenes`; `timeline` carries `segments`, `width`, `height` and `fps`. The validator refuses the first field that is missing or of the wrong type.';
const REPLACE_DESCRIPTION = 'Optional, `artifact_write` only: true replaces an artifact that already exists. Without it an existing artifact is never overwritten.';
const KIND_DESCRIPTION = 'The media to search for: `video` for footage or `image` for a still.';
const QUERY_DESCRIPTION = 'What to search for, in words.';
const ORIENTATION_DESCRIPTION = 'Optional, `stock_search` only: the frame orientation, `landscape`, `portrait` or `square`. A provider that has no such filter is asked without it.';
const LIMIT_DESCRIPTION = 'Optional: how many results to answer, 1 to 20 for a stock search and 1 to 20 for a music search. The order is deterministic, so a rerun answers the same list.';
const CANDIDATE_DESCRIPTION = 'One candidate object exactly as `stock_search` or `music_search` answered it, passed on unchanged. Its media URL decides what is downloaded, and its own licence is what gets recorded.';
const VOICE_DESCRIPTION = 'The voice to narrate with, as the narration provider names it: the installed voice id for the local voice, or the provider voice name for an API one.';
const SAMPLE_DESCRIPTION = 'Optional, `narrate` only: true narrates only the first section it is given, so the voice can be checked before the whole script is spent.';
const MIN_DURATION_DESCRIPTION = 'Optional, `music_search` only: the shortest track to accept, in seconds.';
const MAX_DURATION_DESCRIPTION = 'Optional, `music_search` only: the longest track to accept, in seconds.';
const CUTS_DESCRIPTION = '`music_synthesize` only: the cut positions in seconds, in order, starting at 0. One chord is placed between consecutive cuts and an accent on every cut start.';
const DURATION_DESCRIPTION = '`music_synthesize` only: the length of the bed in seconds. It must cover the last cut.';
const MOOD_DESCRIPTION = '`music_synthesize` only: the mood of the chord bed.';
const TEMPO_DESCRIPTION = 'Optional, `music_synthesize` only: the tempo in beats per minute.';
const SEED_DESCRIPTION = 'Optional, `music_synthesize` only: the seed of the deterministic bed. The same cuts, duration, mood, tempo and seed are the same bytes.';

function parametersFor() {
  return {
    type: 'object',
    properties: {
      operation: { type: 'string', enum: [...OPERATIONS], description: OPERATION_DESCRIPTION },
      sections: { type: 'array', optional: true, description: SECTIONS_DESCRIPTION },
      slug: { type: 'string', optional: true, description: SLUG_DESCRIPTION },
      name: { type: 'string', optional: true, description: NAME_DESCRIPTION },
      content: { type: 'object', optional: true, description: CONTENT_DESCRIPTION },
      replace: { type: 'boolean', optional: true, description: REPLACE_DESCRIPTION },
      kind: { type: 'string', enum: ['video', 'image'], optional: true, description: KIND_DESCRIPTION },
      query: { type: 'string', optional: true, description: QUERY_DESCRIPTION },
      orientation: {
        type: 'string',
        enum: ['landscape', 'portrait', 'square'],
        optional: true,
        description: ORIENTATION_DESCRIPTION,
      },
      limit: { type: 'integer', optional: true, description: LIMIT_DESCRIPTION },
      candidate: { type: 'object', optional: true, description: CANDIDATE_DESCRIPTION },
      voice: { type: 'string', optional: true, description: VOICE_DESCRIPTION },
      sample: { type: 'boolean', optional: true, description: SAMPLE_DESCRIPTION },
      minDuration: { type: 'number', optional: true, description: MIN_DURATION_DESCRIPTION },
      maxDuration: { type: 'number', optional: true, description: MAX_DURATION_DESCRIPTION },
      cuts: { type: 'array', optional: true, description: CUTS_DESCRIPTION },
      duration: { type: 'number', optional: true, description: DURATION_DESCRIPTION },
      mood: { type: 'string', optional: true, description: MOOD_DESCRIPTION },
      tempo: { type: 'number', optional: true, description: TEMPO_DESCRIPTION },
      seed: { type: 'integer', optional: true, description: SEED_DESCRIPTION },
    },
    required: ['operation'],
    additionalProperties: false,
  };
}

// --- the wiring ----------------------------------------------------------------------------

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonblankString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function refuse(code, message) {
  throw new WorkspaceError(code, message);
}

// The installed `piper` binary under the install root, or null. A store that refuses the root, an
// unreadable record or an unsupported platform is simply "nothing installed here".
//
// The installed binary, `piper` on PATH and the Python module are all one ENGINE to narration: the
// engine's own `bin` and argv prefix are what it is handed. `resolveBin` remains as a caller's own
// seam and answers a bare path, which is the old behaviour kept for every caller that uses it.
function engineResolver(deps, roots, run) {
  if (typeof deps.resolveEngine === 'function') return deps.resolveEngine;
  if (typeof deps.resolveBin === 'function') {
    return async () => {
      const resolved = deps.resolveBin();
      return isNonblankString(resolved) ? { kind: 'installed', bin: resolved, args: [] } : null;
    };
  }
  return () => piperEngine.resolveEngine({
    root: roots.installRoot,
    platform: piperCatalog.currentPlatform(),
    run,
  });
}

// Narration's own fixed argv, read the way narration writes it: the model file after `--model`, the
// scratch wav after `--output_file`. `null` when that pair is not there, so an argv this helper does
// not recognize is passed through with only the engine's prefix rather than reshaped.
function narrationPartsOf(argv, options) {
  const asked = Array.isArray(argv) ? argv : [];
  const modelIndex = asked.indexOf('--model');
  const outputIndex = asked.indexOf('--output_file');
  const model = modelIndex >= 0 ? asked[modelIndex + 1] : undefined;
  const output = outputIndex >= 0 ? asked[outputIndex + 1] : undefined;
  if (!isNonblankString(model) || !isNonblankString(output)) return null;
  const settings = isObject(options) ? options : {};
  return { model, output, input: typeof settings.input === 'string' ? settings.input : undefined };
}

// The ONE child seam, wrapped: the literal bin `piper` becomes the engine that answered — this
// package's install, `piper` on PATH, or `python3 -m piper_tts` — and every other bin (`ffprobe`,
// `ffmpeg`) is passed through untouched. Nothing answers: narration's own argv runs as it always
// did, which is why a host with no engine keeps every existing behaviour.
function piperAwareRunner(run, resolveEngine) {
  return async (bin, argv, options) => {
    if (bin !== PIPER_BIN) return run(bin, argv, options);
    let engine = null;
    try {
      engine = await resolveEngine();
    } catch {
      engine = null;
    }
    if (!isObject(engine) || !isNonblankString(engine.bin)) return run(PIPER_BIN, argv, options);
    const args = Array.isArray(engine.args) ? engine.args.filter((arg) => typeof arg === 'string') : [];
    const parts = narrationPartsOf(argv, options);
    if (parts === null) return run(engine.bin, [...args, ...argv], options);
    const command = piperEngine.narrationCommandOf(engine, parts);
    const runOptions = { ...(isObject(options) ? options : {}) };
    if (typeof command.input === 'string') runOptions.input = command.input;
    return run(command.bin, command.argv, runOptions);
  };
}

// The duration of one media file, in seconds, through `ffprobe` with a fixed argv. Narration records
// the length of every section it produced; nothing is estimated.
function durationProbe(run) {
  return async (file) => {
    const result = await run(
      FFPROBE_BIN,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
      { timeoutMs: PROBE_TIMEOUT_MS },
    );
    if (!isObject(result) || result.error !== null || result.status !== 0) refuse('probe_failed', MESSAGES.probe_failed);
    const seconds = Number.parseFloat(String(result.stdout ?? '').trim());
    if (!Number.isFinite(seconds) || seconds < 0) refuse('probe_failed', MESSAGES.probe_failed);
    return seconds;
  };
}

// Everything one call needs, resolved once per call so a settings change lands on the next call and
// nothing is cached across calls. Every piece is overridable, which is why no suite needs a host.
function wireFor(deps, ctx) {
  const env = isObject(deps.env) ? deps.env : process.env;
  const roots = deps.roots !== undefined ? deps.roots : videoRoots({ ctx, env });
  if (!isObject(roots) || !isNonblankString(roots.workspaceRoot) || !isNonblankString(roots.cacheRoot)) {
    refuse('roots_invalid', MESSAGES.roots_invalid);
  }
  const cache = deps.cache !== undefined ? deps.cache : createCache({ root: roots.cacheRoot });
  const baseRun = typeof deps.run === 'function' ? deps.run : createRunner();
  const run = piperAwareRunner(baseRun, engineResolver(deps, roots, baseRun));
  const readiness = deps.readiness !== undefined
    ? deps.readiness
    : createReadiness({ registry: isObject(ctx) ? ctx.modelRegistry : undefined, installRoot: roots.installRoot, run: baseRun });
  if (!isObject(readiness) || typeof readiness.probe !== 'function') refuse('readiness_invalid', MESSAGES.readiness_invalid);
  const settings = deps.settings === undefined ? readVideoSettings({ pi: deps.pi, ctx, env }) : deps.settings;
  return {
    workspaceRoot: roots.workspaceRoot,
    installRoot: roots.installRoot,
    cache,
    run,
    readiness,
    probe: typeof deps.probe === 'function' ? deps.probe : durationProbe(run),
    settings,
    writeDefault: typeof deps.writeDefault === 'function'
      ? deps.writeDefault
      : (entry) => writeVideoSetting({ ...entry, ctx, env }),
    getKey: typeof deps.getKey === 'function'
      ? deps.getKey
      : (service) => auth.serviceKey(isObject(ctx) ? ctx.modelRegistry : undefined, service),
    fetch: deps.fetch !== undefined ? deps.fetch : globalThis.fetch,
    stockSearch: typeof deps.stockSearch === 'function' ? deps.stockSearch : stock.stockSearch,
    stockFetch: typeof deps.stockFetch === 'function' ? deps.stockFetch : stock.stockFetch,
    narrate: typeof deps.narrate === 'function' ? deps.narrate : narration.narrate,
    musicSearch: typeof deps.musicSearch === 'function' ? deps.musicSearch : music.musicSearch,
    musicFetch: typeof deps.musicFetch === 'function' ? deps.musicFetch : music.musicFetch,
    musicSynthesize: typeof deps.musicSynthesize === 'function' ? deps.musicSynthesize : music.musicSynthesize,
  };
}

// --- the preflight report and the early refusal -------------------------------------------

// `resolve.preflight` reads each option's state SYNCHRONOUSLY, while the readiness probe of this
// slice answers a promise. So one pass asks which options the report needs — answered `unconfigured`,
// resolve walks exactly the options it would otherwise have probed, and validates the section list
// itself — and a second pass answers those with the states the probe really reported. Section
// validation, the stored-first rule, the first-ready rule and the first-run default all stay in
// `resolve.js`; only the asked sections are probed.
async function runPreflight({ sections, wire }) {
  const asked = new Set();
  await preflight({
    sections,
    settings: wire.settings,
    probe: (optionId) => {
      asked.add(optionId);
      return 'unconfigured';
    },
  });
  const states = new Map();
  for (const optionId of asked) states.set(optionId, await wire.readiness.probe(optionId));
  return preflight({
    sections,
    settings: wire.settings,
    probe: (optionId) => (states.has(optionId) ? states.get(optionId) : 'unconfigured'),
    writeDefault: wire.writeDefault,
  });
}

// The section gate every working operation runs first. It answers the option the operation works
// with, and refuses with the preflight remedy of S13 verbatim — one sentence, before anything else
// has happened.
async function gate({ operation, wire }) {
  const section = SECTION_OF[operation];
  const report = await runPreflight({ sections: [section], wire });
  const answer = Array.isArray(report.sections) ? report.sections[0] : undefined;
  if (report.ok !== true) {
    const remedy = isObject(answer) && isNonblankString(answer.remedy) ? answer.remedy : '';
    if (remedy === '') refuse('preflight_unreported', MESSAGES.preflight_unreported);
    refuse('section_not_ready', remedy);
  }
  const option = isObject(answer) && isNonblankString(answer.option) ? answer.option : '';
  const needed = REQUIRED_MUSIC_OPTION[operation];
  if (needed !== undefined && option !== needed) refuse('music_option_mismatch', musicOptionMessage(option, needed));
  return { section, option };
}

// --- the workspace, the names and the manifest ---------------------------------------------

function workspaceFor(wire, slug) {
  return openWorkspace({ root: wire.workspaceRoot, slug });
}

function writableArtifact(name) {
  if (TOOL_WRITTEN_ARTIFACTS.includes(name)) refuse('artifact_tool_written', MESSAGES.artifact_tool_written);
  if (!WRITABLE_ARTIFACTS.includes(name)) refuse('artifact_not_writable', MESSAGES.artifact_not_writable);
  return name;
}

// An image keeps the extension its own URL states, among the ones a still may be, and `.jpg`
// otherwise: a name is one segment and never a guess at bytes this module did not read.
function imageExtension(source) {
  if (!isNonblankString(source)) return '.jpg';
  let pathname;
  try {
    pathname = new URL(source).pathname;
  } catch {
    return '.jpg';
  }
  const extension = path.extname(pathname).toLowerCase();
  return IMAGE_EXTENSIONS.includes(extension) ? extension : '.jpg';
}

// Whether the cached file's own first four bytes are `RIFF`. Nothing is decoded and nothing is
// trusted: this is what decides a `.wav` name over a `.mp3` one.
function startsWithRiff(file) {
  let descriptor = null;
  try {
    descriptor = fs.openSync(file, 'r');
    const head = Buffer.alloc(4);
    const read = fs.readSync(descriptor, head, 0, 4, 0);
    return read === 4 && head.toString('latin1') === RIFF_MAGIC;
  } catch {
    return false;
  } finally {
    if (descriptor !== null) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // A descriptor the OS keeps is the OS's own to close.
      }
    }
  }
}

function assetExtension(entry, cache) {
  if (entry.kind === 'video') return '.mp4';
  if (entry.kind === 'image') return imageExtension(entry.source);
  if (entry.kind === 'audio') return startsWithRiff(cache.resolve(entry.digest)) ? '.wav' : '.mp3';
  return refuse('asset_invalid', MESSAGES.asset_invalid);
}

function assetIdentity(entry) {
  if (isNonblankString(entry.id)) return entry.id.trim();
  if (isNonblankString(entry.digest)) return entry.digest;
  return refuse('asset_invalid', MESSAGES.asset_invalid);
}

// The manifest record of one entry: what this module owns, then the producer's own fields. `path`
// never crosses, so no manifest names the shared cache.
function assetRecord({ id, file, entry }) {
  const record = {
    id,
    kind: entry.kind,
    file,
    digest: entry.digest,
    source: entry.source,
    licence: entry.licence,
  };
  for (const key of Object.keys(entry)) {
    if (RECORDED_ASSET_KEYS.has(key)) continue;
    record[key] = entry[key];
  }
  return record;
}

// What the model is told about one recorded asset: its identity, where it landed, its digest, its
// licence and the facts a later phase reads. No cache path, no producer internals.
function publicAsset(record) {
  const asset = { id: record.id, file: record.file, digest: record.digest };
  if (record.licence !== undefined) asset.licence = record.licence;
  for (const key of ['duration', 'width', 'height']) {
    if (typeof record[key] === 'number' && Number.isFinite(record[key])) asset[key] = record[key];
  }
  return asset;
}

// Every entry is materialized and merged in ONE manifest write: an asset with the same id replaces
// the record it already had (and keeps its name), and a new one is appended after it, so a second
// recording never loses the first. The document is validated by T1's validator before it is written.
function recordAssets({ workspace, cache, entries }) {
  const manifest = workspace.exists('assets') ? workspace.read('assets') : { assets: [] };
  const assets = manifest.assets.map((asset) => ({ ...asset }));
  const recorded = [];
  for (const entry of entries) {
    if (!isObject(entry)) refuse('asset_invalid', MESSAGES.asset_invalid);
    const id = assetIdentity(entry);
    const existing = assets.findIndex((asset) => asset.id === id);
    const position = existing === -1 ? assets.length : existing;
    const extension = assetExtension(entry, cache);
    const name = `${entry.kind}-${String(position + 1).padStart(2, '0')}${extension}`;
    const file = cache.materialize(entry.digest, workspace.assetsDir, name);
    const record = assetRecord({ id, file, entry });
    if (existing === -1) assets.push(record);
    else assets[existing] = record;
    recorded.push(publicAsset(record));
  }
  const document = { assets };
  validateArtifact('assets', document);
  workspace.write('assets', document, { replace: true });
  return recorded;
}

// --- the operations ------------------------------------------------------------------------

function preflightText(report) {
  const lines = [`video_assets · preflight · ${report.ok ? 'ready' : 'not ready'}`];
  for (const entry of report.sections) {
    lines.push(`${entry.section}: ${entry.option === null ? 'no option configured' : entry.option} · ${entry.state}`);
    if (entry.remedy !== null && entry.remedy !== undefined) lines.push(`  ${entry.remedy}`);
  }
  if (report.ok !== true) lines.push('Configure those sections with /video-generation before any plan, script, asset or render.');
  return lines.join('\n');
}

async function performPreflight({ input, wire }) {
  const report = await runPreflight({ sections: input.sections, wire });
  // A report that says "not ready" is information, so this is never an error.
  return {
    content: [{ type: 'text', text: preflightText(report) }],
    details: { ok: report.ok, sections: report.sections },
  };
}

// Every directory of the root whose name is one path segment of the T1 rule, in name order.
function listProductions(root) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return { slugs: [], total: 0 };
  }
  const named = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      validateSlug(entry.name);
    } catch {
      continue;
    }
    named.push(entry.name);
  }
  named.sort();
  return { slugs: named.slice(0, MAX_LISTED_SLUGS), total: named.length };
}

function statusText({ workspaceRoot, listed }) {
  if (listed.total === 0) {
    return `video_assets · status\nNo production yet under ${workspaceRoot}; artifact_write creates the first one.`;
  }
  const lines = [`video_assets · status · ${listed.total} production${listed.total === 1 ? '' : 's'} under ${workspaceRoot}`];
  for (const slug of listed.slugs) lines.push(`- ${slug}`);
  if (listed.total > listed.slugs.length) {
    lines.push(`…and ${listed.total - listed.slugs.length} more; name a slug in \`status\` to see its report.`);
  }
  return lines.join('\n');
}

function resumeText(workspace, report) {
  const lines = [`video_assets · status · ${workspace.slug}`];
  lines.push(report.present.length === 0 ? 'No artifact yet.' : `Present: ${report.present.join(', ')}.`);
  if (report.lastValid !== null) lines.push(`Last valid artifact: ${report.lastValid}.`);
  for (const entry of report.invalid) lines.push(`Invalid: ${entry.message}`);
  lines.push(report.complete ? 'Every artifact is on disk and valid.' : `Next artifact to write: ${report.next}.`);
  return lines.join('\n');
}

function performStatus({ input, wire }) {
  if (input.slug !== undefined && input.slug !== null) {
    const workspace = workspaceFor(wire, input.slug);
    const report = workspace.resume();
    return {
      content: [{ type: 'text', text: resumeText(workspace, report) }],
      details: { slug: workspace.slug, ...report },
    };
  }
  const listed = listProductions(wire.workspaceRoot);
  return {
    content: [{ type: 'text', text: statusText({ workspaceRoot: wire.workspaceRoot, listed }) }],
    details: listed,
  };
}

function performArtifactWrite({ input, wire }) {
  if (input.replace !== undefined && typeof input.replace !== 'boolean') refuse('replace_invalid', MESSAGES.replace_invalid);
  const workspace = workspaceFor(wire, input.slug);
  const name = writableArtifact(input.name);
  const replace = input.replace === true;
  const file = workspace.write(name, input.content, { replace });
  const lines = [
    `video_assets · artifact_write · ${workspace.slug} · ${name}`,
    `saved: ${file}`,
    replace ? `The ${name} artifact replaced the previous one and validates.` : `The ${name} artifact is on disk and validates.`,
  ];
  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    details: { slug: workspace.slug, name, file },
  };
}

function performArtifactRead({ input, wire }) {
  const workspace = workspaceFor(wire, input.slug);
  const name = findArtifact(input.name).name;
  const content = workspace.read(name);
  const text = [
    `video_assets · artifact_read · ${workspace.slug} · ${name}`,
    `read: ${workspace.pathFor(name)}`,
    JSON.stringify(content, null, 2),
  ].join('\n');
  return {
    content: [{ type: 'text', text }],
    details: { slug: workspace.slug, name, content },
  };
}

// One candidate per line, as the object a caller passes straight back to the fetch operation.
function candidateLines(candidates) {
  if (candidates.length === 0) return ['No candidate answered this search.'];
  return candidates.map((candidate, index) => `[${index + 1}] ${JSON.stringify(candidate)}`);
}

function searchText({ operation, section, option, fetchOperation, candidates }) {
  const lines = [`video_assets · ${operation} · ${section}: ${option}`];
  for (const line of candidateLines(candidates)) lines.push(line);
  lines.push(`Pass one of those objects to \`${fetchOperation}\` as \`candidate\`, unchanged.`);
  return lines.join('\n');
}

function recordedText({ operation, section, option, assets }) {
  const lines = [`video_assets · ${operation} · ${section}: ${option}`];
  for (const asset of assets) {
    const facts = [asset.kind];
    if (asset.licence !== undefined) facts.push(asset.licence);
    if (asset.duration !== undefined) facts.push(`${asset.duration} s`);
    if (asset.width !== undefined && asset.height !== undefined) facts.push(`${asset.width}x${asset.height}`);
    lines.push(`- ${asset.id} · ${facts.join(' · ')}`);
    lines.push(`  file: ${asset.file}`);
    lines.push(`  digest: ${asset.digest}`);
  }
  lines.push('assets.json lists these files; keep the licence and the source beside each one.');
  return lines.join('\n');
}

function recordedResult({ operation, section, option, assets }) {
  return {
    content: [{ type: 'text', text: recordedText({ operation, section, option, assets }) }],
    details: { section, option, assets },
  };
}

async function performStockSearch({ input, wire }) {
  const { section, option } = await gate({ operation: 'stock_search', wire });
  // A search writes nothing, but a slug that could not be recorded is refused before a provider is
  // asked for anything.
  workspaceFor(wire, input.slug);
  const candidates = await wire.stockSearch({
    provider: option,
    kind: input.kind,
    query: input.query,
    orientation: input.orientation,
    limit: input.limit,
    getKey: wire.getKey,
    fetch: wire.fetch,
  });
  const listed = Array.isArray(candidates) ? candidates : [];
  const text = searchText({ operation: 'stock_search', section, option, fetchOperation: 'stock_fetch', candidates: listed });
  return {
    content: [{ type: 'text', text }],
    details: { section, option, kind: input.kind, candidates: listed },
  };
}

async function performStockFetch({ input, wire }) {
  const { section, option } = await gate({ operation: 'stock_fetch', wire });
  const workspace = workspaceFor(wire, input.slug);
  const entry = await wire.stockFetch({
    provider: option,
    candidate: input.candidate,
    cache: wire.cache,
    getKey: wire.getKey,
    fetch: wire.fetch,
  });
  const assets = recordAssets({ workspace, cache: wire.cache, entries: [entry] });
  return recordedResult({ operation: 'stock_fetch', section, option, assets });
}

async function performNarrate({ input, wire }) {
  const { section, option } = await gate({ operation: 'narrate', wire });
  const workspace = workspaceFor(wire, input.slug);
  const answer = await wire.narrate({
    provider: option,
    voice: input.voice,
    sections: input.sections,
    sample: input.sample === true,
    cache: wire.cache,
    probe: wire.probe,
    run: wire.run,
    fetch: wire.fetch,
    getKey: wire.getKey,
    installRoot: wire.installRoot,
  });
  const entries = isObject(answer) && Array.isArray(answer.sections) ? answer.sections : [];
  const assets = recordAssets({ workspace, cache: wire.cache, entries });
  const details = {
    section,
    option,
    provider: isObject(answer) ? answer.provider : option,
    voice: isObject(answer) ? answer.voice : input.voice,
    sample: input.sample === true,
    assets,
  };
  return {
    content: [{ type: 'text', text: recordedText({ operation: 'narrate', section, option, assets }) }],
    details,
  };
}

async function performMusicSearch({ input, wire }) {
  const { section, option } = await gate({ operation: 'music_search', wire });
  workspaceFor(wire, input.slug);
  const answer = await wire.musicSearch({
    query: input.query,
    minDuration: input.minDuration,
    maxDuration: input.maxDuration,
    limit: input.limit,
    getKey: wire.getKey,
    fetch: wire.fetch,
  });
  const candidates = isObject(answer) && Array.isArray(answer.candidates) ? answer.candidates : [];
  const text = searchText({ operation: 'music_search', section, option, fetchOperation: 'music_fetch', candidates });
  return {
    content: [{ type: 'text', text }],
    details: { section, option, candidates },
  };
}

async function performMusicFetch({ input, wire }) {
  const { section, option } = await gate({ operation: 'music_fetch', wire });
  const workspace = workspaceFor(wire, input.slug);
  const entry = await wire.musicFetch({ candidate: input.candidate, cache: wire.cache, fetch: wire.fetch });
  const assets = recordAssets({ workspace, cache: wire.cache, entries: [entry] });
  return recordedResult({ operation: 'music_fetch', section, option, assets });
}

async function performMusicSynthesize({ input, wire }) {
  const { section, option } = await gate({ operation: 'music_synthesize', wire });
  const workspace = workspaceFor(wire, input.slug);
  const entry = await wire.musicSynthesize({
    cuts: input.cuts,
    duration: input.duration,
    mood: input.mood,
    tempo: input.tempo,
    seed: input.seed,
    cache: wire.cache,
  });
  const assets = recordAssets({ workspace, cache: wire.cache, entries: [entry] });
  return recordedResult({ operation: 'music_synthesize', section, option, assets });
}

// --- the request and the result ------------------------------------------------------------

// The schema is the contract and this is the validation that runs before any section is probed: a
// parameter this tool does not take is refused — a provider, an engine or an option included —
// instead of quietly dropped, because dropping one would answer a question nobody asked.
function readRequest(params) {
  const input = isObject(params) ? params : {};
  const unknown = Object.keys(input).filter((key) => !ACCEPTED_PARAMETERS.has(key));
  if (unknown.length > 0) return { ok: false, message: MESSAGES.parameter_unknown };
  const operation = input.operation;
  if (typeof operation !== 'string' || !OPERATIONS.includes(operation)) {
    return { ok: false, message: MESSAGES.operation_invalid };
  }
  return { ok: true, operation, input };
}

function failure(message) {
  return { content: [{ type: 'text', text: message }], details: {}, isError: true };
}

// Only this slice's own refusal sentences reach a caller. Anything else is one fixed sentence, so no
// adapter text, URL, key or stack can appear in a result.
function messageOf(error) {
  if (error instanceof WorkspaceError && isNonblankString(error.message)) return error.message;
  return MESSAGES.failed;
}

async function performOperation({ operation, input, wire, ctx }) {
  switch (operation) {
    case 'preflight':
      return performPreflight({ input, wire });
    case 'status':
      return performStatus({ input, wire });
    case 'artifact_write':
      return performArtifactWrite({ input, wire });
    case 'artifact_read':
      return performArtifactRead({ input, wire });
    case 'stock_search':
      return performStockSearch({ input, wire });
    case 'stock_fetch':
      return performStockFetch({ input, wire });
    case 'narrate':
      return performNarrate({ input, wire });
    case 'music_search':
      return performMusicSearch({ input, wire });
    case 'music_fetch':
      return performMusicFetch({ input, wire });
    case 'music_synthesize':
      return performMusicSynthesize({ input, wire });
    default:
      // `readRequest` already refused anything else, so this is the schema and the switch drifting
      // apart — which is a refusal, never a silent success.
      return failure(MESSAGES.operation_invalid);
  }
}

async function executeVideoAssets({ deps, params, ctx }) {
  const request = readRequest(params);
  if (!request.ok) return failure(request.message);
  try {
    const wire = wireFor(deps, ctx);
    return await performOperation({ operation: request.operation, input: request.input, wire, ctx });
  } catch (error) {
    return failure(messageOf(error));
  }
}

function createVideoAssetsTool(deps) {
  const settings = isObject(deps) ? deps : {};
  return {
    name: TOOL_NAME,
    label: TOOL_LABEL,
    description: DESCRIPTION,
    parameters: parametersFor(),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      return executeVideoAssets({ deps: settings, params, ctx });
    },
  };
}

// One call, one tool: no switch, no hook and no second registration.
function registerVideoAssetsTool(pi, deps) {
  if (pi === null || typeof pi !== 'object' || typeof pi.registerTool !== 'function') return false;
  const base = isObject(deps) ? deps : {};
  try {
    // Pi itself is handed on so the settings read can use its own merged view when it offers one.
    pi.registerTool(createVideoAssetsTool({ ...base, pi }));
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  createVideoAssetsTool,
  registerVideoAssetsTool,
};
