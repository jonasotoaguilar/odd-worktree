'use strict';
// T31 (S31a — image-generation): TWO stored scopes and the ONE provider a call uses.
// `image_generate` has no `model` parameter any more, so which provider (and which of its models) a
// call uses is decided here, once per call, from Pi's own local readiness reads.
//
// `d` writes the GLOBAL document and `s` the PROJECT one, and the project value wins. The rule is,
// in this order:
//   1. the stored PROJECT provider, while it is still ready (external) or still installed (local);
//   2. the stored GLOBAL provider, under the same condition;
//   3. otherwise the first READY external provider in roster order — `codex` first, then `openai`,
//      `google`, `openrouter`;
//   4. otherwise the first INSTALLED local model, and only when the local runtime binding is present;
//   5. otherwise nothing, and the tool refuses with the sentence that names no configured provider.
// A provider that becomes ready LATER never takes over a stored one: step 3 only runs when neither
// stored value is usable. Steps 3 and 4 answer `scope: 'resolved'`; step 5 answers `'none'`.
//
// `writeTo` is where the caller persists a REPLACEMENT: the document whose value was not usable
// (project replaced -> project, global replaced -> global), and `global` when nothing was stored, so
// the resolved choice stays put until it stops being ready. Nothing is written when `writeTo` is
// `""` — that is what keeps a call from rewriting the document on every invocation.
//
// `resolveSelection` is pure over the readiness of each external provider and the installed local
// models: it reads no registry, no credential, no file and no clock, so a suite proves every branch
// without a host. `externalReadiness` and `canSelect` are the two reads that turn Pi's registry into
// that input, and they are local only — `getProviderAuthStatus`, never `getProviderAuth`.
//
// `canSelect` is the check S18's `d` (and T31's `s`) uses: ok, or the one fixed sentence saying that
// entry cannot be the image provider, built from the entry's LABEL and never from anything a caller
// typed.
//
// S4's metadata read (`reportedEfforts`) lives here as well, because it is Pi's own model metadata
// read locally, and it is the ONE read `/image-generation` and `image_generate` share.

const providers = require('./providers/index.js');
const settings = require('./settings.js');
const catalog = require('./local/catalog.js');

// The roster order S15 names, and the order this module resolves in.
const EXTERNAL_ORDER = Object.freeze([
  providers.SUBSCRIPTION_SELECTION_ID,
  'openai',
  'google',
  'openrouter',
]);

const MESSAGES = Object.freeze({
  unknown: 'That is not an image provider this build knows, so it cannot be the image provider.',
});

// The readiness of each external provider, in roster order, read the same local way the roster reads
// it: `codex` from the subscription login (`openai-codex`), the other three from their own Pi
// provider. A registry that throws, is absent, or answers something this build does not understand
// is `unconfigured`, never ready.
function externalReadiness(registry) {
  return EXTERNAL_ORDER.map((id) => {
    const status = id === providers.SUBSCRIPTION_SELECTION_ID
      ? providers.subscriptionStatus(registry)
      : (providers.readiness(id, registry) ?? { status: providers.STATUS.UNCONFIGURED }).status;
    return { id, status, ready: status === providers.STATUS.READY };
  });
}

function readyProviders(externals) {
  const list = Array.isArray(externals) ? externals : [];
  return new Set(
    list
      .filter((entry) => entry !== null && typeof entry === 'object')
      .filter((entry) => entry.ready === true && EXTERNAL_ORDER.includes(entry.id))
      .map((entry) => entry.id),
  );
}

function installedEntries(locals) {
  if (locals === null || typeof locals !== 'object' || locals.binding !== true) return [];
  const list = Array.isArray(locals.installed) ? locals.installed : [];
  return list.filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.id === 'string' && entry.id.length > 0);
}

function localIdOf(provider) {
  if (typeof provider !== 'string') return '';
  if (!provider.startsWith(settings.LOCAL_SELECTION_PREFIX)) return '';
  return provider.slice(settings.LOCAL_SELECTION_PREFIX.length);
}

function normalise(stored) {
  return typeof stored === 'string' && settings.isValidValue('provider', stored.trim()) ? stored.trim() : '';
}

