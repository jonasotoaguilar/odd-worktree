'use strict';
// T5 (S20 — video-providers-local): the short confirmation for one pool entry.
//
// Contract under test:
// - `lib/video-generation/wan/confirmation.js` builds the lines a person reads before a model
//   install: ONE line per file with only its name and its exact byte count, ONE total line, ONE
//   licence line for the whole entry, ONE digest line, and ONE line stating the free disk needed and
//   the destination. T12 moved that shape into `lib/video-generation/install-confirmation.js`, so
//   this file pins the Wan facts the shared formatter is given and prints.
// - The dialog owns its own title: the formatter never prints one.
// - Files already installed are listed in ONE `Already installed:` line and are not downloaded.
// - No line text appears twice, and the whole confirmation for the largest entry fits in 12 lines.
// - The function imports nothing from the piper install, so the shared formatter is the only shape.
//
// No file is read but the module's own source, and no request is made: this is a formatter.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { componentsOf, downloadBytesOf, entryOf, formatGib, requiredFreeBytes } = require('../../lib/video-generation/wan/catalog.js');
const { wanConfirmationLines } = require('../../lib/video-generation/wan/confirmation.js');

const ROOT = path.resolve(__dirname, '..', '..');
const DESTINATION = '/home/someone/.pi/agent/video/models/wan';
const SMALL = entryOf('wan21-t2v-1.3b-q4');
const LARGEST = entryOf('wan22-ti2v-5b-q8');
const Q4 = entryOf('wan22-ti2v-5b-q4');

// The exact byte count the way the formatter states it.
const commas = (bytes) => String(bytes).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

const licenceLines = (lines) => lines.filter((line) => line.startsWith('Licence: '));
const digestLines = (lines) => lines.filter((line) => line.startsWith('Digest: '));
const totalLines = (lines) => lines.filter((line) => line.startsWith('Total: '));
const downloadLines = (lines) => lines.filter((line) => line.startsWith('Download: '));
const alreadyLines = (lines) => lines.filter((line) => line.startsWith('Already installed: '));

describe('the wan install confirmation', () => {
  test('states each file once with its name and size, then the shared facts once (S20)', () => {
    assert.deepEqual(wanConfirmationLines(Q4, { installed: [], destination: DESTINATION }), [
      'Download: Wan2.2-TI2V-5B-Q4_K_M.gguf, 3,433,116,000 bytes',
      'Download: umt5-xxl-encoder-Q4_K_M.gguf, 3,655,145,312 bytes',
      'Download: wan2.2_vae.safetensors, 1,409,400,960 bytes',
      'Total: 8,497,662,272 bytes',
      'Licence: Apache-2.0, declared on each model card',
      'Digest: sha256 published by the publisher, 3 files',
      `Needs ${formatGib(requiredFreeBytes(downloadBytesOf(Q4)))} GiB free; installs into ${DESTINATION}`,
    ]);
  });

  test('fits the largest entry inside twelve lines, with no line repeated (S20)', () => {
    const lines = wanConfirmationLines(LARGEST, { installed: [], destination: DESTINATION });
    assert.ok(lines.length <= 12, `the largest entry states ${lines.length} lines`);
    assert.equal(new Set(lines).size, lines.length, 'no line text appears twice');
    assert.equal(downloadLines(lines).length, componentsOf(LARGEST).length, 'one line per file');
    assert.equal(totalLines(lines).length, 1);
    assert.equal(licenceLines(lines).length, 1, 'the licence is said once, not once per file');
    assert.equal(digestLines(lines).length, 1, 'the digest policy is said once');
    assert.equal(alreadyLines(lines).length, 0);
    assert.match(lines[lines.length - 1], /^Needs \d+\.\d GiB free; installs into \//);
    assert.equal(lines[lines.length - 1].includes(DESTINATION), true);
  });

  test('states only a name and a size on a file line', () => {
    for (const entry of [SMALL, LARGEST]) {
      for (const line of downloadLines(wanConfirmationLines(entry, { installed: [], destination: DESTINATION }))) {
        assert.match(line, /^Download: [^,]+, [\d,]+ bytes$/);
        assert.ok(!line.includes('Licence:') && !line.includes('Digest:'));
      }
    }
  });

  test('lists the installed files in one line and leaves them out of the total', () => {
    const encoder = componentsOf(Q4)[1];
    const lines = wanConfirmationLines(Q4, { installed: [encoder.file], destination: DESTINATION });
    assert.deepEqual(alreadyLines(lines), [`Already installed: ${encoder.file}`]);
    assert.deepEqual(downloadLines(lines), [
      'Download: Wan2.2-TI2V-5B-Q4_K_M.gguf, 3,433,116,000 bytes',
      'Download: wan2.2_vae.safetensors, 1,409,400,960 bytes',
    ]);
    const remaining = componentsOf(Q4)
      .filter((row) => row.id !== encoder.id)
      .reduce((sum, row) => sum + row.bytes, 0);
    assert.deepEqual(totalLines(lines), [`Total: ${commas(remaining)} bytes`]);
    assert.equal(new Set(lines).size, lines.length);
    assert.ok(lines.length <= 12);
  });

  test('lists every installed file on that one line and states a zero need', () => {
    const files = componentsOf(SMALL).map((row) => row.file);
    const lines = wanConfirmationLines(SMALL, { installed: files, destination: DESTINATION });
    assert.deepEqual(alreadyLines(lines), [`Already installed: ${files.join(', ')}`]);
    assert.deepEqual(downloadLines(lines), []);
    assert.deepEqual(totalLines(lines), ['Total: 0 bytes']);
    assert.match(lines[lines.length - 1], /^Needs 0\.0 GiB free; installs into /);
  });

  test('prints no title of its own and stays a formatter the shared one can serve (S20)', () => {
    const source = fs.readFileSync(path.join(ROOT, 'lib', 'video-generation', 'wan', 'confirmation.js'), 'utf8');
    assert.ok(!/require\([^)]*piper/.test(source), 'the formatter imports nothing from the piper install');
    assert.ok(/install-confirmation\.js/.test(source), 'it speaks through the ONE shared formatter');
    const lines = wanConfirmationLines(SMALL, { installed: [], destination: DESTINATION });
    assert.ok(!lines.some((line) => /^(Install|Wan)/.test(line)), 'the panel owns the title');
    assert.equal(lines.filter((line) => line.trim() === '').length, 0, 'no blank line');
  });

  test('resolves the entry from its id as well as from the row', () => {
    assert.deepEqual(
      wanConfirmationLines('wan21-t2v-1.3b-q4', { installed: [], destination: DESTINATION }),
      wanConfirmationLines(SMALL, { installed: [], destination: DESTINATION }),
    );
  });
});
