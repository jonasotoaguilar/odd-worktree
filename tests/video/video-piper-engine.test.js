'use strict';
// video-generation: the piper ENGINE this slice runs the local voice with.
//
// Contract under test:
// - `resolveEngine({root, platform, run, env, timeoutMs})` answers the FIRST engine that answers, in
//   this order: this package's own install under `<root>/piper/<platform>/`, then `piper` on PATH,
//   then the Python module `piper_tts`, and `null` when nothing answers.
// - Only a probe that exits 0 AND prints a line starting with `piper ` proves an engine. A runner
//   that throws, a timeout, a non-zero exit and any other output are all "not that engine", and the
//   next one is asked.
// - Nothing is cached between calls: the caller decides when to ask again.
// - ONE fixed sentence per platform names the ONE command to install the engine, and one more
//   sentence says that a voice is the model an engine reads. `brew`, `pacman` and a plain
//   `pip install` are never proposed on linux or macOS.
// - `narrationCommandOf(engine, {model, output})` builds the one child call narration makes, so a
//   Python engine is reached with its own `-m piper_tts` prefix and the fixed narration argv stays
//   the same for every engine.
//
// Every runner is injected: no probe here spawns a process, and every scratch directory lives in the
// OS temp directory outside the worktree and is removed by this suite.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const store = require('../../lib/video-generation/piper/store.js');
const {
  ENGINE_SENTENCES,
  detectInstaller,
  engineInstallSentence,
  installerInstallSentence,
  missingInstallerSentence,
  narrationCommandOf,
  resolveEngine,
} = require('../../lib/video-generation/piper/engine.js');

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-engine-')));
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

const VERSION = Object.freeze({ status: 0, stdout: 'piper 1.9.0\n', stderr: '', error: null });
const MISSING = Object.freeze({ status: null, stdout: '', stderr: '', error: new Error('ENOENT') });

