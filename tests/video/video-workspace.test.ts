'use strict';
// T1 (S1, S6 — video-generation): the on-disk workspace and the artifact contract.
//
// Contract under test:
// - WHERE a workspace lives is the caller's decision, not this module's. `workspace.ts` takes the
//   workspace ROOT as an injected parameter and owns only the layout relative to it:
//   `<root>/<slug>/plan.json`, `script.json`, `scene_plan.json`, `assets.json`, `timeline.json`
//   and `render.json`, beside the `assets/` directory retrieved media lands in and the `renders/`
//   directory an engine writes its picture to. Nothing here names `.pi/video` or any other home.
// - A slug is ONE path segment of lowercase letters, digits, dashes and dots, and nothing a
//   caller writes can leave the root: a traversal segment, a symlinked slug directory and a
//   symlinked artifact that resolve outside the root are refused with one fixed sentence and
//   nothing is written.
// - Every artifact is read and written by NAME. A write validates the document before it touches
//   the disk, lands through a same-directory temporary file renamed into place, and leaves no
//   temporary file behind. An existing artifact is never overwritten unless the caller asks for
//   it with `{ replace: true }`.
// - `validateArtifact` answers the FIRST failing field of one artifact as a fixed,
//   human-readable sentence naming that field, and no schema library is involved: this module's
//   own imports are Node builtins and its siblings.
// - `resume()` reports which artifacts exist, which is the last valid one and which one the
//   phases still owe, so a later phase continues instead of redoing completed work.
// - A fetched asset records its source, its licence and the SHA-256 of the bytes on disk
//   (`recordAsset`, `sha256File`), and a recorded digest that no longer matches the file is
//   refused (`verifyAsset`) — the determinism plumbing S6 declares for a rerun.
//
// Every fixture lives in a scratch OS temp directory outside the worktree and is removed here.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { MESSAGES, WorkspaceError } = require('../../lib/video-generation/errors.ts');
const { ARTIFACTS, ARTIFACT_NAMES, artifactFile, validateArtifact } = require('../../lib/video-generation/artifacts.ts');
const { sha256File, recordAsset, verifyAsset } = require('../../lib/video-generation/digest.ts');
const { openWorkspace, validateSlug, workspacePaths } = require('../../lib/video-generation/workspace.ts');

// Every scratch directory this suite opens lives outside the worktree and is removed here.
const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-workspace-')));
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

/** A project root beside an `outside/` directory the tests try to reach. */
function projectFixture() {
  const base = scratchDir();
  const project = path.join(base, 'project');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(project);
  fs.mkdirSync(outside);
  return { base, project, outside };
}

/** The root the caller injects here; the module itself names no storage location. */
function videoRoot(project) {
  return path.join(project, '.pi', 'video');
}

function workspaceAt(project, slug = 'demo') {
  return openWorkspace({ root: videoRoot(project), slug });
}

