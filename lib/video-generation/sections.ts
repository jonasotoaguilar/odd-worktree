'use strict';
// T10 (S8, S13 — video-generation): the CLOSED catalog of configuration sections and options.
//
// `/video-generation` lists exactly these four sections, in this order: `video` (where the moving
// pixels come from), `tts` (the narration), `music` and `engine` (the renderer). Each section holds
// its options in a fixed order, and every option is one of two kinds:
// - `kind: 'local'` — installed on this machine; a `service` key would name a credential it does
//   not have, so a local option never carries one;
// - `kind: 'api'` — reached through the API of `service`, whose key Pi holds (S11).
//
// One local option needs neither an install nor a key: the cut-aligned synthesizer (`synth`), which
// is `alwaysReady`. That is the only always-ready fact the catalog states, because every other
// local option has a binary to install and every API option has a key to configure.
//
// The catalog is FROZEN all the way down, and this module exports lookups only: there is no
// `registerSection`, no `addOption` and no mutable map, so no later task can widen what the command
// offers. `SECTIONS` is the data a renderer walks; `sectionIds`, `optionsOf` and `isOption` are the
// lookups every other module uses instead of hard-coding a name.
//
// `optionsOf` refuses a section outside the catalog with one fixed sentence; `isOption` answers a
// boolean for a (section, option id) pair and is the only place that decides whether a stored value
// belongs to the section it was stored under.

const { WorkspaceError } = require('./errors.ts');
const wanCatalog = require('./wan/catalog.ts');

const MESSAGES = Object.freeze({
  section_invalid: 'A video generation section is one of video, tts, music and engine.',
});

function local(id, label) {
  return Object.freeze({ id, label, kind: 'local' });
}

function api(id, label, service) {
  return Object.freeze({ id, label, kind: 'api', service });
}

// T6 (S9, L8): the four pool entries are four options of the `video` section, in pool order, each
// with the entry id as its option id — so the stored value names the model and a person choosing a
// row is choosing the model, with no new settings key and no second picker. The label names the
// family and the quantization, which is what tells two rows of the same family apart.
const WAN_LABELS = Object.freeze({
  'wan21-t2v-1.3b-q4': 'Wan 2.1 1.3B · Q4_K_M',
  'wan22-ti2v-5b-q3': 'Wan 2.2 5B · Q3_K_S',
  'wan22-ti2v-5b-q4': 'Wan 2.2 5B · Q4_K_M',
  'wan22-ti2v-5b-q8': 'Wan 2.2 5B · Q8_0',
});

function wanOption(entry) {
  return local(entry.id, WAN_LABELS[entry.id]);
}

const SECTIONS = Object.freeze([
  Object.freeze({
    id: 'video',
    label: 'Video',
    options: Object.freeze([
      api('pexels', 'Pexels', 'pexels'),
      api('pixabay', 'Pixabay', 'pixabay'),
      ...wanCatalog.POOL.map(wanOption),
    ]),
  }),
  Object.freeze({
    id: 'tts',
    label: 'Text to speech',
    options: Object.freeze([
      local('piper', 'Piper'),
      api('azure', 'Azure', 'azure'),
      api('elevenlabs', 'ElevenLabs', 'elevenlabs'),
      api('google', 'Google', 'google'),
    ]),
  }),
  Object.freeze({
    id: 'music',
    label: 'Music',
    options: Object.freeze([
      api('freesound', 'Freesound', 'freesound'),
      // Local synthesis: a chord and an accent on every cut, with no binary and no key.
      Object.freeze({ id: 'synth', label: 'Local synth', kind: 'local', alwaysReady: true }),
    ]),
  }),
  Object.freeze({
    id: 'engine',
    label: 'Engine',
    options: Object.freeze([
      local('ffmpeg', 'ffmpeg'),
      local('hyperframes', 'HyperFrames'),
    ]),
  }),
]);

const sectionIds = Object.freeze(SECTIONS.map((section) => section.id));

function findSection(sectionId) {
  return SECTIONS.find((section) => section.id === sectionId);
}

// The options of one section, in catalog order. The returned array is the frozen catalog entry, so
// a caller can walk it but cannot add to it.
function optionsOf(sectionId) {
  const section = findSection(sectionId);
  if (!section) throw new WorkspaceError('section_invalid', MESSAGES.section_invalid);
  return section.options;
}

// Whether `optionId` is an option OF `sectionId`. A value stored under one section is never an
// option of another, and an unknown section answers false instead of throwing: this is a lookup.
function isOption(sectionId, optionId) {
  const section = findSection(sectionId);
  if (!section) return false;
  return section.options.some((option) => option.id === optionId);
}

module.exports = {
  SECTIONS,
  isOption,
  optionsOf,
  sectionIds,
};
