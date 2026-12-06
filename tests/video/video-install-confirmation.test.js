'use strict';
// T12 (S20 — video-providers-local): the ONE install-confirmation formatter.
//
// Contract under test:
// - `sharedConfirmationLines` states each file ONCE (its name and its exact bytes), the total once,
//   the licence once when every file shares it (else one line per licence naming its files), and one
//   line per DISTINCT digest policy with how many files follow it, the file named when it is alone.
// - Files already installed ride ONE `Already installed:` line and are neither downloaded nor
//   totalled; free disk is binary with one decimal and is stated only when the caller gave both the
//   destination and the free bytes.
// - `extraLines` come last, verbatim, and the dialog owns its own title: no line here is one.
// - The three GENERATORS answer from it: the Piper engine and voices (one binary plus six voice
//   files), the Wan pool (the largest entry's three files) and the HyperFrames engine dialog. For
//   each, no line text appears twice, the count limit holds and every file of the input is NAMED.
//
// No file is read, no request is made and nothing is installed: this is a formatter, and the
// generators are only asked for the lines they would show.

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');

const { sharedConfirmationLines } = require('../../lib/video-generation/install-confirmation.js');
const { createInstaller } = require('../../lib/video-generation/command.js');
const piperCatalog = require('../../lib/video-generation/piper/catalog.js');
const { entryOf, componentsOf, downloadBytesOf, formatGib, requiredFreeBytes } = require('../../lib/video-generation/wan/catalog.js');
const { wanConfirmationLines } = require('../../lib/video-generation/wan/confirmation.js');

const INSTALL_ROOT = path.join(os.tmpdir(), 'odd-video-install-confirmation', 'video', 'models');
const DESTINATION = '/home/someone/.pi/agent/video/models/wan';

const downloadLines = (lines) => lines.filter((line) => line.startsWith('Download: '));
const totalLines = (lines) => lines.filter((line) => line.startsWith('Total: '));
const licenceLines = (lines) => lines.filter((line) => line.startsWith('Licence: '));
const digestLines = (lines) => lines.filter((line) => line.startsWith('Digest: '));
const alreadyLines = (lines) => lines.filter((line) => line.startsWith('Already installed: '));

// The bytes a person reads, grouped: the formatter's own shape, spelled here so a pin does not
// depend on the module under test for its expected text.
const commas = (bytes) => String(bytes).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function file(name, bytes, overrides = {}) {
  return { name, bytes, licence: 'MIT', digestSource: 'published', ...overrides };
}

