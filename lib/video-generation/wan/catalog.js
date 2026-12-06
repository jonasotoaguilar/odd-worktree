'use strict';
// T5 (S9, S10 — video-providers-local): the closed pool of local Wan video models.
//
// What this module is: DATA plus pure helpers, and nothing else. It reads no file, reaches no
// network and asks no question. S9 fixes the pool by measurement, so every file an install is
// allowed to fetch is named here, and every row states the four things a confirmation owes and a
// digest check needs:
//
// - `bytes` is the EXACT byte length of that file, as the publisher's own tree reports it. It is
//   never a rounded figure, because `./download.js` bounds a transfer by it and `./store.js`
//   requires the file on disk to match it exactly.
// - `sha256` is that file's SHA-256, lowercase hex, and `digestSource` says WHERE it came from: every
//   row here is `'published'`, because Hugging Face states the SHA-256 of an LFS object as its `lfs`
//   oid. No row in this pool is a digest measured by this project, so nothing here is ever described
//   as ours.
// - `licence` is the licence the file ships under. All nine files are Apache-2.0, read from each
//   model card on 2026-12-06 and DECLARED there; none of the repositories is gated. That is a
//   declaration this catalog repeats, not an audit this project performed.
// - `url` is built from the row's own `repo` and `path` on the publisher's host, and `redirectHosts`
//   are the EXACT hostnames that URL may redirect to — never a wildcard, never more than the two
//   hops `piper/download.js` follows.
//
// THE THREE COMPONENTS OF AN ENTRY (S9): the diffusion model, the umt5 text encoder, and the VAE.
// A file is named ONCE here and every entry that needs it names that same row, so the encoder and
// the VAE are one file on disk however many entries use them (`./store.js` keeps them once, and
// `downloadBytesOf` counts a shared row once).
//
// THE SIZES ARE ESTIMATES OF WHAT A GENERATION NEEDS, and `memoryNote` says so on every entry: the
// figure it states is a LOWER BOUND — the sum of the entry's three files — not a measurement of the
// memory a generation really takes. Nothing here claims otherwise.

const { WorkspaceError } = require('../errors.js');

const HUB_BASE = 'https://huggingface.co';
const HUB_HOST = 'huggingface.co';
// The one licence this pool ships under, and how the confirmation describes where it was read.
const LICENCE = 'Apache-2.0';
const LICENCE_SOURCE = 'declared on each model card';
const PUBLISHED = 'published';

// The exact hostnames a Hugging Face file may redirect to: the `lfsDomains` and `cdnDomains` of the
// Hub's own published `.well-known/meta.json` — the `lfsDomains` list `piper/catalog.js` already
// pins for a voice and the wider pair `lib/image-generation/local/download.js` pins for a model.
// They are copied here rather than fetched, so a download never asks the network what it may reach.
// The bare `s3.<region>.amazonaws.com` LFS buckets of that document are NOT here: those hostnames are
// shared by every AWS customer, so they are not a host this package can claim as the publisher's.
const HUB_ASSET_HOSTS = Object.freeze([
  // cdnDomains
  'aws.cdn.hf.co',
  'us.aws.cdn.hf.co',
  'us-east-1.aws.cdn.hf.co',
  'us-west-2.aws.cdn.hf.co',
  'eu-west-3.aws.cdn.hf.co',
  'ap-southeast-1.aws.cdn.hf.co',
  'us.gcp.cdn.hf.co',
  'us-east1.us.gcp.cdn.hf.co',
  'us-central1.us.gcp.cdn.hf.co',
  'us-west4.us.gcp.cdn.hf.co',
  'europe-west4.us.gcp.cdn.hf.co',
  'asia-southeast1.us.gcp.cdn.hf.co',
  // lfsDomains, the hosts that serve the objects themselves
  'cdn-lfs.hf.co',
  'cdn-lfs-us-1.hf.co',
  'cdn-lfs-eu-1.hf.co',
  'transfer.xethub.hf.co',
  'transfer.xethub-eu.hf.co',
]);

// The free space an install of `bytes` needs: the bytes still to download plus five percent. One
// rule, read by `./download.js` when it refuses and by `./confirmation.js` when it states the need.
const FREE_HEADROOM = 1.05;

// ONE fixed sentence per refusal. Nothing from a path, a URL or the file system is formatted in.
const MESSAGES = Object.freeze({
  entry_unknown: 'The Wan pool has no entry with that id.',
  entry_invalid: 'Refused: a Wan pool entry is incomplete, so nothing was downloaded.',
});

// This module's own name for a refused lookup, so a caller can tell it from a transport or a store
// failure by `name` while all remain the ONE refusal type of this slice.
class CatalogError extends WorkspaceError {
  constructor(code) {
    super(code, MESSAGES[code] ?? MESSAGES.entry_invalid);
    this.name = 'CatalogError';
  }
}

