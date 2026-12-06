'use strict';
// T11 (S8 — image-generation): the three-provider image roster and its local status.
//
// The roster is exactly the providers Pi already knows:
// - `openai`: Pi's `openai` API key; the gpt-image family over the images wire.
// - `google`: Pi's `google` API key; Gemini image models over `:generateImages`.
// - `openrouter`: no adapter of ours; Pi's own image models, generated through
//   `ctx.modelRegistry.generateImages()` with the ids Pi lists.
//
// Readiness is LOCAL ONLY: `getProviderAuthStatus(id)` and nothing else, plus — S32 —
// `isUsingOAuth(model)` to tell a stored OAuth login from a stored key. The async `getProviderAuth` is
// never called to answer a status, so status cannot refresh, resolve a stored command or reach the
// network. A populated key with a source this module does not know is `unconfigured`, not `ready`.
//
// Dispatch is separate from readiness. After parameter and model validation, the
// request path awaits `getProviderAuth(id)` and uses the key PI resolves; a caller
// cannot supply one. `openai`/`google` never accept the plan-sharing OAuth login as an
// API key. `openrouter` never resolves a key here at all: Pi's generateImages does.
//
// Order matters and is fixed by `generate()`:
//   1. parameter names and values, with no registry access;
//   2. model membership, still without registry access for openai/google;
//   3. status from the local auth status;
//   4. Pi's resolved key for an external adapter, or Pi's generateImages for openrouter.
//
// A parameter, value or model the provider does not advertise is refused BEFORE any
// registry access; a refusal names what the provider does accept and never echoes the
// rejected value or an attacker-shaped key. Nothing is coerced: an explicit `n: 0`, a
// null/empty `size`, `outputFormat` or `background` is refused, not defaulted.

const openai = require('./openai-wire.ts');
const google = require('./gemini.ts');

const STATUS = Object.freeze({
  READY: 'ready',
  NO_KEY: 'no-key',
  NO_LOGIN: 'no-login',
  UNCONFIGURED: 'unconfigured',
});

const STATUS_LABELS = Object.freeze({
  [STATUS.READY]: 'ready',
  [STATUS.NO_KEY]: 'no key',
  [STATUS.NO_LOGIN]: 'no login',
  [STATUS.UNCONFIGURED]: 'unconfigured',
});

// The one account login the subscription provider reads, named here because the login is Pi's own.
const SUBSCRIPTION_PROVIDER_ID = 'openai-codex';
// S13: the subscription provider's own name in the settings block and the tool's name for it. It is
// NOT a roster entry: it carries routing ids read from Pi's catalog, never an image model of its own.
const SUBSCRIPTION_SELECTION_ID = 'codex';
// The image login this package registers in Pi's own `/login` menu. It is the PREFERRED credential of
// the subscription route, so its presence is part of that route's readiness.
const SUBSCRIPTION_IMAGE_LOGIN_ID = 'codex-images';
// The label the subscription provider is shown under, spelled once so `/image-generation` and the S18
// refusal name the same entry.
const SUBSCRIPTION_LABEL = 'Codex (ChatGPT subscription)';

// S32: Pi 1.8's credential vocabulary, spelled once. `registry.getProviderAuthStatus(id)` answers
// `{ configured, source?, label? }` where `source` is one of EXACTLY these six
// (`provider-composer.d.ts`, `AuthStatus`) — and never `oauth`. Whether a configured credential is an
// OAuth login is a different question, asked of `registry.isUsingOAuth`. The older lowercase
// spellings this module used to accept stay accepted as spellings of the SAME facts, so a caller that
// already speaks them does not break: `env`/`command` name the environment/model-command keys,
// `api-key`/`api_key`/`apikey`/`key` name a key, and `oauth`/`oauth2`/`oidc` name a login.
const REAL_SOURCES = Object.freeze([
  'stored',
  'runtime',
  'environment',
  'fallback',
  'models_json_key',
  'models_json_command',
]);
const REAL_SOURCE_SET = new Set(REAL_SOURCES);
const LEGACY_KEY_SOURCES = new Set(['env', 'command', 'api-key', 'api_key', 'apikey', 'key']);
const LEGACY_OAUTH_SOURCES = new Set(['oauth', 'oauth2', 'oidc']);
// The two ids whose ONLY credential is an OAuth login, and the three roster ids, whose credential is
// an API key. This is the fixed rule the reader falls back to when the host cannot be asked.
const OAUTH_ONLY_PROVIDERS = new Set([SUBSCRIPTION_IMAGE_LOGIN_ID, SUBSCRIPTION_PROVIDER_ID]);

