'use strict';
// S6 (video-providers-local): the `file_import` operation of `video_assets`, exercised through the
// boundary a caller sees — the tool the host receives, its schema, `execute` and the result.
//
// Contract under test:
// - `file_import` takes ONE `path` and needs NO section: it works under any configured option and
//   never asks the readiness probe.
// - Every refusal is one fixed sentence and happens BEFORE the file is copied: no path, a path that
//   is not there, a path that is not a regular file (a directory, a device, a socket), a link that
//   does not lead to a regular file, a file this process may not read, a file past the one-import
//   bound, and a file whose probe finds no image and no video stream.
// - The level of indirection the probe gets is an ABSOLUTE path, so a file name beginning with `-`
//   can never be read as an option of the child.
// - A successful import copies the person's bytes into the production `assets/`, records the digest,
//   the original file NAME only, the size, the kind and the probed numbers, with `source:
//   'supplied'` and NO licence, author or provider.
// - Two imports of the same bytes keep two ids and one digest, and an existing asset of the same
//   name is never overwritten.
// - The answer says whether the picture fits the frame the production targets, measured against the
//   platform its `plan` artifact names and the one shape table `lib` already holds. It is ONE line and
//   ONE `details.fit` value, never a field of the recorded asset, because a changed plan would make a
//   stored verdict stale: `fits`, `upscaled` with its factor, `padded`, or `not checked`.
//
// Every dependency is injected and every directory is a scratch OS temp directory outside the
// worktree; the probe is faked, so nothing here starts a child, reads a real media file or reaches
// the network.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const TOOL = require('../../lib/video-generation/assets-tool.ts');
const { createCache } = require('../../lib/video-generation/cache.ts');

// The bound ONE import enforces: the same 64 MiB a stock download is bounded by.
const CAP_BYTES = 64 * 1024 * 1024;

// The one refusal sentence per code, verbatim.
const REFUSED = Object.freeze({
  path: 'video_assets `file_import` needs `path`: the path of one file of your own, and nothing was imported.',
  missing: 'That path does not exist, so nothing was imported.',
  notRegular: 'That path is not a regular file, so nothing was imported.',
  link: 'That link does not lead to a regular file, so nothing was imported.',
  unreadable: 'That file could not be read, so nothing was imported.',
  tooLarge: 'That file is larger than the 64 MiB bound of one import, so nothing was imported.',
  unsupported: 'That file is neither an image nor a video that ffprobe can read, so nothing was imported.',
});

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic png bytes', 'latin1'),
]);
const VIDEO_BYTES = Buffer.from('synthetic mp4 bytes', 'latin1');

const probeOf = (streams, duration) => JSON.stringify({
  streams,
  format: duration === undefined ? {} : { duration },
});
const PNG_PROBE = probeOf([{ codec_name: 'png', codec_type: 'video', width: 64, height: 32 }], 'N/A');
const VIDEO_PROBE = probeOf([{ codec_name: 'h264', codec_type: 'video', width: 1920, height: 1080 }], '4.5');
const AUDIO_PROBE = probeOf([{ codec_name: 'mp3', codec_type: 'audio' }], '12');
const stillProbe = (width, height) => probeOf([{ codec_name: 'png', codec_type: 'video', width, height }], 'N/A');
const clipProbe = (width, height) => probeOf([{ codec_name: 'h264', codec_type: 'video', width, height }], '3.5');

// The one sentence per fit value, verbatim, always naming the frame it was measured against.
const FIT = Object.freeze({
  fits: 'fits the 1920x1080 frame',
  upscaled: 'upscaled 2.0 times to reach the 1920x1080 frame',
  padded: 'padded to the 1920x1080 frame, with no upscaling',
  notChecked: 'not checked, no known frame to measure it against',
});

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-import-')));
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

const textOf = (result) => result.content
  .filter((part) => part.type === 'text')
  .map((part) => part.text)
  .join('\n');

const digestOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** One file of the person's own inside a directory of its own, and the tool wired around it. */
function ownedFile(name, bytes) {
  const own = path.join(scratchDir(), 'mine');
  fs.mkdirSync(own, { recursive: true });
  const file = path.join(own, name);
  fs.writeFileSync(file, bytes);
  return { own, file };
}

function makeTool(overrides: any = {}) {
  const root = overrides.root ?? scratchDir();
  const workspaceRoot = path.join(root, 'video');
  const cacheRoot = path.join(root, 'cache');
  const seen = { probes: [], runs: [] };
  const tool = TOOL.createVideoAssetsTool({
    env: {},
    roots: { workspaceRoot, cacheRoot, installRoot: path.join(root, 'models') },
    cache: createCache({ root: cacheRoot }),
    // No section is configured: a gated operation would refuse here.
    settings: overrides.settings ?? {},
    readiness: {
      probe: async (optionId) => {
        seen.probes.push(optionId);
        return 'ready';
      },
    },
    run: async (bin, argv, options) => {
      seen.runs.push({ bin, argv, options });
      if (typeof overrides.run === 'function') return overrides.run(bin, argv, options);
      return { status: 0, stdout: overrides.stdout ?? PNG_PROBE, stderr: '', error: null };
    },
    writeDefault: async () => {},
  });
  return { tool, seen, root, workspaceRoot };
}

const call = (tool, params, ctx = { cwd: process.cwd() }) => tool.execute('call-1', params, undefined, undefined, ctx);

const manifestOf = (workspaceRoot, slug = 'demo') => JSON.parse(
  fs.readFileSync(path.join(workspaceRoot, slug, 'assets.json'), 'utf8'),
);

/** The `fit:` lines of one answer: exactly one is expected, with the frame named once. */
const fitLinesOf = (text) => text.split('\n').filter((line) => /^\s+fit: /.test(line));

/** The one `plan` artifact of the production, written through the tool the way a caller writes it. */
async function planOf(tool, platform) {
  const written = await call(tool, {
    operation: 'artifact_write',
    slug: 'demo',
    name: 'plan',
    content: { title: 'A demo', platform, target_duration: 12 },
  });
  assert.equal(written.isError, undefined, textOf(written));
}

/** One refusal: that exact sentence, no work started and no production created. */
function refused(result, message, workspaceRoot) {
  assert.equal(result.isError, true, textOf(result));
  assert.equal(textOf(result), message);
  assert.equal(fs.existsSync(path.join(workspaceRoot, 'demo')), false, 'a refusal creates nothing');
}

