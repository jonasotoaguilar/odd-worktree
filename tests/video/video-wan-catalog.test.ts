'use strict';
// T5 (S9, S10 — video-providers-local): the closed pool of local Wan video models.
//
// Contract under test:
// - `lib/video-generation/wan/catalog.ts` is DATA plus pure helpers: four entries, each naming its
//   three components (diffusion model, umt5 text encoder, VAE), each component stating its exact
//   byte size, its SHA-256, the licence it ships under, its source URL built from its repository and
//   path, and the exact redirect hostnames its transfer may reach.
// - Every row's digest is PUBLISHED by the publisher (`digestSource: 'published'`): Hugging Face
//   states the SHA-256 of an LFS object as its `lfs` oid, so no row here is a digest this project
//   measured.
// - The four totals are computed from the rows, never hard-coded, and a component shared by two
//   entries is counted ONCE.
// - The pool is frozen end to end, and every row is pinned: a 64-hex digest, an `https` URL on the
//   publisher's own host, the licence and the pinned redirect hosts.
//
// No file is read and no request is made here: this suite reads the module's own data.

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const {
  COMPONENTS,
  HUB_HOST,
  LICENCE,
  POOL,
  componentsOf,
  downloadBytesOf,
  entryOf,
  formatBytes,
  formatGib,
  requiredFreeBytes,
  sharedWith,
} = require('../../lib/video-generation/wan/catalog.ts');
const { WorkspaceError } = require('../../lib/video-generation/errors.ts');

// S9's measured table, in bytes, entry by entry.
const TOTALS = Object.freeze({
  'wan21-t2v-1.3b-q4': 4942991958,
  'wan22-ti2v-5b-q3': 6562646336,
  'wan22-ti2v-5b-q4': 8497662272,
  'wan22-ti2v-5b-q8': 12852648256,
});

// The three files of each entry, in the order the entry names them.
const FILES = Object.freeze({
  'wan21-t2v-1.3b-q4': Object.freeze([
    'wan2.1_t2v_1.3b-q4_k_m.gguf',
    'umt5-xxl-encoder-Q4_K_M.gguf',
    'wan_2.1_vae.safetensors',
  ]),
  'wan22-ti2v-5b-q3': Object.freeze([
    'Wan2.2-TI2V-5B-Q3_K_S.gguf',
    'umt5-xxl-encoder-Q3_K_S.gguf',
    'wan2.2_vae.safetensors',
  ]),
  'wan22-ti2v-5b-q4': Object.freeze([
    'Wan2.2-TI2V-5B-Q4_K_M.gguf',
    'umt5-xxl-encoder-Q4_K_M.gguf',
    'wan2.2_vae.safetensors',
  ]),
  'wan22-ti2v-5b-q8': Object.freeze([
    'Wan2.2-TI2V-5B-Q8_0.gguf',
    'umt5-xxl-encoder-Q8_0.gguf',
    'wan2.2_vae.safetensors',
  ]),
});

const SHARED_HOSTS = Object.freeze(['cdn-lfs.hf.co', 'cdn-lfs-us-1.hf.co', 'cdn-lfs-eu-1.hf.co']);

const entryIds = () => POOL.map((entry) => entry.id);

