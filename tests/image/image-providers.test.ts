'use strict';
// T11 (S8 — image-generation): the three-provider roster, its Pi-owned readiness, the
// openai/google adapters and the Pi-hosted openrouter route. Every credential is a
// synthetic value injected through Pi's provider registry; this suite never reads a
// credential file, calls a provider or starts a timer. It also covers T6/T11's settings
// read precedence and the one atomic, neighbour-preserving write `/image-generation` uses.

const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const settings = require('../../lib/image-generation/settings.ts');
const providers = require('../../lib/image-generation/providers/index.ts');

const SYNTHETIC_KEY = 'synthetic-key-value-that-must-never-be-printed';
const OAUTH_TOKEN = 'synthetic-oauth-token-that-must-never-be-printed';
const OPENROUTER_MODELS = [
  {
    provider: 'openrouter',
    id: 'google/gemini-2.5-flash-image',
    name: 'Gemini 2.5 Flash Image',
    type: 'image',
    input: ['text', 'image'],
  },
  {
    provider: 'openrouter',
    id: 'black-forest-labs/flux.2-pro',
    name: 'FLUX 2 Pro',
    type: 'image',
    input: ['text'],
  },
  {
    provider: 'radius',
    id: 'gemini-3-pro-image',
    name: 'Nano Banana Pro',
    type: 'image',
    input: ['text', 'image'],
  },
];

const scratch = [];
function scratchDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odd-image-providers-'));
  scratch.push(dir);
  return dir;
}

after(() => {
  for (const dir of scratch) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* the OS temp directory owns what it cannot remove */
    }
  }
});

// S32: Pi's REAL credential shape, and the whole vocabulary a double in this suite may use.
// `getProviderAuthStatus(id)` answers `{ configured, source?, label? }` where `source` is one of these
// six literals — never `oauth` — and whether that credential is an OAuth login is a SECOND question,
// `isUsingOAuth(model)`, which Pi reads as `model.provider` and nothing else.
const REAL_SOURCES = Object.freeze([
  'stored',
  'runtime',
  'environment',
  'fallback',
  'models_json_key',
  'models_json_command',
]);
// The two ids whose only credential is an OAuth login: this is also the reader's fixed fallback rule.
const OAUTH_ONLY_IDS = Object.freeze(['codex-images', 'openai-codex']);

function registry({ statuses = {}, auths = {}, models = [], oauth = {}, withOAuth = true }: any = {}) {
  const calls = { status: [], auth: [], list: 0, generate: [], oauth: [] };
  const stub: any = {
    calls,
    getProviderAuthStatus(provider) {
      calls.status.push(provider);
      const value = statuses[provider];
      if (value instanceof Error) throw value;
      return value === undefined ? { configured: false } : value;
    },
    getProviderAuth(provider) {
      calls.auth.push(provider);
      const value = auths[provider];
      if (value instanceof Error) throw value;
      return value;
    },
    getModelsOfType(type) {
      calls.list += 1;
      return type === 'image' ? models : [];
    },
    async generateImages(model, context, options) {
      calls.generate.push({ model, context, options });
      return {
        stopReason: 'stop',
        output: [{ type: 'image', data: Buffer.from('hosted-image').toString('base64'), mimeType: 'image/png' }],
      };
    },
  };
  if (withOAuth) {
    stub.isUsingOAuth = (model) => {
      calls.oauth.push(model);
      // Pi 1.8 reads only `model.provider`, so this double refuses anything wider: a reader that
      // passed a full model would fail here instead of quietly working against Pi's real code.
      assert.deepEqual(Object.keys(model ?? {}), ['provider'], 'isUsingOAuth is asked with { provider } only');
      return Object.prototype.hasOwnProperty.call(oauth, model.provider)
        ? oauth[model.provider]
        : OAUTH_ONLY_IDS.includes(model.provider);
    };
  }
  return stub;
}

function readyRegistry(overrides: any = {}) {
  return registry({
    statuses: {
      openai: { configured: true, source: 'environment' },
      google: { configured: true, source: 'stored' },
      openrouter: { configured: true, source: 'models_json_key' },
      ...(overrides.statuses ?? {}),
    },
    oauth: overrides.oauth ?? {},
    withOAuth: overrides.withOAuth !== false,
    auths: {
      openai: { source: 'OPENAI_API_KEY', auth: { apiKey: SYNTHETIC_KEY } },
      google: { source: 'stored', auth: { apiKey: SYNTHETIC_KEY } },
      openrouter: { source: 'stored', auth: { apiKey: SYNTHETIC_KEY } },
      ...(overrides.auths ?? {}),
    },
    models: overrides.models ?? OPENROUTER_MODELS,
  });
}

function response(body, { status = 200, text }: any = {}) {
  const payload = text ?? JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => payload,
    body: { cancel() {} },
  };
}