describe('importing a file of the person\'s own', () => {
  test('records a still with its name, its size, its digest and the probed size, and claims no licence', async () => {
    const { own, file } = ownedFile('my still.png', PNG_BYTES);
    const { tool, seen, workspaceRoot } = makeTool();
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, undefined, textOf(result));

    // The probe is the one child seam, with a fixed argv and an ABSOLUTE path.
    assert.equal(seen.runs.length, 1);
    assert.equal(seen.runs[0].bin, 'ffprobe');
    assert.deepEqual(seen.runs[0].argv, [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name,width,height:format=duration',
      '-of',
      'json',
      file,
    ]);
    assert.equal(seen.runs[0].options.timeoutMs, 30_000);

    const asset = result.details.assets[0];
    assert.equal(asset.id, 'image-01');
    assert.equal(result.details.kind, 'image');
    assert.equal(asset.width, 64);
    assert.equal(asset.height, 32);
    assert.equal(asset.digest, digestOf(PNG_BYTES));
    assert.equal(asset.duration, undefined, 'a still states no duration');
    assert.equal(asset.file, path.join(workspaceRoot, 'demo', 'assets', 'image-01.png'));
    assert.equal(asset.licence, undefined, 'no licence is claimed');
    assert.ok(fs.lstatSync(asset.file).isFile(), 'the copy is a real file, never a link');
    assert.deepEqual(fs.readFileSync(asset.file), PNG_BYTES);

    const manifest = manifestOf(workspaceRoot);
    assert.equal(manifest.assets.length, 1);
    assert.equal(manifest.assets[0].source, 'supplied');
    assert.equal(manifest.assets[0].name, 'my still.png');
    assert.equal(manifest.assets[0].size, PNG_BYTES.length);
    assert.equal('licence' in manifest.assets[0], false);
    assert.equal('author' in manifest.assets[0], false);
    assert.equal('provider' in manifest.assets[0], false);
    assert.equal(manifest.assets[0].path, undefined, 'the path of the person is never recorded');

    // The answer names the asset, its kind and the numbers, and says whose the file is.
    const text = textOf(result);
    assert.match(text, /- image-01 · image · 64x32/);
    assert.ok(text.includes(asset.digest));
    assert.match(text, /the person's own/);
    assert.match(text, /no licence/);

    // Nothing of the person's own directory reached an entry or an answer.
    assert.equal(JSON.stringify(result).includes(own), false);
    assert.equal(JSON.stringify(manifest).includes(own), false);
  });

  test('records a clip with the duration the probe read', async () => {
    const { file } = ownedFile('my clip.mp4', VIDEO_BYTES);
    const { tool, workspaceRoot } = makeTool({ stdout: VIDEO_PROBE });
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, undefined, textOf(result));
    const asset = result.details.assets[0];
    assert.equal(asset.id, 'video-01');
    assert.equal(result.details.kind, 'video');
    assert.equal(asset.width, 1920);
    assert.equal(asset.height, 1080);
    assert.equal(asset.duration, 4.5);
    assert.equal(asset.file, path.join(workspaceRoot, 'demo', 'assets', 'video-01.mp4'));
    assert.match(textOf(result), /- video-01 · video · 1920x1080 · 4.5 s/);
    assert.equal(manifestOf(workspaceRoot).assets[0].kind, 'video');
  });

  test('imports under any configured option and never asks the readiness probe', async () => {
    const { file } = ownedFile('my still.png', PNG_BYTES);
    for (const settings of [{}, { video: 'pexels' }, { video: 'pixabay', tts: 'piper', music: 'freesound' }]) {
      const { tool, seen, workspaceRoot } = makeTool({ settings });
      const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
      assert.equal(result.isError, undefined, textOf(result));
      assert.deepEqual(seen.probes, [], 'file_import needs no section');
      assert.ok(fs.existsSync(path.join(workspaceRoot, 'demo', 'assets', 'image-01.png')));
    }
  });

  test('a path beginning with - reaches the probe as an absolute path, never as an option', async () => {
    const { own } = ownedFile('-dash.png', PNG_BYTES);
    const { tool, seen } = makeTool();
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: '-dash.png' }, { cwd: own });
    assert.equal(result.isError, undefined, textOf(result));
    const argv = seen.runs[0].argv;
    assert.equal(argv.includes(path.join(own, '-dash.png')), true);
    assert.equal(argv.includes('-dash.png'), false, 'a relative name never reaches the child');
    assert.equal(argv[argv.length - 1], path.join(own, '-dash.png'), 'the file is the last, absolute argument');
  });

  test('two imports of the same bytes keep two ids and one digest', async () => {
    const { file } = ownedFile('my still.png', PNG_BYTES);
    const { tool, workspaceRoot } = makeTool();
    const first = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    const second = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(first.isError, undefined, textOf(first));
    assert.equal(second.isError, undefined, textOf(second));
    assert.equal(first.details.assets[0].id, 'image-01');
    assert.equal(second.details.assets[0].id, 'image-02');
    assert.equal(first.details.assets[0].digest, second.details.assets[0].digest);
    const manifest = manifestOf(workspaceRoot);
    assert.deepEqual(manifest.assets.map((entry) => entry.id), ['image-01', 'image-02']);
    assert.equal(new Set(manifest.assets.map((entry) => entry.digest)).size, 1);
    for (const entry of manifest.assets) assert.ok(fs.lstatSync(entry.file).isFile());
  });

  test('follows a link to a regular file and copies the bytes, never the link', async () => {
    const { own, file } = ownedFile('my still.png', PNG_BYTES);
    const link = path.join(own, 'shortcut.png');
    fs.symlinkSync(file, link);
    const { tool, workspaceRoot } = makeTool();
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: link });
    assert.equal(result.isError, undefined, textOf(result));
    const copied = path.join(workspaceRoot, 'demo', 'assets', 'image-01.png');
    assert.equal(fs.lstatSync(copied).isFile(), true);
    assert.deepEqual(fs.readFileSync(copied), PNG_BYTES);
    assert.equal(result.details.assets[0].digest, digestOf(PNG_BYTES));
  });

  test('never overwrites an existing asset of the same name', async () => {
    const { file } = ownedFile('my still.png', PNG_BYTES);
    const { tool, workspaceRoot } = makeTool();
    const assets = path.join(workspaceRoot, 'demo', 'assets');
    fs.mkdirSync(assets, { recursive: true });
    const existing = path.join(assets, 'image-01.png');
    fs.writeFileSync(existing, 'keep me');
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, true, textOf(result));
    assert.equal(textOf(result), 'An asset of that name already exists in the production, so nothing was overwritten.');
    assert.equal(fs.readFileSync(existing, 'utf8'), 'keep me');
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'demo', 'assets.json')), false);
  });

  test('records nothing when the probe answers something that is not ffprobe JSON', async () => {
    const { file } = ownedFile('my still.png', PNG_BYTES);
    const { tool, workspaceRoot } = makeTool({ run: async () => ({ status: 0, stdout: 'not json', stderr: '', error: null }) });
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    refused(result, REFUSED.unsupported, workspaceRoot);
  });
});