const OPENAI_PARAMETERS = Object.freeze(['prompt', 'size', 'quality', 'n', 'images', 'outputFormat', 'background']);
const GOOGLE_PARAMETERS = Object.freeze(['prompt', 'aspectRatio', 'imageSize', 'n']);
const OPENROUTER_PARAMETERS = Object.freeze(['prompt', 'aspectRatio', 'imageSize', 'images']);

const OUTPUT_FORMATS = Object.freeze(['png', 'jpeg', 'webp']);
const BACKGROUNDS = Object.freeze(['transparent', 'opaque', 'auto']);
const IMAGE_SIZES = Object.freeze(['1K', '2K', '4K']);
const QUALITIES = Object.freeze(['low', 'medium', 'high', 'auto']);

// T32 (S30): the ONE route capability table, so the tool, this roster and the docs cannot disagree
// about what a route can really do with `background` and `outputFormat`:
// - `nativeAlpha` is true only where the WIRE carries an alpha-carrying format and an explicit
//   `background` option: the ChatGPT subscription (the Responses `image_generation` tool declaration
//   takes `background` and `output_format`) and the `openai` images wire (this adapter already
//   forwards `background`/`output_format`). `google`, `openrouter` and a local model have neither, so
//   `transparent` is refused there and the person is sent to the key-to-alpha script.
// - `choosesFormat` is true only where a call really decides the output format. A route that cannot
//   choose is `png` (`formats` holds that one value), and asking it for jpeg or webp is refused rather
//   than relabelled: this build converts nothing and ships no encoder for either.
// - `imageReferences` is true where the wire can carry an input image: the subscription, the `openai`
//   images wire, and openrouter — whose per-model `image-edit` capability still refuses a model that takes
//   text only. A route without it refuses a call that names a reference instead of ignoring it.
// - `wireBackground` says whether an accepted `background` is really put on the wire. On a route
//   without it the value is accepted and simply not sent, which is truthful: those routes are opaque
//   whatever is asked, and `auto` is every wire's own default.
const ROUTE_CAPABILITIES = Object.freeze({
  [SUBSCRIPTION_SELECTION_ID]: Object.freeze({
    id: SUBSCRIPTION_SELECTION_ID,
    nativeAlpha: true,
    choosesFormat: true,
    wireBackground: true,
    imageReferences: true,
    formats: OUTPUT_FORMATS,
  }),
  [openai.ID]: Object.freeze({
    id: openai.ID,
    nativeAlpha: true,
    choosesFormat: true,
    wireBackground: true,
    imageReferences: true,
    formats: OUTPUT_FORMATS,
  }),
  [google.ID]: Object.freeze({
    id: google.ID,
    nativeAlpha: false,
    choosesFormat: false,
    wireBackground: false,
    imageReferences: false,
    formats: Object.freeze(['png']),
  }),
  openrouter: Object.freeze({
    id: 'openrouter',
    nativeAlpha: false,
    choosesFormat: false,
    wireBackground: false,
    imageReferences: true,
    formats: Object.freeze(['png']),
  }),
  // The in-process runtime encodes PNG from raw pixels and cannot encode anything else.
  local: Object.freeze({
    id: 'local',
    nativeAlpha: false,
    choosesFormat: false,
    wireBackground: false,
    imageReferences: false,
    formats: Object.freeze(['png']),
  }),
});

// The capabilities of ONE route id (`codex`, `openai`, `google`, `openrouter`, `local`), or null for
// an id this build cannot dispatch — never a default that would claim what a route cannot do.
function capabilitiesFor(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(ROUTE_CAPABILITIES, id)
    ? ROUTE_CAPABILITIES[id]
    : null;
}

