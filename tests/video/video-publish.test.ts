'use strict';
// T22 (S12, S13, S26 — video-providers-local): the publication stage, exercised through the boundary
// a caller sees — the workspace on disk and the answer of the module.
//
// Contract under test:
// - The target table is DATA and fixes only what this package can defend: which of its own four
//   shapes each target takes, whether captions are required, whether a chapter list is required, the
//   title limit it enforces, and the duration cap of the profile the shape belongs to. No platform
//   count, resolution or upload limit is restated.
// - Every refusal is ONE fixed sentence from the module's own `MESSAGES`, naming nothing the person
//   typed and no path: no render, no publish, unknown target (naming the ids it takes), a target that
//   does not take the render's own shape, a title past the limit, a missing chapter list where the
//   target requires one, a duration past the cap, and a second target that would need another shape.
// - Several targets are allowed ONLY when every one of them takes the render's own shape; the answer
//   then writes one folder per target and says how many packages it wrote.
// - A package is `<slug>/publish/<target>/`: the render's own file copied, `metadata.json` without a
//   timestamp and with sorted keys, `description.txt`, and `tags.txt`, `chapters.txt` and
//   `thumbnail.json` when the artifact carries them. Nothing outside that folder is written, the
//   render is left untouched, and two runs over the same artifacts are the same bytes.
//
// Every directory is a scratch OS temp directory outside the worktree; no child process, network or
// provider is reached.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PUBLISH = require('../../lib/video-generation/publish.ts');
const { PROFILES } = require('../../lib/video-generation/compose/profiles.ts');
const { openWorkspace } = require('../../lib/video-generation/workspace.ts');

const SLUG = 'demo';
const VIDEO_BYTES = Buffer.from('synthetic rendered picture standing in for a real clip', 'utf8');

const scratch = [];

function scratchRoot() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-publish-')));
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

// One production under a fresh root: the workspace handle plus the root, so a test can compare what
// the production held before and after a package.
function production({ root = scratchRoot() } = {}) {
  const workspaceRoot = path.join(root, 'video');
  const workspace = openWorkspace({ root: workspaceRoot, slug: SLUG });
  workspace.ensure();
  return { root, workspaceRoot, workspace, dir: workspace.dir };
}

// The cut that was rendered: its size is what names the profile, so the shape is never guessed.
function writeTimeline(workspace, aspect = '9:16') {
  const profile = PROFILES[aspect];
  workspace.write('timeline', {
    width: profile.width,
    height: profile.height,
    fps: profile.fps,
    segments: [{ id: 'shot-1', kind: 'image', file: 'shot-01.png', duration: 12.5 }],
  });
}

// The render an engine wrote: the artifact, and the file on disk it names.
function writeRender(workspace, { duration = 12.5, bytes = VIDEO_BYTES } = {}) {
  const output = path.join(workspace.rendersDir, 'final.mp4');
  fs.writeFileSync(output, bytes);
  workspace.write('render', { engine: 'ffmpeg', output, duration });
  return output;
}

function writePublish(workspace, document) {
  workspace.write('publish', document, { replace: true });
}

// A publish document that satisfies `reels`: the tall shape, captions required, no chapters, short.
function aPublish(overrides = {}) {
  return {
    targets: ['reels'],
    title: 'Harbour at dawn',
    description: 'A thirty-second look at the harbour before the boats leave.',
    tags: ['harbour', 'dawn'],
    thumbnail: 'the harbour wall at first light, one boat, the name in the upper third',
    ...overrides,
  };
}

// The refusal a call answers: its stable code and the one sentence a person reads.
function refusalOf(run) {
  try {
    run();
  } catch (error) {
    return { code: error.code, message: error.message };
  }
  assert.fail('the call was expected to refuse');
}

// Every file under a directory, relative to it, sorted, so "nothing else was written" is a set.
function filesUnder(dir) {
  const found = [];
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path.join(current, entry.name), relative);
      else found.push(relative);
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return found.sort();
}