function statusOf(roster, id) {
  return roster.find((entry) => entry.id === id)?.status;
}

describe('the roster is exactly the three providers Pi knows', () => {
  test('openai, google and openrouter, with openrouter hosted by Pi', () => {
    const roster = providers.buildRoster({ registry: readyRegistry() });
    assert.deepEqual(roster.map((entry) => entry.id), ['openai', 'google', 'openrouter']);
    assert.equal(roster.find((entry) => entry.id === 'openrouter').hosted, true);
    assert.equal(roster.find((entry) => entry.id === 'openai').hosted, false);
    assert.equal(roster.find((entry) => entry.id === 'google').hosted, false);
    for (const gone of ['dashscope', 'seedream', 'bytedance', 'radius']) {
      assert.equal(roster.some((entry) => entry.id === gone), false, `${gone} is not in this roster`);
    }
  });

  test('each entry declares its Pi credential, models, capabilities and parameters', () => {
    const roster = providers.buildRoster({ registry: readyRegistry() });
    const byId = Object.fromEntries(roster.map((entry) => [entry.id, entry]));

    assert.equal(byId.openai.credential.kind, 'api-key');
    assert.equal(byId.openai.credential.name, 'openai');
    assert.equal(byId.openai.defaultModel, 'gpt-image-1');
    assert.ok(byId.openai.parameters.includes('quality'));
    assert.ok(byId.openai.models.every((model) => model.id.startsWith('gpt-image-')));
    assert.ok(byId.openai.models[0].capabilities.includes('image-edit'));

    assert.equal(byId.google.credential.kind, 'api-key');
    assert.equal(byId.google.credential.name, 'google');
    assert.deepEqual(byId.google.parameters, ['prompt', 'aspectRatio', 'imageSize', 'n']);
    assert.ok(byId.google.models.length > 0);
    assert.ok(byId.google.models[0].capabilities.includes('text-to-image'));

    assert.equal(byId.openrouter.credential.kind, 'pi');
    assert.equal(byId.openrouter.credential.name, 'openrouter');
    assert.deepEqual(byId.openrouter.models.map((model) => model.id), [
      'google/gemini-2.5-flash-image',
      'black-forest-labs/flux.2-pro',
    ]);
    assert.deepEqual(byId.openrouter.models[0].capabilities, ['text-to-image', 'image-edit']);
  });

  test('openrouter models are whichever ids Pi lists, never a hard-coded copy', () => {
    const roster = providers.buildRoster({
      registry: readyRegistry({
        models: [{ provider: 'openrouter', id: 'someone/new-image-model', name: 'New Image', input: ['text'] }],
      }),
    });
    const openrouter = roster.find((entry) => entry.id === 'openrouter');
    assert.deepEqual(openrouter.models.map((model) => model.id), ['someone/new-image-model']);
    assert.equal(openrouter.defaultModel, 'someone/new-image-model');
  });
});

describe('the stored pick is attributed only when it is provider-qualified', () => {
  test('a qualified id of any of the four providers is accepted as it is', () => {
    const cases = [
      'codex:gpt-6.2-sol',
      'openai:gpt-image-1',
      'google:gemini-2.5-flash-image',
      'openrouter:black-forest-labs/flux.2-pro',
    ];
    for (const stored of cases) assert.equal(providers.qualifySelection(stored), stored, stored);
    assert.equal(providers.qualifySelection('  codex:gpt-6.2-sol  '), 'codex:gpt-6.2-sol', 'surrounding space is not part of the value');
  });

  test('a bare id is attributed from a static list, and refused when it cannot be', () => {
    assert.equal(providers.qualifySelection('gpt-image-1'), 'openai:gpt-image-1');
    assert.equal(providers.qualifySelection('gemini-2.5-flash-image'), 'google:gemini-2.5-flash-image');
    // A codex routing id lives in Pi's catalog at selection time, so a bare one is never guessed at.
    for (const stored of ['gpt-6.2-sol', 'gpt-6-astra', 'dall-e-9', 'chatgpt-subscription']) {
      assert.equal(providers.qualifySelection(stored), '', stored);
    }
  });

  test('a qualified id this build cannot dispatch is not advertised', () => {
    for (const stored of ['codex:', 'openai:', 'openai:   ', 'openai:gpt-image-9', 'google:gemini-9', 'nowhere:model', ':gpt-image-1', '']) {
      assert.equal(providers.qualifySelection(stored), '', JSON.stringify(stored));
    }
    for (const stored of [undefined, null, 42, {}]) {
      assert.equal(providers.qualifySelection(stored), '', JSON.stringify(stored));
    }
  });
});