const DEFINITIONS = Object.freeze([
  Object.freeze({
    id: openai.ID,
    label: openai.LABEL,
    hosted: false,
    credential: Object.freeze({ kind: 'api-key', provider: 'openai' }),
    defaultModel: openai.DEFAULT_MODEL,
    models: openai.MODELS,
    parameters: OPENAI_PARAMETERS,
  }),
  Object.freeze({
    id: google.ID,
    label: google.LABEL,
    hosted: false,
    credential: Object.freeze({ kind: 'api-key', provider: 'google' }),
    defaultModel: google.DEFAULT_MODEL,
    models: google.MODELS,
    parameters: GOOGLE_PARAMETERS,
  }),
  Object.freeze({
    id: 'openrouter',
    label: 'OpenRouter',
    hosted: true,
    credential: Object.freeze({ kind: 'pi', provider: 'openrouter' }),
    defaultModel: '',
    models: Object.freeze([]),
    parameters: OPENROUTER_PARAMETERS,
  }),
]);

const ADAPTERS = new Map([
  [openai.ID, openai],
  [google.ID, google],
]);

const MESSAGES = Object.freeze({
  unknown_provider: 'That image provider is not part of this roster.',
  malformed_response: 'The image service answered with data this client does not accept.',
  unknown_model: 'The image request names a model this provider does not offer; nothing was sent.',
  provider_not_ready: 'That image provider is not ready; nothing was sent.',
  auth_failed: 'Pi could not resolve the image provider credential; nothing was sent.',
  unavailable: 'The Pi image registry is unavailable; nothing was sent.',
  request_failed: 'The image request failed; nothing was retried.',
  generation_failed: 'The image service did not finish a complete image; nothing was retried.',
});

// T15 (S11): a provider that cannot generate is refused with its STATUS and the REMEDY, and the
// sentence is composed here so `/image-generation`, the roster and the tool read the same words. T26
// (S20): it says the provider is the SELECTED one, because that is the only way the tool reaches it —
// a call no longer names a provider. Only our own ids and status labels are formatted in: never a
// caller value, a key or a body.
function notReadyMessage(entry) {
  const id = entry.id;
  switch (entry.status) {
    case STATUS.NO_KEY:
      return `The selected image provider ${id} has no key; add Pi's ${id} API key and retry. Nothing was sent.`;
    case STATUS.NO_LOGIN:
      return `The selected image provider ${id} has no login; run /login ${id} and retry. Nothing was sent.`;
    default:
      return `The selected image provider ${id} is unconfigured; add its credential in Pi and retry. Nothing was sent.`;
  }
}

class ProviderError extends Error {
  declare code: string;

  constructor(code, message?) {
    super(typeof message === 'string' ? message : MESSAGES[code] ?? MESSAGES.malformed_response);
    this.name = 'ProviderError';
    this.code = code;
  }
}

function safeParameter(parameter) {
  return typeof parameter === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(parameter) ? parameter : '';
}

function acceptedList(entry, modelId) {
  const allowed = allowedParameters(entry, modelId);
  const names = [...allowed].filter((name) => name !== 'prompt');
  if (names.length === 0) return '`prompt`';
  const quoted = names.map((name) => `\`${name}\``);
  if (quoted.length === 1) return `\`prompt\` and ${quoted[0]}`;
  return `\`prompt\`, ${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
}

class UnsupportedParameterError extends ProviderError {
  declare parameter: any;

  constructor(entry, modelId, parameter) {
    const shown = safeParameter(parameter);
    const subject = shown.length > 0 ? `\`${shown}\`` : 'an unsupported option';
    super(
      'unsupported_parameter',
      `The ${entry.id} image provider accepts ${acceptedList(entry, modelId)}; it cannot honour ${subject}. The request was not sent.`,
    );
    this.name = 'UnsupportedParameterError';
    this.parameter = parameter;
  }
}

function isNonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function normalizeSource(source) {
  return typeof source === 'string' ? source.trim().toLowerCase() : '';
}

// S32: the six literals this reader classifies. The contract test reads Pi's own `AuthStatus`
// declaration and fails when that union and this list stop being the same set.
function classifiedSources() {
  return [...REAL_SOURCES];
}

// A real Pi source, or one of the legacy spellings of the same fact. Anything else is a source this
// build cannot classify, which is never read as a credential.
function knownSource(source) {
  return REAL_SOURCE_SET.has(source) || LEGACY_KEY_SOURCES.has(source) || LEGACY_OAUTH_SOURCES.has(source);
}

function isLegacyOAuthSource(source) {
  return LEGACY_OAUTH_SOURCES.has(source);
}

