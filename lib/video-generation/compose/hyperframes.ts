'use strict';
// T7 (S5 — video-generation): HyperFrames, the OPTIONAL second render engine, reached through npx.
//
// What this module owns: the pinned runtime, the doctor that says whether the runtime is there, the
// workspace the engine is pointed at, the static refusal of a composition the engine may not run, and
// the five-step pipeline that turns that workspace into one video file. It is NOT the base engine:
// `ffmpeg` is (`compose/video.ts`), and this module has no ffmpeg render path at all, so a missing
// runtime can only be refused. That refusal — a structured blocker naming the missing piece — is the
// whole point of S5: nothing here ever switches engine silently.
//
// THE VERSION IS PINNED. `HYPERFRAMES_VERSION` is the one version this package ships against, written
// into a frozen constant so no caller can ask for `latest` and no rerun can pull a different package:
// every child argv names `hyperframes@0.7.17` exactly. The package is reached as `npx --yes
// hyperframes@0.7.17 <step> …`, needing Node >= 22 and ffmpeg, and each child gets a fixed argv array
// and a bounded timeout through the injected `run(bin, argv, { timeoutMs, cwd? })` — the
// `execFile`-shaped seam of invariant 9. `cwd` is optional and only carried when the caller names one:
// the engine's steps select their workspace through the working directory, so `renderHyperframes`
// passes the workspace it just materialized.
//
// `doctor({ run, cwd?, offline? })` asks `node --version`, `ffmpeg -version` and `npx --yes
// hyperframes@0.7.17 doctor --json` and answers `{ ok, node, ffmpeg, hyperframes, blockers }`.
// `offline: true` inserts `--no-install` immediately after `npx` in that ONE argv, so a caller that
// must not reach the network (the `/video-generation` panel, which opens before any answer arrives)
// asks whether the pinned package is already there instead of fetching it; without the flag the argv
// is exactly the one above. `node`
// is the version WITHOUT its leading `v` and its major must be 22 or later; a Node below 22 is refused
// as the `node` piece and npx is not asked at all, because every npx failure on such a host would only
// restate the same cause. Each missing piece is ONE structured blocker `{ piece, sentence }` with a
// fixed sentence naming that piece, in the fixed order node, ffmpeg, npx, hyperframes. A piece is told
// apart from the package by how the child ended: a runner that throws, answers nothing, or answers a
// spawn error (`ENOENT`/`EACCES`) is the binary not being installed; a child that ran and failed is
// the package not being available.
//
// `materializeWorkspace({ directory, html, files, assetsDir, meta })` writes the five things a
// workspace is: `index.html` (the composition, byte for byte), `hyperframes.json`, `meta.json` (the
// caller's metadata) and `package.json`, plus an `assets/` folder holding the files the composition
// may reference. `hyperframes.json` is the engine's OWN project manifest — the schema it validates
// against, the registry a block or component would be fetched from, and the three folder paths of a
// project — and it carries no version of this project's: the pin is the package spec of the `npx`
// call above, the one place a version decides which engine runs, so the manifest can never disagree
// with the engine the child really reaches. Its three paths are the engine's defaults, and a
// workspace of one standalone composition fills only the `assets` one. The four documents are written
// with a STABLE KEY ORDER and no clock, so the same input answers the same bytes: the whole workspace
// is deterministic even though the render is not. Every asset is copied — never linked — from the
// caller's injected `assetsDir`, under ONE path segment, and a source that is missing, is a folder,
// is a link, or resolves outside that directory is refused BEFORE anything is written, so a refusal
// never leaves half a workspace.
//
// The composition HTML is agent-authored and runs in a headless browser, so it is scanned before it is
// written and REFUSED when it reaches outside its own workspace: a `src`, `href`, `srcset`, `url(...)`
// or `@import` whose target starts with `http:`, `https:` or `//` (or `data:` for a script), a `file:`
// URL, a `..` segment, a `<script src>` that is not a relative path under `assets/`, and an HTML larger
// than 1 MiB. The scan is static, one pass over the references in the order they appear, and the FIRST
// offending reference decides the refusal: it errs toward refusing, because a composition that loads
// the network is not a composition that renders reproducibly from this workspace.
//
// `renderHyperframes({ directory, html, files, assetsDir, meta, output, fps, quality, run, probe,
// noContrast })` runs doctor, materialize, `lint --json`, `validate --json` (plus `--no-contrast` only
// when the caller asks), `inspect --json` and `render --output <file> --fps <n> --quality <quality>`,
// and STOPS at the first failing step with `{ ok: false, step, sentence, tail }`, where `step` is one
// of doctor, materialize, lint, validate, inspect, render or probe.
//
// `inspect` is the step that cannot be skipped. `lint` and `validate` read the document and never see
// the rendered page, so a sized box that collapses under a flex or `height: 100%` child passes both
// and shows up only in the frames; `inspect` is the one that looks at the layout over the timeline.
// It clears a composition only on an EXPLICITLY empty finding set — an empty JSON array, or an object
// whose `findings` (or `defects`, or `issues`) array is empty and whose `ok` is not `false` — and
// refuses everything else: a child that failed, an answer that does not parse, a shape this pass does
// not know, and any finding at all. That errs toward refusing on purpose, because the render would
// otherwise be the first place a broken frame appeared.
//
// The tail is the last 2000 characters of that child's stderr with the home directory replaced by
// `~`, so a pasted result carries no home path.
// On success it reads the duration through the injected `probe(file)` — seconds or `{ duration }`, as
// the rest of the compose phase reads one — and answers `{ ok: true, engine, output, duration }`.
// Every result declares `determinism: 'not guaranteed'`, because a browser render is not
// byte-reproducible (S6). `quality` is the closed set `draft | standard | high`, default `standard`,
// exported as `QUALITIES` so a caller refuses with this module's own set instead of a second copy of
// it; `fps` is required, because the frame rate is the caller's timeline and not a guess of this
// module.
//
// Input a caller can only get wrong (quality, fps, output, run, probe) is refused with one fixed
// sentence per code through `WorkspaceError`; the steps of the pipeline are results, not throws, so a
// tool can hand the failure to a model without unwinding.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { MESSAGES, WorkspaceError } = require('../errors.ts');
const { validateSlug } = require('../workspace.ts');

