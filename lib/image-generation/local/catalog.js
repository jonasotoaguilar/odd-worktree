'use strict';
// image-generation T13 (S9, S12): the curated local model catalog.
//
// What this module is: DATA plus pure helpers, and nothing else. S9 offers a selected list of local
// models beside the external providers, and it owes every one of them its identity, download size,
// requirement and license BEFORE anything is downloaded; S12 says the one in-process runtime reads
// GGUF and safetensors directly, so the catalog ships model IDENTITIES and sizes, never converted
// weights. No module here reads a file, reaches the network or asks a question.
//
// Where the figures come from, and what each one means:
// - `source` is the published weights file, at the URL that serves it.
// - `downloadBytes` is the published file's EXACT byte length, taken from the publisher's own
//   metadata — the `size` the Hugging Face tree API reports for that file — and NOT a measurement of
//   ours and NOT a figure rounded to a gigabyte. It is what S9's confirmation shows and what
//   `./download.js` bounds the transfer by, so a rounded figure is not good enough: it can be far
//   enough off to refuse a real download (this catalog once said 2.57 GB for SD-Turbo's 5.21 GB
//   file, and that entry would have refused the real one outright).
// - `minRamBytes` is the memory the runtime is expected to need to run that model on CPU, and
//   `ramBasis` says what that figure is worth: every entry here is `'estimate'`, taken from the
//   runtime's published requirement, and NOTHING in this package measured a minimum. The command
//   layer shows the figure and can say "estimated"; no sentence may call it a measured minimum.
// - `cpuPractical` says whether CPU generation is practical WITHOUT a GPU, and only a measured or
//   published figure backs a `true` or a `false` here. `null` means the figure is UNKNOWN: SD-Turbo,
//   SDXL and both FLUX GGUF entries have no per-image CPU figure this package can point to, so they
//   are marked rather than guessed, and only SD 1.5 carries a measurement (about 9.3 s/iteration at
//   512x512 on an i5-12400, so 30 steps is ~280 s per image).
// - `license` is the license the weights ship under, and the ONLY place a person learns whether the
//   model may be used commercially: a non-commercial license says `NON-COMMERCIAL` there, and the
//   confirmation S9 asks for is where it is read.
// - `sha256` is the weights file's own lowercase hex SHA-256 — the `lfs.oid` the publisher reports
//   for that same file — and EVERY entry here states one, so `./store.js` decides a shipped install
//   on the digest and the size window is never a shipped model's only guard. An entry that states
//   none is checked by its size alone; that path stays, but it is no longer how a shipped model is
//   accepted, and no digest is ever written here to fill the field.
// - `sizes` and `steps` are what that model can RENDER (T14, S12): the sizes its own family was
//   trained at, and the step range its own model card recommends, so a refusal can name what the
//   model accepts instead of echoing the value it refused. `defaultSize` and `steps.default` are
//   what a call that names neither gets; nothing here rounds, clamps or falls back to another
//   family's figure.
//
// The list is curated and ordered: general-purpose models first, the ones that need the most from
// the machine last. Ids are stable because they name the installed file and the choice a person
// makes; `sd15` does not mean "the fifteenth entry".

const GB = 1000000000;