function fail(code) {
  throw new CatalogError(code);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// --- formatting -------------------------------------------------------------------------------
//
// The two figures a confirmation and a refusal state. A file size is decimal (`3.43 GB`, the figure
// S9's table states); free disk is binary with one decimal (`12.6 GiB`), the unit a person reads on
// their own volume.

const GB = 1e9;
const MB = 1e6;
const KB = 1e3;
const GIB = 1024 ** 3;

function trimZeros(value) {
  return value.replace(/\.?0+$/, '');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown';
  if (bytes === 0) return '0 B';
  if (bytes >= GB) return `${trimZeros((bytes / GB).toFixed(2))} GB`;
  if (bytes >= MB) return `${trimZeros((bytes / MB).toFixed(2))} MB`;
  if (bytes >= KB) return `${trimZeros((bytes / KB).toFixed(1))} kB`;
  return `${bytes} B`;
}

function formatGib(bytes) {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  return (value / GIB).toFixed(1);
}

function requiredFreeBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.ceil(bytes * FREE_HEADROOM);
}

// --- the components -----------------------------------------------------------------------------

// One file of the pool: its identity, where it comes from, and the facts a digest check needs. `file`
// is the name it is stored under, read from its own path — the two are the same name on every row.
function component(id, repo, filePath, bytes, sha256) {
  return Object.freeze({
    id,
    file: filePath.slice(filePath.lastIndexOf('/') + 1),
    repo,
    path: filePath,
    url: `${HUB_BASE}/${repo}/resolve/main/${filePath}`,
    bytes,
    sha256,
    licence: LICENCE,
    digestSource: PUBLISHED,
    host: HUB_HOST,
    redirectHosts: HUB_ASSET_HOSTS,
  });
}

// The nine files of S9, measured from the Hub's tree API on 2026-12-06 (sizes and the published
// sha256 are each file's own `lfs` fields).
const COMPONENTS = Object.freeze({
  'wan21-t2v-1.3b-q4_k_m': component(
    'wan21-t2v-1.3b-q4_k_m',
    'calcuis/wan-1.3b-gguf',
    'wan2.1_t2v_1.3b-q4_k_m.gguf',
    1034031328,
    'f3c1a3fb984d49d3963cc4a93d4f5103deef5909eb5e948513fb6c6d582a350e',
  ),
  'wan22-ti2v-5b-q3_k_s': component(
    'wan22-ti2v-5b-q3_k_s',
    'QuantStack/Wan2.2-TI2V-5B-GGUF',
    'Wan2.2-TI2V-5B-Q3_K_S.gguf',
    2294755680,
    '2cc11c77652b47de2c5e47a3631fa09963404772879fdc006903abf6b2460e21',
  ),
  'wan22-ti2v-5b-q4_k_m': component(
    'wan22-ti2v-5b-q4_k_m',
    'QuantStack/Wan2.2-TI2V-5B-GGUF',
    'Wan2.2-TI2V-5B-Q4_K_M.gguf',
    3433116000,
    '95b19697b7f98e65b0a543640e9ca7b4dfec32e2a6e3731e8e10708be52655e2',
  ),
  'wan22-ti2v-5b-q8_0': component(
    'wan22-ti2v-5b-q8_0',
    'QuantStack/Wan2.2-TI2V-5B-GGUF',
    'Wan2.2-TI2V-5B-Q8_0.gguf',
    5400179040,
    '57bece983817ab2f957546683bb670f13be7d99022d45674840cd999a050ea8f',
  ),
  'umt5-xxl-q3_k_s': component(
    'umt5-xxl-q3_k_s',
    'city96/umt5-xxl-encoder-gguf',
    'umt5-xxl-encoder-Q3_K_S.gguf',
    2858489696,
    'f64f8d6dc4d8a24276df69d0ccea789aae686f7417950a41e6568c30cb478a5c',
  ),
  'umt5-xxl-q4_k_m': component(
    'umt5-xxl-q4_k_m',
    'city96/umt5-xxl-encoder-gguf',
    'umt5-xxl-encoder-Q4_K_M.gguf',
    3655145312,
    '17cf97a5bbbc60a646d6105b832b6f657ce904a8a1ad970e4b59df0c67584a40',
  ),
  'umt5-xxl-q8_0': component(
    'umt5-xxl-q8_0',
    'city96/umt5-xxl-encoder-gguf',
    'umt5-xxl-encoder-Q8_0.gguf',
    6043068256,
    '2521d4de0bf9e1cc6549866463ceae85e4ec3239bc6063f7488810be39033bbc',
  ),
  'wan22-vae': component(
    'wan22-vae',
    'Comfy-Org/Wan_2.2_ComfyUI_Repackaged',
    'split_files/vae/wan2.2_vae.safetensors',
    1409400960,
    'e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156',
  ),
  'wan21-vae': component(
    'wan21-vae',
    'Comfy-Org/Wan_2.1_ComfyUI_repackaged',
    'split_files/vae/wan_2.1_vae.safetensors',
    253815318,
    '2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b',
  ),
});

