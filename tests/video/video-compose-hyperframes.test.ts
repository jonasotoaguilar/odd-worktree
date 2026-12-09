'use strict';
// T7 (S5 — video-generation): the HyperFrames engine as the OPTIONAL second renderer.
//
// Contract under test:
// - The package version is PINNED (`hyperframes@0.7.17`) and every step runs through ONE fixed
//   argv: `npx --yes hyperframes@0.7.17 lint --json`, `... validate --json` (plus `--no-contrast`
//   only when asked), `... inspect --json` and `... render --output <file> --fps <n> --quality
//   <quality>`, each with its own bound and with the workspace as the child's `cwd`. No argv is ever
//   a shell string.
// - `inspect` stands between `validate` and `render`, because lint and validate read the document
//   and cannot see a collapsed layout. A non-empty finding set is a defect, and so is an answer this
//   pass cannot read at all (JSON that does not parse, a shape with no finding set, `ok: false`).
//   Either way the render never runs, and the refusal is one fixed sentence.
// - `doctor` asks `node --version`, `ffmpeg -version` and `npx --yes hyperframes@0.7.17 doctor
//   --json`, parses the Node major (>= 22) and answers ONE structured blocker per missing piece
//   with a fixed sentence naming it. A host below Node 22 is refused as `node` and `npx` is not
//   asked at all.
// - `materializeWorkspace` writes `index.html`, `hyperframes.json`, `meta.json`, `package.json` and
//   copies the named assets into `assets/`, byte for byte, with no clock and a stable key order: the
//   same input answers the same bytes. A source outside the injected assets directory, a link, a
//   name that is not one segment and a duplicate name are refused before anything is written.
//   `hyperframes.json` is the engine's own project manifest — schema, registry and three folder
//   paths, all fixed strings — and holds no version of ours, because the pin is the package spec of
//   the `npx` call and the only place a version decides what runs.
// - The composition HTML is agent-authored and runs in a headless browser, so it is REFUSED before
//   a byte is written when it references a remote resource (a `src`, `href`, `srcset`, `url(...)` or
//   `@import` that starts with `http:`, `https:` or `//`, and `data:` for a script), a `file:` URL,
//   a `..` segment, or a script that is not a relative path under `assets/`; and an HTML larger than
//   1 MiB is refused.
// - `renderHyperframes` runs doctor, materialize, lint, validate and render and STOPS at the first
//   failing step with `{ ok: false, step, sentence, tail }`, the tail being the last 2000 characters
//   of stderr with no home path in it. It NEVER falls back to ffmpeg, and every result declares
//   `determinism: 'not guaranteed'`.
//
// Every fixture lives in a scratch OS temp directory outside the worktree and is removed here.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WorkspaceError } = require('../../lib/video-generation/errors.ts');
const {
  HYPERFRAMES_VERSION,
  doctor,
  materializeWorkspace,
  renderHyperframes,
} = require('../../lib/video-generation/compose/hyperframes.ts');

// The sentences this module refuses by, stated verbatim: one per code.
const HTML_INVALID = 'The composition HTML must be a non-empty string.';
const HTML_TOO_LARGE = 'The composition HTML is larger than 1 MiB, so no workspace was written.';
const HTML_REMOTE = 'The composition HTML references a remote resource, so no workspace was written.';
const HTML_FILE_URL = 'The composition HTML references a file: URL, so no workspace was written.';
const HTML_SCRIPT =
  'The composition HTML loads a script that is not a relative path under assets/, so no workspace was written.';
const HTML_PARENT = 'The composition HTML references a path with a .. segment, so no workspace was written.';
const DIRECTORY_INVALID = 'The workspace directory must be a path to a directory that can be written.';
const NAME_INVALID = 'The asset file name must be one path segment of lowercase letters, digits, dashes and dots.';
const NAME_DUPLICATE = 'Each asset file name must appear once.';
const FILES_INVALID = 'The assets to copy must be named files with a source.';
const SOURCE_INVALID = 'The asset sources need the directory they are resolved against.';
const ASSET_LINK = 'An asset source that is a link is not copied, so no workspace was written.';
const META_INVALID = 'The composition metadata must be an object.';
const RUNNER_INVALID = 'HyperFrames needs a runner to call npx.';
const PROBE_INVALID = 'HyperFrames needs a probe that reads a duration.';
const OUTPUT_INVALID = 'The render output must be a file path.';
const FPS_INVALID = 'The render frame rate must be a positive whole number.';
const QUALITY_INVALID = 'The render quality must be draft, standard or high.';
const LINT_REFUSED = 'HyperFrames lint refused the composition.';
const VALIDATE_REFUSED = 'HyperFrames validate refused the composition.';
const INSPECT_REFUSED = 'HyperFrames inspect did not clear the composition layout, so no video was rendered.';
const RENDER_FAILED = 'HyperFrames render did not produce the video.';
const PROBE_FAILED = 'The rendered video duration could not be read.';
const ASSET_MISSING = 'That asset file does not exist.';
const ASSET_OUTSIDE = 'The asset path resolves outside the workspace assets directory.';

// The four blockers, each one sentence naming its own piece.
const NODE_SENTENCE = 'HyperFrames needs Node 22 or later; install Node 22 and run this again.';
const FFMPEG_SENTENCE = 'HyperFrames needs ffmpeg; install ffmpeg and run this again.';
const NPX_SENTENCE = 'HyperFrames needs npx from Node 22 or later; install Node 22 and run this again.';
const HYPERFRAMES_SENTENCE = `HyperFrames ${HYPERFRAMES_VERSION} is not available through npx; install it and run this again.`;

// Every scratch directory this suite opens lives outside the worktree and is removed here.
const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-hyperframes-')));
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

/** A source assets directory: one clip at the top and one logo one level down. */
function assetsFixture() {
  const base = scratchDir();
  const dir = path.join(base, 'assets');
  fs.mkdirSync(path.join(dir, 'img'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'clip.mp4'), 'clip-bytes');
  fs.writeFileSync(path.join(dir, 'img/logo.png'), 'logo-bytes');
  fs.writeFileSync(path.join(base, 'outside.mp4'), 'outside-bytes');
  return dir;
}

