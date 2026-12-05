'use strict';
// image-generation T13 (S9, S12) and T29 (S25, S33): the curated local model catalog.
//
// What this module is: DATA plus pure helpers, and nothing else. S9 offers a selected list of local
// models beside the external providers, and it owes every one of them its identity, download size,
// requirement and license BEFORE anything is downloaded; S12 says the one in-process runtime reads
// GGUF and safetensors directly, so the catalog ships model IDENTITIES and sizes, never converted
// weights. No module here reads a file, reaches the network or asks a question.
//
// WHAT AN ENTRY IS (T29, S33b). A local model is not always one file: the binding takes
// `modelPath`/`diffusionModelPath` plus `vaePath`, `clipLPath`, `clipGPath`, `t5xxlPath`, `llmPath`
// (its own `docs/API.md`, 0.15.0) and a LoRA arrives as `loras: [{ path, multiplier }]` at
// generation time. So an entry is a LIST OF COMPONENTS — each with the binding ROLE it fills, its
// published file name, its own source, byte count and SHA-256 — plus a `requires` list naming other
// entries whose files it reuses. A single-file entry is a one-component entry, and `sd15` keeps the
// very file name it always had on disk.
//
// Where the figures come from, and what each one means:
// - `source` is the published weights file, at the URL that serves it.
// - `downloadBytes` is the published file's EXACT byte length, taken from the publisher's own
//   metadata — the `size` the Hugging Face tree API reports for that file — and NOT a measurement of
//   ours and NOT a figure rounded to a gigabyte. It is what S9's confirmation shows and what
//   `./download.js` bounds the transfer by, so a rounded figure is not good enough: it can be far
//   enough off to refuse a real download (this catalog once said 2.57 GB for SD-Turbo's 5.21 GB
//   file, and that entry would have refused the real one outright). Every figure in this file was
//   re-read from the tree API on 2026-12-05 (T29); the research list in S33 has been corrected where
//   the API disagreed, and every such correction is marked here.
// - `sha256` is that same file's lowercase hex SHA-256 — the `lfs.oid` the publisher reports. EVERY
//   component states one, so `./store.js` decides a shipped install on the digest and the size window
//   is never a shipped model's only guard.
// - `minRamBytes` is the memory the runtime is expected to need to run that model on CPU, and
//   `ramBasis` says what that figure is worth: every entry here is `'estimate'`, taken from the
//   runtime's or the model card's published requirement, and NOTHING in this package measured a
//   minimum. The command layer shows the figure and can say "estimated"; no sentence may call it a
//   measured minimum.
// - `cpuPractical` says whether CPU generation is practical WITHOUT a GPU, and only a measured or
//   published figure backs a `true` or a `false` here. `null` means the figure is UNKNOWN: only
//   SD 1.5 carries a measurement (about 9.3 s/iteration at 512x512 on an i5-12400, so 30 steps is
//   ~280 s per image).
// - `license` is the license the weights ship under, stated as the publisher's card states it, and
//   the ONLY place a person learns whether the model may be used commercially: a non-commercial
//   license says `NON-COMMERCIAL` there, and the confirmation S9 asks for is where it is read.
// - `sizes` and `steps` are what that model can RENDER (T14, S12): the sizes its own family was
//   trained at, and the step range its own model card recommends, so a refusal can name what the
//   model accepts instead of echoing the value it refused. `defaultSize` and `steps.default` are
//   what a call that names neither gets; nothing here rounds, clamps or falls back to another
//   family's figure.
// - `guidance`, `sampler` and `promptPrefix` are the generation defaults S33b asks for (T29); each
//   comment says whether the value is a published model card's example, an sd.cpp doc example, or a
//   measurement. A value no document states is `null`, and the binding's own default applies.
//
// The list is curated and ordered: general-purpose models first, then the focused presets, then the
// ones that need the most from the machine. Ids are stable because they name the choice a person
// makes; `sd15` does not mean "the fifteenth entry".