// Whether a configured credential is an OAuth login. Pi 1.8's `ModelRegistry.isUsingOAuth(model)`
// reads only `model.provider` (`model-registry.js`), so the minimal object below is the whole input:
// this is the ONE place in this package that relies on that, and a host that widens the read will
// answer with the fake-model object rather than silently reading the wrong field.
function usesOAuthLogin(registry, providerId, source) {
  // The legacy `oauth` spelling names the login in the source itself.
  if (isLegacyOAuthSource(source)) return true;
  if (typeof registry.isUsingOAuth === 'function') {
    let answer;
    try {
      answer = registry.isUsingOAuth({ provider: providerId });
    } catch {
      answer = undefined;
    }
    if (typeof answer === 'boolean') return answer;
  }
  // The fixed rule per provider kind: the two subscription ids are OAuth-only logins, the three
  // roster ids are keys.
  return OAUTH_ONLY_PROVIDERS.has(providerId);
}

// S32: ONE reader for credential state, shared by the roster, the subscription route, the picker, the
// header, `canSelect`, the resolver and the tool. It answers three things and nothing else:
//   `{ answered: false }`                    — a registry that cannot answer (absent, throwing,
//                                              non-object, or a source this build cannot classify);
//   `{ answered: true, present: false }`     — Pi knows the provider and holds no usable credential
//                                              (`configured: false`, including a STORED credential
//                                              that does not resolve);
//   `{ answered: true, present: true, oauth }` — a credential exists, and whether it is a login.
// A credential EXISTS only when `configured === true` AND `source` is one of the six Pi declares (or a
// legacy spelling of one); `configured: true` with no classifiable source is not proof of anything.
function readCredential(registry, providerId) {
  if (!registry || typeof registry !== 'object') return { answered: false };
  if (typeof registry.getProviderAuthStatus !== 'function') return { answered: false };
  let status;
  try {
    status = registry.getProviderAuthStatus(providerId);
  } catch {
    return { answered: false };
  }
  if (!status || typeof status !== 'object') return { answered: false };
  // `configured: false` is Pi's own answer, so it is a definite absence and not a silent registry.
  if (status.configured === false) return { answered: true, present: false };
  const source = normalizeSource(status.source);
  if (status.configured !== true || !knownSource(source)) return { answered: false };
  return { answered: true, present: true, oauth: usesOAuthLogin(registry, providerId, source) };
}

// S32: every roster entry is a KEY provider — `openai`, `google` and `openrouter` alike. A configured
// non-OAuth credential is `ready`; a configured OAuth login is `no key`, because Pi's plan-sharing
// login carries no images; `configured: false` is `no key`; a registry that cannot answer is
// `unconfigured`, never ready.
function statusFor(definition, registry) {
  const credential = readCredential(registry, definition.credential.provider);
  if (!credential.answered) return STATUS.UNCONFIGURED;
  if (!credential.present) return STATUS.NO_KEY;
  return credential.oauth ? STATUS.NO_KEY : STATUS.READY;
}

function listImageModels(registry) {
  if (!registry || typeof registry !== 'object') return [];
  for (const method of ['getModelsOfType', 'getAvailableOfType']) {
    if (typeof registry[method] !== 'function') continue;
    try {
      const models = registry[method]('image');
      if (Array.isArray(models)) return models;
    } catch {
      /* try the next catalog method */
    }
  }
  return [];
}

function providerOf(model) {
  if (!isPlainObject(model)) return '';
  if (typeof model.provider === 'string') return model.provider;
  if (isPlainObject(model.provider) && typeof model.provider.id === 'string') return model.provider.id;
  if (typeof model.apiProvider === 'string') return model.apiProvider;
  return '';
}

function hostedModels(definition, registry) {
  const provider = definition.credential.provider;
  const seen = new Set();
  const models = [];
  for (const model of listImageModels(registry)) {
    if (providerOf(model) !== provider) continue;
    const id = typeof model.id === 'string' ? model.id : '';
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    const capabilities = ['text-to-image'];
    if (Array.isArray(model.input) && model.input.includes('image')) capabilities.push('image-edit');
    models.push({
      id,
      label: isNonblank(model.name) ? model.name : id,
      capabilities,
      parameters: definition.parameters,
    });
  }
  return models;
}

