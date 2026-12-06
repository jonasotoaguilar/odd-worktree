'use strict';
// S6 (video-providers-local): the one way a file of the person's OWN enters a production.
//
// Until this module every file entered through `stock_fetch`, `narrate` or `music_fetch`, and none
// of them takes a caller path, so a still or a clip the person made elsewhere could not be used.
// This module takes ONE path and answers what the assets tool records: the file's own name (the last
// path segment, never the directory it came from), its size, its kind and the numbers ffprobe read.
//
// Everything is refused BEFORE the file is copied: no path, a path that is not there, a path that is
// not a regular file (a directory, a device, a socket, a FIFO) or a link that does not lead to one, a
// file this process may not read, a file past the one-import bound, and a file whose probe finds no
// image and no video stream. Each refusal is ONE fixed sentence and names no path of the person.
//
// The file is untrusted DATA. It is never executed and nothing it carries is read as text: the codec
// name only classifies it, the numbers are re-checked as positive finite values, and the name a
// record keeps is the last path segment with control characters removed and its length bounded.
//
// The path is resolved to an ABSOLUTE path before the probe sees it, so a name beginning with `-`
// can never be read as an option of the child. The probe is invariant 9's seam: a binary plus an
// argument array plus a bound, never a shell string.

const fs = require('node:fs');
const path = require('node:path');

const { PROFILES } = require('./compose/profiles.ts');
const { WorkspaceError } = require('./errors.ts');