describe('the refusals of file_import', () => {
  test('refuses a missing or empty path', async () => {
    const { tool, seen, workspaceRoot } = makeTool();
    for (const params of [{ operation: 'file_import', slug: 'demo' }, { operation: 'file_import', slug: 'demo', path: '   ' }]) {
      const result = await call(tool, params);
      refused(result, REFUSED.path, workspaceRoot);
    }
    assert.deepEqual(seen.runs, [], 'no child is started for a path that is not one');
  });

  test('refuses a path that is not there, without naming it', async () => {
    const { file } = ownedFile('my still.png', PNG_BYTES);
    const missing = path.join(path.dirname(file), 'gone.png');
    const { tool, seen, workspaceRoot } = makeTool();
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: missing });
    refused(result, REFUSED.missing, workspaceRoot);
    assert.equal(textOf(result).includes(path.dirname(file)), false, 'no directory of the person is named');
    assert.deepEqual(seen.runs, []);
  });

  test('refuses a directory and a device', async () => {
    const { own } = ownedFile('my still.png', PNG_BYTES);
    const { tool, seen, workspaceRoot } = makeTool();
    refused(await call(tool, { operation: 'file_import', slug: 'demo', path: own }), REFUSED.notRegular, workspaceRoot);
    if (fs.existsSync('/dev/null')) {
      const device = await call(tool, { operation: 'file_import', slug: 'demo', path: '/dev/null' });
      refused(device, REFUSED.notRegular, workspaceRoot);
    }
    assert.deepEqual(seen.runs, []);
  });

  test('refuses a socket', async (t) => {
    const { tool, seen, workspaceRoot } = makeTool();
    const socket = path.join(scratchDir(), 'a.sock');
    const server = net.createServer();
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(socket, resolve);
      });
    } catch (error) {
      return t.skip(`this host cannot create a unix socket: ${error && error.message ? error.message : 'unknown'}`);
    }
    try {
      refused(await call(tool, { operation: 'file_import', slug: 'demo', path: socket }), REFUSED.notRegular, workspaceRoot);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    assert.deepEqual(seen.runs, []);
  });

  test('refuses a link to a directory and a broken link', async () => {
    const { own, file } = ownedFile('my still.png', PNG_BYTES);
    const toDirectory = path.join(own, 'to-a-directory');
    fs.symlinkSync(own, toDirectory);
    const broken = path.join(own, 'nothing-there.png');
    fs.symlinkSync(path.join(own, 'gone.png'), broken);
    const { tool, seen, workspaceRoot } = makeTool();
    for (const link of [toDirectory, broken]) {
      refused(await call(tool, { operation: 'file_import', slug: 'demo', path: link }), REFUSED.link, workspaceRoot);
    }
    assert.equal(fs.existsSync(file), true, 'the file itself is untouched');
    assert.deepEqual(seen.runs, []);
  });

  test('refuses a file it may not read', async (t) => {
    if (path.sep !== '/' || (typeof process.getuid === 'function' && process.getuid() === 0)) {
      return t.skip('needs POSIX permission bits and a non-root user');
    }
    const { file } = ownedFile('my still.png', PNG_BYTES);
    fs.chmodSync(file, 0o000);
    const { tool, seen, workspaceRoot } = makeTool();
    try {
      refused(await call(tool, { operation: 'file_import', slug: 'demo', path: file }), REFUSED.unreadable, workspaceRoot);
    } finally {
      fs.chmodSync(file, 0o600);
    }
    assert.deepEqual(seen.runs, []);
  });

  test('refuses a file past the one-import bound, naming the bound, before the probe', async () => {
    const { file } = ownedFile('too big.png', 'x');
    fs.truncateSync(file, CAP_BYTES + 1);
    const { tool, seen, workspaceRoot } = makeTool();
    refused(await call(tool, { operation: 'file_import', slug: 'demo', path: file }), REFUSED.tooLarge, workspaceRoot);
    assert.deepEqual(seen.runs, [], 'a file past the bound is refused before ffprobe runs');
  });

  test('refuses a file whose probe finds no image and no video stream, without naming it', async () => {
    const { own, file } = ownedFile('a track.mp3', Buffer.from('ID3 synthetic bytes', 'latin1'));
    const { tool, seen, workspaceRoot } = makeTool({ stdout: AUDIO_PROBE });
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    refused(result, REFUSED.unsupported, workspaceRoot);
    assert.equal(textOf(result).includes(own), false);
    assert.equal(seen.runs.length, 1, 'the probe is what refused it');
  });

  test('refuses when ffprobe itself fails', async () => {
    const { file } = ownedFile('my still.png', PNG_BYTES);
    const { tool, workspaceRoot } = makeTool({
      run: async () => ({ status: 1, stdout: '', stderr: 'Invalid data found', error: null }),
    });
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    refused(result, REFUSED.unsupported, workspaceRoot);
    assert.equal(textOf(result).includes('Invalid data found'), false, 'no child output reaches an answer');
  });
});