// The resolution S31a describes. Pure: everything it decides is a parameter.
function resolveSelection({ storedProject, storedGlobal, externals, locals } = {}) {
  const ready = readyProviders(externals);
  const installed = installedEntries(locals).map((entry) => entry.id);
  const project = normalise(storedProject);
  const global = normalise(storedGlobal);
  const usable = (provider) => {
    if (ready.has(provider)) return true;
    const id = localIdOf(provider);
    return id !== '' && installed.includes(id);
  };

  if (project !== '' && usable(project)) return { provider: project, scope: 'project', changed: false, writeTo: '' };
  if (global !== '' && usable(global)) {
    // The project held a value that is no longer usable: it is the document the caller replaces.
    return { provider: global, scope: 'global', changed: project !== '', writeTo: project !== '' ? 'project' : '' };
  }
  // Either nothing was stored or neither stored value can generate; the replacement goes to the
  // document that held the dead value, and to the global one when neither held one.
  const target = project !== '' ? 'project' : 'global';
  for (const id of EXTERNAL_ORDER) {
    if (ready.has(id)) return { provider: id, scope: 'resolved', changed: true, writeTo: target };
  }
  if (installed.length > 0) {
    const provider = `${settings.LOCAL_SELECTION_PREFIX}${installed[0]}`;
    return { provider, scope: 'resolved', changed: true, writeTo: target };
  }
  // Nothing can generate, so there is nothing to select and nothing to persist.
  return { provider: '', scope: 'none', changed: false, writeTo: '' };
}

function localLabel(locals, id) {
  const entry = installedEntries(locals).find((candidate) => candidate.id === id);
  if (entry !== undefined && typeof entry.label === 'string' && entry.label.length > 0) return entry.label;
  const known = catalog.LOCAL_MODELS.find((candidate) => candidate.id === id);
  return known === undefined ? id : known.label;
}

// S18's `d` check: may this entry become the selected provider? `ok` when it is ready (external) or
// installed with the runtime binding present (local), otherwise the one fixed sentence naming what
// is missing. An id this build does not know answers its own sentence and echoes nothing.
function canSelect(entryId, options = {}) {
  const provider = normalise(entryId);
  if (provider === '') return { ok: false, message: MESSAGES.unknown };
  const choice = options !== null && typeof options === 'object' ? options : {};
  if (readyProviders(externalReadiness(choice.registry)).has(provider)) return { ok: true };
  const id = localIdOf(provider);
  if (id !== '') {
    const usable = installedEntries(choice.locals).some((entry) => entry.id === id);
    if (usable) return { ok: true };
    return { ok: false, message: `${localLabel(choice.locals, id)} is not installed, so it cannot be the image provider.` };
  }
  const label = providers.labelOf(provider);
  if (label === '') return { ok: false, message: MESSAGES.unknown };
  return { ok: false, message: `${label} is not connected or installed, so it cannot be the image provider.` };
}

// S4 (image-ux-fixes): what Pi reports about ONE model's thinking levels — the metadata read the
// panel and the tool share. The subscription provider's routing ids are chat models and carry Pi's
// own `reasoning` + `thinkingLevelMap`; every other provider this command offers is an image model,
// which reports no level at all. A model this host reports nothing about answers `null`, and `null`
// substantiates nothing: the level is then none. WHETHER a stored level is in effect is `settings`'s
// one rule (`effortInEffect`), not this read's.
const EFFORT_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

// Pi's catalog for one provider. A registry that throws or returns nothing yields no models.
function listedModels(registry, providerId) {
  if (!registry || typeof registry !== 'object') return [];
  const read = (call) => {
    try {
      const value = call();
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  };
  if (typeof registry.getModels === 'function') {
    const models = read(() => registry.getModels(providerId));
    if (models.length > 0) return models;
  }
  if (typeof registry.getModelsOfType === 'function') return read(() => registry.getModelsOfType('chat', providerId));
  return [];
}

// The effort values a model REPORTS: the levels its `thinkingLevelMap` maps to something, in Pi's
// order. A model that is not a reasoning model reports none, and so does one with no map.
function effortValuesOf(model) {
  if (model === null || typeof model !== 'object' || Array.isArray(model)) return [];
  if (model.reasoning !== true) return [];
  const map = model.thinkingLevelMap;
  if (map === null || typeof map !== 'object' || Array.isArray(map)) return [];
  return EFFORT_LEVELS.filter((level) => Object.prototype.hasOwnProperty.call(map, level) && map[level] !== null && map[level] !== undefined);
}

function reportedEfforts(registry, providerId, modelId) {
  // The routing ids are the account login's own chat catalog, not an image provider's list.
  if (providerId !== providers.SUBSCRIPTION_SELECTION_ID) return [];
  const listed = listedModels(registry, providers.SUBSCRIPTION_PROVIDER_ID)
    .find((model) => model !== null && typeof model === 'object' && model.id === modelId);
  return listed === undefined ? null : effortValuesOf(listed);
}

module.exports = {
  EXTERNAL_ORDER,
  MESSAGES,
  canSelect,
  effortValuesOf,
  externalReadiness,
  listedModels,
  reportedEfforts,
  resolveSelection,
};