describe('readiness comes only from Pi provider auth', () => {
  test('a configured credential is ready, an absent one is no key, an unreadable registry is unconfigured', () => {
    const roster = providers.buildRoster({
      registry: registry({
        statuses: {
          openai: { configured: true, source: 'environment' },
          google: { configured: false, source: 'stored' },
          openrouter: {},
        },
        auths: { openai: { source: 'OPENAI_API_KEY', auth: { apiKey: SYNTHETIC_KEY } } },
        models: OPENROUTER_MODELS,
      }),
    });
    assert.equal(statusOf(roster, 'openai'), 'ready');
    assert.equal(statusOf(roster, 'google'), 'no-key');
    assert.equal(statusOf(roster, 'openrouter'), 'unconfigured');
    assert.equal(roster.find((entry) => entry.id === 'google').statusLabel, 'no key');
    assert.equal(roster.find((entry) => entry.id === 'openrouter').statusLabel, 'unconfigured');
  });

  test('an OAuth-only openai login is no-key: the plan-sharing login has no images', () => {
    const roster = providers.buildRoster({
      registry: registry({
        statuses: {
          openai: { configured: true, source: 'stored' },
          google: { configured: true, source: 'environment' },
          openrouter: { configured: true, source: 'stored' },
        },
        // Pi's plan-sharing login is a STORED OAuth credential: only isUsingOAuth tells them apart.
        oauth: { openai: true },
        models: OPENROUTER_MODELS,
      }),
    });
    assert.equal(statusOf(roster, 'openai'), 'no-key');
    assert.equal(statusOf(roster, 'google'), 'ready');
    assert.equal(statusOf(roster, 'openrouter'), 'ready');
  });

  test('each provider reports no-key when Pi has no usable key for it', () => {
    const roster = providers.buildRoster({
      registry: registry({
        statuses: {
          // A stored credential that does not resolve, a configured OAuth login, and no credential.
          openai: { configured: false, source: 'stored' },
          google: { configured: true, source: 'stored' },
          openrouter: { configured: false },
        },
        oauth: { google: true },
        models: OPENROUTER_MODELS,
      }),
    });
    assert.equal(statusOf(roster, 'openai'), 'no-key');
    assert.equal(statusOf(roster, 'google'), 'no-key');
    assert.equal(statusOf(roster, 'openrouter'), 'no-key');
  });

  test('a provider Pi cannot describe is unconfigured rather than guessed', () => {
    const noRegistry = providers.buildRoster();
    assert.deepEqual(noRegistry.map((entry) => entry.status), [
      'unconfigured',
      'unconfigured',
      'unconfigured',
    ]);

    const throwing = registry({
      statuses: {
        openai: new Error('host failure'),
        google: { configured: true },
        openrouter: {},
      },
    });
    const roster = providers.buildRoster({ registry: throwing });
    assert.equal(statusOf(roster, 'openai'), 'unconfigured');
    assert.equal(statusOf(roster, 'google'), 'unconfigured', 'configured with no source Pi declares is not a credential');
    assert.equal(statusOf(roster, 'openrouter'), 'unconfigured');
  });

  test('a key value is never in an entry: only the provider name and its status', () => {
    const roster = providers.buildRoster({ registry: readyRegistry() });
    const serialized = JSON.stringify(roster);
    assert.equal(serialized.includes(SYNTHETIC_KEY), false);
    assert.equal(serialized.includes(OAUTH_TOKEN), false);
    for (const entry of roster) {
      assert.equal(Object.prototype.hasOwnProperty.call(entry.credential, 'key'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(entry.credential, 'apiKey'), false);
    }
  });

  test('no status path reaches the network', () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = () => {
      calls += 1;
      throw new Error('network must not be used for status');
    };
    try {
      providers.buildRoster({ registry: readyRegistry() });
      providers.buildRoster();
      providers.statusFor(providers.DEFINITIONS[0], readyRegistry());
      providers.statusFor(providers.DEFINITIONS[2], readyRegistry());
    } finally {
      if (original === undefined) delete globalThis.fetch;
      else globalThis.fetch = original;
    }
    assert.equal(calls, 0);
  });

  test('status never resolves a credential and never calls getProviderAuth', () => {
    let resolutions = 0;
    const statusOnly = {
      getProviderAuthStatus() {
        return { configured: true, source: 'environment' };
      },
      getProviderAuth() {
        resolutions += 1;
        return { source: 'OPENAI_API_KEY', auth: { apiKey: SYNTHETIC_KEY } };
      },
    };
    const roster = providers.buildRoster({ registry: statusOnly });
    assert.equal(statusOf(roster, 'openai'), 'ready');
    assert.equal(resolutions, 0, 'status must not resolve a credential');

    const noStatus = {
      getProviderAuth() {
        resolutions += 1;
        return { source: 'OPENAI_API_KEY', auth: { apiKey: SYNTHETIC_KEY } };
      },
    };
    assert.deepEqual(providers.buildRoster({ registry: noStatus }).map((entry) => entry.status), [
      'unconfigured',
      'unconfigured',
      'unconfigured',
    ]);
    assert.equal(resolutions, 0, 'a host without a local status is unconfigured, never resolved');
  });
});

