'use strict';
// T13 (S9, S12 — image-generation): the local model catalog and its on-disk store.
//
// Contract under test:
// - `lib/image-generation/local/catalog.js` is DATA plus pure helpers: the curated list of local
//   models S9 offers beside the external providers. Every entry states a stable `id`, a human label,
//   a family, the license the weights ship under, the download size in bytes, the minimum memory,
//   whether CPU generation is practical (`null` = unknown, never a guess), the weights format and
//   the download source. Ids are unique, sizes are positive and a non-commercial license says
//   `NON-COMMERCIAL` in its own field. It hands a command layer what a confirmation needs as data.
// - `lib/image-generation/local/store.js` owns the disk under ONE injected root: it lists what is
//   installed with the REAL byte size on disk, installs one catalog entry through an INJECTED
//   transport (nothing here downloads anything itself), verifies the final size against the catalog
//   and fails closed, and removes an installed entry.
// - Removal is confined to the root: a name the catalog does not state, a path that climbs out and a
//   symlink whose target is outside are all refused, and no directory is ever removed.
// - Every shipped entry states the weights file's EXACT byte count and its own SHA-256, both taken
//   from the publisher's own metadata rather than measured here, so an install of a shipped model is
//   decided by the digest. The store's size window survives only for an entry that states no digest
//   (the synthetic fixtures below), and the install result reports which check decided
//   (`check: 'hash'` or `check: 'size'`). The suites here inject a small catalog and never download a
//   gigabyte.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  LOCAL_MODELS,
  confirmationData,
  formatBytes,
  localModel,
} = require('../lib/image-generation/local/catalog.js');
const store = require('../lib/image-generation/local/store.js');

// Every scratch directory this suite opens lives outside the worktree and is removed here.
const scratch = [];

function makeRoot() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odd-image-local-')));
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

// A small stand-in for a catalog entry: the shipped models are gigabytes, and no suite downloads
// one. `catalog` is the store's data seam, so install is exercised at its real size checks.
const TINY_WEIGHTS = Buffer.from('tiny-gguf');
const TINY_BYTES = TINY_WEIGHTS.length;
const TINY_SHA256 = crypto.createHash('sha256').update(TINY_WEIGHTS).digest('hex');

const TINY = Object.freeze([
  Object.freeze({
    id: 'tiny',
    label: 'Tiny Test Weights',
    family: 'test',
    license: 'MIT',
    format: 'gguf',
    downloadBytes: TINY_BYTES,
    minRamBytes: 4000000000,
    cpuPractical: true,
    source: 'https://example.test/tiny.gguf',
  }),
]);

function tinyEntry(overrides) {
  return [Object.freeze({ ...TINY[0], ...overrides })];
}

/** The one name the catalog gives a `tiny` entry under a root. */
function installedName(root) {
  return path.join(root, 'tiny.gguf');
}

function writingTransport(bytes, calls = []) {
  return async (request) => {
    calls.push(request);
    fs.writeFileSync(request.target, bytes);
    return { bytes: bytes.length };
  };
}

