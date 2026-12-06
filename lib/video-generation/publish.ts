'use strict';
// T22 (S12, S13, S26 — video-providers-local): the publication stage, the LAST phase of a production.
//
// A video has a purpose and a target, and the target may be more than one. What changes from one
// target to the next is asked at the plan phase and recorded in the `publish` artifact; this module
// turns that artifact plus the finished render into the folders a person actually posts from. It
// NEVER uploads, never schedules, never measures an audience and never deletes the render: the file
// the person gets is the one this module copied, and posting it stays theirs to do.
//
// The target table below is DATA and fixes only what this package can defend:
//
//   - the SHAPES it takes, among the four profiles `compose/profiles.ts` composes. Nothing is
//     cropped, re-framed or letterboxed here, so a target whose shape the render does not already
//     have is a SECOND production, never a package of this one.
//   - whether captions are required. The requirement is recorded in `metadata.json`, because the
//     captions are burned in by the compose phase and this phase can see no frame to check.
//   - whether a chapter list is required. This one is ENFORCED: a target that requires chapters and
//     finds none is refused rather than packaged without them.
//   - the title limit this package enforces. It is ONE bound, the one a surface with a title field
//     states, so a single piece moves across the table without a rewrite.
//   - the duration cap, which is never a number of this module's own: it is the cap of the profile
//     the render's shape belongs to.
//
// What the table does NOT carry is as deliberate: no upload limit, no bitrate, no codec pair, no
// resolution claim and no current limit of any platform. Those belong to the platform that states
// them, and the skill says to read them there. This package never claims a limit it does not enforce.
//
// The render is `{engine, output, duration}` and carries no shape, so the shape is read from the
// `timeline` that really was rendered: `compose/video.ts` matches a timeline to a profile by its size
// and takes the encoder from that profile, so the timeline's own size IS the render's shape. A
// missing timeline is therefore a refusal, not a guess, and the `render` artifact is not widened to
// carry a second copy of a fact the timeline owns.
//
// Every refusal is ONE fixed sentence from `MESSAGES`. What a built sentence names is this module's own
// vocabulary — a target id, one of the four shapes, the title bound, the cap of a profile — so nothing
// a person typed and no path can appear in one. The files are written byte for byte the same for the
// same artifacts: sorted JSON keys, no timestamp, no absolute path inside the metadata, and one copy of
// the render.

const fs = require('node:fs');
const path = require('node:path');

const { PROFILES, profileForSize } = require('./compose/profiles.ts');
const { WorkspaceError } = require('./errors.ts');

// The folder of each package, inside the production: `<slug>/publish/<target>/`.
const PUBLISH_DIR = 'publish';
const METADATA_FILE = 'metadata.json';
const DESCRIPTION_FILE = 'description.txt';
const TAGS_FILE = 'tags.txt';
const CHAPTERS_FILE = 'chapters.txt';
// A long `youtube` piece is navigated by a chapter list, so one is required from here up. The number
// is THIS package's own threshold, not a platform's rule: nothing published states one we could quote,
// and a short clip is never blocked for lacking chapters it does not need.
const CHAPTERS_FROM_SECONDS = 60;
const THUMBNAIL_FILE = 'thumbnail.json';

// ONE title bound for the whole table: a surface with its own title field states its own length, and
// that is the number this package holds every target to, so one piece can go to several targets with
// the same title. A platform that states less is the platform's to state, and the skill says so.
const TITLE_LIMIT = 100;

// The one sentence `thumbnail.json` carries: the artifact writes what the thumbnail should BE, and no
// image tool exists in this package to draw it.
const THUMBNAIL_NOTE = 'concept only: this package has no image tool, so the picture is made by hand from this description';

