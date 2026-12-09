'use strict';
// T13 (S9, S12 — image-generation) and T29 (S25, S33): the local model catalog and its on-disk store.
//
// Contract under test:
// - `lib/image-generation/local/catalog.ts` is DATA plus pure helpers: the curated list of local
//   models S9 offers beside the external providers. Every entry states a stable `id`, a human label,
//   a family, a focus, the license the weights ship under, the components it is made of, the minimum
//   memory, whether CPU generation is practical (`null` = unknown, never a guess), its generation
//   defaults and which other entries it requires. Ids are unique, sizes are positive and a
//   non-commercial license says `NON-COMMERCIAL` in its own field. It hands a command layer what a
//   confirmation needs as data, and it validates its own data at load.
// - `lib/image-generation/local/store.ts` owns the disk under ONE injected root: it lists what is
//   installed with the REAL byte size on disk, installs one catalog entry's missing components
//   through an INJECTED transport (nothing here downloads anything itself), verifies each one against
//   the catalog and fails closed, and removes an installed entry.
// - T29 (S33b): an entry is a list of FILES, each with its own source, size and SHA-256, plus a
//   `requires` list naming entries whose files it reuses. Install fetches only the missing components,
//   publishes an entry only when its whole closure is present, and remove deletes only the files the
//   entry owns — refusing while another installed entry requires it.
// - Removal is confined to the root: a name the catalog does not state, a path that climbs out and a
//   symlink whose target is outside are all refused, and no directory is ever removed.
// - Every shipped component states the file's EXACT byte count and its own SHA-256, both taken from
//   the publisher's own metadata rather than measured here, so an install of a shipped model is
//   decided by the digest. The store's size window survives only for a component that states no
//   digest (the synthetic fixtures below), and the install result reports which check decided
//   (`check: 'hash'` or `check: 'size'`). The suites here inject a small catalog and never download a
//   gigabyte.

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  FOCUSES,
  LOCAL_MODELS,
  ROLES,
  componentsOf,
  confirmationData,
  filesOf,
  focusLabelOf,
  formatBytes,
  formatsOf,
  localModel,
  pendingOf,
  validateCatalog,
} = require('../../lib/image-generation/local/catalog.ts');
const store = require('../../lib/image-generation/local/store.ts');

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
    focus: 'general',
    license: 'MIT',
    components: Object.freeze([
      Object.freeze({
        role: 'checkpoint',
        file: 'tiny.gguf',
        source: 'https://example.test/tiny.gguf',
        downloadBytes: TINY_BYTES,
        sha256: TINY_SHA256,
      }),
    ]),
    requires: Object.freeze([]),
    minRamBytes: 4000000000,
    ramBasis: 'estimate',
    cpuPractical: true,
  }),
]);