const GB = 1000000000;

// The roles a component can fill, and the ONE vocabulary the runtime maps onto the binding's own
// option names (`./runtime.js`). A role outside this list would load nothing, so validation refuses
// it instead of shipping a component the runtime cannot pass on.
const ROLES = Object.freeze([
  'checkpoint',
  'diffusion',
  'vae',
  'clip-l',
  'clip-g',
  't5xxl',
  'llm',
  'lora',
]);

// S25/S33a: the focus a model is for. A focus with no entry is not shown anywhere, and no model is
// invented to fill one.
const FOCUSES = Object.freeze(['general', 'pixel-art', 'game-assets', 'brand']);
const FOCUS_LABELS = Object.freeze({
  general: 'general',
  'pixel-art': 'pixel art',
  'game-assets': 'game assets',
  brand: 'brand',
});

const LOCAL_MODELS = Object.freeze([
  Object.freeze({
    id: 'sd15',
    label: 'Stable Diffusion 1.5',
    family: 'stable-diffusion',
    focus: 'general',
    license: 'CreativeML OpenRAIL-M',
    components: Object.freeze([
      Object.freeze({
        role: 'checkpoint',
        file: 'sd15.safetensors',
        source: 'https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5/resolve/main/v1-5-pruned-emaonly.safetensors',
        downloadBytes: 4265146304,
        sha256: '6ce0161689b3853acaa03779ec93eafe75a02f4ced659bee03f50797806fa2fa',
      }),
    ]),
    requires: Object.freeze([]),
    minRamBytes: 4000000000,
    ramBasis: 'estimate',
    // The one measured CPU figure in this catalog: ~9.3 s/iteration at 512x512 on an i5-12400.
    cpuPractical: true,
    // SD 1.5 renders at 512, and its measured figure is 30 steps at that size.
    sizes: Object.freeze(['512x512', '512x768', '768x512']),
    defaultSize: '512x512',
    steps: Object.freeze({ min: 1, max: 50, default: 30 }),
    // sd.cpp's SD 1.5 script: `cfg_scale = 7.0`, `method = "euler_a"` (a doc example, not a
    // measurement).
    guidance: 7,
    sampler: 'euler_a',
    promptPrefix: '',
    loraMultiplier: null,
  }),
  Object.freeze({
    id: 'sd-turbo',
    label: 'SD-Turbo',
    family: 'stable-diffusion',
    focus: 'general',
    // Stability AI ships SD-Turbo under its non-commercial research community license, so the
    // license field says so: a permissive label here would be a claim the weights do not carry.
    license: 'Stability AI Non-Commercial Research Community License (NON-COMMERCIAL)',
    components: Object.freeze([
      Object.freeze({
        role: 'checkpoint',
        file: 'sd-turbo.safetensors',
        source: 'https://huggingface.co/stabilityai/sd-turbo/resolve/main/sd_turbo.safetensors',
        downloadBytes: 5214561328,
        sha256: '3f067a1b943cf162f2b8f8588f6cf5824bd5b4c7d1d88d87164b9ca123616549',
      }),
    ]),
    requires: Object.freeze([]),
    minRamBytes: 4000000000,
    ramBasis: 'estimate',
    // No measured or published per-image CPU figure exists for SD-Turbo, so this is not claimed.
    cpuPractical: null,
    // A distilled model: its own card recommends 1-4 steps, never the base model's 30.
    sizes: Object.freeze(['512x512', '512x768', '768x512']),
    defaultSize: '512x512',
    steps: Object.freeze({ min: 1, max: 4, default: 4 }),
    // A distilled model runs without classifier-free guidance: `--cfg-scale 1` is that spelling in
    // sd.cpp's distilled-family doc (a doc rule, not a measurement). Its SD-family script's sampler
    // is `euler_a`; no sd.cpp example for this variant names another one.
    guidance: 1,
    sampler: 'euler_a',
    promptPrefix: '',
    loraMultiplier: null,
  }),
  Object.freeze({
    id: 'sdxl-base-1.0',
    label: 'SDXL Base 1.0',
    family: 'stable-diffusion-xl',
    focus: 'general',
    license: 'CreativeML OpenRAIL++-M',
    components: Object.freeze([
      Object.freeze({
        role: 'checkpoint',
        file: 'sdxl-base-1.0.safetensors',
        source: 'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/main/sd_xl_base_1.0.safetensors',
        downloadBytes: 6938078334,
        sha256: '31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b',
      }),
    ]),
    requires: Object.freeze([]),
    minRamBytes: 8000000000,
    ramBasis: 'estimate',
    // No measured or published per-image CPU figure exists for SDXL either, so neither is claimed.
    cpuPractical: null,
    // SDXL's own training resolution is 1024, with the two portrait/landscape neighbours it lists.
    sizes: Object.freeze(['1024x1024', '896x1152', '1152x896']),
    defaultSize: '1024x1024',
    steps: Object.freeze({ min: 1, max: 50, default: 30 }),
    // sd.cpp's SDXL script: `cfg_scale = 7.0`, `method = "euler_a"` (a doc example).
    guidance: 7,
    sampler: 'euler_a',
    promptPrefix: '',
    loraMultiplier: null,
  }),
  Object.freeze({
    id: 'flux1-schnell-q4',
    label: 'FLUX.1 schnell (GGUF Q4_K_S)',
    family: 'flux',
    focus: 'general',
    license: 'Apache-2.0',
    components: Object.freeze([
      Object.freeze({
        role: 'diffusion',
        file: 'flux1-schnell-q4.gguf',
        source: 'https://huggingface.co/city96/FLUX.1-schnell-gguf/resolve/main/flux1-schnell-Q4_K_S.gguf',
        downloadBytes: 6783943712,
        sha256: '4fd16477b3a5296d0cf722c4b92a9fd7f30d09ac7495826e4465d8de9c9fd973',
      }),
    ]),
    requires: Object.freeze([]),
    minRamBytes: 16000000000,
    ramBasis: 'estimate',
    cpuPractical: null,
    // The FLUX family renders at 1024, and the schnell variant is the 1-4 step one.
    sizes: Object.freeze(['1024x1024', '768x1024', '1024x768']),
    defaultSize: '1024x1024',
    steps: Object.freeze({ min: 1, max: 4, default: 4 }),
    // sd.cpp's FLUX docs: "`--cfg-scale` is recommended to be set to 1", and its schnell script
    // takes `steps = 4`, `method = "euler"` (doc examples). The FLUX-specific scheduler those
    // scripts name (`"flux"`) is NOT one of the binding's `Scheduler` values, so nothing here claims
    // one and the binding's own default scheduler applies.
    guidance: 1,
    sampler: 'euler',
    promptPrefix: '',
    loraMultiplier: null,
  }),
  Object.freeze({
    id: 'flux1-dev-q4',
    label: 'FLUX.1 dev (GGUF Q4_K_S)',
    family: 'flux',
    focus: 'general',
    license: 'FLUX.1 [dev] Non-Commercial License (NON-COMMERCIAL)',
    components: Object.freeze([
      Object.freeze({
        role: 'diffusion',
        file: 'flux1-dev-q4.gguf',
        source: 'https://huggingface.co/city96/FLUX.1-dev-gguf/resolve/main/flux1-dev-Q4_K_S.gguf',
        downloadBytes: 6805988640,
        sha256: '75bb19459b5240c9f373b5af527584af15b675867fa142efadf7478d6abbf62b',
      }),
    ]),
    requires: Object.freeze([]),
    minRamBytes: 16000000000,
    ramBasis: 'estimate',
    cpuPractical: null,
    // The dev variant is the guided one: its own card recommends 20-28 steps, so 25 is the default.
    sizes: Object.freeze(['1024x1024', '768x1024', '1024x768']),
    defaultSize: '1024x1024',
    steps: Object.freeze({ min: 1, max: 50, default: 25 }),
    // sd.cpp's FLUX docs: `--cfg-scale 1` recommended, `method = "euler"`, `steps = 20` in its dev
    // script (doc examples). The scheduler question is the same as schnell's.
    guidance: 1,
    sampler: 'euler',
    promptPrefix: '',
    loraMultiplier: null,
  }),
  Object.freeze({
    id: 'pixel-art-xl',
    label: 'Pixel Art XL (SDXL + LoRA)',
    family: 'stable-diffusion-xl',
    focus: 'pixel-art',
    // The card states `license: creativeml-openrail-m` — the S33 research list said "not stated",
    // and the card does state it, so this is the card's own value and not a guess.
    license: 'CreativeML OpenRAIL-M',
    components: Object.freeze([
      Object.freeze({
        role: 'lora',
        file: 'pixel-art-xl.safetensors',
        source: 'https://huggingface.co/nerijs/pixel-art-xl/resolve/main/pixel-art-xl.safetensors',
        downloadBytes: 170543052,
        sha256: '4234637cb80c998f41e348e6a6cb6bc20d8d038b2b0f256b6129b3b5e353eef7',
      }),
    ]),
    // The 6.94 GB SDXL base is downloaded once, by this id, and reused by every preset on it.
    requires: Object.freeze(['sdxl-base-1.0']),
    // SDXL's own memory expectation: this preset adds a 171 MB adapter to that checkpoint.
    minRamBytes: 8000000000,
    ramBasis: 'estimate',
    cpuPractical: null,
    sizes: Object.freeze(['1024x1024', '896x1152', '1152x896']),
    defaultSize: '1024x1024',
    // The card's 8 steps with guidance 1.5 belong to an LCM-LoRA recipe this catalog does not ship,
    // so the entry keeps its base checkpoint's own step default instead of borrowing that one.
    steps: Object.freeze({ min: 1, max: 50, default: 30 }),
    guidance: 7,
    sampler: 'euler_a',
    // The card's `instance_prompt`, and its own words: "No trigger keyword require". It is a prefix
    // the runtime prepends once, and a caller who already typed it is not given a second copy.
    promptPrefix: 'pixel art',
    // The card: "Works with 0.9 and 1.0", and 1.2 is the strength it recommends for the LCM recipe
    // above, which this entry does not use. So 1.0 is the multiplier stated here.
    loraMultiplier: 1,
  }),
  Object.freeze({
    id: 'flux-2dhd-pixel-art',
    label: '2DHD Pixel Art (FLUX + LoRA)',
    family: 'flux',
    focus: 'pixel-art',
    // The card states `license_name: flux-1-dev-non-commercial-license`, which is the base model's
    // non-commercial licence, so the field says so.
    license: 'FLUX.1 [dev] Non-Commercial License (NON-COMMERCIAL)',
    components: Object.freeze([
      Object.freeze({
        role: 'lora',
        file: 'flux_dev_2DHD_pixel_art.safetensors',
        source: 'https://huggingface.co/glif-loradex-trainer/AP123_flux_dev_2DHD_pixel_art/resolve/main/flux_dev_2DHD_pixel_art.safetensors',
        downloadBytes: 451202720,
        sha256: '5d31e317dc0b6a8d77fa39c7fa9b27b6cac771c904540e97801dd8b1c89f7a1c',
      }),
    ]),
    requires: Object.freeze(['flux1-dev-q4']),
    minRamBytes: 16000000000,
    ramBasis: 'estimate',
    cpuPractical: null,
    sizes: Object.freeze(['1024x1024', '768x1024', '1024x768']),
    defaultSize: '1024x1024',
    steps: Object.freeze({ min: 1, max: 50, default: 25 }),
    guidance: 1,
    sampler: 'euler',
    // The card's own trigger word.
    promptPrefix: 'totk style',
    // The card states no scale for this adapter, so the sd.cpp LoRA doc's example strength (1) is
    // what is stated here.
    loraMultiplier: 1,
  }),
  Object.freeze({
    id: 'flux1-dev-lora-logo-design',
    label: 'Logo Design (FLUX + LoRA)',
    family: 'flux',
    focus: 'brand',
    license: 'FLUX.1 [dev] Non-Commercial License (NON-COMMERCIAL)',
    components: Object.freeze([
      Object.freeze({
        role: 'lora',
        file: 'FLUX-dev-lora-Logo-Design.safetensors',
        source: 'https://huggingface.co/Shakker-Labs/FLUX.1-dev-LoRA-Logo-Design/resolve/main/FLUX-dev-lora-Logo-Design.safetensors',
        downloadBytes: 38404800,
        sha256: '53f44b6f4e4f9e20313ac7686190bd64292a872354ebd457c9480a6846c5051b',
      }),
    ]),
    requires: Object.freeze(['flux1-dev-q4']),
    minRamBytes: 16000000000,
    ramBasis: 'estimate',
    cpuPractical: null,
    sizes: Object.freeze(['1024x1024', '768x1024', '1024x768']),
    defaultSize: '1024x1024',
    steps: Object.freeze({ min: 1, max: 50, default: 25 }),
    guidance: 1,
    sampler: 'euler',
    // The card's own trigger words.
    promptPrefix: 'wablogo, logo, Minimalist',
    // The card: "The recommended scale is `0.8` in diffusers."
    loraMultiplier: 0.8,
  }),
  Object.freeze({
    id: 'z-image-turbo',
    label: 'Z-Image-Turbo (GGUF Q4_0)',
    family: 'z-image',
    focus: 'general',
    // All three publishers' cards state Apache-2.0 (the leejet GGUF, the Comfy-Org repack and the
    // unsloth text encoder), and the model's own card adds no restriction.
    license: 'Apache-2.0',
    components: Object.freeze([
      Object.freeze({
        role: 'diffusion',
        file: 'z_image_turbo-Q4_0.gguf',
        source: 'https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/main/z_image_turbo-Q4_0.gguf',
        downloadBytes: 3683370944,
        sha256: '2bc57986874c84f7ec6d02d9d7070a53b0029954a0e38a6e1342eb91095572f5',
      }),
      Object.freeze({
        role: 'vae',
        file: 'ae.safetensors',
        // sd.cpp's `z_image.md` names this VAE; the Comfy-Org repack publishes it as a separate file
        // under `split_files/vae/`. The tree API reports 335304388 bytes — S33's 335304384 was 4
        // bytes short, so the read figure is the one stated and the download's bound is honest.
        source: 'https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/vae/ae.safetensors',
        downloadBytes: 335304388,
        sha256: 'afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38',
      }),
      Object.freeze({
        role: 'llm',
        file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
        // The exact text-encoder file sd.cpp's `z_image.md` names in its Z-Image-Turbo example
        // (`--llm .../Qwen3-4B-Instruct-2507-Q4_K_M.gguf`), from the GGUF repack that adds none.
        source: 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
        downloadBytes: 2497281120,
        sha256: '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597',
      }),
    ]),
    requires: Object.freeze([]),
    // The model card: it "fits comfortably within 16G VRAM consumer devices"; sd.cpp runs it at 4 GB
    // of VRAM with offloading. This is the card's figure, and it is an estimate.
    minRamBytes: 16000000000,
    ramBasis: 'estimate',
    cpuPractical: null,
    // The card's own example is `height=1024, width=1024`; the sd.cpp example renders 512x1024.
    sizes: Object.freeze(['1024x1024', '512x1024', '1024x512']),
    defaultSize: '1024x1024',
    // The card's model table: Z-Image-Turbo runs 8 NFEs (the family's base variant runs 50).
    steps: Object.freeze({ min: 1, max: 50, default: 8 }),
    // The card says guidance must be 0 for the Turbo model, which is diffusers' spelling of "no
    // CFG"; sd.cpp's Z-Image-Turbo example spells the same thing `--cfg-scale 1.0`.
    guidance: 1,
    sampler: 'euler',
    promptPrefix: '',
    loraMultiplier: null,
  }),
]);

