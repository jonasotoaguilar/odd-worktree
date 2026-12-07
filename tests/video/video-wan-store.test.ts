'use strict';
// T5 (S9, S10 — video-providers-local): where the local Wan models live.
//
// Contract under test:
// - `lib/video-generation/wan/store.ts` owns ONE injected install root (the video install root the
//   piper store already resolves, `<agentDir>/video/models`) and places every component file once,
//   at `<root>/wan/<file>`, beside a marker that records the sha256 verified at install time. A file
//   shared by two entries (the text encoder, the VAE) is stored ONCE.
// - `status(entry, root)` answers `installed` only when EVERY component file is a regular file of
//   exactly the catalog's byte count AND its digest marker is present; a `.part` file, a wrong size,
//   a missing marker or a missing file answers `not installed` and names what is missing. Detection
//   compares size and marker, so opening a panel never hashes gigabytes.
// - `remove(entry, root)` deletes only the components no OTHER installed entry still needs, and
//   reports what it freed and what it kept.
// - `acceptComponent` is the one place a `.part` becomes an installed component: the catalog's own
//   byte count and SHA-256 decide, a file that fails either is removed, and a verified file is
//   renamed into place and marked.
//
// Every fixture lives in a scratch OS temp directory outside the worktree and is removed here. The
// large component files are created sparse (`truncate`), so the sizes really are the catalog's
// without writing gigabytes of zeroes.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { POOL, componentsOf, downloadBytesOf, entryOf } = require('../../lib/video-generation/wan/catalog.ts');
const {
  DIGEST_SUFFIX,
  PART_SUFFIX,
  StoreError,
  acceptComponent,
  componentPath,
  discardPartials,
  modelsDir,
  remove,
  status,
} = require('../../lib/video-generation/wan/store.ts');

const scratch = [];

function scratchDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-video-wan-')));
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

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const Q4 = entryOf('wan22-ti2v-5b-q4');
const Q3 = entryOf('wan22-ti2v-5b-q3');
const Q8 = entryOf('wan22-ti2v-5b-q8');
const SMALL = entryOf('wan21-t2v-1.3b-q4');

const [Q4_MODEL, Q4_ENCODER, VAE_22] = componentsOf(Q4);
const SMALL_VAE = componentsOf(SMALL)[2];

/** One component on disk, sparse, with its marker: the state an install leaves behind. */
function layComponent(root, component, options: any = {}) {
  const bytes = options.bytes === undefined ? component.bytes : options.bytes;
  const marker = options.marker === undefined ? component.sha256 : options.marker;
  fs.mkdirSync(modelsDir(root), { recursive: true });
  const target = componentPath(root, component);
  fs.writeFileSync(target, '');
  fs.truncateSync(target, bytes);
  if (marker !== null) fs.writeFileSync(`${target}${DIGEST_SUFFIX}`, `${marker}\n`);
  return target;
}

function layEntry(root, entry) {
  return componentsOf(entry).map((component) => layComponent(root, component));
}

const filesOnDisk = (root) => fs.readdirSync(modelsDir(root)).sort();

describe('the wan store layout', () => {
  test('places every component once at <root>/wan/<file> (S8 layer 3)', () => {
    const root = scratchDir();
    assert.equal(modelsDir(root), path.join(root, 'wan'));
    assert.equal(componentPath(root, Q4_MODEL), path.join(root, 'wan', 'Wan2.2-TI2V-5B-Q4_K_M.gguf'));
    assert.equal(PART_SUFFIX, '.part');
    assert.equal(DIGEST_SUFFIX, '.sha256');
    assert.equal(new Set(POOL.flatMap((entry) => componentsOf(entry).map((row) => row.file))).size, 9,
      'nine files cover four entries: the encoder and the VAE are shared, the file names are not');
  });

  test('refuses a component name that is not one path segment', () => {
    const root = scratchDir();
    assert.throws(() => componentPath(root, { file: '../escape.gguf' }), (error) => {
      assert.ok(error instanceof StoreError);
      assert.equal(error.code, 'install_outside_root');
      return true;
    });
  });

  test('refuses an install root it cannot use', () => {
    const parent = scratchDir();
    const file = path.join(parent, 'not-a-directory');
    fs.writeFileSync(file, 'x');
    assert.throws(() => modelsDir(file), (error) => {
      assert.ok(error instanceof StoreError);
      assert.equal(error.code, 'install_root_invalid');
      return true;
    });
  });
});

