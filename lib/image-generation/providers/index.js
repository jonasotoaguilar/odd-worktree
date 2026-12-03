'use strict';
// T11 (S8 — image-generation): the three-provider image roster and its local status.
//
// The roster is exactly the providers Pi already knows:
// - `openai`: Pi's `openai` API key; the gpt-image family over the images wire.
// - `google`: Pi's `google` API key; Gemini image models over `:generateImages`.
// - `openrouter`: no adapter of ours; Pi's own image models, generated through
//   `ctx.modelRegistry.generateImages()` with the ids Pi lists.
//
// A fourth wire nobody configures in Pi is not offered. Readiness comes only from Pi's
// provider auth (`getProviderAuthStatus`, or `getProviderAuth` when that is all the
// host has). Nothing here reads an environment variable, opens a socket, starts a
// timer or prints a credential value: an entry carries the provider name and the
// `ready`/`no-key`/`no-login`/`unconfigured` status, never the key behind it.
//
// `openai` and `google` need an API key, so an OAuth-only `openai` login (Pi's
// plan-sharing ChatGPT login) is `no-key`: it has no images. `openrouter` accepts
// whichever credential Pi resolved for it. When Pi cannot tell us the credential kind,
// the entry is `unconfigured` rather than guessed.
//
// Entries declare their models, each model's capabilities and the parameters the
// provider can honour. `assertParameters()` refuses an unsupported parameter BEFORE a
// request is built; nothing is dropped silently. `generate()` is the one dispatch:
// adapters for openai/google, Pi's registry for openrouter.

const openai = require('./openai-wire.js');
const google = require('./gemini.js');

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

const API_KEY_SOURCES = new Set(['env', 'stored', 'command', 'api-key', 'api_key', 'apikey', 'key']);
const OAUTH_SOURCES = new Set(['oauth', 'oauth2', 'oidc']);

const OPENROUTER_PARAMETERS = Object.freeze(['prompt', 'aspectRatio', 'imageSize', 'images']);