// S13/T12: `codex` is the ChatGPT-subscription provider and not `openai`. It carries no image
// model of its own, only the ROUTING ids Pi lists for the account login (`openai-codex`), so its
// readiness is that login's, read with the same ONE credential reader as the roster: an existing
// credential that is an OAuth login is `ready`, anything else is `no login`, and a registry that
// cannot answer is `unconfigured`. An API key is never a subscription login.
//
// T26 (S15): a subscription route serves TWO logins — the image login this package registers
// (`codex-images`), preferred, and the account login Pi already stores (`openai-codex`) as its
// fallback — so the provider is ready when EITHER of them is configured, and declining to resolve a
// provider while one of its logins is present would make the tool unusable right after a login. A
// caller that names one id asks about that one alone.
function subscriptionStatus(registry, providerId) {
  const ids = isNonblank(providerId)
    ? [providerId]
    : [SUBSCRIPTION_IMAGE_LOGIN_ID, SUBSCRIPTION_PROVIDER_ID];
  let answered = false;
  for (const id of ids) {
    const credential = readCredential(registry, id);
    if (!credential.answered) continue;
    answered = true;
    if (credential.present && credential.oauth) return STATUS.READY;
  }
  return answered ? STATUS.NO_LOGIN : STATUS.UNCONFIGURED;
}

// T15 (S11): readiness for ONE provider, read the same local way the roster reads it, and the
// refusal that goes with it. The tool calls this per invocation because Pi has no registry when
// the tool registers; nothing here touches the network or resolves a key.
function readiness(providerId, registry) {
  const definition = DEFINITIONS.find((candidate) => candidate.id === providerId);
  if (!definition) return null;
  const status = statusFor(definition, registry);
  return {
    id: definition.id,
    status,
    statusLabel: STATUS_LABELS[status],
    ready: status === STATUS.READY,
    message: status === STATUS.READY ? '' : notReadyMessage({ id: definition.id, status }),
  };
}

// T15 (S11): what the tool's model enum may offer from the settings block. The block stores the id
// `/image-generation` picked, provider-qualified, and this answers it as stored — but only when this build
// can really dispatch it: the two adapters have static model lists, `openrouter` is Pi's own catalog
// at the call, and a `codex:<routing id>` is the subscription transport asking for THAT routing id,
// so a routing id needs no registry read here and is accepted as written. A bare id is attributed
// from the static lists alone; a bare routing id is not, because guessing its provider would be a
// claim this build cannot back. Anything else is '' — no enum value that cannot produce an image.
function qualifySelection(stored) {
  if (!isNonblank(stored)) return '';
  const value = stored.trim();
  const cut = value.indexOf(':');
  if (cut > 0) {
    const provider = value.slice(0, cut).trim().toLowerCase();
    const model = value.slice(cut + 1).trim();
    if (!isNonblank(model)) return '';
    if (provider === SUBSCRIPTION_SELECTION_ID) return `${SUBSCRIPTION_SELECTION_ID}:${model}`;
    const definition = DEFINITIONS.find((candidate) => candidate.id === provider);
    if (!definition) return '';
    if (definition.hosted) return `${definition.id}:${model}`;
    return definition.models.some((candidate) => candidate.id === model) ? `${definition.id}:${model}` : '';
  }
  for (const definition of DEFINITIONS) {
    if (definition.hosted) continue;
    if (definition.models.some((candidate) => candidate.id === value)) return `${definition.id}:${value}`;
  }
  return '';
}

// T26 (S15, S18): the label a provider entry is shown under, wherever one is needed and the entry
// itself is not at hand. The subscription provider is named here because it is not a roster
// definition, and an id this build does not know has no label at all.
function labelOf(providerId) {
  if (providerId === SUBSCRIPTION_SELECTION_ID) return SUBSCRIPTION_LABEL;
  const definition = DEFINITIONS.find((candidate) => candidate.id === providerId);
  return definition ? definition.label : '';
}

// T26 (S16): the model one provider generates with when nothing is stored for it — its own default,
// and for the hosted provider the first image model Pi lists. "" is a provider with nothing to
// offer, which the dispatch path then refuses in its own sentence.
function defaultModelOf(providerId, registry) {
  const definition = DEFINITIONS.find((candidate) => candidate.id === providerId);
  if (!definition) return '';
  return entryFor(definition, registry).defaultModel;
}

function credentialView(definition) {
  return {
    kind: definition.credential.kind,
    name: definition.credential.provider,
    provider: definition.credential.provider,
  };
}