// The engine, PINNED: the one package version this module was written against. Never `latest`, never
// an unpinned name — a rerun must reach the same engine it reached the first time.
const HYPERFRAMES_PACKAGE = 'hyperframes';
const HYPERFRAMES_VERSION = '0.7.17';
const PACKAGE_SPEC = `${HYPERFRAMES_PACKAGE}@${HYPERFRAMES_VERSION}`;
const NPX = 'npx';
// The one flag an offline probe adds: `npx --no-install` reports the package instead of fetching it.
const NO_INSTALL = '--no-install';
const NODE = 'node';
const FFMPEG = 'ffmpeg';

// HyperFrames needs Node 22 or later; the package is reached through npx, which arrives with Node.
const MIN_NODE_MAJOR = 22;

// The quality is a closed set, and `standard` is what a caller who says nothing gets. It is exported
// so a caller refuses against THIS list instead of restating it.
const QUALITIES = Object.freeze(['draft', 'standard', 'high']);
const DEFAULT_QUALITY = 'standard';

// A browser render is not byte-reproducible, and every result says so instead of implying otherwise.
const DETERMINISM = 'not guaranteed';
const ENGINE = 'hyperframes';

// The composition runs in a headless browser from this workspace, so it may not be larger than this.
const MAX_HTML_BYTES = 1024 * 1024;
// The stderr tail a failure carries, and nothing longer.
const MAX_TAIL_CHARS = 2000;

// One bound per child: a version probe, the package's own doctor (which may install the package), the
// two static checks, the layout inspection, and a render. `validate` is a check like `lint`, so it
// carries the same bound; `inspect` renders the page in a browser over samples, so it is bounded like
// a slow check and still far below the render's own limit.
const PROBE_TIMEOUT_MS = 30 * 1000;
const DOCTOR_TIMEOUT_MS = 5 * 60 * 1000;
const LINT_TIMEOUT_MS = 2 * 60 * 1000;
const VALIDATE_TIMEOUT_MS = 2 * 60 * 1000;
const INSPECT_TIMEOUT_MS = 10 * 60 * 1000;
const RENDER_TIMEOUT_MS = 30 * 60 * 1000;

