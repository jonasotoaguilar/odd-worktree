'use strict';
// TWO stored scopes and the ONE provider a call uses.
// `image_generate` has no `provider` parameter, so which provider (and which of its models) a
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
// `canSelect` is the check `d` and `s` use: ok, or the one fixed sentence saying that
// entry cannot be the image provider, built from the entry's LABEL and never from anything a caller
// typed.
//
// The model list a provider offers (`listedModels`) lives here as well, because it is Pi's own
// catalog read locally, and it is the ONE read `/image-generation` lists a provider's models through.

const providers = require('./providers/index.ts');
const settings = require('./settings.ts');
const catalog = require('./local/catalog.ts');

// The roster order, and the order this module resolves in.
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
function externalReadiness(registry: unknown) {
  return EXTERNAL_ORDER.map((id) => {
    const status = id === providers.SUBSCRIPTION_SELECTION_ID
      ? providers.subscriptionStatus(registry)
      : (providers.readiness(id, registry) ?? { status: providers.STATUS.UNCONFIGURED }).status;
    return { id, status, ready: status === providers.STATUS.READY };
  });
}

function readyProviders(externals: unknown) {
  const list = Array.isArray(externals) ? externals : [];
  return new Set(
    list
      .filter((entry) => entry !== null && typeof entry === 'object')
      .filter((entry) => entry.ready === true && EXTERNAL_ORDER.includes(entry.id))
      .map((entry) => entry.id),
  );
}

// A catalog entry, as far as this module reads one: an id and the label a sentence names it by.
interface CatalogEntry {
  id: string;
  label: string;
}

function installedEntries(locals: unknown): Array<{ id: string; label?: string }> {
  if (locals === null || typeof locals !== 'object') return [];
  // The local runtime binding's own report: probed, never trusted.
  const reported = locals as Record<string, any>;
  if (reported.binding !== true) return [];
  const list: any[] = Array.isArray(reported.installed) ? reported.installed : [];
  return list.filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.id === 'string' && entry.id.length > 0);
}

function localIdOf(provider: unknown) {
  if (typeof provider !== 'string') return '';
  if (!provider.startsWith(settings.LOCAL_SELECTION_PREFIX)) return '';
  return provider.slice(settings.LOCAL_SELECTION_PREFIX.length);
}

function normalise(stored: unknown) {
  return typeof stored === 'string' && settings.isValidValue('provider', stored.trim()) ? stored.trim() : '';
}

// The resolution described above. Pure: everything it decides is a parameter.
//
// The four inputs the caller reads: the two documents' stored providers, and the two readiness
// tables this build can see. Each is checked before it is trusted.
interface SelectionInputs {
  storedProject?: any;
  storedGlobal?: any;
  externals?: any;
  locals?: any;
}

function resolveSelection({ storedProject, storedGlobal, externals, locals }: SelectionInputs = {}) {
  const ready = readyProviders(externals);
  const installed = installedEntries(locals).map((entry) => entry.id);
  const project = normalise(storedProject);
  const global = normalise(storedGlobal);
  const usable = (provider: string) => {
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

function localLabel(locals: unknown, id: string) {
  const entry = installedEntries(locals).find((candidate) => candidate.id === id);
  if (entry !== undefined && typeof entry.label === 'string' && entry.label.length > 0) return entry.label;
  const known = (catalog.LOCAL_MODELS as CatalogEntry[]).find((candidate) => candidate.id === id);
  return known === undefined ? id : known.label;
}

// The `d` check: may this entry become the selected provider? `ok` when it is ready (external) or
// installed with the runtime binding present (local), otherwise the one fixed sentence naming what
// is missing. An id this build does not know answers its own sentence and echoes nothing.
// The two reads `canSelect` is allowed to make: Pi's provider registry and this build's local models.
interface CanSelectOptions {
  registry?: any;
  locals?: any;
}

function canSelect(entryId: unknown, options: CanSelectOptions = {}) {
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

// Pi's catalog for one provider. A registry that throws or returns nothing yields no models.
function listedModels(registry: unknown, providerId: string) {
  if (!registry || typeof registry !== 'object') return [];
  // Pi's provider registry: probed for the two catalog reads, nothing else is touched.
  const source = registry as Record<string, any>;
  const read = (call: () => unknown) => {
    try {
      const value = call();
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  };
  if (typeof source.getModels === 'function') {
    const models = read(() => source.getModels(providerId));
    if (models.length > 0) return models;
  }
  if (typeof source.getModelsOfType === 'function') return read(() => source.getModelsOfType('chat', providerId));
  return [];
}

module.exports = {
  EXTERNAL_ORDER,
  MESSAGES,
  canSelect,
  externalReadiness,
  listedModels,
  resolveSelection,
};
