'use strict';
// T10 (S8, S13 — video-generation): the effective option of a section, and `preflight`.
//
// `effectiveOption` is the one shared resolution every tool uses: the option STORED for the section
// (project over global, already merged by `settings.readVideoSettings`) or `undefined`. A stored
// value that is not an option of that section counts as no choice at all, because a settings
// document is not a place to guess at.
//
// `preflight` is the check the skill and both tools run before any work (S13). Readiness is
// INJECTED as `probe(optionId)`, which answers `ready`, `no key`, `not installed` or
// `unconfigured`, so this module needs no host, no binary, no key and no network of its own, and a
// test needs none either. The rules:
// - A STORED choice that is not ready is NEVER replaced by another option. The section reports that
//   option, its observed state and one remedy sentence naming the section, the option and
//   `/video-generation`; a missing key is therefore never a silent downgrade.
// - With NO stored choice, the FIRST ready option in catalog order becomes the choice AND is
//   written as the GLOBAL default through `writeDefault`, exactly once per section, and only when
//   something is ready. `writeDefault` receives the very argument `settings.writeVideoSetting`
//   takes — `{ document: 'global', key: sectionId, value: optionId }` — so a caller passes
//   `(entry) => writeVideoSetting({ ...entry, ctx, env })` and cannot widen the write to another
//   document. Without a `writeDefault`, the choice is reported and nothing is written.
// - With no stored choice and nothing ready, nothing is written, `option` is null and the state is
//   `unconfigured`.
// - `ok` is false when ANY asked section is not ready. `sections` defaults to all four and answers
//   the asked subset in CATALOG order, so a caller's ordering never reaches a report.
//
// The `alwaysReady` catalog option (the local music synthesizer) is ready without being probed: it
// installs nothing and holds no key, so asking a probe about it could only invent a state.
//
// `preflight` reads state only. It touches no network, installs nothing and writes nothing except
// that first-run global default; a failing write rejects rather than being reported as ready.

const { WorkspaceError } = require('./errors.ts');
const { isOption, optionsOf, sectionIds } = require('./sections.ts');

const MESSAGES = Object.freeze({
  section_invalid: 'A video generation section is one of video, tts, music and engine.',
  sections_invalid: 'The sections to check must be a list of video generation sections.',
  probe_invalid: 'A readiness check must be a function that answers the state of one option.',
  stored_not_ready: (section, option) =>
    `The ${section} section is set to ${option}, which is not ready; configure it with /video-generation.`,
  unconfigured: (section) => `The ${section} section has no ready option; configure one with /video-generation.`,
});

function refuse(code) {
  throw new WorkspaceError(code, MESSAGES[code]);
}

// The stored option id of one section, or undefined. `settings` is the block a caller already read
// (`settings.readVideoSettings`), so this function never opens a document itself.
function effectiveOption(section, { settings }: { settings?: any } = {}) {
  optionsOf(section);
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) return undefined;
  const stored = settings[section];
  return isOption(section, stored) ? stored : undefined;
}

// The asked sections, deduplicated and in catalog order. `undefined`/`null` means all four.
function askedSections(sections) {
  if (sections === undefined || sections === null) return sectionIds;
  if (!Array.isArray(sections)) refuse('sections_invalid');
  for (const section of sections) {
    if (!sectionIds.includes(section)) refuse('section_invalid');
  }
  return sectionIds.filter((section) => sections.includes(section));
}

// The probe may answer a state or a promise of one (the real readiness probe is asynchronous).
async function stateOf(option, probe) {
  if (option.alwaysReady === true) return 'ready';
  return await probe(option.id);
}

// The first option of a section, in catalog order, that is ready; later options are never asked.
async function firstReady(section, probe) {
  for (const option of optionsOf(section)) {
    if ((await stateOf(option, probe)) === 'ready') return option;
  }
  return undefined;
}

// `preflight({ sections, settings, probe, writeDefault })` — see the header for the rules.
async function preflight({ sections, settings, probe, writeDefault }: { sections?: any; settings?: any; probe?: (...args: any[]) => any; writeDefault?: (...args: any[]) => any } = {}) {
  const asked = askedSections(sections);
  if (typeof probe !== 'function') refuse('probe_invalid');

  const report = [];
  let ok = true;
  for (const section of asked) {
    const chosen = effectiveOption(section, { settings });

    if (chosen !== undefined) {
      const state = await stateOf(optionsOf(section).find((option) => option.id === chosen), probe);
      const ready = state === 'ready';
      if (!ready) ok = false;
      report.push({
        section,
        option: chosen,
        state,
        remedy: ready ? null : MESSAGES.stored_not_ready(section, chosen),
      });
      continue;
    }

    const ready = await firstReady(section, probe);
    if (!ready) {
      ok = false;
      report.push({ section, option: null, state: 'unconfigured', remedy: MESSAGES.unconfigured(section) });
      continue;
    }
    if (typeof writeDefault === 'function') {
      await writeDefault({ document: 'global', key: section, value: ready.id });
    }
    report.push({ section, option: ready.id, state: 'ready', remedy: null });
  }
  return { ok, sections: report };
}

module.exports = {
  effectiveOption,
  preflight,
};