const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;

// ONE fixed sentence per blocker, each naming its own piece. The package sentence names the pinned
// version it asked for, taken from the constant above so the two can never disagree.
const BLOCKER_SENTENCES = Object.freeze({
  node: 'HyperFrames needs Node 22 or later; install Node 22 and run this again.',
  ffmpeg: 'HyperFrames needs ffmpeg; install ffmpeg and run this again.',
  npx: 'HyperFrames needs npx from Node 22 or later; install Node 22 and run this again.',
  hyperframes: `HyperFrames ${HYPERFRAMES_VERSION} is not available through npx; install it and run this again.`,
});

// ONE fixed sentence per refusal, in the style of the workspace's own sentences: no path, no command
// output and no raw value is ever formatted in.
const HYPERFRAMES_MESSAGES = Object.freeze({
  html_invalid: 'The composition HTML must be a non-empty string.',
  html_too_large: 'The composition HTML is larger than 1 MiB, so no workspace was written.',
  html_remote: 'The composition HTML references a remote resource, so no workspace was written.',
  html_file_url: 'The composition HTML references a file: URL, so no workspace was written.',
  html_script:
    'The composition HTML loads a script that is not a relative path under assets/, so no workspace was written.',
  html_parent: 'The composition HTML references a path with a .. segment, so no workspace was written.',
  directory_invalid: 'The workspace directory must be a path to a directory that can be written.',
  name_invalid: 'The asset file name must be one path segment of lowercase letters, digits, dashes and dots.',
  name_duplicate: 'Each asset file name must appear once.',
  files_invalid: 'The assets to copy must be named files with a source.',
  source_invalid: 'The asset sources need the directory they are resolved against.',
  asset_link: 'An asset source that is a link is not copied, so no workspace was written.',
  meta_invalid: 'The composition metadata must be an object.',
  write_failed: 'The workspace file could not be written.',
  runner_invalid: 'HyperFrames needs a runner to call npx.',
  probe_invalid: 'HyperFrames needs a probe that reads a duration.',
  output_invalid: 'The render output must be a file path.',
  fps_invalid: 'The render frame rate must be a positive whole number.',
  quality_invalid: 'The render quality must be draft, standard or high.',
  lint_refused: 'HyperFrames lint refused the composition.',
  validate_refused: 'HyperFrames validate refused the composition.',
  inspect_refused: 'HyperFrames inspect did not clear the composition layout, so no video was rendered.',
  render_failed: 'HyperFrames render did not produce the video.',
  probe_failed: 'The rendered video duration could not be read.',
});

// The fixed documents of a workspace, and the reason each one is there.
const PACKAGE_JSON = Object.freeze({
  name: 'video-composition',
  private: true,
  version: '1.0.0',
});

// The project manifest the engine's own `init` writes: the schema it validates against, the registry a
// block or component would be fetched from, and the three folder paths of a project. Every value is a
// fixed string, so two materializations answer the same bytes, and NO version of ours is here: the pin
// is `PACKAGE_SPEC` above, which is the only thing that decides which engine the child runs, so this
// document cannot drift away from it. The three paths are the engine's defaults; a workspace of one
// standalone composition fills only `assets`.
const HYPERFRAMES_SCHEMA = 'https://hyperframes.heygen.com/schema/hyperframes.json';
const HYPERFRAMES_REGISTRY = 'https://raw.githubusercontent.com/heygen-com/hyperframes/main/registry';
const HYPERFRAMES_JSON = Object.freeze({
  $schema: HYPERFRAMES_SCHEMA,
  registry: HYPERFRAMES_REGISTRY,
  paths: Object.freeze({
    blocks: 'compositions',
    components: 'compositions/components',
    assets: 'assets',
  }),
});

