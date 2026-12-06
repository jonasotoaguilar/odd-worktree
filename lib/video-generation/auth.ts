'use strict';
// T11 (S11 — video-generation): the six auth-only providers and the ONE credential access this
// slice has.
//
// What this module owns, and refuses to share:
// - SIX provider ids, each an entry in Pi's OWN `/login` menu: `video-pexels`, `video-pixabay`,
//   `video-freesound`, `video-azure`, `video-elevenlabs` and `video-google`, displayed as `Pexels
//   (stock video)` and its five siblings. Each declares `auth.apiKey` and nothing else: `login`
//   prompts for one secret, `resolve` projects the stored key, `models` is empty and `api` refuses
//   chat traffic. No OAuth, no chat model and no command of this package: `/login` is the only way
//   in.
// - `registerVideoAuth(pi, options)` — the registration. It never throws: a host without
//   `registerProvider`, a host that refuses an id, and a factory that fails all answer `false`
//   while the ids that did land stay. It never overwrites an id another extension registered: the
//   absence lookup is the registry the caller hands it (`{registry}` — a real `ctx.modelRegistry`
//   in the extension), and a lookup that cannot establish absence skips that id instead of
//   guessing. A host that offers no lookup gets the registration, because Pi's own merge decides
//   then and nothing here can establish, or restore, who owned an id.
// - `serviceStatus(registry, service)` — `ready` or `no key`, from `getProviderAuthStatus(id)`
//   only. The credential is never resolved, so status cannot refresh, run a command or reach the
//   network, and nothing is written.
// - `serviceKey(registry, service)` — the ONE resolution, and only when a caller invokes it. It
//   asks the registry for THAT service's own provider id and accepts only a stored API-key
//   credential: never an OAuth credential (`codex-images`-style access token), never an
//   environment-supplied key, never another provider's. A missing key is `null`, a failed lookup
//   is `null`, and no key text reaches a thrown error, a sentence or a log.
//
// The provider object is built through an INJECTABLE factory (`options.createProvider`). The
// default tries `createProvider` from `@earendil-works/pi-ai/compat` and falls back to the plain
// Provider-shaped object below when that module cannot be required or refuses the definition, so
// the six entries exist on every host; who accepts which shape is Pi's decision, not this
// module's.
//
// Nothing here is cached: no credential, no status and no provider object is kept between calls.

// The one source name this module's own `resolve` reports, so `serviceKey` accepts exactly the
// credential it stored itself (beside the api-key names Pi uses for the same thing).
const API_KEY_SOURCE = 'stored API key';

// Pi's own names for an api-key credential, and the names this module refuses. A source it cannot
// place is NOT a key it may use: an unknown login is refused rather than read as a stored key.
const API_KEY_SOURCES = new Set(['stored api key', 'stored', 'api-key', 'api_key', 'apikey', 'key']);
const REFUSED_SOURCES = new Set(['oauth', 'oauth2', 'oidc', 'env', 'environment']);

// ONE fixed sentence per failure. Nothing entered, stored or resolved is ever formatted in.
const MESSAGES = Object.freeze({
  unknown_service: 'That service is not one of the six video services of this package.',
  key_missing: 'No API key was entered; run /login again.',
  key_format: 'The Azure speech credential must be <region>:<key>, for example westeurope:xxxxxxxx; run /login again.',
  login_failed: 'The API key was not stored; run /login again.',
  unsupported: 'This video login serves no chat models.',
});

class VideoAuthError extends Error {
  code: string;

  constructor(code: string) {
    super(MESSAGES[code] ?? MESSAGES.login_failed);
    this.name = 'VideoAuthError';
    this.code = code;
  }
}

// The closed catalog of this slice, in the fixed order the registration and later tasks use.
// `keyName` is what Pi lists inside the `/login` entry; `name` is the provider's own display name.
const SERVICES = Object.freeze({
  pexels: Object.freeze({ id: 'video-pexels', name: 'Pexels (stock video)', keyName: 'Pexels API key' }),
  pixabay: Object.freeze({ id: 'video-pixabay', name: 'Pixabay (stock video)', keyName: 'Pixabay API key' }),
  freesound: Object.freeze({ id: 'video-freesound', name: 'Freesound (royalty-free music)', keyName: 'Freesound API token' }),
  azure: Object.freeze({ id: 'video-azure', name: 'Azure (text to speech)', keyName: 'Azure speech key' }),
  elevenlabs: Object.freeze({ id: 'video-elevenlabs', name: 'ElevenLabs (text to speech)', keyName: 'ElevenLabs API key' }),
  google: Object.freeze({ id: 'video-google', name: 'Google (text to speech)', keyName: 'Google API key' }),
});

const SERVICE_ORDER = Object.freeze(['pexels', 'pixabay', 'freesound', 'azure', 'elevenlabs', 'google']);