// The targets, in the order the skill names them. Each row fixes what this package can defend and
// nothing else: the shapes among our four profiles, the two requirements, the title bound and, for
// the cap, the profile itself (`capFor`).
const TARGET_LIST = Object.freeze([
  Object.freeze({
    id: 'youtube',
    shapes: Object.freeze(['16:9', '9:16', '1:1', '21:9']),
    captionsRequired: false,
    chaptersFrom: CHAPTERS_FROM_SECONDS,
    titleLimit: TITLE_LIMIT,
  }),
  Object.freeze({
    id: 'youtube-shorts',
    shapes: Object.freeze(['9:16']),
    captionsRequired: true,
    chaptersFrom: null,
    titleLimit: TITLE_LIMIT,
  }),
  Object.freeze({
    id: 'tiktok',
    shapes: Object.freeze(['9:16']),
    captionsRequired: true,
    chaptersFrom: null,
    titleLimit: TITLE_LIMIT,
  }),
  Object.freeze({
    id: 'reels',
    shapes: Object.freeze(['9:16']),
    captionsRequired: true,
    chaptersFrom: null,
    titleLimit: TITLE_LIMIT,
  }),
  Object.freeze({
    id: 'linkedin',
    shapes: Object.freeze(['16:9', '1:1']),
    captionsRequired: false,
    chaptersFrom: null,
    titleLimit: TITLE_LIMIT,
  }),
  Object.freeze({
    id: 'trailer',
    shapes: Object.freeze(['16:9', '21:9']),
    captionsRequired: false,
    chaptersFrom: null,
    titleLimit: TITLE_LIMIT,
  }),
  Object.freeze({
    id: 'generic',
    shapes: Object.freeze(['16:9', '9:16', '1:1', '21:9']),
    captionsRequired: false,
    chaptersFrom: null,
    titleLimit: TITLE_LIMIT,
  }),
]);

const TARGETS = Object.freeze(Object.fromEntries(TARGET_LIST.map((target) => [target.id, target])));
const TARGET_IDS = Object.freeze(TARGET_LIST.map((target) => target.id));

// ONE fixed sentence per code. Only the shape, the title bound, the cap and the accepted ids are ever
// formatted in, and every one of them is this module's own vocabulary.
const MESSAGES = Object.freeze({
  no_render: 'The render artifact has not been written yet, so nothing was packaged.',
  no_publish: 'The publish artifact has not been written yet, so nothing was packaged.',
  no_timeline: 'The timeline artifact is not on disk, so the shape of the render cannot be read and nothing was packaged.',
  render_missing: 'The render artifact names no video file on disk, so nothing was packaged.',
  shape_unknown: 'The timeline is not one of the four shapes this package composes, so nothing was packaged.',
  no_targets: 'The publish artifact names no target, and a package is written for at least one.',
  unknown_target: `The target must be one of ${TARGET_IDS.join(', ')}.`,
  write_failed: 'The package could not be written inside the production, so that target has no folder.',
});

function isNonblankString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function refuse(code, message): never {
  throw new WorkspaceError(code, message);
}

// `16:9`, `16:9 or 1:1`, `16:9, 9:16 or 1:1`: the shapes a target takes, read the way a sentence
// reads them.
function shapeListOf(shapes) {
  if (shapes.length === 1) return shapes[0];
  return `${shapes.slice(0, -1).join(', ')} or ${shapes[shapes.length - 1]}`;
}

// The shape a SINGLE target takes, when the render's own shape is another one.
function shapeMessageOf(target, aspect) {
  return `${target.id} takes the ${shapeListOf(target.shapes)} shape, and this render is ${aspect}.`;
}

// The same fact when a second target was asked for: this package crops nothing, so the other shape is
// another production rather than a package of this one.
function secondProductionMessageOf(target, aspect) {
  return `${target.id} takes the ${shapeListOf(target.shapes)} shape and this render is ${aspect}, so that target is a second production: nothing here crops or re-frames.`;
}

function titleMessageOf(target) {
  return `${target.id} takes a title of at most ${target.titleLimit} characters, and this one is longer.`;
}

function chaptersMessageOf(target) {
  return `${target.id} needs a chapter list, and the publish artifact has none.`;
}

function capMessageOf(target, aspect, cap) {
  return `${target.id} takes the ${aspect} shape capped at ${cap} seconds, and this render is longer.`;
}

// The duration cap of one shape: the profile's own, never a number declared here. `null` is a shape
// this package declares no cap for, which is what the compose profile states.
function capFor(target, aspect) {
  return target.shapes.includes(aspect) ? PROFILES[aspect].maxDurationSeconds : null;
}