function refuse(code) {
  return new WorkspaceError(code, HYPERFRAMES_MESSAGES[code]);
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

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function unlinkQuiet(file) {
  try {
    fs.unlinkSync(file);
  } catch {
    // A file that is already gone needs no second removal.
  }
}

// The one child call of the doctor probes. A child that throws, answers nothing, or ends with a status
// other than 0 is a piece that is not there; `outcome` is `null` then, and never an exception.
async function probeChild(run, bin, argv, timeoutMs, cwd) {
  const options = cwd === undefined ? { timeoutMs } : { timeoutMs, cwd };
  let outcome;
  try {
    outcome = await run(bin, argv, options);
  } catch {
    return null;
  }
  const error = outcome && typeof outcome === 'object' ? outcome.error : undefined;
  if (!outcome || typeof outcome !== 'object' || outcome.status !== 0) return null;
  if (error !== null && error !== undefined) return null;
  return outcome;
}

// Whether the child could not be STARTED at all, which is what tells the binary `npx` apart from the
// package it was asked to run.
function couldNotStart(raw) {
  if (!raw || typeof raw !== 'object') return true;
  const error = raw.error;
  if (error === null || error === undefined) return false;
  if (typeof error === 'object' && (error.code === 'ENOENT' || error.code === 'EACCES')) return true;
  return raw.status === null || raw.status === undefined;
}

// The doctor's own argv: the pinned package and its `--json` flag, preceded by `--no-install` when
// the caller asked for a probe that may not fetch. Nothing else about the argv changes.
async function askDoctor(run, timeoutMs, cwd, offline) {
  const options = cwd === undefined ? { timeoutMs } : { timeoutMs, cwd };
  const argv = offline === true ? [NO_INSTALL, ...npxArgv('doctor', ['--json'])] : npxArgv('doctor', ['--json']);
  try {
    const outcome = await run(NPX, argv, options);
    return { thrown: false, outcome };
  } catch {
    return { thrown: true, outcome: null };
  }
}

function childSucceeded(outcome) {
  if (!outcome || typeof outcome !== 'object') return false;
  if (outcome.status !== 0) return false;
  const error = outcome.error;
  return error === null || error === undefined;
}

function parseNodeVersion(stdout) {
  const match = /v?([0-9]+)\.([0-9]+)\.([0-9]+)/.exec(typeof stdout === 'string' ? stdout : '');
  return match === null ? null : `${match[1]}.${match[2]}.${match[3]}`;
}

function parseFfmpegVersion(stdout) {
  const match = /ffmpeg version (\S+)/.exec(typeof stdout === 'string' ? stdout : '');
  return match === null ? null : match[1];
}

// The version the package reports about itself, when its own doctor answers JSON.
function parseReportedVersion(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(typeof stdout === 'string' ? stdout : '');
  } catch {
    return null;
  }
  return isObject(parsed) && typeof parsed.version === 'string' ? parsed.version : null;
}

function blocker(piece) {
  return Object.freeze({ piece, sentence: BLOCKER_SENTENCES[piece] });
}

// What one piece of the runtime answered: whether it is usable, and the version it named — the
// version is reported even when it is too old, because "Node 20" is the remedy a human needs.
function pieceState(ok, version) {
  return Object.freeze({ ok, version: version === undefined ? null : version });
}

/**
 * Whether this host can run the pinned engine. `run(bin, argv, {timeoutMs, cwd?})` is the only way a
 * child is reached, and `cwd` is the optional working directory every call then carries.
 */
type DoctorSeam = { run?: (bin: string, argv: string[], options?: any) => Promise<any>; cwd?: any; offline?: any };