describe('the fit of the imported picture against the production\'s frame', () => {
  test('answers fits for a still and a clip that reach both sides of the frame', async () => {
    for (const [name, bytes, probe] of [
      ['my still.png', PNG_BYTES, stillProbe(1920, 1080)],
      ['my clip.mp4', VIDEO_BYTES, clipProbe(1920, 1080)],
    ]) {
      const { file } = ownedFile(name, bytes);
      const { tool, workspaceRoot } = makeTool({ stdout: probe });
      await planOf(tool, '16:9');
      const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
      assert.equal(result.isError, undefined, textOf(result));
      assert.equal(result.details.fit, 'fits');
      assert.deepEqual(fitLinesOf(textOf(result)), [`  fit: ${FIT.fits}`]);
      // The recorded asset carries the numbers and NOTHING about a frame that may change.
      assert.equal('fit' in manifestOf(workspaceRoot).assets[0], false);
      assert.equal(result.details.assets[0].fit, undefined);
    }
  });

  test('answers upscaled with the factor for a still 2.0 times too small', async () => {
    const { file } = ownedFile('screenshot.png', PNG_BYTES);
    const { tool } = makeTool({ stdout: stillProbe(960, 540) });
    await planOf(tool, '16:9');
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(result.details.fit, 'upscaled');
    assert.deepEqual(fitLinesOf(textOf(result)), [`  fit: ${FIT.upscaled}`]);
  });

  test('answers padded for a portrait picture in a landscape frame', async () => {
    const { file } = ownedFile('phone shot.png', PNG_BYTES);
    const { tool, workspaceRoot } = makeTool({ stdout: stillProbe(2160, 3840) });
    await planOf(tool, '16:9');
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(result.details.fit, 'padded');
    assert.deepEqual(fitLinesOf(textOf(result)), [`  fit: ${FIT.padded}`]);
    assert.equal('fit' in manifestOf(workspaceRoot).assets[0], false);
  });

  // The render fits a picture INSIDE the frame (`force_original_aspect_ratio=decrease`), so the
  // enlargement it applies is the SMALLER of the two ratios, never the larger one.
  test('a portrait picture the render shrinks to fit is padded, never called upscaled', async () => {
    const { file } = ownedFile('phone.png', PNG_BYTES);
    const { tool } = makeTool({ stdout: stillProbe(1080, 1920) });
    await planOf(tool, '16:9');
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(result.details.fit, 'padded');
    assert.deepEqual(fitLinesOf(textOf(result)), [`  fit: ${FIT.padded}`]);
  });

  test('a short, wide picture that is enlarged and padded says both', async () => {
    const { file } = ownedFile('banner.png', PNG_BYTES);
    const { tool } = makeTool({ stdout: stillProbe(960, 400) });
    await planOf(tool, '16:9');
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(result.details.fit, 'upscaled');
    assert.deepEqual(fitLinesOf(textOf(result)), ['  fit: upscaled 2.0 times and padded to reach the 1920x1080 frame']);
  });

  test('a shortfall that rounds to 1.0 is not called upscaled', async () => {
    const { file } = ownedFile('almost.png', PNG_BYTES);
    const { tool } = makeTool({ stdout: stillProbe(1900, 1070) });
    await planOf(tool, '16:9');
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(result.details.fit, 'padded');
    assert.deepEqual(fitLinesOf(textOf(result)), [`  fit: ${FIT.padded}`]);
  });

  test('answers not checked when the production has no plan', async () => {
    const { file } = ownedFile('my still.png', PNG_BYTES);
    const { tool, workspaceRoot } = makeTool({ stdout: stillProbe(960, 540) });
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(result.details.fit, 'not_checked');
    assert.deepEqual(fitLinesOf(textOf(result)), [`  fit: ${FIT.notChecked}`]);
    assert.equal('fit' in manifestOf(workspaceRoot).assets[0], false);
  });

  test('answers not checked when the plan names a platform this tool has no frame for', async () => {
    const { file } = ownedFile('my still.png', PNG_BYTES);
    const { tool } = makeTool({ stdout: stillProbe(960, 540) });
    await planOf(tool, '4:3');
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(result.details.fit, 'not_checked');
    assert.deepEqual(fitLinesOf(textOf(result)), [`  fit: ${FIT.notChecked}`]);
  });

  test('answers not checked when the probe measured no picture size', async () => {
    const { file } = ownedFile('my clip.mp4', VIDEO_BYTES);
    const { tool } = makeTool({ stdout: probeOf([{ codec_name: 'h264', codec_type: 'video' }], '3.5') });
    await planOf(tool, '16:9');
    const result = await call(tool, { operation: 'file_import', slug: 'demo', path: file });
    assert.equal(result.isError, undefined, textOf(result));
    assert.equal(result.details.fit, 'not_checked');
    assert.deepEqual(fitLinesOf(textOf(result)), [`  fit: ${FIT.notChecked}`]);
  });

  test('states the fit once, names the frame once and carries no path of the person', async () => {
    const { own, file } = ownedFile('my still.png', PNG_BYTES);
    const { tool } = makeTool({ stdout: stillProbe(960, 540) });
    await planOf(tool, '16:9');
    const text = textOf(await call(tool, { operation: 'file_import', slug: 'demo', path: file }));
    const lines = fitLinesOf(text);
    assert.equal(lines.length, 1, 'the fit is one line');
    assert.equal(lines[0].split('1920x1080').length - 1, 1, 'the frame is named once');
    assert.equal(lines[0].includes(own), false, 'no directory of the person');
    assert.equal(lines[0].includes('my still.png'), false, 'nothing the person typed');
    assert.equal(text.includes(own), false);
  });
});