describe('the target table', () => {
  test('fixes the seven targets, in order', () => {
    assert.deepEqual(Object.keys(PUBLISH.TARGETS), [
      'youtube',
      'youtube-shorts',
      'tiktok',
      'reels',
      'linkedin',
      'trailer',
      'generic',
    ]);
    assert.deepEqual([...PUBLISH.TARGET_IDS], Object.keys(PUBLISH.TARGETS), 'the id list is the table');
    assert.equal(PUBLISH.MESSAGES.unknown_target.includes('youtube-shorts'), true, 'the unknown-target sentence names the ids');
  });

  test('states only shapes this package composes and its own title bound', () => {
    const aspects = Object.keys(PROFILES);
    for (const [id, target] of Object.entries(PUBLISH.TARGETS) as [string, any][]) {
      assert.equal(target.id, id, `${id} carries its own id`);
      assert.ok(target.shapes.length > 0, `${id} takes at least one shape`);
      for (const shape of target.shapes) {
        assert.ok(aspects.includes(shape), `${id} takes a shape this package composes (${shape})`);
      }
      assert.equal(typeof target.captionsRequired, 'boolean', `${id} states whether captions are required`);
      assert.ok(target.chaptersFrom === null || Number.isInteger(target.chaptersFrom), `${id} states from when chapters are required`);
      assert.ok(Number.isSafeInteger(target.titleLimit) && target.titleLimit > 0, `${id} states a title limit`);
    }
  });

  test('takes the duration cap from the profile, never from a number of its own', () => {
    for (const [aid, target] of Object.entries(PUBLISH.TARGETS) as [string, any][]) {
      for (const shape of target.shapes) {
        assert.equal(
          PUBLISH.capFor(target, shape),
          PROFILES[shape].maxDurationSeconds,
          `${aid} on ${shape} is capped by that profile`,
        );
      }
    }
  });
});