/** The one sentence every refusal of this slice is stated by. */
function refuses(call, message, code?) {
  assert.throws(call, (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.message, message);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

const SLUG_REFUSED =
  'The video slug must be one path segment of lowercase letters, digits, dashes and dots.';
const OUTSIDE_REFUSED = 'The video workspace path resolves outside the workspace root.';
const EXISTS_REFUSED = 'That artifact already exists; it is replaced only when the caller asks for it.';
const PLAN_MISSING = 'The plan artifact has not been written yet.';

/** A document each artifact accepts; the field set is the one the later phases read. */
function validArtifact(name) {
  switch (name) {
    case 'plan':
      return { title: 'A tiny production', platform: 'youtube', target_duration: 12.5 };
    case 'script':
      return { title: 'A tiny production', scenes: [{ id: 1, text: 'Hello.' }] };
    case 'scene_plan':
      return { scenes: [{ id: 1, source: 'still', seconds: 4 }] };
    case 'assets':
      return { assets: [] };
    case 'timeline':
      return { segments: [{ start: 0, end: 4 }], width: 1920, height: 1080, fps: 30 };
    case 'render':
      return { engine: 'ffmpeg', output: 'renders/production.mp4', duration: 12.5 };
    case 'publish':
      return { targets: ['generic'], title: 'A tiny production', description: 'What the piece is.' };
    default:
      throw new Error(`no fixture for ${name}`);
  }
}

describe('the workspace layout', () => {
  test('the seven artifacts are the seven phases, in order', () => {
    assert.deepEqual(ARTIFACT_NAMES, ['plan', 'script', 'scene_plan', 'assets', 'timeline', 'render', 'publish']);
    assert.equal(ARTIFACT_NAMES.length, ARTIFACTS.length);
    for (const artifact of ARTIFACTS) {
      assert.equal(artifact.file, `${artifact.name}.json`);
      assert.equal(artifactFile(artifact.name), artifact.file);
      assert.ok(artifact.fields.length > 0, `${artifact.name} declares required fields`);
    }
    assert.equal(new Set(ARTIFACTS.map((artifact) => artifact.file)).size, ARTIFACTS.length);
  });

  test('the injected root decides where the layout lands, not this module', () => {
    const { project } = projectFixture();
    const root = path.join(project, 'somewhere', 'else', 'video-workspaces');
    const workspace = openWorkspace({ root, slug: 'demo' });

    assert.equal(workspace.root, root);
    assert.equal(workspace.dir, path.join(root, 'demo'));
    workspace.write('plan', validArtifact('plan'));

    assert.equal(fs.existsSync(path.join(root, 'demo', 'plan.json')), true);
    assert.equal(fs.existsSync(path.join(project, '.pi')), false, 'no storage location is hardcoded');
  });

  test('a written workspace holds the seven artifacts beside assets/ and renders/', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);

    for (const name of ARTIFACT_NAMES) workspace.write(name, validArtifact(name));

    const dir = path.join(videoRoot(project), 'demo');
    assert.equal(workspace.dir, dir);
    assert.deepEqual(fs.readdirSync(dir).sort(), [
      'assets',
      'assets.json',
      'plan.json',
      'publish.json',
      'render.json',
      'renders',
      'scene_plan.json',
      'script.json',
      'timeline.json',
    ]);
    for (const name of ARTIFACT_NAMES) {
      assert.equal(workspace.pathFor(name), path.join(dir, `${name}.json`));
      assert.equal(fs.statSync(workspace.pathFor(name)).isFile(), true);
    }
    assert.equal(fs.statSync(path.join(dir, 'assets')).isDirectory(), true, 'assets/ is a directory');
    assert.equal(fs.statSync(path.join(dir, 'renders')).isDirectory(), true, 'renders/ is a directory');
  });

  test('an artifact reads back byte for byte what was written', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    const plan = validArtifact('plan');

    workspace.write('plan', plan);

    assert.deepEqual(workspace.read('plan'), plan);
    const text = fs.readFileSync(workspace.pathFor('plan'), 'utf8');
    assert.deepEqual(JSON.parse(text), plan);
    assert.equal(text.endsWith('\n'), true, 'the document ends with one newline');
    assert.equal(text, `${JSON.stringify(plan, null, 2)}\n`, 'the serialization is fixed');
  });

  test('a write that is refused leaves no temporary file behind', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    workspace.write('plan', validArtifact('plan'));

    refuses(() => workspace.write('plan', validArtifact('plan')), EXISTS_REFUSED);

    const leftovers = fs.readdirSync(workspace.dir).filter((entry) => entry.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], 'no temporary file survives a write or a refusal');
  });

  test('a root that is not a directory path is refused and creates nothing', () => {
    const { project } = projectFixture();
    const file = path.join(project, 'not-a-directory.txt');
    fs.writeFileSync(file, 'a file, not a root');

    for (const root of ['', '   ', undefined, file]) {
      refuses(() => openWorkspace({ root, slug: 'demo' }), 'The workspace root must be a path to a directory.', 'root_invalid');
      refuses(() => workspacePaths({ root, slug: 'demo' }), 'The workspace root must be a path to a directory.', 'root_invalid');
    }
    refuses(() => openWorkspace({ slug: 'demo' }), 'The workspace root must be a path to a directory.', 'root_invalid');
    assert.deepEqual(fs.readdirSync(project), ['not-a-directory.txt']);
  });
});