async function doctor({ run, cwd, offline }: DoctorSeam = {}) {
  if (typeof run !== 'function') throw refuse('runner_invalid');
  const workdir = isNonblankString(cwd) ? path.resolve(cwd) : undefined;

  const nodeOutcome = await probeChild(run, NODE, ['--version'], PROBE_TIMEOUT_MS, workdir);
  const nodeVersion = nodeOutcome === null ? null : parseNodeVersion(nodeOutcome.stdout);
  const nodeMajor = nodeVersion === null ? null : Number(nodeVersion.split('.')[0]);
  const nodeOk = nodeMajor !== null && nodeMajor >= MIN_NODE_MAJOR;

  const ffmpegOutcome = await probeChild(run, FFMPEG, ['-version'], PROBE_TIMEOUT_MS, workdir);
  const ffmpegOk = ffmpegOutcome !== null;

  // A host below Node 22 cannot run the package at all, so npx is not asked: its failure would only
  // restate the Node blocker. Nothing is claimed about the package in that case.
  let hyperframesOk = false;
  let hyperframesVersion = null;
  let npxMissing = false;
  let packageMissing = false;
  if (nodeOk) {
    const asked = await askDoctor(run, DOCTOR_TIMEOUT_MS, workdir, offline === true);
    if (asked.thrown || couldNotStart(asked.outcome)) npxMissing = true;
    else if (!childSucceeded(asked.outcome)) packageMissing = true;
    else {
      hyperframesOk = true;
      hyperframesVersion = parseReportedVersion(asked.outcome.stdout);
    }
  }

  const blockers = [];
  if (!nodeOk) blockers.push(blocker('node'));
  if (!ffmpegOk) blockers.push(blocker('ffmpeg'));
  if (npxMissing) blockers.push(blocker('npx'));
  if (packageMissing) blockers.push(blocker('hyperframes'));

  return Object.freeze({
    ok: blockers.length === 0,
    node: pieceState(nodeOk, nodeVersion),
    ffmpeg: pieceState(ffmpegOk, ffmpegOutcome === null ? null : parseFfmpegVersion(ffmpegOutcome.stdout)),
    hyperframes: pieceState(hyperframesOk, hyperframesVersion),
    blockers: Object.freeze(blockers),
  });
}

// ---------------------------------------------------------------------------------------------
// The static refusal of a composition the engine may not run.
// ---------------------------------------------------------------------------------------------

// `src`, `href` and `srcset` attribute values, in any quoting style. The lookbehind keeps a
// `data-src` and an `xlink:href` out of the scan: only a bare attribute name is a reference the
// browser loads on its own.
const ATTRIBUTE_PATTERN = String.raw`(?<![\w:-])(src|href|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'\x60]+))`;
// A CSS `url(...)`, with or without quotes.
const URL_PATTERN = String.raw`(?<![\w-])url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)`;
// An `@import "…"`; the `@import url(…)` form is the URL pattern's own case.
const IMPORT_PATTERN = String.raw`@import\s+(?:"([^"]*)"|'([^']*)')`;

const SCRIPT_TAG = /^<script\b/i;

// Every reference of the composition, in the order it appears, with whether it is a script source.
function referencesOf(html) {
  const found = [];

  const attributes = new RegExp(ATTRIBUTE_PATTERN, 'gi');
  for (let match = attributes.exec(html); match !== null; match = attributes.exec(html)) {
    const name = match[1].toLowerCase();
    const raw = match[2] ?? match[3] ?? match[4] ?? '';
    const isScript = SCRIPT_TAG.test(html.slice(Math.max(0, html.lastIndexOf('<', match.index)), match.index));
    if (name === 'srcset') {
      // A srcset is a comma-separated candidate list; each candidate is a URL plus an optional
      // descriptor, so the URL is the first token of each.
      for (const candidate of raw.split(',')) {
        const target = candidate.trim().split(/\s+/)[0] ?? '';
        found.push({ index: match.index, target, isScript: false });
      }
    } else {
      found.push({ index: match.index, target: raw.trim(), isScript });
    }
  }

  const urls = new RegExp(URL_PATTERN, 'gi');
  for (let match = urls.exec(html); match !== null; match = urls.exec(html)) {
    found.push({ index: match.index, target: (match[1] ?? match[2] ?? match[3] ?? '').trim(), isScript: false });
  }

  const imports = new RegExp(IMPORT_PATTERN, 'gi');
  for (let match = imports.exec(html); match !== null; match = imports.exec(html)) {
    found.push({ index: match.index, target: (match[1] ?? match[2] ?? '').trim(), isScript: false });
  }

  found.sort((left, right) => left.index - right.index);
  return found;
}