describe('the refusals', () => {
  test('refuses a production with no render artifact', () => {
    const { workspace } = production();
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'no_render');
    assert.equal(message, PUBLISH.MESSAGES.no_render);
    assert.equal(message.split('.').filter((part) => part.trim() !== '').length, 1, 'one sentence');
  });

  test('refuses a production with no publish artifact, before a folder exists', () => {
    const { workspace, dir } = production();
    writeTimeline(workspace);
    writeRender(workspace);
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'no_publish');
    assert.equal(message, PUBLISH.MESSAGES.no_publish);
    assert.equal(fs.existsSync(path.join(dir, 'publish')), false, 'no folder was created');
  });

  test('refuses a render whose shape the timeline does not declare', () => {
    const { workspace } = production();
    writeRender(workspace);
    writePublish(workspace, aPublish());
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'no_timeline');
    assert.equal(message, PUBLISH.MESSAGES.no_timeline);
  });

  test('refuses a target it does not know, naming the ids it takes', () => {
    const { workspace } = production();
    writeTimeline(workspace);
    writeRender(workspace);
    writePublish(workspace, aPublish({ targets: ['vimeo'] }));
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'unknown_target');
    assert.equal(message, PUBLISH.MESSAGES.unknown_target);
    for (const id of PUBLISH.TARGET_IDS) assert.ok(message.includes(id), `the sentence names ${id}`);
  });

  test('refuses a publish artifact that names no target', () => {
    const { workspace } = production();
    writeTimeline(workspace);
    writeRender(workspace);
    writePublish(workspace, aPublish({ targets: [] }));
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'no_targets');
    assert.equal(message, PUBLISH.MESSAGES.no_targets);
  });

  test('refuses a single target that does not take the render\'s shape, naming the shape it takes', () => {
    const { workspace } = production();
    writeTimeline(workspace, '9:16');
    writeRender(workspace);
    writePublish(workspace, aPublish({ targets: ['linkedin'] }));
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'target_shape');
    assert.equal(message, 'linkedin takes the 16:9 or 1:1 shape, and this render is 9:16.');
    assert.equal(message.split('.').filter((part) => part.trim() !== '').length, 1, 'one sentence');
  });

  test('refuses a title past the target\'s limit', () => {
    const { workspace } = production();
    writeTimeline(workspace);
    writeRender(workspace);
    writePublish(workspace, aPublish({ title: 'x'.repeat(PUBLISH.TARGETS.reels.titleLimit + 1) }));
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'title_too_long');
    assert.equal(message, 'reels takes a title of at most 100 characters, and this one is longer.');
    assert.equal(message.includes('x'), false, 'the title itself is never quoted');
  });

  test('refuses a long youtube piece with no chapters, and takes them when granted', () => {
    const { workspace, dir } = production();
    writeTimeline(workspace, '16:9');
    writeRender(workspace, { duration: 90 });
    writePublish(workspace, aPublish({ targets: ['youtube'] }));
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'chapters_required');
    assert.equal(message, 'youtube needs a chapter list, and the publish artifact has none.');
    assert.equal(fs.existsSync(path.join(dir, 'publish')), false, 'a refused target writes nothing');

    writePublish(workspace, aPublish({
      targets: ['youtube'],
      chapters: ['0:00 The harbour', '0:06 The boats', '0:11 The light'],
    }));
    const answer = PUBLISH.publishPackage({ workspace });
    assert.deepEqual(answer.targets, ['youtube']);
    assert.ok(fs.existsSync(path.join(dir, 'publish', 'youtube', 'chapters.txt')));
  });

  test('a short youtube piece is packaged without chapters, because it needs none', () => {
    // The chapter rule is this package's own, from a minute up; a short clip is never blocked by a
    // list nobody would read, and the metadata says so honestly.
    const { workspace, dir } = production();
    writeTimeline(workspace, '16:9');
    writeRender(workspace, { duration: 20 });
    writePublish(workspace, aPublish({ targets: ['youtube'] }));
    const answer = PUBLISH.publishPackage({ workspace });
    assert.deepEqual(answer.targets, ['youtube']);
    const metadata = JSON.parse(fs.readFileSync(path.join(dir, 'publish', 'youtube', 'metadata.json'), 'utf8'));
    assert.equal(metadata.chapters_required, false);
    assert.equal('chapters' in metadata, false);
    assert.equal(fs.existsSync(path.join(dir, 'publish', 'youtube', 'chapters.txt')), false);
  });

  test('refuses a render past the cap of the shape the target takes', () => {
    const { workspace } = production();
    writeTimeline(workspace, '9:16');
    writeRender(workspace, { duration: PROFILES['9:16'].maxDurationSeconds + 1 });
    writePublish(workspace, aPublish({ targets: ['tiktok'] }));
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'duration_over_cap');
    assert.equal(message, 'tiktok takes the 9:16 shape capped at 180 seconds, and this render is longer.');
  });

  test('refuses a second target that would need another shape, as a second production', () => {
    const { workspace, dir } = production();
    writeTimeline(workspace, '9:16');
    writeRender(workspace);
    writePublish(workspace, aPublish({ targets: ['reels', 'linkedin'] }));
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'second_production');
    assert.equal(
      message,
      'linkedin takes the 16:9 or 1:1 shape and this render is 9:16, so that target is a second production: nothing here crops or re-frames.',
    );
    assert.equal(fs.existsSync(path.join(dir, 'publish')), false, 'nothing is packaged for either target');
  });

  test('refuses a render artifact that names no file on disk', () => {
    const { workspace } = production();
    writeTimeline(workspace);
    workspace.write('render', { engine: 'ffmpeg', output: path.join(workspace.rendersDir, 'gone.mp4'), duration: 12.5 });
    writePublish(workspace, aPublish());
    const { code, message } = refusalOf(() => PUBLISH.publishPackage({ workspace }));
    assert.equal(code, 'render_missing');
    assert.equal(message, PUBLISH.MESSAGES.render_missing);
  });
});