// ONE catalog lookup, so nothing outside this module walks the list itself.
function entryById(id, catalog) {
  if (typeof id !== 'string' || id === '') return null;
  const entries = Array.isArray(catalog) ? catalog : LOCAL_MODELS;
  for (const entry of entries) {
    if (entry !== null && typeof entry === 'object' && entry.id === id) return entry;
  }
  return null;
}

// One entry by id, or `null`. Nothing outside this list is a local model.
function localModel(id) {
  return entryById(id, LOCAL_MODELS);
}

// The components an entry OWNS (not the ones it reuses from a required entry): what install fetches
// and remove deletes. A malformed entry has none.
function componentsOf(entry) {
  return entry !== null && typeof entry === 'object' && Array.isArray(entry.components) ? entry.components : [];
}

function requiresOf(entry) {
  return entry !== null && typeof entry === 'object' && Array.isArray(entry.requires) ? entry.requires : [];
}

// The weights format of one component, read from its published file name. `null` for a name that is
// neither GGUF nor safetensors, which validation then refuses.
function formatOf(component) {
  if (component === null || typeof component !== 'object' || typeof component.file !== 'string') return null;
  if (component.file.endsWith('.gguf')) return 'gguf';
  if (component.file.endsWith('.safetensors')) return 'safetensors';
  return null;
}