// A script may only be loaded from this workspace's own `assets/` folder, as a relative path.
function isAssetsRelative(target) {
  const prefix = 'assets/';
  if (!target.startsWith(prefix)) return false;
  const rest = target.slice(prefix.length);
  if (rest === '' || /^[/\\]/.test(rest)) return false;
  return rest.split(/[\\/]/).every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

// The refusal ONE reference earns, or `null`. The order is the order the sentences state: a remote
// target, then a `data:` script, then a `file:` URL, then a script outside assets/, then a `..`.
function refusalOf(reference) {
  const target = reference.target;
  if (target === '') return null;
  if (/^(?:https?:)?\/\//i.test(target)) return 'html_remote';
  if (reference.isScript && /^data:/i.test(target)) return 'html_remote';
  if (/^file:/i.test(target)) return 'html_file_url';
  if (reference.isScript && !isAssetsRelative(target)) return 'html_script';
  if (target.split(/[\\/]/).includes('..')) return 'html_parent';
  return null;
}

// The composition is refused BEFORE anything is written, so a workspace never holds an HTML the
// engine would reach the network with.
function checkHtml(html) {
  if (!isNonblankString(html)) throw refuse('html_invalid');
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) throw refuse('html_too_large');
  for (const reference of referencesOf(html)) {
    const code = refusalOf(reference);
    if (code !== null) throw refuse(code);
  }
  return html;
}

// ---------------------------------------------------------------------------------------------
// The workspace.
// ---------------------------------------------------------------------------------------------

// A key order that does not depend on the caller's insertion order, applied all the way down, so the
// same metadata always answers the same bytes.
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (isObject(value)) {
    const sorted = {};
    for (const key of Object.keys(value).sort()) sorted[key] = ordered(value[key]);
    return sorted;
  }
  return value;
}

function stableJson(value) {
  return `${JSON.stringify(ordered(value), null, 2)}\n`;
}