describe('one package', () => {
  test('writes the render copy and the metadata the target takes, and nothing else', () => {
    const { workspace, dir } = production();
    writeTimeline(workspace, '9:16');
    const output = writeRender(workspace);
    writePublish(workspace, aPublish());

    const before = filesUnder(workspace.dir);
    const answer = PUBLISH.publishPackage({ workspace });
    const added = filesUnder(workspace.dir).filter((file) => !before.includes(file));

    assert.deepEqual(answer.targets, ['reels']);
    assert.equal(answer.packages.length, 1);
    assert.equal(answer.packages[0].target, 'reels');
    assert.equal(answer.profile, '9:16');
    assert.deepEqual(added, [
      'publish/reels/description.txt',
      'publish/reels/final.mp4',
      'publish/reels/metadata.json',
      'publish/reels/tags.txt',
      'publish/reels/thumbnail.json',
    ]);
    assert.equal(fs.readFileSync(path.join(dir, 'publish', 'reels', 'final.mp4')).equals(VIDEO_BYTES), true);
    assert.equal(fs.readFileSync(output).equals(VIDEO_BYTES), true, 'the render is untouched');
  });

  test('writes the metadata with its keys sorted and no timestamp anywhere', () => {
    const { workspace, dir } = production();
    writeTimeline(workspace, '9:16');
    writeRender(workspace);
    writePublish(workspace, aPublish({ notes: 'the harbour was closed, so the name is a credit' }));

    PUBLISH.publishPackage({ workspace });
    const text = fs.readFileSync(path.join(dir, 'publish', 'reels', 'metadata.json'), 'utf8');
    const document = JSON.parse(text);
    assert.deepEqual(Object.keys(document), [...Object.keys(document)].sort(), 'sorted JSON keys');
    assert.equal(/\d{4}-\d{2}-\d{2}T/.test(text), false, 'no timestamp');
    assert.equal(/"(?:created|updated|time|date|at)"/.test(text), false, 'no clock field');
    assert.equal(document.target, 'reels');
    assert.equal(document.title, 'Harbour at dawn');
    assert.equal(document.description, 'A thirty-second look at the harbour before the boats leave.');
    assert.equal(document.profile, '9:16');
    assert.equal(document.size, '1080x1920');
    assert.equal(document.duration, 12.5);
    assert.equal(document.video, 'final.mp4');
    assert.deepEqual(document.tags, ['harbour', 'dawn']);
    assert.equal(document.notes, 'the harbour was closed, so the name is a credit');
    assert.equal(document.captions_required, true);
    assert.equal(document.chapters_required, false);
    assert.equal(text.endsWith('\n'), true, 'the document ends with one newline');
  });

  test('writes the text files the artifact carries, one fact per line', () => {
    const { workspace, dir } = production();
    writeTimeline(workspace, '16:9');
    writeRender(workspace);
    writePublish(workspace, aPublish({
      targets: ['youtube'],
      chapters: ['0:00 The harbour', '0:06 The boats'],
    }));

    PUBLISH.publishPackage({ workspace });
    const read = (name) => fs.readFileSync(path.join(dir, 'publish', 'youtube', name), 'utf8');
    assert.equal(read('description.txt'), 'A thirty-second look at the harbour before the boats leave.\n');
    assert.equal(read('tags.txt'), 'harbour\ndawn\n');
    assert.equal(read('chapters.txt'), '0:00 The harbour\n0:06 The boats\n');
    const thumbnail = JSON.parse(read('thumbnail.json'));
    assert.equal(thumbnail.concept, 'the harbour wall at first light, one boat, the name in the upper third');
    assert.match(thumbnail.note, /concept/i, 'the thumbnail is a concept, because this package has no image tool');
  });

  test('writes no text file for an optional fact the artifact does not carry', () => {
    const { workspace, dir } = production();
    writeTimeline(workspace, '9:16');
    writeRender(workspace);
    writePublish(workspace, { targets: ['tiktok'], title: 'Harbour', description: 'The harbour at dawn.' });

    PUBLISH.publishPackage({ workspace });
    assert.deepEqual(filesUnder(path.join(dir, 'publish', 'tiktok')), [
      'description.txt',
      'final.mp4',
      'metadata.json',
    ]);
    const document = JSON.parse(fs.readFileSync(path.join(dir, 'publish', 'tiktok', 'metadata.json'), 'utf8'));
    assert.equal('tags' in document, false);
    assert.equal('chapters' in document, false);
    assert.equal('thumbnail' in document, false);
  });

  test('is the same bytes on a second run, and over a production at another path', () => {
    const first = production();
    writeTimeline(first.workspace, '9:16');
    writeRender(first.workspace);
    writePublish(first.workspace, aPublish());
    PUBLISH.publishPackage({ workspace: first.workspace });
    const read = (dir) => Object.fromEntries(
      filesUnder(path.join(dir, 'publish', 'reels')).map((file) => [file, fs.readFileSync(path.join(dir, 'publish', 'reels', file))]),
    );
    const once = read(first.dir);
    PUBLISH.publishPackage({ workspace: first.workspace });
    const twice = read(first.dir);
    assert.deepEqual(Object.keys(twice), Object.keys(once), 'the second run adds nothing');
    for (const file of Object.keys(once)) assert.equal(twice[file].equals(once[file]), true, `${file} is the same bytes`);

    const second = production();
    writeTimeline(second.workspace, '9:16');
    writeRender(second.workspace);
    writePublish(second.workspace, aPublish());
    PUBLISH.publishPackage({ workspace: second.workspace });
    const elsewhere = read(second.dir);
    for (const file of Object.keys(once)) {
      assert.equal(elsewhere[file].equals(once[file]), true, `${file} does not depend on the production's path`);
    }
  });

  test('leaves the render and every artifact exactly as they were', () => {
    const { workspace, dir } = production();
    writeTimeline(workspace, '9:16');
    const output = writeRender(workspace);
    writePublish(workspace, aPublish());
    const renderBefore = fs.readFileSync(workspace.pathFor('render'), 'utf8');
    const publishBefore = fs.readFileSync(workspace.pathFor('publish'), 'utf8');
    const timelineBefore = fs.readFileSync(workspace.pathFor('timeline'), 'utf8');
    const videoBefore = fs.readFileSync(output);
    const rendersBefore = filesUnder(workspace.rendersDir);

    PUBLISH.publishPackage({ workspace });

    assert.equal(fs.readFileSync(workspace.pathFor('render'), 'utf8'), renderBefore);
    assert.equal(fs.readFileSync(workspace.pathFor('publish'), 'utf8'), publishBefore);
    assert.equal(fs.readFileSync(workspace.pathFor('timeline'), 'utf8'), timelineBefore);
    assert.equal(fs.readFileSync(output).equals(videoBefore), true, 'the render file is never deleted or rewritten');
    assert.deepEqual(filesUnder(workspace.rendersDir), rendersBefore, 'no scratch file is left in renders/');
    assert.ok(fs.existsSync(path.join(dir, 'renders', 'final.mp4')), 'the render stays where the artifact named it');
  });
});