/** A runner answering from a table keyed by `<bin> <argv joined by a space>`, recording every call. */
function runAnswering(answers = {}) {
  const calls = [];
  const run = async (bin, argv, options) => {
    calls.push({ bin, argv, options });
    const answer = answers[`${bin} ${argv.join(' ')}`];
    if (answer === undefined) return MISSING;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  run.calls = calls;
  return run;
}

/**
 * This package's own install, written the way `store.js` records one: the executable on disk and a
 * `binary.json` beside it whose recorded byte count is the file's real size.
 */
function packageInstall(root, platform, binary) {
  const layout = store.binaryLayout(root, platform, binary);
  store.ensureDir(layout.dir);
  fs.writeFileSync(layout.binary, 'fixture-piper-executable');
  const bytes = fs.statSync(layout.binary).size;
  store.writeRecord(root, layout.record, {
    platform,
    archive: 'piper_fixture.tar.gz',
    archiveSha256: 'a'.repeat(64),
    format: 'tar.gz',
    binary,
    binarySha256: 'b'.repeat(64),
    bytes,
    digestSource: 'measured',
    measuredOn: '2026-12-05',
    required: [],
    members: 1,
    excluded: 0,
  });
  return layout;
}

describe('the engine this package installed', () => {
  test('answers this package\'s own install before asking any runner', async () => {
    const root = scratchDir();
    const layout = packageInstall(root, 'linux-x64', 'piper');
    const run = runAnswering({ 'piper -V': VERSION });

    const engine = await resolveEngine({ root, platform: 'linux-x64', run });

    assert.deepEqual(engine, { kind: 'installed', bin: layout.binary, args: [] });
    assert.deepEqual(run.calls, [], 'the installed binary is read from disk, never probed');
  });

  test('names the Windows executable piper.exe when that is what was installed', async () => {
    const root = scratchDir();
    const layout = packageInstall(root, 'win32-x64', 'piper.exe');
    const engine = await resolveEngine({ root, platform: 'win32-x64', run: runAnswering({}) });

    assert.deepEqual(engine, { kind: 'installed', bin: layout.binary, args: [] });
    assert.equal(path.basename(engine.bin), 'piper.exe');
  });
});

describe('piper on PATH', () => {
  test('is proven by `piper -V` printing a line that starts with `piper `', async () => {
    const run = runAnswering({ 'piper -V': VERSION });

    const engine = await resolveEngine({ root: scratchDir(), platform: 'linux-x64', run });

    assert.deepEqual(engine, { kind: 'path', bin: 'piper', args: [] });
    assert.equal(run.calls.length, 1);
    assert.equal(run.calls[0].bin, 'piper');
    assert.deepEqual(run.calls[0].argv, ['-V']);
    assert.ok(Number.isInteger(run.calls[0].options.timeoutMs));
    assert.ok(run.calls[0].options.timeoutMs > 0);
  });

  test('a non-zero exit is not that engine, even when the output looks right', async () => {
    const run = runAnswering({ 'piper -V': { status: 1, stdout: 'piper 1.9.0\n', stderr: '', error: null } });
    assert.equal(await resolveEngine({ root: scratchDir(), platform: 'linux-x64', run }), null);
  });

  test('any other first word is not that engine', async () => {
    for (const stdout of ['Python 3.12.1\n', 'piper\n', '', 'not piper 1.9.0\n']) {
      const run = runAnswering({ 'piper -V': { status: 0, stdout, stderr: '', error: null } });
      assert.equal(await resolveEngine({ root: scratchDir(), platform: 'linux-x64', run }), null, stdout);
    }
  });

  test('a runner that throws, a timeout and a missing binary all move to the next engine', async () => {
    const throwing = runAnswering({ 'piper -V': new Error('spawn failed') });
    assert.equal(await resolveEngine({ root: scratchDir(), platform: 'linux-x64', run: throwing }), null);

    const timeout = runAnswering({
      'piper -V': { status: null, stdout: '', stderr: '', error: new Error('timeout') },
    });
    assert.equal(await resolveEngine({ root: scratchDir(), platform: 'linux-x64', run: timeout }), null);

    const missing = runAnswering({});
    assert.equal(await resolveEngine({ root: scratchDir(), platform: 'linux-x64', run: missing }), null);
    assert.deepEqual(missing.calls.map((call) => call.bin), ['piper', 'python3']);
  });
});

describe('the Python module engine', () => {
  test('is reached through python3 with `-m piper_tts -V` on linux and macOS', async () => {
    const run = runAnswering({ 'python3 -m piper_tts -V': VERSION });

    const engine = await resolveEngine({ root: scratchDir(), platform: 'linux-x64', run });

    assert.deepEqual(engine, { kind: 'python', bin: 'python3', args: ['-m', 'piper_tts'] });
    assert.deepEqual(run.calls.map((call) => call.bin), ['piper', 'python3']);
    assert.deepEqual(run.calls[1].argv, ['-m', 'piper_tts', '-V']);
  });

  test('asks `python` before `python3` on Windows, and answers the one that answered', async () => {
    const first = runAnswering({ 'python -m piper_tts -V': VERSION });
    assert.deepEqual(
      await resolveEngine({ root: scratchDir(), platform: 'win32-x64', run: first }),
      { kind: 'python', bin: 'python', args: ['-m', 'piper_tts'] },
    );
    assert.deepEqual(first.calls.map((call) => call.bin), ['piper', 'python']);

    const second = runAnswering({ 'python3 -m piper_tts -V': VERSION });
    assert.deepEqual(
      await resolveEngine({ root: scratchDir(), platform: 'win32-x64', run: second }),
      { kind: 'python', bin: 'python3', args: ['-m', 'piper_tts'] },
    );
    assert.deepEqual(second.calls.map((call) => call.bin), ['piper', 'python', 'python3']);
  });

  test('never asks `python` on a host that is not Windows', async () => {
    const run = runAnswering({});
    await resolveEngine({ root: scratchDir(), platform: 'darwin-arm64', run });
    assert.deepEqual(run.calls.map((call) => call.bin), ['piper', 'python3']);
  });
});

describe('the resolution order', () => {
  test('this package\'s install wins over PATH and Python', async () => {
    const root = scratchDir();
    const layout = packageInstall(root, 'linux-x64', 'piper');
    const run = runAnswering({ 'piper -V': VERSION, 'python3 -m piper_tts -V': VERSION });

    assert.equal((await resolveEngine({ root, platform: 'linux-x64', run })).kind, 'installed');
    assert.equal((await resolveEngine({ root, platform: 'linux-x64', run })).bin, layout.binary);
    assert.deepEqual(run.calls, []);
  });

  test('PATH wins over Python, and is asked before it', async () => {
    const run = runAnswering({ 'piper -V': VERSION, 'python3 -m piper_tts -V': VERSION });

    const engine = await resolveEngine({ root: scratchDir(), platform: 'linux-x64', run });

    assert.deepEqual(engine, { kind: 'path', bin: 'piper', args: [] });
    assert.deepEqual(run.calls.map((call) => call.bin), ['piper']);
  });

  test('nothing that answers is `null`, and each call probes again', async () => {
    const run = runAnswering({});
    assert.equal(await resolveEngine({ root: scratchDir(), platform: 'linux-x64', run }), null);
    assert.equal(await resolveEngine({ root: scratchDir(), platform: 'linux-x64', run }), null);
    assert.deepEqual(run.calls.map((call) => call.bin), ['piper', 'python3', 'piper', 'python3']);
  });
});

describe('narrationCommandOf', () => {
  const model = '/models/voices/en_US-lessac-medium/voice.onnx';
  const output = '/tmp/narration.wav';

  test('keeps the fixed narration argv and prepends this package\'s own bin', () => {
    const command = narrationCommandOf({ kind: 'installed', bin: '/models/piper/linux-x64/piper', args: [] }, { model, output });
    assert.deepEqual(command, {
      bin: '/models/piper/linux-x64/piper',
      argv: ['--model', model, '--output_file', output],
      input: null,
    });
  });

  test('keeps `piper` on PATH unchanged', () => {
    const command = narrationCommandOf({ kind: 'path', bin: 'piper', args: [] }, { model, output });
    assert.deepEqual(command, { bin: 'piper', argv: ['--model', model, '--output_file', output], input: null });
  });

  test('prepends the Python module\'s own argv prefix', () => {
    const command = narrationCommandOf({ kind: 'python', bin: 'python3', args: ['-m', 'piper_tts'] }, { model, output });
    assert.deepEqual(command, {
      bin: 'python3',
      argv: ['-m', 'piper_tts', '--model', model, '--output_file', output],
      input: null,
    });
  });

  test('carries the text narration hands to stdin', () => {
    const command = narrationCommandOf(
      { kind: 'python', bin: 'python3', args: ['-m', 'piper_tts'] },
      { model, output, input: 'Hola.' },
    );
    assert.equal(command.input, 'Hola.');
  });
});

describe('the one fixed sentence per platform', () => {
  test('names the two commands that install the engine on linux and macOS', () => {
    assert.equal(
      ENGINE_SENTENCES.posix,
      'The local voice needs the piper engine; install it with uv tool install piper-tts, or with pipx install piper-tts when uv is not available, then run this again.',
    );
    assert.match(ENGINE_SENTENCES.posix, /uv tool install piper-tts/);
    assert.match(ENGINE_SENTENCES.posix, /pipx install piper-tts/);
  });

  test('never proposes brew, pacman or a plain pip install on linux or macOS', () => {
    assert.doesNotMatch(ENGINE_SENTENCES.posix, /\bbrew\b/);
    assert.doesNotMatch(ENGINE_SENTENCES.posix, /\bpacman\b/);
    assert.equal(ENGINE_SENTENCES.posix.includes('pip install'), false);
  });

  test('names pip install on Windows, where no environment marker refuses it', () => {
    assert.equal(
      ENGINE_SENTENCES.win32,
      'The local voice needs the piper engine; install it with pip install piper-tts, then run this again.',
    );
    assert.match(ENGINE_SENTENCES.win32, /pip install piper-tts/);
    assert.doesNotMatch(ENGINE_SENTENCES.win32, /\bbrew\b/);
    assert.doesNotMatch(ENGINE_SENTENCES.win32, /\bpacman\b/);
  });

  test('states that a voice is the model an engine reads', () => {
    assert.equal(
      ENGINE_SENTENCES.voice_missing,
      'The piper engine is installed and a voice is the model it reads, so the voices are downloaded next.',
    );
    assert.match(ENGINE_SENTENCES.voice_missing, /model/);
    assert.match(ENGINE_SENTENCES.voice_missing, /downloaded next/);
  });

  test('chooses the sentence from the platform, and macOS reads the linux one', () => {
    assert.equal(engineInstallSentence('linux-x64'), ENGINE_SENTENCES.posix);
    assert.equal(engineInstallSentence('darwin-arm64'), ENGINE_SENTENCES.posix);
    assert.equal(engineInstallSentence('win32-x64'), ENGINE_SENTENCES.win32);
    assert.equal(engineInstallSentence('win32'), ENGINE_SENTENCES.win32);
    assert.equal(engineInstallSentence(undefined), ENGINE_SENTENCES.posix);
  });
});

// --- the installer that will run -------------------------------------------------------------

const OK = Object.freeze({ status: 0, stdout: 'ok\n', stderr: '', error: null });

describe('the detected installer', () => {
  test('prefers uv on linux and macOS, with the exact command it will run', async () => {
    const run = runAnswering({ 'uv --version': OK, 'pipx --version': OK });

    const installer = await detectInstaller({ platform: 'linux-x64', run });

    assert.deepEqual(installer, {
      kind: 'uv',
      bin: 'uv',
      argv: ['tool', 'install', '--index-url', 'https://pypi.org/simple', 'piper-tts'],
      command: 'uv tool install --index-url https://pypi.org/simple piper-tts',
    });
    assert.deepEqual(run.calls.map((call) => `${call.bin} ${call.argv.join(' ')}`), ['uv --version']);
    assert.equal(run.calls[0].options.timeoutMs > 0, true);
  });

  test('falls back to pipx when uv does not answer', async () => {
    const run = runAnswering({ 'pipx --version': OK });

    const installer = await detectInstaller({ platform: 'darwin-arm64', run });

    assert.deepEqual(installer, {
      kind: 'pipx',
      bin: 'pipx',
      argv: ['install', '--pip-args=--index-url https://pypi.org/simple', 'piper-tts'],
      command: 'pipx install --pip-args=--index-url https://pypi.org/simple piper-tts',
    });
    assert.deepEqual(run.calls.map((call) => call.bin), ['uv', 'pipx']);
  });

  test('never asks pip on linux or macOS, and answers null when neither answers', async () => {
    const run = runAnswering({});

    assert.equal(await detectInstaller({ platform: 'linux-x64', run }), null);
    assert.deepEqual(run.calls.map((call) => call.bin), ['uv', 'pipx']);
  });

  test('a probe that throws, exits non-zero or prints nothing proof is not that installer', async () => {
    const throwing = runAnswering({ 'uv --version': new Error('spawn failed'), 'pipx --version': OK });
    assert.equal((await detectInstaller({ platform: 'linux-x64', run: throwing })).kind, 'pipx');

    const failed = runAnswering({
      'uv --version': { status: 1, stdout: 'uv 0.4.0', stderr: '', error: null },
      'pipx --version': OK,
    });
    assert.equal((await detectInstaller({ platform: 'linux-x64', run: failed })).kind, 'pipx');
  });

  test('prefers `python -m pip` on Windows, before py, uv and pipx', async () => {
    const run = runAnswering({
      'python -m pip --version': OK,
      'py -m pip --version': OK,
      'uv --version': OK,
      'pipx --version': OK,
    });

    const installer = await detectInstaller({ platform: 'win32-x64', run });

    assert.deepEqual(installer, {
      kind: 'pip',
      bin: 'python',
      argv: ['-m', 'pip', 'install', '--user', '--index-url', 'https://pypi.org/simple', 'piper-tts'],
      command: 'python -m pip install --user --index-url https://pypi.org/simple piper-tts',
    });
    assert.deepEqual(run.calls.map((call) => call.bin), ['python']);
    assert.deepEqual(run.calls[0].argv, ['-m', 'pip', '--version']);
  });

  test('takes `py -m pip` second on Windows, and then the two pipx-family tools', async () => {
    const py = runAnswering({ 'py -m pip --version': OK });
    assert.deepEqual(await detectInstaller({ platform: 'win32-x64', run: py }), {
      kind: 'py',
      bin: 'py',
      argv: ['-m', 'pip', 'install', '--user', '--index-url', 'https://pypi.org/simple', 'piper-tts'],
      command: 'py -m pip install --user --index-url https://pypi.org/simple piper-tts',
    });
    assert.deepEqual(py.calls.map((call) => call.bin), ['python', 'py']);

    const uv = runAnswering({ 'uv --version': OK });
    assert.equal((await detectInstaller({ platform: 'win32-x64', run: uv })).kind, 'uv');
    assert.deepEqual(uv.calls.map((call) => call.bin), ['python', 'py', 'uv']);
  });

  test('the sentence names the exact command the detection answered', () => {
    const uv = { kind: 'uv', bin: 'uv', argv: ['tool', 'install', '--index-url', 'https://pypi.org/simple', 'piper-tts'], command: 'uv tool install --index-url https://pypi.org/simple piper-tts' };
    const pipx = { kind: 'pipx', bin: 'pipx', argv: ['install', '--pip-args=--index-url https://pypi.org/simple', 'piper-tts'], command: 'pipx install --pip-args=--index-url https://pypi.org/simple piper-tts' };
    const pip = { kind: 'pip', bin: 'python', argv: ['-m', 'pip', 'install', '--user', '--index-url', 'https://pypi.org/simple', 'piper-tts'], command: 'python -m pip install --user --index-url https://pypi.org/simple piper-tts' };

    assert.equal(
      installerInstallSentence(uv),
      'The local voice needs the piper engine; install it with uv tool install --index-url https://pypi.org/simple piper-tts, then run this again.',
    );
    assert.equal(
      installerInstallSentence(pipx),
      'The local voice needs the piper engine; install it with pipx install --pip-args=--index-url https://pypi.org/simple piper-tts, then run this again.',
    );
    assert.equal(
      installerInstallSentence(pip),
      'The local voice needs the piper engine; install it with python -m pip install --user --index-url https://pypi.org/simple piper-tts, then run this again.',
    );
  });

  test('the missing-installer sentences name the tool family that is absent', () => {
    assert.equal(
      missingInstallerSentence('linux-x64'),
      'The local voice needs the piper engine, and neither uv nor pipx is available to install it; install uv or pipx, then run this again.',
    );
    assert.equal(
      missingInstallerSentence('win32-x64'),
      'The local voice needs the piper engine, and pip is not available to install it; install Python with pip, then run this again.',
    );
    assert.doesNotMatch(missingInstallerSentence('linux-x64'), /\bbrew\b/);
    assert.doesNotMatch(missingInstallerSentence('darwin-arm64'), /\bpacman\b/);
    assert.equal(missingInstallerSentence('linux-x64').includes('pip install'), false);
  });
});