// The formats an entry needs, deduped and in component order: `safetensors`, `gguf`, or
// `safetensors + gguf`. It is what a confirmation states instead of a single entry-level format.
function formatsOf(entry) {
  const seen = [];
  for (const component of componentsOf(entry)) {
    const format = formatOf(component);
    if (format !== null && !seen.includes(format)) seen.push(format);
  }
  return seen.join(' + ');
}

// The closure: every entry this one needs, its own requirements first and deepest first, ending with
// the entry itself. Order matters — install fetches in it and a personnel read expects the base
// before the adapter. A missing requirement and a cycle are validation's business, not this
// function's: here a name that does not resolve is skipped so a read never throws.
function closureOf(entry, catalog) {
  const entries = Array.isArray(catalog) ? catalog : LOCAL_MODELS;
  const ordered = [];
  const seen = new Set();
  const walk = (current) => {
    if (current === null || typeof current !== 'object' || typeof current.id !== 'string') return;
    if (seen.has(current.id)) return;
    seen.add(current.id);
    for (const requiredId of requiresOf(current)) walk(entryById(requiredId, entries));
    ordered.push(current);
  };
  walk(entry);
  return ordered;
}

// Every component the entry needs, its requirements' included, in closure order. `owner` is the
// entry whose `components` list states it, so a caller can tell a reused file from an owned one.
function filesOf(entry, catalog) {
  const files = [];
  for (const owner of closureOf(entry, catalog)) {
    for (const component of componentsOf(owner)) files.push({ owner, component });
  }
  return files;
}