// --- the entries --------------------------------------------------------------------------------

// The bytes of a component set, a shared component counted once. This is the rule `./store.js`
// keeps on disk: one file, however many entries name it.
function totalBytesOf(components) {
  const seen = new Set();
  let total = 0;
  for (const row of components) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    total += row.bytes;
  }
  return total;
}

// The one sentence an entry says about memory: a LOWER BOUND worked out from the file sizes, and not
// a measured need. Nothing here promises what a generation really takes.
function memoryNoteOf(components) {
  return `Estimate only, not measured: the memory a generation needs is at least the sum of the three files, ${formatBytes(totalBytesOf(components))}.`;
}

// T7 (S11): the frame rate the pool entry generates at, as a field of the entry itself because
// `generate.js` converts `seconds` with it and records it as the clip's rate. UNVERIFIED as of
// 2026-12-06: the upstream Wan documentation states 16 fps for one family and 24 for another, and
// the binding's own document has not been read to confirm which number applies to each GGUF here.
// 24 is used for the three 5B entries and 16 for the light 1.3B one; a measured run is what settles
// it, and until then this field is an expectation and says so.
// One entry: its id, the tasks it supports, its three components in catalog order, the note about
// memory, whether the picker starts from it, and the frame rate it generates at.
function entry(id, tasks, componentIds, recommended, fps) {
  const components = Object.freeze(componentIds.map((componentId) => COMPONENTS[componentId]));
  return Object.freeze({
    id,
    tasks: Object.freeze(tasks),
    components,
    memoryNote: memoryNoteOf(components),
    recommended: recommended === true,
    fps,
  });
}

const POOL = Object.freeze([
  entry('wan21-t2v-1.3b-q4', ['text'], ['wan21-t2v-1.3b-q4_k_m', 'umt5-xxl-q4_k_m', 'wan21-vae'], false, 16),
  entry('wan22-ti2v-5b-q3', ['text', 'image'], ['wan22-ti2v-5b-q3_k_s', 'umt5-xxl-q3_k_s', 'wan22-vae'], false, 24),
  entry('wan22-ti2v-5b-q4', ['text', 'image'], ['wan22-ti2v-5b-q4_k_m', 'umt5-xxl-q4_k_m', 'wan22-vae'], true, 24),
  entry('wan22-ti2v-5b-q8', ['text', 'image'], ['wan22-ti2v-5b-q8_0', 'umt5-xxl-q8_0', 'wan22-vae'], false, 24),
]);

// --- rows ---------------------------------------------------------------------------------------

function isHttpsUrl(value) {
  if (typeof value !== 'string' || value === '') return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

// One component row is usable only when it states everything a transfer and a digest check read.
function isCompleteComponent(row) {
  return isPlainObject(row)
    && typeof row.id === 'string' && row.id !== ''
    && typeof row.file === 'string' && row.file !== ''
    && Number.isSafeInteger(row.bytes) && row.bytes > 0
    && typeof row.sha256 === 'string' && /^[0-9a-f]{64}$/.test(row.sha256)
    && isHttpsUrl(row.url)
    && typeof row.host === 'string' && row.host !== '';
}

// One entry by id, or the entry itself when it already is one. Nothing outside this pool is ever
// fetched, and an object that is not an entry is refused rather than guessed at.
function entryOf(value) {
  if (typeof value === 'string' && value !== '') {
    for (const row of POOL) {
      if (row.id === value) return row;
    }
    return fail('entry_unknown');
  }
  if (isPlainObject(value) && Array.isArray(value.components)) return value;
  return fail('entry_invalid');
}

// The components of an entry, in the order it names them.
function componentsOf(value) {
  const rows = entryOf(value).components;
  if (rows.length === 0 || !rows.every(isCompleteComponent)) return fail('entry_invalid');
  return rows;
}

// The bytes an install of this entry still owes an empty disk: its own files, a shared one counted
// once.
function downloadBytesOf(value) {
  return totalBytesOf(componentsOf(value));
}

// The other entries of the pool that name at least one of this entry's components, with the files
// they share: the encoder and the VAE are stored once because these are the entries that read them.
function sharedWith(value) {
  const entryRow = entryOf(value);
  const mine = new Set(componentsOf(entryRow).map((row) => row.id));
  const shared = [];
  for (const other of POOL) {
    if (other.id === entryRow.id) continue;
    const files = componentsOf(other).filter((row) => mine.has(row.id)).map((row) => row.id);
    if (files.length > 0) shared.push({ id: other.id, components: files });
  }
  return shared;
}

module.exports = {
  COMPONENTS,
  HUB_HOST,
  LICENCE,
  LICENCE_SOURCE,
  MESSAGES,
  POOL,
  CatalogError,
  componentsOf,
  downloadBytesOf,
  entryOf,
  formatBytes,
  formatGib,
  requiredFreeBytes,
  sharedWith,
  totalBytesOf,
};