// --- S32: the credential state Pi 1.8 really reports ---------------------------------------
// The user was signed into `codex-images` and the picker still said `no login`, because this reader
// only accepted `oauth` as a login source and Pi never sends it. These cases are the real shapes.
describe('the subscription route reads a stored OAuth login, not a source Pi never sends', () => {
  const subscription = (id, status, oauth = {}) =>
    providers.subscriptionStatus(registry({ statuses: { [id]: status }, oauth }));

  test("the user's case: codex-images stored and configured OAuth is ready", () => {
    assert.equal(subscription('codex-images', { configured: true, source: 'stored' }, { 'codex-images': true }), 'ready');
  });

  test('openai-codex stored and configured OAuth is ready too', () => {
    assert.equal(subscription('openai-codex', { configured: true, source: 'stored' }, { 'openai-codex': true }), 'ready');
  });

  test('a configured codex-images whose credential is not an OAuth login is no login', () => {
    const answer = { configured: true, source: 'environment' };
    assert.equal(subscription('codex-images', answer, { 'codex-images': false }), 'no-login');
  });

  test('a stored credential that does not resolve is no login, never ready', () => {
    assert.equal(subscription('codex-images', { configured: false, source: 'stored' }, { 'codex-images': true }), 'no-login');
    assert.equal(subscription('codex-images', { configured: false }), 'no-login');
  });

  test('the route is ready when EITHER login is configured', () => {
    const both = registry({
      statuses: {
        'codex-images': { configured: false, source: 'stored' },
        'openai-codex': { configured: true, source: 'stored' },
      },
      oauth: { 'openai-codex': true },
    });
    assert.equal(providers.subscriptionStatus(both), 'ready');
  });

  test('a registry that cannot answer is unconfigured', () => {
    assert.equal(providers.subscriptionStatus(undefined), 'unconfigured');
    assert.equal(providers.subscriptionStatus({}), 'unconfigured');
    assert.equal(
      providers.subscriptionStatus(registry({ statuses: { 'codex-images': new Error('host failure'), 'openai-codex': new Error('host failure') } })),
      'unconfigured',
    );
    assert.equal(providers.subscriptionStatus({ getProviderAuthStatus: () => null }), 'unconfigured');
  });
});

describe('a key provider is ready on any configured non-OAuth credential', () => {
  const status = (providerId, answer, oauth = {}) => {
    const definition = providers.DEFINITIONS.find((candidate) => candidate.id === providerId);
    return providers.statusFor(definition, registry({ statuses: { [providerId]: answer }, oauth }));
  };

  test('a key in the environment is ready, not unconfigured', () => {
    assert.equal(status('openai', { configured: true, source: 'environment' }), 'ready');
  });

  test('a key in models.json is ready, whether literal or a command', () => {
    assert.equal(status('google', { configured: true, source: 'models_json_key' }), 'ready');
    assert.equal(status('openrouter', { configured: true, source: 'models_json_command' }), 'ready');
  });

  test('a runtime or fallback credential is ready as well', () => {
    assert.equal(status('openai', { configured: true, source: 'runtime' }), 'ready');
    assert.equal(status('openai', { configured: true, source: 'fallback' }), 'ready');
  });

  test('a stored credential is a key only when isUsingOAuth says it is not', () => {
    assert.equal(status('openai', { configured: true, source: 'stored' }, { openai: false }), 'ready');
    assert.equal(status('openai', { configured: true, source: 'stored' }, { openai: true }), 'no-key');
  });

  test('configured:false is no key, and a registry that cannot answer is unconfigured', () => {
    assert.equal(status('openai', { configured: false, source: 'stored' }), 'no-key');
    assert.equal(status('openai', { configured: false }), 'no-key');
    assert.equal(status('openai', { configured: true, source: 'mystery' }), 'unconfigured');
    assert.equal(status('openai', new Error('host failure')), 'unconfigured');
  });
});

describe('without isUsingOAuth the reader falls back to the fixed rule per provider kind', () => {
  const statuses = {
    'codex-images': { configured: true, source: 'stored' },
    'openai-codex': { configured: true, source: 'stored' },
    openai: { configured: true, source: 'stored' },
    google: { configured: true, source: 'stored' },
    openrouter: { configured: true, source: 'stored' },
  };

  test('the two subscription ids are OAuth logins and the three key providers are keys', () => {
    const fallback = registry({ statuses, withOAuth: false });
    assert.equal(providers.subscriptionStatus(fallback), 'ready', 'the subscription ids are OAuth-only logins');
    assert.deepEqual(providers.buildRoster({ registry: fallback }).map((entry) => entry.status), [
      'ready',
      'ready',
      'ready',
    ], 'and the key providers are keys');
  });

  test('an isUsingOAuth that throws or answers a non-boolean falls back too, never guesses', () => {
    for (const answer of [() => { throw new Error('host failure'); }, () => 'yes', () => undefined]) {
      const partial: any = registry({ statuses, withOAuth: false });
      partial.isUsingOAuth = answer;
      assert.equal(providers.subscriptionStatus(partial), 'ready');
      assert.equal(providers.statusFor(providers.DEFINITIONS[0], partial), 'ready');
    }
  });
});