// What an install would still fetch, given the file names already under the models root: the missing
// components of the entry's requirements first, then its own. A file that is already there is not
// fetched again, and it is a name, not a digest, that decides that — the digest was verified when
// this package wrote the file, and re-hashing gigabytes on every listing would make the panel slow
// for no gain.
function pendingOf(entry, catalog, present) {
  const have = present instanceof Set ? present : new Set();
  const files = filesOf(entry, catalog);
  const missing = files.filter((item) => !have.has(item.component.file));
  const own = missing.filter((item) => item.owner === entry);
  const requires = [];
  for (const requiredId of requiresOf(entry)) {
    const required = entryById(requiredId, catalog);
    if (required === null) continue;
    const requiredFiles = filesOf(required, catalog).filter((item) => !have.has(item.component.file));
    requires.push({
      id: required.id,
      label: required.label,
      installed: requiredFiles.length === 0,
      bytes: requiredFiles.reduce((sum, item) => sum + item.component.downloadBytes, 0),
    });
  }
  return {
    bytes: missing.reduce((sum, item) => sum + item.component.downloadBytes, 0),
    ownBytes: own.reduce((sum, item) => sum + item.component.downloadBytes, 0),
    totalBytes: files.reduce((sum, item) => sum + item.component.downloadBytes, 0),
    own,
    missing,
    requires,
  };
}