// The row of one id, or the fixed sentence naming the ids there are. A value that is not an id —
// including an object, a number or a prototype key like `constructor` — is refused the same way.
function targetFor(id) {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(TARGETS, id)) {
    refuse('unknown_target', MESSAGES.unknown_target);
  }
  return TARGETS[id];
}

// The shape of the render, read from the timeline that was rendered: its size names a profile, and a
// size no profile declares is refused here instead of being guessed at.
function aspectOf(workspace) {
  if (!workspace.exists('timeline')) refuse('no_timeline', MESSAGES.no_timeline);
  const timeline = workspace.read('timeline');
  try {
    return profileForSize(timeline.width, timeline.height).aspect;
  } catch {
    return refuse('shape_unknown', MESSAGES.shape_unknown);
  }
}

// The render's own file: the artifact names it, and a name that is not one path segment, or a file
// that is not on disk, is refused before any folder exists.
function renderFileOf(render) {
  const output = isNonblankString(render.output) ? render.output : '';
  const name = path.basename(output);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name === '.' || name === '..') {
    refuse('render_missing', MESSAGES.render_missing);
  }
  let stats;
  try {
    stats = fs.statSync(output);
  } catch {
    return refuse('render_missing', MESSAGES.render_missing);
  }
  if (!stats.isFile()) refuse('render_missing', MESSAGES.render_missing);
  return { output, name };
}

// The optional facts of the artifact, honoured only in the shape they are declared in; anything else
// is treated as absent rather than written out as something it is not.
function tagsOf(publish) {
  if (!Array.isArray(publish.tags)) return [];
  return publish.tags.map((tag) => (typeof tag === 'string' ? tag : JSON.stringify(tag)));
}

function chaptersOf(publish) {
  if (!Array.isArray(publish.chapters)) return [];
  return publish.chapters.map((chapter) => (typeof chapter === 'string' ? chapter : JSON.stringify(chapter)));
}

function thumbnailOf(publish) {
  return isNonblankString(publish.thumbnail) ? publish.thumbnail : null;
}

function notesOf(publish) {
  return isNonblankString(publish.notes) ? publish.notes : null;
}

// ONE line per fact, and exactly one newline at the end: the same artifact is the same bytes.
// Whether one target needs a chapter list for a render of this length.
function chaptersRequiredFor(target, duration) {
  return target.chaptersFrom !== null && Number.isFinite(duration) && duration >= target.chaptersFrom;
}

function linesOf(values) {
  return `${values.join('\n')}\n`;
}

// The metadata of one package: what a person needs to paste into the target, and the two
// requirements of that target, so the piece can be checked before it is posted. The keys are sorted
// and no clock, no path and no run id enters it, which is what makes two runs byte identical.
function metadataOf({ target, aspect, profile, render, publish, videoName }) {
  const document: {
    captions_required: any;
    chapters_required: any;
    description: any;
    duration: any;
    profile: any;
    size: string;
    target: any;
    title: any;
    video: any;
    chapters?: any;
    tags?: any;
    thumbnail?: any;
    notes?: any;
  } = {
    captions_required: target.captionsRequired,
    chapters_required: chaptersRequiredFor(target, render.duration),
    description: publish.description,
    duration: render.duration,
    profile: aspect,
    size: `${profile.width}x${profile.height}`,
    target: target.id,
    title: publish.title,
    video: videoName,
  };
  const chapters = chaptersOf(publish);
  if (chapters.length > 0) document.chapters = chapters;
  const tags = tagsOf(publish);
  if (tags.length > 0) document.tags = tags;
  const thumbnail = thumbnailOf(publish);
  if (thumbnail !== null) document.thumbnail = thumbnail;
  const notes = notesOf(publish);
  if (notes !== null) document.notes = notes;
  const sorted = {};
  for (const key of Object.keys(document).sort()) sorted[key] = document[key];
  return sorted;
}

function writeText(file, text) {
  try {
    fs.writeFileSync(file, text, { mode: 0o600 });
  } catch {
    refuse('write_failed', MESSAGES.write_failed);
  }
}