/** The files every materialize case copies. */
function copyFiles() {
  return [
    { name: 'clip.mp4', from: 'clip.mp4' },
    { name: 'logo.png', from: 'img/logo.png' },
  ];
}

/** The injected runner: records every call and answers per binary. */
function fakeRun(answers = {}) {
  const calls = [];
  const run = async (bin, argv, opts) => {
    calls.push({ bin, argv, opts });
    const answer = answers[bin];
    if (typeof answer === 'function') return answer(bin, argv, opts, calls);
    if (answer === undefined) return { status: 0, stdout: '', stderr: '', error: null };
    if (answer instanceof Error) throw answer;
    return answer;
  };
  run.calls = calls;
  return run;
}

const OK = { status: 0, stdout: '', stderr: '', error: null };

function spawnError(code, message) {
  const error: any = new Error(message);
  error.code = code;
  return error;
}

/** The cleared inspect answer: JSON carrying an explicitly empty finding set. */
const INSPECT_CLEARED = '{"findings":[]}\n';

/** A host where every piece of the runtime is there, and inspect finds nothing. */
function healthyRun(extra = {}) {
  return fakeRun({
    node: { status: 0, stdout: 'v22.11.0\n', stderr: '', error: null },
    ffmpeg: { status: 0, stdout: 'ffmpeg version 6.1.1-static\n', stderr: '', error: null },
    npx: (bin, argv) => {
      if (argv.includes('doctor')) return { status: 0, stdout: '{"version":"0.7.17","ok":true}\n', stderr: '', error: null };
      if (argv.includes('inspect')) return { status: 0, stdout: INSPECT_CLEARED, stderr: '', error: null };
      return OK;
    },
    ...extra,
  });
}

/** The injected probe: one duration per file, and the paths it was asked about. */
function fakeProbe(answers = {}) {
  const calls = [];
  const probe = async (file) => {
    calls.push(file);
    const answer = answers[path.basename(file)];
    if (typeof answer === 'function') return answer(file);
    return answer;
  };
  probe.calls = calls;
  return probe;
}