function entryFor(definition, registry) {
  const models = definition.hosted ? hostedModels(definition, registry) : definition.models;
  const defaultModel = definition.hosted
    ? models.length > 0
      ? models[0].id
      : ''
    : definition.defaultModel;
  const status = statusFor(definition, registry);
  return {
    id: definition.id,
    label: definition.label,
    hosted: definition.hosted === true,
    credential: credentialView(definition),
    status,
    statusLabel: STATUS_LABELS[status],
    defaultModel,
    models,
    parameters: definition.parameters,
  };
}

// A hosted model list is Pi's catalog, not its auth status. Capability checks use this
// entry so a text-only refusal does not read status; readiness is read afterwards.
function catalogEntry(definition, registry) {
  const models = hostedModels(definition, registry);
  return {
    id: definition.id,
    label: definition.label,
    hosted: true,
    credential: credentialView(definition),
    defaultModel: models.length > 0 ? models[0].id : '',
    models,
    parameters: definition.parameters,
  };
}

// The full roster, in a stable order. Non-ready entries stay present so the command
// can show why they cannot be chosen.
// The roster is built from Pi's own provider registry, when the host offers one.
interface RosterOptions {
  registry?: any;
}

function buildRoster({ registry }: RosterOptions = {}) {
  return DEFINITIONS.map((definition) => entryFor(definition, registry));
}

function allowedParameters(entry, modelId) {
  const models = Array.isArray(entry.models) ? entry.models : [];
  const model = models.find((candidate) => candidate.id === modelId);
  const parameters = model && Array.isArray(model.parameters) ? model.parameters : entry.parameters;
  return new Set(Array.isArray(parameters) ? parameters : []);
}

function invalidValue(entry, modelId, expectation) {
  throw new ProviderError(
    'invalid_parameter',
    `The ${entry.id} image provider accepts ${acceptedList(entry, modelId)}, and ${expectation}. The request was not sent.`,
  );
}

function validateValue(entry, modelId, key, value) {
  if (value === null) invalidValue(entry, modelId, `\`${key}\` must not be null`);
  switch (key) {
    case 'prompt':
      if (!isNonblank(value)) invalidValue(entry, modelId, '`prompt` must be a nonblank string');
      return;
    case 'size':
      if (!isNonblank(value)) invalidValue(entry, modelId, '`size` must be a nonblank string');
      return;
    case 'aspectRatio':
      if (!isNonblank(value) || !/^[0-9]{1,2}:[0-9]{1,2}$/.test(value)) {
        invalidValue(entry, modelId, '`aspectRatio` must look like `16:9`');
      }
      return;
    case 'imageSize':
      if (!IMAGE_SIZES.includes(value)) invalidValue(entry, modelId, '`imageSize` must be 1K, 2K or 4K');
      return;
    case 'quality':
      if (!QUALITIES.includes(value)) invalidValue(entry, modelId, '`quality` must be low, medium, high or auto');
      return;
    case 'n':
      if (!Number.isInteger(value) || value < 1) invalidValue(entry, modelId, '`n` must be a positive integer');
      return;
    case 'images':
      if (!Array.isArray(value)) invalidValue(entry, modelId, '`images` must be an array');
      for (const image of value) {
        if (!isPlainObject(image)) throw new ProviderError('malformed_response', MESSAGES.malformed_response);
      }
      return;
    case 'outputFormat':
      if (!OUTPUT_FORMATS.includes(value)) invalidValue(entry, modelId, '`outputFormat` must be png, jpeg or webp');
      return;
    case 'background':
      if (!BACKGROUNDS.includes(value)) invalidValue(entry, modelId, '`background` must be transparent, opaque or auto');
      return;
    default:
      return;
  }
}

// Parameter validation. It never touches the registry, so a refusal cannot spend a
// lookup or resolve a credential. The caller's value is never echoed.
function assertParameters(entry, modelId, params) {
  if (!entry || typeof entry !== 'object') throw new ProviderError('unknown_provider');
  const input = params !== null && typeof params === 'object' && !Array.isArray(params) ? params : {};
  if (!isNonblank(input.prompt)) {
    throw new ProviderError(
      'missing_prompt',
      `The ${entry.id} image provider accepts ${acceptedList(entry, modelId)}; \`prompt\` is required and must be a nonblank string. The request was not sent.`,
    );
  }
  const allowed = allowedParameters(entry, modelId);
  for (const [key, value] of Object.entries(input)) {
    if (key === 'model') {
      if (value !== undefined && !isNonblank(value)) {
        invalidValue(entry, modelId, '`model` must be a nonblank string');
      }
      continue;
    }
    if (value === undefined) continue;
    if (!allowed.has(key)) throw new UnsupportedParameterError(entry, modelId, key);
    validateValue(entry, modelId, key, value);
  }
  return input;
}