function temporaryPath(directory, name) {
  return path.join(directory, `.${name}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
}

// Every document is written through a same-directory temporary file and renamed into place: the
// destination is a regular file this module wrote, never a link it followed.
function writeFileAtomic(directory, name, text) {
  const temporary = temporaryPath(directory, name);
  try {
    fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: FILE_MODE, flag: 'wx' });
    fs.renameSync(temporary, path.join(directory, name));
  } catch {
    unlinkQuiet(temporary);
    throw refuse('write_failed');
  }
}

// One asset, copied — never linked — into the workspace's `assets/` folder.
function copyFileAtomic(source, destination) {
  const temporary = temporaryPath(path.dirname(destination), path.basename(destination));
  try {
    fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(temporary, FILE_MODE);
    fs.renameSync(temporary, destination);
  } catch {
    unlinkQuiet(temporary);
    throw refuse('write_failed');
  }
}

function checkedDirectory(directory) {
  if (!isNonblankString(directory) || directory.includes('\u0000')) throw refuse('directory_invalid');
  return path.resolve(directory);
}

function checkedFileName(name) {
  if (!isNonblankString(name)) throw refuse('files_invalid');
  try {
    return validateSlug(name);
  } catch {
    throw refuse('name_invalid');
  }
}

// One source of the copy, resolved through its REAL path inside the injected assets directory, so a
// file named by a path that climbs out — or by a link that points out — is refused instead of copied.
function sourcePath(assetsDir, from) {
  if (!isNonblankString(assetsDir)) throw refuse('source_invalid');
  if (!isNonblankString(from) || from.includes('\u0000')) throw refuse('files_invalid');
  const base = path.resolve(assetsDir);
  const target = path.resolve(base, from);
  if (!inside(base, target) || target === base) {
    throw new WorkspaceError('asset_outside', MESSAGES.asset_outside);
  }

  let stats;
  try {
    stats = fs.lstatSync(target);
  } catch {
    throw new WorkspaceError('asset_missing', MESSAGES.asset_missing);
  }
  // A link is refused even when it points inside: the copy is of a file this workspace holds.
  if (stats.isSymbolicLink()) throw refuse('asset_link');
  if (!stats.isFile()) throw new WorkspaceError('asset_missing', MESSAGES.asset_missing);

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
  return targetReal;
}

// The named assets, checked in full before a byte is written: the name is one segment and appears
// once, and every source exists inside the caller's assets directory.
function readFiles(files, assetsDir) {
  if (files === undefined || files === null) return [];
  if (!Array.isArray(files)) throw refuse('files_invalid');
  const seen = new Set();
  return files.map((entry) => {
    if (!isObject(entry)) throw refuse('files_invalid');
    const name = checkedFileName(entry.name);
    if (!isNonblankString(entry.from)) throw refuse('files_invalid');
    if (seen.has(name)) throw refuse('name_duplicate');
    seen.add(name);
    return { name, source: sourcePath(assetsDir, entry.from) };
  });
}

/**
 * Materialize the workspace the engine runs in: `index.html`, `hyperframes.json`, `meta.json`,
 * `package.json` and the copied `assets/`. `assetsDir` is the directory `files[].from` is resolved
 * against, and is required when files are named. Deterministic: no clock, a stable key order.
 */
type WorkspaceInput = {
  directory?: any;
  html?: any;
  meta?: any;
  files?: any;
  assetsDir?: any;
};

function materializeWorkspace(input: WorkspaceInput = {}) {
  const options: WorkspaceInput = isObject(input) ? input : {};
  const directory = checkedDirectory(options.directory);
  const html = checkHtml(options.html);
  const meta = options.meta === undefined || options.meta === null ? {} : options.meta;
  if (!isObject(meta)) throw refuse('meta_invalid');
  const files = readFiles(options.files, options.assetsDir);
  const assetsDirectory = path.join(directory, 'assets');

  try {
    fs.mkdirSync(directory, { recursive: true, mode: DIRECTORY_MODE });
    fs.mkdirSync(assetsDirectory, { recursive: true, mode: DIRECTORY_MODE });
  } catch {
    throw refuse('directory_invalid');
  }
  let written;
  try {
    written = fs.statSync(directory);
  } catch {
    throw refuse('directory_invalid');
  }
  if (!written.isDirectory()) throw refuse('directory_invalid');

  writeFileAtomic(directory, 'index.html', html);
  writeFileAtomic(directory, 'hyperframes.json', stableJson(HYPERFRAMES_JSON));
  writeFileAtomic(directory, 'meta.json', stableJson(meta));
  writeFileAtomic(directory, 'package.json', stableJson(PACKAGE_JSON));
  for (const file of files) copyFileAtomic(file.source, path.join(assetsDirectory, file.name));

  return Object.freeze({
    directory,
    assetsDir: assetsDirectory,
    assets: Object.freeze(files.map((file) => file.name)),
  });
}

// ---------------------------------------------------------------------------------------------
// The pipeline.
// ---------------------------------------------------------------------------------------------

// The one place an engine argv is built: the pinned package, one step, and that step's own flags.
function npxArgv(step, rest) {
  return ['--yes', PACKAGE_SPEC, step, ...rest];
}

// The stderr tail a failure carries: bounded, and with the home directory replaced so a pasted result
// cannot carry a home path off the host.
function boundedTail(stderr) {
  if (typeof stderr !== 'string' || stderr === '') return '';
  let text = stderr;
  const home = os.homedir();
  if (typeof home === 'string' && home.length > 1) text = text.split(home).join('~');
  return text.slice(-MAX_TAIL_CHARS);
}

function failed(step, sentence, tail, extra?) {
  return Object.freeze({
    ok: false,
    step,
    sentence,
    tail: boundedTail(tail),
    determinism: DETERMINISM,
    ...(extra === undefined ? {} : extra),
  });
}

// One engine step: the fixed argv, the bound, the workspace as the working directory, exactly once.
function stepFailed(outcome) {
  if (!outcome || typeof outcome !== 'object') return true;
  return !childSucceeded(outcome);
}

async function runStep(run, argv, cwd, timeoutMs) {
  try {
    return await run(NPX, argv, { timeoutMs, cwd });
  } catch {
    return null;
  }
}

function readDuration(probe, file) {
  return probe(file);
}

// The keys a layout report can carry its finding set under.
const FINDING_KEYS = Object.freeze(['findings', 'defects', 'issues']);

// The finding set `inspect --json` answered, or `null` when the answer is not a shape this pass can
// read. The caller refuses on `null` exactly as it does on a non-empty set: `lint` and `validate` do
// not see the layout, so an unreadable answer is one more reason to stop, never a reason to continue.
function inspectFindings(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(typeof stdout === 'string' ? stdout : '');
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) return parsed;
  if (!isObject(parsed)) return null;
  if (parsed.ok === false) return null;
  for (const key of FINDING_KEYS) {
    if (Array.isArray(parsed[key])) return parsed[key];
  }
  return null;
}

/**
 * Render one composition with HyperFrames, or refuse with the step that stopped and the reason. The
 * engine is never swapped for ffmpeg: a runtime that is not there is a doctor blocker, and nothing else
 * in this module renders a video.
 */
type RenderInput = WorkspaceInput & {
  quality?: any;
  fps?: any;
  output?: any;
  run?: (bin: string, argv: string[], options?: any) => Promise<any>;
  probe?: (file: string) => Promise<any>;
  noContrast?: any;
};

async function renderHyperframes(input: RenderInput = {}) {
  const options: RenderInput = isObject(input) ? input : {};
  const quality = options.quality === undefined ? DEFAULT_QUALITY : options.quality;
  if (!QUALITIES.includes(quality)) throw refuse('quality_invalid');
  if (!Number.isSafeInteger(options.fps) || options.fps <= 0) throw refuse('fps_invalid');
  if (!isNonblankString(options.output)) throw refuse('output_invalid');
  if (typeof options.run !== 'function') throw refuse('runner_invalid');
  if (typeof options.probe !== 'function') throw refuse('probe_invalid');
  const directory = checkedDirectory(options.directory);
  const output = path.resolve(options.output);
  const noContrast = options.noContrast === true;

  const health = await doctor({ run: options.run });
  if (!health.ok) return failed('doctor', health.blockers[0].sentence, '', { blockers: health.blockers });

  try {
    materializeWorkspace({
      directory,
      html: options.html,
      files: options.files,
      assetsDir: options.assetsDir,
      meta: options.meta,
    });
  } catch (error) {
    // Every refusal of the workspace is one of this slice's fixed sentences: it is the step's result,
    // not a crash, because the HTML is authored by a model and may reach the network by mistake.
    if (!(error instanceof WorkspaceError)) throw error;
    return failed('materialize', error.message, '');
  }

  const lint = await runStep(options.run, npxArgv('lint', ['--json']), directory, LINT_TIMEOUT_MS);
  if (stepFailed(lint)) return failed('lint', HYPERFRAMES_MESSAGES.lint_refused, lint && lint.stderr);

  const validateFlags = noContrast ? ['--json', '--no-contrast'] : ['--json'];
  const validate = await runStep(
    options.run,
    npxArgv('validate', validateFlags),
    directory,
    VALIDATE_TIMEOUT_MS,
  );
  if (stepFailed(validate)) {
    return failed('validate', HYPERFRAMES_MESSAGES.validate_refused, validate && validate.stderr);
  }

  const inspect = await runStep(options.run, npxArgv('inspect', ['--json']), directory, INSPECT_TIMEOUT_MS);
  if (stepFailed(inspect)) {
    return failed('inspect', HYPERFRAMES_MESSAGES.inspect_refused, inspect && inspect.stderr);
  }
  const findings = inspectFindings(inspect && inspect.stdout);
  if (findings === null || findings.length > 0) {
    return failed('inspect', HYPERFRAMES_MESSAGES.inspect_refused, inspect && inspect.stderr);
  }

  const render = await runStep(
    options.run,
    npxArgv('render', ['--output', output, '--fps', String(options.fps), '--quality', quality]),
    directory,
    RENDER_TIMEOUT_MS,
  );
  if (stepFailed(render)) return failed('render', HYPERFRAMES_MESSAGES.render_failed, render && render.stderr);

  let answer;
  try {
    answer = await readDuration(options.probe, output);
  } catch {
    answer = undefined;
  }
  const duration = isObject(answer) ? answer.duration : answer;
  if (!isNumber(duration)) return failed('probe', HYPERFRAMES_MESSAGES.probe_failed, '');

  return Object.freeze({
    ok: true,
    engine: ENGINE,
    determinism: DETERMINISM,
    output,
    duration,
  });
}

module.exports = {
  HYPERFRAMES_VERSION,
  QUALITIES,
  doctor,
  materializeWorkspace,
  renderHyperframes,
};