describe('the legacy source spellings stay accepted as the same facts', () => {
  const openaiStatus = (answer, oauth = { openai: false }) =>
    providers.statusFor(providers.DEFINITIONS[0], registry({ statuses: { openai: answer }, oauth }));

  test('env, command, api-key, api_key, apikey and key are still credentials', () => {
    for (const source of ['env', 'command', 'api-key', 'api_key', 'apikey', 'key', 'stored', 'ENVIRONMENT']) {
      assert.equal(openaiStatus({ configured: true, source }), 'ready', source);
    }
  });

  test('oauth, oauth2 and oidc are still logins, so a key provider answers no key', () => {
    for (const source of ['oauth', 'oauth2', 'oidc', 'OAuth']) {
      assert.equal(openaiStatus({ configured: true, source }), 'no-key', source);
    }
  });

  test('a legacy oauth spelling makes the subscription ready', () => {
    const answer = { configured: true, source: 'oauth' };
    assert.equal(providers.subscriptionStatus(registry({ statuses: { 'codex-images': answer } })), 'ready');
  });
});

describe('a parameter the provider cannot honour is refused before any request', () => {
  const cases = [
    ['openai', 'gpt-image-1', 'aspectRatio', '16:9'],
    ['google', 'gemini-2.5-flash-image', 'quality', 'high'],
    ['openrouter', 'google/gemini-2.5-flash-image', 'quality', 'high'],
  ];

  for (const [providerId, model, parameter, value] of cases) {
    test(`${providerId} refuses ${parameter} without a request`, async () => {
      const registryStub = readyRegistry();
      let fetchCalls = 0;
      await assert.rejects(
        providers.generate(providerId, {
          registry: registryStub,
          model,
          params: { prompt: 'a fox', [parameter]: value },
          fetchImpl: () => {
            fetchCalls += 1;
            return response({ data: [] });
          },
        }),
        (error) => {
          assert.equal(error.code, 'unsupported_parameter');
          assert.equal(error.name, 'UnsupportedParameterError');
          assert.match(error.message, new RegExp(parameter));
          assert.equal(error.message.includes(String(value)), false, 'the refused value is not echoed');
          return true;
        },
      );
      assert.equal(fetchCalls, 0);
      assert.equal(registryStub.calls.generate.length, 0);
    });
  }

  test('an unknown parameter is refused too, and a non-ready provider sends nothing', async () => {
    await assert.rejects(
      providers.generate('openai', {
        registry: readyRegistry(),
        params: { prompt: 'a fox', seed: 42 },
      }),
      (error) => error.code === 'unsupported_parameter' && /seed/.test(error.message),
    );

    await assert.rejects(
      providers.generate('openai', {
        registry: registry({ statuses: { openai: { configured: false, source: 'stored' } } }),
        params: { prompt: 'a fox' },
      }),
      (error) => error.code === 'provider_not_ready' && /no key/.test(error.message),
    );
  });

  test('google refuses a size other than 1K, 2K or 4K before the request', async () => {
    let fetchCalls = 0;
    await assert.rejects(
      providers.generate('google', {
        registry: readyRegistry(),
        params: { prompt: 'a fox', imageSize: '3K' },
        fetchImpl: () => {
          fetchCalls += 1;
          return response({ generatedImages: [] });
        },
      }),
      (error) => error.code === 'invalid_parameter',
    );
    assert.equal(fetchCalls, 0);
  });
});