describe('the local catalog (S9, S12)', () => {
  test('is the curated, ordered list S9 offers, with one entry per required identity', () => {
    assert.deepEqual(LOCAL_MODELS.map((entry) => entry.id), [
      'sd15',
      'sd-turbo',
      'sdxl-base-1.0',
      'flux1-schnell-q4',
      'flux1-dev-q4',
    ], 'the curated order, stable ids');
  });

  test('every entry states what S9 must show before a download', () => {
    for (const entry of LOCAL_MODELS) {
      assert.equal(typeof entry.id, 'string');
      assert.ok(entry.id.trim().length > 0, 'a stable id');
      assert.equal(typeof entry.label, 'string');
      assert.ok(entry.label.trim().length > 0, `${entry.id} has a human label`);
      assert.equal(typeof entry.family, 'string');
      assert.ok(entry.family.trim().length > 0, `${entry.id} names its family`);
      assert.equal(typeof entry.license, 'string');
      assert.ok(entry.license.trim().length > 0, `${entry.id} states its license`);
      assert.ok(Number.isInteger(entry.downloadBytes) && entry.downloadBytes > 0,
        `${entry.id} states a positive download size in bytes`);
      assert.ok(Number.isInteger(entry.minRamBytes) && entry.minRamBytes > 0,
        `${entry.id} states a positive minimum memory in bytes`);
      assert.ok(entry.cpuPractical === true || entry.cpuPractical === false || entry.cpuPractical === null,
        `${entry.id} answers CPU practicality, or says it is unknown`);
      assert.ok(entry.format === 'safetensors' || entry.format === 'gguf',
        `${entry.id} ships the weights format S12's runtime reads`);
      assert.match(entry.sha256, /^[0-9a-f]{64}$/, `${entry.id} states the weights file's own sha256`);
      const source = new URL(entry.source);
      assert.equal(source.protocol, 'https:', `${entry.id} downloads over https`);
      assert.ok(source.pathname.endsWith(`.${entry.format}`), `${entry.id} names a ${entry.format} file`);
    }
  });

  // The publisher's own numbers, not a measurement of ours: the Hugging Face tree API reports each
  // file's `size` (its byte length) and its `lfs.oid`, which IS that file's SHA-256. A rounded size
  // is not a byte count: SD-Turbo's old 2,570,000,000 would have refused the real 5,214,561,328-byte
  // download outright, so that entry was broken rather than imprecise.
  const PUBLISHED = Object.freeze({
    sd15: {
      bytes: 4265146304,
      sha256: '6ce0161689b3853acaa03779ec93eafe75a02f4ced659bee03f50797806fa2fa',
    },
    'sd-turbo': {
      bytes: 5214561328,
      sha256: '3f067a1b943cf162f2b8f8588f6cf5824bd5b4c7d1d88d87164b9ca123616549',
    },
    'sdxl-base-1.0': {
      bytes: 6938078334,
      sha256: '31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b',
    },
    'flux1-schnell-q4': {
      bytes: 6783943712,
      sha256: '4fd16477b3a5296d0cf722c4b92a9fd7f30d09ac7495826e4465d8de9c9fd973',
    },
    'flux1-dev-q4': {
      bytes: 6805988640,
      sha256: '75bb19459b5240c9f373b5af527584af15b675867fa142efadf7478d6abbf62b',
    },
  });

  test('every entry states the publisher\'s exact byte count and its digest', () => {
    assert.deepEqual(Object.keys(PUBLISHED).sort(), LOCAL_MODELS.map((entry) => entry.id).sort(),
      'one published figure per shipped entry, and no entry without one');
    for (const entry of LOCAL_MODELS) {
      const published = PUBLISHED[entry.id];
      assert.equal(entry.downloadBytes, published.bytes, `${entry.id} states the file's own byte length`);
      assert.equal(entry.sha256, published.sha256, `${entry.id} states the file's own SHA-256`);
    }
  });

  test('ids are unique and no two entries download the same file', () => {
    const ids = LOCAL_MODELS.map((entry) => entry.id);
    assert.equal(new Set(ids).size, ids.length, 'every id is unique');
    assert.equal(new Set(LOCAL_MODELS.map((entry) => entry.source)).size, LOCAL_MODELS.length);
  });

  test('states the families, formats and requirements S9 and S12 name', () => {
    const sd15 = localModel('sd15');
    assert.equal(sd15.format, 'safetensors');
    // The ONE measured CPU figure this catalog has: ~9.3 s/iteration at 512x512 on an i5-12400,
    // so 30 steps is ~280 s per image. A measurement backs this `true`, and only a measurement does.
    assert.equal(sd15.cpuPractical, true, 'SD 1.5 is practical on CPU, measured');
    assert.equal(sd15.minRamBytes, 4000000000);
    assert.match(sd15.license, /openrail/i, 'SD 1.5 ships under its OpenRAIL license');

    const turbo = localModel('sd-turbo');
    assert.equal(turbo.format, 'safetensors');
    assert.equal(turbo.cpuPractical, null, 'no measured or published CPU figure for SD-Turbo: marked, not guessed');
    // Read off the model card, SD-Turbo is NOT permissive: Stability AI ships it under a
    // non-commercial research license, and the catalog states what the weights actually carry.
    assert.match(turbo.license, /non-commercial/i, 'SD-Turbo is non-commercial');

    const sdxl = localModel('sdxl-base-1.0');
    assert.equal(sdxl.format, 'safetensors');
    assert.equal(sdxl.cpuPractical, null, 'no measured or published CPU figure for SDXL either');

    const schnell = localModel('flux1-schnell-q4');
    assert.equal(schnell.format, 'gguf', 'the quantized FLUX weights are the identity, not converted ones');
    assert.match(schnell.license, /apache-2\.0/i);
    assert.equal(schnell.cpuPractical, null, 'FLUX GGUF loads on CPU but has no published figure: marked, not guessed');

    const dev = localModel('flux1-dev-q4');
    assert.equal(dev.format, 'gguf');
    assert.match(dev.license, /NON-COMMERCIAL/, 'FLUX.1-dev is marked NON-COMMERCIAL in its license field');
    assert.equal(dev.cpuPractical, null);
  });

  test('marks the memory figure as an estimate, never as a measured minimum', () => {
    for (const entry of LOCAL_MODELS) {
      assert.equal(entry.ramBasis, 'estimate', `${entry.id} states what its RAM figure is worth`);
      assert.ok(entry.minRamBytes > 0, `${entry.id} still states the figure a confirmation shows`);
    }
    assert.equal(confirmationData(localModel('sd15')).ramBasis, 'estimate');
  });

  test('only the models whose license forbids it say NON-COMMERCIAL', () => {
    const named = LOCAL_MODELS.filter((entry) => /NON-COMMERCIAL/.test(entry.license)).map((entry) => entry.id);
    assert.deepEqual(named, ['sd-turbo', 'flux1-dev-q4']);
  });

  test('resolves one entry by id and nothing else', () => {
    assert.equal(localModel('sd15').id, 'sd15');
    assert.equal(localModel('not-a-model'), null);
    assert.equal(localModel(undefined), null);
    assert.equal(localModel(''), null);
  });

  test('hands a confirmation its size, memory and license as data, without touching the disk', () => {
    const entry = localModel('sd15');
    const data = confirmationData(entry);
    assert.equal(data.id, 'sd15');
    assert.equal(data.license, entry.license);
    assert.equal(data.downloadBytes, entry.downloadBytes);
    assert.equal(data.downloadBytes, 4265146304, 'the exact byte count, not a rounded figure');
    assert.equal(data.downloadSize, '4.27 GB', 'the size the person is asked to accept');
    assert.equal(data.minRamBytes, entry.minRamBytes);
    assert.equal(data.minRamSize, '4 GB');
    assert.equal(data.format, 'safetensors');
    assert.equal(data.cpuPractical, true);
    assert.equal(data.source, entry.source, 'the confirmation can name where it comes from');
    assert.equal(confirmationData(null), null);

    assert.equal(formatBytes(localModel('sd15').downloadBytes), '4.27 GB');
    assert.equal(formatBytes(4000000000), '4 GB');
    assert.equal(formatBytes(localModel('flux1-dev-q4').downloadBytes), '6.81 GB');
    assert.equal(formatBytes(localModel('sdxl-base-1.0').downloadBytes), '6.94 GB');
    assert.equal(formatBytes(950000000), '950 MB');
    assert.equal(formatBytes(0), 'unknown');
    assert.equal(formatBytes(Number.NaN), 'unknown');
  });

  // S9's confirmation renders the exact byte count the publisher states, so the figure a person
  // accepts is the figure the download is held to. SD-Turbo is the entry whose old rounded figure was
  // less than half the file's real byte count.
  test('renders the exact published byte count in a confirmation', () => {
    const data = confirmationData(localModel('sd-turbo'));
    assert.equal(data.downloadBytes, 5214561328, 'the publisher\'s own byte length');
    assert.equal(data.downloadSize, '5.21 GB', 'rendered from those bytes, never from a rounded figure');
  });
});