describe('the slug', () => {
  test('one path segment of lowercase letters, digits, dashes and dots is accepted', () => {
    const { project } = projectFixture();
    const root = videoRoot(project);
    for (const slug of ['demo', 'clip', 'v2', 'my-video', 'clip.v1.2', 'a-b.c', '9']) {
      assert.equal(validateSlug(slug), slug);
      const workspace = workspaceAt(project, slug);
      assert.equal(workspace.dir, path.join(root, slug));
      assert.equal(workspacePaths({ root, slug }).dir, workspace.dir);
    }
  });

  test('anything else is refused with the one fixed sentence and creates nothing', () => {
    const { project } = projectFixture();
    const refused = ['', '.', '..', '../escape', 'a/b', 'a\\b', '/absolute', 'A', 'Demo', 'a_b', 'a b', 'cl.ip\n'];
    for (const slug of refused) {
      refuses(() => validateSlug(slug), SLUG_REFUSED, 'slug_invalid');
      refuses(() => workspaceAt(project, slug), SLUG_REFUSED, 'slug_invalid');
      refuses(() => workspacePaths({ root: videoRoot(project), slug }), SLUG_REFUSED, 'slug_invalid');
      assert.deepEqual(fs.readdirSync(project), [], `${JSON.stringify(slug)} touched the project`);
    }
  });

  test('a traversal slug never builds a path outside the workspace root', () => {
    const { project, outside } = projectFixture();
    const root = videoRoot(project);
    for (const name of ARTIFACT_NAMES) {
      assert.equal(workspaceAt(project).pathFor(name).startsWith(path.join(root, 'demo')), true);
    }
    refuses(() => workspaceAt(project, '../../outside').pathFor('plan'), SLUG_REFUSED);
    assert.equal(fs.existsSync(path.join(outside, 'plan.json')), false);
  });
});

describe('writing one artifact', () => {
  test('an existing artifact is never overwritten unless the caller asks for it', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    const first = { title: 'First', platform: 'youtube', target_duration: 4 };
    const second = { title: 'Second', platform: 'youtube', target_duration: 8 };

    workspace.write('plan', first);
    refuses(() => workspace.write('plan', second), EXISTS_REFUSED, 'already_exists');
    assert.deepEqual(workspace.read('plan'), first, 'the refused write changed nothing');

    workspace.write('plan', second, { replace: true });
    assert.deepEqual(workspace.read('plan'), second, 'replace is the explicit permission');
  });

  test('a document is validated before the disk is touched', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    workspace.write('plan', validArtifact('plan'));

    refuses(
      () => workspace.write('plan', { platform: 'youtube' }, { replace: true }),
      'The plan artifact is missing the required field `title`.',
      'missing_field',
    );
    assert.deepEqual(workspace.read('plan'), validArtifact('plan'), 'the previous document survives');
  });

  test('a symlinked slug directory that leaves the root is refused and nothing outside is written', () => {
    const { project, outside } = projectFixture();
    const root = videoRoot(project);
    fs.mkdirSync(root, { recursive: true });
    fs.symlinkSync(outside, path.join(root, 'demo'), 'dir');

    const workspace = workspaceAt(project);
    refuses(() => workspace.write('plan', validArtifact('plan')), OUTSIDE_REFUSED, 'outside_root');
    refuses(() => workspace.ensure(), OUTSIDE_REFUSED, 'outside_root');
    assert.deepEqual(fs.readdirSync(outside), [], 'the directory behind the link is untouched');
  });

  test('a symlinked artifact that leaves the root is refused and the file outside is untouched', () => {
    const { project, outside } = projectFixture();
    const root = videoRoot(project);
    const sentinel = Buffer.from('sentinel');
    const target = path.join(outside, 'plan.json');
    fs.writeFileSync(target, sentinel);
    const dir = path.join(root, 'demo');
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(target, path.join(dir, 'plan.json'), 'file');

    const workspace = workspaceAt(project);
    refuses(() => workspace.write('plan', validArtifact('plan'), { replace: true }), OUTSIDE_REFUSED, 'outside_root');
    refuses(() => workspace.read('plan'), OUTSIDE_REFUSED, 'outside_root');
    assert.deepEqual(fs.readFileSync(target), sentinel, 'the file behind the link is untouched');
  });

  test('a missing artifact is refused by its own sentence', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    refuses(() => workspace.read('plan'), PLAN_MISSING, 'missing_artifact');
    assert.equal(workspace.exists('plan'), false);
  });
});