describe('the shared install confirmation', () => {
  test('states each file once with its name and exact bytes, then the total once (S20)', () => {
    const lines = sharedConfirmationLines({
      files: [
        file('a.gguf', 2646462),
        file('b.gguf', 7248),
      ],
      destination: DESTINATION,
      freeBytes: 3 * 1024 ** 3,
    });

    assert.deepEqual(lines, [
      'Download: a.gguf, 2,646,462 bytes',
      'Download: b.gguf, 7,248 bytes',
      'Total: 2,653,710 bytes',
      'Licence: MIT',
      'Digest: sha256 published by the publisher, 2 files',
      `Needs 3.0 GiB free; installs into ${DESTINATION}`,
    ]);
    assert.equal(new Set(lines).size, lines.length, 'no line text appears twice');
  });

  test('states the licence ONCE when every file shares it, and one line per licence when they differ', () => {
    const same = sharedConfirmationLines({ files: [file('a', 1), file('b', 2)], destination: DESTINATION, freeBytes: 1 });
    assert.deepEqual(licenceLines(same), ['Licence: MIT']);

    const mixed = sharedConfirmationLines({
      files: [file('a', 1), file('b', 2, { licence: 'Apache-2.0' }), file('c', 3)],
      destination: DESTINATION,
      freeBytes: 1,
    });
    assert.deepEqual(licenceLines(mixed), [
      'Licence: MIT: a, c',
      'Licence: Apache-2.0: b',
    ]);
    assert.equal(new Set(mixed).size, mixed.length);
  });

  test('states ONE line per digest policy with its count, naming the file a policy has alone', () => {
    const published = [1, 2, 3, 4].map((index) => file(`published-${index}.gguf`, index));
    const measured = [1, 2, 3].map((index) => file(`measured-${index}.gguf`, 10 + index, {
      digestSource: 'measured',
      measuredOn: '2026-12-05',
    }));

    const lines = sharedConfirmationLines({
      files: [...published, ...measured],
      destination: DESTINATION,
      freeBytes: 1,
    });
    assert.deepEqual(digestLines(lines), [
      'Digest: sha256 published by the publisher, 4 files',
      'Digest: sha256 measured by this project on 2026-12-05, not published by the publisher, 3 files',
    ]);
    assert.equal(new Set(lines).size, lines.length);

    const alone = sharedConfirmationLines({
      files: [file('only.gguf', 1, { digestSource: 'measured', measuredOn: '2026-12-05' })],
      destination: DESTINATION,
      freeBytes: 1,
    });
    assert.deepEqual(digestLines(alone), [
      'Digest: sha256 measured by this project on 2026-12-05, not published by the publisher, only.gguf',
    ]);
  });

  test('states a one-file confirmation without repeating its size as a second fact about it', () => {
    const lines = sharedConfirmationLines({ files: [file('solo.onnx', 63201294)], destination: DESTINATION, freeBytes: 1 });
    assert.deepEqual(lines, [
      'Download: solo.onnx, 63,201,294 bytes',
      'Total: 63,201,294 bytes',
      'Licence: MIT',
      'Digest: sha256 published by the publisher, solo.onnx',
      `Needs 0.0 GiB free; installs into ${DESTINATION}`,
    ]);
  });

  test('lists the installed files in ONE line and leaves them out of the download and the total', () => {
    const lines = sharedConfirmationLines({
      files: [
        file('done.gguf', 100, { installed: true }),
        file('pending.gguf', 200),
        file('also-done.gguf', 300, { installed: true }),
      ],
      destination: DESTINATION,
      freeBytes: 1,
    });
    assert.deepEqual(downloadLines(lines), ['Download: pending.gguf, 200 bytes']);
    assert.deepEqual(totalLines(lines), ['Total: 200 bytes']);
    assert.deepEqual(alreadyLines(lines), ['Already installed: done.gguf, also-done.gguf']);
    assert.equal(new Set(lines).size, lines.length);
  });

  test('prints the caller\'s extra lines last, verbatim, and never a title of its own', () => {
    const extras = [
      'HyperFrames: hyperframes@0.7.17, from the npm registry, through npx --yes hyperframes@0.7.17 doctor --json',
      'Needs Node 22 or newer and ffmpeg; the doctor reports which one is missing',
    ];
    const lines = sharedConfirmationLines({ files: [file('a', 1)], destination: DESTINATION, freeBytes: 1, extraLines: extras });
    assert.deepEqual(lines.slice(-extras.length), extras);
    assert.ok(!lines.some((line) => /^(Install|Download the)/.test(line)), 'the panel owns the title');
    assert.equal(lines.filter((line) => line.trim() === '').length, 0, 'no blank line');

    const engine = sharedConfirmationLines({ extraLines: extras });
    assert.deepEqual(engine, extras, 'an engine install has no file of its own to state');
  });

  test('states the free-space line only when the caller gave both facts it needs', () => {
    const withoutFree = sharedConfirmationLines({ files: [file('a', 1)], destination: DESTINATION });
    assert.equal(withoutFree.some((line) => line.startsWith('Needs ')), false);
    const withoutDestination = sharedConfirmationLines({ files: [file('a', 1)], freeBytes: 1 });
    assert.equal(withoutDestination.some((line) => line.startsWith('Needs ')), false);
  });
});

