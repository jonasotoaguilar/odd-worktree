'use strict';
// S8 (skill-triggers): the manifest is decided on ONE open descriptor, and these two cases are the
// reason. A pathname `stat` followed by a pathname `read` lets the file be replaced — by a FIFO, a
// directory or a bigger document — or simply grown between the check and the read, and both defects
// were reproduced against the earlier code: a 23-byte manifest grew to 20,023 bytes and loaded past
// a 16 KiB cap. The reader is exercised directly, because the property under test is the descriptor's
// and not the plugin's.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readManifestDefault } = require('../../lib/skills/skill-triggers.ts');

const CAP = 16 * 1024;
const BODY = '{"bash":["git branch"]}';

/** One fixture manifest: its own temp directory, removed when the case ends. */
function manifest(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-manifest-race-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'triggers.json');
  fs.writeFileSync(file, BODY);
  return file;
}

test('S8: a manifest that grows after the metadata snapshot is read only up to the cap', (t) => {
  for (const size of [CAP, CAP + 1, 20023]) {
    const file = manifest(t);
    const suffix = ' '.repeat(size - Buffer.byteLength(BODY));
    const fstatSync = fs.fstatSync;
    const readSync = fs.readSync;
    let bytes = 0;
    let snapshots = 0;
    let snapshotSize;
    try {
      // The growth lands exactly where the earlier code trusted a stale size: after `fstat`.
      fs.fstatSync = (fd) => {
        const stats = fstatSync(fd);
        snapshots += 1;
        snapshotSize = stats.size;
        fs.appendFileSync(file, suffix);
        return stats;
      };
      // Short reads force the bounded loop to accumulate, which is what the cap relies on.
      fs.readSync = (fd, buffer, offset, length, position) => {
        const read = readSync(fd, buffer, offset, Math.min(length, 313), position);
        bytes += read;
        return read;
      };
      assert.equal(readManifestDefault(file), size === CAP ? BODY + suffix : null, `size ${size}`);
    } finally {
      fs.fstatSync = fstatSync;
      fs.readSync = readSync;
    }
    assert.equal(snapshots, 1, 'one metadata snapshot per read');
    assert.equal(snapshotSize, Buffer.byteLength(BODY), 'the snapshot saw the small file');
    assert.equal(bytes, Math.min(size, CAP + 1), 'never one byte past the sentinel');
    assert.equal(fs.readFileSync(file, 'utf8'), BODY + suffix, 'the reader never changed the file');
  }
});

test('S8: replacing the path after the snapshot cannot change the descriptor being read', (t) => {
  const file = manifest(t);
  const fstatSync = fs.fstatSync;
  try {
    // The path becomes a directory; the open descriptor still points at the original document.
    fs.fstatSync = (fd) => {
      const stats = fstatSync(fd);
      fs.renameSync(file, `${file}.original`);
      fs.mkdirSync(file);
      return stats;
    };
    assert.equal(readManifestDefault(file), BODY);
  } finally {
    fs.fstatSync = fstatSync;
  }
  assert.equal(readManifestDefault(file), null, 'a directory named triggers.json is not a manifest');
  assert.equal(fs.readFileSync(`${file}.original`, 'utf8'), BODY);
});