const DEFINITIONS = Object.freeze([
  Object.freeze({
    id: openai.ID,
    label: openai.LABEL,
    hosted: false,
    credential: Object.freeze({ kind: 'api-key', provider: 'openai' }),
    defaultModel: openai.DEFAULT_MODEL,
    models: openai.MODELS,
    parameters: openai.PARAMETERS,
  }),
  Object.freeze({
    id: google.ID,
    label: google.LABEL,
    hosted: false,
    credential: Object.freeze({ kind: 'api-key', provider: 'google' }),
    defaultModel: google.DEFAULT_MODEL,
    models: google.MODELS,
    parameters: google.PARAMETERS,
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
  missing_prompt: 'The image request needs a prompt; nothing was sent.',
  invalid_image: 'The image reference is not usable; nothing was sent.',
  unknown_model: 'The image request has no model to run; nothing was sent.',
  unavailable: 'The Pi image registry is unavailable; nothing was sent.',
  request_failed: 'The image request failed; nothing was retried.',
  generation_failed: 'The image service did not finish a complete image; nothing was retried.',
  malformed_response: 'The image service answered with data this client does not accept.',
});

class ProviderError extends Error {
  constructor(code, message) {
    super(typeof message === 'string' ? message : MESSAGES[code] ?? MESSAGES.malformed_response);
    this.name = 'ProviderError';
    this.code = code;
  }
}

function safeParameter(parameter) {
  return typeof parameter === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(parameter) ? parameter : 'an unsupported parameter';
}

class UnsupportedParameterError extends ProviderError {
  constructor(provider, parameter) {
    const shown = safeParameter(parameter);
    super(
      'unsupported_parameter',
      `The ${provider} image provider cannot honour ${shown === 'an unsupported parameter' ? shown : `\`${shown}\``}; the request was not sent.`,
    );
    this.name = 'UnsupportedParameterError';
    this.parameter = parameter;
  }
}

function isNonblank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeSource(source) {
  return typeof source === 'string' ? source.trim().toLowerCase() : '';
}

function isApiKeySource(source) {
  return API_KEY_SOURCES.has(source);
}

function isOAuthSource(source) {
  return OAUTH_SOURCES.has(source);
}

// Read only what Pi's local auth status exposes. A missing status is not a guess:
// it is `known: false`, which the roster reports as `unconfigured`.
function readPiAuth(registry, providerId) {
  if (!registry || typeof registry !== 'object') return { known: false };
  const hasStatus = typeof registry.getProviderAuthStatus === 'function';
  let status;
  if (hasStatus) {
    try {
      status = registry.getProviderAuthStatus(providerId);
    } catch {
      return { known: false };
    }
    if (!status || typeof status !== 'object') return { known: false };
  }

  const configured = hasStatus ? status.configured === true : undefined;
  let auth;
  if (configured !== false && typeof registry.getProviderAuth === 'function') {
    try {
      auth = registry.getProviderAuth(providerId);
    } catch {
      auth = undefined;
    }
  }
  if (!hasStatus && (auth === undefined || auth === null)) return { known: false };

  const source = normalizeSource((auth && auth.source) ?? (status && status.source));
  const apiKey = auth && auth.auth && typeof auth.auth.apiKey === 'string' ? auth.auth.apiKey.trim() : '';
  return {
    known: true,
    configured: typeof configured === 'boolean' ? configured : Boolean(apiKey.length > 0 || source.length > 0),
    source,
    hasKey: apiKey.length > 0,
  };
}

function statusFor(definition, registry) {
  const auth = readPiAuth(registry, definition.credential.provider);
  if (!auth.known) return STATUS.UNCONFIGURED;

  if (definition.credential.kind === 'api-key') {
    // Pi's plan-sharing OAuth is not an API key and has no images.
    if (isOAuthSource(auth.source)) return STATUS.NO_KEY;
    if (auth.configured && (auth.hasKey || isApiKeySource(auth.source))) return STATUS.READY;
    if (!auth.configured) return STATUS.NO_KEY;
    return STATUS.UNCONFIGURED;
  }

  if (auth.configured) return STATUS.READY;
  if (isOAuthSource(auth.source)) return STATUS.NO_LOGIN;
  if (isApiKeySource(auth.source)) return STATUS.NO_KEY;
  return STATUS.UNCONFIGURED;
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
  if (!model || typeof model !== 'object') return '';
  if (typeof model.provider === 'string') return model.provider;
  if (model.provider && typeof model.provider.id === 'string') return model.provider.id;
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

// The full roster, in a stable order. Non-ready entries stay present so the command
// can show why they cannot be chosen.
function buildRoster({ registry } = {}) {
  return DEFINITIONS.map((definition) => entryFor(definition, registry));
}

function allowedParameters(entry, modelId) {
  const models = Array.isArray(entry.models) ? entry.models : [];
  const model = models.find((candidate) => candidate.id === modelId);
  const parameters = model && Array.isArray(model.parameters) ? model.parameters : entry.parameters;
  return new Set(Array.isArray(parameters) ? parameters : []);
}

// Refuse a parameter the chosen model cannot honour. `model` is selection, not a wire
// parameter, so it is ignored here. The caller's value is never echoed.
function assertParameters(entry, modelId, params) {
  if (!entry || typeof entry !== 'object') throw new ProviderError('unknown_provider');
  const input = params !== null && typeof params === 'object' ? params : {};
  if (!isNonblank(input.prompt)) throw new ProviderError('missing_prompt', MESSAGES.missing_prompt.replace('The image', `The ${entry.id} image`));
  const allowed = allowedParameters(entry, modelId);
  for (const [key, value] of Object.entries(input)) {
    if (key === 'model' || value === undefined) continue;
    if (!allowed.has(key)) throw new UnsupportedParameterError(entry.id, key);
  }
  return input;
}

function base64For(image) {
  if (!image || typeof image !== 'object') return '';
  if (typeof image.base64 === 'string' && image.base64.trim().length > 0) return image.base64;
  if (image.data instanceof Uint8Array) return Buffer.from(image.data).toString('base64');
  if (image.bytes instanceof Uint8Array) return Buffer.from(image.bytes).toString('base64');
  return '';
}

function registryInput(params) {
  const input = [{ type: 'text', text: params.prompt }];
  const images = Array.isArray(params.images) ? params.images : [];
  for (const image of images) {
    const data = base64For(image);
    if (data.length === 0) throw new ProviderError('invalid_image', MESSAGES.invalid_image);
    input.push({ type: 'image', data, mimeType: isNonblank(image.mimeType) ? image.mimeType : 'image/png' });
  }
  return input;
}

function registryOptions(params) {
  const options = {};
  if (isNonblank(params.aspectRatio)) options.aspectRatio = params.aspectRatio;
  if (isNonblank(params.imageSize)) options.size = params.imageSize;
  return options;
}

async function generateHosted(definition, entry, modelId, request) {
  const registry = request.registry;
  if (!isNonblank(modelId)) throw new ProviderError('unknown_model', MESSAGES.unknown_model);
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
  } catch {
    throw new ProviderError('request_failed', MESSAGES.request_failed);
  }
  if (!result || result.stopReason !== 'stop') {
    throw new ProviderError('generation_failed', MESSAGES.generation_failed);
  }
  const output = Array.isArray(result.output) ? result.output : [];
  const images = output
    .filter((block) => block && block.type === 'image' && typeof block.data === 'string')
    .map((block) => ({ base64: block.data, mimeType: isNonblank(block.mimeType) ? block.mimeType : 'image/png' }));
  if (images.length === 0) throw new ProviderError('malformed_response', MESSAGES.malformed_response);
  return { images };
}

// Generate through one roster entry. Parameters are refused before an adapter sees a
// request or Pi's registry is called. `apiKey` is only for openai/google; the roster
// status already decided whether Pi has one.
async function generate(providerId, request = {}) {
  const definition = DEFINITIONS.find((candidate) => candidate.id === providerId);
  if (!definition) throw new ProviderError('unknown_provider', MESSAGES.unknown_provider);
  const entry = entryFor(definition, request.registry);
  if (entry.status !== STATUS.READY) {
    throw new ProviderError('provider_not_ready', `The ${entry.id} image provider is ${entry.statusLabel}; nothing was sent.`);
  }
  const params = request.params !== null && typeof request.params === 'object' ? request.params : {};
  const modelId = isNonblank(request.model) ? request.model : entry.defaultModel;
  assertParameters(entry, modelId, params);
  if (definition.hosted) return generateHosted(definition, entry, modelId, { ...request, params });
  const adapter = ADAPTERS.get(providerId);
  return adapter.generate({ ...request, model: modelId, params });
}

module.exports = {
  DEFINITIONS,
  ProviderError,
  STATUS,
  STATUS_LABELS,
  UnsupportedParameterError,
  assertParameters,
  buildRoster,
  generate,
  statusFor,
};