describe('the wan install status', () => {
  test('answers not installed for a root that holds nothing, and lists every file', () => {
    const root = scratchDir();
    const answer = status(Q4, root);
    assert.equal(answer.id, 'wan22-ti2v-5b-q4');
    assert.equal(answer.state, 'not installed');
    assert.deepEqual(answer.missing, componentsOf(Q4).map((row) => row.file));
    assert.equal(answer.missingBytes, downloadBytesOf(Q4));
    assert.equal(answer.installedBytes, 0);
    assert.equal(fs.existsSync(modelsDir(root)), false, 'a status read creates nothing');
  });

  test('answers installed when every file has its exact size and its marker', () => {
    const root = scratchDir();
    layEntry(root, Q4);
    const answer = status(Q4, root);
    assert.equal(answer.state, 'installed');
    assert.deepEqual(answer.missing, []);
    assert.equal(answer.missingBytes, 0);
    assert.equal(answer.installedBytes, downloadBytesOf(Q4));
    assert.equal(status('wan22-ti2v-5b-q4', root).state, 'installed', 'an id answers the same as the entry');
  });

  test('answers not installed for a wrong size and names the file (S10)', () => {
    const root = scratchDir();
    layEntry(root, Q4);
    layComponent(root, Q4_MODEL, { bytes: Q4_MODEL.bytes - 1 });
    const answer = status(Q4, root);
    assert.equal(answer.state, 'not installed');
    assert.deepEqual(answer.missing, [Q4_MODEL.file]);
    assert.equal(answer.installedBytes, downloadBytesOf(Q4) - Q4_MODEL.bytes);
  });

  test('answers not installed for a .part file, a missing marker and a different digest', () => {
    const root = scratchDir();
    layEntry(root, Q4);

    // A `.part` file is a download in progress, never an installed component.
    const target = componentPath(root, Q4_ENCODER);
    fs.unlinkSync(target);
    fs.unlinkSync(`${target}${DIGEST_SUFFIX}`);
    fs.writeFileSync(`${target}${PART_SUFFIX}`, '');
    fs.truncateSync(`${target}${PART_SUFFIX}`, Q4_ENCODER.bytes);
    assert.deepEqual(status(Q4, root).missing, [Q4_ENCODER.file]);

    // A file without its marker was not verified here, so it does not count.
    fs.renameSync(`${target}${PART_SUFFIX}`, target);
    assert.deepEqual(status(Q4, root).missing, [Q4_ENCODER.file]);

    // A marker that records another digest does not count either.
    fs.writeFileSync(`${target}${DIGEST_SUFFIX}`, `${'0'.repeat(64)}\n`);
    assert.deepEqual(status(Q4, root).missing, [Q4_ENCODER.file]);

    fs.writeFileSync(`${target}${DIGEST_SUFFIX}`, `${Q4_ENCODER.sha256}\n`);
    assert.equal(status(Q4, root).state, 'installed');
  });

  test('answers not installed when a component is missing entirely', () => {
    const root = scratchDir();
    layComponent(root, Q4_MODEL);
    layComponent(root, Q4_ENCODER);
    assert.deepEqual(status(Q4, root).missing, [VAE_22.file]);
  });

  test('answers not installed for an install root that is not a directory', () => {
    const parent = scratchDir();
    const file = path.join(parent, 'not-a-directory');
    fs.writeFileSync(file, 'x');
    const answer = status(Q4, file);
    assert.equal(answer.state, 'not installed');
    assert.equal(answer.missing.length, 3);
  });
});