// The source name one supplied asset records. It is not a URL, a provider or a licence: the file is
// the person's own, so the record claims nothing about where it may be used.
const SUPPLIED_SOURCE = 'supplied';
const FFPROBE_BIN = 'ffprobe';
// The bound of the one metadata read, the same bound the composer's probe carries.
const PROBE_TIMEOUT_MS = 30_000;
// The bound of ONE import: the one a stock download is bounded by (`stock.ts` DEFAULT_MAX_BYTES), a
// stock clip of a couple of minutes.
const MAX_FILE_BYTES = 64 * 1024 * 1024;
// The most of a file name a record keeps, so a pathological name cannot bloat a manifest.
const MAX_NAME_CHARS = 120;
const PROBE_ENTRIES = 'stream=codec_type,codec_name,width,height:format=duration';
// The codecs ffprobe reports for a still: it describes a picture as a one-frame video stream, so the
// codec name is what tells a still from footage.
const IMAGE_CODECS = Object.freeze(new Set([
  'png',
  'mjpeg',
  'gif',
  'bmp',
  'webp',
  'tiff',
  'targa',
  'exr',
  'jpeg2000',
  'jpegls',
  'qoi',
  'avif',
]));
// The extensions the copied file keeps, per kind. Anything else falls back to the kind's default,
// because the name of the copy is ours and says nothing the bytes do not.
const EXTENSIONS = Object.freeze({
  image: Object.freeze(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.avif']),
  video: Object.freeze(['.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi']),
});
const FALLBACK_EXTENSION = Object.freeze({ image: '.jpg', video: '.mp4' });

// ONE fixed sentence per code. No path, no child output and no caller string is ever formatted in.
const MESSAGES = Object.freeze({
  path_required: 'video_assets `file_import` needs `path`: the path of one file of your own, and nothing was imported.',
  file_missing: 'That path does not exist, so nothing was imported.',
  file_not_regular: 'That path is not a regular file, so nothing was imported.',
  link_not_file: 'That link does not lead to a regular file, so nothing was imported.',
  file_unreadable: 'That file could not be read, so nothing was imported.',
  file_too_large: 'That file is larger than the 64 MiB bound of one import, so nothing was imported.',
  file_unsupported: 'That file is neither an image nor a video that ffprobe can read, so nothing was imported.',
  asset_invalid: 'A supplied file is an image or a video, and nothing else.',
  runner_invalid: 'An import needs a runner to read the file with ffprobe.',
});

function refuse(code) {
  return new WorkspaceError(code, MESSAGES[code]);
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

// The absolute path of the file the person named. `path.resolve` answers an absolute path for every
// input, so the probe is only ever handed a path and can never read one as an option.
function absoluteOf(file, base) {
  const directory = isNonblankString(base) ? base : process.cwd();
  return path.resolve(directory, file);
}

function refusalOf(error) {
  const code = isObject(error) ? error.code : undefined;
  if (code === 'EACCES' || code === 'EPERM') return refuse('file_unreadable');
  return refuse('file_missing');
}

// The stats of the file itself, through any LINK the person named: a link to a regular file is
// followed, and a link to anything else (or a broken one) is refused as a link.
function checkedStats(file) {
  let link;
  try {
    link = fs.lstatSync(file);
  } catch (error) {
    throw refusalOf(error);
  }
  let target;
  try {
    target = fs.statSync(file);
  } catch {
    // The name is there — the link was read — and what it points at cannot be, so it is not a file.
    throw refuse(link.isSymbolicLink() ? 'link_not_file' : 'file_missing');
  }
  if (link.isSymbolicLink() && !target.isFile()) throw refuse('link_not_file');
  if (!target.isFile()) throw refuse('file_not_regular');
  return target;
}

// Whether this process may read the bytes, checked before anything is copied: an unreadable file is
// refused here instead of failing halfway through the copy.
function assertReadable(file) {
  let descriptor;
  try {
    descriptor = fs.openSync(file, 'r');
  } catch {
    throw refuse('file_unreadable');
  }
  try {
    fs.closeSync(descriptor);
  } catch {
    // A descriptor the OS already released needs no second release.
  }
}

// The one video stream the probe reported, or a refusal: a file with none is neither a still nor a
// clip this slice can use. The answer is the raw object; nothing in it is trusted beyond the three
// fields read below.
function videoStreamOf(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(typeof stdout === 'string' ? stdout : '');
  } catch {
    throw refuse('file_unsupported');
  }
  const streams = isObject(parsed) && Array.isArray(parsed.streams) ? parsed.streams : [];
  const stream = streams.find((entry) => isObject(entry) && entry.codec_type === 'video');
  if (stream === undefined) throw refuse('file_unsupported');
  return { stream, format: isObject(parsed.format) ? parsed.format : {} };
}

function durationOf(format) {
  const raw = format.duration;
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
  const seconds = Number.parseFloat(String(raw));
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

// What one file is, from ffprobe: its kind, its picture size when the stream reports one, and its
// duration when the format reports a finite one. A still reports neither a duration nor a size it
// does not have, so a field nobody measured is ABSENT rather than zero.
function probedOf({ stream, format }) {
  const codec = typeof stream.codec_name === 'string' ? stream.codec_name.toLowerCase() : '';
  const probed: { kind: string; width?: number; height?: number; duration?: number } = { kind: IMAGE_CODECS.has(codec) ? 'image' : 'video' };
  if (isPositiveInteger(stream.width)) probed.width = stream.width;
  if (isPositiveInteger(stream.height)) probed.height = stream.height;
  const duration = durationOf(format);
  if (duration !== undefined) probed.duration = duration;
  return probed;
}

async function probeFile({ file, run }) {
  if (typeof run !== 'function') throw refuse('runner_invalid');
  let result;
  try {
    result = await run(
      FFPROBE_BIN,
      ['-v', 'error', '-show_entries', PROBE_ENTRIES, '-of', 'json', file],
      { timeoutMs: PROBE_TIMEOUT_MS },
    );
  } catch {
    throw refuse('file_unsupported');
  }
  const failed = !isObject(result) || result.status !== 0 || (result.error !== null && result.error !== undefined);
  if (failed) throw refuse('file_unsupported');
  return probedOf(videoStreamOf(result.stdout));
}

// The name a record keeps: the LAST path segment, with control characters removed and its length
// bounded. The directory of the person never crosses into an entry, an answer or a manifest.
function suppliedNameOf(file) {
  const base = path.basename(file).replace(/[\u0000-\u001f\u007f]/g, '');
  const bounded = base.slice(0, MAX_NAME_CHARS);
  return bounded === '' ? 'file' : bounded;
}

// The extension the copy keeps for one kind: the person's own when it is one of the kind's, and the
// kind's default otherwise, lowercased so the asset name stays inside one path segment.
function extensionFor(kind, name) {
  const accepted = EXTENSIONS[kind];
  if (accepted === undefined) throw new WorkspaceError('asset_invalid', MESSAGES.asset_invalid);
  const extension = isNonblankString(name) ? path.extname(name).toLowerCase() : '';
  if (accepted.includes(extension)) return extension;
  return FALLBACK_EXTENSION[kind];
}

// --- the fit against the frame the production targets -------------------------------------

// The frame a production targets, from the platform its `plan` artifact names and the ONE shape table
// `lib` already holds: `compose/profiles.ts` carries the sizes the render itself encodes. A platform
// that table does not name has no frame here — this module never invents one.
function frameFor(platform) {
  if (typeof platform !== 'string' || !Object.prototype.hasOwnProperty.call(PROFILES, platform)) return null;
  const profile = PROFILES[platform];
  return { width: profile.width, height: profile.height };
}

// Whether the picture the probe measured will look sharp in that frame, as ONE verdict:
//   `fits`        both sides reach the frame's, so the render only scales it down, if at all;
//   `upscaled`    the render ENLARGES it, with the factor to the nearest tenth so the person reads
//                 how soft it will be. The render fits a picture INSIDE the frame
//                 (`force_original_aspect_ratio=decrease`), so the enlargement is the SMALLER of
//                 the two ratios: a portrait picture taller than the frame is shrunk, not enlarged.
//                 When the shape also differs the verdict carries `padded: true`;
//   `padded`      nothing is enlarged and the shape differs, so the render pads rather than crops;
//   `not checked` nothing to compare: no frame, or no picture size the probe reported.
// The compose chain is what gives these names their meaning: it scales the picture DOWN into the
// frame, pads the remainder, and doubles it once more before a still motion.
function fitOf({ width, height, platform }: { width?: any; height?: any; platform?: any } = {}) {
  const frame = frameFor(platform);
  if (frame === null || !isPositiveInteger(width) || !isPositiveInteger(height)) return { state: 'not_checked' };
  // The shapes are compared by cross-multiplication of two integers, so no rounding can call two
  // different shapes equal.
  const padded = frame.width * height !== frame.height * width;
  // The scale the render applies: the picture fits inside the frame, so the smaller ratio wins. A
  // factor that rounds to 1.0 is a picture that already reaches the frame, not an enlargement.
  const factor = Math.round(Math.min(frame.width / width, frame.height / height) * 10) / 10;
  if (factor > 1) return padded ? { state: 'upscaled', frame, factor, padded } : { state: 'upscaled', frame, factor };
  return padded ? { state: 'padded', frame } : { state: 'fits', frame };
}

// What `file_import` hands the assets tool: the source name, the file to copy, its name, its size and
// everything the probe measured. No digest yet — the copy is what gets digested — and no licence,
// author or provider, because none was asked and none is claimed.
async function inspectFile({ file, base, run }: { file?: any; base?: any; run?: (...args: any[]) => any } = {}) {
  if (!isNonblankString(file) || file.includes('\u0000')) throw refuse('path_required');
  const absolute = absoluteOf(file, base);
  const stats = checkedStats(absolute);
  assertReadable(absolute);
  if (stats.size > MAX_FILE_BYTES) throw refuse('file_too_large');
  const probed = await probeFile({ file: absolute, run });
  const entry = {
    source: SUPPLIED_SOURCE,
    path: absolute,
    name: suppliedNameOf(absolute),
    size: stats.size,
    kind: probed.kind,
  };
  for (const key of ['width', 'height', 'duration']) {
    if (probed[key] !== undefined) entry[key] = probed[key];
  }
  return entry;
}

module.exports = {
  SUPPLIED_SOURCE,
  extensionFor,
  fitOf,
  inspectFile,
};