describe('validating one artifact', () => {
  test('the first failing field is the one the sentence names', () => {
    refuses(() => validateArtifact('plan', {}), 'The plan artifact is missing the required field `title`.', 'missing_field');
    refuses(
      () => validateArtifact('plan', { platform: 7, target_duration: 'long' }),
      'The plan artifact is missing the required field `title`.',
      'missing_field',
    );
    refuses(
      () => validateArtifact('plan', { title: 7 }),
      'The plan artifact is invalid: `title` must be a string.',
      'invalid_field',
    );
  });

  test('each declared type is checked on its own field', () => {
    refuses(
      () => validateArtifact('timeline', { segments: [], width: '1920', height: 1080, fps: 30 }),
      'The timeline artifact is invalid: `width` must be a number.',
      'invalid_field',
    );
    refuses(
      () => validateArtifact('timeline', { segments: {}, width: 1920, height: 1080, fps: 30 }),
      'The timeline artifact is invalid: `segments` must be an array.',
      'invalid_field',
    );
    refuses(
      () => validateArtifact('timeline', { segments: [], width: 1920, height: 1080, fps: null }),
      'The timeline artifact is invalid: `fps` must be a number.',
      'invalid_field',
    );
    refuses(
      () => validateArtifact('render', { engine: 'ffmpeg', output: 'out.mp4', duration: Number.NaN }),
      'The render artifact is invalid: `duration` must be a number.',
      'invalid_field',
    );
  });

  test('a document that is not an object, and a name that is not an artifact, are refused', () => {
    refuses(() => validateArtifact('plan', []), 'The plan artifact must be a JSON object.', 'not_object');
    refuses(() => validateArtifact('plan', null), 'The plan artifact must be a JSON object.', 'not_object');
    refuses(() => validateArtifact('bogus', {}), 'The video workspace has no artifact named `bogus`.', 'unknown_artifact');
    assert.deepEqual(validateArtifact('plan', validArtifact('plan')), validArtifact('plan'));
  });

  test('reading the same invalid document answers the same sentence', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    workspace.write('plan', validArtifact('plan'));

    fs.writeFileSync(workspace.pathFor('plan'), `${JSON.stringify({ title: 'Only a title' }, null, 2)}\n`);

    refuses(
      () => workspace.read('plan'),
      'The plan artifact is missing the required field `platform`.',
      'missing_field',
    );
    assert.deepEqual(workspace.resume().invalid, [
      { name: 'plan', message: 'The plan artifact is missing the required field `platform`.' },
    ]);
  });

  test('no schema library is involved: every import is a Node builtin or a sibling', () => {
    const dir = path.join(__dirname, '..', '..', 'lib', 'video-generation');
    const sources = (directory) => fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) return sources(full);
      return entry.name.endsWith('.ts') ? [full] : [];
    });
    const files = sources(dir);
    assert.ok(files.length > 0, 'the module directory holds source files');
    // The one allowed exception: auth.ts loads the host's own `@earendil-works/pi-ai/compat`, a peer
    // dependency declared in package.json, lazily and only to build a login provider.
    const HOST_PEER = new Map([['auth.ts', new Set(['@earendil-works/pi-ai/compat'])]]);
    for (const full of files) {
      const file = path.relative(dir, full);
      const source = fs.readFileSync(full, 'utf8');
      for (const match of source.matchAll(/require\('([^']+)'\)/g)) {
        const specifier = match[1];
        const allowed = specifier.startsWith('node:') || specifier.startsWith('./') || specifier.startsWith('../')
          || (HOST_PEER.get(file)?.has(specifier) ?? false);
        assert.equal(allowed, true, `${file} requires ${specifier}, which is neither a builtin, a sibling nor the one declared host peer`);
      }
    }
  });
});