describe('removing an installed entry', () => {
  test('deletes only the components no other installed entry still needs (S8 layer 3)', () => {
    const root = scratchDir();
    layEntry(root, Q4);
    layEntry(root, SMALL);
    assert.equal(status(Q4, root).state, 'installed');
    assert.equal(status(SMALL, root).state, 'installed');

    const answer = remove(Q4, root);
    assert.equal(answer.id, 'wan22-ti2v-5b-q4');
    assert.deepEqual(answer.freed.map((row) => row.file).sort(), [Q4_MODEL.file, VAE_22.file].sort());
    assert.deepEqual(answer.kept.map((row) => row.file), [Q4_ENCODER.file]);
    assert.deepEqual(answer.kept[0].neededBy, ['wan21-t2v-1.3b-q4'],
      'the kept encoder is named with the installed entry that still needs it');
    assert.equal(answer.freedBytes, Q4_MODEL.bytes + VAE_22.bytes);
    assert.equal(answer.keptBytes, Q4_ENCODER.bytes);

    assert.deepEqual(filesOnDisk(root), [
      'umt5-xxl-encoder-Q4_K_M.gguf',
      'umt5-xxl-encoder-Q4_K_M.gguf.sha256',
      'wan2.1_t2v_1.3b-q4_k_m.gguf',
      'wan2.1_t2v_1.3b-q4_k_m.gguf.sha256',
      'wan_2.1_vae.safetensors',
      'wan_2.1_vae.safetensors.sha256',
    ].sort());
    assert.equal(status(Q4, root).state, 'not installed');
    assert.equal(status(SMALL, root).state, 'installed');

    // With the Q4 entry gone, nothing installed needs the encoder any more.
    const second = remove(SMALL, root);
    assert.equal(second.freed.length, 3);
    assert.deepEqual(second.kept, []);
    assert.deepEqual(filesOnDisk(root), []);
  });

  test('keeps a VAE two installed 5B entries both need', () => {
    const root = scratchDir();
    layEntry(root, Q3);
    layEntry(root, Q8);
    const answer = remove(Q3, root);
    assert.deepEqual(answer.kept.map((row) => row.file), ['wan2.2_vae.safetensors']);
    assert.deepEqual(answer.kept[0].neededBy, ['wan22-ti2v-5b-q8']);
    assert.equal(answer.freed.length, 2);
    assert.equal(status(Q8, root).state, 'installed');
  });

  test('frees nothing when the entry is not on disk, and reports the bytes it freed', () => {
    const root = scratchDir();
    const answer = remove(Q4, root);
    assert.deepEqual(answer.freed, []);
    assert.deepEqual(answer.kept, []);
    assert.equal(answer.freedBytes, 0);
    assert.equal(answer.keptBytes, 0);
    const small = scratchDir();
    layEntry(small, SMALL);
    assert.equal(remove(SMALL, small).freedBytes, downloadBytesOf(SMALL));
    assert.equal(remove(SMALL, small).freedBytes, 0, 'a second removal frees nothing');
  });
});

describe('the one place a part file becomes an installed component', () => {
  const smallRow = (bytes) => ({
    id: 'fixture-small',
    file: 'fixture-small.bin',
    bytes: bytes.length,
    sha256: sha256(bytes),
    url: 'https://huggingface.co/test/fixture/resolve/main/fixture-small.bin',
    host: 'huggingface.co',
    redirectHosts: [],
  });

  const partOf = (root, row) => `${componentPath(root, row)}${PART_SUFFIX}`;

  function layPart(root, row, bytes) {
    fs.mkdirSync(modelsDir(root), { recursive: true });
    fs.writeFileSync(partOf(root, row), bytes);
  }

  test('verifies the size and the digest, renames the file and records the digest', async () => {
    const root = scratchDir();
    const bytes = Buffer.from('fixture wan component bytes');
    const row = smallRow(bytes);
    layPart(root, row, bytes);
    const accepted = await acceptComponent({ root, component: row });
    assert.equal(accepted.bytes, bytes.length);
    assert.equal(accepted.sha256, row.sha256);
    assert.equal(fs.existsSync(partOf(root, row)), false);
    assert.deepEqual(fs.readFileSync(componentPath(root, row)), bytes);
    assert.equal(fs.readFileSync(`${componentPath(root, row)}${DIGEST_SUFFIX}`, 'utf8').trim(), row.sha256);
  });

  test('removes a part file whose bytes are not the catalog\'s', async () => {
    const root = scratchDir();
    const row = smallRow(Buffer.from('fixture wan component bytes'));
    layPart(root, row, Buffer.from('fixture wan component BYTES'));
    await assert.rejects(() => acceptComponent({ root, component: row }), (error) => {
      assert.ok(error instanceof StoreError);
      assert.equal(error.code, 'digest_mismatch');
      return true;
    });
    assert.equal(fs.existsSync(partOf(root, row)), false);
    assert.equal(fs.existsSync(componentPath(root, row)), false);
    assert.equal(fs.existsSync(`${componentPath(root, row)}${DIGEST_SUFFIX}`), false);
  });

  test('removes a part file of the wrong size', async () => {
    const root = scratchDir();
    const bytes = Buffer.from('fixture wan component bytes');
    const row = smallRow(bytes);
    layPart(root, row, bytes.subarray(1));
    await assert.rejects(() => acceptComponent({ root, component: row }), (error) => error.code === 'size_mismatch');
    assert.equal(fs.existsSync(partOf(root, row)), false);
  });

  test('cleans the part files of a previous attempt, and only those', () => {
    const root = scratchDir();
    layComponent(root, Q4_MODEL);
    const encoderPart = `${componentPath(root, Q4_ENCODER)}${PART_SUFFIX}`;
    fs.writeFileSync(encoderPart, 'half a download');
    const answer = discardPartials(Q4, root);
    assert.deepEqual(answer.removed, [Q4_ENCODER.file]);
    assert.equal(fs.existsSync(encoderPart), false);
    assert.equal(fs.existsSync(componentPath(root, Q4_MODEL)), true, 'an installed file is never touched');
    assert.equal(status(Q4, root).state, 'not installed');
  });
});