describe('the generators answer from the shared formatter', () => {
  const created = (options) => createInstaller({
    installRoot: INSTALL_ROOT,
    platform: 'linux-x64',
    catalog: piperCatalog.CATALOG,
    ...options,
  });

  test('the Piper engine: seven files, at most twelve lines, no duplicate, every file named', async () => {
    const answer = await created({ resolveEngine: async () => null }).confirmation('piper');
    assert.equal(answer.mode, 'native');

    const row = piperCatalog.binaryEntryOf('linux-x64', piperCatalog.CATALOG);
    const names = [
      row.asset,
      ...piperCatalog.CATALOG.voices.flatMap((voice) => voice.files.map((item) => item.name)),
    ];
    assert.equal(names.length, 7, 'the Piper case is one binary and six voice files');
    for (const name of names) {
      assert.ok(answer.lines.some((line) => line.includes(name)), `every file is named: ${name}`);
    }
    assert.ok(answer.lines.length <= 12, `the Piper case states ${answer.lines.length} lines`);
    assert.equal(new Set(answer.lines).size, answer.lines.length, 'no line text appears twice');
    assert.deepEqual(licenceLines(answer.lines), ['Licence: MIT'], 'the shared licence is said once');
    assert.equal(digestLines(answer.lines).length, 2, 'one line per distinct digest policy');
    assert.ok(digestLines(answer.lines).some((line) => /, 4 files$/.test(line)));
    assert.ok(digestLines(answer.lines).some((line) => /, 3 files$/.test(line)));
    assert.deepEqual(downloadLines(answer.lines).length, 7, 'one line per file');
  });

  test('the Piper voices alone: six files, at most twelve lines, no duplicate, every file named', async () => {
    const answer = await created({ resolveEngine: async () => ({ kind: 'path', bin: 'piper', args: [] }) }).confirmation('piper');
    assert.equal(answer.mode, 'voices');
    const names = piperCatalog.CATALOG.voices.flatMap((voice) => voice.files.map((item) => item.name));
    for (const name of names) assert.ok(answer.lines.some((line) => line.includes(name)), name);
    assert.ok(answer.lines.length <= 12, `the voices case states ${answer.lines.length} lines`);
    assert.equal(new Set(answer.lines).size, answer.lines.length);
  });

  test('the Wan pool: its largest entry stays inside twelve lines, no duplicate, every file named', () => {
    const entry = entryOf('wan22-ti2v-5b-q8');
    const lines = wanConfirmationLines(entry, { installed: [], destination: DESTINATION });

    for (const component of componentsOf(entry)) {
      assert.ok(downloadLines(lines).some((line) => line.includes(component.file)), component.file);
    }
    assert.ok(lines.length <= 12, `the largest entry states ${lines.length} lines`);
    assert.equal(new Set(lines).size, lines.length);
    assert.deepEqual(totalLines(lines), [`Total: ${commas(downloadBytesOf(entry))} bytes`]);
    assert.deepEqual(digestLines(lines), ['Digest: sha256 published by the publisher, 3 files']);
    assert.deepEqual(lines.at(-1), `Needs ${formatGib(requiredFreeBytes(downloadBytesOf(entry)))} GiB free; installs into ${DESTINATION}`);
  });

  test('the HyperFrames dialog: the shared shape, its own command sentence and requirements last', async () => {
    const answer = await created({}).confirmation('hyperframes');
    assert.equal(answer.mode, 'engine');
    assert.deepEqual(answer.lines, [
      'HyperFrames: hyperframes@0.7.17, from the npm registry, through npx --yes hyperframes@0.7.17 doctor --json',
      'Needs Node 22 or newer and ffmpeg; the doctor reports which one is missing',
      'Writes into the npx cache under your home directory, not into this project',
    ]);
    assert.equal(new Set(answer.lines).size, answer.lines.length);
  });
});