function refusesSync(call, message, code?) {
  assert.throws(call, (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.message, message);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

async function refuses(call, message, code?) {
  await assert.rejects(call, (error) => {
    assert.ok(error instanceof WorkspaceError, `expected a WorkspaceError, got ${error && error.name}`);
    assert.equal(error.message, message);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

const COMPOSITION = '<!-- video composition -->\n<h1 data-hyperframes>Scene one</h1>\n';

/** The three workspace documents, stated once so every byte is pinned. */
const HYPERFRAMES_JSON = [
  '{',
  '  "$schema": "https://hyperframes.heygen.com/schema/hyperframes.json",',
  '  "paths": {',
  '    "assets": "assets",',
  '    "blocks": "compositions",',
  '    "components": "compositions/components"',
  '  },',
  '  "registry": "https://raw.githubusercontent.com/heygen-com/hyperframes/main/registry"',
  '}',
  '',
].join('\n');
const META_JSON = '{\n  "height": 1920,\n  "title": "Scene one",\n  "width": 1080\n}\n';
const PACKAGE_JSON = '{\n  "name": "video-composition",\n  "private": true,\n  "version": "1.0.0"\n}\n';

describe('the pinned HyperFrames runtime', () => {
  test('the version is frozen at the pinned one', () => {
    assert.equal(HYPERFRAMES_VERSION, '0.7.17');
  });

  test('doctor asks node, ffmpeg and the pinned package, and reports each of them', async () => {
    const run = healthyRun();
    const result = await doctor({ run });
    assert.deepEqual(run.calls, [
      { bin: 'node', argv: ['--version'], opts: { timeoutMs: 30000 } },
      { bin: 'ffmpeg', argv: ['-version'], opts: { timeoutMs: 30000 } },
      {
        bin: 'npx',
        argv: ['--yes', 'hyperframes@0.7.17', 'doctor', '--json'],
        opts: { timeoutMs: 300000 },
      },
    ]);
    assert.equal(result.ok, true);
    assert.deepEqual(result.node, { ok: true, version: '22.11.0' });
    assert.deepEqual(result.ffmpeg, { ok: true, version: '6.1.1-static' });
    assert.deepEqual(result.hyperframes, { ok: true, version: '0.7.17' });
    assert.deepEqual(result.blockers, []);
  });

  test('a cwd is carried only when the caller names one', async () => {
    const run = healthyRun();
    await doctor({ run });
    for (const call of run.calls) assert.equal(Object.prototype.hasOwnProperty.call(call.opts, 'cwd'), false);
    const workdir = scratchDir();
    const again = healthyRun();
    await doctor({ run: again, cwd: workdir });
    for (const call of again.calls) assert.equal(call.opts.cwd, workdir);
    assert.deepEqual(again.calls[0].opts, { timeoutMs: 30000, cwd: workdir });
  });

  test('an offline doctor asks npx not to install, and the plain argv is untouched', async () => {
    const offline = healthyRun();
    const offlineResult = await doctor({ run: offline, offline: true });
    assert.equal(offlineResult.ok, true);
    assert.deepEqual(
      offline.calls.find((call) => call.bin === 'npx').argv,
      ['--no-install', '--yes', 'hyperframes@0.7.17', 'doctor', '--json'],
      '--no-install sits immediately after npx',
    );
    assert.deepEqual(
      offline.calls.find((call) => call.bin === 'npx').opts,
      { timeoutMs: 300000 },
      'and the bound is the one it always was',
    );
    assert.deepEqual(offline.calls.slice(0, 2).map((call) => call.bin), ['node', 'ffmpeg'], 'node and ffmpeg are asked as before');

    // Without the flag nothing about the argv changed.
    const online = healthyRun();
    assert.equal((await doctor({ run: online })).ok, true);
    assert.deepEqual(
      online.calls.find((call) => call.bin === 'npx').argv,
      ['--yes', 'hyperframes@0.7.17', 'doctor', '--json'],
    );
  });

  test('an offline doctor still tells a missing package apart from a missing npx', async () => {
    const missingPackage = healthyRun({ npx: { status: 1, stdout: '', stderr: 'npm error 404 Not Found', error: null } });
    assert.deepEqual((await doctor({ run: missingPackage, offline: true })).blockers, [
      { piece: 'hyperframes', sentence: HYPERFRAMES_SENTENCE },
    ]);

    const missingNpx = healthyRun({ npx: { status: null, stdout: '', stderr: '', error: spawnError('ENOENT', 'spawn npx ENOENT') } });
    assert.deepEqual((await doctor({ run: missingNpx, offline: true })).blockers, [
      { piece: 'npx', sentence: NPX_SENTENCE },
    ]);
  });

  test('Node 20 is refused as the node piece, and npx is never asked', async () => {
    const run = healthyRun({ node: { status: 0, stdout: 'v20.11.0\n', stderr: '', error: null } });
    const result = await doctor({ run });
    assert.equal(result.ok, false);
    assert.deepEqual(result.node, { ok: false, version: '20.11.0' });
    assert.deepEqual(result.hyperframes, { ok: false, version: null });
    assert.deepEqual(result.blockers, [{ piece: 'node', sentence: NODE_SENTENCE }]);
    assert.deepEqual(run.calls.map((call) => call.bin), ['node', 'ffmpeg']);
  });

  test('each missing piece is one structured blocker with its own fixed sentence', async () => {
    const cases = [
      {
        piece: 'node',
        sentence: NODE_SENTENCE,
        answers: { node: { status: 1, stdout: '', stderr: 'not found', error: null } },
        asked: ['node', 'ffmpeg'],
      },
      {
        piece: 'node',
        sentence: NODE_SENTENCE,
        answers: { node: { status: null, stdout: '', stderr: '', error: spawnError('ENOENT', 'spawn node ENOENT') } },
        asked: ['node', 'ffmpeg'],
      },
      {
        piece: 'ffmpeg',
        sentence: FFMPEG_SENTENCE,
        answers: { ffmpeg: { status: null, stdout: '', stderr: '', error: spawnError('ENOENT', 'spawn ffmpeg ENOENT') } },
        asked: ['node', 'ffmpeg', 'npx'],
      },
      {
        piece: 'npx',
        sentence: NPX_SENTENCE,
        answers: { npx: { status: null, stdout: '', stderr: '', error: spawnError('ENOENT', 'spawn npx ENOENT') } },
        asked: ['node', 'ffmpeg', 'npx'],
      },
      {
        piece: 'hyperframes',
        sentence: HYPERFRAMES_SENTENCE,
        answers: { npx: { status: 1, stdout: '', stderr: 'npm error 404 Not Found', error: null } },
        asked: ['node', 'ffmpeg', 'npx'],
      },
    ];
    for (const fixture of cases) {
      const run = healthyRun(fixture.answers);
      const result = await doctor({ run });
      assert.equal(result.ok, false, fixture.piece);
      assert.deepEqual(result.blockers, [{ piece: fixture.piece, sentence: fixture.sentence }]);
      assert.deepEqual(run.calls.map((call) => call.bin), fixture.asked);
    }
  });

  test('a Node that cannot answer the version question is not read as healthy', async () => {
    const run = healthyRun({ node: { status: 0, stdout: 'not a version', stderr: '', error: null } });
    const result = await doctor({ run });
    assert.deepEqual(result.node, { ok: false, version: null });
    assert.deepEqual(result.blockers, [{ piece: 'node', sentence: NODE_SENTENCE }]);
  });

  test('two missing pieces answer two blockers in the fixed order', async () => {
    const run = healthyRun({
      ffmpeg: { status: 1, stdout: '', stderr: 'no ffmpeg', error: null },
      npx: { status: 1, stdout: '', stderr: 'npm error', error: null },
    });
    const result = await doctor({ run });
    assert.deepEqual(result.blockers, [
      { piece: 'ffmpeg', sentence: FFMPEG_SENTENCE },
      { piece: 'hyperframes', sentence: HYPERFRAMES_SENTENCE },
    ]);
  });

  test('doctor refuses without a runner instead of assuming a healthy runtime', async () => {
    await refuses(doctor({}), RUNNER_INVALID, 'runner_invalid');
  });
});

describe('the materialized workspace', () => {
  test('four deterministic documents and the copied assets', () => {
    const assetsDir = assetsFixture();
    const directory = path.join(scratch[0], 'workspace');
    const result = materializeWorkspace({
      directory,
      html: COMPOSITION,
      files: copyFiles(),
      meta: { title: 'Scene one', width: 1080, height: 1920 },
      assetsDir,
    });
    assert.deepEqual(result, {
      directory,
      assetsDir: path.join(directory, 'assets'),
      assets: ['clip.mp4', 'logo.png'],
    });
    assert.equal(fs.readFileSync(path.join(directory, 'index.html'), 'utf8'), COMPOSITION);
    assert.equal(fs.readFileSync(path.join(directory, 'hyperframes.json'), 'utf8'), HYPERFRAMES_JSON);
    // The project manifest is the engine's own document, and nothing of ours: the pin lives in the
    // package spec of the npx call, so this file cannot disagree with the engine that really runs.
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'hyperframes.json'), 'utf8'));
    assert.deepEqual(manifest, {
      $schema: 'https://hyperframes.heygen.com/schema/hyperframes.json',
      registry: 'https://raw.githubusercontent.com/heygen-com/hyperframes/main/registry',
      paths: { blocks: 'compositions', components: 'compositions/components', assets: 'assets' },
    });
    assert.equal(Object.prototype.hasOwnProperty.call(manifest, 'version'), false, 'no version of ours');
    assert.equal(JSON.stringify(manifest).includes(HYPERFRAMES_VERSION), false, 'the pin is not written here');
    assert.equal(fs.readFileSync(path.join(directory, 'meta.json'), 'utf8'), META_JSON);
    assert.equal(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'), PACKAGE_JSON);
    assert.equal(fs.readFileSync(path.join(directory, 'assets/clip.mp4'), 'utf8'), 'clip-bytes');
    assert.equal(fs.readFileSync(path.join(directory, 'assets/logo.png'), 'utf8'), 'logo-bytes');
    assert.equal(fs.lstatSync(path.join(directory, 'assets/clip.mp4')).isFile(), true);
    assert.equal(fs.lstatSync(path.join(directory, 'assets/clip.mp4')).isSymbolicLink(), false);
    assert.deepEqual(fs.readdirSync(directory).sort(), [
      'assets',
      'hyperframes.json',
      'index.html',
      'meta.json',
      'package.json',
    ]);
  });

  test('the same input answers the same bytes, whichever order the meta keys came in', () => {
    const assetsDir = assetsFixture();
    const first = path.join(scratch[0], 'one');
    const second = path.join(scratch[0], 'two');
    materializeWorkspace({
      directory: first,
      html: COMPOSITION,
      files: copyFiles(),
      meta: { title: 'Scene one', width: 1080, height: 1920 },
      assetsDir,
    });
    materializeWorkspace({
      directory: second,
      html: COMPOSITION,
      files: copyFiles(),
      meta: { height: 1920, width: 1080, title: 'Scene one' },
      assetsDir,
    });
    for (const name of ['index.html', 'hyperframes.json', 'meta.json', 'package.json', 'assets/clip.mp4']) {
      assert.deepEqual(
        fs.readFileSync(path.join(first, name)),
        fs.readFileSync(path.join(second, name)),
        name,
      );
    }
    // No clock and no host is written anywhere: a rerun is the same bytes, not merely the same shape.
    assert.equal(/\d{4}-\d{2}-\d{2}T/.test(fs.readFileSync(path.join(first, 'meta.json'), 'utf8')), false);
    assert.equal(fs.readFileSync(path.join(first, 'meta.json'), 'utf8').includes(os.hostname()), false);
  });

  test('the project manifest is the same bytes on every materialization', () => {
    const assetsDir = assetsFixture();
    const first = path.join(scratch[0], 'manifest-one');
    const second = path.join(scratch[0], 'manifest-two');
    const third = path.join(scratch[0], 'manifest-three');
    materializeWorkspace({ directory: first, html: COMPOSITION, files: copyFiles(), assetsDir });
    materializeWorkspace({ directory: second, html: COMPOSITION, files: copyFiles(), assetsDir });
    // Different metadata, different assets: the manifest is the same document, not the same shape.
    materializeWorkspace({ directory: third, html: COMPOSITION, meta: { title: 'Another scene' } });
    assert.deepEqual(
      fs.readFileSync(path.join(first, 'hyperframes.json')),
      fs.readFileSync(path.join(second, 'hyperframes.json')),
    );
    assert.deepEqual(
      fs.readFileSync(path.join(first, 'hyperframes.json')),
      fs.readFileSync(path.join(third, 'hyperframes.json')),
    );
  });

  test('a workspace with no assets still gets an empty assets folder and an empty meta', () => {
    const directory = path.join(scratchDir(), 'bare');
    materializeWorkspace({ directory, html: COMPOSITION });
    assert.equal(fs.readFileSync(path.join(directory, 'meta.json'), 'utf8'), '{}\n');
    assert.deepEqual(fs.readdirSync(path.join(directory, 'assets')), []);
  });

  test('an HTML over 1 MiB is refused before anything is written', () => {
    const directory = path.join(scratchDir(), 'too-large');
    const html = 'a'.repeat(1024 * 1024 + 1);
    refusesSync(() => materializeWorkspace({ directory, html }), HTML_TOO_LARGE, 'html_too_large');
    assert.equal(fs.existsSync(directory), false);
    // Exactly 1 MiB is the largest composition the engine is handed.
    materializeWorkspace({ directory, html: 'a'.repeat(1024 * 1024) });
    assert.equal(fs.statSync(path.join(directory, 'index.html')).size, 1024 * 1024);
  });

  test('an HTML that is not a non-empty string is refused', () => {
    const directory = path.join(scratchDir(), 'no-html');
    for (const html of [undefined, '', '   ', 42, null]) {
      refusesSync(() => materializeWorkspace({ directory, html }), HTML_INVALID, 'html_invalid');
    }
    assert.equal(fs.existsSync(directory), false);
  });

  test('the metadata must be an object', () => {
    const directory = path.join(scratchDir(), 'bad-meta');
    refusesSync(() => materializeWorkspace({ directory, html: COMPOSITION, meta: 'x' }), META_INVALID, 'meta_invalid');
    refusesSync(() => materializeWorkspace({ directory, html: COMPOSITION, meta: [] }), META_INVALID, 'meta_invalid');
    assert.equal(fs.existsSync(directory), false);
  });

  test('the directory must be a path this module can write', () => {
    refusesSync(() => materializeWorkspace({ html: COMPOSITION }), DIRECTORY_INVALID, 'directory_invalid');
    refusesSync(() => materializeWorkspace({ directory: '', html: COMPOSITION }), DIRECTORY_INVALID);
    const file = path.join(scratchDir(), 'a-file');
    fs.writeFileSync(file, 'x');
    refusesSync(() => materializeWorkspace({ directory: file, html: COMPOSITION }), DIRECTORY_INVALID);
  });
});

describe('the HTML refusal table', () => {
  const REFUSED = [
    { rule: 'an http: src', html: '<img src="http://example.com/a.png">', message: HTML_REMOTE, code: 'html_remote' },
    { rule: 'an https: href', html: '<link href="https://example.com/a.css" rel="stylesheet">', message: HTML_REMOTE },
    { rule: 'a protocol-relative src', html: '<img src="//example.com/a.png">', message: HTML_REMOTE },
    { rule: 'a remote srcset candidate', html: '<img srcset="assets/a.png 1x, https://example.com/b.png 2x">', message: HTML_REMOTE },
    { rule: 'a remote url(...)', html: '<style>body { background: url(https://example.com/bg.png); }</style>', message: HTML_REMOTE },
    { rule: 'an @import of a remote sheet', html: '<style>@import "https://example.com/x.css";</style>', message: HTML_REMOTE },
    { rule: 'an @import url(...) of a remote sheet', html: '<style>@import url(//example.com/x.css);</style>', message: HTML_REMOTE },
    { rule: 'a data: script', html: '<script src="data:text/javascript,alert(1)"></script>', message: HTML_REMOTE },
    { rule: 'a script outside assets/', html: '<script src="main.js"></script>', message: HTML_SCRIPT, code: 'html_script' },
    { rule: 'an absolute script', html: '<script src="/main.js"></script>', message: HTML_SCRIPT },
    { rule: 'a script under another folder', html: '<script src="scripts/main.js"></script>', message: HTML_SCRIPT },
    { rule: 'a file: URL', html: '<img src="file:///etc/passwd">', message: HTML_FILE_URL, code: 'html_file_url' },
    { rule: 'a .. segment', html: '<img src="../secret.png">', message: HTML_PARENT, code: 'html_parent' },
    { rule: 'a .. segment inside assets/', html: '<script src="assets/../x.js"></script>', message: HTML_SCRIPT },
  ];

  for (const fixture of REFUSED) {
    test(`${fixture.rule} is refused before anything is written`, () => {
      const assetsDir = assetsFixture();
      const directory = path.join(scratch[0], 'refused');
      refusesSync(
        () => materializeWorkspace({ directory, html: fixture.html, files: copyFiles(), assetsDir }),
        fixture.message,
        fixture.code,
      );
      assert.equal(fs.existsSync(directory), false);
    });
  }

  test('a composition that only reaches relative assets is written', () => {
    const assetsDir = assetsFixture();
    const directory = path.join(scratch[0], 'clean');
    const html = [
      '<link rel="stylesheet" href="assets/style.css">',
      '<img src="assets/logo.png" srcset="assets/logo.png 1x, assets/clip.mp4 2x">',
      '<style>@import "assets/base.css"; body { background: url(assets/bg.png); }</style>',
      '<script src="assets/main.js"></script>',
      '<a href="#scene-two">Next</a>',
      '<script>const el = document.querySelector("h1");</script>',
    ].join('\n');
    materializeWorkspace({ directory, html, files: copyFiles(), assetsDir });
    assert.equal(fs.readFileSync(path.join(directory, 'index.html'), 'utf8'), html);
  });
});

describe('the asset copy', () => {
  test('a source outside the injected assets directory is refused', () => {
    const assetsDir = assetsFixture();
    const directory = path.join(scratch[0], 'escape');
    for (const from of ['../outside.mp4', '/etc/passwd', 'img/../../outside.mp4']) {
      refusesSync(
        () => materializeWorkspace({ directory, html: COMPOSITION, files: [{ name: 'outside.mp4', from }], assetsDir }),
        ASSET_OUTSIDE,
        'asset_outside',
      );
    }
    assert.equal(fs.existsSync(directory), false);
  });

  test('a source that does not exist is refused', () => {
    const assetsDir = assetsFixture();
    const directory = path.join(scratch[0], 'missing');
    refusesSync(
      () => materializeWorkspace({ directory, html: COMPOSITION, files: [{ name: 'gone.mp4', from: 'gone.mp4' }], assetsDir }),
      ASSET_MISSING,
      'asset_missing',
    );
    // A folder is not a file that can be copied.
    refusesSync(
      () => materializeWorkspace({ directory, html: COMPOSITION, files: [{ name: 'img.mp4', from: 'img' }], assetsDir }),
      ASSET_MISSING,
    );
    assert.equal(fs.existsSync(directory), false);
  });

  test('a link is never copied, even when it points inside the assets directory', () => {
    const assetsDir = assetsFixture();
    fs.symlinkSync(path.join(assetsDir, 'clip.mp4'), path.join(assetsDir, 'link.mp4'));
    const directory = path.join(scratch[0], 'linked');
    refusesSync(
      () => materializeWorkspace({ directory, html: COMPOSITION, files: [{ name: 'link.mp4', from: 'link.mp4' }], assetsDir }),
      ASSET_LINK,
      'asset_link',
    );
    assert.equal(fs.existsSync(directory), false);
  });

  test('the sources must be resolved against a directory the caller names', () => {
    const assetsDir = assetsFixture();
    const directory = path.join(scratch[0], 'no-base');
    for (const assetsDirValue of [undefined, '', '   ']) {
      refusesSync(
        () => materializeWorkspace({ directory, html: COMPOSITION, files: copyFiles(), assetsDir: assetsDirValue }),
        SOURCE_INVALID,
        'source_invalid',
      );
    }
    assert.equal(fs.existsSync(directory), false);
    // The injected directory is the only base a source may be reached through.
    materializeWorkspace({ directory, html: COMPOSITION, files: copyFiles(), assetsDir });
  });

  test('a name must be one path segment and must appear once', () => {
    const assetsDir = assetsFixture();
    const directory = path.join(scratch[0], 'names');
    for (const name of ['img/logo.png', '../logo.png', 'LOGO.png', 'logo png', 'logo.png ']) {
      refusesSync(
        () => materializeWorkspace({ directory, html: COMPOSITION, files: [{ name, from: 'img/logo.png' }], assetsDir }),
        NAME_INVALID,
        'name_invalid',
      );
    }
    refusesSync(
      () => materializeWorkspace({
        directory,
        html: COMPOSITION,
        files: [{ name: 'clip.mp4', from: 'clip.mp4' }, { name: 'clip.mp4', from: 'img/logo.png' }],
        assetsDir,
      }),
      NAME_DUPLICATE,
      'name_duplicate',
    );
    assert.equal(fs.existsSync(directory), false);
  });

  test('the file list itself is checked', () => {
    const assetsDir = assetsFixture();
    const directory = path.join(scratch[0], 'files');
    for (const files of ['clip.mp4', [{}], [{ name: 'clip.mp4' }], [{ from: 'clip.mp4' }], [{ name: '', from: 'clip.mp4' }], [null]]) {
      refusesSync(
        () => materializeWorkspace({ directory, html: COMPOSITION, files, assetsDir }),
        FILES_INVALID,
        'files_invalid',
      );
    }
    // One entry that is fine and one that is not is still refused.
    refusesSync(
      () => materializeWorkspace({ directory, html: COMPOSITION, files: [...copyFiles(), 7], assetsDir }),
      FILES_INVALID,
    );
    assert.equal(fs.existsSync(directory), false);
  });
});

describe('the render pipeline', () => {
  /** The one composition every render case starts from. */
  function renderInput(overrides = {}) {
    const assetsDir = assetsFixture();
    const directory = path.join(scratch[0], 'workspace');
    return {
      directory,
      html: COMPOSITION,
      files: copyFiles(),
      meta: { title: 'Scene one', width: 1080, height: 1920 },
      assetsDir,
      output: path.join(scratch[0], 'renders', 'out.mp4'),
      fps: 30,
      quality: 'standard',
      ...overrides,
    };
  }

  test('a successful render asks the five steps with exact argv and reports the probed duration', async () => {
    const input = renderInput();
    const run = healthyRun();
    const probe = fakeProbe({ 'out.mp4': { duration: 7.5 } });
    const result = await renderHyperframes({ ...input, run, probe });

    assert.deepEqual(run.calls, [
      { bin: 'node', argv: ['--version'], opts: { timeoutMs: 30000 } },
      { bin: 'ffmpeg', argv: ['-version'], opts: { timeoutMs: 30000 } },
      { bin: 'npx', argv: ['--yes', 'hyperframes@0.7.17', 'doctor', '--json'], opts: { timeoutMs: 300000 } },
      {
        bin: 'npx',
        argv: ['--yes', 'hyperframes@0.7.17', 'lint', '--json'],
        opts: { timeoutMs: 120000, cwd: input.directory },
      },
      {
        bin: 'npx',
        argv: ['--yes', 'hyperframes@0.7.17', 'validate', '--json'],
        opts: { timeoutMs: 120000, cwd: input.directory },
      },
      {
        bin: 'npx',
        argv: ['--yes', 'hyperframes@0.7.17', 'inspect', '--json'],
        opts: { timeoutMs: 600000, cwd: input.directory },
      },
      {
        bin: 'npx',
        argv: [
          '--yes', 'hyperframes@0.7.17', 'render',
          '--output', input.output,
          '--fps', '30',
          '--quality', 'standard',
        ],
        opts: { timeoutMs: 1800000, cwd: input.directory },
      },
    ]);
    assert.deepEqual(result, {
      ok: true,
      engine: 'hyperframes',
      determinism: 'not guaranteed',
      output: input.output,
      duration: 7.5,
    });
    assert.deepEqual(probe.calls, [input.output]);
    // The workspace the child rendered is the one materialize wrote.
    assert.equal(fs.readFileSync(path.join(input.directory, 'index.html'), 'utf8'), COMPOSITION);
    assert.equal(fs.readFileSync(path.join(input.directory, 'assets/clip.mp4'), 'utf8'), 'clip-bytes');
  });

  test('the probe may answer bare seconds as well as an object', async () => {
    const input = renderInput();
    const result = await renderHyperframes({ ...input, run: healthyRun(), probe: fakeProbe({ 'out.mp4': 3.25 }) });
    assert.equal(result.duration, 3.25);
  });

  test('a relative output is resolved once, and the child is told the same path', async () => {
    const input = renderInput({ output: 'renders/relative.mp4' });
    const run = healthyRun();
    const probe = fakeProbe({ 'relative.mp4': 2 });
    const result = await renderHyperframes({ ...input, run, probe });
    const renderCall = run.calls[run.calls.length - 1];
    assert.equal(renderCall.argv[renderCall.argv.indexOf('--output') + 1], path.resolve('renders/relative.mp4'));
    assert.equal(result.output, path.resolve('renders/relative.mp4'));
    assert.deepEqual(probe.calls, [path.resolve('renders/relative.mp4')]);
  });

  test('--no-contrast reaches validate only when the caller asks for it', async () => {
    const input = renderInput();
    const plain = healthyRun();
    await renderHyperframes({ ...input, run: plain, probe: fakeProbe({ 'out.mp4': 1 }) });
    assert.equal(plain.calls.some((call) => call.argv.includes('--no-contrast')), false);

    const asked = healthyRun();
    const directory = path.join(scratch[0], 'workspace-2');
    await renderHyperframes({
      ...input,
      directory,
      noContrast: true,
      run: asked,
      probe: fakeProbe({ 'out.mp4': 1 }),
    });
    const validate = asked.calls.find((call) => call.argv.includes('validate'));
    assert.deepEqual(validate.argv, ['--yes', 'hyperframes@0.7.17', 'validate', '--json', '--no-contrast']);
  });

  test('the quality is one of the closed set, and standard is the default', async () => {
    const input = renderInput();
    const defaulted = healthyRun();
    await renderHyperframes({ ...input, quality: undefined, run: defaulted, probe: fakeProbe({ 'out.mp4': 1 }) });
    const renderCall = (calls) => calls.find((call) => call.argv.includes('render'));
    const qualityOf = (calls) => {
      const argv = renderCall(calls).argv;
      return argv[argv.indexOf('--quality') + 1];
    };
    assert.equal(qualityOf(defaulted.calls), 'standard');

    for (const quality of ['draft', 'standard', 'high']) {
      const directory = path.join(scratch[0], `quality-${quality}`);
      const run = healthyRun();
      const result = await renderHyperframes({
        ...input,
        directory,
        quality,
        run,
        probe: fakeProbe({ 'out.mp4': 1 }),
      });
      assert.equal(result.ok, true);
      assert.equal(qualityOf(run.calls), quality);
    }

    for (const quality of ['ultra', 'STANDARD', 'best', 2, null]) {
      await refuses(
        renderHyperframes({ ...input, quality, run: healthyRun(), probe: fakeProbe({ 'out.mp4': 1 }) }),
        QUALITY_INVALID,
        'quality_invalid',
      );
    }
  });

  test('the render inputs are checked before anything runs', async () => {
    const input = renderInput();
    const run = healthyRun();
    const probe = fakeProbe({ 'out.mp4': 1 });
    await refuses(renderHyperframes({ ...input, fps: 0, run, probe }), FPS_INVALID, 'fps_invalid');
    await refuses(renderHyperframes({ ...input, fps: 29.97, run, probe }), FPS_INVALID);
    await refuses(renderHyperframes({ ...input, fps: undefined, run, probe }), FPS_INVALID);
    await refuses(renderHyperframes({ ...input, output: '', run, probe }), OUTPUT_INVALID, 'output_invalid');
    await refuses(renderHyperframes({ ...input, run: undefined, probe }), RUNNER_INVALID, 'runner_invalid');
    await refuses(renderHyperframes({ ...input, run, probe: undefined }), PROBE_INVALID, 'probe_invalid');
    assert.equal(run.calls.length, 0);
  });

  test('a missing runtime STOPS at the doctor step and writes no workspace', async () => {
    const input = renderInput();
    const run = healthyRun({ npx: { status: 1, stdout: '', stderr: 'npm error 404', error: null } });
    const probe = fakeProbe({ 'out.mp4': 1 });
    const result = await renderHyperframes({ ...input, run, probe });
    assert.deepEqual(result, {
      ok: false,
      step: 'doctor',
      sentence: HYPERFRAMES_SENTENCE,
      tail: '',
      determinism: 'not guaranteed',
      blockers: [{ piece: 'hyperframes', sentence: HYPERFRAMES_SENTENCE }],
    });
    assert.equal(fs.existsSync(input.directory), false);
    assert.deepEqual(probe.calls, []);
    // No step of the engine ran, and ffmpeg never stood in for it.
    assert.equal(run.calls.some((call) => call.argv.includes('lint')), false);
  });

  test('an HTML the engine may not run STOPS at materialize, before lint', async () => {
    const input = renderInput({ html: '<img src="https://example.com/a.png">' });
    const run = healthyRun();
    const result = await renderHyperframes({ ...input, run, probe: fakeProbe({ 'out.mp4': 1 }) });
    assert.deepEqual(result, {
      ok: false,
      step: 'materialize',
      sentence: HTML_REMOTE,
      tail: '',
      determinism: 'not guaranteed',
    });
    assert.equal(fs.existsSync(input.directory), false);
    assert.deepEqual(run.calls.map((call) => call.bin), ['node', 'ffmpeg', 'npx']);
  });

  test('a failing lint stops before validate and render', async () => {
    const input = renderInput();
    const run = healthyRun({
      npx: (bin, argv) => {
        if (argv.includes('render')) return OK;
        if (argv[2] === 'lint') return { status: 1, stdout: '', stderr: 'lint: 2 problems\n', error: null };
        return { status: 0, stdout: INSPECT_CLEARED, stderr: '', error: null };
      },
    });
    const probe = fakeProbe({ 'out.mp4': 1 });
    const result = await renderHyperframes({ ...input, run, probe });
    assert.deepEqual(result, {
      ok: false,
      step: 'lint',
      sentence: LINT_REFUSED,
      tail: 'lint: 2 problems\n',
      determinism: 'not guaranteed',
    });
    assert.deepEqual(run.calls.map((call) => call.argv[2]).filter(Boolean), ['doctor', 'lint']);
    assert.deepEqual(probe.calls, []);
    assert.equal(run.calls.some((call) => call.argv.includes('render')), false);
  });

  test('a failing validate stops before render', async () => {
    const input = renderInput();
    const run = healthyRun({
      npx: (bin, argv) => {
        if (argv[2] === 'validate') return { status: 1, stdout: '', stderr: 'validate: contrast\n', error: null };
        return { status: 0, stdout: INSPECT_CLEARED, stderr: '', error: null };
      },
    });
    const result = await renderHyperframes({ ...input, run, probe: fakeProbe({ 'out.mp4': 1 }) });
    assert.deepEqual(result, {
      ok: false,
      step: 'validate',
      sentence: VALIDATE_REFUSED,
      tail: 'validate: contrast\n',
      determinism: 'not guaranteed',
    });
    assert.deepEqual(run.calls.map((call) => call.argv[2]).filter(Boolean), ['doctor', 'lint', 'validate']);
    assert.equal(run.calls.some((call) => call.argv.includes('render')), false);
  });

  test('a failing inspect stops before render: a finding set or a failed child is a defect', async () => {
    const cases = [
      {
        name: 'one layout finding',
        answer: {
          status: 0,
          stdout: '{"findings":[{"code":"zero-height","selector":".scene"}]}\n',
          stderr: 'inspect: zero height\n',
          error: null,
        },
        tail: 'inspect: zero height\n',
      },
      {
        name: 'a child that exited non-zero',
        answer: { status: 2, stdout: '', stderr: 'inspect: chromium crashed\n', error: null },
        tail: 'inspect: chromium crashed\n',
      },
    ];
    for (const [index, fixture] of cases.entries()) {
      const input = renderInput({ directory: path.join(scratchDir(), `inspect-${index}`) });
      const run = healthyRun({
        npx: (bin, argv) => {
          if (argv[2] === 'inspect') return fixture.answer;
          return { status: 0, stdout: INSPECT_CLEARED, stderr: '', error: null };
        },
      });
      const probe = fakeProbe({ 'out.mp4': 1 });
      const result = await renderHyperframes({ ...input, run, probe });
      assert.deepEqual(
        result,
        {
          ok: false,
          step: 'inspect',
          sentence: INSPECT_REFUSED,
          tail: fixture.tail,
          determinism: 'not guaranteed',
        },
        fixture.name,
      );
      assert.deepEqual(
        run.calls.map((call) => call.argv[2]).filter(Boolean),
        ['doctor', 'lint', 'validate', 'inspect'],
        fixture.name,
      );
      assert.equal(run.calls.some((call) => call.argv.includes('render')), false, fixture.name);
      assert.deepEqual(probe.calls, [], fixture.name);
    }
  });

  test('an inspect answer this pass cannot read is refused, never passed', async () => {
    const unreadable = [
      { name: 'not JSON at all', stdout: 'inspect ok\n' },
      { name: 'empty stdout', stdout: '' },
      { name: 'an object with no finding set', stdout: '{"ok":true}\n' },
      { name: 'a finding set that is not an array', stdout: '{"findings":"none"}\n' },
      { name: 'a report that failed', stdout: '{"ok":false,"findings":[]}\n' },
      { name: 'a bare JSON scalar', stdout: '0\n' },
    ];
    for (const [index, fixture] of unreadable.entries()) {
      const input = renderInput({ directory: path.join(scratchDir(), `unreadable-${index}`) });
      const run = healthyRun({
        npx: (bin, argv) => {
          if (argv[2] === 'inspect') return { status: 0, stdout: fixture.stdout, stderr: '', error: null };
          return { status: 0, stdout: INSPECT_CLEARED, stderr: '', error: null };
        },
      });
      const result = await renderHyperframes({ ...input, run, probe: fakeProbe({ 'out.mp4': 1 }) });
      assert.equal(result.ok, false, fixture.name);
      assert.equal(result.step, 'inspect', fixture.name);
      assert.equal(result.sentence, INSPECT_REFUSED, fixture.name);
      assert.equal(run.calls.some((call) => call.argv.includes('render')), false, fixture.name);
    }
  });

  test('inspect clears the composition only on an explicitly empty finding set', async () => {
    const cleared = [
      '[]\n',
      '{"findings":[]}\n',
      '{"defects":[]}\n',
      '{"issues":[],"ok":true}\n',
      '{"findings": [], "ok": true}\n',
    ];
    for (const [index, stdout] of cleared.entries()) {
      const input = renderInput({ directory: path.join(scratchDir(), `cleared-${index}`) });
      const run = healthyRun({
        npx: (bin, argv) => {
          if (argv[2] === 'inspect') return { status: 0, stdout, stderr: '', error: null };
          return { status: 0, stdout: INSPECT_CLEARED, stderr: '', error: null };
        },
      });
      const result = await renderHyperframes({ ...input, run, probe: fakeProbe({ 'out.mp4': 1 }) });
      assert.equal(result.ok, true, `cleared by ${JSON.stringify(stdout)}`);
      assert.equal(run.calls.some((call) => call.argv.includes('render')), true, `rendered after ${JSON.stringify(stdout)}`);
    }
  });

  test('a failing render is reported, and there is no fallback to ffmpeg', async () => {
    const input = renderInput();
    const run = healthyRun({
      npx: (bin, argv) => {
        if (argv[2] === 'render') return { status: 3, stdout: '', stderr: 'render: chromium crashed\n', error: null };
        return { status: 0, stdout: INSPECT_CLEARED, stderr: '', error: null };
      },
    });
    const result = await renderHyperframes({ ...input, run, probe: fakeProbe({ 'out.mp4': 1 }) });
    assert.deepEqual(result, {
      ok: false,
      step: 'render',
      sentence: RENDER_FAILED,
      tail: 'render: chromium crashed\n',
      determinism: 'not guaranteed',
    });
    // The only ffmpeg call this engine makes is doctor's own `-version` probe.
    assert.deepEqual(
      run.calls.filter((call) => call.bin === 'ffmpeg').map((call) => call.argv),
      [['-version']],
    );
  });

  test('a runner that throws or answers nothing is the failing step, never a fallback', async () => {
    const input = renderInput();
    const thrown = healthyRun({
      npx: (bin, argv) => {
        if (argv[2] === 'render') throw new Error('spawn npx ENOENT');
        return { status: 0, stdout: INSPECT_CLEARED, stderr: '', error: null };
      },
    });
    const thrownResult = await renderHyperframes({ ...input, run: thrown, probe: fakeProbe({ 'out.mp4': 1 }) });
    assert.equal(thrownResult.ok, false);
    assert.equal(thrownResult.step, 'render');
    assert.equal(thrownResult.sentence, RENDER_FAILED);

    const silent = healthyRun({
      npx: (bin, argv) => {
        if (argv[2] === 'lint') return undefined;
        return { status: 0, stdout: INSPECT_CLEARED, stderr: '', error: null };
      },
    });
    const silentResult = await renderHyperframes({ ...input, run: silent, probe: fakeProbe({ 'out.mp4': 1 }) });
    assert.equal(silentResult.ok, false);
    assert.equal(silentResult.step, 'lint');
  });

  test('the tail is the last 2000 characters of stderr, with no home path in it', async () => {
    const input = renderInput();
    const long = `HEAD${'z'.repeat(5000)}`;
    const longRun = healthyRun({
      npx: (bin, argv) => {
        if (argv[2] === 'lint') return { status: 1, stdout: '', stderr: long, error: null };
        return { status: 0, stdout: '', stderr: '', error: null };
      },
    });
    const longResult = await renderHyperframes({ ...input, run: longRun, probe: fakeProbe({ 'out.mp4': 1 }) });
    assert.equal(longResult.tail.length, 2000);
    assert.equal(longResult.tail, long.slice(-2000));
    assert.equal(longResult.tail.includes('HEAD'), false);

    const directory = path.join(scratch[0], 'workspace-home');
    const homeRun = healthyRun({
      npx: (bin, argv) => {
        if (argv[2] === 'lint') {
          return { status: 1, stdout: '', stderr: `lint: cannot read ${os.homedir()}/secret/path\n`, error: null };
        }
        return { status: 0, stdout: '', stderr: '', error: null };
      },
    });
    const homeResult = await renderHyperframes({
      ...input,
      directory,
      run: homeRun,
      probe: fakeProbe({ 'out.mp4': 1 }),
    });
    assert.equal(homeResult.tail, 'lint: cannot read ~/secret/path\n');
    assert.equal(homeResult.tail.includes(os.homedir()), false);
  });

  test('a rendered video whose duration cannot be read is its own failing step', async () => {
    const input = renderInput();
    const run = healthyRun();
    const broken = await renderHyperframes({
      ...input,
      run,
      probe: async () => {
        throw new Error('ffprobe is not installed');
      },
    });
    assert.deepEqual(broken, {
      ok: false,
      step: 'probe',
      sentence: PROBE_FAILED,
      tail: '',
      determinism: 'not guaranteed',
    });
    const empty = await renderHyperframes({
      ...input,
      directory: path.join(scratch[0], 'workspace-empty'),
      run: healthyRun(),
      probe: async () => ({}),
    });
    assert.equal(empty.step, 'probe');
    assert.equal(empty.ok, false);
  });
});