// One sentence per service, built once: an unknown name never becomes a provider id.
function serviceEntry(service) {
  if (typeof service !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(SERVICES, service)) return null;
  return SERVICES[service];
}

// The api implementation of an auth-only provider: there is no model behind these credentials, so
// every streaming entry point refuses with the same fixed sentence and never touches the key.
function unsupportedStream() {
  throw new VideoAuthError('unsupported');
}

const AUTH_ONLY_API = Object.freeze({
  name: 'video-generation auth only',
  stream: unsupportedStream,
  streamSimple: unsupportedStream,
});

// A boundary over the interaction's answer: a key is the trimmed string the person pasted, and
// anything else is no key at all. Nothing read here is ever repeated.
function readPastedKey(answer) {
  if (typeof answer !== 'string') return '';
  const key = answer.trim();
  return key === '' ? '' : key;
}

// Azure Speech needs a REGION beside its key, so its one secret carries both: `<region>:<key>`,
// a lowercase region of letters, digits and dashes, then the key. The narration module splits it,
// which is why the credential stays that whole string and the login only checks its shape.
const AZURE_PROMPT = 'Region and key as <region>:<key>, for example westeurope:xxxxxxxx';
const AZURE_CREDENTIAL = /^[a-z0-9-]+:.+$/;

// The `/login` step: ONE masked prompt, and a credential Pi stores without this module keeping a
// copy. A blank answer and a prompt that fails are both refusals with a fixed sentence, and a
// failure's own text — which may quote what was typed — is dropped, never repeated.
async function promptForSecret(interaction, message) {
  let answer;
  try {
    answer = await interaction.prompt({ type: 'secret', message });
  } catch {
    throw new VideoAuthError('login_failed');
  }
  const key = readPastedKey(answer);
  if (key === '') throw new VideoAuthError('key_missing');
  return key;
}

// The single-key services: every provider of this catalog except Azure, whose secret is a region
// AND a key.
async function loginApiKey(interaction) {
  return { type: 'api_key', key: await promptForSecret(interaction, 'API key') };
}

// Azure's whole secret is `<region>:<key>`, prompted as that form and refused when it is not, with
// one fixed sentence naming the form. The value itself is never repeated and never split here.
async function loginAzureKey(interaction) {
  const key = await promptForSecret(interaction, AZURE_PROMPT);
  if (!AZURE_CREDENTIAL.test(key)) throw new VideoAuthError('key_format');
  return { type: 'api_key', key };
}

// The login each provider id uses. Every id not named here asks for one plain API key.
const LOGIN_STEPS = Object.freeze({ [SERVICES.azure.id]: loginAzureKey });

// A stored credential's key, read at a boundary: an absent, blank or unreadable one is the empty
// string, never a native TypeError from a property of nothing.
function readStoredKey(credential) {
  try {
    if (credential === null || typeof credential !== 'object') return '';
    return readPastedKey(credential.key);
  } catch {
    return '';
  }
}

// Pi's resolution step for a stored credential: the request auth and nothing else. A credential
// with no key resolves to `undefined`, which is Pi's own "nothing stored".
function resolveApiKey(request) {
  let credential;
  try {
    credential = request !== null && typeof request === 'object' ? request.credential : undefined;
  } catch {
    return undefined;
  }
  const key = readStoredKey(credential);
  if (key === '') return undefined;
  return { auth: { apiKey: key }, source: API_KEY_SOURCE };
}

// The plain Provider definition, before any host factory sees it. `models` is empty on purpose: an
// auth-only provider owns a login, not a chat model.
function providerDefinition(entry) {
  return {
    id: entry.id,
    name: entry.name,
    models: [],
    getModels: () => [],
    api: AUTH_ONLY_API,
    auth: {
      apiKey: {
        name: entry.keyName,
        login: LOGIN_STEPS[entry.id] ?? loginApiKey,
        resolve: resolveApiKey,
      },
    },
  };
}

// The compat factory, looked up ONCE and only when a provider is built without an injected one:
// `undefined` means "not looked up yet", `null` means "this host does not offer it". A host with
// no `@earendil-works/pi-ai/compat` still gets a structurally complete provider.
let compatCreateProvider;
function hostCreateProvider(definition) {
  if (compatCreateProvider === undefined) {
    try {
      const compat = require('@earendil-works/pi-ai/compat');
      compatCreateProvider = compat !== null && typeof compat === 'object' && typeof compat.createProvider === 'function'
        ? compat.createProvider
        : null;
    } catch {
      compatCreateProvider = null;
    }
  }
  if (compatCreateProvider === null) return definition;
  try {
    return compatCreateProvider(definition);
  } catch {
    return definition;
  }
}

// ONE provider of this catalog, through the injected factory when there is one. A factory that
// answers nothing usable is not handed to the host: the plain definition is.
function createVideoAuthProvider(service, options) {
  const entry = serviceEntry(service);
  if (entry === null) throw new VideoAuthError('unknown_service');
  const definition = providerDefinition(entry);
  const factory = options !== null && typeof options === 'object' && typeof options.createProvider === 'function'
    ? options.createProvider
    : hostCreateProvider;
  const provider = factory(definition);
  return provider !== null && typeof provider === 'object' ? provider : definition;
}