// A synthetic entry with one component overridden, and any other entry field replaced.
function tinyEntry({ component = {}, ...overrides } = {}) {
  const base = TINY[0];
  return [Object.freeze({
    ...base,
    ...overrides,
    components: Object.freeze([Object.freeze({ ...base.components[0], ...component })]),
  })];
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

// TWO components, so a multi-file install is exercised without a gigabyte: `tiny-a` is the base
// checkpoint and `tiny-b` the adapter that reuses it.
const TWO_WEIGHTS = Object.freeze({
  'tiny-a.gguf': Buffer.from('tiny-base'),
  'tiny-b.safetensors': Buffer.from('tinylora'),
});
const TWO_SHA256 = Object.freeze({
  'tiny-a.gguf': crypto.createHash('sha256').update(TWO_WEIGHTS['tiny-a.gguf']).digest('hex'),
  'tiny-b.safetensors': crypto.createHash('sha256').update(TWO_WEIGHTS['tiny-b.safetensors']).digest('hex'),
});

function baseEntry() {
  return {
    id: 'tiny-base',
    label: 'Tiny Base',
    family: 'test',
    focus: 'general',
    license: 'MIT',
    components: [
      {
        role: 'checkpoint',
        file: 'tiny-a.gguf',
        source: 'https://example.test/tiny-a.gguf',
        downloadBytes: TWO_WEIGHTS['tiny-a.gguf'].length,
        sha256: TWO_SHA256['tiny-a.gguf'],
      },
    ],
    requires: [],
    minRamBytes: 4000000000,
    ramBasis: 'estimate',
    cpuPractical: true,
  };
}

function presetEntry(overrides = {}) {
  return {
    id: 'tiny-preset',
    label: 'Tiny Preset',
    family: 'test',
    focus: 'pixel-art',
    license: 'MIT',
    components: [
      {
        role: 'lora',
        file: 'tiny-b.safetensors',
        source: 'https://example.test/tiny-b.safetensors',
        downloadBytes: TWO_WEIGHTS['tiny-b.safetensors'].length,
        sha256: TWO_SHA256['tiny-b.safetensors'],
      },
    ],
    requires: ['tiny-base'],
    minRamBytes: 4000000000,
    ramBasis: 'estimate',
    cpuPractical: true,
    ...overrides,
  };
}

// A transport that writes each hashed fixture by its own published file name, so one run can fetch
// two different components in order.
function multiTransport(calls = [], bytes = TWO_WEIGHTS) {
  return async (request) => {
    calls.push(request);
    fs.writeFileSync(request.target, bytes[request.file]);
    return { bytes: bytes[request.file].length };
  };
}

describe('the local catalog (S9, S12, S25)', () => {
  test('is the curated, ordered list S9 offers, with one entry per required identity', () => {
    assert.deepEqual(LOCAL_MODELS.map((entry) => entry.id), [
      'sd15',
      'sdxl-base-1.0',
      'pixel-art-xl',
      'z-image-turbo',
    ], 'the curated order and stable ids after T34 (S34): the two general bases, the preset on one of them, and the multipart turbo');
  });

  test('every entry states what S9 must show before a download', () => {
    for (const entry of LOCAL_MODELS) {
      assert.equal(typeof entry.id, 'string');
      assert.ok(entry.id.trim().length > 0, 'a stable id');
      assert.equal(typeof entry.label, 'string');
      assert.ok(entry.label.trim().length > 0, `${entry.id} has a human label`);
      assert.equal(typeof entry.family, 'string');
      assert.ok(entry.family.trim().length > 0, `${entry.id} names its family`);
      assert.ok(FOCUSES.includes(entry.focus), `${entry.id} states a known focus`);
      assert.equal(typeof entry.license, 'string');
      assert.ok(entry.license.trim().length > 0, `${entry.id} states its license`);
      assert.ok(Array.isArray(entry.requires), `${entry.id} lists what it requires, even when nothing`);
      assert.ok(Number.isInteger(entry.minRamBytes) && entry.minRamBytes > 0,
        `${entry.id} states a positive minimum memory in bytes`);
      assert.ok(entry.cpuPractical === true || entry.cpuPractical === false || entry.cpuPractical === null,
        `${entry.id} answers CPU practicality, or says it is unknown`);
      const components = componentsOf(entry);
      assert.ok(components.length > 0, `${entry.id} is made of at least one file`);
      for (const component of components) {
        assert.ok(ROLES.includes(component.role), `${entry.id} gives every component a role the runtime knows`);
        assert.ok(Number.isInteger(component.downloadBytes) && component.downloadBytes > 0,
          `${entry.id}/${component.file} states a positive byte count`);
        assert.match(component.sha256, /^[0-9a-f]{64}$/, `${entry.id}/${component.file} states its own sha256`);
        const source = new URL(component.source);
        assert.equal(source.protocol, 'https:', `${entry.id}/${component.file} downloads over https`);
        assert.ok(source.pathname.endsWith(`.${formatsOf({ components: [component] })}`),
          `${entry.id}/${component.file} names a file in its own format`);
      }
    }
  });

  test('the catalog validates its own data at load, and refuses broken data', () => {
    assert.doesNotThrow(() => validateCatalog(LOCAL_MODELS), 'the shipped catalog is valid');

    // A second, valid entry so the `requires` cases have a real target to name.
    const other = {
      ...baseEntry(),
      id: 'other',
      requires: ['tiny'],
      components: [{ ...baseEntry().components[0], file: 'other.gguf', source: 'https://example.test/other.gguf' }],
    };
    const broken: any[] = [
      // Two entries with one id: the selection and the store key on it.
      [[TINY[0], { ...TINY[0], label: 'Duplicate' }], 'stated twice'],
      // A component with no digest: no install of it could be decided by anything but a size window.
      [[{ ...TINY[0], components: [{ ...TINY[0].components[0], sha256: undefined }] }], 'no sha256'],
      // A component with no byte count: the download would have no bound.
      [[{ ...TINY[0], components: [{ ...TINY[0].components[0], downloadBytes: 0 }] }], 'no byte count'],
      // A role the runtime cannot pass to the binding.
      [[{ ...TINY[0], components: [{ ...TINY[0].components[0], role: 'control-net' }] }], 'no known role'],
      // A focus the panel has no word for.
      [[{ ...TINY[0], focus: 'video' }], 'no known focus'],
      // A name that is a path, not a name: the store only ever writes directly inside its root.
      [[{ ...TINY[0], components: [{ ...TINY[0].components[0], file: 'nested/tiny.gguf' }] }], 'plain file name'],
      // A requirement that does not resolve.
      [[{ ...TINY[0], requires: ['ghost'] }], 'does not exist'],
      // A requirement cycle.
      [[{ ...TINY[0], requires: ['other'] }, other], 'requires itself'],
    ];
    for (const [entries, message] of broken) {
      assert.throws(() => validateCatalog(entries), (error) => {
        assert.ok(error instanceof TypeError, 'a build error, not a user-facing failure');
        assert.match(error.message, new RegExp(message));
        return true;
      }, message);
    }
  });

  // The publisher's own numbers, not a measurement of ours: the Hugging Face tree API reports each
  // file's `size` (its byte length) and its `lfs.oid`, which IS that file's SHA-256. A rounded size
  // is not a byte count: an old 2,570,000,000 for a 5,214,561,328-byte file would have refused the
  // real download outright, so that entry was broken rather than imprecise.
  const PUBLISHED = Object.freeze({
    sd15: [{
      file: 'sd15.safetensors',
      bytes: 4265146304,
      sha256: '6ce0161689b3853acaa03779ec93eafe75a02f4ced659bee03f50797806fa2fa',
    }],
    'sdxl-base-1.0': [{
      file: 'sdxl-base-1.0.safetensors',
      bytes: 6938078334,
      sha256: '31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b',
    }],
    // T29's verified additions, each re-read from the tree API on 2026-12-05. The kept entries hold
    // their ids, file names, byte counts and digests untouched by T34, so an install from before is
    // still seen as installed.
    'pixel-art-xl': [{
      file: 'pixel-art-xl.safetensors',
      bytes: 170543052,
      sha256: '4234637cb80c998f41e348e6a6cb6bc20d8d038b2b0f256b6129b3b5e353eef7',
    }],
    'z-image-turbo': [
      {
        file: 'z_image_turbo-Q4_0.gguf',
        bytes: 3683370944,
        sha256: '2bc57986874c84f7ec6d02d9d7070a53b0029954a0e38a6e1342eb91095572f5',
      },
      {
        // The tree API says 335304388; S33's 335304384 was four bytes short, so the read figure is
        // the one stated and this test pins the read one.
        file: 'ae.safetensors',
        bytes: 335304388,
        sha256: 'afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38',
      },
      {
        file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
        bytes: 2497281120,
        sha256: '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597',
      },
    ],
  });

  test('every component states the publisher\'s exact byte count and its digest', () => {
    assert.deepEqual(Object.keys(PUBLISHED).sort(), LOCAL_MODELS.map((entry) => entry.id).sort(),
      'one published figure per shipped entry, and no entry without one');
    for (const entry of LOCAL_MODELS) {
      const published = PUBLISHED[entry.id];
      const components = componentsOf(entry);
      assert.equal(components.length, published.length, `${entry.id} has the components read for it`);
      for (const [index, component] of components.entries()) {
        assert.equal(component.file, published[index].file, `${entry.id} names the published file`);
        assert.equal(component.downloadBytes, published[index].bytes, `${entry.id}/${component.file} states the file's own byte length`);
        assert.equal(component.sha256, published[index].sha256, `${entry.id}/${component.file} states the file's own SHA-256`);
      }
    }
  });

  test('ids are unique and no two entries download the same file', () => {
    const ids = LOCAL_MODELS.map((entry) => entry.id);
    assert.equal(new Set(ids).size, ids.length, 'every id is unique');
    const sources = LOCAL_MODELS.flatMap((entry) => componentsOf(entry).map((component) => component.source));
    assert.equal(new Set(sources).size, sources.length, 'every component source is its own');
    const names = LOCAL_MODELS.flatMap((entry) => componentsOf(entry).map((component) => component.file));
    assert.equal(new Set(names).size, names.length, 'every file name is its own, so one name is one file');
  });

  test('states the families, formats and requirements S9 and S12 name', () => {
    const sd15 = localModel('sd15');
    assert.equal(formatsOf(sd15), 'safetensors');
    assert.equal(componentsOf(sd15)[0].role, 'checkpoint', 'a single-file checkpoint fills the binding\'s modelPath');
    // The ONE measured CPU figure this catalog has: ~9.3 s/iteration at 512x512 on an i5-12400,
    // so 30 steps is ~280 s per image. A measurement backs this `true`, and only a measurement does.
    assert.equal(sd15.cpuPractical, true, 'SD 1.5 is practical on CPU, measured');
    assert.equal(sd15.minRamBytes, 4000000000);
    assert.match(sd15.license, /openrail/i, 'SD 1.5 ships under its OpenRAIL license');

    const sdxl = localModel('sdxl-base-1.0');
    assert.equal(formatsOf(sdxl), 'safetensors');
    assert.equal(componentsOf(sdxl)[0].role, 'checkpoint', 'the SDXL base fills modelPath too, and is the file its preset reuses');
    assert.equal(sdxl.cpuPractical, null, 'no measured or published CPU figure for SDXL either');

    // T34 (S34): the two wirings this catalog exists for are still exercised. The LoRA preset on its
    // base checkpoint covers `loras` + `modelPath`, and the multipart entry covers the diffusion
    // file, its VAE and its text encoder.
    const preset = localModel('pixel-art-xl');
    assert.equal(formatsOf(preset), 'safetensors');
    assert.equal(componentsOf(preset)[0].role, 'lora', 'a LoRA arrives as generateImage\'s `loras`, never as a context option');
    assert.deepEqual(preset.requires, ['sdxl-base-1.0'], 'and it is loaded on the base checkpoint it names');
    assert.match(preset.license, /openrail/i);

    const turbo = localModel('z-image-turbo');
    assert.equal(formatsOf(turbo), 'gguf + safetensors', 'the quantized weights are the identity, not converted ones');
    assert.deepEqual(componentsOf(turbo).map((component) => component.role), ['diffusion', 'vae', 'llm'],
      'a standalone diffusion file, its VAE and its text encoder, each filling its own binding option');
    assert.match(turbo.license, /apache-2\.0/i);
    assert.equal(turbo.cpuPractical, null, 'no published per-image CPU figure: marked, not guessed');
  });

  // S33a: every entry carries a focus, and the four focus values are the ones the panel can name. A
  // focus with no entry is simply not rendered — no model is invented to fill it.
  test('every local model is focused on something, and the panel has a word for it', () => {
    for (const entry of LOCAL_MODELS) {
      assert.ok(FOCUSES.includes(entry.focus), `${entry.id} states a focus`);
      assert.equal(typeof focusLabelOf(entry), 'string');
      assert.ok(focusLabelOf(entry).trim().length > 0);
    }
    assert.deepEqual(
      LOCAL_MODELS.map((entry) => [entry.id, entry.focus]),
      [
        ['sd15', 'general'],
        ['sdxl-base-1.0', 'general'],
        ['pixel-art-xl', 'pixel-art'],
        ['z-image-turbo', 'general'],
      ],
      'the two general bases, the direction preset that gives the panel its pixel art, and the multipart turbo',
    );
    assert.equal(focusLabelOf(localModel('pixel-art-xl')), 'pixel art');
    // T34 (S34): the `brand` preset went with the FLUX base it required, so no entry carries that
    // focus any more — the panel draws no brand row, and no model is invented to fill it.
    assert.deepEqual(LOCAL_MODELS.filter((entry) => entry.focus === 'brand'), [], 'no entry carries the brand focus');
    assert.equal(focusLabelOf({ focus: 'brand' }), 'brand', 'the word still answers for a document that names it');
  });

  // S33b: the generation defaults each entry carries, with the document each value came from.
  test('every entry states generation defaults, grounded in its own docs', () => {
    for (const entry of LOCAL_MODELS) {
      assert.ok(Array.isArray(entry.sizes) && entry.sizes.length > 0, `${entry.id} states renderable sizes`);
      assert.ok(entry.sizes.includes(entry.defaultSize), `${entry.id} defaults to a size it can render`);
      assert.ok(Number.isInteger(entry.steps.min) && Number.isInteger(entry.steps.max));
      assert.ok(entry.steps.default >= entry.steps.min && entry.steps.default <= entry.steps.max);
      assert.equal(typeof entry.promptPrefix, 'string');
      assert.ok(entry.guidance === null || Number.isFinite(entry.guidance), `${entry.id} states a CFG or none`);
      assert.ok(entry.sampler === null || typeof entry.sampler === 'string');
      assert.ok(entry.loraMultiplier === null || Number.isFinite(entry.loraMultiplier));
    }

    const loraPresets = LOCAL_MODELS.filter((entry) => componentsOf(entry).some((component) => component.role === 'lora'));
    assert.deepEqual(loraPresets.map((entry) => entry.id), ['pixel-art-xl'], 'the one LoRA preset left after T34');
    assert.equal(localModel('pixel-art-xl').promptPrefix, 'pixel art', 'the card\'s instance prompt');
    assert.equal(localModel('pixel-art-xl').loraMultiplier, 1, 'the card: "Works with 0.9 and 1.0"');
    // Strictly the documented examples, never a measurement.
    assert.equal(localModel('sd15').guidance, 7, 'sd.cpp\'s SD 1.5 script: cfg_scale = 7.0');
    assert.equal(localModel('sd15').sampler, 'euler_a');
    assert.equal(localModel('sdxl-base-1.0').guidance, 7, 'sd.cpp\'s SDXL script: cfg_scale = 7.0');
    assert.equal(localModel('z-image-turbo').steps.default, 8, 'the model card: 8 NFEs');
    assert.equal(localModel('z-image-turbo').guidance, 1, 'sd.cpp\'s Z-Image-Turbo example: --cfg-scale 1.0');
    assert.equal(localModel('z-image-turbo').sampler, 'euler');
  });

  // S33b, after T34: an entry that reuses another entry's files says so, and it carries ONLY its own
  // file. `pixel-art-xl` is the one preset left, and the reuse rule is stated on it.
  test('a preset requires its base entry and owns only its own adapter', () => {
    const preset = localModel('pixel-art-xl');
    assert.deepEqual(preset.requires, ['sdxl-base-1.0'], 'the 6.94 GB base is downloaded once and reused');
    assert.deepEqual(componentsOf(preset).map((component) => component.role), ['lora']);
    assert.deepEqual(
      filesOf(preset, LOCAL_MODELS).map((item) => [item.component.file, item.owner.id]),
      [['sdxl-base-1.0.safetensors', 'sdxl-base-1.0'], ['pixel-art-xl.safetensors', 'pixel-art-xl']],
      'the base checkpoint is fetched first and reused, never duplicated',
    );
    assert.deepEqual(componentsOf(localModel('z-image-turbo')).map((component) => component.role), ['diffusion', 'vae', 'llm']);
    assert.deepEqual(localModel('z-image-turbo').requires, [], 'the multipart entry needs no other entry: it carries its own VAE and encoder');
  });

  test('marks the memory figure as an estimate, never as a measured minimum', () => {
    for (const entry of LOCAL_MODELS) {
      assert.equal(entry.ramBasis, 'estimate', `${entry.id} states what its RAM figure is worth`);
      assert.ok(entry.minRamBytes > 0, `${entry.id} still states the figure a confirmation shows`);
    }
    assert.equal(confirmationData(localModel('sd15')).ramBasis, 'estimate');
  });

  test('only the models whose license forbids it say NON-COMMERCIAL', () => {
    // T34 (S34): every entry that carried a non-commercial licence was either SD-Turbo or a FLUX
    // preset, and all of them are gone, so nothing in the shipped catalog claims one.
    const named = LOCAL_MODELS.filter((entry) => /NON-COMMERCIAL/.test(entry.license)).map((entry) => entry.id);
    assert.deepEqual(named, [], 'no shipped entry is non-commercial any more');
  });

  test('resolves one entry by id and nothing else', () => {
    assert.equal(localModel('sd15').id, 'sd15');
    assert.equal(localModel('not-a-model'), null);
    assert.equal(localModel(undefined), null);
    assert.equal(localModel(''), null);
  });

  test('hands a confirmation its components, size, memory and license as data, without touching the disk', () => {
    const entry = localModel('sd15');
    const data = confirmationData(entry);
    assert.equal(data.id, 'sd15');
    assert.equal(data.license, entry.license);
    assert.equal(data.focusLabel, 'general');
    assert.equal(data.downloadBytes, componentsOf(entry)[0].downloadBytes);
    assert.equal(data.downloadBytes, 4265146304, 'the exact byte count, not a rounded figure');
    assert.equal(data.downloadSize, '4.27 GB', 'the size the person is asked to accept');
    assert.equal(data.minRamBytes, entry.minRamBytes);
    assert.equal(data.minRamSize, '4 GB');
    assert.equal(data.format, 'safetensors');
    assert.equal(data.cpuPractical, true);
    assert.deepEqual(data.components.map((component) => [component.role, component.file, component.source]),
      [['checkpoint', 'sd15.safetensors', componentsOf(entry)[0].source]],
      'the confirmation can name every file and where it comes from');
    assert.deepEqual(data.requires, [], 'a single-file entry requires nothing');
    assert.equal(confirmationData(null), null);

    assert.equal(formatBytes(componentsOf(entry)[0].downloadBytes), '4.27 GB');
    assert.equal(formatBytes(4000000000), '4 GB');
    assert.equal(formatBytes(componentsOf(localModel('pixel-art-xl'))[0].downloadBytes), '170.5 MB');
    assert.equal(formatBytes(componentsOf(localModel('sdxl-base-1.0'))[0].downloadBytes), '6.94 GB');
    assert.equal(formatBytes(950000000), '950 MB');
    assert.equal(formatBytes(0), 'unknown');
    assert.equal(formatBytes(Number.NaN), 'unknown');
  });

  // S33b: the total download a confirmation states is the sum of the components NOT already present.
  test('a preset states the adapter alone when its base is installed, and both when it is not', () => {
    const preset = localModel('pixel-art-xl');
    const nothing = pendingOf(preset, LOCAL_MODELS, new Set());
    assert.equal(nothing.ownBytes, 170543052, 'the adapter');
    assert.equal(nothing.requires[0].bytes, 6938078334, 'and the base it reuses');
    assert.equal(nothing.bytes, 7108621386, 'the sum of what is not present');
    assert.equal(nothing.requires[0].installed, false);

    const withBase = pendingOf(preset, LOCAL_MODELS, new Set(['sdxl-base-1.0.safetensors']));
    assert.equal(withBase.bytes, 170543052, 'only the adapter is left to download');
    assert.equal(withBase.requires[0].installed, true);
    assert.deepEqual(withBase.missing.map((item) => item.component.file), ['pixel-art-xl.safetensors']);

    const nothingToDo = pendingOf(preset, LOCAL_MODELS, new Set(['sdxl-base-1.0.safetensors', 'pixel-art-xl.safetensors']));
    assert.equal(nothingToDo.bytes, 0);
    assert.equal(nothingToDo.requires[0].installed, true);

    // The confirmation reads that same answer, so it can never disagree with the row.
    assert.equal(confirmationData(preset).downloadSize, '7.11 GB');
    assert.equal(confirmationData(preset, { pending: withBase }).downloadSize, '170.5 MB');
    assert.equal(confirmationData(preset, { pending: withBase }).requires[0].installed, true);
    assert.deepEqual(
      confirmationData(preset, { pending: withBase }).pendingFiles.map((file) => file.file),
      ['pixel-art-xl.safetensors'],
      'the base is already there, so it is not a file to fetch',
    );
  });

  test('a multi-file entry states every file it fetches, and its total', () => {
    const entry = localModel('z-image-turbo');
    const data = confirmationData(entry);
    assert.equal(data.downloadBytes, 3683370944 + 335304388 + 2497281120);
    assert.deepEqual(data.pendingFiles.map((file) => file.file),
      ['z_image_turbo-Q4_0.gguf', 'ae.safetensors', 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf']);
    assert.equal(data.format, 'gguf + safetensors', 'both formats, deduped and in component order');
  });

  // S9's confirmation renders the exact byte count the publisher states, so the figure a person
  // accepts is the figure the download is held to.
  test('renders the exact published byte count in a confirmation', () => {
    const data = confirmationData(localModel('sdxl-base-1.0'));
    assert.equal(data.downloadBytes, 6938078334, 'the publisher\'s own byte length');
    assert.equal(data.downloadSize, '6.94 GB', 'rendered from those bytes, never from a rounded figure');
  });

  // T34 (S34): the list is exactly these four, every one of them focused, and nothing in it names an
  // entry the trim dropped — a `requires` that does not resolve is a load-time TypeError, so this is
  // that rule stated as a person reads the catalog.
  test('the catalog is exactly four entries, each with a focus, and requires nothing that was dropped', () => {
    const dropped = ['sd-turbo', 'flux1-schnell-q4', 'flux1-dev-q4', 'flux-2dhd-pixel-art', 'flux1-dev-lora-logo-design'];
    assert.deepEqual(LOCAL_MODELS.map((entry) => entry.id), ['sd15', 'sdxl-base-1.0', 'pixel-art-xl', 'z-image-turbo'],
      'exactly four entries');
    for (const entry of LOCAL_MODELS) {
      assert.ok(FOCUSES.includes(entry.focus), `${entry.id} states a focus`);
      assert.ok(focusLabelOf(entry).trim().length > 0, `${entry.id} has a word the row shows`);
      for (const requiredId of entry.requires) {
        assert.equal(dropped.includes(requiredId), false, `${entry.id} requires ${requiredId}, which was dropped`);
        assert.notEqual(localModel(requiredId), null, `${entry.id} requires an entry that exists`);
      }
      for (const component of componentsOf(entry)) {
        assert.equal(dropped.includes(component.file), false, `${entry.id} ships no file of a dropped entry`);
      }
    }
    assert.doesNotThrow(() => validateCatalog(LOCAL_MODELS), 'and the trimmed catalog still validates');
    assert.deepEqual(LOCAL_MODELS.filter((entry) => entry.focus === 'brand'), [], 'the empty brand focus stays empty');
  });
});

describe('the local store (S9, S33b)', () => {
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
    assert.equal(installed[0].focus, 'general');
    assert.equal(installed[0].path, path.join(root, 'sd15.safetensors'));
    assert.deepEqual(installed[0].components.map((file) => [file.role, file.file]),
      [['checkpoint', 'sd15.safetensors']], 'the one file this entry owns');
  });

  // T29's compatibility rule: an entry that was always one file keeps its on-disk name, so a model
  // installed before multi-file entries is still seen as installed. The names are the check — a 4 GB
  // fixture is not.
  test('an install from before multi-file entries is still seen as installed', () => {
    const single = LOCAL_MODELS.filter((entry) => componentsOf(entry).length === 1 && componentsOf(entry)[0].role === 'checkpoint');
    assert.deepEqual(single.map((entry) => entry.id), ['sd15', 'sdxl-base-1.0'], 'the two single-file checkpoints, which is the shape an older install wrote');
    for (const entry of single) {
      assert.deepEqual(componentsOf(entry).map((component) => component.file), [`${entry.id}.${formatsOf(entry)}`],
        `${entry.id} keeps the file name an older install wrote`);
    }
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'sdxl-base-1.0.safetensors'), Buffer.alloc(5));
    assert.deepEqual(store.listInstalled(root).map((entry) => entry.id), ['sdxl-base-1.0'],
      'a single-file install from before is listed as installed');
    assert.deepEqual(store.removeModel({ root, id: 'sdxl-base-1.0' }), {
      id: 'sdxl-base-1.0',
      path: path.join(root, 'sdxl-base-1.0.safetensors'),
      paths: [path.join(root, 'sdxl-base-1.0.safetensors')],
    }, 'and can be removed by the same name');
    assert.deepEqual(fs.readdirSync(root), []);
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
    assert.equal(calls[0].source, TINY[0].components[0].source, 'the catalog component is the source it downloads');
    assert.equal(calls[0].file, 'tiny.gguf', 'and the component it names');
    assert.equal(path.dirname(calls[0].target), root, 'the download lands inside the injected root');
    assert.equal(calls[0].target, `${installedName(root)}${store.PARTIAL_SUFFIX}`,
      'and it carries the component name the catalog names, while it is still a download');
    assert.equal(calls[0].expectedBytes, TINY_BYTES, 'the confirmation size is the one it verifies');

    const installed = path.join(root, 'tiny.gguf');
    assert.deepEqual(fs.readFileSync(installed), TINY_WEIGHTS, 'the exact bytes the transport wrote');
    assert.equal(result.id, 'tiny');
    assert.equal(result.path, installed);
    assert.equal(result.bytes, TINY_BYTES, 'the size it installed');
    assert.equal(result.check, 'hash', 'the stated digest decided');
    assert.equal(result.skipped, 0, 'nothing was already there');
    assert.deepEqual(store.listInstalled(root, TINY).map((entry) => [entry.id, entry.bytes]), [['tiny', TINY_BYTES]]);
    assert.deepEqual(fs.readdirSync(root), ['tiny.gguf'], 'no partial file is left behind');
  });

  // T29: an entry that requires another one fetches the base's files too, in closure order, and only
  // the ones that are missing.
  test('installs a preset by fetching its base first, then its own file', async () => {
    const root = makeRoot();
    const catalog = Object.freeze([baseEntry(), presetEntry()]);
    const calls = [];
    const result = await store.installModel({ root, id: 'tiny-preset', catalog, transport: multiTransport(calls) });

    assert.deepEqual(calls.map((call) => call.file), ['tiny-a.gguf', 'tiny-b.safetensors'],
      'the base component is fetched first, then the adapter');
    assert.equal(result.bytes, TWO_WEIGHTS['tiny-a.gguf'].length + TWO_WEIGHTS['tiny-b.safetensors'].length);
    assert.deepEqual(fs.readdirSync(root).sort(), ['tiny-a.gguf', 'tiny-b.safetensors']);
    assert.deepEqual(store.listInstalled(root, catalog).map((entry) => entry.id), ['tiny-base', 'tiny-preset'],
      'the base and the preset are both installed');

    // The base is there now, so installing the preset again is refused and nothing is fetched.
    const again = [];
    await assert.rejects(
      () => store.installModel({ root, id: 'tiny-preset', catalog, transport: multiTransport(again) }),
      { code: 'already_installed' },
    );
    assert.equal(again.length, 0, 'a complete entry is never downloaded over');
  });

  test('a preset whose base is installed fetches only its own file', async () => {
    const root = makeRoot();
    const catalog = Object.freeze([baseEntry(), presetEntry()]);
    await store.installModel({ root, id: 'tiny-base', catalog, transport: multiTransport([]) });

    const calls = [];
    const result = await store.installModel({ root, id: 'tiny-preset', catalog, transport: multiTransport(calls) });
    assert.deepEqual(calls.map((call) => call.file), ['tiny-b.safetensors'], 'the base is not downloaded twice');
    assert.equal(result.skipped, 1, 'the base file it reused is reported as skipped');
    assert.equal(result.bytes, TWO_WEIGHTS['tiny-b.safetensors'].length);
  });

  // T29: the entry is published only when EVERY component of the closure arrived, so a bad digest on
  // the second component leaves nothing published.
  test('a bad digest on the second component publishes nothing', async () => {
    const root = makeRoot();
    const catalog = Object.freeze([baseEntry(), presetEntry()]);
    const calls = [];
    const transport = async (request) => {
      calls.push(request);
      const bytes = request.file === 'tiny-b.safetensors' ? Buffer.from('evil-lora') : TWO_WEIGHTS[request.file];
      fs.writeFileSync(request.target, bytes);
      return { bytes: bytes.length };
    };

    await assert.rejects(
      () => store.installModel({ root, id: 'tiny-preset', catalog, transport }),
      (error) => {
        assert.ok(error instanceof store.LocalStoreError);
        assert.equal(error.code, 'hash_mismatch', 'the adapter\'s own digest refused it');
        return true;
      },
    );
    assert.equal(calls.length, 2, 'both components were fetched once, and nothing was retried');
    assert.equal(fs.existsSync(path.join(root, 'tiny-b.safetensors')), false,
      'the refused adapter never took its published name');
    assert.deepEqual(store.listInstalled(root, catalog).map((entry) => entry.id), ['tiny-base'],
      'the base it finished verifying is a real entry; the preset is not published');
  });

  // T29: a preset's base is not deleted out from under it, and the refusal names both labels.
  test('removal is refused while another installed entry requires it', async () => {
    const root = makeRoot();
    const catalog = Object.freeze([baseEntry(), presetEntry()]);
    await store.installModel({ root, id: 'tiny-preset', catalog, transport: multiTransport([]) });

    assert.throws(() => store.removeModel({ root, id: 'tiny-base', catalog }), (error) => {
      assert.ok(error instanceof store.LocalStoreError);
      assert.equal(error.code, 'required_by');
      assert.equal(error.message, 'Tiny Base is needed by Tiny Preset: remove that first.');
      return true;
    });
    assert.deepEqual(fs.readdirSync(root).sort(), ['tiny-a.gguf', 'tiny-b.safetensors'], 'nothing was deleted');

    // Removing the preset first deletes only the adapter, and then the base can go.
    const removed = store.removeModel({ root, id: 'tiny-preset', catalog });
    assert.deepEqual(removed.paths, [path.join(root, 'tiny-b.safetensors')], 'only the file the preset owns');
    assert.deepEqual(fs.readdirSync(root), ['tiny-a.gguf'], 'the base it reused is still there');
    store.removeModel({ root, id: 'tiny-base', catalog });
    assert.deepEqual(fs.readdirSync(root), []);
  });

  // A requirement that is merely listed, never installed, does not block removal: there is nothing to
  // break, because the requiring entry is not installed.
  test('a requirement that is not installed does not block removal', () => {
    const root = makeRoot();
    const catalog = Object.freeze([baseEntry(), presetEntry()]);
    fs.writeFileSync(path.join(root, 'tiny-a.gguf'), TWO_WEIGHTS['tiny-a.gguf']);
    assert.deepEqual(store.listInstalled(root, catalog).map((entry) => entry.id), ['tiny-base'],
      'the preset is not installed while its own file is missing');
    store.removeModel({ root, id: 'tiny-base', catalog });
    assert.deepEqual(fs.readdirSync(root), []);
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
    const catalog = tinyEntry({ component: { sha256: undefined } });
    await assert.rejects(
      () => store.installModel({
        root,
        id: 'tiny',
        catalog,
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
    assert.deepEqual(store.listInstalled(root, catalog), [], 'nothing is listed as installed');
  });

  test('verifies the catalog hash when one is stated, and says which check decided', async () => {
    const root = makeRoot();
    const catalog = tinyEntry({ component: { sha256: TINY_SHA256 } });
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
    const catalog = tinyEntry({ component: { sha256: crypto.createHash('sha256').update('other-weights').digest('hex') } });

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

  test('refuses a catalog entry whose file name would leave the root', async () => {
    const root = makeRoot();
    const catalog = tinyEntry({ component: { file: '../escape.gguf' } });
    const calls = [];

    await assert.rejects(
      () => store.installModel({ root, id: 'tiny', catalog, transport: writingTransport(TINY_WEIGHTS, calls) }),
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
    const catalog = tinyEntry({ component: { file: 'sub/tiny.gguf' } });

    assert.throws(() => store.removeModel({ root, id: 'tiny', catalog }), (error) => {
      assert.equal(error.code, 'outside_root', 'a name reaching through a link is refused');
      return true;
    });
    assert.deepEqual(fs.readFileSync(sentinel), TINY_WEIGHTS, 'the file behind the link is untouched');

    const calls = [];
    await assert.rejects(
      () => store.installModel({ root, id: 'tiny', catalog, transport: writingTransport(TINY_WEIGHTS, calls) }),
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
    const catalog = tinyEntry();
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
      component: {
        downloadBytes: 1000000,
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      },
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
    const catalog = tinyEntry({ component: { downloadBytes: published, sha256: undefined } });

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
      () => store.listInstalled(root, tinyEntry({ component: { file: 'via/tiny.gguf' } })),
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