describe('the wan pool catalog', () => {
  test('ships the four entries of S9 with their tasks and one starting point (S9)', () => {
    assert.deepEqual(entryIds(), Object.keys(TOTALS));
    assert.deepEqual(POOL.map((entry) => entry.tasks), [
      ['text'],
      ['text', 'image'],
      ['text', 'image'],
      ['text', 'image'],
    ]);
    assert.deepEqual(POOL.filter((entry) => entry.recommended === true).map((entry) => entry.id), ['wan22-ti2v-5b-q4'],
      'the picker marks exactly one entry as the starting point');
    for (const entry of POOL) {
      assert.equal(typeof entry.memoryNote, 'string');
      assert.ok(entry.memoryNote.length > 0);
    }
  });

  test('states the four totals of S9 in exact bytes, computed from the rows', () => {
    for (const entry of POOL) {
      assert.equal(downloadBytesOf(entry), TOTALS[entry.id], `${entry.id} totals its three files`);
    }
    // The totals are arithmetic over the rows: the same figure arrives from the component rows.
    assert.equal(
      downloadBytesOf('wan22-ti2v-5b-q8'),
      COMPONENTS['wan22-ti2v-5b-q8_0'].bytes
        + COMPONENTS['umt5-xxl-q8_0'].bytes
        + COMPONENTS['wan22-vae'].bytes,
    );
  });

  test('counts a shared component once (S8 layer 3)', () => {
    const encoder = COMPONENTS['umt5-xxl-q4_k_m'];
    const vae = COMPONENTS['wan21-vae'];
    const synthetic = { id: 'synthetic', components: [encoder, encoder, vae] };
    assert.equal(downloadBytesOf(synthetic), encoder.bytes + vae.bytes,
      'a component named twice is counted once');
    // The pool itself: every entry is its three DISTINCT files, so its total is their plain sum.
    for (const entry of POOL) {
      const rows = componentsOf(entry);
      assert.equal(new Set(rows.map((row) => row.id)).size, rows.length);
      assert.equal(rows.reduce((sum, row) => sum + row.bytes, 0), downloadBytesOf(entry));
    }
  });

  test('pins every row: an exact size, a 64-hex published digest, the licence and the host', () => {
    const rows = Object.values(COMPONENTS) as any[];
    assert.equal(rows.length, 9, 'nine files make up the four entries');
    for (const row of rows) {
      assert.ok(Number.isSafeInteger(row.bytes) && row.bytes > 0, `${row.id} states an exact byte count`);
      assert.match(row.sha256, /^[0-9a-f]{64}$/, `${row.id} states a lowercase 64-hex sha256`);
      assert.equal(row.licence, 'Apache-2.0');
      assert.equal(row.digestSource, 'published',
        'Hugging Face publishes the sha256 of an LFS object as its lfs oid');
      assert.equal(row.host, 'huggingface.co');
      assert.equal(row.url, `https://huggingface.co/${row.repo}/resolve/main/${row.path}`);
      assert.ok(row.url.startsWith('https://huggingface.co/'), 'every url is on the publisher host');
      assert.equal(row.file, row.path.split('/').pop(), 'the stored name is the file name');
    }
    assert.equal(LICENCE, 'Apache-2.0');
    assert.equal(HUB_HOST, 'huggingface.co');
  });

  test('pins redirects to the Hub hosts only, never a shared bucket', () => {
    for (const row of Object.values(COMPONENTS) as any[]) {
      assert.ok(Array.isArray(row.redirectHosts) && row.redirectHosts.length > 0);
      for (const host of SHARED_HOSTS) {
        assert.ok(row.redirectHosts.includes(host), `${row.id} may follow the hop to ${host}`);
      }
      for (const host of row.redirectHosts) {
        assert.match(host, /^[a-z0-9.-]+$/, 'a host is a lowercase hostname, never a wildcard');
        assert.equal(host, host.trim().toLowerCase());
        assert.ok(!host.includes('*') && !host.includes('/') && !host.includes(':'));
      }
      assert.ok(!row.redirectHosts.some((host) => host.endsWith('.amazonaws.com')),
        'the bare AWS buckets of the Hub metadata are not a host this package can claim');
    }
  });

  test('names the three components of each entry in order (S9)', () => {
    for (const entry of POOL) {
      assert.deepEqual(componentsOf(entry).map((row) => row.file), FILES[entry.id]);
    }
    assert.deepEqual(componentsOf('wan22-ti2v-5b-q4').map((row) => row.id), [
      'wan22-ti2v-5b-q4_k_m',
      'umt5-xxl-q4_k_m',
      'wan22-vae',
    ]);
  });

  test('answers entryOf and refuses an unknown entry with one fixed sentence', () => {
    assert.equal(entryOf('wan21-t2v-1.3b-q4').id, 'wan21-t2v-1.3b-q4');
    assert.equal(entryOf(POOL[0]), POOL[0], 'an entry object resolves to itself');
    assert.throws(() => entryOf('wan22-ti2v-14b-q8'), (error) => {
      assert.ok(error instanceof WorkspaceError);
      assert.equal(error.code, 'entry_unknown');
      assert.equal(error.message, 'The Wan pool has no entry with that id.');
      return true;
    });
    assert.throws(() => componentsOf(null), (error) => error.code === 'entry_invalid');
  });

  test('answers which other entries share a component with one (S8 layer 3)', () => {
    assert.deepEqual(sharedWith('wan21-t2v-1.3b-q4').map((other) => other.id), ['wan22-ti2v-5b-q4'],
      'the 1.3B entry shares its text encoder with the Q4 5B entry and nothing else');
    assert.deepEqual(sharedWith('wan22-ti2v-5b-q4'), [
      { id: 'wan21-t2v-1.3b-q4', components: ['umt5-xxl-q4_k_m'] },
      { id: 'wan22-ti2v-5b-q3', components: ['wan22-vae'] },
      { id: 'wan22-ti2v-5b-q8', components: ['wan22-vae'] },
    ]);
    assert.deepEqual(sharedWith('wan22-ti2v-5b-q3').map((other) => other.id),
      ['wan22-ti2v-5b-q4', 'wan22-ti2v-5b-q8']);
  });

  test('states the memory note as an estimate of a lower bound, never a measurement (S9)', () => {
    for (const entry of POOL) {
      assert.match(entry.memoryNote, /^Estimate only, not measured:/);
      assert.ok(entry.memoryNote.includes(formatBytes(downloadBytesOf(entry))),
        'the note states this entry\'s own figure');
      assert.ok(entry.memoryNote.includes('at least the sum of the three files'));
      assert.equal(entry.memoryNote, `Estimate only, not measured: the memory a generation needs is at least the sum of the three files, ${formatBytes(downloadBytesOf(entry))}.`);
    }
    assert.equal(new Set(POOL.map((entry) => entry.memoryNote)).size, POOL.length,
      'each entry states its own figure');
  });

  test('is frozen end to end', () => {
    assert.ok(Object.isFrozen(POOL));
    assert.ok(Object.isFrozen(COMPONENTS));
    for (const entry of POOL) {
      assert.ok(Object.isFrozen(entry));
      assert.ok(Object.isFrozen(entry.tasks));
      assert.ok(Object.isFrozen(entry.components));
    }
    for (const row of Object.values(COMPONENTS) as any[]) {
      assert.ok(Object.isFrozen(row));
      assert.ok(Object.isFrozen(row.redirectHosts));
    }
    assert.throws(() => { POOL.push(POOL[0]); }, TypeError);
    assert.throws(() => { POOL[0].recommended = true; }, TypeError);
  });

  test('states the free-disk need with the 5% headroom, in one-decimal GiB', () => {
    assert.equal(requiredFreeBytes(0), 0);
    assert.equal(requiredFreeBytes(1000), 1050);
    assert.equal(requiredFreeBytes(8497662272), 8922545386, 'the bytes plus five percent, rounded up');
    assert.equal(formatGib(8497662272), '7.9');
    assert.equal(formatGib(1024 ** 3), '1.0');
    assert.equal(formatBytes(3433116000), '3.43 GB');
    assert.equal(formatBytes(8497662272), '8.5 GB');
  });
});