describe('the openai images wire', () => {
  test('text generation posts JSON to /images/generations with the Pi key', async () => {
    const calls = [];
    const result = await providers.generate('openai', {
      registry: readyRegistry(),
      model: 'gpt-image-1',
      params: { prompt: 'a red fox', quality: 'high', size: '1024x1024', n: 2, outputFormat: 'webp' },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return response({ data: [{ b64_json: 'aW1hZ2U=', revised_prompt: 'a fox' }] });
      },
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.openai.com/v1/images/generations');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers.authorization, `Bearer ${SYNTHETIC_KEY}`);
    assert.equal(calls[0].init.redirect, 'error');
    const sent = JSON.parse(calls[0].init.body);
    assert.deepEqual(sent, {
      model: 'gpt-image-1',
      prompt: 'a red fox',
      n: 2,
      size: '1024x1024',
      quality: 'high',
      output_format: 'webp',
    });
    assert.equal(Object.prototype.hasOwnProperty.call(sent, 'response_format'), false);
    assert.deepEqual(result.images, [
      { base64: 'aW1hZ2U=', mimeType: 'image/webp', revisedPrompt: 'a fox' },
    ]);
  });

  test('input images post multipart to /images/edits', async () => {
    const calls = [];
    await providers.generate('openai', {
      registry: readyRegistry(),
      model: 'gpt-image-1',
      params: {
        prompt: 'make it blue',
        quality: 'high',
        images: [{ bytes: Buffer.from('input-image'), mimeType: 'image/png' }],
      },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return response({ data: [{ b64_json: 'ZWRpdGVk' }] });
      },
    });

    assert.equal(calls[0].url, 'https://api.openai.com/v1/images/edits');
    assert.ok(calls[0].init.body instanceof FormData);
    assert.equal(calls[0].init.body.get('model'), 'gpt-image-1');
    assert.equal(calls[0].init.body.get('prompt'), 'make it blue');
    assert.equal(calls[0].init.body.get('quality'), 'high');
    assert.equal(calls[0].init.body.get('response_format'), null);
    assert.equal(calls[0].init.redirect, 'error');
    assert.equal(calls[0].init.body.get('image').name, 'input-1.png');
    assert.equal(calls[0].init.headers.authorization, `Bearer ${SYNTHETIC_KEY}`);
  });

  test('a refused answer is one fixed code and never its body', async () => {
    const secretBody = 'provider-secret-body-must-not-be-printed';
    await assert.rejects(
      providers.generate('openai', {
        registry: readyRegistry(),
        params: { prompt: 'a fox' },
        fetchImpl: async () => response(undefined, { status: 500, text: secretBody }),
      }),
      (error) => {
        assert.equal(error.code, 'backend_rejected');
        assert.equal(error.message.includes(secretBody), false);
        assert.equal(error.message.includes(SYNTHETIC_KEY), false);
        return true;
      },
    );
  });
});

describe('the google Gemini images wire', () => {
  test('posts aspectRatio and 1K/2K/4K to models/<id>:generateImages with the key in a header', async () => {
    const calls = [];
    const result = await providers.generate('google', {
      registry: readyRegistry(),
      model: 'gemini-2.5-flash-image',
      params: { prompt: 'a red fox', aspectRatio: '16:9', imageSize: '2K', n: 2 },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return response({ generatedImages: [{ image: { imageBytes: 'Z29vZ2xl', mimeType: 'image/png' } }] });
      },
    });

    assert.equal(
      calls[0].url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateImages',
    );
    assert.equal(calls[0].init.headers['x-goog-api-key'], SYNTHETIC_KEY);
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      prompt: 'a red fox',
      imageGenerationConfig: { numberOfImages: 2, aspectRatio: '16:9', imageSize: '2K' },
    });
    assert.deepEqual(result.images, [{ base64: 'Z29vZ2xl', mimeType: 'image/png' }]);
  });
});

describe('openrouter is delegated to Pi image models', () => {
  test('uses the id Pi lists and passes only the supported image options', async () => {
    const registryStub = readyRegistry();
    const result = await providers.generate('openrouter', {
      registry: registryStub,
      model: 'google/gemini-2.5-flash-image',
      params: { prompt: 'a red fox', aspectRatio: '16:9', imageSize: '2K' },
    });

    assert.equal(registryStub.calls.generate.length, 1);
    assert.deepEqual(registryStub.calls.generate[0], {
      model: { provider: 'openrouter', id: 'google/gemini-2.5-flash-image' },
      context: { input: [{ type: 'text', text: 'a red fox' }] },
      options: { aspectRatio: '16:9', size: '2K' },
    });
    assert.deepEqual(result.images, [{ base64: Buffer.from('hosted-image').toString('base64'), mimeType: 'image/png' }]);
  });

  test('carries input images as Pi image blocks', async () => {
    const registryStub = readyRegistry();
    await providers.generate('openrouter', {
      registry: registryStub,
      model: 'google/gemini-2.5-flash-image',
      params: {
        prompt: 'make it blue',
        images: [{ bytes: Buffer.from('reference'), mimeType: 'image/jpeg' }],
      },
    });
    assert.deepEqual(registryStub.calls.generate[0].context.input, [
      { type: 'text', text: 'make it blue' },
      { type: 'image', data: Buffer.from('reference').toString('base64'), mimeType: 'image/jpeg' },
    ]);
  });
});