const LOCAL_MODELS = Object.freeze([
  Object.freeze({
    id: 'sd15',
    label: 'Stable Diffusion 1.5',
    family: 'stable-diffusion',
    license: 'CreativeML OpenRAIL-M',
    format: 'safetensors',
    downloadBytes: 4265146304,
    sha256: '6ce0161689b3853acaa03779ec93eafe75a02f4ced659bee03f50797806fa2fa',
    minRamBytes: 4000000000,
    ramBasis: 'estimate',
    // The one measured CPU figure in this catalog: ~9.3 s/iteration at 512x512 on an i5-12400.
    cpuPractical: true,
    // SD 1.5 renders at 512, and its measured figure is 30 steps at that size.
    sizes: Object.freeze(['512x512', '512x768', '768x512']),
    defaultSize: '512x512',
    steps: Object.freeze({ min: 1, max: 50, default: 30 }),
    source: 'https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5/resolve/main/v1-5-pruned-emaonly.safetensors',
  }),
  Object.freeze({
    id: 'sd-turbo',
    label: 'SD-Turbo',
    family: 'stable-diffusion',
    // Stability AI ships SD-Turbo under its non-commercial research community license, so the
    // license field says so: a permissive label here would be a claim the weights do not carry.
    license: 'Stability AI Non-Commercial Research Community License (NON-COMMERCIAL)',
    format: 'safetensors',
    downloadBytes: 5214561328,
    sha256: '3f067a1b943cf162f2b8f8588f6cf5824bd5b4c7d1d88d87164b9ca123616549',
    minRamBytes: 4000000000,
    ramBasis: 'estimate',
    // No measured or published per-image CPU figure exists for SD-Turbo, so this is not claimed.
    cpuPractical: null,
    // A distilled model: its own card recommends 1-4 steps, never the base model's 30.
    sizes: Object.freeze(['512x512', '512x768', '768x512']),
    defaultSize: '512x512',
    steps: Object.freeze({ min: 1, max: 4, default: 4 }),
    source: 'https://huggingface.co/stabilityai/sd-turbo/resolve/main/sd_turbo.safetensors',
  }),
  Object.freeze({
    id: 'sdxl-base-1.0',
    label: 'SDXL Base 1.0',
    family: 'stable-diffusion-xl',
    license: 'CreativeML OpenRAIL++-M',
    format: 'safetensors',
    downloadBytes: 6938078334,
    sha256: '31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b',
    minRamBytes: 8000000000,
    ramBasis: 'estimate',
    // No measured or published per-image CPU figure exists for SDXL either, so neither is claimed.
    cpuPractical: null,
    // SDXL's own training resolution is 1024, with the two portrait/landscape neighbours it lists.
    sizes: Object.freeze(['1024x1024', '896x1152', '1152x896']),
    defaultSize: '1024x1024',
    steps: Object.freeze({ min: 1, max: 50, default: 30 }),
    source: 'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/main/sd_xl_base_1.0.safetensors',
  }),
  Object.freeze({
    id: 'flux1-schnell-q4',
    label: 'FLUX.1 schnell (GGUF Q4_K_S)',
    family: 'flux',
    license: 'Apache-2.0',
    format: 'gguf',
    downloadBytes: 6783943712,
    sha256: '4fd16477b3a5296d0cf722c4b92a9fd7f30d09ac7495826e4465d8de9c9fd973',
    minRamBytes: 16000000000,
    ramBasis: 'estimate',
    cpuPractical: null,
    // The FLUX family renders at 1024, and the schnell variant is the 1-4 step one.
    sizes: Object.freeze(['1024x1024', '768x1024', '1024x768']),
    defaultSize: '1024x1024',
    steps: Object.freeze({ min: 1, max: 4, default: 4 }),
    source: 'https://huggingface.co/city96/FLUX.1-schnell-gguf/resolve/main/flux1-schnell-Q4_K_S.gguf',
  }),
  Object.freeze({
    id: 'flux1-dev-q4',
    label: 'FLUX.1 dev (GGUF Q4_K_S)',
    family: 'flux',
    license: 'FLUX.1 [dev] Non-Commercial License (NON-COMMERCIAL)',
    format: 'gguf',
    downloadBytes: 6805988640,
    sha256: '75bb19459b5240c9f373b5af527584af15b675867fa142efadf7478d6abbf62b',
    minRamBytes: 16000000000,
    ramBasis: 'estimate',
    cpuPractical: null,
    // The dev variant is the guided one: its own card recommends 20-28 steps, so 25 is the default.
    sizes: Object.freeze(['1024x1024', '768x1024', '1024x768']),
    defaultSize: '1024x1024',
    steps: Object.freeze({ min: 1, max: 50, default: 25 }),
    source: 'https://huggingface.co/city96/FLUX.1-dev-gguf/resolve/main/flux1-dev-Q4_K_S.gguf',
  }),
]);

// One entry by id, or `null`. Nothing outside this list is a local model.
function localModel(id) {
  if (typeof id !== 'string' || id === '') return null;
  for (const entry of LOCAL_MODELS) {
    if (entry.id === id) return entry;
  }
  return null;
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

// What a confirmation needs, as DATA and nothing more (S9): the command layer owns the question and
// the answer, and this module never asks one. `null` for anything that is not a catalog entry.
function confirmationData(entry) {
  if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string') return null;
  return {
    id: entry.id,
    label: entry.label,
    family: entry.family,
    license: entry.license,
    format: entry.format,
    source: entry.source,
    downloadBytes: entry.downloadBytes,
    downloadSize: formatBytes(entry.downloadBytes),
    minRamBytes: entry.minRamBytes,
    minRamSize: formatBytes(entry.minRamBytes),
    ramBasis: entry.ramBasis,
    cpuPractical: entry.cpuPractical,
  };
}

module.exports = {
  LOCAL_MODELS,
  confirmationData,
  formatBytes,
  localModel,
};