describe('resuming a production', () => {
  test('an empty workspace owes the plan', () => {
    const { project } = projectFixture();
    assert.deepEqual(workspaceAt(project).resume(), {
      present: [],
      lastValid: null,
      next: 'plan',
      invalid: [],
      complete: false,
    });
  });

  test('each valid artifact advances the next one', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    workspace.write('plan', validArtifact('plan'));
    workspace.write('script', validArtifact('script'));

    assert.deepEqual(workspace.resume(), {
      present: ['plan', 'script'],
      lastValid: 'script',
      next: 'scene_plan',
      invalid: [],
      complete: false,
    });
  });

  test('a publish document written before its phase is not progress', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    workspace.write('publish', validArtifact('publish'));

    assert.deepEqual(workspace.resume(), {
      present: ['publish'],
      lastValid: 'publish',
      next: 'plan',
      invalid: [],
      complete: false,
    });
  });

  test('an invalid artifact is reported and owed again, in phase order', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    workspace.write('plan', validArtifact('plan'));
    workspace.write('script', validArtifact('script'));
    workspace.write('scene_plan', validArtifact('scene_plan'));
    fs.writeFileSync(workspace.pathFor('script'), 'not json at all\n');

    const resume = workspace.resume();
    assert.deepEqual(resume.present, ['plan', 'script', 'scene_plan'], 'existence is reported, validity apart');
    assert.equal(resume.lastValid, 'scene_plan', 'the last VALID artifact on disk');
    assert.equal(resume.next, 'script', 'the first artifact the phases still owe');
    assert.deepEqual(resume.invalid, [
      { name: 'script', message: 'The script artifact is not valid JSON.' },
    ]);
    assert.equal(resume.complete, false);
  });

  test('a completed workspace owes nothing', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    for (const name of ARTIFACT_NAMES) workspace.write(name, validArtifact(name));

    assert.deepEqual(workspaceAt(project).resume(), {
      present: ['plan', 'script', 'scene_plan', 'assets', 'timeline', 'render', 'publish'],
      lastValid: 'publish',
      next: null,
      invalid: [],
      complete: true,
    });
  });
});