// One package: the render's own file copied byte for byte, then the metadata and, when the artifact
// carries them, the three text files and the thumbnail concept.
function writePackage({ dir, render, videoName, publish, target, aspect, profile }) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    refuse('write_failed', MESSAGES.write_failed);
  }
  try {
    fs.copyFileSync(render.output, path.join(dir, videoName));
  } catch {
    refuse('write_failed', MESSAGES.write_failed);
  }
  const files = [videoName];
  writeText(path.join(dir, METADATA_FILE), `${JSON.stringify(metadataOf({ target, aspect, profile, render, publish, videoName }), null, 2)}\n`);
  files.push(METADATA_FILE);
  writeText(path.join(dir, DESCRIPTION_FILE), linesOf([publish.description.trimEnd()]));
  files.push(DESCRIPTION_FILE);
  const tags = tagsOf(publish);
  if (tags.length > 0) {
    writeText(path.join(dir, TAGS_FILE), linesOf(tags));
    files.push(TAGS_FILE);
  }
  const chapters = chaptersOf(publish);
  if (chapters.length > 0) {
    writeText(path.join(dir, CHAPTERS_FILE), linesOf(chapters));
    files.push(CHAPTERS_FILE);
  }
  const thumbnail = thumbnailOf(publish);
  if (thumbnail !== null) {
    writeText(path.join(dir, THUMBNAIL_FILE), `${JSON.stringify({ concept: thumbnail, note: THUMBNAIL_NOTE }, null, 2)}\n`);
    files.push(THUMBNAIL_FILE);
  }
  return { target: target.id, dir, files };
}

// What a caller checks the render against before anything is written: the shape of EVERY target comes
// first, so a target that needs another production is answered as the plan it needs instead of hiding
// behind a title complaint from the target before it. Then each target's own facts: the title bound,
// the chapters it requires, and the cap of the shape. Nothing is written until every one of them has
// passed, so a refused package leaves no half-written folder behind.
function checkTargets({ targets, aspect, render, publish }) {
  for (const target of targets) {
    if (!target.shapes.includes(aspect)) {
      if (targets.length === 1) refuse('target_shape', shapeMessageOf(target, aspect));
      refuse('second_production', secondProductionMessageOf(target, aspect));
    }
  }
  for (const target of targets) {
    if ([...publish.title].length > target.titleLimit) refuse('title_too_long', titleMessageOf(target));
    if (chaptersRequiredFor(target, render.duration) && chaptersOf(publish).length === 0) {
      refuse('chapters_required', chaptersMessageOf(target));
    }
    const cap = capFor(target, aspect);
    if (cap !== null && render.duration > cap) refuse('duration_over_cap', capMessageOf(target, aspect, cap));
  }
}

// The publication stage of one production, as the answer of `video_assets publish_package`.
function publishPackage({ workspace }) {
  if (!workspace.exists('render')) refuse('no_render', MESSAGES.no_render);
  const render = workspace.read('render');
  if (!workspace.exists('publish')) refuse('no_publish', MESSAGES.no_publish);
  const publish = workspace.read('publish');
  const aspect = aspectOf(workspace);
  const profile = PROFILES[aspect];

  // The ids in the order the artifact names them, each one ONCE: a target repeated is one package.
  const listed = Array.isArray(publish.targets) ? publish.targets : [];
  if (listed.length === 0) refuse('no_targets', MESSAGES.no_targets);
  const targets = [];
  for (const id of listed) {
    const target = targetFor(id);
    if (!targets.includes(target)) targets.push(target);
  }

  const renderFile = renderFileOf(render);
  checkTargets({ targets, aspect, render, publish });

  const packages = targets.map((target) => writePackage({
    dir: path.join(workspace.dir, PUBLISH_DIR, target.id),
    render: { ...render, output: renderFile.output },
    videoName: renderFile.name,
    publish,
    target,
    aspect,
    profile,
  }));

  return {
    slug: workspace.slug,
    aspect,
    profile: aspect,
    size: `${profile.width}x${profile.height}`,
    duration: render.duration,
    targets: targets.map((target) => target.id),
    packages,
  };
}

module.exports = {
  MESSAGES,
  TARGETS,
  TARGET_IDS,
  capFor,
  publishPackage,
};