describe('the local store (S9)', () => {
  test('lists what is installed under the injected root with the real byte size on disk', () => {
    const root = makeRoot();
    assert.deepEqual(store.listInstalled(root), [], 'an empty root has nothing installed');

    const missing = path.join(root, 'never-created');
    assert.deepEqual(store.listInstalled(missing), [], 'no directory means nothing is installed');
    assert.equal(fs.existsSync(missing), false, 'listing creates nothing');

    fs.writeFileSync(path.join(root, 'sd15.safetensors'), Buffer.alloc(12, 7));
    fs.writeFileSync(path.join(root, 'stranger.gguf'), Buffer.alloc(3));
    fs.mkdirSync(path.join(root, 'sdxl-base-1.0.safetensors'));

    const installed = store.listInstalled(root);
    assert.deepEqual(installed.map((entry) => entry.id), ['sd15'], 'only catalog entries count, in catalog order');
    assert.equal(installed[0].bytes, 12, 'the real size on disk, not the catalog size');
    assert.equal(installed[0].label, 'Stable Diffusion 1.5');
    assert.equal(installed[0].path, path.join(root, 'sd15.safetensors'));
  });

  test('installs one entry through the injected transport, writing exactly those bytes', async () => {
    const root = makeRoot();
    const calls = [];
    const result = await store.installModel({
      root,
      id: 'tiny',
      catalog: TINY,
      transport: writingTransport(TINY_WEIGHTS, calls),
    });

    assert.equal(calls.length, 1, 'one download, never a retry');
    assert.equal(calls[0].source, TINY[0].source, 'the catalog is the source it downloads');
    assert.equal(path.dirname(calls[0].target), root, 'the download lands inside the injected root');
    assert.equal(calls[0].target, `${installedName(root)}${store.PARTIAL_SUFFIX}`,
      'and it carries the entry name the catalog names, while it is still a download');
    assert.equal(calls[0].expectedBytes, TINY_BYTES, 'the confirmation size is the one it verifies');

    const installed = path.join(root, 'tiny.gguf');
    assert.deepEqual(fs.readFileSync(installed), TINY_WEIGHTS, 'the exact bytes the transport wrote');
    assert.equal(result.id, 'tiny');
    assert.equal(result.path, installed);
    assert.equal(result.bytes, TINY_BYTES, 'the size it installed');
    assert.equal(result.check, 'size', 'with no hash stated, the size is the check that decided');
    assert.deepEqual(store.listInstalled(root, TINY).map((entry) => [entry.id, entry.bytes]), [['tiny', TINY_BYTES]]);
    assert.deepEqual(fs.readdirSync(root), ['tiny.gguf'], 'no partial file is left behind');
  });

  // A shipped entry states a digest, so an install of it cannot be decided by the size window alone.
  test('a shipped entry is decided by its digest, so the size window is never its only guard', async () => {
    const root = makeRoot();
    // A small file where the catalog states a 4.26 GB model: the digest is what refuses it, and it
    // refuses it before the size window can be the only answer.
    await assert.rejects(
      () => store.installModel({ root, id: 'sd15', transport: writingTransport(TINY_WEIGHTS) }),
      (error) => {
        assert.ok(error instanceof store.LocalStoreError, 'a sanitized store error');
        assert.equal(error.code, 'hash_mismatch', 'the shipped digest decided, not the size window');
        return true;
      },
    );
    assert.equal(fs.existsSync(path.join(root, 'sd15.safetensors')), false, 'no entry at the installed name');
    assert.deepEqual(store.listInstalled(root), [], 'nothing is listed as installed');
  });

  test('fails closed when the download is not the size the catalog states, and installs nothing', async () => {
    const root = makeRoot();
    await assert.rejects(
      () => store.installModel({
        root,
        id: 'tiny',
        catalog: TINY,
        transport: writingTransport(TINY_WEIGHTS.subarray(0, 4)),
      }),
      (error) => {
        assert.ok(error instanceof store.LocalStoreError, 'a sanitized store error');
        assert.equal(error.code, 'size_mismatch');
        assert.match(error.message, /nothing was installed/i);
        return true;
      },
    );

    assert.equal(fs.existsSync(path.join(root, 'tiny.gguf')), false, 'no entry at the installed name');
    assert.deepEqual(store.listInstalled(root, TINY), [], 'nothing is listed as installed');
  });

  test('verifies the catalog hash when one is stated, and says which check decided', async () => {
    const root = makeRoot();
    const catalog = tinyEntry({ sha256: TINY_SHA256 });
    const result = await store.installModel({
      root,
      id: 'tiny',
      catalog,
      transport: writingTransport(TINY_WEIGHTS),
    });

    assert.equal(result.check, 'hash', 'the stronger check is the one it applied');
    assert.deepEqual(fs.readFileSync(installedName(root)), TINY_WEIGHTS);
    assert.deepEqual(store.listInstalled(root, catalog).map((entry) => entry.id), ['tiny']);
  });

  test('refuses a right-sized file that is not the one the catalog states', async () => {
    const root = makeRoot();
    // Same byte count, different weights: only the hash can tell, and the size window never would.
    const catalog = tinyEntry({ sha256: crypto.createHash('sha256').update('other-weights').digest('hex') });

    await assert.rejects(
      () => store.installModel({ root, id: 'tiny', catalog, transport: writingTransport(TINY_WEIGHTS) }),
      (error) => {
        assert.ok(error instanceof store.LocalStoreError);
        assert.equal(error.code, 'hash_mismatch');
        assert.match(error.message, /nothing was installed/i);
        return true;
      },
    );
    assert.equal(fs.existsSync(installedName(root)), false, 'no entry at the installed name');
    assert.deepEqual(store.listInstalled(root, catalog), [], 'nothing is listed as installed');
  });

  test('refuses a catalog entry whose name would leave the root', async () => {
    const root = makeRoot();
    const catalog = tinyEntry({ id: '../escape' });
    const calls = [];

    await assert.rejects(
      () => store.installModel({ root, id: '../escape', catalog, transport: writingTransport(TINY_WEIGHTS, calls) }),
      (error) => {
        assert.equal(error.code, 'outside_root');
        return true;
      },
    );
    assert.equal(calls.length, 0, 'nothing is downloaded');
    assert.deepEqual(fs.readdirSync(root), []);
    assert.equal(fs.existsSync(path.join(root, '..', 'escape.gguf')), false, 'and nothing lands beside the root');
  });

  test('install and remove through an outbound root symlink are both refused', async () => {
    const outside = makeRoot();
    const sentinel = path.join(outside, 'sd15.safetensors');
    fs.writeFileSync(sentinel, Buffer.alloc(12, 9));
    const linkedRoot = path.join(makeRoot(), 'models');
    fs.symlinkSync(outside, linkedRoot);

    const calls = [];
    await assert.rejects(
      () => store.installModel({
        root: linkedRoot,
        id: 'tiny',
        catalog: TINY,
        transport: writingTransport(TINY_WEIGHTS, calls),
      }),
      (error) => {
        assert.equal(error.code, 'outside_root', 'a root that is a link is refused');
        return true;
      },
    );
    assert.equal(calls.length, 0, 'zero transport calls: nothing is downloaded through a link');
    assert.deepEqual(fs.readdirSync(outside), ['sd15.safetensors'], 'nothing is created outside the root');

    assert.throws(() => store.removeModel({ root: linkedRoot, id: 'sd15' }), (error) => {
      assert.equal(error.code, 'outside_root');
      return true;
    });
    assert.deepEqual(fs.readFileSync(sentinel), Buffer.alloc(12, 9), 'the model outside is untouched');
    assert.throws(() => store.listInstalled(linkedRoot), (error) => {
      assert.equal(error.code, 'outside_root', 'listing cannot read a root it refuses to name');
      return true;
    });
  });

  test('refuses to traverse a symlinked directory, and leaves what is behind it alone', async () => {
    const root = makeRoot();
    const outside = makeRoot();
    const sentinel = path.join(outside, 'tiny.gguf');
    fs.writeFileSync(sentinel, TINY_WEIGHTS);
    fs.symlinkSync(outside, path.join(root, 'sub'));
    const catalog = tinyEntry({ id: 'sub/tiny' });

    assert.throws(() => store.removeModel({ root, id: 'sub/tiny', catalog }), (error) => {
      assert.equal(error.code, 'outside_root', 'a name reaching through a link is refused');
      return true;
    });
    assert.deepEqual(fs.readFileSync(sentinel), TINY_WEIGHTS, 'the file behind the link is untouched');

    const calls = [];
    await assert.rejects(
      () => store.installModel({ root, id: 'sub/tiny', catalog, transport: writingTransport(TINY_WEIGHTS, calls) }),
      (error) => {
        assert.equal(error.code, 'outside_root');
        return true;
      },
    );
    assert.equal(calls.length, 0, 'zero transport calls');
    assert.deepEqual(fs.readdirSync(outside), ['tiny.gguf'], 'and nothing is written behind the link');

    // The same rule for a root whose own path passes through a linked directory.
    assert.throws(
      () => store.removeModel({ root: path.join(root, 'sub', 'nested'), id: 'sd15' }),
      (error) => {
        assert.equal(error.code, 'outside_root', 'a root reached through a link is refused');
        return true;
      },
    );
  });

  test('a resumed download is verified by its digest, not by its byte count', async () => {
    const root = makeRoot();
    const catalog = tinyEntry({ sha256: TINY_SHA256 });
    // A previous attempt left a partial of exactly the right size and the wrong weights: a resume
    // that trusts it would install the wrong model, so the digest decides.
    const partial = `${installedName(root)}${store.PARTIAL_SUFFIX}`;
    fs.writeFileSync(partial, Buffer.from('evil-gguf'));
    assert.equal(fs.statSync(partial).size, TINY_BYTES, 'the size window alone would accept this');

    await assert.rejects(
      () => store.installModel({ root, id: 'tiny', catalog, transport: async () => ({ bytes: TINY_BYTES }) }),
      (error) => {
        assert.equal(error.code, 'hash_mismatch');
        assert.match(error.message, /nothing was installed/i);
        return true;
      },
    );
    assert.equal(fs.existsSync(installedName(root)), false, 'no entry at the installed name');
    assert.deepEqual(store.listInstalled(root, catalog), [], 'nothing is listed as installed');
  });

  test('a matching digest outranks the rounded size window', async () => {
    const bytes = Buffer.alloc(1030000, 3);
    const catalog = tinyEntry({
      downloadBytes: 1000000,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    });
    const root = makeRoot();
    const result = await store.installModel({ root, id: 'tiny', catalog, transport: writingTransport(bytes) });

    assert.equal(result.check, 'hash', 'the digest is what decided, not the 3%-off size');
    assert.equal(result.bytes, bytes.length);
    assert.deepEqual(store.listInstalled(root, catalog).map((entry) => entry.bytes), [bytes.length]);
  });

  test('does not install a download that never landed', async () => {
    const root = makeRoot();
    await assert.rejects(
      () => store.installModel({ root, id: 'tiny', catalog: TINY, transport: async () => ({ bytes: TINY_BYTES }) }),
      (error) => {
        assert.equal(error.code, 'download_failed');
        return true;
      },
    );
    assert.deepEqual(store.listInstalled(root, TINY), []);
  });

  test('never turns a download into an entry through a link', async () => {
    const root = makeRoot();
    const outside = makeRoot();
    const victim = path.join(outside, 'weights.gguf');
    fs.writeFileSync(victim, TINY_WEIGHTS);
    const linked = async (request) => {
      fs.symlinkSync(victim, request.target);
      return { bytes: TINY_BYTES };
    };

    await assert.rejects(
      () => store.installModel({ root, id: 'tiny', catalog: TINY, transport: linked }),
      (error) => {
        assert.equal(error.code, 'not_a_file');
        return true;
      },
    );
    assert.equal(fs.existsSync(path.join(root, 'tiny.gguf')), false, 'no entry');
    assert.deepEqual(fs.readFileSync(victim), TINY_WEIGHTS, 'the file outside the root is untouched');
  });

  test('accepts the rounding of a published size, and nothing further', async () => {
    const published = 1000000;
    const catalog = tinyEntry({ downloadBytes: published });

    const rounded = makeRoot();
    await store.installModel({
      root: rounded,
      id: 'tiny',
      catalog,
      transport: writingTransport(Buffer.alloc(1005000)),
    });
    assert.deepEqual(store.listInstalled(rounded, catalog).map((entry) => entry.bytes), [1005000],
      'a figure rounded to the published gigabyte is not a mismatch');

    const wrong = makeRoot();
    await assert.rejects(
      () => store.installModel({ root: wrong, id: 'tiny', catalog, transport: writingTransport(Buffer.alloc(1030000)) }),
      (error) => {
        assert.equal(error.code, 'size_mismatch');
        return true;
      },
    );
    assert.deepEqual(store.listInstalled(wrong, catalog), []);
  });

  test('downloads nothing without an injected transport', async () => {
    const root = makeRoot();
    await assert.rejects(
      () => store.installModel({ root, id: 'tiny', catalog: TINY }),
      (error) => {
        assert.equal(error.code, 'no_transport');
        return true;
      },
    );
    assert.deepEqual(fs.readdirSync(root), [], 'the install path asks nothing itself');
  });

  test('never replaces an entry that is already installed', async () => {
    const root = makeRoot();
    const target = path.join(root, 'tiny.gguf');
    fs.writeFileSync(target, TINY_WEIGHTS);
    const calls = [];

    await assert.rejects(
      () => store.installModel({ root, id: 'tiny', catalog: TINY, transport: writingTransport(TINY_WEIGHTS, calls) }),
      (error) => {
        assert.equal(error.code, 'already_installed');
        return true;
      },
    );
    assert.equal(calls.length, 0, 'nothing is downloaded over an installed model');
    assert.deepEqual(fs.readFileSync(target), TINY_WEIGHTS);
  });

  test('removes an installed entry and nothing else', () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'sd15.safetensors'), Buffer.alloc(12));
    fs.writeFileSync(path.join(root, 'stranger.gguf'), Buffer.alloc(3));

    const result = store.removeModel({ root, id: 'sd15' });
    assert.equal(result.id, 'sd15');
    assert.equal(fs.existsSync(path.join(root, 'sd15.safetensors')), false, 'the entry is gone');
    assert.deepEqual(fs.readdirSync(root), ['stranger.gguf'], 'a name the catalog does not state stays');
    assert.deepEqual(store.listInstalled(root), []);
    assert.throws(() => store.removeModel({ root, id: 'sd15' }), (error) => {
      assert.equal(error.code, 'not_installed');
      return true;
    });
  });

  test('removal confined to the root: unknown names, links and directories are refused', () => {
    const root = makeRoot();
    const outside = makeRoot();
    const target = path.join(outside, 'weights.gguf');
    fs.writeFileSync(target, Buffer.alloc(4));
    fs.writeFileSync(path.join(root, 'stranger.gguf'), Buffer.alloc(3));
    fs.mkdirSync(path.join(root, 'stranger'));
    fs.symlinkSync(target, path.join(root, 'sd15.safetensors'));

    assert.throws(() => store.removeModel({ root, id: 'stranger' }), (error) => {
      assert.equal(error.code, 'unknown_model', 'a name the catalog does not state is never removed');
      return true;
    });
    assert.equal(fs.existsSync(path.join(root, 'stranger.gguf')), true);
    assert.equal(fs.statSync(path.join(root, 'stranger')).isDirectory(), true, 'never a directory');

    assert.throws(() => store.removeModel({ root, id: 'sd15' }), (error) => {
      assert.equal(error.code, 'outside_root', 'a link out of the root is refused');
      return true;
    });
    assert.equal(fs.existsSync(target), true, 'the file outside the root survives');
    assert.equal(fs.existsSync(path.join(root, 'sd15.safetensors')), true, 'and so does the link');

    assert.throws(() => store.resolveInsideRoot(root, '../weights.gguf'), (error) => {
      assert.equal(error.code, 'outside_root');
      return true;
    });
    assert.throws(() => store.resolveInsideRoot(root, path.join(root, '..', 'weights.gguf')), (error) => {
      assert.equal(error.code, 'outside_root');
      return true;
    });
    assert.throws(() => store.resolveInsideRoot(root, '/etc/passwd'), (error) => {
      assert.equal(error.code, 'outside_root');
      return true;
    });
    assert.throws(() => store.resolveInsideRoot(root, ''), (error) => {
      assert.equal(error.code, 'outside_root');
      return true;
    });
    assert.throws(() => store.resolveInsideRoot('', 'weights.gguf'), (error) => {
      assert.equal(error.code, 'outside_root', 'an empty root is never the current directory');
      return true;
    });
    assert.equal(store.resolveInsideRoot(root, 'sd15.safetensors'), path.join(root, 'sd15.safetensors'));
  });

  test('removes the link when it points inside the root, never what it points at', () => {
    const root = makeRoot();
    const kept = path.join(root, 'weights.gguf');
    fs.writeFileSync(kept, Buffer.alloc(4));
    fs.symlinkSync(kept, path.join(root, 'sd15.safetensors'));

    store.removeModel({ root, id: 'sd15' });
    assert.equal(fs.existsSync(path.join(root, 'sd15.safetensors')), false, 'the link is gone');
    assert.equal(fs.existsSync(kept), true, 'the file it pointed at stays');
  });

  test('never removes a directory, even one the catalog names', () => {
    const root = makeRoot();
    const named = path.join(root, 'sd15.safetensors');
    fs.mkdirSync(named);
    fs.writeFileSync(path.join(named, 'kept'), 'x');

    assert.throws(() => store.removeModel({ root, id: 'sd15' }), (error) => {
      assert.equal(error.code, 'not_a_file');
      return true;
    });
    assert.equal(fs.existsSync(path.join(named, 'kept')), true);
  });

  test('listing refuses a catalog path through an intermediate symlink', () => {
    const root = makeRoot();
    const outside = makeRoot();
    const sentinel = installedName(outside);
    fs.writeFileSync(sentinel, TINY_WEIGHTS);
    fs.symlinkSync(outside, path.join(root, 'via'), 'dir');

    // The listing applies the same resolution install and remove do: an empty answer is not clean.
    assert.throws(
      () => store.listInstalled(root, tinyEntry({ id: 'via/tiny' })),
      { code: 'outside_root' },
    );
    assert.deepEqual(fs.readFileSync(sentinel), TINY_WEIGHTS);
  });

  test('a transport exception keeps the fixed store failure sentence', async () => {
    const root = makeRoot();
    await assert.rejects(
      () => store.installModel({
        root,
        id: 'tiny',
        catalog: TINY,
        transport: async () => { throw new Error('raw transport detail'); },
      }),
      {
        code: 'download_failed',
        message: 'The download did not finish, so nothing was installed.',
      },
    );
    assert.deepEqual(fs.readdirSync(root), []);
  });

  test('refuses a model id the catalog does not state, before any download', async () => {
    const root = makeRoot();
    const calls = [];
    await assert.rejects(
      () => store.installModel({ root, id: 'not-a-model', catalog: TINY, transport: writingTransport(TINY_WEIGHTS, calls) }),
      (error) => {
        assert.equal(error.code, 'unknown_model');
        return true;
      },
    );
    assert.equal(calls.length, 0, 'nothing is downloaded');
    assert.deepEqual(fs.readdirSync(root), []);
  });
});