describe('several targets', () => {
  const tall = ['youtube-shorts', 'tiktok', 'reels'];

  test('packages every target that shares the render\'s shape and says how many', () => {
    const { workspace, dir } = production();
    writeTimeline(workspace, '9:16');
    writeRender(workspace);
    writePublish(workspace, aPublish({ targets: tall }));

    const answer = PUBLISH.publishPackage({ workspace });
    assert.deepEqual(answer.targets, tall);
    assert.equal(answer.packages.length, 3);
    for (const id of tall) {
      assert.deepEqual(filesUnder(path.join(dir, 'publish', id)), [
        'description.txt',
        'final.mp4',
        'metadata.json',
        'tags.txt',
        'thumbnail.json',
      ], `${id} holds one package`);
      assert.equal(
        fs.readFileSync(path.join(dir, 'publish', id, 'final.mp4')).equals(VIDEO_BYTES),
        true,
        `${id} holds the same copy`,
      );
      const document = JSON.parse(fs.readFileSync(path.join(dir, 'publish', id, 'metadata.json'), 'utf8'));
      assert.equal(document.target, id, 'the metadata names its own target');
    }
  });

  test('names each target once when the artifact repeats one', () => {
    const { workspace } = production();
    writeTimeline(workspace, '9:16');
    writeRender(workspace);
    writePublish(workspace, aPublish({ targets: ['reels', 'reels'] }));
    const answer = PUBLISH.publishPackage({ workspace });
    assert.deepEqual(answer.targets, ['reels']);
  });

  test('refuses the whole package when one of the targets needs another shape', () => {
    const { workspace, dir } = production();
    writeTimeline(workspace, '9:16');
    writeRender(workspace);
    writePublish(workspace, aPublish({ targets: ['reels', 'reels', 'trailer'] }));
    assert.throws(() => PUBLISH.publishPackage({ workspace }), /second production/);
    assert.equal(fs.existsSync(path.join(dir, 'publish')), false, 'not even the target that would fit is written');
  });
});