describe('the provenance of a fetched asset', () => {
  const CLIP = Buffer.from('a stock clip standing in for a downloaded file');
  const SOURCE = 'https://example.test/clip.mp4';
  const LICENCE = 'Pexels licence';

  function withClip(project) {
    const workspace = workspaceAt(project);
    workspace.ensure();
    fs.writeFileSync(path.join(workspace.assetsDir, 'clip.mp4'), CLIP);
    return workspace;
  }

  test('the digest of a file is its SHA-256, and the same bytes give the same digest', () => {
    const { project } = projectFixture();
    const workspace = withClip(project);
    const file = path.join(workspace.assetsDir, 'clip.mp4');
    const expected = crypto.createHash('sha256').update(CLIP).digest('hex');

    assert.equal(sha256File(file), expected);
    assert.equal(sha256File(file), sha256File(file), 'the helper is deterministic');
    assert.match(expected, /^[0-9a-f]{64}$/);
  });

  test('a fetched asset records its source, its licence and the digest of its bytes', () => {
    const { project } = projectFixture();
    const workspace = withClip(project);

    const entry = workspace.recordAsset({ file: 'clip.mp4', source: SOURCE, licence: LICENCE });

    assert.deepEqual(entry, {
      file: 'clip.mp4',
      source: SOURCE,
      licence: LICENCE,
      digest: crypto.createHash('sha256').update(CLIP).digest('hex'),
    });
    assert.deepEqual(workspace.recordAsset({ file: 'clip.mp4', source: SOURCE, licence: LICENCE }), entry);
    assert.deepEqual(recordAsset({ dir: workspace.assetsDir, file: 'clip.mp4', source: SOURCE, licence: LICENCE }), entry);
  });

  test('a recorded digest that still matches the file on disk is accepted', () => {
    const { project } = projectFixture();
    const workspace = withClip(project);
    const entry = workspace.recordAsset({ file: 'clip.mp4', source: SOURCE, licence: LICENCE });

    assert.equal(workspace.verifyAsset({ asset: entry }), entry.digest);
    assert.equal(verifyAsset({ dir: workspace.assetsDir, asset: entry }), entry.digest);
  });

  test('a recorded digest that no longer matches the file is refused', () => {
    const { project } = projectFixture();
    const workspace = withClip(project);
    const entry = workspace.recordAsset({ file: 'clip.mp4', source: SOURCE, licence: LICENCE });
    fs.writeFileSync(path.join(workspace.assetsDir, 'clip.mp4'), Buffer.from('other bytes'));

    refuses(
      () => workspace.verifyAsset({ asset: entry }),
      'The recorded content digest does not match the file on disk.',
      'digest_mismatch',
    );
  });

  test('a digest that is not a SHA-256 digest is refused', () => {
    const { project } = projectFixture();
    const workspace = withClip(project);

    refuses(
      () => workspace.verifyAsset({ asset: { file: 'clip.mp4', digest: 'abc' } }),
      'The recorded content digest is not a SHA-256 digest.',
      'digest_invalid',
    );
  });

  test('a fetched asset must record its source and its licence', () => {
    const { project } = projectFixture();
    const workspace = withClip(project);

    for (const incomplete of [
      { file: 'clip.mp4', source: '', licence: LICENCE },
      { file: 'clip.mp4', source: SOURCE },
      { file: 'clip.mp4', source: SOURCE, licence: 42 },
    ]) {
      refuses(
        () => workspace.recordAsset(incomplete),
        'A fetched asset must record its source and its licence.',
        'provenance_incomplete',
      );
    }
    refuses(
      () => workspace.verifyAsset({ asset: { file: 'clip.mp4' } }),
      'The recorded content digest is not a SHA-256 digest.',
      'digest_invalid',
    );
  });

  test('an asset path or link that leaves the assets directory is refused', () => {
    const { project, outside } = projectFixture();
    const workspace = withClip(project);
    const sentinel = path.join(outside, 'clip.mp4');
    fs.writeFileSync(sentinel, CLIP);
    fs.symlinkSync(sentinel, path.join(workspace.assetsDir, 'linked.mp4'), 'file');

    for (const file of ['../plan.json', '../..', sentinel, 'linked.mp4']) {
      refuses(
        () => workspace.recordAsset({ file, source: SOURCE, licence: LICENCE }),
        'The asset path resolves outside the workspace assets directory.',
        'asset_outside',
      );
    }
    refuses(
      () => workspace.verifyAsset({ asset: { file: '../plan.json', digest: entryDigest(CLIP) } }),
      'The asset path resolves outside the workspace assets directory.',
      'asset_outside',
    );
  });

  test('a missing asset file is refused before any digest is read', () => {
    const { project } = projectFixture();
    const workspace = workspaceAt(project);
    workspace.ensure();

    refuses(
      () => workspace.recordAsset({ file: 'absent.mp4', source: SOURCE, licence: LICENCE }),
      'That asset file does not exist.',
      'asset_missing',
    );
  });
});

/** The digest of these bytes, for a fixture that needs one without recording an entry. */
function entryDigest(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

test('the refusals of this slice are fixed sentences, one per code', () => {
  for (const [code, sentence] of Object.entries(MESSAGES) as [string, string][]) {
    assert.equal(typeof sentence, 'string', code);
    assert.ok(sentence.length > 0, code);
    assert.equal(sentence.trim(), sentence, `${code} is one sentence without stray whitespace`);
  }
  assert.equal(new Set(Object.values(MESSAGES)).size, Object.keys(MESSAGES).length, 'no two codes share a sentence');
});