// The focus word a row shows: `pixel art`, `game assets`, `brand`, `general`.
function focusLabelOf(entry) {
  const focus = entry !== null && typeof entry === 'object' ? entry.focus : null;
  return Object.prototype.hasOwnProperty.call(FOCUS_LABELS, focus) ? FOCUS_LABELS[focus] : FOCUS_LABELS.general;
}

// Decimal bytes as a person reads them: `4.27 GB`, `4 GB`, `950 MB`. Sub-megabyte weights are not a
// figure this catalog states, so anything it cannot read is `unknown` rather than a guess.
function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return 'unknown';
  if (bytes >= GB) return `${trimZeros((bytes / GB).toFixed(2))} GB`;
  if (bytes >= 1000000) return `${trimZeros((bytes / 1000000).toFixed(1))} MB`;
  return `${bytes} B`;
}

function trimZeros(value) {
  return value.replace(/\.?0+$/, '');
}

// What a confirmation needs, as DATA and nothing more (S9, and T29's multi-file facts): the
// components it fetches and their bytes, the base it needs and whether that base is already there,
// the licence and the memory. `pending` is `pendingOf`'s answer when the caller already has it;
// without one, nothing is assumed present. `downloadBytes`/`downloadSize` keep their old meaning —
// what will be downloaded now — so a single-file entry reads exactly as it always did.
function confirmationData(entry, options) {
  if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string') return null;
  const settings = options !== null && typeof options === 'object' ? options : {};
  const pending = settings.pending !== undefined && settings.pending !== null
    ? settings.pending
    : pendingOf(entry, settings.catalog, settings.present);
  return {
    id: entry.id,
    label: entry.label,
    family: entry.family,
    focus: entry.focus,
    focusLabel: focusLabelOf(entry),
    license: entry.license,
    format: formatsOf(entry),
    components: componentsOf(entry).map((component) => ({
      role: component.role,
      file: component.file,
      source: component.source,
      format: formatOf(component),
      downloadBytes: component.downloadBytes,
      downloadSize: formatBytes(component.downloadBytes),
      sha256: component.sha256,
    })),
    requires: pending.requires.map((required) => ({
      id: required.id,
      label: required.label,
      installed: required.installed,
      bytes: required.bytes,
      size: formatBytes(required.bytes),
    })),
    // The components this install would fetch: the required entry's files first, then its own.
    pendingFiles: pending.missing.map((item) => ({
      role: item.component.role,
      file: item.component.file,
      bytes: item.component.downloadBytes,
      size: formatBytes(item.component.downloadBytes),
      ofEntry: item.owner.id,
    })),
    downloadBytes: pending.bytes,
    downloadSize: formatBytes(pending.bytes),
    totalBytes: pending.totalBytes,
    totalSize: formatBytes(pending.totalBytes),
    minRamBytes: entry.minRamBytes,
    minRamSize: formatBytes(entry.minRamBytes),
    ramBasis: entry.ramBasis,
    cpuPractical: entry.cpuPractical,
  };
}

