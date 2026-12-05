'use strict';
// T26 (S15, S16, S18 — image-generation): ONE selected image provider, and the resolution that keeps
// it. `image_generate` has no `model` parameter any more, so which provider (and which of its models)
// a call uses is decided here, once per call, from Pi's own local readiness reads.
//
// The rule is S15's, in this order:
//   1. the STORED provider, while it is still ready (external) or still installed (local);
//   2. otherwise the first READY external provider in roster order — `codex` first, then `openai`,
//      `google`, `openrouter`;
//   3. otherwise the first INSTALLED local model, and only when the local runtime binding is present;
//   4. otherwise nothing, and the tool refuses with the sentence that names no configured provider.
// A provider that becomes ready LATER never takes over a stored one: step 2 only runs when the stored
// provider stopped being usable. `changed` is what the caller persists, so the resolved choice stays
// put until it stops being ready.
//
// `resolveSelection` is pure over the readiness of each external provider and the installed local
// models: it reads no registry, no credential, no file and no clock, so a suite proves every branch
// without a host. `externalReadiness` and `canSelect` are the two reads that turn Pi's registry into
// that input, and they are local only — `getProviderAuthStatus`, never `getProviderAuth`.
//
// `canSelect` is the check S18's `d` key uses: ok, or the one fixed sentence saying that entry cannot
// be the image provider, built from the entry's LABEL and never from anything a caller typed.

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

// The resolution S15 describes. Pure: everything it decides is a parameter.
function resolveSelection({ stored, externals, locals } = {}) {
  const ready = readyProviders(externals);
  const installed = installedEntries(locals).map((entry) => entry.id);
  const kept = normalise(stored);
  const usable = (provider) => {
    if (ready.has(provider)) return true;
    const id = localIdOf(provider);
    return id !== '' && installed.includes(id);
  };

  if (kept !== '' && usable(kept)) return { provider: kept, changed: false };
  for (const id of EXTERNAL_ORDER) {
    if (ready.has(id)) return { provider: id, changed: kept !== id };
  }
  if (installed.length > 0) {
    const provider = `${settings.LOCAL_SELECTION_PREFIX}${installed[0]}`;
    return { provider, changed: kept !== provider };
  }
  // Nothing can generate, so there is nothing to select and nothing to persist.
  return { provider: '', changed: false };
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

module.exports = {
  EXTERNAL_ORDER,
  MESSAGES,
  canSelect,
  externalReadiness,
  resolveSelection,
};
