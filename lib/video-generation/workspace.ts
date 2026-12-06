'use strict';
// T1 (S1, S6 — video-generation): ONE workspace and the artifact contract on disk.
//
// WHERE a workspace lives is NOT decided by this module: every public entry takes the workspace
// ROOT directory as an injected parameter, so the caller decides between project-local storage,
// the agent directory or a split, and this module only owns the layout relative to that root:
//
//   <root>/<slug>/plan.json       what the production is for
//   <root>/<slug>/script.json     what is said, in order
//   <root>/<slug>/scene_plan.json what is on screen, in order
//   <root>/<slug>/assets.json     what was retrieved, with provenance and a digest
//   <root>/<slug>/timeline.json   the cut the compose phase reads
//   <root>/<slug>/render.json     the picture an engine wrote
//   <root>/<slug>/assets/         the media a retrieval downloaded
//   <root>/<slug>/renders/        the output an engine wrote
//
// The slug is ONE path segment of lowercase letters, digits, dashes and dots. Anything else —
// empty, `..`, a slash, an uppercase letter, a space — is refused before a path is built, so no
// caller-supplied string can climb out of the root. Every read and write checks the path again
// through its REAL path, because a slug is not the only way out: the slug directory or the
// artifact file itself may be a symlink, and a resolved path that leaves the root is refused
// with nothing written.
//
// Reading and writing are by artifact name. A write validates the document FIRST (artifacts.ts),
// refuses an existing file unless the caller passed `{ replace: true }`, and lands through a
// same-directory temporary file renamed into place, so a reader never sees half an artifact and
// a failed write leaves no partial document and no temporary file behind.
//
// `resume()` is what a later phase reads: which artifacts exist, which is the last valid one and
// which one the phases still owe, so completed work is never redone.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { WorkspaceError } = require('./errors.ts');
const {
  ARTIFACT_NAMES,
  artifactFile,
  findArtifact,
  invalidJsonMessage,
  missingArtifactMessage,
  unreadableArtifactMessage,
  validateArtifact,
} = require('./artifacts.ts');
const { recordAsset, verifyAsset } = require('./digest.ts');

// One path segment: lowercase letters, digits, dashes and dots. `.` and `..` satisfy the
// character class and are the two segments that would leave the directory, so they are refused.
const SLUG_PATTERN = /^[a-z0-9.-]+$/;

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function validateSlug(slug) {
  if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) throw new WorkspaceError('slug_invalid');
  // `$` also matches before a trailing line terminator, so `cl.ip\n` passes the pattern above;
  // a slug that is not already trimmed is therefore refused as well.
  if (slug.trim() !== slug) throw new WorkspaceError('slug_invalid');
  if (slug === '.' || slug === '..') throw new WorkspaceError('slug_invalid');
  return slug;
}

// The injected root, resolved but not required to exist yet: a caller may name the directory it
// wants a production under and let the first write create it. An existing non-directory is refused
// here, because a workspace can never be built under a file.
function workspaceRoot(root) {
  if (typeof root !== 'string' || root.trim() === '' || root.includes('\u0000')) {
    throw new WorkspaceError('root_invalid');
  }
  const named = path.resolve(root);
  let stats;
  try {
    stats = fs.statSync(named);
  } catch {
    return named;
  }
  if (!stats.isDirectory()) throw new WorkspaceError('root_invalid');
  return named;
}

// The boundary every path is measured against, as a REAL path. It falls back to the named path
// only while the root does not exist yet, and in that state nothing below it can exist either.
function rootBoundary(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return dir;
  }
}

type WorkspaceSeam = { root?: any; slug?: any };

function workspacePaths({ root, slug }: WorkspaceSeam = {}) {
  const base = workspaceRoot(root);
  const name = validateSlug(slug);
  const dir = path.join(base, name);
  return {
    root: base,
    slug: name,
    dir,
    assetsDir: path.join(dir, 'assets'),
    rendersDir: path.join(dir, 'renders'),
  };
}

// The workspace directory and, when given, the artifact file: each one that exists must resolve
// inside the real root, and the file inside the real workspace directory. A link that leaves
// either is refused. A path that does not exist yet cannot lead anywhere, so it is not checked.
function assertInsideRoot(paths, file?) {
  const boundary = rootBoundary(paths.root);
  let dirReal = null;
  if (fs.existsSync(paths.dir)) {
    try {
      dirReal = fs.realpathSync(paths.dir);
    } catch {
      throw new WorkspaceError('outside_root');
    }
    if (!inside(boundary, dirReal)) throw new WorkspaceError('outside_root');
  }
  if (file === undefined || !fs.existsSync(file)) return;
  let fileReal;
  try {
    fileReal = fs.realpathSync(file);
  } catch {
    throw new WorkspaceError('outside_root');
  }
  if (!inside(boundary, fileReal)) throw new WorkspaceError('outside_root');
  if (dirReal !== null && !inside(dirReal, fileReal)) throw new WorkspaceError('outside_root');
}

// The name of one asset file inside `assets/`: one path segment of lowercase letters, digits, dots
// and dashes, starting with a letter or a digit. Nothing else can be a name.
const ASSET_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