// Load-time validation: the catalog is a build artefact, so a broken entry is a TypeError here and
// never a surprise while a person is installing. Every rule is one something downstream relies on —
// a unique id (the selection and the store), a resolvable and acyclic `requires` (install, remove and
// the panel), a component with a published size, digest, known role and plain unique file name (the
// store's name, the digest check and the binding's role), a known focus (the row) and a renderable
// size and step range (the runtime's validation).
function validateCatalog(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new TypeError('local catalog: the catalog must be a non-empty array of entries');
  }
  const ids = new Set();
  const files = new Set();
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') throw new TypeError('local catalog: every entry must be an object');
    const { id } = entry;
    if (typeof id !== 'string' || id.trim() === '') throw new TypeError('local catalog: every entry needs a nonblank id');
    if (ids.has(id)) throw new TypeError(`local catalog: ${id} is stated twice`);
    ids.add(id);
    if (!FOCUSES.includes(entry.focus)) throw new TypeError(`local catalog: ${id} states no known focus`);
    const components = componentsOf(entry);
    if (components.length === 0) throw new TypeError(`local catalog: ${id} states no components`);
    for (const component of components) {
      if (component === null || typeof component !== 'object') throw new TypeError(`local catalog: ${id} has a component that is not an object`);
      if (!ROLES.includes(component.role)) throw new TypeError(`local catalog: ${id} has a component with no known role`);
      if (typeof component.file !== 'string' || component.file.trim() === '') {
        throw new TypeError(`local catalog: ${id} has a component with no file name`);
      }
      // The file name is a name, not a path: the store writes it directly inside the models root and
      // resolves it through its own containment check, which a nested name would only ever refuse.
      if (component.file.includes('/') || component.file.includes('\\') || component.file === '.' || component.file === '..') {
        throw new TypeError(`local catalog: ${id} names a component that is not a plain file name`);
      }
      if (formatOf(component) === null) throw new TypeError(`local catalog: ${id} names a component in no readable format`);
      if (typeof component.source !== 'string' || !component.source.startsWith('https://')) {
        throw new TypeError(`local catalog: ${id} names a component with no https source`);
      }
      if (!Number.isInteger(component.downloadBytes) || component.downloadBytes <= 0) {
        throw new TypeError(`local catalog: ${id} states no byte count for a component`);
      }
      if (typeof component.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(component.sha256)) {
        throw new TypeError(`local catalog: ${id} states no sha256 for a component`);
      }
      if (files.has(component.file)) throw new TypeError(`local catalog: ${id} reuses another entry's file name`);
      files.add(component.file);
    }
    for (const requiredId of requiresOf(entry)) {
      if (requiredId === id) throw new TypeError(`local catalog: ${id} requires itself`);
      if (!entries.some((candidate) => candidate !== null && typeof candidate === 'object' && candidate.id === requiredId)) {
        throw new TypeError(`local catalog: ${id} requires an entry that does not exist`);
      }
    }
  }
  // A cycle is checked last, once every id resolves: requiring yourself directly is already refused
  // above, and this is the indirect form.
  for (const entry of entries) {
    const seen = new Set();
    const walk = (current, path) => {
      for (const requiredId of requiresOf(current)) {
        if (requiredId === entry.id) throw new TypeError(`local catalog: ${entry.id} requires itself through ${[...path, requiredId].join(' -> ')}`);
        if (seen.has(requiredId)) continue;
        seen.add(requiredId);
        walk(entryById(requiredId, entries), [...path, requiredId]);
      }
    };
    walk(entry, [entry.id]);
  }
  return entries;
}

validateCatalog(LOCAL_MODELS);

module.exports = {
  FOCUSES,
  LOCAL_MODELS,
  ROLES,
  closureOf,
  componentsOf,
  confirmationData,
  filesOf,
  focusLabelOf,
  formatBytes,
  formatOf,
  formatsOf,
  localModel,
  pendingOf,
  requiresOf,
  validateCatalog,
};