function modelList(entry) {
  return entry.models.map((model) => `\`${model.id}\``).join(', ');
}

function selectedModel(entry, requested) {
  const modelId = isNonblank(requested) ? requested : entry.defaultModel;
  const model = entry.models.find((candidate) => candidate.id === modelId);
  if (!model) {
    const list = modelList(entry);
    throw new ProviderError(
      'unknown_model',
      `The ${entry.id} image provider does not offer that model${list.length > 0 ? `; it offers ${list}` : ''}. The request was not sent.`,
    );
  }
  return model;
}

function assertCapabilities(entry, model, params) {
  const capabilities = Array.isArray(model.capabilities) ? model.capabilities : [];
  if (hasOwn(params, 'images') && !capabilities.includes('image-edit')) {
    throw new ProviderError(
      'unsupported_parameter',
      `The ${entry.id} model \`${model.id}\` accepts text prompts only; it cannot honour image references. The request was not sent.`,
    );
  }
}

function modelAllowedParameters(entry, model) {
  const parameters = model && Array.isArray(model.parameters) ? model.parameters : entry.parameters;
  return new Set(Array.isArray(parameters) ? parameters : []);
}

// The dispatch path. Parameter and model checks happen before the first registry read.
// One generation request, as this roster accepts it: Pi's provider registry, the stored model, the
// validated parameters and the caller's deadline and network seam. Each is checked where it is used.
interface GenerateRequest {
  registry?: any;
  model?: any;
  params?: any;
  signal?: any;
  fetchImpl?: any;
  baseUrl?: any;
}

async function generate(providerId, request: GenerateRequest = {}) {
  const definition = DEFINITIONS.find((candidate) => candidate.id === providerId);
  if (!definition) throw new ProviderError('unknown_provider', MESSAGES.unknown_provider);

  const params = request.params !== null && typeof request.params === 'object' && !Array.isArray(request.params)
    ? request.params
    : {};
  const requestedModel = request.model;

  // 1. Everything that can be refused without the registry is refused first. An explicit
  // model is a value, not an omission: null, '', a number or any other non-string is
  // refused here and never replaced by the provider default.
  if (hasOwn(request, 'model') && request.model !== undefined && !isNonblank(request.model)) {
    const offered = modelList(definition);
    throw new ProviderError(
      'invalid_parameter',
      `The ${definition.id} image provider accepts ${acceptedList(definition, definition.defaultModel)}${offered.length > 0 ? ` and offers the models ${offered}` : ''}; \`model\` must be a nonblank string naming an offered model. The request was not sent.`,
    );
  }
  assertParameters(definition, requestedModel, params);
  let model;
  if (definition.hosted) {
    // 2. The catalog is necessary for a hosted model. It is the first registry read.
    const catalog = catalogEntry(definition, request.registry);
    model = selectedModel(catalog, requestedModel);
    const allowed = modelAllowedParameters(catalog, model);
    for (const [key, value] of Object.entries(params)) {
      if (key === 'model' || value === undefined) continue;
      if (!allowed.has(key)) throw new UnsupportedParameterError(catalog, model.id, key);
    }
    assertCapabilities(catalog, model, params);
    // 3. Readiness is not needed to decide what the catalog already refused.
    const status = statusFor(definition, request.registry);
    if (status !== STATUS.READY) {
      throw new ProviderError('provider_not_ready', notReadyMessage({ id: definition.id, status }));
    }
    return generateHosted(definition, catalog, model.id, { ...request, params });
  }

  // External models are static, so membership is still decided without the registry.
  model = selectedModel(definition, requestedModel);
  const allowed = modelAllowedParameters(definition, model);
  for (const [key, value] of Object.entries(params)) {
    if (key === 'model' || value === undefined) continue;
    if (!allowed.has(key)) throw new UnsupportedParameterError(definition, model.id, key);
  }
  assertCapabilities(definition, model, params);

  // 4. Local status, then Pi's awaited credential inside the request path.
  const entry = entryFor(definition, request.registry);
  if (entry.status !== STATUS.READY) {
    throw new ProviderError('provider_not_ready', notReadyMessage(entry));
  }
  let auth;
  try {
    auth = await request.registry.getProviderAuth(definition.credential.provider);
  } catch {
    throw new ProviderError('auth_failed', MESSAGES.auth_failed);
  }
  // S32: the resolved credential is the SECOND fail-closed check, after readiness. Pi's
  // `getProviderAuth` answer carries a human-readable label ("OAuth", "OPENAI_API_KEY"), not the
  // status `source` enum, and its plan-sharing OAuth token is never an image API key.
  if (isLegacyOAuthSource(normalizeSource(auth && auth.source))) {
    throw new ProviderError(
      'provider_not_ready',
      `The ${definition.id} image provider needs an API key, not the plan-sharing login; add Pi's ${definition.id} API key and retry. Nothing was sent.`,
    );
  }
  const apiKey = auth && auth.auth && typeof auth.auth.apiKey === 'string' ? auth.auth.apiKey.trim() : '';
  if (apiKey.length === 0) throw new ProviderError('auth_failed', MESSAGES.auth_failed);

  const adapter = ADAPTERS.get(providerId);
  return adapter.generate({
    apiKey,
    model: model.id,
    params,
    signal: request.signal,
    fetchImpl: request.fetchImpl,
    baseUrl: request.baseUrl,
  });
}