// ONE file copied in from outside the workspace, atomically: a same-directory temporary file renamed
// into place, so a reader never sees half an asset and a failed copy leaves nothing behind. An asset
// of that name is never replaced unless the caller passed `{ replace: true }`, and the copy is a real
// file — a rename replaces a link at the name instead of following it.
function importAsset(paths, { file, name, replace }: { file?: any; name?: any; replace?: any } = {}) {
  if (typeof file !== 'string' || file.trim() === '' || file.includes('\u0000')) {
    throw new WorkspaceError('asset_source_invalid');
  }
  if (typeof name !== 'string' || !ASSET_NAME_PATTERN.test(name) || name === '.' || name === '..') {
    throw new WorkspaceError('asset_name_invalid');
  }
  ensureWorkspace(paths);
  const destination = path.join(paths.assetsDir, name);
  assertInsideRoot(paths, destination);
  if (replace !== true && fs.existsSync(destination)) {
    throw new WorkspaceError('already_exists', 'An asset of that name already exists in the production, so nothing was overwritten.');
  }
  const temporary = path.join(
    paths.assetsDir,
    `.${name}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    fs.copyFileSync(file, temporary, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, destination);
  } catch {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // A temporary file that cannot be removed is still never the asset.
    }
    throw new WorkspaceError('write_failed');
  }
  return destination;
}

function writeTextAtomic(file, text) {
  const directory = path.dirname(file);
  const temporary = path.join(
    directory,
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // A temporary file that cannot be removed is still never the artifact.
    }
    throw new WorkspaceError('write_failed');
  }
}

// The three directories of the layout, created on demand under the root the caller injected.
function ensureWorkspace(paths) {
  assertInsideRoot(paths);
  try {
    fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(paths.assetsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(paths.rendersDir, { recursive: true, mode: 0o700 });
  } catch {
    throw new WorkspaceError('write_failed');
  }
}

function readArtifact(paths, name) {
  const artifact = findArtifact(name);
  const file = path.join(paths.dir, artifact.file);
  if (!fs.existsSync(file)) throw new WorkspaceError('missing_artifact', missingArtifactMessage(artifact.name));
  assertInsideRoot(paths, file);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new WorkspaceError('unreadable', unreadableArtifactMessage(artifact.name));
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WorkspaceError('invalid_json', invalidJsonMessage(artifact.name));
  }
  return validateArtifact(artifact.name, parsed);
}

function writeArtifact(paths, name, value, options: { replace?: any } = {}) {
  const artifact = findArtifact(name);
  validateArtifact(artifact.name, value);
  const replace = options !== null && typeof options === 'object' && options.replace === true;
  const file = path.join(paths.dir, artifact.file);
  assertInsideRoot(paths, file);
  if (!replace && fs.existsSync(file)) throw new WorkspaceError('already_exists');
  ensureWorkspace(paths);
  writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

// What a later phase reads: existence (validity apart), the last artifact that is both present
// and valid, and the FIRST artifact the phases still owe — absent, or present but invalid — in
// phase order. `next: null` means every artifact is on disk and valid.
function resumeWorkspace(paths) {
  const present = [];
  const invalid = [];
  let lastValid = null;
  for (const name of ARTIFACT_NAMES) {
    if (!fs.existsSync(path.join(paths.dir, artifactFile(name)))) continue;
    present.push(name);
    try {
      readArtifact(paths, name);
      lastValid = name;
    } catch (error) {
      invalid.push({ name, message: error && error.message ? error.message : String(error) });
    }
  }
  const owed = ARTIFACT_NAMES.filter(
    (name) => !present.includes(name) || invalid.some((entry) => entry.name === name),
  );
  const next = owed.length > 0 ? owed[0] : null;
  return { present, lastValid, next, invalid, complete: next === null };
}

// One workspace handle over an injected root. Every method validates its own inputs, so a caller
// that ignores `workspacePaths` still cannot reach a path outside the root.
function openWorkspace({ root, slug }: WorkspaceSeam = {}) {
  const paths = workspacePaths({ root, slug });
  const workspace = {
    root: paths.root,
    slug: paths.slug,
    dir: paths.dir,
    assetsDir: paths.assetsDir,
    rendersDir: paths.rendersDir,
    pathFor(name) {
      return path.join(paths.dir, artifactFile(name));
    },
    exists(name) {
      return fs.existsSync(path.join(paths.dir, artifactFile(name)));
    },
    ensure() {
      ensureWorkspace(paths);
      return workspace;
    },
    read(name) {
      return readArtifact(paths, name);
    },
    write(name, value, options) {
      return writeArtifact(paths, name, value, options);
    },
    resume() {
      return resumeWorkspace(paths);
    },
    recordAsset({ file, source, licence }: { file?: any; source?: any; licence?: any } = {}) {
      return recordAsset({ dir: paths.assetsDir, file, source, licence });
    },
    importAsset(request) {
      return importAsset(paths, request);
    },
    verifyAsset({ asset }: { asset?: any } = {}) {
      return verifyAsset({ dir: paths.assetsDir, asset });
    },
  };
  return Object.freeze(workspace);
}

module.exports = {
  openWorkspace,
  validateSlug,
  workspacePaths,
};