describe('image settings read Pi documents and write one key atomically', () => {
  function settingsFixture() {
    const root = scratchDir();
    const agent = path.join(root, 'agent');
    const cwd = path.join(root, 'project');
    fs.mkdirSync(agent, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    return {
      root,
      agent,
      cwd,
      env: { PI_CODING_AGENT_DIR: agent },
      trusted: { cwd, isProjectTrusted: () => true },
      untrusted: { cwd, isProjectTrusted: () => false },
      globalFile: path.join(agent, 'settings.json'),
      projectFile: path.join(cwd, '.pi', 'settings.json'),
    };
  }

  function writeDocument(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  }

  function readDocument(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  test('project over global, never an untrusted project, and a per-call value wins last', () => {
    const fixture = settingsFixture();
    writeDocument(fixture.globalFile, {
      theme: 'dark',
      [settings.NAMESPACE]: { saveDir: '/global', model: 'global-model', outputFormat: 'png' },
    });
    writeDocument(fixture.projectFile, {
      [settings.NAMESPACE]: { saveDir: '/project', outputFormat: 'jpeg' },
    });

    assert.deepEqual(
      settings.readImageSettings({ ctx: fixture.trusted, env: fixture.env }),
      { saveDir: '/project', model: 'global-model', outputFormat: 'jpeg' },
    );
    assert.deepEqual(
      settings.readImageSettings({ ctx: fixture.untrusted, env: fixture.env }),
      { saveDir: '/global', model: 'global-model', outputFormat: 'png' },
    );

    const effective = settings.effectiveImageSettings({
      ctx: fixture.trusted,
      env: fixture.env,
      overrides: { saveDir: '/call', background: 'transparent' },
    });
    assert.deepEqual(effective, {
      saveDir: '/call',
      model: 'global-model',
      outputFormat: 'jpeg',
      background: 'transparent',
    });
    assert.equal(settings.SETTING_KEYS.includes('save'), false, 'S7 has a destination, not a save-mode matrix');
  });

  test('the documents win for the keys they hold, and pi.getSettings() supplies the rest', () => {
    const fixture = settingsFixture();
    writeDocument(fixture.globalFile, {
      [settings.NAMESPACE]: { saveDir: '/documents', model: 'document-model' },
    });
    const pi = {
      getSettings: () => ({
        [settings.NAMESPACE]: {
          saveDir: '/tmp/pi',
          model: 'pi-model',
          transport: 'images',
          outputFormat: 'webp',
          background: 'auto',
          unknownKey: 'ignored',
        },
      }),
    };
    // One case, both halves: the picker writes these files, so a key a document holds comes from the
    // document even while the host keeps answering its pre-pick snapshot; every key no document holds
    // still comes from the host's own merged view.
    assert.deepEqual(settings.readImageSettings({ pi, ctx: fixture.untrusted, env: fixture.env }), {
      saveDir: '/documents',
      model: 'document-model',
      transport: 'images',
      outputFormat: 'webp',
      background: 'auto',
    });
  });

  test('a throwing host settings API falls back to the documents', () => {
    const fixture = settingsFixture();
    writeDocument(fixture.globalFile, { [settings.NAMESPACE]: { model: 'document-model' } });
    const pi = {
      getSettings() {
        throw new Error('host settings unavailable');
      },
    };
    assert.deepEqual(settings.readImageSettings({ pi, ctx: fixture.untrusted, env: fixture.env }), {
      model: 'document-model',
    });
  });

  test('a global write preserves a neighbouring top-level key and unknown block keys', () => {
    const fixture = settingsFixture();
    writeDocument(fixture.globalFile, {
      theme: 'dark',
      packages: ['one'],
      [settings.NAMESPACE]: { model: 'old-model', saveDir: '/old', future: { keep: true } },
    });

    const result = settings.writeImageSetting({
      document: 'global',
      key: 'model',
      value: 'gpt-image-1',
      ctx: fixture.untrusted,
      env: fixture.env,
    });
    assert.deepEqual(result, {
      document: 'global',
      path: fixture.globalFile,
      key: 'model',
      value: 'gpt-image-1',
    });

    assert.deepEqual(readDocument(fixture.globalFile), {
      theme: 'dark',
      packages: ['one'],
      [settings.NAMESPACE]: { model: 'gpt-image-1', saveDir: '/old', future: { keep: true } },
    });
  });

  test('an untrusted project write is refused and creates nothing', () => {
    const fixture = settingsFixture();
    assert.throws(
      () => settings.writeImageSetting({
        document: 'project',
        key: 'model',
        value: 'gpt-image-1',
        ctx: fixture.untrusted,
        env: fixture.env,
      }),
      (error) => error.code === 'untrusted_project',
    );
    assert.equal(fs.existsSync(fixture.projectFile), false);
  });

  test('an unknown key or invalid value is refused before the document is touched', () => {
    const fixture = settingsFixture();
    const before = `${JSON.stringify({ theme: 'dark', [settings.NAMESPACE]: { model: 'old-model' } }, null, 2)}\n`;
    fs.writeFileSync(fixture.globalFile, before, 'utf8');

    assert.throws(
      () => settings.writeImageSetting({ key: 'bogus', value: 'x', env: fixture.env }),
      (error) => error.code === 'invalid_key',
    );
    assert.throws(
      () => settings.writeImageSetting({ key: 'save', value: 'project', env: fixture.env }),
      (error) => error.code === 'invalid_key',
    );
    assert.throws(
      () => settings.writeImageSetting({ key: 'outputFormat', value: 'gif', env: fixture.env }),
      (error) => error.code === 'invalid_value',
    );
    assert.throws(
      () => settings.writeImageSetting({ key: 'saveDir', value: '   ', env: fixture.env }),
      (error) => error.code === 'invalid_value',
    );
    assert.equal(fs.readFileSync(fixture.globalFile, 'utf8'), before);
  });

  test('a failed rename leaves the previous document byte-for-byte and no temporary file', () => {
    const fixture = settingsFixture();
    const before = `${JSON.stringify({ theme: 'dark', [settings.NAMESPACE]: { model: 'old-model' } }, null, 2)}\n`;
    fs.writeFileSync(fixture.globalFile, before, 'utf8');
    const failingFs = {
      ...fs,
      renameSync() {
        const error: any = new Error('injected rename failure');
        error.code = 'EIO';
        throw error;
      },
    };

    assert.throws(
      () => settings.writeImageSetting({
        document: 'global',
        key: 'model',
        value: 'gpt-image-1',
        env: fixture.env,
        fs: failingFs,
      }),
      (error) => error.code === 'write_failed' && error.message !== 'injected rename failure',
    );
    assert.equal(fs.readFileSync(fixture.globalFile, 'utf8'), before);
    assert.deepEqual(
      fs.readdirSync(fixture.agent).filter((name) => name.endsWith('.tmp')),
      [],
    );
  });
});

// --- T32 (S30): the one route capability table the tool, this roster and the docs read ----------
describe('the route capability table says what each route can really do', () => {
  test('native alpha is the subscription and the openai images wire, and nothing else', () => {
    for (const id of ['codex', 'openai']) {
      const capabilities = providers.capabilitiesFor(id);
      assert.equal(capabilities.nativeAlpha, true, `${id} carries an alpha-carrying format and a background option`);
      assert.equal(capabilities.choosesFormat, true, `${id} chooses the output format`);
      assert.equal(capabilities.wireBackground, true, `${id} puts an accepted background on the wire`);
      assert.deepEqual(capabilities.formats, ['png', 'jpeg', 'webp'], `${id} answers any of the three formats`);
    }
    for (const id of ['google', 'openrouter', 'local']) {
      const capabilities = providers.capabilitiesFor(id);
      assert.equal(capabilities.nativeAlpha, false, `${id} has no alpha option`);
      assert.equal(capabilities.choosesFormat, false, `${id} cannot choose the format`);
      assert.equal(capabilities.wireBackground, false, `${id} has no background option to send`);
      assert.deepEqual(capabilities.formats, ['png'], `${id} returns png and nothing else`);
    }
  });

  test('reference images are read by the subscription, the openai wire and openrouter (per model), and by nothing else', () => {
    for (const id of ['codex', 'openai', 'openrouter']) {
      assert.equal(providers.capabilitiesFor(id).imageReferences, true, `${id} can carry an input image`);
    }
    for (const id of ['google', 'local']) {
      assert.equal(providers.capabilitiesFor(id).imageReferences, false, `${id} cannot, so a call that names one is refused`);
    }
  });

  test('an id this build cannot dispatch has no capabilities at all, never a default', () => {
    for (const id of ['', 'nope', 'local:sd15', null, undefined, 7]) {
      assert.equal(providers.capabilitiesFor(id), null, `${JSON.stringify(id)} is not a route this build knows`);
    }
  });

  test('the openai wire forwards the two options under the names it declares', async () => {
    const calls = [];
    await providers.generate('openai', {
      registry: readyRegistry(),
      model: 'gpt-image-1',
      params: { prompt: 'a red fox', outputFormat: 'webp', background: 'transparent' },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return response({ data: [{ b64_json: 'aW1hZ2U=' }] });
      },
    });
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      model: 'gpt-image-1',
      prompt: 'a red fox',
      n: 1,
      output_format: 'webp',
      background: 'transparent',
    });
  });

  test('the google wire advertises neither option, so neither is sent to it', async () => {
    for (const params of [{ prompt: 'a red fox', outputFormat: 'webp' }, { prompt: 'a red fox', background: 'transparent' }]) {
      await assert.rejects(
        providers.generate('google', {
          registry: readyRegistry({ statuses: { google: { configured: true, source: 'environment' } } }),
          model: 'gemini-2.5-flash-image',
          params,
          fetchImpl: () => {
            throw new Error('a refused parameter must never reach the wire');
          },
        }),
        (error) => error.code === 'unsupported_parameter',
      );
    }
  });
});