function base64For(image) {
  if (!isPlainObject(image)) return '';
  if (typeof image.base64 === 'string' && image.base64.trim().length > 0) return image.base64;
  if (image.data instanceof Uint8Array) return Buffer.from(image.data).toString('base64');
  if (image.bytes instanceof Uint8Array) return Buffer.from(image.bytes).toString('base64');
  return '';
}

function registryInput(params) {
  const input: any[] = [{ type: 'text', text: params.prompt }];
  const images = Array.isArray(params.images) ? params.images : [];
  for (const image of images) {
    if (!isPlainObject(image)) throw new ProviderError('malformed_response', MESSAGES.malformed_response);
    const data = base64For(image);
    if (data.length === 0) throw new ProviderError('malformed_response', MESSAGES.malformed_response);
    input.push({ type: 'image', data, mimeType: isNonblank(image.mimeType) ? image.mimeType : 'image/png' });
  }
  return input;
}

function registryOptions(params) {
  const options: { aspectRatio?: any; size?: any } = {};
  if (hasOwn(params, 'aspectRatio')) options.aspectRatio = params.aspectRatio;
  if (hasOwn(params, 'imageSize')) options.size = params.imageSize;
  return options;
}

async function generateHosted(definition, entry, modelId, request) {
  const registry = request.registry;
  if (!registry || typeof registry.generateImages !== 'function') {
    throw new ProviderError('unavailable', MESSAGES.unavailable);
  }
  const params = request.params !== null && typeof request.params === 'object' ? request.params : {};
  let result;
  try {
    result = await registry.generateImages(
      { provider: definition.credential.provider, id: modelId },
      { input: registryInput(params) },
      registryOptions(params),
    );
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('request_failed', MESSAGES.request_failed);
  }
  if (!result || result.stopReason !== 'stop') {
    throw new ProviderError('generation_failed', MESSAGES.generation_failed);
  }
  const output = Array.isArray(result.output) ? result.output : [];
  const images = output
    .filter((block) => isPlainObject(block) && block.type === 'image' && typeof block.data === 'string')
    .map((block) => ({ base64: block.data, mimeType: isNonblank(block.mimeType) ? block.mimeType : 'image/png' }));
  if (images.length === 0) throw new ProviderError('malformed_response', MESSAGES.malformed_response);
  return { images };
}

module.exports = {
  DEFINITIONS,
  ProviderError,
  ROUTE_CAPABILITIES,
  STATUS,
  STATUS_LABELS,
  SUBSCRIPTION_LABEL,
  SUBSCRIPTION_IMAGE_LOGIN_ID,
  SUBSCRIPTION_PROVIDER_ID,
  SUBSCRIPTION_SELECTION_ID,
  UnsupportedParameterError,
  assertParameters,
  buildRoster,
  capabilitiesFor,
  classifiedSources,
  defaultModelOf,
  generate,
  labelOf,
  notReadyMessage,
  providerOf,
  qualifySelection,
  readiness,
  statusFor,
  subscriptionStatus,
};