// The absence lookup the caller can offer: Pi's model registry (`ctx.modelRegistry`), whose
// `getProvider(id)` answers the provider registered under that id. A lookup that throws cannot
// establish absence, so it counts as "already served" and that id is left alone.
function absenceLookup(options) {
  if (options === null || typeof options !== 'object') return null;
  const registry = options.registry;
  if (registry === null || typeof registry !== 'object' || typeof registry.getProvider !== 'function') return null;
  return (id) => {
    try {
      const existing = registry.getProvider(id);
      return existing !== undefined && existing !== null;
    } catch {
      return true;
    }
  };
}

// THE registration. `true` means every id of the catalog is served — by this package or by whichever
// extension already holds it — and `false` means at least one id is not: the host cannot register a
// provider, it refused an id, or the provider could not be built. Nothing is ever thrown, removed or
// re-registered to fight another extension.
function registerVideoAuth(pi, options) {
  if (!pi || typeof pi.registerProvider !== 'function') return false;
  const lookup = absenceLookup(options);
  let served = true;
  for (const service of SERVICE_ORDER) {
    let provider;
    try {
      provider = createVideoAuthProvider(service, options);
    } catch {
      served = false;
      continue;
    }
    if (lookup !== null && lookup(provider.id)) continue;
    try {
      pi.registerProvider(provider);
    } catch {
      served = false;
    }
  }
  return served;
}

// A host's source name, normalized for the two questions below.
function normalizeSource(source) {
  return typeof source === 'string' ? source.trim().toLowerCase() : '';
}

// Whether a source is a STORED API KEY this module may use. An absent source is one: a provider of
// this catalog supports an API-key login only, so Pi cannot have stored anything else under it. An
// OAuth credential, an environment-supplied key and a login this module cannot place are all
// refused — the last one because a source nobody here recognizes is not proof of a stored key.
function isStoredApiKeySource(source) {
  const value = normalizeSource(source);
  if (value === '') return true;
  if (REFUSED_SOURCES.has(value)) return false;
  return API_KEY_SOURCES.has(value);
}

// A boolean about one provider id's auth status, from the local reader alone. `null` means the host
// answered nothing readable, which is not `ready`.
function readAuthStatus(registry, providerId) {
  try {
    if (!registry || typeof registry !== 'object' || typeof registry.getProviderAuthStatus !== 'function') return null;
    const status = registry.getProviderAuthStatus(providerId);
    if (status === null || typeof status !== 'object') return null;
    return status;
  } catch {
    return null;
  }
}

// Readiness for ONE service, local only. `ready` means a stored API key this module would resolve,
// so a configure prompt and a resolution can never disagree.
function serviceStatus(registry, service) {
  const entry = serviceEntry(service);
  if (entry === null) return 'no key';
  const status = readAuthStatus(registry, entry.id);
  if (status === null) return 'no key';
  let configured;
  let source;
  try {
    configured = status.configured === true;
    source = status.source;
  } catch {
    return 'no key';
  }
  if (!configured) return 'no key';
  return isStoredApiKeySource(source) ? 'ready' : 'no key';
}

// A registry answer as `{key, source}`, at a boundary: an unreadable answer is `null`, which is a
// failed lookup and never an absence this module may read as something else.
function readAnswer(answer) {
  try {
    if (answer === null || typeof answer !== 'object') return { key: '', source: '' };
    const auth = answer.auth;
    const key = auth !== null && typeof auth === 'object' ? readPastedKey(auth.apiKey) : '';
    return { key, source: answer.source };
  } catch {
    return null;
  }
}

// THE resolution, and only when a caller invokes it: the registry is asked for that service's own
// provider id, and only a stored API-key credential of that answer is a key. Everything else — an
// absent key, an OAuth credential, an environment-supplied one, another source, a failed or
// unreadable lookup, a service this catalog does not hold — answers `null`.
async function serviceKey(registry, service) {
  const entry = serviceEntry(service);
  if (entry === null) return null;
  if (!registry || typeof registry !== 'object' || typeof registry.getProviderAuth !== 'function') return null;

  let answer;
  try {
    answer = await registry.getProviderAuth(entry.id);
  } catch {
    return null;
  }

  const fields = readAnswer(answer);
  if (fields === null) return null;
  if (!isStoredApiKeySource(fields.source)) return null;
  return fields.key === '' ? null : fields.key;
}

module.exports = {
  API_KEY_SOURCE,
  MESSAGES,
  SERVICES,
  SERVICE_ORDER,
  VideoAuthError,
  createVideoAuthProvider,
  registerVideoAuth,
  serviceKey,
  serviceStatus,
};
